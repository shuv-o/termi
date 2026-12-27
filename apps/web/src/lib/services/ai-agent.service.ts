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

import { randomBytes } from 'crypto';
import { setTimeout as sleep } from 'timers/promises';
import { prisma } from '@/lib/db';
import { openField, sealField } from '@/lib/crypto';
import { AiError } from '@/lib/ai/config';
import { classify, planKey, type Level } from '@/lib/ai/agent/commands';
import {
    inputs,
    outputBlock,
    TOOLS,
    writeScript,
    type StepContent,
    type StepStatus,
    type StepView,
} from '@/lib/ai/agent/tools';
import { streamTurn, type AgentMessage, type ToolCall } from '@/lib/ai/providers';
import { redact } from '@/lib/ai/redact';
import { agentExec } from './agent-exec';
import { beginTurn, saveReply, type ChatEvent, type ChatInput, type Turn } from './ai.service';
import { getRunnableServers, type BroadcastServer } from './broadcast.service';

/** Model turns in one task. */
const MAX_TURNS = 80;
const MAX_TASK_MS = 2 * 60 * 60_000;
/** An unanswered question ends the task. */
const MAX_WAIT_MS = 30 * 60_000;
const DEFAULT_TIMEOUT_S = 120;
const ANSWER_POLL_MS = 600;
/** How often a running task re-checks that it still may run. */
const CHECK_MS = 4_000;
/** A task whose web process died stops counting as running after this. */
const STALE_MS = 30_000;
const MAX_TASKS_PER_USER = 3;

export type AgentEvent =
    | ChatEvent
    | { type: 'run'; runId: string }
    | { type: 'step'; step: StepView }
    | { type: 'output'; stepId: string; text: string };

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

const openStep = (value: string | null, field: string, userId: string) => {
    if (!value) return null;
    try {
        return openField(value, 'AiAgentStep', field, userId);
    } catch {
        return null;
    }
};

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
        select: { id: true, runId: true, level: true, kind: true },
    });
    if (!step) return 'gone';
    if (answer === 'allow-all' && (step.level !== 'change' || step.kind !== 'command'))
        return 'refused';
    // Only the first answer counts.
    const { count } = await prisma.aiAgentStep.updateMany({
        where: { id: stepId, userId, status: 'waiting' },
        data: {
            status: answer === 'deny' ? 'denied' : 'approved',
            ...(answer === 'deny' &&
                note && { note: sealField(note, 'AiAgentStep', 'note', userId) }),
        },
    });
    if (!count) return 'gone';
    if (answer === 'allow-all')
        await prisma.aiAgentRun.update({ where: { id: step.runId }, data: { allowChanges: true } });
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

/** Whether a task may go on: still wanted, still signed in, still allowed. */
async function mayContinue(runId: string): Promise<boolean> {
    const run = await prisma.aiAgentRun.findUnique({
        where: { id: runId },
        select: {
            status: true,
            userId: true,
            sessionId: true,
            server: { select: { userId: true, aiAgent: true, protocol: true } },
        },
    });
    if (!run || run.status !== 'running') return false;
    const { server } = run;
    if (server.userId !== run.userId || !server.aiAgent || server.protocol !== 'SSH') return false;
    const session = await prisma.session.findFirst({
        where: {
            id: run.sessionId,
            userId: run.userId,
            isRevoked: false,
            lockedAt: null,
            expiresAt: { gt: new Date() },
            user: { isActive: true },
        },
        select: { id: true },
    });
    return !!session;
}

class Stopped extends Error {}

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

    const live = { status: 'running', heartbeatAt: { gt: new Date(Date.now() - STALE_MS) } };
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
        void mayContinue(run.id)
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

interface ToolOutcome {
    content: string;
    isError: boolean;
}
const failed = (content: string): ToolOutcome => ({ content, isError: true });

class Task {
    private planned = new Set<string>();

