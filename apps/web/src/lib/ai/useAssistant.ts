'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CliToolId } from './cli-tools';
import type { StepView } from '@/lib/ai/agent/tools';

/**
 * One assistant conversation in the browser: loads it, sends a message and
 * streams the reply (POST /api/ai/chat, newline-delimited JSON events).
 */

export interface AssistantMessage {
    id: string;
    /** "step": something the agent proposed or did (`step`). */
    role: 'user' | 'assistant' | 'step';
    content: string;
    step?: StepView;
    createdAt?: string;
    /** Facts the assistant saved from this reply. */
    remembered?: string[];
    streaming?: boolean;
}

export interface AiStatus {
    /** Claude Code and Codex, if this deployment runs them. */
    cliTools: CliToolId[];
    available: boolean;
    source: 'own' | 'deployment' | null;
    provider: 'anthropic' | 'openai' | null;
    model: string | null;
    deploymentAvailable: boolean;
    problem: string | null;
}

export function useAiStatus() {
    const [status, setStatus] = useState<AiStatus | null>(null);
    const refresh = useCallback(async () => {
        try {
            const res = await fetch('/api/ai/status');
            const body = await res.json();
            if (body.success) setStatus(body.data);
        } catch {
            /* offline */
        }
    }, []);
    useEffect(() => {
        void refresh();
    }, [refresh]);
    return { status, refresh };
}

/** Hide memory notes while a reply is still streaming in. */
export function visibleText(raw: string): string {
    return raw
        .replace(/<remember>[\s\S]*?<\/remember>/gi, '')
        .replace(/<remember>[\s\S]*$/i, '')
        .replace(/<(?:r(?:e(?:m(?:e(?:m(?:b(?:e(?:r)?)?)?)?)?)?)?)?$/i, '')
        .trimEnd();
}

/** The user's message as it was stored: the attached screen is shown as a note. */
export function displayUserText(content: string): { text: string; hadScreen: boolean } {
    const i = content.indexOf('\n\n<terminal_output>');
    return i >= 0
        ? { text: content.slice(0, i), hadScreen: true }
        : { text: content, hadScreen: false };
}

/** Live output kept on screen per step; the saved step has its start and end. */
const MAX_LIVE = 20_000;
const FINISHED = ['done', 'failed', 'denied'];

