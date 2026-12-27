/**
 * POST /api/ai/chat — one turn with the assistant, streamed as newline-
 * delimited JSON events (ChatEvent in ai.service.ts). With `agent: true` it
 * works on `serverId` itself and also streams its steps (AgentEvent in
 * ai-agent.service.ts); closing the request ends the task.
 *
 * Secrets are removed from the message and any terminal text before they
 * reach the provider or the stored history.
 */

import { z } from 'zod';
import { getCurrentSessionId, getCurrentUser } from '@/lib/auth';
import { errorResponse, unauthorizedResponse, validateBody } from '@/lib/api';
import { AiError } from '@/lib/ai/config';
import { aiChatRateLimit } from '@/lib/security/rate-limit';
import { chat } from '@/lib/services/ai.service';
import { runAgent, type AgentEvent } from '@/lib/services/ai-agent.service';

const schema = z.object({
    conversationId: z.string().min(1).max(64).nullable().optional(),
    message: z.string().trim().min(1, 'Type a message').max(8000, 'That message is too long'),
    screen: z.string().max(50_000).nullable().optional(),
    serverId: z.string().min(1).max(64).nullable().optional(),
    agent: z.boolean().optional(),
});

/** Proxies drop a silent response; the agent can wait minutes for an answer. */
const PING_MS = 15_000;

export async function POST(request: Request) {
    const user = await getCurrentUser();
    if (!user) return unauthorizedResponse();
    if (!(await aiChatRateLimit(user.id)).allowed) {
        return errorResponse('You are sending messages too quickly. Wait a few minutes.', 429);
    }
    const validation = await validateBody(request, schema);
    if ('error' in validation) return validation.error;
    const { agent, ...input } = validation.data;
    const sessionId = agent ? await getCurrentSessionId() : null;
    if (agent && !sessionId) return unauthorizedResponse();

    const encoder = new TextEncoder();
    const gone = new AbortController();
    const signal = AbortSignal.any([request.signal, gone.signal]);
    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            const emit = (e: AgentEvent | { type: 'ping' }) => {
                try {
                    controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
                } catch {
                    /* client went away */
                }
            };
            const ping = setInterval(() => emit({ type: 'ping' }), PING_MS);
            try {
                if (sessionId) await runAgent(user.id, sessionId, input, emit, signal);
                else await chat(user.id, input, emit, signal);
            } catch (err) {
                if ((err as Error)?.name !== 'AbortError') {
                    console.error('AI chat error:', err instanceof AiError ? err.message : err);
                    emit({
                        type: 'error',
                        message:
                            err instanceof AiError
                                ? err.message
                                : 'The assistant could not answer. Try again.',
                    });
                }
            } finally {
                clearInterval(ping);
                try {
                    controller.close();
                } catch {
                    /* already closed */
                }
            }
        },
        cancel() {
            gone.abort();
        },
    });
    return new Response(stream, {
        headers: {
            'content-type': 'application/x-ndjson; charset=utf-8',
            'cache-control': 'no-store',
            'x-accel-buffering': 'no',
        },
    });
}
