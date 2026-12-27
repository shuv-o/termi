import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Accounts, FIRST_UID } from '../accounts.js';
import { nameservers, rules } from '../firewall.js';
import { commandLine, programArgs, programEnv } from '../programs.js';
import { startRelay } from '../relay.js';

describe('accounts', () => {
    let dir: string;
    beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'termi-runner-'))));
    afterEach(() => rmSync(dir, { recursive: true }));

    it('gives each person their own user id and private home, and keeps them', () => {
        const a = new Accounts(dir, false).for('user_a');
        const later = new Accounts(dir, false);
        const b = later.for('user_b');
        expect(a.uid).toBe(FIRST_UID);
        expect(b.uid).toBe(FIRST_UID + 1);
        expect(b.home).not.toBe(a.home);
        expect(later.for('user_a')).toEqual(a);
        expect(statSync(a.home).mode & 0o777).toBe(0o700);
        expect(statSync(join(dir, 'users.json')).mode & 0o777).toBe(0o600);
    });

    it('refuses ids that could leave the folder, and a damaged list', () => {
        const accounts = new Accounts(dir, false);
        for (const id of ['', '../x', 'a/b', 'a b', 'a\n']) {
            expect(() => accounts.for(id)).toThrow();
        }
        expect(accounts.for('constructor').uid).toBe(FIRST_UID);
        writeFileSync(join(dir, 'users.json'), '{');
        expect(() => new Accounts(dir, false)).toThrow();
    });
});

describe('programs', () => {
    const account = { uid: 20_001, home: '/data/homes/20001' };

    it('drops root for good before anything of the user runs', () => {
        const line = commandLine('claude', account, 22083, true);
        expect(line[0]).toBe('setpriv');
        for (const flag of ['--reuid=20001', '--regid=20001', '--clear-groups', '--no-new-privs'])
            expect(line.indexOf(flag)).toBeGreaterThan(0);
        expect(line.indexOf('--bounding-set=-all')).toBeLessThan(line.indexOf('sh'));
    });

    it('passes no secret of Termi, and none on the command line', () => {
        process.env.AGENT_RUNNER_SECRET = 'the-secret';
        const env = programEnv(account, 'mcp-token', '/usr/bin');
        expect(JSON.stringify(env)).not.toContain('the-secret');
        for (const tool of ['claude', 'codex'] as const)
            expect(commandLine(tool, account, 1, true).join(' ')).not.toContain('mcp-token');
        delete process.env.AGENT_RUNNER_SECRET;
    });

    it('gives Claude Code only Termi as a way to run things', () => {
        const args = programArgs('claude', 22083);
        const tools = args[args.indexOf('--tools') + 1].split(',');
        for (const t of ['Bash', 'Edit', 'Write', 'Read']) expect(tools).not.toContain(t);
        expect(args).toContain('--strict-mcp-config');
        expect(args.join(' ')).not.toMatch(/skip-permissions|bypass/);
    });

    it('lets Codex sign in with an API key only', () => {
        const toml = readFileSync(join(__dirname, '../../etc/codex-requirements.toml'), 'utf8');
        expect(toml).toContain('allowed_login_methods = ["api"]');
    });
});

describe('firewall', () => {
    it('refuses private networks before it allows the web', () => {
        const text = rules(22083, nameservers('nameserver 127.0.0.11\nnameserver 10.0.0.2\n'));
        const at = (s: string) => text.indexOf(s);
        expect(at('dport 22083 accept')).toBeGreaterThan(0);
        expect(at('10.0.0.0/8')).toBeLessThan(at('dport { 80, 443 } accept'));
        expect(text).toContain('ip daddr { 127.0.0.11, 10.0.0.2 }');
        expect(text).toMatch(/\{ 80, 443 \} accept\s+reject/);
    });
});

describe('relay', () => {
    let web: Server;
    let relay: Server;
    const seen: { url?: string; headers: Record<string, unknown>; body: string }[] = [];
    const base = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    beforeEach(async () => {
        seen.length = 0;
        web = createServer((req, res) => {
            let body = '';
            req.on('data', (c) => (body += c));
            req.on('end', () => {
                seen.push({ url: req.url, headers: req.headers, body });
                res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'a=b' });
                res.end('{"ok":true}');
            });
        });
        await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
        relay = await startRelay(base(web), 0);
    });
    afterEach(() => {
        web.close();
        relay.close();
    });

    it('passes on only the MCP endpoint, and only what it needs', async () => {
        const res = await fetch(`${base(relay)}/mcp`, {
            method: 'POST',
            headers: {
                authorization: 'Bearer t',
                cookie: 'session=x',
                'x-forwarded-for': '1.1.1.1',
            },
            body: '{}',
        });
        expect(await res.json()).toEqual({ ok: true });
        expect(res.headers.get('set-cookie')).toBeNull();
        expect(seen[0].url).toBe('/api/mcp');
        expect(seen[0].headers.authorization).toBe('Bearer t');
        expect(seen[0].headers.cookie).toBeUndefined();
        expect(seen[0].headers['x-forwarded-for']).toBeUndefined();
        for (const path of ['/', '/api/servers', '/mcp/../api/servers', '/mcp?x'])
            expect((await fetch(base(relay) + path, { method: 'POST' })).status).toBe(404);
        expect((await fetch(`${base(relay)}/mcp`)).status).toBe(405);
        expect(seen).toHaveLength(1);
    });
});
