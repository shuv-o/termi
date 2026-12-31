/**
 * POST /api/mcp — Termi's tools for Claude Code and Codex, on the Termi server
 * or the user's computer (MCP, Streamable HTTP, stateless). A session's token
 * is the only way in; no cookie counts here. What a call may do:
 * lib/services/ai-cli.service.ts. DELETE: the desktop app says it has ended.
 */

import { z } from 'zod';
import { rateLimit } from '@/lib/security/rate-limit';
import type { StepEvent } from '@/lib/services/agent-steps';
import {
    CLI_INSTRUCTIONS,
    CLI_TOOL_SPECS,
    cliSessionFor,
    endCliSession,
    useCliTool as callTool,
    type CliSession,
} from '@/lib/services/ai-cli.service';

export const dynamic = 'force-dynamic';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_BODY = 1_000_000;
/** The programs and proxies between give up on a silent answer. */
const PROGRESS_MS = 15_000;

const message = z.object({
    jsonrpc: z.literal('2.0'),
    id: z.union([z.string().max(200), z.number()]).optional(),
    method: z.string().max(200).optional(),
    params: z.record(z.string(), z.unknown()).optional(),
});
type Id = string | number;

const result = (id: Id, value: object) => ({ jsonrpc: '2.0', id, result: value });
const problem = (id: Id | null, code: number, text: string) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message: text },
});

/** Calls under way in this process, so the program can cancel one. */
const active = new Map<string, AbortController>();
const callKey = (s: CliSession, id: unknown) => JSON.stringify([s.runId, id]);

async function sessionOf(request: Request): Promise<CliSession | Response> {
    // Programs send no Origin; a web page would.
    if (request.headers.get('origin')) return new Response(null, { status: 403 });
    const auth = request.headers.get('authorization') ?? '';
    const session = auth.startsWith('Bearer ') ? await cliSessionFor(auth.slice(7)) : null;
    return session ?? new Response('This session has ended.', { status: 401 });
}

export async function DELETE(request: Request) {
    const session = await sessionOf(request);
    if (session instanceof Response) return session;
    await endCliSession(session.userId, session.runId);
    return new Response(null, { status: 204 });
}

export async function POST(request: Request) {
    const session = await sessionOf(request);
    if (session instanceof Response) return session;
    if (!(await rateLimit(`mcp:${session.runId}`, 300, 60_000)).allowed)
        return new Response('Too many requests', { status: 429 });

    const raw = await request.text();
    let body: unknown;
    try {
        body = raw.length <= MAX_BODY ? JSON.parse(raw) : null;
    } catch {
        body = null;
    }
    const parsed = message.safeParse(body);
    if (!parsed.success)
        return Response.json(problem(null, -32600, 'Invalid request'), { status: 400 });
    const { id, method, params = {} } = parsed.data;

    if (id === undefined) {
        if (method === 'notifications/cancelled')
            active.get(callKey(session, params.requestId))?.abort();
        return new Response(null, { status: 202 });
    }
    switch (method) {
        case 'initialize': {
            const asked = params.protocolVersion;
            return Response.json(
                result(id, {
                    protocolVersion: VERSIONS.find((v) => v === asked) ?? VERSIONS[0],
                    capabilities: { tools: {} },
                    serverInfo: { name: 'termi', title: 'Termi', version: '1.0.0' },
                    instructions: CLI_INSTRUCTIONS,
                }),
            );
        }
        case 'ping':
            return Response.json(result(id, {}));
        case 'tools/list':
            return Response.json(result(id, { tools: CLI_TOOL_SPECS }));
        case 'tools/call':
            return call(session, id, params, request.signal);
        default:
            return Response.json(problem(id, -32601, 'Method not found'));
    }
}

const callParams = z.object({
    name: z.string().max(100),
    arguments: z.record(z.string(), z.unknown()).default({}),
    _meta: z.object({ progressToken: z.union([z.string(), z.number()]).optional() }).optional(),
});

/** Answers as a stream: a step may take minutes, or wait for the user. */
function call(session: CliSession, id: Id, params: unknown, client: AbortSignal): Response {
    const p = callParams.safeParse(params);
    if (!p.success) return Response.json(problem(id, -32602, 'Invalid parameters'));
    const { name, arguments: input, _meta } = p.data;

    const cancel = new AbortController();
    const key = callKey(session, id);
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval>;
    const stream = new ReadableStream<Uint8Array>({
        async start(out) {
            const send = (text: string) => {
                try {
                    out.enqueue(encoder.encode(text));
                } catch {
                    /* the program is gone; cancel() stops the step */
                }
            };
            let progress = 0;
            let now = 'Working';
            const report = () =>
                _meta?.progressToken === undefined
                    ? send(': waiting\n\n')
                    : send(
                          `event: message\ndata: ${JSON.stringify({
                              jsonrpc: '2.0',
                              method: 'notifications/progress',
                              params: {
                                  progressToken: _meta.progressToken,
                                  progress: ++progress,
                                  message: now,
                              },
                          })}\n\n`,
                      );
            const onEvent = (e: StepEvent) => {
                // Output itself comes redacted, with the result.
                if (e.type !== 'step') return;
                const next =
                    e.step.status === 'waiting' ? 'Waiting for your answer in Termi' : 'Working';
                if (next === now) return;
                now = next;
                report();
            };
            active.set(key, cancel);
            timer = setInterval(report, PROGRESS_MS);
            report();
            let answer: object;
            try {
                const signal = AbortSignal.any([client, cancel.signal]);
                const r = await callTool(session, name, input, onEvent, signal);
                answer = result(id, {
                    content: [{ type: 'text', text: r.content }],
                    isError: r.isError,
                });
            } catch (err) {
                console.error('[mcp] Tool call failed:', err);
                answer = problem(id, -32603, 'Termi could not do this. Try again.');
            } finally {
                clearInterval(timer);
                if (active.get(key) === cancel) active.delete(key);
            }
            send(`event: message\ndata: ${JSON.stringify(answer)}\n\n`);
            try {
                out.close();
            } catch {
                /* already cancelled */
            }
        },
        cancel() {
            cancel.abort();
            clearInterval(timer);
        },
    });
    return new Response(stream, {
        headers: {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache, no-transform',
            'x-accel-buffering': 'no',
        },
    });
}
