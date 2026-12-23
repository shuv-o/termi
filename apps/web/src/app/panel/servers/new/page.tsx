'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ServerForm } from '@/components/servers/form/ServerForm';
import { useServerForm } from '@/components/servers/form/useServerForm';

export default function NewServerPage() {
    const router = useRouter();
    const state = useServerForm();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setSaving(true);

        const { form } = state;
        try {
            // Optionally save credentials to keychain before creating the server.
            await state.persistToKeychain();

            const res = await fetch('/api/servers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: (form.name.trim() || form.host.trim()).slice(0, 100),
                    description: form.description || undefined,
                    groupId: form.groupId || undefined,
                    protocol: form.protocol,
                    host: form.host,
                    port: form.port,
                    username: form.username,
                    password: form.authMethod === 'password' ? form.password : undefined,
                    privateKey: form.authMethod === 'key' ? form.privateKey : undefined,
                    passphrase: form.authMethod === 'key' ? form.passphrase : undefined,
                    notes: form.notes || undefined,
                    tags: form.tags.length > 0 ? form.tags : undefined,
                    ...(form.protocol === 'RDP' || form.protocol === 'VNC'
                        ? { displayWidth: form.displayWidth, displayHeight: form.displayHeight }
                        : {}),
                    ...(form.protocol === 'RDP' ? { rdpSecurity: form.rdpSecurity } : {}),
                    ...(form.protocol !== 'TELNET' && form.jumpServerId
                        ? { jumpServerId: form.jumpServerId }
                        : {}),
                    ...(form.authMethod === 'key' && form.certificate.trim()
                        ? { certificate: form.certificate }
                        : {}),
                    ...(form.protocol === 'SSH'
                        ? {
                              agentForwarding: form.agentForwarding,
                              agentKeychainIds: form.agentKeychainIds,
                          }
                        : {}),
                    ...(form.protocol === 'SSH' || form.protocol === 'SCP'
                        ? { connectFrom: form.connectFrom }
                        : {}),
                    // The server fills the secrets from this entry itself.
                    ...(state.keychainId ? { keychainId: state.keychainId } : {}),
                    ...(form.protocol === 'SSH' &&
                    form.authMethod === 'securityKey' &&
                    form.securityKeyId
                        ? { securityKeyId: form.securityKeyId }
                        : {}),
                }),
            });
            const data = await res.json();
            if (!data.success) {
                setError(data.error || 'Failed to create server');
                setSaving(false);
                return;
            }
            router.push('/panel');
        } catch {
            setError('An error occurred. Please try again.');
            setSaving(false);
        }
    };

    return (
        <ServerForm
            mode="create"
            state={state}
            subtitle="Where it is, how you sign in, and you’re done"
            submitting={saving}
            error={error}
            onSubmit={handleSubmit}
        />
    );
}
