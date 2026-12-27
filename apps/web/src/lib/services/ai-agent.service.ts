/**
 * The AI agent: works on one of the user's own servers, asking first.
 *
 * What may run is decided here, never by the model:
 *  - only on a server the user owns and turned the agent on for;
 *  - commands that only look run at once; ordinary changes run if the user
 *    approved that exact command in a plan or allowed changes for the task;
 *    everything else, and every file, waits for their answer;
 *  - an answer applies to one stored step, once;
 *  - signing out, locking the app, turning the agent off, Stop, or closing the
 *    page ends the task and the command it is running.
 *
 * The model never sees a secret Termi knows (`redact` on every output), and
 * what is stored is redacted too. Everything run is in the audit log.
 */

import { prisma } from '@/lib/db';
import { sealField } from '@/lib/crypto';
import { AiError } from '@/lib/ai/config';
import { planKey, type Level } from '@/lib/ai/agent/commands';
import { TOOLS, type StepContent, type StepStatus, type StepView } from '@/lib/ai/agent/tools';
import { streamTurn, type AgentMessage } from '@/lib/ai/providers';
import { beginTurn, saveReply, type ChatEvent, type ChatInput, type Turn } from './ai.service';
import {
    failed,
    mayContinue,
    openStep,
    StepRunner,
    Stopped,
    type Approvals,
    type StepEvent,
} from './agent-steps';
import { getRunnableServers, type BroadcastServer } from './broadcast.service';

/** Model turns in one task. */
const MAX_TURNS = 80;
const MAX_TASK_MS = 2 * 60 * 60_000;
/** How often a running task re-checks that it still may run. */
export const CHECK_MS = 4_000;
/** A task whose web process died stops counting as running after this. */
const STALE_MS = 30_000;
const MAX_TASKS_PER_USER = 3;

export type AgentEvent = ChatEvent | StepEvent | { type: 'run'; runId: string };

// ── Turning it on ────────────────────────────────────────────────────────────

export interface AgentServer {
    id: string;
    name: string;
    enabled: boolean;
    /** Its login needs a security key touch, which can't be done from here. */
    needsKey: boolean;
}

/** The user's own SSH servers the agent could work on. */
export async function listAgentServers(userId: string): Promise<AgentServer[]> {
    const rows = await prisma.server.findMany({
        where: { userId, protocol: 'SSH' },
        select: { id: true, name: true, aiAgent: true, securityKeyId: true },
        orderBy: { name: 'asc' },
    });
    return rows.map((r) => ({
        id: r.id,
        name: r.name,
        enabled: r.aiAgent,
        needsKey: !!r.securityKeyId,
    }));
}

export async function setAgentAccess(
    userId: string,
    serverId: string,
    enabled: boolean,
): Promise<boolean> {
    const { count } = await prisma.server.updateMany({
        where: { id: serverId, userId, protocol: 'SSH', securityKeyId: null },
        data: { aiAgent: enabled },
    });
    if (!count) return false;
    await prisma.auditLog.create({
        data: {
            userId,
            action: 'AI_AGENT_ACCESS_CHANGED',
            resource: `server:${serverId}`,
            details: { enabled },
        },
    });
    return true;
}

// ── Steps ────────────────────────────────────────────────────────────────────

/** Steps of a conversation, oldest first. Unreadable ones are left out. */
export async function conversationSteps(
    userId: string,
    conversationId: string,
): Promise<StepView[]> {
    const rows = await prisma.aiAgentStep.findMany({
        where: { userId, run: { conversationId } },
        orderBy: { createdAt: 'desc' },
        take: 300,
        include: { run: { select: { status: true, heartbeatAt: true } } },
    });
    return rows.reverse().flatMap((r) => {
        const content = openStep(r.content, 'content', userId);
        if (!content) return [];
        const over =
            r.run.status !== 'running' || r.run.heartbeatAt.getTime() < Date.now() - STALE_MS;
        // A task that ended can't still be waiting or working.
        const status: StepStatus =
            over && r.status === 'waiting'
                ? 'denied'
                : over && r.status === 'running'
                  ? 'failed'
                  : (r.status as StepStatus);
        return [
            {
                id: r.id,
                level: r.level as Level,
                status,
                content: JSON.parse(content) as StepContent,
                output: openStep(r.output, 'output', userId) ?? '',
                exitCode: r.exitCode,
                note: openStep(r.note, 'note', userId),
                createdAt: r.createdAt.toISOString(),
            },
        ];
    });
}

