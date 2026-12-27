'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AnswerStep } from '@/components/ai/AgentStep';
import type { CliStep } from '@/lib/services/ai-cli.service';

const POLL_MS = 1_500;

/** What a Claude Code or Codex session waits for, and answering it. */
export function useCliSteps(sessionId: string | null) {
    const [steps, setSteps] = useState<CliStep[]>([]);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        setSteps([]);
        setError(null);
        if (!sessionId) return;
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const look = async () => {
            try {
                const res = await fetch(`/api/ai/cli/${encodeURIComponent(sessionId)}`, {
                    signal: stop.signal,
                });
                const body = await res.json();
                const next: CliStep[] = res.ok ? body.data.steps : [];
                // The same list keeps what the user is typing in a card.
                setSteps((now) =>
                    now.map((s) => s.id).join() === next.map((s) => s.id).join() ? now : next,
                );
            } catch {
                /* offline: the next look catches up */
            }
            if (!stop.signal.aborted) timer = setTimeout(look, POLL_MS);
        };
        void look();
        return () => {
            stop.abort();
            clearTimeout(timer);
        };
    }, [sessionId]);

    const answer = useCallback<AnswerStep>(async (stepId, choice, note) => {
        setError(null);
        try {
            const res = await fetch(`/api/ai/agent/steps/${encodeURIComponent(stepId)}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ answer: choice, ...(note?.trim() && { note }) }),
            });
            if (res.ok) {
                setSteps((now) => now.filter((s) => s.id !== stepId));
                return true;
            }
            const body = await res.json().catch(() => null);
            setError(body?.error ?? 'Your answer could not be sent.');
        } catch {
            setError('Your answer could not be sent. Check your connection.');
        }
        return false;
    }, []);

    return { steps, answer, error };
}
