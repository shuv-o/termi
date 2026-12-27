/**
 * Claude Code and Codex, running in Termi's runner (apps/runner): passes the
 * terminal between the browser's session and the program there. The gateway
 * proves itself with a secret of its own, so the runner never needs a key that
 * opens anything else. The program works on the user's servers through the web
 * app (/api/mcp), never through this connection.
 */

import { WebSocket } from 'ws';
import { mintServiceToken, type TokenPayload } from '../auth/token.js';
import type { SessionHandler } from '../sessions/PersistentSessionStore.js';
import type { SSHOutputSink } from './ssh.js';

const NAMES = { claude: 'Claude Code', codex: 'Codex' } as const;
const UNREACHABLE = 'Could not reach the service that runs Claude Code and Codex.';

export const cliAvailable = () =>
    !!process.env.AGENT_RUNNER_URL && (process.env.AGENT_RUNNER_SECRET ?? '').length >= 32;

export class CliHandler implements SessionHandler {
    private ws: WebSocket;
    private ready = false;
    private over = false;
    private closed = false;
    /** The browser's size, asked for before the program was there. */
    private size: { rows: number; cols: number } | null = null;

    constructor(
        private token: TokenPayload,
        private sink: SSHOutputSink,
    ) {
        const { tool, mcpToken } = token.cli!;
        this.ws = new WebSocket(new URL('/session', process.env.AGENT_RUNNER_URL), {
            headers: { authorization: `Bearer ${process.env.AGENT_RUNNER_SECRET}` },
            handshakeTimeout: 10_000,
            maxPayload: 4 * 1024 * 1024,
        });
        this.ws.on('open', () => {
            this.ws.send(JSON.stringify({ type: 'start', userId: token.userId, tool, mcpToken }));
        });
        this.ws.on('message', (data: Buffer, isBinary) => {
            if (isBinary) return this.sink.onData(data);
            let m: { type?: string; message?: string };
            try {
                m = JSON.parse(data.toString());
            } catch {
                return;
            }
            if (m.type === 'ready') {
                this.ready = true;
                if (this.size) this.resize(this.size.rows, this.size.cols);
                this.sink.onMessage('shell-ready');
            } else if (m.type === 'exit') {
                this.finish('disconnected', `${NAMES[tool]} has ended.`);
            } else if (m.type === 'error') {
                this.finish('error', m.message ?? UNREACHABLE);
            }
        });
        this.ws.on('error', (err) => {
            console.error('[gateway] Runner:', err.message);
            this.finish('error', UNREACHABLE);
        });
        this.ws.on('close', () => this.finish('disconnected', `${NAMES[tool]} was disconnected.`));
    }

    write(data: Buffer): void {
        if (this.ready && this.ws.readyState === WebSocket.OPEN)
            this.ws.send(data, { binary: true });
    }

    resize(rows: number, cols: number): void {
        this.size = { rows, cols };
        if (this.ready && this.ws.readyState === WebSocket.OPEN)
            this.ws.send(JSON.stringify({ type: 'resize', rows, cols }));
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.over = true;
        this.ws.close();
        // Its access to the user's servers ends with it.
        void endRun(this.token.cli!.sessionId, this.token.userId);
    }

    answerSecurityKey(): void {}
    answerAgentRequest(): void {}

    /** Once: the session store closes this handler in response. */
    private finish(type: 'disconnected' | 'error', message: string) {
        if (this.over) return;
        this.over = true;
        this.sink.onMessage(type, { message });
        this.close();
    }
}

async function endRun(runId: string, userId: string): Promise<void> {
    const web =
        process.env.WEB_INTERNAL_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:22080';
    try {
        await fetch(new URL('/api/internal/cli-ended', web), {
            method: 'POST',
            headers: {
                authorization: `Bearer ${await mintServiceToken('cli-ended')}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({ runId, userId }),
            signal: AbortSignal.timeout(10_000),
        });
    } catch (err) {
        // The run also ends by its own age limit.
        console.error('[gateway] Could not report an ended session:', (err as Error).message);
    }
}
