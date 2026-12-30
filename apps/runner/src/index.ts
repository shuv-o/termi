/**
 * Termi's runner: Claude Code and Codex, installed once here instead of on
 * people's servers. The gateway opens a session for a user; this starts the
 * program in a terminal as that person's own Linux user, and passes bytes.
 *
 * It holds no Termi keys and no server credentials. It knows two things: the
 * secret the gateway shows to be let in, and where the web app is.
 */

import { spawnSync } from 'child_process';
import { createHash, timingSafeEqual } from 'crypto';
import { createServer } from 'http';
import { resolve } from 'path';
import * as pty from 'node-pty';
import { WebSocketServer, type WebSocket } from 'ws';
import { Accounts, type Account } from './accounts.js';
import { closeNetwork } from './firewall.js';
import { Limiter } from './limits.js';
import { commandLine, isTool, programEnv, type Tool } from './programs.js';
import { startRelay } from './relay.js';

const number = (name: string, fallback: number) => {
    const n = parseInt(process.env[name] ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

const SECRET = process.env.AGENT_RUNNER_SECRET ?? '';
const WEB = process.env.WEB_INTERNAL_URL ?? '';
const PORT = number('RUNNER_PORT', 22082);
const RELAY_PORT = number('RUNNER_RELAY_PORT', 22083);
const DATA = resolve(process.env.RUNNER_DATA_DIR ?? '/data');
const MAX_SESSIONS = number('RUNNER_MAX_SESSIONS', 20);
const MAX_PER_USER = 3;
/** For all of one person's sessions together. */
const USER_MEMORY_MB = number('RUNNER_USER_MEMORY_MB', 1536);
const USER_CPUS = parseFloat(process.env.RUNNER_USER_CPUS ?? '') || 1;
/** Development and tests only: no Linux users, no firewall. */
const OPEN = process.env.RUNNER_NO_ISOLATION === 'true' && process.env.NODE_ENV !== 'production';

const fail = (message: string): never => {
    console.error(`[runner] ${message}`);
    process.exit(1);
};
if (SECRET.length < 32 || /^change-me/i.test(SECRET))
    fail('Set AGENT_RUNNER_SECRET (openssl rand -base64 32), the same here and on the gateway.');
if (!(USER_CPUS > 0)) fail('RUNNER_USER_CPUS has to be a number above 0, such as 0.5 or 2.');
if (!URL.canParse(WEB)) fail('Set WEB_INTERNAL_URL to the address of the web app.');
if (!OPEN && process.getuid?.() !== 0)
    fail('It has to start as root, to give each person their own Linux user.');

const digest = (s: string) => createHash('sha256').update(s).digest();
const admitted = (header: string | undefined) =>
    timingSafeEqual(digest(header ?? ''), digest(`Bearer ${SECRET}`));

const accounts = new Accounts(DATA, !OPEN);
const limiter = new Limiter(
    { memory: USER_MEMORY_MB * 1024 * 1024, cpus: USER_CPUS },
    (pid, signal) => {
        try {
            process.kill(pid, signal);
        } catch {
            /* it ended meanwhile */
        }
    },
);
/** Running programs per user id. */
const running = new Map<string, number>();
let total = 0;

const http = createServer((req, res) => {
    const ok = req.url === '/health';
    res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
    res.end(ok ? '{"status":"healthy"}' : '{}');
});
const wss = new WebSocketServer({
    server: http,
    path: '/session',
    maxPayload: 1024 * 1024,
    verifyClient: ({ req }: { req: { headers: { authorization?: string } } }) =>
        admitted(req.headers.authorization),
});

interface Start {
    userId: string;
    tool: Tool;
    mcpToken: string;
}

function parseStart(raw: string): Start | null {
    try {
        const m = JSON.parse(raw);
        return m.type === 'start' &&
            typeof m.userId === 'string' &&
            isTool(m.tool) &&
            typeof m.mcpToken === 'string' &&
            /^[\w-]{20,200}$/.test(m.mcpToken)
            ? { userId: m.userId, tool: m.tool, mcpToken: m.mcpToken }
            : null;
    } catch {
        return null;
    }
}

wss.on('connection', (ws) => {
    ws.on('error', () => ws.terminate());
    const late = setTimeout(() => ws.terminate(), 10_000);
    ws.once('close', () => clearTimeout(late));
    ws.once('message', (data, isBinary) => {
        clearTimeout(late);
        const start = isBinary ? null : parseStart(data.toString());
        if (!start) return ws.close(1008, 'Bad request');
        const refuse = (message: string) => {
            tell(ws, { type: 'error', message });
            ws.close(1000);
        };
        const mine = running.get(start.userId) ?? 0;
        if (mine >= MAX_PER_USER)
            return refuse(`You already have ${mine} sessions open. End one first.`);
        if (total >= MAX_SESSIONS) return refuse('Too many sessions are open. Try again later.');
        try {
            run(ws, start);
        } catch (err) {
            console.error('[runner] Could not start a session:', err);
            refuse('Could not start it on the Termi server.');
        }
    });
});

function tell(ws: WebSocket, message: object) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
}

function run(ws: WebSocket, start: Start) {
    const { userId, tool } = start;
    const account = accounts.for(userId);
    const [file, ...args] = commandLine(tool, account, RELAY_PORT, !OPEN);
    const term = pty.spawn(file, args, {
        name: 'xterm-256color',
        cols: 80,
        rows: 24,
        // Its own home once it is that user; until then, somewhere harmless.
        cwd: OPEN ? account.home : '/',
        env: programEnv(
            account,
            start.mcpToken,
            process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        ),
        encoding: null, // bytes: a character may be split between chunks
    });
    running.set(userId, (running.get(userId) ?? 0) + 1);
    total++;

    let over = false;
    const end = () => {
        if (over) return;
        over = true;
        clearInterval(beat);
        total--;
        const left = (running.get(userId) ?? 1) - 1;
        if (left > 0) running.set(userId, left);
        else {
            running.delete(userId);
            clear(account);
        }
    };

    term.onData((d) => {
        const data = d as unknown as Buffer;
        if (ws.readyState !== ws.OPEN) return;
        ws.send(data, { binary: true });
        // A slow reader slows the program down instead of filling memory.
        if (ws.bufferedAmount > 1_000_000) {
            term.pause();
            const wait = setInterval(() => {
                if (ws.readyState === ws.OPEN && ws.bufferedAmount > 200_000) return;
                clearInterval(wait);
                if (!over) term.resume();
            }, 50);
        }
    });
    term.onExit(({ exitCode }) => {
        end();
        tell(
            ws,
            limiter.tookTooMuch(term.pid)
                ? {
                      type: 'error',
                      message: `It was ended for using too much memory (over ${USER_MEMORY_MB} MB in all your sessions). Start it again to go on.`,
                  }
                : { type: 'exit', code: exitCode },
        );
        ws.close(1000);
    });

    let alive = true;
    ws.on('pong', () => (alive = true));
    const beat = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
    }, 30_000);

    ws.on('message', (data, isBinary) => {
        if (over) return;
        if (isBinary) return term.write(data as Buffer);
        try {
            const m = JSON.parse(data.toString());
            const size = (n: unknown) => Math.min(Math.max(Math.trunc(Number(n)) || 0, 2), 1000);
            if (m.type === 'resize') term.resize(size(m.cols), size(m.rows));
        } catch {
            /* not for us */
        }
    });
    ws.on('close', () => {
        if (over) return;
        term.kill('SIGHUP');
        // One that doesn't leave when asked.
        setTimeout(() => {
            if (!over) term.kill('SIGKILL');
        }, 5_000);
    });
    tell(ws, { type: 'ready' });
}

/** After someone's last session: end whatever they left running. */
function clear(account: Account) {
    if (OPEN) return;
    const id = `--reuid=${account.uid}`;
    const group = `--regid=${account.uid}`;
    // As that user, -1 means every process of theirs and nobody else's.
    spawnSync('setpriv', [id, group, '--clear-groups', 'sh', '-c', 'kill -9 -1'], {
        timeout: 5_000,
        stdio: 'ignore',
    });
}

async function main() {
    // First the rules, then the doors.
    if (OPEN) console.warn('[runner] Running WITHOUT isolation. For development only.');
    else closeNetwork(RELAY_PORT);
    if (!OPEN) limiter.start();
    await startRelay(WEB, RELAY_PORT);
    http.listen(PORT, () => console.log(`[runner] Listening on ${PORT}`));
}
main().catch((err) => fail((err as Error).message));

for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, () => {
        for (const c of wss.clients) c.terminate();
        setTimeout(() => process.exit(0), 500);
    });
process.on('unhandledRejection', (err) => console.error('[runner]', err));
