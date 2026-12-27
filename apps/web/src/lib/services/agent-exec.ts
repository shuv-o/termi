/**
 * Runs one command for the AI agent over the shared SSH pool: live output, a
 * time limit, and Stop that really ends the command on the server.
 */

import { StringDecoder } from 'string_decoder';
import { stripVTControlCharacters } from 'util';
import type { ClientChannel } from 'ssh2';
import { connectRunnable, type BroadcastServer } from './broadcast.service';

export interface ExecResult {
    exitCode: number | null;
    /** Start and end of the output, without colour codes. */
    output: string;
    /** Why it has no exit code. */
    ended?: 'timeout' | 'stopped' | 'lost';
}

const HEAD = 4_000;
const TAIL = 8_000;
/** Live output shown per command; the rest is still captured (start and end). */
const MAX_LIVE = 200_000;

/**
 * Fixed text, so it means the same in any login shell. The command itself goes
 * over stdin and is never an argument: arguments show in `ps` and are limited
 * in size. `exec` keeps the pid of the login shell, which leads the process
 * group sshd made for this channel: that pid is what Stop signals, since sshd
 * does not end a command when its channel closes.
 */
export const WRAPPER =
    'exec sh -c \'echo "termi-agent-pid $$" >&2; exec sh -lc "termi_c=\\$(cat); eval \\"\\$termi_c\\" </dev/null"\'';
const PID_LINE = /^termi-agent-pid (\d+)\r?\n/;

/** Plain text: no escape codes, and a progress bar's last state only. */
export function cleanOutput(raw: string): string {
    return stripVTControlCharacters(raw)
        .replace(/\r+\n/g, '\n')
        .replace(/[^\n]*\r(?=[^\n])/g, '')

        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

/** Keeps the first and last part of a long output. */
class Captured {
    private head = '';
    private tail = '';
    private dropped = 0;
    add(text: string) {
        const room = HEAD - this.head.length;
        if (room > 0) {
            this.head += text.slice(0, room);
            text = text.slice(room);
        }
        this.tail += text;
        // Trim in large steps, not on every chunk.
        if (this.tail.length > TAIL * 4) this.trim();
    }
    private trim() {
        const cut = this.tail.length - TAIL;
        if (cut <= 0) return;
        this.dropped += cut;
        this.tail = this.tail.slice(cut);
    }
    text() {
        this.trim();
        return this.dropped
            ? `${this.head}\n… ${this.dropped} characters left out …\n${this.tail}`
            : this.head + this.tail;
    }
}

export async function agentExec(
    server: BroadcastServer,
    command: string,
    opts: { timeoutMs: number; signal: AbortSignal; onOutput: (text: string) => void },
): Promise<ExecResult> {
    const { client, release } = await connectRunnable(server);
    try {
        return await new Promise<ExecResult>((resolve, reject) => {
            if (opts.signal.aborted)
                return resolve({ exitCode: null, output: '', ended: 'stopped' });
            client.exec(WRAPPER, (err, stream) => {
                if (err) return reject(new Error('The server refused to run a command.'));
                const captured = new Captured();
                let live = 0;
                let exitCode: number | null = null;
                let ended: ExecResult['ended'];
                let pid: string | null = null;
                let early = ''; // stderr before the pid line is complete

                const show = (raw: string) => {
                    const text = cleanOutput(raw);
                    if (!text) return;
                    captured.add(text);
                    if (live < MAX_LIVE) opts.onOutput(text);
                    live += text.length;
                };
                const finish = () => {
                    clearTimeout(timer);
                    clearTimeout(giveUp);
                    opts.signal.removeEventListener('abort', onAbort);
                    if (exitCode === null && !ended) ended = 'lost';
                    resolve({
                        exitCode: ended && ended !== 'lost' ? null : exitCode,
                        output: captured.text(),
                        ended,
                    });
                };

                let giveUp: ReturnType<typeof setTimeout> | undefined;
                const end = (why: 'timeout' | 'stopped') => {
                    if (ended) return;
                    ended = why;
                    if (pid) killGroup(client, pid);
                    // Don't wait forever for a process that ignores signals.
                    giveUp = setTimeout(() => {
                        stream.close();
                        finish();
                    }, 6_000);
                };
                const onAbort = () => end('stopped');
                const timer = setTimeout(() => end('timeout'), opts.timeoutMs);
                opts.signal.addEventListener('abort', onAbort, { once: true });

                const out = new StringDecoder('utf8');
                const errOut = new StringDecoder('utf8');
                stream.on('data', (d: Buffer) => show(out.write(d)));
                stream.stderr.on('data', (d: Buffer) => {
                    const text = errOut.write(d);
                    if (pid !== null) return show(text);
                    early += text;
                    const m = PID_LINE.exec(early);
                    if (m) {
                        pid = m[1];
                        show(early.slice(m[0].length));
                        if (ended) killGroup(client, pid);
                    } else if (early.length > 4_000) {
                        pid = '';
                        show(early);
                    }
                });
                stream.on('exit', (code: number | null) => {
                    exitCode = code;
                });
                stream.on('close', () => {
                    if (pid === null && early) show(early);
                    finish();
                });
                (stream as ClientChannel).on('error', () => undefined);
                stream.end(command);
            });
        });
    } finally {
        release();
    }
}

/** Ends everything the command started: politely, then for good. */
function killGroup(client: Awaited<ReturnType<typeof connectRunnable>>['client'], pid: string) {
    if (!/^[1-9]\d*$/.test(pid) || pid === '1') return;
    client.exec(`kill -TERM -${pid}; sleep 3; kill -KILL -${pid}`, (err, stream) => {
        if (err) return;
        stream.on('data', () => undefined);
        stream.stderr.on('data', () => undefined);
        stream.on('error', () => undefined);
    });
}