/** What was run earlier in this conversation, so a follow-up knows. */
async function earlierWork(userId: string, conversationId: string): Promise<string> {
    const steps = (await conversationSteps(userId, conversationId)).slice(-40);
    const lines = steps.flatMap((s) => {
        const c = s.content;
        if (c.kind === 'plan') return [];
        const what = c.kind === 'command' ? c.command : `wrote ${c.path}`;
        const how = s.status === 'done' ? 'ok' : s.status === 'denied' ? 'declined' : 'failed';
        return [`- ${what.slice(0, 300)} (${how})`];
    });
    return lines.length
        ? `<earlier_work>\nWhat you ran earlier in this conversation; check again before relying on it:\n${lines.join('\n')}\n</earlier_work>`
        : '';
}

export type Answer = 'allow' | 'allow-all' | 'deny';

/**
 * The user's answer to one waiting step. "allow-all" also lets later ordinary
 * changes of this task run without asking; it isn't offered for dangerous
 * steps or files, and refused here too.
 */
export async function answerStep(
    userId: string,
    stepId: string,
    answer: Answer,
    note?: string,
): Promise<'ok' | 'gone' | 'refused'> {
    const step = await prisma.aiAgentStep.findFirst({
        where: { id: stepId, userId, status: 'waiting', run: { status: 'running' } },
        select: { id: true, runId: true, level: true, kind: true, serverId: true },
    });
    if (!step) return 'gone';
    if (
        answer === 'allow-all' &&
        (step.level !== 'change' || step.kind !== 'command' || !step.serverId)
    )
        return 'refused';
    // Only the first answer counts.
    const { count } = await prisma.aiAgentStep.updateMany({
        where: { id: stepId, userId, status: 'waiting' },
        data: {
            status: answer === 'deny' ? 'denied' : 'approved',
            original: null,
            ...(answer === 'deny' &&
                note && { note: sealField(note, 'AiAgentStep', 'note', userId) }),
        },
    });
    if (!count) return 'gone';
    if (answer === 'allow-all')
        await prisma.aiAgentRun.update({
            where: { id: step.runId },
            // For the server it was asked on, not every server of the session.
            data: { allowedServerIds: { push: step.serverId! } },
        });
    return 'ok';
}

export async function stopRun(userId: string, runId: string): Promise<boolean> {
    const { count } = await prisma.aiAgentRun.updateMany({
        where: { id: runId, userId, status: 'running' },
        data: { status: 'stopping' },
    });
    return count > 0;
}

// ── A task ───────────────────────────────────────────────────────────────────

