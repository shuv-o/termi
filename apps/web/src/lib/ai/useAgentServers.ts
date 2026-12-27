'use client';

import { useCallback, useEffect, useState } from 'react';

export interface AgentServerItem {
    id: string;
    name: string;
    enabled: boolean;
    needsKey: boolean;
}

/** The user's own SSH servers the agent can work on, and whether it may. */
export function useAgentServers() {
    const [servers, setServers] = useState<AgentServerItem[] | null>(null);

    useEffect(() => {
        let live = true;
        fetch('/api/ai/agent/servers')
            .then((r) => r.json())
            .then((b) => live && setServers(b.success ? b.data.servers : []))
            .catch(() => live && setServers([]));
        return () => {
            live = false;
        };
    }, []);

    /** Returns an error message, or null when saved. */
    const setEnabled = useCallback(async (id: string, enabled: boolean) => {
        try {
            const res = await fetch(`/api/ai/agent/servers/${encodeURIComponent(id)}`, {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ enabled }),
            });
            if (!res.ok) throw new Error();
            setServers((l) => l?.map((s) => (s.id === id ? { ...s, enabled } : s)) ?? null);
            return null;
        } catch {
            return 'Could not change this setting. Try again.';
        }
    }, []);

    return { servers, setEnabled };
}