export function useAssistant(initialId: string | null = null) {
    const [conversationId, setConversationId] = useState<string | null>(initialId);
    const [messages, setMessages] = useState<AssistantMessage[]>([]);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [redacted, setRedacted] = useState(0);
    const abortRef = useRef<AbortController | null>(null);
    // The agent's task, while one is running.
    const [runId, setRunId] = useState<string | null>(null);

    const load = useCallback(async (id: string | null) => {
        abortRef.current?.abort();
        setConversationId(id);
        setError(null);
        setRedacted(0);
        if (!id) {
            setMessages([]);
            return;
        }
        const res = await fetch(`/api/ai/conversations/${encodeURIComponent(id)}`);
        const body = await res.json();
        if (body.success) {
            const steps: AssistantMessage[] = (body.data.steps as StepView[]).map((step) => ({
                id: step.id,
                role: 'step',
                content: '',
                step,
                createdAt: step.createdAt,
            }));
            const all: AssistantMessage[] = [...body.data.conversation.messages, ...steps];
            setMessages(all.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '')));
        } else setError(body.error ?? 'Could not open that conversation.');
    }, []);

    const stop = useCallback(() => {
        const controller = abortRef.current;
        if (!runId) return controller?.abort();
        // Let the task end itself: it stops the command on the server and says
        // where it got to. Closing the request ends it too, if that fails.
        void fetch(`/api/ai/agent/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' });
        setTimeout(() => controller?.abort(), 15_000);
    }, [runId]);

    /** Answer a step the agent is waiting on. */
    const answer = useCallback(
        async (stepId: string, choice: 'allow' | 'allow-all' | 'deny', note?: string) => {
            setError(null);
            try {
                const res = await fetch(`/api/ai/agent/steps/${encodeURIComponent(stepId)}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ answer: choice, ...(note?.trim() && { note }) }),
                });
                const body = await res.json().catch(() => null);
                if (res.ok) return true;
                setError(body?.error ?? 'Your answer could not be sent.');
            } catch {
                setError('Your answer could not be sent. Check your connection.');
            }
            return false;
        },
        [],
    );

    // Leaving the page ends the agent's task, so ask first.
    useEffect(() => {
        if (!runId) return;
        const warn = (e: BeforeUnloadEvent) => e.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [runId]);

    const send = useCallback(
        async (
            message: string,
            extra: { screen?: string | null; serverId?: string | null; agent?: boolean } = {},
        ): Promise<string | null> => {
            const text = message.trim();
            if (!text || sending) return null;
            setSending(true);
            setError(null);
            const controller = new AbortController();
            abortRef.current = controller;
            const base = `pending-${Date.now()}`;
            // The reply being written. The agent writes several, with steps
            // in between; null while a step is the latest thing.
            let parts = 0;
            let replyId: string | null = base;
            const openReply = () => {
                const id = `${base}-${++parts}`;
                replyId = id;
                setMessages((m) => [...m, { id, role: 'assistant', content: '', streaming: true }]);
                return id;
            };
            const onStep = (step: StepView) => {
                const open = replyId;
                replyId = null;
                setMessages((m) => {
                    const list = m.filter((x) => !(x.id === open && !x.content));
                    const entry: AssistantMessage = {
                        id: step.id,
                        role: 'step',
                        content: '',
                        step,
                    };
                    return list.some((x) => x.id === step.id)
                        ? list.map((x) => (x.id === step.id ? entry : x))
                        : [...list, entry];
                });
                if (FINISHED.includes(step.status)) openReply();
            };
            setMessages((m) => [
                ...m,
                {
                    id: `${base}-q`,
                    role: 'user',
                    content: extra.screen ? `${text}\n\n<terminal_output>` : text,
                },
                { id: base, role: 'assistant', content: '', streaming: true },
            ]);
            let newId = conversationId;
            try {
                const res = await fetch('/api/ai/chat', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ conversationId, message: text, ...extra }),
                    signal: controller.signal,
                });
                if (!res.ok || !res.body) {
                    const body = await res.json().catch(() => null);
                    throw new Error(body?.error ?? 'The assistant could not answer.');
                }
                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    let nl: number;
                    while ((nl = buffer.indexOf('\n')) >= 0) {
                        const line = buffer.slice(0, nl);
                        buffer = buffer.slice(nl + 1);
                        if (!line.trim()) continue;
                        const e = JSON.parse(line);
                        if (e.type === 'start') {
                            newId = e.conversationId;
                            setConversationId(e.conversationId);
                            setRedacted(e.redacted);
                        } else if (e.type === 'run') {
                            setRunId(e.runId);
                        } else if (e.type === 'step') {
                            onStep(e.step);
                        } else if (e.type === 'output') {
                            setMessages((m) =>
                                m.map((x) =>
                                    x.id === e.stepId && x.step
                                        ? {
                                              ...x,
                                              step: {
                                                  ...x.step,
                                                  output: (x.step.output + e.text).slice(-MAX_LIVE),
                                              },
                                          }
                                        : x,
                                ),
                            );
                        } else if (e.type === 'delta') {
                            const id = replyId ?? openReply();
                            setMessages((m) =>
                                m.map((x) =>
                                    x.id === id ? { ...x, content: x.content + e.text } : x,
                                ),
                            );
                        } else if (e.type === 'done') {
                            const id = replyId ?? openReply();
                            replyId = null;
                            setMessages((m) =>
                                m.map((x) =>
                                    x.id === id
                                        ? {
                                              id: e.messageId,
                                              role: 'assistant',
                                              content: e.text,
                                              remembered: e.remembered,
                                          }
                                        : x,
                                ),
                            );
                        } else if (e.type === 'error') {
                            throw new Error(e.message);
                        }
                    }
                }
            } catch (err) {
                if ((err as Error).name !== 'AbortError') setError((err as Error).message);
            } finally {
                setMessages((m) =>
                    m
                        .map((x) => (x.streaming ? { ...x, streaming: false } : x))
                        .filter((x) => x.role !== 'assistant' || x.content),
                );
                setRunId(null);
                setSending(false);
                abortRef.current = null;
            }
            return newId;
        },
        [conversationId, sending],
    );

    return {
        conversationId,
        messages,
        sending,
        working: runId !== null,
        error,
        redacted,
        send,
        stop,
        answer,
        load,
    };
}