export async function runAgent(
    userId: string,
    sessionId: string,
    input: ChatInput,
    emit: (e: AgentEvent) => void,
    clientSignal: AbortSignal,
): Promise<void> {
    const [server] = input.serverId ? await getRunnableServers([input.serverId], userId) : [];
    const access = (await listAgentServers(userId)).find((s) => s.id === input.serverId);
    if (!server || !access || access.needsKey)
        throw new AiError('The agent can only work on your own SSH servers.', 403);
    if (!access.enabled) throw new AiError('Turn on the agent for this server first.', 403);

    const live = {
        conversationId: { not: null }, // not Claude Code or Codex
        status: 'running',
        heartbeatAt: { gt: new Date(Date.now() - STALE_MS) },
    };
    const [here, mine] = await Promise.all([
        prisma.aiAgentRun.count({ where: { serverId: server.id, ...live } }),
        prisma.aiAgentRun.count({ where: { userId, ...live } }),
    ]);
    if (here) throw new AiError('The agent is already working on this server.', 409);
    if (mine >= MAX_TASKS_PER_USER)
        throw new AiError('The agent is already working on several servers. Wait for one.', 409);

    const turn = await beginTurn(userId, input, emit, {
        server: server.name,
        log: (conversationId) => earlierWork(userId, conversationId),
    });
    const run = await prisma.aiAgentRun.create({
        data: {
            userId,
            sessionId,
            serverId: server.id,
            conversationId: turn.conversationId,
        },
    });
    emit({ type: 'run', runId: run.id });

    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, clientSignal, AbortSignal.timeout(MAX_TASK_MS)]);
    const watcher = setInterval(() => {
        void mayContinue(run.id, server.id)
            .then(async (ok) => {
                if (!ok) return stop.abort();
                await prisma.aiAgentRun.update({
                    where: { id: run.id },
                    data: { heartbeatAt: new Date() },
                });
            })
            // Can't check: don't go on unwatched.
            .catch(() => stop.abort());
    }, CHECK_MS);

    try {
        await new Task(run.id, turn, server, emit, signal).work();
    } catch (err) {
        if (!(err instanceof Stopped) && !signal.aborted) throw err;
        await saveReply(turn, 'Stopped. Steps that already finished were not undone.', emit);
    } finally {
        clearInterval(watcher);
        await prisma.aiAgentRun.updateMany({
            where: { id: run.id },
            data: { status: 'ended', endedAt: new Date() },
        });
    }
}

/** Whether the user chose "allow changes for this task" on this server. */
export async function changesAllowed(runId: string, serverId: string): Promise<boolean> {
    const run = await prisma.aiAgentRun.findUnique({
        where: { id: runId },
        select: { allowedServerIds: true },
    });
    return !!run?.allowedServerIds.includes(serverId);
}

class Task {
    private steps: StepRunner;

    constructor(
        runId: string,
        private turn: Turn,
        server: BroadcastServer,
        private emit: (e: AgentEvent) => void,
        private signal: AbortSignal,
    ) {
        const planned = new Set<string>();
        const approvals: Approvals = {
            plan: (commands) => commands.forEach((c) => planned.add(planKey(c))),
            allows: async (c) => planned.has(planKey(c)) || changesAllowed(runId, server.id),
        };
        const { userId, secrets } = turn;
        this.steps = new StepRunner({ runId, userId, server, secrets, emit, signal, approvals });
    }

    async work() {
        const { turn, signal } = this;
        const messages: AgentMessage[] = [...turn.messages];
        for (let i = 0; i < MAX_TURNS; i++) {
            let text = '';
            const result = await streamTurn({
                config: turn.config,
                system: turn.system,
                messages,
                tools: TOOLS,
                signal,
                onText: (t) => {
                    text += t;
                    this.emit({ type: 'delta', text: t });
                },
            });
            const cut = result.stop === 'length' && result.calls.length > 0;
            const over = result.stop !== 'tools' && !cut;
            if (text.trim()) await saveReply(turn, text, this.emit);
            else if (over) await saveReply(turn, 'Done.', this.emit);
            if (over) return;

            messages.push({ role: 'turn', raw: result.raw });
            const results = [];
            // One at a time: later steps usually depend on earlier ones.
            for (const call of result.calls) {
                if (signal.aborted) throw new Stopped();
                const r = cut
                    ? failed('Your message was cut off, so nothing was run. Send smaller steps.')
                    : await this.steps.use(call);
                results.push({ id: call.id, ...r });
            }
            messages.push({ role: 'results', results });
        }
        await saveReply(
            turn,
            'I paused after a long run of steps. Say "continue" and I\'ll pick up from here.',
            this.emit,
        );
    }
}
