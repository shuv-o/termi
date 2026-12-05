import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Client, ConnectConfig } from 'ssh2';

const dialed: string[] = [];

vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'u1' }) }));
vi.mock('@/lib/security/rate-limit', () => ({
    connectionTestRateLimit: async () => ({ allowed: true }),
}));
vi.mock('@/lib/services/keychain.service', () => ({
    withKeychainCredentials: async (data: unknown) => data,
}));
// The name passes the check as 203.0.113.7; a second lookup could answer otherwise.
vi.mock('@/lib/security/ssrf', () => ({
    validateHost: async () => ({ valid: true, address: '203.0.113.7' }),
    validateJumpTargetHost: () => ({ valid: true }),
}));
vi.mock('@/lib/services/server.service', () => ({
    assertValidJumpHost: async () => {},
    JumpHostError: class extends Error {},
    loadJump: async () => ({ host: 'bastion.example', port: 22, username: 'j' }),
}));
vi.mock('@/lib/services/metrics.service', () => ({ checkReachabilityVia: async () => ({}) }));
vi.mock('@/lib/services/ssh-jump', () => ({
    connectSSH: (client: Client, cc: ConnectConfig) => {
        dialed.push(cc.host!);
        queueMicrotask(() => client.emit('error', new Error('stop')));
    },
}));

const { POST } = await import('./route');

function post(body: object) {
    return POST(
        new Request('http://localhost/api/servers/test', {
            method: 'POST',
            body: JSON.stringify(body),
        }),
    );
}

describe('POST /api/servers/test (SSH)', () => {
    beforeEach(() => {
        dialed.length = 0;
    });

    it('dials the address that passed the SSRF check, not the name again', async () => {
        await post({ host: 'rebind.example', port: 22, protocol: 'SSH', username: 'root', password: 'x' });
        expect(dialed).toEqual(['203.0.113.7']);
    });

    it('passes the name through a jump host, which resolves it itself', async () => {
        await post({
            host: 'internal.example',
            port: 22,
            protocol: 'SSH',
            username: 'root',
            password: 'x',
            jumpServerId: 'j1',
        });
        expect(dialed).toEqual(['internal.example']);
    });
});
