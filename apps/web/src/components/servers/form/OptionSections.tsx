'use client';

import { KeyRound, Laptop, Waypoints } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { useCachedFetch } from '@/lib/hooks/useCachedFetch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Segmented } from './Segmented';
import type { RdpSecurity, ServerFormValues } from './types';

const RESOLUTION_PRESETS: [number, number, string][] = [
    [1280, 720, 'HD'],
    [1920, 1080, 'FHD'],
    [2560, 1440, '2K'],
    [3840, 2160, '4K'],
];

/** Resolution and RDP security mode — only relevant for RDP and VNC. */
export function DisplaySection({
    form,
    update,
}: {
    form: ServerFormValues;
    update: (fields: Partial<ServerFormValues>) => void;
}) {
    if (form.protocol !== 'RDP' && form.protocol !== 'VNC') return null;

    return (
        <div className="space-y-3">
            <p className="text-sm font-medium">Screen size</p>
            <div className="grid gap-3 md:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor="display-width">Width (px)</Label>
                    <Input
                        id="display-width"
                        type="number"
                        value={form.displayWidth}
                        onChange={(e) => update({ displayWidth: parseInt(e.target.value) || 1920 })}
                        className="font-mono"
                        min={640}
                        max={7680}
                    />
                </div>
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor="display-height">Height (px)</Label>
                    <Input
                        id="display-height"
                        type="number"
                        value={form.displayHeight}
                        onChange={(e) =>
                            update({ displayHeight: parseInt(e.target.value) || 1080 })
                        }
                        className="font-mono"
                        min={480}
                        max={4320}
                    />
                </div>
            </div>
            <div className="flex gap-1.5 flex-wrap">
                {RESOLUTION_PRESETS.map(([w, h, label]) => (
                    <button
                        key={label}
                        type="button"
                        onClick={() => update({ displayWidth: w, displayHeight: h })}
                        className={`px-2 py-0.5 rounded-sm text-[11px] font-medium border transition-colors ${
                            form.displayWidth === w && form.displayHeight === h
                                ? 'bg-primary/15 text-primary border-primary/30'
                                : 'border-border text-muted-foreground hover:text-foreground hover:bg-accent/30'
                        }`}
                    >
                        {label}
                    </button>
                ))}
            </div>
            {form.protocol === 'RDP' && (
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor="rdp-security">Security mode</Label>
                    <Select
                        value={form.rdpSecurity}
                        onValueChange={(v) => update({ rdpSecurity: v as RdpSecurity })}
                    >
                        <SelectTrigger id="rdp-security">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="bg-card border-border">
                            <SelectItem value="any">Any (auto-negotiate)</SelectItem>
                            <SelectItem value="rdp">RDP (classic, most compatible)</SelectItem>
                            <SelectItem value="nla">NLA (Network Level Auth)</SelectItem>
                            <SelectItem value="tls">TLS only</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            )}
        </div>
    );
}

const NO_JUMP = '__direct__';

/**
 * "Connect through" — pick one of the user's SSH servers as a jump host
 * (bastion), like `ssh -J`. Only SSH servers that are themselves reached
 * directly are offered, since only one hop is supported.
 */
export function JumpHostSection({
    form,
    update,
    selfId,
}: {
    form: ServerFormValues;
    update: (patch: Partial<ServerFormValues>) => void;
    /** The server being edited, so it is not offered as its own jump host. */
    selfId?: string;
}) {
    const { data } = useCachedFetch<{
        servers: {
            id: string;
            name: string;
            protocol: string;
            host: string;
            jumpServerId: string | null;
        }[];
    }>('/api/servers');
    const candidates = (data?.servers ?? []).filter(
        (s) => s.protocol === 'SSH' && s.id !== selfId && !s.jumpServerId,
    );
    const selected = candidates.find((s) => s.id === form.jumpServerId);

    return (
        <div className="space-y-3">
            <div className="flex items-start gap-3">
                <Waypoints className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                    <p className="text-sm font-medium">Connect through</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                        Reach a server on a private network via a bastion you have already added.
                        Its credentials are used for the first hop.
                    </p>
                </div>
            </div>
            <Select
                value={form.jumpServerId || NO_JUMP}
                onValueChange={(v) => update({ jumpServerId: v === NO_JUMP ? '' : v })}
            >
                <SelectTrigger aria-label="Jump host">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value={NO_JUMP}>Direct connection</SelectItem>
                    {candidates.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                            {s.name}
                            <span className="data ml-2 text-xs text-muted-foreground">
                                {s.host}
                            </span>
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            {selected && (form.protocol === 'RDP' || form.protocol === 'VNC') && (
                <p className="text-xs text-muted-foreground">
                    {form.protocol} through a jump host needs the gateway&apos;s{' '}
                    <code className="data">GUACD_TUNNEL_HOST</code> setting.
                </p>
            )}
            {selected ? (
                <p className="data text-xs text-muted-foreground">
                    Like <span className="text-foreground/85">ssh -J {selected.host}</span>. The
                    host above is dialed from {selected.name}, so a private address such as 10.0.0.5
                    is fine.
                </p>
            ) : (
                candidates.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                        Add the bastion as an SSH server first, then pick it here.
                    </p>
                )
            )}
        </div>
    );
}

