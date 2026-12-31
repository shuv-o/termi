/**
 * Claude Code and Codex sessions: programs on the Termi server (apps/runner)
 * or, in the desktop app, on the user's own computer, that work on the user's
 * servers.
 *
 * A session is an AiAgentRun with a `tool`. The program gets a random token
 * for it and calls /api/mcp; each call is checked against the session, the
 * sign-in that started it and the server it names, then goes through the same
 * StepRunner as Termi's assistant: only servers the user owns and turned the
 * agent on for, looking runs at once, the rest waits for their answer in
 * Termi's page. The program can't answer for them: answering takes the user's
 * own sign-in.
 */

import { createHash, randomBytes, randomUUID } from 'crypto';
import { prisma } from '@/lib/db';
import { TOOLS, type StepContent, type StepView } from '@/lib/ai/agent/tools';
import { CLI_TOOL_IDS, CLI_TOOLS, type CliToolId } from '@/lib/ai/cli-tools';
import { WORK_RULES } from '@/lib/ai/prompt';
import { redact } from '@/lib/ai/redact';
import {
    failed,
    mayContinue,
    openStep,
    planHash,
    StepRunner,
    Stopped,
    type Approvals,
    type StepEvent,
    type ToolOutcome,
} from './agent-steps';
import { changesAllowed, CHECK_MS, listAgentServers } from './ai-agent.service';
import { liveCliRun } from './ai-cli-run';
import { knownSecrets } from './ai.service';
import { getRunnableServers } from './broadcast.service';

const MAX_CALL_MS = 65 * 60_000;
const MAX_CALLS_AT_ONCE = 4;

