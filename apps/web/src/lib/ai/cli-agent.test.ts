// @vitest-environment node
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The desktop app's side of Claude Code and Codex (apps/electron/cli-agent.js). */
const { registerCliAgent, findProgram, prepare } = createRequire(import.meta.url)(
    path.resolve(__dirname, '../../../../electron/cli-agent.js'),
);

const URL_ = 'https://termi.example/api/mcp';
const token = 'T'.repeat(43);
let dir: string;
let bin: string;

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'termi-cli-'));
    bin = path.join(dir, 'bin');
    mkdirSync(bin);
    for (const tool of ['claude', 'codex']) {
        writeFileSync(path.join(bin, tool), '#!/bin/sh\n');
        chmodSync(path.join(bin, tool), 0o755);
    }
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('how the programs are started', () => {
    const start = (tool: string, file = path.join(bin, tool)) =>
        prepare(tool, { file, env: { PATH: bin }, dir: path.join(dir, 'data'), url: URL_, token });

    it('gives Claude Code only Termi and web search, and keeps the token out of sight', () => {
        const p = start('claude');
        const after = (name: string) => p.args[p.args.indexOf(name) + 1];
        expect(p.args).toContain('--strict-mcp-config');
        expect(after('--tools')).toBe('WebSearch,WebFetch,AskUserQuestion');
        const settings = JSON.parse(readFileSync(after('--settings'), 'utf8'));
        expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Bash', 'Read', 'Edit']));
        const mcp = readFileSync(after('--mcp-config'), 'utf8');
        expect(JSON.parse(mcp).mcpServers.termi.url).toBe(URL_);
        expect(p.args.join(' ') + mcp).not.toContain(token);
        expect(p.env.TERMI_MCP_TOKEN).toBe(token);
    });

    it('gives Codex its own settings, without a shell or files', () => {
        const p = start('codex');
        const config = readFileSync(path.join(p.env.CODEX_HOME, 'config.toml'), 'utf8');
        for (const line of [
            'sandbox_mode = "read-only"',
            'approval_policy = "never"',
            'shell_tool = false',
            'unified_exec = false',
            'view_image = false',
            `url = "${URL_}"`,
        ])
            expect(config).toContain(`${line}\n`);
        expect(config + p.args.join(' ')).not.toContain(token);
    });

    it.skipIf(process.platform === 'win32')('keeps its folder to the user', () => {
        const p = start('claude');
        expect(statSync(p.cwd).mode & 0o777).toBe(0o700);
    });

    it('starts what npm installs on Windows through cmd.exe', () => {
        const p = start('claude', 'C:\\Program Files\\npm\\claude.cmd');
        expect(p.file).toBe('cmd.exe');
        expect(p.args).toMatch(/^\/d \/s \/c ""C:\\Program Files\\npm\\claude\.cmd" "--strict/);
        expect(p.args.slice('/d /s /c "'.length, -1).match(/"/g)!.length % 2).toBe(0);
    });

    it.skipIf(process.platform === 'win32')('never takes a program from a relative folder', () => {
        expect(findProgram('claude', { PATH: `.:${bin}` }, dir)).toBe(path.join(bin, 'claude'));
    });
});

describe.skipIf(process.platform === 'win32')('a session', () => {
    type Handler = (event: object, ...args: unknown[]) => Promise<Record<string, unknown>>;
    interface Term {
        file: string;
        kill: () => void;
        exit: (code: number) => void;
        data: (s: string) => void;
    }
    const setUp = (guard = () => {}) => {
        const shell = path.join(dir, 'shell');
        writeFileSync(
            shell,
            `#!/bin/sh\necho hello from a profile\nPATH=${bin}\nexport PATH\neval "$2"\n`,
        );
        chmodSync(shell, 0o755);
        vi.stubEnv('SHELL', shell);
        const ended = vi.fn(async () => new Response());
        vi.stubGlobal('fetch', ended);
        const handlers: Record<string, Handler> = {};
        const terms: Term[] = [];
        const ptys = new Map<string, Term>();
        const send = vi.fn();
        const stopAll = registerCliAgent(
            { handle: (name: string, h: Handler) => (handlers[name] = h) },
            {
                remoteUrl: 'https://termi.example',
                guard,
                ptys,
                send,
                dir: path.join(dir, 'data'),
                nodePty: {
                    spawn: (file: string) => {
                        const on: { data?: (s: string) => void; exit?: (e: object) => void } = {};
                        const t = {
                            file,
                            onData: (f: (s: string) => void) => (on.data = f),
                            onExit: (f: (e: object) => void) => (on.exit = f),
                            kill: () => t.exit(1),
                            exit: (exitCode: number) => on.exit!({ exitCode }),
                            data: (s: string) => on.data!(s),
                        };
                        terms.push(t);
                        return t;
                    },
                },
            },
        );
        const start = (id: string, more: object = {}) =>
            handlers['cli-agent:start']({}, id, {
                tool: 'claude',
                token,
                cols: 80,
                rows: 24,
                ...more,
            });
        return { handlers, terms, ptys, send, ended, stopAll, start };
    };

    it('finds the programs as a terminal of the user would', async () => {
        const { handlers } = setUp();
        expect(await handlers['cli-agent:tools']({})).toEqual({ claude: true, codex: true });
        rmSync(path.join(bin, 'codex'));
        expect((await handlers['cli-agent:tools']({})).claude).toBe(true);
    });

    it('runs as a local terminal, and its access ends with it', async () => {
        const s = setUp();
        expect(await s.start('a')).toEqual({ success: true });
        expect(s.terms[0].file).toBe(path.join(bin, 'claude'));
        s.terms[0].data('hi');
        expect(s.send).toHaveBeenCalledWith('local-terminal:data', 'a', 'hi');
        expect(s.ended).not.toHaveBeenCalled();
        s.terms[0].exit(0);
        expect(s.send).toHaveBeenCalledWith('local-terminal:exit', 'a', 0);
        expect(s.ended).toHaveBeenCalledExactlyOnceWith(
            URL_,
            expect.objectContaining({
                method: 'DELETE',
                headers: { authorization: `Bearer ${token}` },
            }),
        );
        expect(s.ptys.size).toBe(0);
    });

    it('ends with the page', async () => {
        const s = setUp();
        await s.start('a');
        s.stopAll();
        expect(s.ptys.size).toBe(0);
        expect(s.ended).toHaveBeenCalledOnce();
    });

    it('starts nothing once the panel was closed, and survives being mounted twice', async () => {
        const s = setUp();
        const first = s.start('a');
        s.ptys.delete('a');
        const second = s.start('a');
        expect((await first).success).toBe(false);
        expect(await second).toEqual({ success: true });
        expect(s.terms).toHaveLength(1);
        expect(s.ended).not.toHaveBeenCalled();

        const third = s.start('b');
        s.ptys.delete('b');
        expect((await third).success).toBe(false);
        expect(s.terms).toHaveLength(1);
        expect(s.ended).toHaveBeenCalledOnce();
    });

    it('starts only the two programs, and only for Termi’s own page', async () => {
        const s = setUp();
        for (const bad of [
            { tool: 'sh' },
            { tool: '../sh' },
            { token: 'x"; rm -rf /' },
            { token: 1 },
        ])
            expect((await s.start('a', bad)).success).toBe(false);
        const closed = setUp(() => {
            throw new Error('Untrusted IPC sender');
        });
        await expect(closed.start('a')).rejects.toThrow('Untrusted');
        await expect(closed.handlers['cli-agent:tools']({})).rejects.toThrow('Untrusted');
        expect([...s.terms, ...closed.terms]).toHaveLength(0);
    });
});
