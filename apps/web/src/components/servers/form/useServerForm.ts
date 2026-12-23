'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { useCachedFetch } from '@/lib/hooks/useCachedFetch';
import {
    EMPTY_SERVER_FORM,
    defaultPorts,
    isSshLike,
    type Group,
    type KeychainEntry,
    type ProtocolValue,
    type ServerFormValues,
    type SignInMethod,
    type TestStatus,
} from './types';

/** Changing any of these makes an earlier connection test meaningless. */
const TESTED_FIELDS: (keyof ServerFormValues)[] = [
    'protocol',
    'host',
    'port',
    'username',
    'authMethod',
    'password',
    'privateKey',
    'passphrase',
    'certificate',
    'jumpServerId',
];

/**
 * Form state shared by the Add Server and Edit Server pages: field values,
 * keychain selection, and the connection test.
 */
export function useServerForm(initialValues?: Partial<ServerFormValues>) {
    const [form, setForm] = useState<ServerFormValues>({
        ...EMPTY_SERVER_FORM,
        ...initialValues,
    });

    // Groups and keychain entries share their cache with the Groups/Keychain
    // pages, so opening this form reuses lists that are usually already loaded.
    const { data: groupsData } = useCachedFetch<{ groups: Group[] }>('/api/groups');
    const groups = groupsData?.groups ?? [];
    const { data: keychainData } = useCachedFetch<{ entries: KeychainEntry[] }>('/api/keychain');
    const keychainEntries = useMemo(() => keychainData?.entries ?? [], [keychainData]);

    const [useSaved, setUseSaved] = useState(false);
    const [selectedKeychainId, setSelectedKeychainId] = useState('');
    const [saveToKeychain, setSaveToKeychain] = useState(false);
    const [keychainLabel, setKeychainLabel] = useState('');

    const [testStatus, setTestStatus] = useState<TestStatus>('idle');
    const [testResult, setTestResult] = useState<{ latency?: number; error?: string } | null>(null);

    /** Bumped whenever a test's answer would no longer describe the form. */
    const testRun = useRef(0);
    const resetTest = useCallback(() => {
        testRun.current++;
        setTestStatus('idle');
        setTestResult(null);
    }, []);

    const update = useCallback(
        (fields: Partial<ServerFormValues>) => {
            setForm((f) => ({ ...f, ...fields }));
            if (TESTED_FIELDS.some((k) => k in fields)) resetTest();
        },
        [resetTest],
    );

    /** Replaces every field at once — used when edit mode loads the server. */
    const replace = useCallback((values: ServerFormValues) => setForm(values), []);

    const changeProtocol = useCallback(
        (protocol: ProtocolValue) => {
            const { authMethod } = form;
            const supported =
                authMethod === 'password' ||
                (authMethod === 'key' ? isSshLike(protocol) : protocol === 'SSH');
            update({
                protocol,
                // SSH and SCP are the same server, so a custom port still holds.
                ...(isSshLike(protocol) && isSshLike(form.protocol)
                    ? {}
                    : { port: defaultPorts[protocol] }),
                // A saved login keeps its own type; only typed-in ones switch.
                ...(supported || useSaved ? {} : { authMethod: 'password' as const }),
            });
        },
        [form, useSaved, update],
    );

    const signIn: SignInMethod = useSaved ? 'saved' : form.authMethod;
    const setSignIn = useCallback(
        (method: SignInMethod) => {
            setUseSaved(method === 'saved');
            if (method !== 'saved') {
                setSelectedKeychainId('');
                update({ authMethod: method });
            } else {
                resetTest();
            }
        },
        [update, resetTest],
    );

    /**
     * Picks a keychain entry. Only its username and auth type come to the
     * browser; the secret stays on the server, which resolves `keychainId`
     * when the server is saved or tested.
     */
    const selectKeychain = useCallback(
        (id: string) => {
            const entry = keychainEntries.find((k) => k.id === id);
            if (!entry) return;
            setSelectedKeychainId(id);
            update({
                username: entry.username,
                password: '',
                privateKey: '',
                passphrase: '',
                authMethod: entry.hasPrivateKey ? 'key' : 'password',
            });
        },
        [keychainEntries, update],
    );

    /** The keychain entry to send instead of secrets, when one is in use. */
    const keychainId = useSaved && selectedKeychainId ? selectedKeychainId : undefined;

    /** Something to pick before this can be saved, which `required` can't check. */
    const missing =
        useSaved && !keychainId
            ? 'Choose a saved login, or sign in another way.'
            : signIn === 'securityKey' && !form.securityKeyId
              ? 'Choose a security key, or sign in another way.'
              : null;

    const isSSHProto = isSshLike(form.protocol);
    const hasAuth =
        !!keychainId ||
        (form.authMethod === 'password' ? !!form.password.trim() : !!form.privateKey.trim());
    const canTest = !!(
        form.host.trim() &&
        form.port > 0 &&
        !missing &&
        // Only SSH and SCP are tested by signing in; the rest by reaching the
        // port. A security key needs someone to touch it: nobody is, in a test.
        (!isSSHProto || (form.username.trim() && signIn !== 'securityKey' && hasAuth))
    );

    const runTest = useCallback(async () => {
        if (!canTest) return;
        const run = ++testRun.current;
        const settle = (status: TestStatus, result: { latency?: number; error?: string }) => {
            if (run !== testRun.current) return; // the form changed meanwhile
            setTestStatus(status);
            setTestResult(result);
        };
        setTestStatus('testing');
        setTestResult(null);
        try {
            const res = await fetch('/api/servers/test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    host: form.host,
                    port: form.port,
                    protocol: form.protocol,
                    username: form.username,
                    password: form.authMethod === 'password' ? form.password : undefined,
                    privateKey: form.authMethod === 'key' ? form.privateKey : undefined,
                    passphrase: form.authMethod === 'key' ? form.passphrase : undefined,
                    certificate:
                        form.authMethod === 'key' && form.certificate.trim()
                            ? form.certificate
                            : undefined,
                    jumpServerId:
                        form.protocol !== 'TELNET' && form.jumpServerId
                            ? form.jumpServerId
                            : undefined,
                    keychainId,
                }),
            });
            const data = await res.json();
            if (data.success) settle('success', { latency: data.latency });
            else settle('failed', { error: data.error });
        } catch {
            settle('failed', { error: 'Network error' });
        }
    }, [canTest, form, keychainId]);

    /**
     * Persists the entered credentials as a keychain entry, when the user asked
     * for it. Failure is non-fatal — the server save still goes ahead.
     */
    const persistToKeychain = useCallback(async () => {
        if (useSaved || form.authMethod === 'securityKey') return;
        if (!saveToKeychain || !keychainLabel.trim()) return;
        try {
            await fetch('/api/keychain', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    label: keychainLabel.trim(),
                    username: form.username,
                    password:
                        form.authMethod === 'password' && form.password.trim()
                            ? form.password
                            : undefined,
                    privateKey:
                        form.authMethod === 'key' && form.privateKey.trim()
                            ? form.privateKey
                            : undefined,
                    passphrase:
                        form.authMethod === 'key' && form.passphrase.trim()
                            ? form.passphrase
                            : undefined,
                }),
            });
        } catch {
            // keychain save failure is non-fatal
        }
    }, [useSaved, saveToKeychain, keychainLabel, form]);

    return {
        form,
        update,
        replace,
        groups,
        keychainEntries,
        signIn,
        setSignIn,
        selectedKeychainId,
        selectKeychain,
        missing,
        keychainId,
        saveToKeychain,
        setSaveToKeychain,
        keychainLabel,
        setKeychainLabel,
        persistToKeychain,
        changeProtocol,
        isSSHProto,
        canTest,
        testStatus,
        testResult,
        runTest,
    };
}

export type ServerFormState = ReturnType<typeof useServerForm>;