/** What this deployment's runner offers (AI_CLI_TOOLS), in our order. */
export function cliTools(): CliToolId[] {
    const wanted = (process.env.AI_CLI_TOOLS ?? '').toLowerCase().split(/[\s,]+/);
    return CLI_TOOL_IDS.filter((t) => wanted.includes(t));
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

// ── Sessions ─────────────────────────────────────────────────────────────────

/** Start a session, or go back to one: then without a new token for it. */
export async function openCliSession(
    userId: string,
    sid: string,
    o: { tool: CliToolId; sessionId: string; serverId?: string; resume?: boolean },
): Promise<{ mcpToken?: string } | { error: string; status: number }> {
    if (!cliTools().includes(o.tool))
        return {
            error: `${CLI_TOOLS[o.tool].name} isn't set up on this Termi server.`,
            status: 403,
        };

    const existing = await prisma.aiAgentRun.findUnique({
        where: { id: o.sessionId },
        select: { userId: true, tool: true },
    });
    if (existing || o.resume) {
        if (existing && (existing.userId !== userId || existing.tool !== o.tool))
            return { error: 'Session not found', status: 404 };
        // The sign-in that came back is the one it now depends on.
        await prisma.aiAgentRun.updateMany({
            where: { id: o.sessionId, userId, ...liveCliRun() },
            data: { sessionId: sid },
        });
        return {};
    }

    // How many may be open at once is up to the runner, which knows.
    return { mcpToken: await createSession(userId, sid, { ...o, local: false }) };
}

/**
 * Start a session for the program on the user's own computer. It needs no
 * runner, and gives them nothing their sign-in can't already do here.
 */
export async function openLocalCliSession(
    userId: string,
    sid: string,
    o: { tool: CliToolId; serverId?: string },
): Promise<{ sessionId: string; mcpToken: string }> {
    const sessionId = randomUUID();
    return {
        sessionId,
        mcpToken: await createSession(userId, sid, { ...o, sessionId, local: true }),
    };
}

async function createSession(
    userId: string,
    sid: string,
    o: { tool: CliToolId; sessionId: string; serverId?: string; local: boolean },
): Promise<string> {
    // Only their own server is worth naming to the program.
    const server = o.serverId
        ? await prisma.server.findFirst({
              where: { id: o.serverId, userId, protocol: 'SSH' },
              select: { id: true },
          })
        : null;
    const mcpToken = randomBytes(32).toString('base64url');
    await prisma.aiAgentRun.create({
        data: {
            id: o.sessionId,
            userId,
            sessionId: sid,
            tool: o.tool,
            local: o.local,
            serverId: server?.id ?? null,
            tokenHash: hash(mcpToken),
        },
    });
    return mcpToken;
}

export async function endCliSession(userId: string, runId: string): Promise<boolean> {
    const { count } = await prisma.aiAgentRun.updateMany({
        where: { id: runId, userId, tool: { not: null }, endedAt: null },
        data: { status: 'ended', endedAt: new Date(), tokenHash: null },
    });
    if (!count) return false;
    await prisma.aiAgentStep.updateMany({
        where: { runId, status: { in: ['waiting', 'approved'] } },
        data: { status: 'denied', original: null, finishedAt: new Date() },
    });
    return true;
}

export interface CliStep extends StepView {
    serverName: string;
}

/** What waits for the user in a session, word for word; null if it's over. */
export async function waitingSteps(userId: string, runId: string): Promise<CliStep[] | null> {
    const run = await prisma.aiAgentRun.findFirst({
        where: { id: runId, userId, ...liveCliRun() },
        select: { steps: { where: { status: 'waiting' }, orderBy: { createdAt: 'asc' } } },
    });
    if (!run) return null;
    const servers = await prisma.server.findMany({
        where: { userId, id: { in: run.steps.flatMap((s) => s.serverId ?? []) } },
        select: { id: true, name: true },
    });
    return run.steps.flatMap((s) => {
        // Never the redacted copy: they would approve something else than runs.
        const original = openStep(s.original, 'original', userId);
        const server = servers.find((x) => x.id === s.serverId);
        if (!original || !server) return [];
        return [
            {
                id: s.id,
                level: s.level as StepView['level'],
                status: 'waiting' as const,
                content: JSON.parse(original) as StepContent,
                output: '',
                exitCode: null,
                note: null,
                createdAt: s.createdAt.toISOString(),
                serverName: server.name,
            },
        ];
    });
}

// ── What the program can do ──────────────────────────────────────────────────

export interface CliSession {
    runId: string;
    userId: string;
    tool: CliToolId;
    serverId: string | null;
}

/** The session a token belongs to, if it may still go on. */
export async function cliSessionFor(token: string): Promise<CliSession | null> {
    if (!/^[\w-]{43}$/.test(token)) return null;
    const run = await prisma.aiAgentRun.findFirst({
        where: { tokenHash: hash(token), ...liveCliRun() },
        select: { id: true, userId: true, tool: true, local: true, serverId: true },
    });
    if (!run || !(run.local || cliTools().includes(run.tool as CliToolId))) return null;
    if (!(await mayContinue(run.id, null))) return null;
    return {
        runId: run.id,
        userId: run.userId,
        tool: run.tool as CliToolId,
        serverId: run.serverId,
    };
}

/** Kept short: programs cut long ones off. The rules come with list_servers. */
export const CLI_INSTRUCTIONS =
    "Termi gives you the user's servers over SSH. You have no shell or files of your own here: everything happens on a server you name, through these tools. Call list_servers first, once; it also says how to work. The user answers Termi's questions in Termi, next to this window, so just call the tool and wait.";

const SERVER_ARG = {
    type: 'string',
    description: 'Which server: its name or id from list_servers.',
};

export const CLI_TOOL_SPECS = [
    {
        name: 'list_servers',
        description:
            "List the user's servers you can work on, which one they have open, and how to work on them. Call it before anything else.",
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
    },
    ...TOOLS.map((t) => {
        const schema = t.schema as { properties: object; required: string[] };
        return {
            name: t.name,
            description: t.description,
            inputSchema: {
                ...schema,
                properties: { server: SERVER_ARG, ...schema.properties },
                required: ['server', ...schema.required],
            },
        };
    }),
];

async function listServers(s: CliSession): Promise<ToolOutcome> {
    const servers = await listAgentServers(s.userId);
    const lines = servers.map((x) => {
        const state = x.needsKey
            ? 'not possible: signing in needs a security key'
            : x.enabled
              ? 'ready'
              : 'off: the user has to turn it on in Termi first';
        const here = x.id === s.serverId ? '; open in front of the user' : '';
        return `- ${x.name} (id ${x.id}): ${state}${here}`;
    });
    const text = lines.length
        ? `Servers:\n${lines.join('\n')}\n\nIf the user doesn't say which server, use the one that is open; if none is, ask.\n\n${WORK_RULES}`
        : 'The user has no SSH servers of their own in Termi yet.';
    return { content: redact(text, await knownSecrets(s.userId)).text, isError: false };
}

/** By id, or by name when only one has it. */
async function findServer(s: CliSession, wanted: unknown) {
    if (typeof wanted !== 'string' || !wanted.trim())
        return failed('Say which server, by its name or id from list_servers.');
    const all = await listAgentServers(s.userId);
    const name = wanted.trim().toLowerCase();
    const byId = all.filter((x) => x.id === wanted.trim());
    const found = byId.length ? byId : all.filter((x) => x.name.toLowerCase() === name);
    if (found.length > 1) return failed('Several servers have that name. Use the id.');
    const [server] = found;
    if (!server) return failed('There is no such server. Call list_servers.');
    if (server.needsKey)
        return failed(
            'Signing in to this server needs a security key, so it can only be used by hand.',
        );
    if (!server.enabled)
        return failed(
            `The user hasn't allowed this on ${server.name}. Ask them to open that server in Termi and turn on "Let it work on this server".`,
        );
    const [runnable] = await getRunnableServers([server.id], s.userId);
    return runnable ?? failed('There is no such server. Call list_servers.');
}

/**
 * Approvals of a session, read from its stored steps: calls are separate
 * requests, maybe to separate web servers. Compared by hash: a plan's text is
 * stored redacted, and a password that is an ordinary word would blank it.
 */
function approvalsFor(s: CliSession, serverId: string): Approvals {
    return {
        plan: () => undefined,
        allows: async (command) => {
            if (await changesAllowed(s.runId, serverId)) return true;
            const plans = await prisma.aiAgentStep.findMany({
                where: { runId: s.runId, serverId, kind: 'plan', status: 'done' },
                select: { content: true },
            });
            const key = planHash(command);
            return plans.some((p) => {
                const content = openStep(p.content, 'content', s.userId);
                if (!content) return false;
                const plan = JSON.parse(content) as StepContent;
                return plan.kind === 'plan' && plan.commands.some((c) => c.key === key);
            });
        },
    };
}

const calls = new Map<string, number>();

/** One tool call. `emit` reports what it waits for and its live output. */
export async function useCliTool(
    s: CliSession,
    name: string,
    input: Record<string, unknown>,
    emit: (e: StepEvent) => void,
    clientSignal: AbortSignal,
): Promise<ToolOutcome> {
    if (name === 'list_servers') return listServers(s);
    if (!TOOLS.some((t) => t.name === name)) return failed('There is no such tool.');
    const { server: wanted, ...rest } = input;
    const server = await findServer(s, wanted);
    if ('isError' in server) return server;

    const busy = calls.get(s.runId) ?? 0;
    if (busy >= MAX_CALLS_AT_ONCE)
        return failed('Too many steps at once. Wait for the others to finish.');
    calls.set(s.runId, busy + 1);

    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, clientSignal, AbortSignal.timeout(MAX_CALL_MS)]);
    const watcher = setInterval(() => {
        void mayContinue(s.runId, server.id)
            .then((ok) => {
                if (!ok) stop.abort();
            })
            .catch(() => stop.abort());
    }, CHECK_MS);
    try {
        return await new StepRunner({
            runId: s.runId,
            userId: s.userId,
            server,
            secrets: await knownSecrets(s.userId),
            emit,
            signal,
            approvals: approvalsFor(s, server.id),
            keepOriginal: true,
            via: s.tool,
        }).use({ name, input: rest });
    } catch (err) {
        if (err instanceof Stopped || signal.aborted)
            return failed(
                'This step was stopped: no one answered, or access ended. Tell the user and wait for them.',
            );
        throw err;
    } finally {
        clearInterval(watcher);
        const left = (calls.get(s.runId) ?? 1) - 1;
        if (left > 0) calls.set(s.runId, left);
        else calls.delete(s.runId);
    }
}
