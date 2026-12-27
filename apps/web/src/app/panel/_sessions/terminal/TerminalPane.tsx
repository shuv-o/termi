'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Loader2, RotateCcw, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import FileManagerPanel from '@/components/scp/FileManagerPanel';
import { LiveMetricsPanel } from '@/components/monitoring/live/LiveMetrics';
import { TerminalPaneHeader } from './TerminalPaneHeader';
import type { SessionServerMeta } from './ServerMeta';
import { TunnelDialog } from './TunnelDialog';
import { ShareSessionDialog } from './ShareSessionDialog';
import AskAiPanel from '@/components/ai/AskAiPanel';
import { pasteSafe } from '@/lib/ai/paste';
import { useShells } from './useShells';
import { useSessionsContext, type Session, type SessionStatus } from '../sessions-context';
import type { PaneRect } from '../split';

const TEXT_ENCODER = new TextEncoder();

const SSHTerminal = dynamic(() => import('@/components/terminal/SSHTerminal'), { ssr: false });
const LocalTerminal = dynamic(() => import('@/components/terminal/LocalTerminal'), { ssr: false });
const VirtualKeyboard = dynamic(() => import('@/components/terminal/VirtualKeyboard'), {
    ssr: false,
});
const TerminalToolbar = dynamic(() => import('@/components/terminal/TerminalToolbar'), {
    ssr: false,
});

function ConnectingPlaceholder() {
    return (
        <div className="flex items-center justify-center h-full bg-card/20">
            <div className="flex items-center gap-3 text-muted-foreground">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span className="text-sm">Establishing connection…</span>
            </div>
        </div>
    );
}

function RestoringPlaceholder({ serverName }: { serverName: string }) {
    return (
        <div className="flex items-center justify-center h-full bg-card/20">
            <div className="flex flex-col items-center gap-3 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-primary/60" />
                <div>
                    <p className="text-sm font-medium">Restoring session…</p>
                    <p className="text-xs text-muted-foreground mt-1">
                        Reconnecting to {serverName}
                    </p>
                </div>
            </div>
        </div>
    );
}

function ConnectionFailed({
    errorMessage,
    onRetry,
}: {
    errorMessage?: string | null;
    onRetry: () => void;
}) {
    return (
        <div className="flex flex-col items-center justify-center h-full gap-4 bg-card/20">
            <div className="w-14 h-14 rounded-2xl bg-danger/10 border border-danger/20 flex items-center justify-center">
                <WifiOff className="w-6 h-6 text-danger/70" />
            </div>
            <div className="text-center">
                <p className="text-sm font-medium text-danger">Connection failed</p>
                {errorMessage && (
                    <p className="text-xs text-muted-foreground mt-1 max-w-xs px-4 break-words">
                        {errorMessage}
                    </p>
                )}
            </div>
            <Button variant="secondary" size="sm" onClick={onRetry} className="gap-1.5">
                <RotateCcw className="w-3.5 h-3.5" /> Retry connection
            </Button>
        </div>
    );
}

/**
 * One session's terminal content, with multi-shell support.
 *
 * Kept as a separate component so the identity is stable (no remounting on
 * visibility toggles) and all sessions stay connected simultaneously.
 */
