'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Play, Square } from 'lucide-react';

import { CopyTextButton } from '@/components/common/CopyButton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CLI_TOOLS, startCommand, type CliToolId } from '@/lib/ai/cli-tools';
import { requestConnection, type ConnectionGrant } from '@/lib/gateway/connect';

const SSHTerminal = dynamic(() => import('@/components/terminal/SSHTerminal'), { ssr: false });

/**
 * Claude Code or Codex in the side panel: a second shell on the user's server
 * with the program started in it. The user signs in inside the program; Termi
 * only shows its terminal (see lib/ai/cli-tools.ts for why).
 */
export function CliAgent({
    tool,
    serverId,
    serverName,
    userId,
    shared,
}: {
    tool: CliToolId;
    serverId: string;
    serverName: string;
    /** Keeps this person's sign-in apart from other Termi users'. */
    userId: string;
    /** Someone else's server. */
    shared: boolean;
}) {
    const t = CLI_TOOLS[tool];
    const [folder, setFolder] = useState('');
    const [shell, setShell] = useState<{ id: string; grant: ConnectionGrant; line: string } | null>(
        null,
    );
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const ws = useRef<WebSocket | null>(null);
    // Typed once: a reconnect returns to the program already running.
    const typed = useRef(false);
    const type = useRef<((text: string) => void) | null>(null);

    /** End the shell on the gateway; otherwise it would stay open in the background. */
    const closeShell = useCallback(() => {
        if (ws.current?.readyState === WebSocket.OPEN)
            ws.current.send(JSON.stringify({ type: 'close-session' }));
        ws.current = null;
    }, []);
    useEffect(() => closeShell, [closeShell]);

    const connect = useCallback(
        () => requestConnection({ serverId, protocol: 'ssh' }, 'gateway'),
        [serverId],
    );
    const renewToken = useCallback(async () => (await connect()).token, [connect]);

    const start = async () => {
        const line = startCommand(tool, folder, userId);
        if (!line) return setError('Enter the folder on one line.');
        setStarting(true);
        setError(null);
        try {
            typed.current = false;
            setShell({ id: crypto.randomUUID(), grant: await connect(), line });
        } catch (err) {
            setError((err as Error).message || 'Could not connect to the server.');
        } finally {
            setStarting(false);
        }
    };

    if (shell) {
        return (
            <div className="flex min-h-0 flex-1 flex-col">
                <div className="min-h-0 flex-1">
                    <SSHTerminal
                        key={shell.id}
                        sessionId={shell.id}
                        serverId={serverId}
                        connectionToken={shell.grant.token}
                        gatewayUrl={shell.grant.gatewayUrl ?? undefined}
                        renewToken={renewToken}
                        onWebSocketCreated={(s) => {
                            if (s) ws.current = s;
                        }}
                        onKeyHandlerReady={(press) => {
                            type.current = press;
                        }}
                        onShellOpen={() => {
                            if (typed.current) return;
                            typed.current = true;
                            type.current?.(`${shell.line}\r`);
                        }}
                        onError={setError}
                    />
                </div>
                <div className="flex items-center gap-2 border-t border-border px-3 py-2">
                    <p className="min-w-0 flex-1 truncate text-xs text-danger">{error}</p>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            closeShell();
                            setShell(null);
                            setError(null);
                        }}
                    >
                        <Square />
                        End session
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <form
            className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm"
            onSubmit={(e) => {
                e.preventDefault();
                void start();
            }}
        >
            <div className="space-y-1.5">
                <p className="font-medium">
                    Run {t.name} on {serverName}
                </p>
                <p className="text-muted-foreground">
                    It runs on your server and uses {t.account}. {t.signIn}
                </p>
            </div>
            <div className="space-y-1.5">
                <Label htmlFor={`cli-folder-${tool}`}>Folder to work in</Label>
                <Input
                    id={`cli-folder-${tool}`}
                    className="data"
                    value={folder}
                    onChange={(e) => setFolder(e.target.value)}
                    placeholder="~ (home folder)"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                />
            </div>
            {error && <p className="text-danger">{error}</p>}
            <Button type="submit" size="sm" disabled={starting}>
                <Play />
                {starting ? 'Connecting' : `Start ${t.name}`}
            </Button>
            <div className="space-y-1.5 border-t border-border pt-4">
                <p className="text-muted-foreground">
                    Not on this server yet? Run its installer in the terminal (
                    <a
                        href={t.docs}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-2 hover:text-foreground"
                    >
                        instructions
                    </a>
                    ):
                </p>
                <div className="flex items-center gap-2 rounded-md bg-[var(--terminal-bg)] py-1 pl-3 pr-1">
                    <code className="data min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-xs">
                        {t.install}
                    </code>
                    <CopyTextButton text={t.install} label="Copy" />
                </div>
            </div>
            <div className="space-y-2 text-xs text-muted-foreground">
                <p>
                    You use your own account: your sign-in is kept in your own folder on the server,
                    apart from other Termi users. Termi doesn&apos;t read or save it.
                </p>
                <p className={shared ? 'text-warning' : undefined}>
                    {shared
                        ? `${serverName} belongs to someone else. Anyone who can log in to it with the same Linux user, or as root, could open that folder. Sign in only if you trust them.`
                        : 'Anyone who logs in to this server with the same Linux user, or as root, could open that folder. If you share the server, give each person their own Linux user.'}
                </p>
                <p>
                    {t.name} asks for permission in its own way; the rules of Termi&apos;s assistant
                    don&apos;t apply to it.
                </p>
            </div>
        </form>
    );
}