    constructor(
        private runId: string,
        private turn: Turn,
        private server: BroadcastServer,
        private emit: (e: AgentEvent) => void,
        private signal: AbortSignal,
    ) {}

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
                    : await this.use(call);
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

    private async use(call: ToolCall): Promise<ToolOutcome> {
        switch (call.name) {
            case 'propose_plan': {
                const p = inputs.propose_plan.safeParse(call.input);
                if (!p.success) return invalid(p.error);
                return this.plan(p.data);
            }
            case 'run_command': {
                const p = inputs.run_command.safeParse(call.input);
                if (!p.success) return invalid(p.error);
                return this.command(p.data);
            }
            case 'write_file': {
                const p = inputs.write_file.safeParse(call.input);
                if (!p.success) return invalid(p.error);
                return this.file(p.data);
            }
            default:
                return failed('There is no such tool.');
        }
    }

    private async plan(p: { summary: string; steps: string[]; commands: string[] }) {
        const commands = p.commands.map((command) => ({ command, level: classify(command).level }));
        const step = await this.begin(
            { kind: 'plan', ...p, commands, reason: '' },
            'change',
            'waiting',
        );
        const answer = await this.answer(step);
        if (!answer.allowed) return this.declined(step, answer.note);
        for (const c of p.commands) this.planned.add(planKey(c));
        await this.finish(step, 'done');
        return {
            content:
                'The user approved the plan. Its commands run without asking if sent unchanged, except dangerous ones.',
            isError: false,
        };
    }

    private async command(p: { command: string; why: string; timeout_seconds?: number }) {
        const verdict = classify(p.command);
        const auto =
            verdict.level === 'read' ||
            (verdict.level === 'change' &&
                (this.planned.has(planKey(p.command)) || (await this.changesAllowed())));
        const step = await this.begin(
            { kind: 'command', command: p.command, why: p.why, reason: verdict.reason },
            verdict.level,
            auto ? 'running' : 'waiting',
        );
        if (!auto) {
            const answer = await this.answer(step);
            if (!answer.allowed) return this.declined(step, answer.note);
        }
        return this.exec(
            step,
            p.command,
            (p.timeout_seconds ?? DEFAULT_TIMEOUT_S) * 1000,
            verdict.level === 'read' ? 'read-only' : auto ? 'plan' : 'asked',
        );
    }

    private async file(p: { path: string; content: string; why: string }) {
        const step = await this.begin(
            { kind: 'file', ...p, reason: 'Writes a file.' },
            'danger',
            'waiting',
        );
        const answer = await this.answer(step);
        if (!answer.allowed) return this.declined(step, answer.note);
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
        const mark = `TERMI_${randomBytes(12).toString('hex')}`;
        return this.exec(step, writeScript(p.path, p.content, stamp, mark), 60_000, 'asked');
    }

    /** Run an approved step. The last checks happen here, right before it runs. */
    private async exec(
        step: StepView,
        script: string,
        timeoutMs: number,
        approval: string,
    ): Promise<ToolOutcome> {
        if (this.signal.aborted || !(await mayContinue(this.runId))) {
            await this.finish(step, 'failed');
            throw new Stopped();
        }
        await this.update(step, { status: 'running' });
        const c = step.content;
        const audit = await prisma.auditLog.create({
            data: {
                userId: this.turn.userId,
                action: 'AI_AGENT_COMMAND_RUN',
                resource: `server:${this.server.id}`,
                details: {
                    name: this.server.name,
                    command: this.clean(
                        c.kind === 'command'
                            ? c.command
                            : c.kind === 'file'
                              ? `write ${c.path}`
                              : '',
                    ),
                    approval,
                },
            },
        });
        try {
            const r = await agentExec(this.server, script, {
                timeoutMs,
                signal: this.signal,
                onOutput: (text) => this.emit({ type: 'output', stepId: step.id, text }),
            });
            const output = this.clean(r.output);
            step.exitCode = r.exitCode;
            await this.finish(step, r.exitCode === 0 ? 'done' : 'failed', output);
            await prisma.auditLog.update({
                where: { id: audit.id },
                data: { details: { ...(audit.details as object), exitCode: r.exitCode } },
            });
            if (r.ended === 'stopped') throw new Stopped();
            const status =
                r.ended === 'timeout'
                    ? `It was stopped after ${timeoutMs / 1000} seconds.`
                    : r.ended === 'lost'
                      ? 'The connection ended before it finished; it may or may not have completed.'
                      : `Exit code ${r.exitCode}.`;
            return { content: `${status}\n${outputBlock(output)}`, isError: r.exitCode !== 0 };
        } catch (err) {
            if (err instanceof Stopped) throw err;
            const message = this.clean(`Could not run it: ${(err as Error).message}`);
            await this.finish(step, 'failed', message);
            return failed(message);
        }
    }

