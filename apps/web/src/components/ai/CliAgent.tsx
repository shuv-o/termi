'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Play, Square } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { CLI_TOOLS, type CliToolId } from '@/lib/ai/cli-tools';
import type { AgentServerItem } from '@/lib/ai/useAgentServers';
import { useCliSteps } from '@/lib/ai/useCliSteps';
import { requestConnection, type ConnectionGrant } from '@/lib/gateway/connect';
import { AgentConsent } from './AgentAccess';
import { AgentStep } from './AgentStep';

const SSHTerminal = dynamic(() => import('@/components/terminal/SSHTerminal'), { ssr: false });
const LocalTerminal = dynamic(() => import('@/components/terminal/LocalTerminal'), { ssr: false });

/** Where the program runs; 'missing' is nowhere, 'looking' not known yet. */
type Place = 'here' | 'server' | 'missing' | 'looking';

interface Shell {
    id: string;
    /** On the Termi server: the way to it. */
    grant?: ConnectionGrant;
    /** On this computer: what the program proves itself with. */
    mcpToken?: string;
    /** Found again after a reload, rather than started here. */
    resume: boolean;
}

/** The session of this terminal, so a reload of the page finds it again. */
const remember = (key: string, id: string | null) => {
    try {
        if (id) sessionStorage.setItem(key, id);
        else sessionStorage.removeItem(key);
    } catch {
        /* private window */
    }
};
const remembered = (key: string) => {
    try {
        return sessionStorage.getItem(key);
    } catch {
        return null;
    }
};

/**
 * Claude Code or Codex in the side panel. The program runs on the Termi
 * server or, in the desktop app, on this computer, never on the servers it
 * works on (see lib/ai/cli-tools.ts); this shows its terminal and, below it,
 * what Termi asks before anything runs on a server.
 */
