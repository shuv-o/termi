'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { Activity, AlertCircle, ArrowLeft, CheckCircle2, ChevronDown, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PAGE_CONTENT_WIDTH, PageHeader } from '@/components/ui/page-header';
import { cn } from '@/lib/utils';
import { DetailsSection } from './DetailsSection';
import {
    AgentForwardingSection,
    ConnectFromSection,
    DisplaySection,
    JumpHostSection,
} from './OptionSections';
import { SignInFields } from './SignInFields';
import { parseTarget } from './target';
import {
    NO_STORED_CREDENTIALS,
    isSshLike,
    protoColors,
    protocols,
    type ProtocolValue,
    type ServerFormValues,
    type StoredCredentials,
} from './types';
import type { ServerFormState } from './useServerForm';

type ServerFormMode = 'create' | 'edit';

/** Copy that differs between adding a new server and editing an existing one. */
const MODE_COPY = {
    create: { heading: 'Add server', submit: 'Add server', submitting: 'Adding…' },
    edit: { heading: 'Edit server', submit: 'Save changes', submitting: 'Saving…' },
} satisfies Record<ServerFormMode, object>;

const SECTION = 'space-y-4 p-4 sm:p-6';

function ProtocolPicker({
    value,
    onChange,
}: {
    value: ProtocolValue;
    onChange: (p: ProtocolValue) => void;
}) {
    return (
        <div role="radiogroup" aria-label="Protocol" className="grid grid-cols-5 gap-1.5 sm:gap-2">
            {protocols.map(({ value: p, label, desc, icon: Icon }) => (
                <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={value === p}
                    title={desc}
                    onClick={() => p !== value && onChange(p)}
                    className={cn(
                        'flex flex-col items-center justify-center gap-1 rounded-lg border px-1 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:gap-2 sm:text-[13px]',
                        value === p
                            ? `${protoColors[p].pill} ${protoColors[p].ring} ring-1`
                            : 'border-border text-muted-foreground hover:bg-accent/30 hover:text-foreground',
                    )}
                >
                    <Icon className="h-4 w-4" />
                    {label}
                </button>
            ))}
        </div>
    );
}

/** What "Connection options" holds that isn't at its default, so nothing hides in it. */
function optionsInUse(form: ServerFormValues): string {
    const ssh = isSshLike(form.protocol);
    const screen = form.protocol === 'RDP' || form.protocol === 'VNC';
    return [
        form.protocol !== 'TELNET' && form.jumpServerId && 'jump host',
        form.protocol === 'SSH' && form.agentForwarding !== 'off' && 'keys forwarded',
        ssh && form.connectFrom !== 'server' && 'connects from your computer',
        screen && `${form.displayWidth} × ${form.displayHeight}`,
    ]
        .filter(Boolean)
        .join(', ');
}

/** What there is to set in "Connection options", when all of it is at its default. */
const optionNames = ({ protocol }: ServerFormValues) =>
    ({
        SSH: 'Jump host, key forwarding, where to connect from',
        SCP: 'Jump host, where to connect from',
        RDP: 'Screen size, security mode, jump host',
        VNC: 'Screen size, jump host',
        TELNET: '',
    })[protocol];

/**
 * The add/edit server form, one card. Connecting (where, sign-in, test) is the
 * main column; what to call the server and how to find it later sits beside it,
 * or below on narrow screens. Connection settings most servers don't need are
 * folded into a row underneath, and saving stays in reach at the bottom.
 *
 * Both pages render this; they differ only in `mode`, the seeded values, and
 * what `onSubmit` does with them (POST /api/servers vs PATCH /api/servers/:id).
 */
