'use client';

import { useCallback, useEffect, useState } from 'react';
import type { CliToolId } from './cli-tools';

/**
 * Claude Code and Codex on the user's own computer, which only the desktop app
 * can start. `installed` is null until it has looked, which `enabled` puts off.
 */
export function useLocalCli(enabled: boolean) {
    const [possible, setPossible] = useState(false);
    const [installed, setInstalled] = useState<Record<CliToolId, boolean> | null>(null);

    // After mounting: the server renders this without a window.
    useEffect(() => setPossible(!!window.electronAPI?.cliAgent), []);

    const look = useCallback(async () => {
        try {
            setInstalled((await window.electronAPI?.cliAgent?.tools()) ?? null);
        } catch {
            setInstalled({ claude: false, codex: false });
        }
    }, []);
    useEffect(() => {
        if (possible && enabled) void look();
    }, [possible, enabled, look]);

    return { possible, installed, look };
}