const AGENT_MODES: { value: ServerFormValues['agentForwarding']; label: string }[] = [
    { value: 'off', label: 'Off' },
    { value: 'confirm', label: 'Ask each time' },
    { value: 'on', label: 'On' },
];

/**
 * SSH agent forwarding (`ssh -A`): lets the server use your keys — to pull
 * from git or hop to another host — while a terminal is open, without the
 * keys ever being copied to it. Only applies when you (the owner) connect.
 */
export function AgentForwardingSection({
    form,
    update,
    keychain,
}: {
    form: ServerFormValues;
    update: (patch: Partial<ServerFormValues>) => void;
    keychain: { id: string; label: string; username: string; hasPrivateKey: boolean }[];
}) {
    const keys = keychain.filter((k) => k.hasPrivateKey);
    const on = form.agentForwarding !== 'off';
    const toggleKey = (id: string, checked: boolean) =>
        update({
            agentKeychainIds: checked
                ? [...form.agentKeychainIds, id].slice(0, 10)
                : form.agentKeychainIds.filter((k) => k !== id),
        });

    return (
        <div className="space-y-3">
            <div className="flex items-start gap-3">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                    <p className="text-sm font-medium">Forward my keys</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                        Let this server use your SSH keys while a terminal is open — to pull from
                        git or reach another host — like <code className="data">ssh -A</code>. The
                        keys stay in Termi; the server only gets signatures.
                    </p>
                </div>
            </div>
            <Segmented
                label="Agent forwarding"
                options={AGENT_MODES}
                value={form.agentForwarding}
                onChange={(agentForwarding) => update({ agentForwarding })}
                className="grid-cols-3"
            />
            {on && (
                <>
                    <div className="flex flex-col gap-1.5">
                        <p className="text-xs text-muted-foreground">
                            Forwarded: this server&apos;s own login key (if it uses one)
                            {keys.length > 0 ? ', plus:' : '.'}
                        </p>
                        {keys.map((k) => (
                            <label
                                key={k.id}
                                className="flex cursor-pointer items-center gap-2 text-xs"
                            >
                                <Checkbox
                                    checked={form.agentKeychainIds.includes(k.id)}
                                    onCheckedChange={(v) => toggleKey(k.id, v === true)}
                                    className="h-4 w-4"
                                />
                                <span>{k.label}</span>
                                <span className="text-muted-foreground">{k.username}</span>
                            </label>
                        ))}
                    </div>
                    <p className="text-xs text-warning">
                        {form.agentForwarding === 'confirm'
                            ? 'You approve each use in the terminal. '
                            : ''}
                        Anyone with root on this server can use these keys while your session is
                        open. Only forward to servers you trust.
                    </p>
                </>
            )}
        </div>
    );
}

const CONNECT_FROM: { value: ServerFormValues['connectFrom']; label: string }[] = [
    { value: 'server', label: 'Termi server' },
    { value: 'device', label: 'This computer' },
    { value: 'auto', label: 'Automatic' },
];

const CONNECT_FROM_HINT: Record<ServerFormValues['connectFrom'], string> = {
    server: 'Every connection goes through the Termi server, as in the browser.',
    device: 'In the desktop app, terminals, files and port forwarding connect straight from your computer. If it can’t reach the server, the connection fails.',
    auto: 'In the desktop app, connect from your computer first and go through the Termi server if that fails.',
};

/**
 * Desktop app only, owner only: whether SSH, file transfer and tunnels to
 * this server start from the user's computer (the app's own gateway) or
 * from the Termi server. Browsers always use the Termi server.
 */
export function ConnectFromSection({
    form,
    update,
}: {
    form: ServerFormValues;
    update: (patch: Partial<ServerFormValues>) => void;
}) {
    return (
        <div className="space-y-3">
            <div className="flex items-start gap-3">
                <Laptop className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                    <p className="text-sm font-medium">Connect from</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                        {CONNECT_FROM_HINT[form.connectFrom]}
                    </p>
                </div>
            </div>
            <Segmented
                label="Connect from"
                options={CONNECT_FROM}
                value={form.connectFrom}
                onChange={(connectFrom) => update({ connectFrom })}
                className="grid-cols-3"
            />
            {form.connectFrom !== 'server' && (
                <p className="text-xs text-muted-foreground">
                    Set up the desktop app first, in Settings → Devices → This computer.
                </p>
            )}
        </div>
    );
}
