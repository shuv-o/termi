/**
 * Multi-Server Broadcast Service
 *
 * Runs one shell command across every SSH server in a group, in parallel
 * (capped), via the shared SSH connection pool used by metrics/monitoring —
 * NOT through the interactive terminal session system in apps/gateway.
 */

import type { Client } from 'ssh2';
import { prisma } from '@/lib/db';
import { pinOf } from '@/lib/security/host-key';
import { decryptCredentials } from '@/lib/crypto/credentials';
import { sshPool, type SSHPoolConfig } from './ssh-pool';
import { loadJump } from './server.service';

/** How many servers to run the command on at once. */
const CONCURRENCY = 5;
/** Give up on a single server after this long. */
const EXEC_TIMEOUT_MS = 20_000;
/** Cap captured output so one runaway command can't blow up the response. */
const MAX_OUTPUT_CHARS = 20_000;

export interface BroadcastResult {
    serverId: string;
    serverName: string;
    success: boolean;
    output: string;
    error?: string;
    exitCode: number | null;
    durationMs: number;
}

export interface BroadcastServer {
    id: string;
    name: string;
    host: string;
    port: number;
    username: string;
    password: string | null;
    privateKey: string | null;
    passphrase: string | null;
    userId: string;
    jumpServerId: string | null;
    hostKeyFingerprint: string | null;
    certificate: string | null;
}

const RUNNABLE_SELECT = {
    id: true,
    name: true,
    host: true,
    port: true,
    username: true,
    password: true,
    privateKey: true,
    passphrase: true,
    userId: true,
    jumpServerId: true,
    hostKeyFingerprint: true,
    certificate: true,
} as const;

/** Most servers one run may target. */
export const MAX_RUN_SERVERS = 50;

/**
 * The SSH servers among `ids` this user owns, in the order given. Unknown,
 * foreign and non-SSH ids are left out.
 */
export async function getRunnableServers(
    ids: string[],
    userId: string,
): Promise<BroadcastServer[]> {
    const rows = await prisma.server.findMany({
        where: { id: { in: ids.slice(0, MAX_RUN_SERVERS) }, userId, protocol: 'SSH' },
        select: RUNNABLE_SELECT,
    });
    return ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is BroadcastServer => !!r);
}

/**
 * The SSH servers in a group this user owns. Returns `null` if the group
 * doesn't exist or isn't theirs. Non-SSH servers (RDP/VNC/Telnet/SCP) are
 * excluded — there's no shell to exec a command on.
 */
export async function getBroadcastableServers(
    groupId: string,
    userId: string,
): Promise<BroadcastServer[] | null> {
    const group = await prisma.serverGroup.findFirst({
        where: { id: groupId, userId },
        select: {
            servers: {
                where: { protocol: 'SSH' },
                select: {
                    id: true,
                    name: true,
                    host: true,
                    port: true,
                    username: true,
                    password: true,
                    privateKey: true,
                    passphrase: true,
                    userId: true,
                    jumpServerId: true,
                    hostKeyFingerprint: true,
                    certificate: true,
                },
            },
        },
    });
    if (!group) return null;
    return group.servers;
}

function truncate(output: string): string {
    return output.length > MAX_OUTPUT_CHARS
        ? `${output.slice(0, MAX_OUTPUT_CHARS)}\n… (truncated)`
        : output;
}

/** A pooled SSH connection to a runnable server. Call `release` when done. */
export async function connectRunnable(
    server: BroadcastServer,
): Promise<{ client: Client; release: () => void }> {
    let creds;
    try {
        // Decrypt credentials first — the DB stores them encrypted.
        creds = decryptCredentials(
            {
                host: server.host,
                username: server.username,
                password: server.password ?? undefined,
                privateKey: server.privateKey ?? undefined,
                passphrase: server.passphrase ?? undefined,
            },
            server.userId,
        );
    } catch {
        throw new Error('Failed to decrypt credentials');
    }
    const config: SSHPoolConfig = {
        id: server.id,
        host: creds.host,
        port: server.port,
        username: creds.username,
        password: creds.password,
        privateKey: creds.privateKey,
        passphrase: creds.passphrase,
        jump: await loadJump(server.jumpServerId, server.userId),
        hostKey: pinOf(server),
        certificate: server.certificate,
    };
    const { client, key } = await sshPool.acquire(config);
    let released = false;
    return {
        client,
        release: () => {
            if (released) return;
            released = true;
            sshPool.release(key);
        },
    };
}

/** Runs `command` on one server via the pooled SSH connection. Never rejects. */
function execOne(server: BroadcastServer, command: string): Promise<BroadcastResult> {
    const started = Date.now();

    return new Promise((resolve) => {
        let release: (() => void) | undefined;

        const done = (partial: Omit<BroadcastResult, 'serverId' | 'serverName' | 'durationMs'>) => {
            release?.();
            resolve({
                serverId: server.id,
                serverName: server.name,
                durationMs: Date.now() - started,
                ...partial,
            });
        };

        connectRunnable(server)
            .then((connection) => {
                const { client } = connection;
                release = connection.release;

                const timer = setTimeout(() => {
                    done({
                        success: false,
                        output: '',
                        error: 'Command timed out',
                        exitCode: null,
                    });
                }, EXEC_TIMEOUT_MS);

                client.exec(command, (err, stream) => {
                    if (err) {
                        clearTimeout(timer);
                        done({
                            success: false,
                            output: '',
                            error: 'Failed to execute command',
                            exitCode: null,
                        });
                        return;
                    }

                    let output = '';
                    let exitCode: number | null = null;

                    stream.on('data', (chunk: Buffer) => {
                        output += chunk.toString();
                    });
                    stream.stderr.on('data', (chunk: Buffer) => {
                        output += chunk.toString();
                    });
                    stream.on('exit', (code: number | null) => {
                        exitCode = code;
                    });
                    stream.on('close', () => {
                        clearTimeout(timer);
                        done({ success: exitCode === 0, output: truncate(output), exitCode });
                    });
                    stream.on('error', () => {
                        clearTimeout(timer);
                        done({
                            success: false,
                            output: truncate(output),
                            error: 'Stream error',
                            exitCode: null,
                        });
                    });
                });
            })
            .catch((err) => {
                done({
                    success: false,
                    output: '',
                    error: `SSH connect error: ${err instanceof Error ? err.message : String(err)}`,
                    exitCode: null,
                });
            });
    });
}

/** Runs `command` on every server, at most CONCURRENCY in flight at once. */
export async function runBroadcast(
    servers: BroadcastServer[],
    command: string,
): Promise<BroadcastResult[]> {
    const results: BroadcastResult[] = [];
    for (let i = 0; i < servers.length; i += CONCURRENCY) {
        const batch = servers.slice(i, i + CONCURRENCY);
        const batchResults = await Promise.all(batch.map((s) => execOne(s, command)));
        results.push(...batchResults);
    }
    return results;
}