export function ServerForm({
    mode,
    state,
    serverId,
    subtitle,
    storedCreds = NO_STORED_CREDENTIALS,
    submitting,
    error,
    onSubmit,
}: {
    mode: ServerFormMode;
    state: ServerFormState;
    /** The server being edited (edit mode), so it is never its own jump host. */
    serverId?: string;
    /** Line under the heading — the server name in edit mode. */
    subtitle: string;
    storedCreds?: StoredCredentials;
    submitting: boolean;
    error: string;
    onSubmit: (e: React.FormEvent) => void;
}) {
    const copy = MODE_COPY[mode];
    const { form, update, groups, missing, testStatus, testResult } = state;
    const id = useId();
    const [showOptions, setShowOptions] = useState(false);
    const [triedToSave, setTriedToSave] = useState(false);
    const inUse = optionsInUse(form);
    const isSsh = isSshLike(form.protocol);

    /** `root@1.2.3.4:2222` or an ssh command in the host field fills the others too. */
    const splitTarget = (text: string): boolean => {
        const target = parseTarget(text);
        if (!target) return false;
        update({
            host: target.host,
            ...(target.port ? { port: target.port } : {}),
            ...(target.username ? { username: target.username } : {}),
        });
        return true;
    };

    const testHint = !form.host.trim()
        ? 'Enter a host to test the connection.'
        : state.signIn === 'securityKey'
          ? 'A security key can’t be tested here: it needs your touch when a terminal connects.'
          : isSsh && !state.canTest
            ? mode === 'edit' && state.signIn !== 'saved'
                ? `To test, enter the ${state.signIn === 'key' ? 'private key' : 'password'} again.`
                : 'Fill in the sign-in to test the connection.'
            : null;
    const problem = (triedToSave && missing) || error;

    return (
        <div className={`${PAGE_CONTENT_WIDTH} space-y-6`}>
            <PageHeader
                title={copy.heading}
                description={subtitle}
                actions={
                    // Phones already have a Back button in the top bar.
                    <Button variant="ghost" asChild className="hidden lg:inline-flex">
                        <Link href="/panel">
                            <ArrowLeft /> All servers
                        </Link>
                    </Button>
                }
            />

            <form
                method="POST"
                action="#"
                onSubmit={(e) => {
                    setTriedToSave(true);
                    if (missing) return e.preventDefault();
                    onSubmit(e);
                }}
            >
                <Card className="divide-y divide-border">
                    <div className="grid divide-y divide-border xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,1fr)] xl:divide-x xl:divide-y-0">
                        <div className="divide-y divide-border">
                            <div className={SECTION}>
                                <ProtocolPicker
                                    value={form.protocol}
                                    onChange={state.changeProtocol}
                                />
                                <div className="grid grid-cols-[minmax(0,1fr)_88px] gap-3 sm:grid-cols-[minmax(0,1fr)_112px] sm:gap-4">
                                    <div className="flex flex-col gap-1.5">
                                        <Label htmlFor={`${id}-host`}>Host or IP address</Label>
                                        <Input
                                            id={`${id}-host`}
                                            value={form.host}
                                            onChange={(e) => update({ host: e.target.value })}
                                            onPaste={(e) => {
                                                const text = e.clipboardData.getData('text');
                                                if (!form.host && splitTarget(text))
                                                    e.preventDefault();
                                            }}
                                            onBlur={() => splitTarget(form.host)}
                                            onKeyDown={(e) => {
                                                // Enter submits without leaving the field.
                                                if (e.key === 'Enter') splitTarget(form.host);
                                            }}
                                            className="font-mono"
                                            placeholder="203.0.113.10"
                                            aria-describedby={isSsh ? `${id}-host-hint` : undefined}
                                            autoFocus={mode === 'create'}
                                            autoComplete="off"
                                            autoCapitalize="none"
                                            spellCheck={false}
                                            required
                                        />
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <Label htmlFor={`${id}-port`}>Port</Label>
                                        <Input
                                            id={`${id}-port`}
                                            type="number"
                                            value={form.port || ''}
                                            onChange={(e) =>
                                                update({ port: parseInt(e.target.value) || 0 })
                                            }
                                            className="font-mono"
                                            min={1}
                                            max={65535}
                                            required
                                        />
                                    </div>
                                    {mode === 'create' && isSsh && (
                                        <p
                                            id={`${id}-host-hint`}
                                            className="col-span-2 -mt-1 text-xs text-muted-foreground"
                                        >
                                            You can paste{' '}
                                            <code className="data">root@203.0.113.10:22</code> or a
                                            whole <code className="data">ssh</code> command.
                                        </p>
                                    )}
                                </div>
                            </div>

                            <div className={SECTION}>
                                <h2 className="text-sm font-medium">Sign in with</h2>
                                <SignInFields state={state} storedCreds={storedCreds} />
                                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={state.runTest}
                                        disabled={!state.canTest || testStatus === 'testing'}
                                        className="shrink-0"
                                    >
                                        {testStatus === 'testing' ? (
                                            <Loader2 className="animate-spin" />
                                        ) : (
                                            <Activity />
                                        )}
                                        {testStatus === 'testing' ? 'Testing…' : 'Test connection'}
                                    </Button>
                                    <div aria-live="polite" className="min-w-0 text-[13px]">
                                        {testStatus === 'success' ? (
                                            <p className="flex items-start gap-2 text-success">
                                                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                                                {isSsh ? 'Signed in' : 'The port answers'}
                                                {testResult?.latency !== undefined &&
                                                    ` (${testResult.latency} ms)`}
                                                .
                                                {!isSsh &&
                                                    ' The login itself is checked when you connect.'}
                                            </p>
                                        ) : testStatus === 'failed' ? (
                                            <p className="flex min-w-0 items-start gap-2 text-danger">
                                                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                                                <span className="min-w-0 break-words">
                                                    {testResult?.error || 'The connection failed.'}
                                                </span>
                                            </p>
                                        ) : testHint ? (
                                            <p className="text-xs text-muted-foreground">
                                                {testHint}
                                            </p>
                                        ) : null}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div className="flex flex-col p-4 sm:p-6">
                            <DetailsSection
                                form={form}
                                update={update}
                                groups={groups}
                                mode={mode}
                            />
                        </div>
                    </div>

                    <div className={cn(form.protocol === 'TELNET' && 'hidden')}>
                        <button
                            type="button"
                            aria-expanded={showOptions}
                            onClick={() => setShowOptions(!showOptions)}
                            className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                        >
                            <span className="shrink-0 text-sm font-medium">Connection options</span>
                            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                                {!showOptions && (inUse || optionNames(form))}
                            </span>
                            <ChevronDown
                                className={cn(
                                    'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
                                    showOptions && 'rotate-180',
                                )}
                            />
                        </button>
                        {showOptions && (
                            <div className="grid gap-x-8 gap-y-7 px-4 pb-6 pt-2 sm:px-6 md:grid-cols-2 xl:grid-cols-3">
                                <DisplaySection form={form} update={update} />
                                {form.protocol !== 'TELNET' && (
                                    <JumpHostSection
                                        form={form}
                                        update={update}
                                        selfId={serverId}
                                    />
                                )}
                                {form.protocol === 'SSH' && (
                                    <AgentForwardingSection
                                        form={form}
                                        update={update}
                                        keychain={state.keychainEntries}
                                    />
                                )}
                                {isSsh && <ConnectFromSection form={form} update={update} />}
                            </div>
                        )}
                    </div>

                    <div className="flex flex-col gap-3 rounded-b-xl bg-card p-4 sm:flex-row sm:items-center sm:px-6 lg:sticky lg:bottom-0 lg:z-10 lg:shadow-[0_-1px_0_var(--color-border)]">
                        <div aria-live="polite" className="min-w-0 flex-1 text-[13px]">
                            {problem && (
                                <p className="flex items-start gap-2 text-danger">
                                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                                    {problem}
                                </p>
                            )}
                        </div>
                        <Button variant="ghost" asChild className="hidden sm:inline-flex">
                            <Link href="/panel">Cancel</Link>
                        </Button>
                        <Button type="submit" disabled={submitting} className="sm:min-w-32">
                            {submitting && <Loader2 className="animate-spin" />}
                            {submitting ? copy.submitting : copy.submit}
                        </Button>
                    </div>
                </Card>
            </form>
        </div>
    );
}
