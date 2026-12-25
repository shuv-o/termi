'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { BookKey, Eye, EyeOff, Key, KeySquare, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { useCachedFetch } from '@/lib/hooks/useCachedFetch';
import { PrivateKeyField } from './PrivateKeyField';
import { Segmented } from './Segmented';
import { isSshLike, type SignInMethod, type StoredCredentials } from './types';
import type { ServerFormState } from './useServerForm';

const METHODS = [
    { value: 'password', label: 'Password', icon: Lock },
    { value: 'key', label: 'SSH key', icon: Key },
    { value: 'securityKey', label: 'Security key', icon: KeySquare },
    { value: 'saved', label: 'Saved login', icon: BookKey },
] as const satisfies readonly { value: SignInMethod; label: string; icon: React.ElementType }[];

/** Written out in full so Tailwind sees the classes. */
const METHOD_COLUMNS: Record<number, string> = {
    2: 'grid-cols-2',
    3: 'grid-cols-3',
    4: 'grid-cols-2 sm:grid-cols-4',
};

/** Password/passphrase input with a reveal toggle. */
function SecretInput({
    label,
    hint,
    value,
    onChange,
    placeholder,
}: {
    label: string;
    hint?: string;
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
}) {
    const id = useId();
    const [visible, setVisible] = useState(false);
    return (
        <div className="flex flex-col gap-1.5">
            <Label htmlFor={id}>
                {label}
                {hint && <span className="font-normal text-muted-foreground"> {hint}</span>}
            </Label>
            <div className="relative">
                <Input
                    id={id}
                    type={visible ? 'text' : 'password'}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    className="pr-10"
                    placeholder={placeholder}
                    // This is the server's password, not the user's Termi one.
                    autoComplete="new-password"
                />
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={visible ? `Hide ${label}` : `Show ${label}`}
                    onClick={() => setVisible(!visible)}
                    className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                    {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
            </div>
        </div>
    );
}

/** How to sign in, and everything that way needs: username, secret, saved login. */
export function SignInFields({
    state,
    storedCreds,
}: {
    state: ServerFormState;
    storedCreds: StoredCredentials;
}) {
    const {
        form,
        update,
        keychainEntries,
        signIn,
        setSignIn,
        selectedKeychainId,
        selectKeychain,
        saveToKeychain,
        setSaveToKeychain,
        keychainLabel,
        setKeychainLabel,
    } = state;
    const id = useId();
    const keepStored = 'Saved. Leave blank to keep it.';

    // Security keys sign in interactive SSH terminals only.
    const skAllowed = form.protocol === 'SSH';
    const { data: skData } = useCachedFetch<{ keys: { id: string; label: string }[] }>(
        skAllowed ? '/api/ssh-security-keys' : null,
    );
    const securityKeys = skData?.keys ?? [];
    const methods = METHODS.filter(
        (m) =>
            (m.value !== 'securityKey' || skAllowed) &&
            (m.value !== 'key' || isSshLike(form.protocol)),
    );

    return (
        <div className="space-y-4">
            <Segmented
                label="Sign in with"
                options={methods}
                value={signIn}
                onChange={setSignIn}
                className={METHOD_COLUMNS[methods.length]}
            />

            <div className="grid gap-4 sm:grid-cols-2">
                {signIn === 'saved' && (
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor={`${id}-login`}>Saved login</Label>
                        <Select
                            value={selectedKeychainId}
                            onValueChange={selectKeychain}
                            disabled={keychainEntries.length === 0}
                        >
                            <SelectTrigger id={`${id}-login`}>
                                <SelectValue placeholder="Choose a login" />
                            </SelectTrigger>
                            <SelectContent>
                                {keychainEntries.map((k) => (
                                    <SelectItem key={k.id} value={k.id}>
                                        {k.label}
                                        <span className="ml-2 text-xs text-muted-foreground">
                                            {k.username}, {k.hasPrivateKey ? 'SSH key' : 'password'}
                                        </span>
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {keychainEntries.length === 0 && (
                            <p className="text-xs text-muted-foreground">
                                None yet.{' '}
                                <Link href="/panel/keychain" className="text-primary underline">
                                    Add one in Keys &amp; passwords
                                </Link>
                            </p>
                        )}
                    </div>
                )}

                <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${id}-username`}>Username</Label>
                    <Input
                        id={`${id}-username`}
                        value={form.username}
                        onChange={(e) => update({ username: e.target.value })}
                        placeholder={form.protocol === 'RDP' ? 'Administrator' : 'root'}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        required
                    />
                </div>

                {signIn === 'password' && (
                    <SecretInput
                        label="Password"
                        value={form.password}
                        onChange={(password) => update({ password })}
                        placeholder={storedCreds.hasPassword ? keepStored : undefined}
                    />
                )}

                {signIn === 'key' && (
                    <SecretInput
                        label="Key passphrase"
                        hint="(if it has one)"
                        value={form.passphrase}
                        onChange={(passphrase) => update({ passphrase })}
                        placeholder={storedCreds.hasPassphrase ? keepStored : undefined}
                    />
                )}

                {signIn === 'securityKey' && (
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor={`${id}-sk`}>Security key</Label>
                        <Select
                            value={form.securityKeyId}
                            onValueChange={(securityKeyId) => update({ securityKeyId })}
                            disabled={securityKeys.length === 0}
                        >
                            <SelectTrigger id={`${id}-sk`}>
                                <SelectValue placeholder="Choose a key" />
                            </SelectTrigger>
                            <SelectContent>
                                {securityKeys.map((k) => (
                                    <SelectItem key={k.id} value={k.id}>
                                        {k.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {securityKeys.length === 0 && (
                            <p className="text-xs text-muted-foreground">
                                None yet.{' '}
                                <Link href="/panel/keychain" className="text-primary underline">
                                    Add one in Keys &amp; passwords
                                </Link>
                            </p>
                        )}
                    </div>
                )}
            </div>

            {signIn === 'key' && (
                <>
                    <PrivateKeyField
                        value={form.privateKey}
                        onChange={(privateKey) => update({ privateKey })}
                        stored={storedCreds.hasPrivateKey}
                    />
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor={`${id}-certificate`}>
                            Certificate{' '}
                            <span className="font-normal text-muted-foreground">
                                (only if your CA signs keys: the -cert.pub file)
                            </span>
                        </Label>
                        <Textarea
                            id={`${id}-certificate`}
                            value={form.certificate}
                            onChange={(e) => update({ certificate: e.target.value })}
                            placeholder="ssh-ed25519-cert-v01@openssh.com AAAA…"
                            rows={1}
                            spellCheck={false}
                            className="data min-h-9 text-xs"
                        />
                    </div>
                </>
            )}

            {signIn === 'securityKey' && (
                <p className="text-xs text-muted-foreground">
                    You&apos;ll touch the key each time a terminal connects. The server must list it
                    in authorized_keys and allow it in sshd_config.
                </p>
            )}

            {(signIn === 'password' || signIn === 'key') && (
                <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
                    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-muted-foreground">
                        <Checkbox
                            checked={saveToKeychain}
                            onCheckedChange={(v) => setSaveToKeychain(v === true)}
                            className="h-4 w-4"
                        />
                        Save this login to reuse on other servers
                    </label>
                    {saveToKeychain && (
                        <Input
                            aria-label="Name for the saved login"
                            value={keychainLabel}
                            onChange={(e) => setKeychainLabel(e.target.value)}
                            placeholder="Name, e.g. Production root"
                            className="sm:w-60"
                            required
                        />
                    )}
                </div>
            )}
        </div>
    );
}
