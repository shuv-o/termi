'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, SendHorizontal, ShieldCheck, Sparkles, Square, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { IconButton } from '@/components/ui/icon-button';
import { Textarea } from '@/components/ui/textarea';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { CLI_TOOL_IDS, CLI_TOOLS, type CliToolId } from '@/lib/ai/cli-tools';
import { useAgentServers } from '@/lib/ai/useAgentServers';
import { useAiStatus, useAssistant } from '@/lib/ai/useAssistant';
import { useLocalCli } from '@/lib/ai/useLocalCli';
import { AgentConsent } from './AgentAccess';
import { AiMessageView } from './AiReply';
import { CliAgent } from './CliAgent';

/**
 * AI, docked beside a terminal: Termi's assistant, or Claude Code / Codex
 * running on the Termi server or, in the desktop app, on the user's computer.
 * Either works on the user's servers from there.
 *
 * The assistant can attach the recent output (on by default); the server
 * removes secrets before anything leaves Termi. On the user's own servers it
 * can be allowed to do the work itself, asking first. Otherwise a suggested
 * command is pasted into the terminal without running it.
 */

const QUICK = ['Explain this output', 'Why did the last command fail?', 'How do I fix this?'];
const TASKS = [
    'Fix the error on screen',
    'What is using the most disk space?',
    'Check that everything on this server is healthy',
];

type Engine = 'termi' | CliToolId;
const ENGINE_KEY = 'termi-ai-engine';
const savedEngine = (): Engine => {
    try {
        const v = localStorage.getItem(ENGINE_KEY);
        return v === 'claude' || v === 'codex' ? v : 'termi';
    } catch {
        return 'termi';
    }
};

