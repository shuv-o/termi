'use client';

import { useState } from 'react';
import {
    Ban,
    Check,
    CircleAlert,
    FilePen,
    ListChecks,
    Loader2,
    ShieldAlert,
    SquareTerminal,
    X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { StepView } from '@/lib/ai/agent/tools';
import { cn } from '@/lib/utils';

/**
 * One thing the agent proposed or did: a plan, a command or a file. While it
 * waits, this is where the user decides, so it shows exactly what would run.
 */

export type AnswerStep = (
    stepId: string,
    answer: 'allow' | 'allow-all' | 'deny',
    note?: string,
) => Promise<boolean>;

const STATUS = {
    waiting: { icon: ShieldAlert, text: 'Waiting for you', tone: 'text-warning' },
    approved: { icon: Loader2, text: 'Approved', tone: 'text-muted-foreground' },
    running: { icon: Loader2, text: 'Running', tone: 'text-muted-foreground' },
    done: { icon: Check, text: 'Done', tone: 'text-success' },
    failed: { icon: CircleAlert, text: 'Failed', tone: 'text-danger' },
    denied: { icon: Ban, text: 'Not allowed', tone: 'text-muted-foreground' },
} as const;

const code = 'data overflow-auto whitespace-pre-wrap break-words text-[12.5px] leading-relaxed';

export function AgentStep({ step, onAnswer }: { step: StepView; onAnswer?: AnswerStep }) {
    const { content: c, status } = step;
    const s = STATUS[status];
    const waiting = status === 'waiting';
    const danger = waiting && c.kind === 'command' && step.level === 'danger';
    const title =
        c.kind === 'plan'
            ? waiting
                ? 'Approve this plan?'
                : 'Plan'
            : c.why || (c.kind === 'file' ? 'Write a file' : 'Run a command');
    const Kind = c.kind === 'plan' ? ListChecks : c.kind === 'file' ? FilePen : SquareTerminal;

    return (
        <section
            aria-label={`${title}: ${s.text}`}
            className={cn(
                'overflow-hidden rounded-lg border bg-card text-sm',
                danger ? 'border-danger/60' : waiting ? 'border-warning/60' : 'border-border',
            )}
        >
            <header className="flex items-start gap-2 px-3 py-2">
                <Kind className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <p className="min-w-0 flex-1 break-words font-medium">{title}</p>
                <span className={cn('flex shrink-0 items-center gap-1 text-xs', s.tone)}>
                    <s.icon className={cn('h-3.5 w-3.5', s.icon === Loader2 && 'animate-spin')} />
                    {status === 'failed' && step.exitCode !== null
                        ? `Exit code ${step.exitCode}`
                        : s.text}
                </span>
            </header>

            {c.kind === 'plan' && (
                <div className="space-y-2.5 border-t border-border px-3 py-2.5">
                    <p className="whitespace-pre-wrap">{c.summary}</p>
                    <ol className="ml-5 list-decimal space-y-1">
                        {c.steps.map((t, i) => (
                            <li key={i}>{t}</li>
                        ))}
                    </ol>
                    {c.commands.length > 0 && (
                        <div className="space-y-1.5">
                            <p className="text-xs text-muted-foreground">Commands it will run</p>
                            <ul className="space-y-1 rounded-md bg-[var(--terminal-bg)] p-2.5">
                                {c.commands.map((x, i) => (
                                    <li key={i} className={code}>
                                        {x.command}
                                        {x.level === 'danger' && (
                                            <span className="ml-2 whitespace-nowrap font-sans text-xs text-warning">
                                                asks again before running
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}

            {c.kind === 'command' && (
                <pre
                    className={cn(
                        code,
                        'border-t border-border bg-[var(--terminal-bg)] px-3 py-2',
                        !waiting && 'max-h-40',
                    )}
                >
                    {c.command}
                </pre>
            )}

            {c.kind === 'file' && (
                <div className="border-t border-border">
                    <p className="data break-all px-3 py-1.5 text-xs text-muted-foreground">
                        {c.path}
                    </p>
                    {waiting ? (
                        <pre className={cn(code, 'max-h-96 bg-[var(--terminal-bg)] px-3 py-2')}>
                            {c.content || '(empty file)'}
                        </pre>
                    ) : (
                        <details>
                            <summary className="cursor-pointer px-3 pb-2 text-xs text-muted-foreground hover:text-foreground">
                                Show the content
                            </summary>
                            <pre className={cn(code, 'max-h-96 bg-[var(--terminal-bg)] px-3 py-2')}>
                                {c.content || '(empty file)'}
                            </pre>
                        </details>
                    )}
                </div>
            )}

            {step.output && (
                <details
                    // Open while it works or when it went wrong; quiet once fine.
                    key={status}
                    open={status === 'running' || status === 'failed'}
                    className="border-t border-border"
                >
                    <summary className="cursor-pointer px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                        Output
                    </summary>
                    <pre
                        className={cn(
                            code,
                            'flex max-h-64 flex-col-reverse bg-[var(--terminal-bg)] px-3 py-2',
                        )}
                    >
                        <span>{step.output}</span>
                    </pre>
                </details>
            )}

            {step.note && (
                <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                    You said: {step.note}
                </p>
            )}

            {waiting && onAnswer && <Answer step={step} danger={danger} onAnswer={onAnswer} />}
        </section>
    );
}

function Answer({
    step,
    danger,
    onAnswer,
}: {
    step: StepView;
    danger: boolean;
    onAnswer: AnswerStep;
}) {
    const [sent, setSent] = useState(false);
    const [refusing, setRefusing] = useState(false);
    const [note, setNote] = useState('');
    const plan = step.content.kind === 'plan';
    const send = async (answer: 'allow' | 'allow-all' | 'deny') => {
        setSent(true);
        if (!(await onAnswer(step.id, answer, note))) setSent(false);
    };

    return (
        <div className="space-y-2.5 border-t border-border px-3 py-2.5">
            {step.content.reason && (
                <p className={cn('text-xs', danger ? 'text-danger' : 'text-muted-foreground')}>
                    {step.content.reason}
                </p>
            )}
            {refusing ? (
                <form
                    className="space-y-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void send('deny');
                    }}
                >
                    <Input
                        autoFocus
                        value={note}
                        maxLength={1000}
                        onChange={(e) => setNote(e.target.value)}
                        aria-label="What should it do instead?"
                        placeholder="What should it do instead? (optional)"
                    />
                    <div className="flex flex-wrap gap-2">
                        <Button type="submit" size="sm" variant="outline" disabled={sent}>
                            {plan ? 'Send back' : "Don't allow"}
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={sent}
                            onClick={() => setRefusing(false)}
                        >
                            Back
                        </Button>
                    </div>
                </form>
            ) : (
                <div className="flex flex-wrap gap-2">
                    <Button
                        size="sm"
                        variant={danger ? 'destructive' : 'default'}
                        disabled={sent}
                        onClick={() => void send('allow')}
                    >
                        <Check />
                        {plan ? 'Approve plan' : 'Allow once'}
                    </Button>
                    {!plan && step.level === 'change' && (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={sent}
                            title="Installs, builds and restarts run without asking until this task ends. Files, deletes, sudo and anything unusual still ask."
                            onClick={() => void send('allow-all')}
                        >
                            Allow changes for this task
                        </Button>
                    )}
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={sent}
                        onClick={() => setRefusing(true)}
                    >
                        <X />
                        {plan ? 'Change it' : "Don't allow"}
                    </Button>
                </div>
            )}
        </div>
    );
}