export function TerminalPane({
    session,
    isActive,
    mode,
    serverMeta,
    updateSessionStatus,
    setSessionError,
    setSessionWs,
    reconnectSession,
    renewSession,
    toggleFiles,
    removeSession,
    onCopyPassword,
    rect = null,
    isFocused = isActive,
    inSplit = false,
    onFocus,
    onSplit,
    onUnsplit,
}: {
    session: Session;
    /** On screen (the only session shown, or one of the split panes). */
    isActive: boolean;
    mode: 'terminal' | 'transfer';
    /** Host/username/port/hasPassword from the cached server list; `null` for local terminals. */
    serverMeta: SessionServerMeta | null;
    updateSessionStatus: (tabId: string, status: SessionStatus) => void;
    setSessionError: (tabId: string, error: string | null) => void;
    setSessionWs: (tabId: string, ws: WebSocket | null) => void;
    reconnectSession: (tabId: string, serverId: string) => Promise<void>;
    renewSession: (tabId: string, serverId: string) => Promise<void>;
    toggleFiles: (tabId: string) => void;
    removeSession: (tabId: string) => void;
    onCopyPassword: () => void;
    /** Where this pane sits in a split (fractions of the workspace); null = all of it. */
    rect?: PaneRect | null;
    /** Receives keyboard shortcuts and menu commands (the focused split pane). */
    isFocused?: boolean;
    inSplit?: boolean;
    onFocus?: () => void;
    onSplit?: (direction: 'right' | 'down') => void;
    onUnsplit?: () => void;
}) {
    const [showKeyboard, setShowKeyboard] = useState(false);
    const [showToolbar, setShowToolbar] = useState(false);
    const [isMobile, setIsMobile] = useState(false);
    const [recordingShellId, setRecordingShellId] = useState<string | null>(null);
    const [showTunnelDialog, setShowTunnelDialog] = useState(false);
    const [showShareDialog, setShowShareDialog] = useState(false);
    // Metrics polling is only worth paying for while the panel is on screen AND
    // this is the session you are looking at — a background tab holding an SSH
    // channel open every couple of seconds is pure waste.
    const [showMetrics, setShowMetrics] = useState(false);
    const [showAi, setShowAi] = useState(false);
    // Once opened it stays mounted: hiding it must not end what the agent,
    // Claude Code or Codex is doing.
    const [aiOpened, setAiOpened] = useState(false);
    if (showAi && !aiOpened) setAiOpened(true);
    const [aiWide, setAiWide] = useState(false);
    // Per-shell "read the recent output" functions, for Ask AI.
    const screenReaders = useRef(new Map<string, () => string>());

    const { registerSendHandler, registerRawSender, relayInput, switchToGateway } =
        useSessionsContext();
    const fromDevice = session.via === 'device';
    // Per-shell "open find bar" functions, handed up by each terminal.
    const searchOpeners = useRef(new Map<string, () => void>());

    const {
        shells,
        activeShellId,
        setActiveShellId,
        activeShellIndex,
        activateShell,
        addShell,
        closeShell,
        refreshShellToken,
        reconnectors,
        renewToken,
        keyHandlers,
        wsRefs,
        nudgeResize,
    } = useShells(session, removeSession);

    // Let code outside the terminal tree (the command palette) type into this
    // pane's active shell — same mechanism the in-pane toolbar/keyboard use.
    // Local terminals have no gateway shell to target, so skip those.
    useEffect(() => {
        if (session.type === 'local') return;
        registerSendHandler(session.tabId, (key) => keyHandlers.current.get(activeShellId)?.(key));
        return () => registerSendHandler(session.tabId, null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session.tabId, session.type, activeShellId, registerSendHandler]);

    // Broadcast typing: other panes write straight to this shell's connection,
    // bypassing xterm, so their input isn't relayed back out again.
    useEffect(() => {
        if (session.type === 'local') return;
        registerRawSender(session.tabId, (data) => {
            const ws = wsRefs.current.get(activeShellId);
            if (ws?.readyState === WebSocket.OPEN) ws.send(TEXT_ENCODER.encode(data));
        });
        return () => registerRawSender(session.tabId, null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session.tabId, session.type, activeShellId, registerRawSender]);

    useEffect(() => {
        const check = () => {
            const mobile = window.innerWidth < 768;
            setIsMobile(mobile);
            if (mobile) setShowKeyboard(true);
        };
        check();
        window.addEventListener('resize', check);
        return () => window.removeEventListener('resize', check);
    }, []);

    /**
     * Reattach the same shell. A mounted terminal reconnects in place (keeping
     * its scrollback, fetching a fresh token); without one, fetch a token for
     * the same session id. Shell 0 is owned by the session context.
     */
    const reconnectShell = (shellId: string, isFirst: boolean) => {
        // No token means the placeholder is showing: its terminal is unmounted.
        const mounted = shells.some((s) => s.id === shellId && s.token);
        const reconnect = mounted ? reconnectors.current.get(shellId) : undefined;
        if (reconnect) reconnect();
        else if (isFirst) reconnectSession(session.tabId, session.serverId);
        else refreshShellToken(shellId, false);
    };

    const renewShell = (shellId: string, isFirst: boolean) => {
        if (isFirst) renewSession(session.tabId, session.serverId);
        else refreshShellToken(shellId);
    };

    const toggleRecording = () => {
        const ws = wsRefs.current.get(activeShellId);
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        ws.send(
            JSON.stringify({
                type: recordingShellId === activeShellId ? 'record-stop' : 'record-start',
            }),
        );
    };

    // Native "Shell" menu commands (Cmd+T, Cmd+Shift+W, Cmd+Shift+[ / ]).
    // Only the visible session panel reacts, and local terminals have no
    // gateway shells to manage.
    useEffect(() => {
        const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
        if (!api?.onCommand) return;
        if (!isFocused || session.type === 'local') return;

        return api.onCommand((command) => {
            switch (command) {
                case 'shell:new':
                    void addShell();
                    break;
                case 'shell:close':
                    // Keep the last shell open — closing it would leave an empty
                    // session panel with nothing to show.
                    if (shells.length > 1 && activeShellId) closeShell(activeShellId);
                    break;
                case 'shell:next':
                case 'shell:prev': {
                    if (shells.length < 2) break;
                    const delta = command === 'shell:next' ? 1 : -1;
                    // Wrap around, so the shortcuts cycle rather than dead-end.
                    const next = (activeShellIndex + delta + shells.length) % shells.length;
                    setActiveShellId(shells[next].id);
                    nudgeResize(60);
                    break;
                }
            }
        });
    }, [
        isFocused,
        session.type,
        shells,
        activeShellId,
        activeShellIndex,
        addShell,
        closeShell,
        setActiveShellId,
        nudgeResize,
    ]);

    const visible = isActive && mode === 'terminal';
    // Every session stays mounted so its shells survive tab switches, which
    // means a metrics panel left open on a background session would keep
    // polling forever. Gate it on the pane actually being on screen.
    const metricsPolling = showMetrics && visible;
    const connectionFailed =
        session.status === 'error' || (!session.token && session.status !== 'connecting');

    return (
        <div
            className={`absolute flex flex-col ${inSplit ? 'border border-border/60' : ''}`}
            style={{
                left: `${(rect?.left ?? 0) * 100}%`,
                top: `${(rect?.top ?? 0) * 100}%`,
                width: `${(rect?.width ?? 1) * 100}%`,
                height: `${(rect?.height ?? 1) * 100}%`,
                visibility: visible ? 'visible' : 'hidden',
                pointerEvents: visible ? 'auto' : 'none',
            }}
            onPointerDownCapture={onFocus}
            onFocusCapture={onFocus}
            data-pane={session.tabId}
            data-focused={inSplit && isFocused ? 'true' : undefined}
        >
            {inSplit && isFocused && visible && (
                <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0 z-30 ring-2 ring-inset ring-primary/50"
                />
            )}
            <TerminalPaneHeader
                compact={inSplit}
                onShareSession={
                    // A session on this computer can't take guests: they join on the server.
                    session.type === 'remote' && session.status === 'connected' && !fromDevice
                        ? () => setShowShareDialog(true)
                        : undefined
                }
                onSplit={onSplit}
                onUnsplit={onUnsplit}
                session={session}
                serverMeta={serverMeta}
                shells={shells}
                activeShellId={activeShellId}
                onActivateShell={activateShell}
                onCloseShell={closeShell}
                onAddShell={addShell}
                onReconnectShell={() => reconnectShell(activeShellId, activeShellIndex === 0)}
                onFind={() =>
                    searchOpeners.current.get(
                        session.type === 'local' ? 'local' : activeShellId,
                    )?.()
                }
                onCopyPassword={onCopyPassword}
                onToggleFiles={() => {
                    // The side panels share one slot; opening one closes the
                    // others rather than squeezing the terminal to nothing.
                    if (!session.showFiles) {
                        setShowMetrics(false);
                        setShowAi(false);
                    }
                    toggleFiles(session.tabId);
                }}
                showMetrics={showMetrics}
                onToggleMetrics={() => {
                    setShowMetrics((m) => {
                        if (!m && session.showFiles) toggleFiles(session.tabId);
                        if (!m) setShowAi(false);
                        return !m;
                    });
                    nudgeResize();
                }}
                showAi={showAi}
                onToggleAi={
                    session.type === 'remote'
                        ? () => {
                              setShowAi((a) => {
                                  if (!a && session.showFiles) toggleFiles(session.tabId);
                                  if (!a) setShowMetrics(false);
                                  return !a;
                              });
                              nudgeResize();
                          }
                        : undefined
                }
                showToolbar={showToolbar}
                onToggleToolbar={() => {
                    setShowToolbar((t) => !t);
                    nudgeResize();
                }}
                showKeyboard={showKeyboard}
                onToggleKeyboard={() => {
                    setShowKeyboard((k) => !k);
                    nudgeResize();
                }}
                isRecording={recordingShellId === activeShellId}
                onToggleRecording={toggleRecording}
                onOpenTunnel={() => setShowTunnelDialog(true)}
                onClose={() => removeSession(session.tabId)}
            />

            {showShareDialog && (
                <ShareSessionDialog
                    sessionId={session.sessionId}
                    serverName={session.serverName}
                    onClose={() => setShowShareDialog(false)}
                />
            )}
            {session.type !== 'local' && (
                <TunnelDialog
                    open={showTunnelDialog}
                    onOpenChange={setShowTunnelDialog}
                    serverId={session.serverId}
                    serverName={session.serverName}
                />
            )}

            <div className="flex flex-1 min-h-0">
                <div className="flex-1 min-w-0 min-h-0 relative">
                    {session.type === 'local' ? (
                        <LocalTerminal
                            tabId={session.tabId}
                            connectionToken={session.token ?? undefined}
                            gatewayUrl={session.gatewayUrl ?? undefined}
                            onReady={() => updateSessionStatus(session.tabId, 'connected')}
                            onExit={() => updateSessionStatus(session.tabId, 'disconnected')}
                            onSearchReady={(fn) => searchOpeners.current.set('local', fn)}
                        />
                    ) : session.status === 'detached' ? (
                        <RestoringPlaceholder serverName={session.serverName} />
                    ) : connectionFailed ? (
                        <ConnectionFailed
                            errorMessage={session.errorMessage}
                            onRetry={() => reconnectSession(session.tabId, session.serverId)}
                        />
                    ) : (
                        /* All shells stacked — only active one visible */
                        <>
                            {shells.length === 0 && <ConnectingPlaceholder />}
                            {shells.map((shell, i) => {
                                const isShellActive = shell.id === activeShellId;
                                const isFirst = i === 0;
                                return (
                                    <div
                                        key={shell.id}
                                        className="absolute inset-0"
                                        style={{
                                            // Must gate on `visible` (which includes the
                                            // terminal/transfer mode), not just `isActive`:
                                            // CSS lets a descendant's `visibility: visible`
                                            // override the pane's `hidden`, which would paint
                                            // the terminal over Transfer mode's file panels.
                                            visibility:
                                                visible && isShellActive ? 'visible' : 'hidden',
                                            pointerEvents:
                                                visible && isShellActive ? 'auto' : 'none',
                                        }}
                                    >
                                        {!shell.token ? (
                                            <ConnectingPlaceholder />
                                        ) : (
                                            <SSHTerminal
                                                // Rebuilt when the session moves between this
                                                // computer and the Termi server.
                                                key={`${shell.id}:${session.gatewayUrl ?? ''}`}
                                                onDeviceUnreachable={
                                                    fromDevice && session.fallback
                                                        ? () => void switchToGateway(session.tabId)
                                                        : undefined
                                                }
                                                sessionId={shell.sessionId}
                                                resume={isFirst && session.restored}
                                                serverId={session.serverId}
                                                connectionToken={shell.token}
                                                renewToken={renewToken}
                                                onReconnectReady={(fn) =>
                                                    reconnectors.current.set(shell.id, fn)
                                                }
                                                gatewayUrl={session.gatewayUrl ?? undefined}
                                                disableNativeKeyboard={isMobile}
                                                onSearchReady={(fn) =>
                                                    searchOpeners.current.set(shell.id, fn)
                                                }
                                                onScreenReaderReady={(fn) =>
                                                    screenReaders.current.set(shell.id, fn)
                                                }
                                                onDisconnect={() => {
                                                    if (isFirst)
                                                        updateSessionStatus(
                                                            session.tabId,
                                                            'disconnected',
                                                        );
                                                }}
                                                onError={(err) => {
                                                    if (isFirst)
                                                        setSessionError(session.tabId, err);
                                                }}
                                                onKeyHandlerReady={(handler) => {
                                                    keyHandlers.current.set(shell.id, handler);
                                                    if (isFirst)
                                                        updateSessionStatus(
                                                            session.tabId,
                                                            'connected',
                                                        );
                                                }}
                                                onWebSocketCreated={(ws) => {
                                                    if (ws) wsRefs.current.set(shell.id, ws);
                                                    else wsRefs.current.delete(shell.id);
                                                    // Context WS tracking covers shell[0] only
                                                    if (isFirst) setSessionWs(session.tabId, ws);
                                                }}
                                                onSessionNotFound={() =>
                                                    renewShell(shell.id, isFirst)
                                                }
                                                onInput={(data) =>
                                                    shell.id === activeShellId &&
                                                    relayInput(session.tabId, data)
                                                }
                                                onRecordingChange={(recording) =>
                                                    setRecordingShellId((prev) =>
                                                        recording
                                                            ? shell.id
                                                            : prev === shell.id
                                                              ? null
                                                              : prev,
                                                    )
                                                }
                                            />
                                        )}
                                    </div>
                                );
                            })}
                        </>
                    )}
                </div>

                {/* Side panels. On desktop they dock beside the terminal; on a
                    phone there is no room to dock anything, so they take the
                    pane over — the behaviour the standalone SSH page had and
                    the sessions workspace was missing (the file manager simply
                    never appeared on mobile). */}
                {session.showFiles && session.type !== 'local' && (
                    <>
                        <div className="hidden md:flex w-72 lg:w-80 xl:w-96 shrink-0 flex-col border-l border-border overflow-hidden">
                            <FileManagerPanel
                                serverId={session.serverId}
                                onClose={() => toggleFiles(session.tabId)}
                            />
                        </div>
                        <div className="absolute inset-0 z-20 overflow-hidden border-t border-border md:hidden">
                            <FileManagerPanel
                                serverId={session.serverId}
                                onClose={() => toggleFiles(session.tabId)}
                            />
                        </div>
                    </>
                )}

                {aiOpened && session.type === 'remote' && (
                    <div
                        className={`absolute inset-0 z-20 flex-col overflow-hidden border-t border-border md:static md:z-auto md:shrink-0 md:border-l md:border-t-0 ${
                            showAi ? 'flex' : 'hidden'
                        } ${aiWide ? 'md:w-[48%]' : 'md:w-80 lg:w-[26rem]'}`}
                    >
                        <AskAiPanel
                            paneId={session.sessionId}
                            serverId={session.serverId}
                            serverName={session.serverName}
                            readScreen={() => screenReaders.current.get(activeShellId)?.() ?? ''}
                            // One line, control characters removed: pasted, never run.
                            onInsert={(code) =>
                                keyHandlers.current.get(activeShellId)?.(pasteSafe(code))
                            }
                            onWide={(wide) => {
                                setAiWide(wide);
                                nudgeResize();
                            }}
                            onClose={() => {
                                setShowAi(false);
                                nudgeResize();
                            }}
                        />
                    </div>
                )}

                {showMetrics && session.type !== 'local' && (
                    <>
                        <div className="hidden md:flex w-72 lg:w-80 xl:w-96 shrink-0 flex-col border-l border-border overflow-hidden">
                            <LiveMetricsPanel
                                serverId={session.serverId}
                                enabled={metricsPolling}
                                onClose={() => {
                                    setShowMetrics(false);
                                    nudgeResize();
                                }}
                            />
                        </div>
                        <div className="absolute inset-0 z-20 overflow-hidden border-t border-border md:hidden">
                            <LiveMetricsPanel
                                serverId={session.serverId}
                                enabled={metricsPolling}
                                onClose={() => {
                                    setShowMetrics(false);
                                    nudgeResize();
                                }}
                            />
                        </div>
                    </>
                )}
            </div>

            {/* Quick-tools strip — SSH only, sits above the keyboard */}
            {showToolbar && session.type !== 'local' && (
                <TerminalToolbar
                    onKey={(key) => keyHandlers.current.get(activeShellId)?.(key)}
                    onClose={() => {
                        setShowToolbar(false);
                        nudgeResize();
                    }}
                />
            )}

            {showKeyboard && session.type !== 'local' && (
                <VirtualKeyboard onKey={(key) => keyHandlers.current.get(activeShellId)?.(key)} />
            )}
        </div>
    );
}