export function CliAgent({
    tool,
    place,
    lookAgain,
    paneId,
    serverId,
    serverName,
    servers,
    setEnabled,
}: {
    tool: CliToolId;
    place: Place;
    /** Look again whether it is installed here. */
    lookAgain: () => Promise<void>;
    paneId: string;
    /** The server that is open beside it. */
    serverId: string;
    serverName: string;
    servers: AgentServerItem[];
    setEnabled: (id: string, enabled: boolean) => Promise<string | null>;
}) {
    const t = CLI_TOOLS[tool];
    const key = `termi-cli:${tool}:${paneId}`;
    const [shell, setShell] = useState<Shell | null>(null);
    const [starting, setStarting] = useState(false);
    const [ended, setEnded] = useState(false);
    const [asking, setAsking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { steps, answer, error: answerError } = useCliSteps(ended ? null : (shell?.id ?? null));

    const connect = useCallback(
        (sessionId: string, resume: boolean) =>
            requestConnection({ protocol: 'cli', tool, sessionId, serverId, resume }, 'gateway'),
        [tool, serverId],
    );
    const id = shell?.id;
    const renewToken = useCallback(async () => (await connect(id!, true)).token, [connect, id]);

    const open = useCallback(
        async (sessionId: string, resume: boolean) => {
            setStarting(true);
            setError(null);
            setEnded(false);
            try {
                const grant = await connect(sessionId, resume);
                remember(key, sessionId);
                setShell({ id: sessionId, grant, resume });
            } catch (err) {
                remember(key, null);
                if (!resume) setError((err as Error).message || 'Could not start it.');
            } finally {
                setStarting(false);
            }
        },
        [connect, key],
    );

    /** On this computer. A reload ends it, so there is nothing to remember. */
    const openHere = async () => {
        setStarting(true);
        setError(null);
        setEnded(false);
        try {
            const res = await fetch('/api/ai/cli', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ tool, serverId }),
            });
            const body = await res.json().catch(() => null);
            if (!res.ok) throw new Error(body?.error);
            const { sessionId, mcpToken } = body.data;
            setShell({ id: sessionId, mcpToken, resume: false });
        } catch (err) {
            setError((err as Error).message || 'Could not start it.');
        } finally {
            setStarting(false);
        }
    };

    // A terminal that reconnected as a new shell keeps its session.
    const onServer = !!shell?.grant;
    useEffect(() => {
        if (id && onServer && !ended) remember(key, id);
    }, [key, id, onServer, ended]);

    // After a reload: back to the session that is still running.
    const looked = useRef(false);
    useEffect(() => {
        if (looked.current) return;
        looked.current = true;
        const last = remembered(key);
        if (last) void open(last, true);
    }, [key, open]);

    // Closing the terminal ends the session, which otherwise would go on
    // unseen. A reload doesn't get here, so that keeps it.
    const ws = useRef<WebSocket | null>(null);
    const end = useCallback(() => {
        remember(key, null);
        if (ws.current?.readyState === WebSocket.OPEN)
            ws.current.send(JSON.stringify({ type: 'close-session' }));
        ws.current = null;
    }, [key]);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
            // Development mounts twice in a row; only a real goodbye counts.
            setTimeout(() => {
                if (!alive.current) end();
            }, 0);
        };
    }, [end]);

    const stop = () => {
        if (id) void fetch(`/api/ai/cli/${encodeURIComponent(id)}`, { method: 'DELETE' });
        end();
        setShell(null);
        setError(null);
    };

    const own = servers.find((s) => s.id === serverId && !s.needsKey) ?? null;
    const ready = servers.filter((s) => s.enabled && !s.needsKey);
    const allow = async (on: boolean) => {
        setAsking(false);
        setError(await setEnabled(serverId, on));
    };
    const access = own && (
        <label className="flex items-center gap-2 text-xs">
            <Switch
                checked={own.enabled}
                onCheckedChange={(on) => (on ? setAsking(true) : void allow(false))}
            />
            Let it work on this server
        </label>
    );
    const consent = asking && (
        <AgentConsent
            serverName={serverName}
            onAllow={() => allow(true)}
            onCancel={() => setAsking(false)}
        />
    );

    if (shell) {
        const problem = error ?? answerError;
        return (
            <div className="flex min-h-0 flex-1 flex-col">
                <div className="min-h-0 flex-1">
                    {shell.mcpToken ? (
                        <LocalTerminal
                            key={shell.id}
                            tabId={shell.id}
                            start={(size) =>
                                window.electronAPI!.cliAgent!.start(shell.id, {
                                    tool,
                                    token: shell.mcpToken!,
                                    ...size,
                                })
                            }
                            onExit={() => setEnded(true)}
                        />
                    ) : (
                        <SSHTerminal
                            key={shell.id}
                            protocol="cli"
                            sessionId={shell.id}
                            resume={shell.resume}
                            serverId="cli"
                            connectionToken={shell.grant!.token}
                            gatewayUrl={shell.grant!.gatewayUrl ?? undefined}
                            renewToken={renewToken}
                            onWebSocketCreated={(s) => {
                                if (s) ws.current = s;
                            }}
                            onSessionNotFound={() => {
                                remember(key, null);
                                if (shell.resume) setShell(null);
                                else setEnded(true);
                            }}
                            onDisconnect={() => {
                                remember(key, null);
                                setEnded(true);
                            }}
                            onError={setError}
                        />
                    )}
                </div>
                {(steps.length > 0 || consent) && (
                    <div
                        role="region"
                        aria-label="Waiting for your answer"
                        aria-live="polite"
                        className="max-h-[60%] shrink-0 space-y-3 overflow-y-auto border-t border-border p-3"
                    >
                        {consent}
                        {steps.map((s) => (
                            <div key={s.id} className="space-y-1.5">
                                <p className="text-xs text-muted-foreground">
                                    {t.name} wants to do this on{' '}
                                    <span className="font-medium text-foreground">
                                        {s.serverName}
                                    </span>
                                </p>
                                <AgentStep step={s} onAnswer={answer} />
                            </div>
                        ))}
                    </div>
                )}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-3 py-2">
                    {access}
                    <p role="alert" className="min-w-0 flex-1 text-xs text-danger">
                        {problem}
                    </p>
                    <Button size="sm" variant="outline" onClick={stop}>
                        <Square />
                        {ended ? 'Close' : 'End session'}
                    </Button>
                </div>
            </div>
        );
    }

    if (place === 'looking')
        return (
            <p role="status" className="p-4 text-sm text-muted-foreground">
                Looking for {t.name} on this computer
            </p>
        );
    if (place === 'missing')
        return (
            <div className="space-y-4 p-4 text-sm">
                <div className="space-y-1.5">
                    <p className="font-medium">{t.name} isn&apos;t installed on this computer</p>
                    <p className="text-muted-foreground">
                        Install it, then come back. Nothing is installed on your servers.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" asChild>
                        <a href={t.install} target="_blank" rel="noreferrer">
                            How to install it
                        </a>
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => void lookAgain()}>
                        Check again
                    </Button>
                </div>
            </div>
        );
    const here = place === 'here';

    return (
        <form
            className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm"
            onSubmit={(e) => {
                e.preventDefault();
                void (here ? openHere() : open(crypto.randomUUID(), false));
            }}
        >
            <div className="space-y-1.5">
                <p className="font-medium">Use {t.name} on your servers</p>
                <p className="text-muted-foreground">
                    {here
                        ? `It runs on this computer, so nothing is installed on your servers. ${t.localSignIn}`
                        : `It runs on the Termi server, so nothing is installed on yours. ${t.signIn}`}
                </p>
            </div>
            <div className="space-y-2">
                {access}
                <p className="text-xs text-muted-foreground">
                    {ready.length === 0
                        ? own
                            ? 'It can only work on servers you turn on.'
                            : 'It can only work on your own SSH servers. Open one and turn it on there.'
                        : `It can work on ${ready.map((s) => s.name).join(', ')}.`}
                </p>
            </div>
            {consent}
            {error && (
                <p role="alert" className="text-danger">
                    {error}
                </p>
            )}
            <Button type="submit" size="sm" disabled={starting}>
                <Play />
                {starting ? 'Starting' : `Start ${t.name}`}
            </Button>
            <ul className="ml-4 list-disc space-y-1.5 border-t border-border pt-4 text-xs text-muted-foreground">
                <li>
                    It looks around by itself. Changes wait for your answer below its window, and
                    everything it runs is logged.
                </li>
                {here ? (
                    <li>
                        Your sign-in stays on this computer: Termi never sees it. {t.name}{' '}
                        can&apos;t use this computer&apos;s files or commands from here, and
                        reloading or closing Termi ends the session.
                    </li>
                ) : (
                    <li>
                        Your sign-in and its history are kept on the Termi server in your own
                        private folder, apart from other users. The people who run this Termi could
                        technically open it. Type /logout in {t.name} to remove your sign-in.
                    </li>
                )}
            </ul>
        </form>
    );
}
