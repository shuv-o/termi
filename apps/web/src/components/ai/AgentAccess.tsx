'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';

/** Asked once per server, before the agent can run anything there. */
export function AgentConsent({
    serverName,
    onAllow,
    onCancel,
}: {
    serverName: string;
    onAllow: () => Promise<unknown>;
    onCancel: () => void;
}) {
    const [busy, setBusy] = useState(false);
    return (
        <section
            aria-label="Let the assistant work on this server"
            className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm"
        >
            <p className="font-medium">Let the assistant work on {serverName}?</p>
            <ul className="ml-4 list-disc space-y-1 text-muted-foreground">
                <li>It can look around by itself: list files, read logs, check services.</li>
                <li>
                    It asks before changing anything, and always before deleting, using sudo or
                    writing a file.
                </li>
                <li>
                    What it reads goes to your AI provider, with the secrets Termi recognises
                    removed first.
                </li>
                <li>Everything it runs is logged. You can stop it or turn this off any time.</li>
            </ul>
            <div className="flex flex-wrap gap-2">
                <Button
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                        setBusy(true);
                        await onAllow();
                        setBusy(false);
                    }}
                >
                    Allow on this server
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
                    Not now
                </Button>
            </div>
        </section>
    );
}
