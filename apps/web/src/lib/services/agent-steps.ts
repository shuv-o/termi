/**
 * What an AI may do on one of the user's servers: propose a plan, run a
 * command, write a file. Termi's assistant (ai-agent.service.ts) and Claude
 * Code or Codex (ai-cli.service.ts) both go through here, so the same rules
 * hold whoever is asking. What may run is decided here, never by the model.
 */

import { createHash, randomBytes } from 'crypto';
import { setTimeout as sleep } from 'timers/promises';
import { prisma } from '@/lib/db';
import { openField, sealField } from '@/lib/crypto';
import { classify, planKey, type Level } from '@/lib/ai/agent/commands';
import {
    inputs,
    outputBlock,
    writeScript,
    type StepContent,
    type StepStatus,
    type StepView,
} from '@/lib/ai/agent/tools';
import { redact } from '@/lib/ai/redact';
import { agentExec } from './agent-exec';
import type { BroadcastServer } from './broadcast.service';

/** An unanswered question ends the task. */
const MAX_WAIT_MS = 30 * 60_000;
const DEFAULT_TIMEOUT_S = 120;
const ANSWER_POLL_MS = 600;

export type StepEvent =
    { type: 'step'; step: StepView } | { type: 'output'; stepId: string; text: string };

export const openStep = (value: string | null, field: string, userId: string) => {
    if (!value) return null;
    try {
        return openField(value, 'AiAgentStep', field, userId);
    } catch {
        return null;
    }
};

/**
 * Whether a task may go on: still wanted, still signed in, still allowed on
 * this server (or, without one, still going at all).
 */
export async function mayContinue(runId: string, serverId: string | null): Promise<boolean> {
    const run = await prisma.aiAgentRun.findUnique({
        where: { id: runId },
        select: {
            status: true,
            userId: true,
            sessionId: true,
        },
    });
    if (!run || run.status !== 'running') return false;
    if (serverId !== null) {
        const server = await prisma.server.findFirst({
            where: { id: serverId, userId: run.userId, aiAgent: true, protocol: 'SSH' },
            select: { id: true },
        });
        if (!server) return false;
    }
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

/** The task may not go on, or no one answered. */
export class Stopped extends Error {}

export interface ToolOutcome {
    content: string;
    isError: boolean;
}
export const failed = (content: string): ToolOutcome => ({ content, isError: true });

/** Recognises a plan's command later, whatever redaction did to its stored text. */
export const planHash = (command: string) =>
    createHash('sha256').update(planKey(command)).digest('hex');

/** What the user already agreed to for ordinary changes on this server. */
export interface Approvals {
    plan(commands: string[]): void;
    allows(command: string): Promise<boolean>;
}

export class StepRunner {
    constructor(
        private o: {
            runId: string;
            userId: string;
            server: BroadcastServer;
            secrets: string[];
            emit: (e: StepEvent) => void;
            signal: AbortSignal;
            approvals: Approvals;
            /**
             * Also keep a waiting step word for word (sealed) until it is
             * answered, for a page that reads it from the database. What the
             * user approves must be what runs, with nothing blanked out.
             */
            keepOriginal?: boolean;
            /** Which program asked, for the audit log. */
            via?: string;
        },
    ) {}

    async use(call: { name: string; input: unknown }): Promise<ToolOutcome> {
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
        const commands = p.commands.map((command) => ({
            command,
            level: classify(command).level,
            key: planHash(command),
        }));
        const step = await this.begin(
            { kind: 'plan', ...p, commands, reason: '' },
            'change',
            'waiting',
        );
        const answer = await this.answer(step);
        if (!answer.allowed) return this.declined(step, answer.note);
        this.o.approvals.plan(p.commands);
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
            (verdict.level === 'change' && (await this.o.approvals.allows(p.command)));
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
        if (this.o.signal.aborted || !(await mayContinue(this.o.runId, this.o.server.id))) {
            await this.finish(step, 'failed');
            throw new Stopped();
        }
        await this.update(step, { status: 'running' });
        const c = step.content;
        const audit = await prisma.auditLog.create({
            data: {
                userId: this.o.userId,
                action: 'AI_AGENT_COMMAND_RUN',
                resource: `server:${this.o.server.id}`,
                details: {
                    name: this.o.server.name,
                    command: this.clean(
                        c.kind === 'command'
                            ? c.command
                            : c.kind === 'file'
                              ? `write ${c.path}`
                              : '',
                    ),
                    approval,
                    ...(this.o.via && { via: this.o.via }),
                },
            },
        });
        try {
            const r = await agentExec(this.o.server, script, {
                timeoutMs,
                signal: this.o.signal,
                onOutput: (text) => this.o.emit({ type: 'output', stepId: step.id, text }),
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
        return redact(text, this.o.secrets).text;
    }

    private seal(value: string, field: string) {
        return sealField(value, 'AiAgentStep', field, this.o.userId);
    }

    private async begin(content: StepContent, level: Level, status: StepStatus): Promise<StepView> {
        // The browser gets the step word for word: that is what gets approved.
        // The stored copy is redacted.
        const redacted = JSON.parse(JSON.stringify(content), (_k, v) =>
            typeof v === 'string' ? this.clean(v) : v,
        ) as StepContent;
        const row = await prisma.aiAgentStep.create({
            data: {
                runId: this.o.runId,
                serverId: this.o.server.id,
                userId: this.o.userId,
                kind: content.kind,
                level,
                status,
                content: this.seal(JSON.stringify(redacted), 'content'),
                ...(this.o.keepOriginal &&
                    status === 'waiting' && {
                        original: this.seal(JSON.stringify(content), 'original'),
                    }),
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
        this.o.emit({ type: 'step', step });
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
                original: null,
                exitCode: step.exitCode,
                ...(data.output && { output: this.seal(data.output, 'output') }),
                ...(over && { finishedAt: new Date() }),
            },
        });
        this.o.emit({ type: 'step', step: { ...step } });
    }

    private finish(step: StepView, status: 'done' | 'failed' | 'denied', output?: string) {
        return this.update(step, { status, output });
    }

    /** Wait for the user. The answer may arrive through another web instance. */
    private async answer(step: StepView): Promise<{ allowed: boolean; note: string | null }> {
        const until = Date.now() + MAX_WAIT_MS;
        while (Date.now() < until && !this.o.signal.aborted) {
            const row = await prisma.aiAgentStep.findUnique({
                where: { id: step.id },
                select: { status: true, note: true },
            });
            if (!row) break;
            if (row.status === 'approved') return { allowed: true, note: null };
            if (row.status === 'denied')
                return { allowed: false, note: openStep(row.note, 'note', this.o.userId) };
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