    // ── Steps ────────────────────────────────────────────────────────────────

    private clean(text: string) {
        return redact(text, this.turn.secrets).text;
    }

    private seal(value: string, field: string) {
        return sealField(value, 'AiAgentStep', field, this.turn.userId);
    }

    private async begin(content: StepContent, level: Level, status: StepStatus): Promise<StepView> {
        // The browser gets the step word for word: that is what gets approved.
        // The stored copy is redacted.
        const redacted = JSON.parse(JSON.stringify(content), (_k, v) =>
            typeof v === 'string' ? this.clean(v) : v,
        ) as StepContent;
        const row = await prisma.aiAgentStep.create({
            data: {
                runId: this.runId,
                userId: this.turn.userId,
                kind: content.kind,
                level,
                status,
                content: this.seal(JSON.stringify(redacted), 'content'),
            },
        });
        const step: StepView = {
            id: row.id,
            level,
            status,
            content,
            output: '',
            exitCode: null,
            note: null,
            createdAt: row.createdAt.toISOString(),
        };
        this.emit({ type: 'step', step });
        return step;
    }

    private async update(step: StepView, data: { status: StepStatus; output?: string }) {
        step.status = data.status;
        if (data.output !== undefined) step.output = data.output;
        const over = data.status !== 'running';
        await prisma.aiAgentStep.update({
            where: { id: step.id },
            data: {
                status: data.status,
                exitCode: step.exitCode,
                ...(data.output && { output: this.seal(data.output, 'output') }),
                ...(over && { finishedAt: new Date() }),
            },
        });
        this.emit({ type: 'step', step: { ...step } });
    }

    private finish(step: StepView, status: 'done' | 'failed' | 'denied', output?: string) {
        return this.update(step, { status, output });
    }

    private async changesAllowed() {
        const run = await prisma.aiAgentRun.findUnique({
            where: { id: this.runId },
            select: { allowChanges: true },
        });
        return !!run?.allowChanges;
    }

    /** Wait for the user. The answer may arrive through another web instance. */
    private async answer(step: StepView): Promise<{ allowed: boolean; note: string | null }> {
        const until = Date.now() + MAX_WAIT_MS;
        while (Date.now() < until && !this.signal.aborted) {
            const row = await prisma.aiAgentStep.findUnique({
                where: { id: step.id },
                select: { status: true, note: true },
            });
            if (!row) break;
            if (row.status === 'approved') return { allowed: true, note: null };
            if (row.status === 'denied')
                return { allowed: false, note: openStep(row.note, 'note', this.turn.userId) };
            await sleep(ANSWER_POLL_MS);
        }
        // Close it, so a late answer can't approve something no one waits for.
        await this.finish(step, 'denied');
        throw new Stopped();
    }

    private async declined(step: StepView, note: string | null): Promise<ToolOutcome> {
        step.note = note;
        await this.finish(step, 'denied');
        return failed(
            note
                ? `The user declined this and said: ${this.clean(note)}`
                : 'The user declined this. Ask what they would prefer, or continue without it.',
        );
    }
}

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }): ToolOutcome {
    const why = error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
    return failed(`Not run. ${why}`);
}