export default function AskAiPanel({
    paneId,
    serverId,
    serverName,
    readScreen,
    onInsert,
    onClose,
    onWide,
}: {
    /** This terminal: its Claude Code session is found again after a reload. */
    paneId: string;
    serverId: string;
    serverName: string;
    readScreen: () => string;
    onInsert: (text: string) => void;
    onClose: () => void;
    /** Claude Code and Codex draw a whole screen and need more room. */
    onWide?: (wide: boolean) => void;
}) {
    const { status } = useAiStatus();
    const { conversationId, messages, sending, working, error, redacted, send, stop, answer } =
        useAssistant();
    const { servers, setEnabled } = useAgentServers();
    // The assistant works only on the user's own servers; elsewhere it can talk.
    const own = servers?.find((x) => x.id === serverId && !x.needsKey) ?? null;
    const [asking, setAsking] = useState(false);
    const [accessError, setAccessError] = useState<string | null>(null);
    const [engine, setEngine] = useState<Engine>(savedEngine);
    // The desktop app can run the user's own; elsewhere it takes the runner.
    const local = useLocalCli(engine !== 'termi');
    // One chosen earlier may not be offered (any more).
    const offered = local.possible ? CLI_TOOL_IDS : (status?.cliTools ?? []);
    const shown: Engine = engine !== 'termi' && offered.includes(engine) ? engine : 'termi';
    const onWideRef = useRef(onWide);
    onWideRef.current = onWide;
    useEffect(() => onWideRef.current?.(shown !== 'termi'), [shown]);
    const [opened, setOpened] = useState<CliToolId[]>([]);
    if (shown !== 'termi' && !opened.includes(shown)) setOpened([...opened, shown]);
    const choose = (next: Engine) => {
        setEngine(next);
        try {
            localStorage.setItem(ENGINE_KEY, next);
        } catch {
            /* private window */
        }
    };
    const allow = async (on: boolean) => {
        setAsking(false);
        setAccessError(await setEnabled(serverId, on));
    };
    const [draft, setDraft] = useState('');
    const [withScreen, setWithScreen] = useState(true);
    const endRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        endRef.current?.scrollIntoView({ block: 'end' });
    }, [messages, asking]);

    const ask = (text: string) => {
        if (!text.trim()) return;
        setDraft('');
        void send(text, {
            screen: withScreen ? readScreen() : null,
            serverId,
            agent: !!own?.enabled,
        });
    };

    return (
        <div className="flex h-full min-h-0 flex-col bg-card">
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
                <Sparkles className="h-4 w-4 text-primary" />
                <Select value={shown} onValueChange={(v) => choose(v as Engine)}>
                    <SelectTrigger
                        aria-label="Which AI to use"
                        className="h-8 min-w-0 flex-1 border-transparent bg-transparent px-2 font-medium sm:h-8"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="termi">Assistant (your AI model)</SelectItem>
                        {offered.map((t) => (
                            <SelectItem key={t} value={t}>
                                {CLI_TOOLS[t].name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                {conversationId && shown === 'termi' && (
                    <IconButton
                        size="sm"
                        label="Open in Assistant"
                        icon={ExternalLink}
                        href={`/panel/assistant?c=${encodeURIComponent(conversationId)}`}
                    />
                )}
                <IconButton size="sm" label="Close" icon={X} onClick={onClose} />
            </div>

            {/* Kept when another one is chosen: switching must not end a session. */}
            {status &&
                servers &&
                opened.map((tool) => (
                    <div
                        key={tool}
                        className={shown === tool ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
                    >
                        <CliAgent
                            tool={tool}
                            place={
                                !local.possible
                                    ? 'server'
                                    : !local.installed
                                      ? 'looking'
                                      : local.installed[tool]
                                        ? 'here'
                                        : status.cliTools.includes(tool)
                                          ? 'server'
                                          : 'missing'
                            }
                            lookAgain={local.look}
                            paneId={paneId}
                            serverId={serverId}
                            serverName={serverName}
                            servers={servers}
                            setEnabled={setEnabled}
                        />
                    </div>
                ))}
            {shown !== 'termi' ? null : status && !status.available ? (
                <div className="space-y-3 p-4 text-sm">
                    <p className="font-medium">The assistant isn&apos;t set up yet</p>
                    <p className="text-muted-foreground">
                        {status.problem ??
                            'Add your own Anthropic or OpenAI key (or a compatible endpoint) in Settings, or ask the person who runs this Termi to set one up for everyone.'}
                    </p>
                    <Button size="sm" asChild>
                        <Link href="/panel/settings?section=ai">Set up the assistant</Link>
                    </Button>
                </div>
            ) : (
                <>
                    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                        {messages.length === 0 && (
                            <div className="space-y-3">
                                <p className="text-sm text-muted-foreground">
                                    {own?.enabled
                                        ? `Say what you want done on ${serverName}. It works on it here and asks before changing anything.`
                                        : "Ask about what's on screen, or describe what you want to do and get the command for it."}
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    {(own?.enabled ? TASKS : QUICK).map((q) => (
                                        <button
                                            key={q}
                                            type="button"
                                            onClick={() => ask(q)}
                                            className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        >
                                            {q}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        {messages.map((m) => (
                            <AiMessageView
                                key={m.id}
                                message={m}
                                onInsert={onInsert}
                                onAnswer={working ? answer : undefined}
                            />
                        ))}
                        {asking && (
                            <AgentConsent
                                serverName={serverName}
                                onAllow={() => allow(true)}
                                onCancel={() => setAsking(false)}
                            />
                        )}
                        {(error ?? accessError) && (
                            <p role="alert" className="text-sm text-danger">
                                {error ?? accessError}
                            </p>
                        )}
                        <div ref={endRef} />
                    </div>

                    <form
                        className="space-y-2 border-t border-border p-3"
                        onSubmit={(e) => {
                            e.preventDefault();
                            ask(draft);
                        }}
                    >
                        <Textarea
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    ask(draft);
                                }
                            }}
                            rows={2}
                            placeholder={
                                own?.enabled
                                    ? 'Describe what you want done'
                                    : 'Ask, or describe a command you need'
                            }
                            aria-label="Message the assistant"
                            className="resize-none text-sm"
                        />
                        {own && (
                            <label className="flex items-center gap-2 text-xs">
                                <Switch
                                    checked={own.enabled}
                                    disabled={working}
                                    onCheckedChange={(on) =>
                                        on ? setAsking(true) : void allow(false)
                                    }
                                />
                                Let it work on this server
                            </label>
                        )}
                        <div className="flex items-center gap-2">
                            <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
                                <Checkbox
                                    checked={withScreen}
                                    onCheckedChange={(v) => setWithScreen(v === true)}
                                />
                                Include terminal output
                            </label>
                            {sending ? (
                                <Button type="button" size="sm" variant="outline" onClick={stop}>
                                    <Square />
                                    Stop
                                </Button>
                            ) : (
                                <Button type="submit" size="sm" disabled={!draft.trim()}>
                                    <SendHorizontal />
                                    Send
                                </Button>
                            )}
                        </div>
                        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                            {redacted > 0
                                ? `${redacted} secret${redacted === 1 ? '' : 's'} removed before sending.`
                                : 'Passwords and keys are removed before anything is sent.'}
                        </p>
                    </form>
                </>
            )}
        </div>
    );
}
