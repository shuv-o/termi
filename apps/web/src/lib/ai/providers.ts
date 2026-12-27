/**
 * Streaming chat against Anthropic (official SDK) or any OpenAI-compatible
 * Chat Completions endpoint (OpenAI, vLLM, Ollama, LM Studio, proxies).
 */

import Anthropic from '@anthropic-ai/sdk';

import { AiError, checkEndpoint, type AiConfig } from './config';

export interface ChatMessage {
    role: 'user' | 'assistant';
    content: string;
}

export interface StreamRequest {
    config: AiConfig;
    system: string;
    messages: ChatMessage[];
    onText: (text: string) => void;
    signal?: AbortSignal;
}

export interface StreamResult {
    stopReason: string | null;
}

// ── Tool use (the agent) ─────────────────────────────────────────────────────

export interface ToolSpec {
    name: string;
    description: string;
    /** JSON Schema of the input. Inputs are still validated by the caller. */
    schema: { type: 'object'; properties: Record<string, unknown>; required: string[] };
}

export interface ToolCall {
    id: string;
    name: string;
    /** Parsed input; undefined when the model wrote invalid JSON. */
    input: unknown;
}

/**
 * The agent's transcript. A model turn is kept exactly as the provider
 * returned it (`raw`): thinking blocks are only valid unmodified and in place,
 * so the transcript is append-only for the length of a task.
 */
export type AgentMessage =
    | ChatMessage
    | { role: 'turn'; raw: unknown }
    | { role: 'results'; results: { id: string; content: string; isError: boolean }[] };

export interface TurnRequest extends Omit<StreamRequest, 'messages'> {
    messages: AgentMessage[];
    tools: ToolSpec[];
}

export interface TurnResult {
    /** "tools": run `calls` and continue. Any other value: run nothing. */
    stop: 'end' | 'tools' | 'length' | 'refusal';
    calls: ToolCall[];
    raw: unknown;
}

const MAX_TOKENS = Number(process.env.AI_MAX_TOKENS) || 16_000;
const TIMEOUT_MS = 180_000;

/** Claude models the first-party API serves; these get effort and refusal fallbacks. */
const KNOWN_CLAUDE = /^claude-(?:opus-5-5|sonnet-5-5|haiku-5-5|fable-5-1|opus-5)$/;
const FALLBACK_MODELS = new Set([
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-fable-5-1',
    'claude-opus-5',
]);

/** fetch that never follows a redirect: an endpoint can't bounce us elsewhere. */
const noRedirectFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: 'error' });

async function guardEndpoint(config: AiConfig) {
    // The deployment's own endpoint is the operator's choice; a user's is checked.
    if (config.baseUrl && config.source === 'own') {
        const problem = await checkEndpoint(config.baseUrl);
        if (problem) throw new AiError(problem, 400);
    }
}

// ── Anthropic ────────────────────────────────────────────────────────────────

function anthropicClient(config: AiConfig) {
    if (!config.apiKey) throw new AiError('Add an Anthropic API key to use Claude.', 400);
    // Always explicit: the SDK would otherwise fall back to ANTHROPIC_API_KEY
    // from the environment and bill a user's own requests to the deployment.
    return new Anthropic({
        apiKey: config.apiKey,
        baseURL: config.baseUrl ?? 'https://api.anthropic.com',
        maxRetries: 2,
        timeout: TIMEOUT_MS,
        fetch: noRedirectFetch,
    });
}

function anthropicError(err: unknown): AiError {
    if (err instanceof AiError) return err;
    if (err instanceof Anthropic.AuthenticationError)
        return new AiError('The Anthropic API key was rejected.', 400);
    if (err instanceof Anthropic.PermissionDeniedError)
        return new AiError('This API key may not use that model.', 400);
    if (err instanceof Anthropic.NotFoundError)
        return new AiError('That model was not found. Check the model name in Settings.', 400);
    if (err instanceof Anthropic.RateLimitError)
        return new AiError(
            'The AI provider is rate limiting requests. Try again in a moment.',
            429,
        );
    if (err instanceof Anthropic.BadRequestError)
        return new AiError(`The AI provider refused the request: ${err.message}`, 400);
    if (err instanceof Anthropic.APIConnectionError)
        return new AiError('Could not reach the AI provider.', 502);
    if (err instanceof Anthropic.APIError)
        return new AiError(`The AI provider returned an error (${err.status ?? 'unknown'}).`, 502);
    return new AiError('The AI request failed.', 502);
}

/** Stream one request, handing out text as it arrives; resolves to the whole message. */
async function anthropicMessage(
    req: Pick<StreamRequest, 'config' | 'system' | 'onText' | 'signal'>,
    messages: Anthropic.MessageParam[],
    tools?: Anthropic.Tool[],
) {
    const { config } = req;
    const client = anthropicClient(config);
    const firstParty = !config.baseUrl;
    const known = firstParty && KNOWN_CLAUDE.test(config.model);
    const base = {
        model: config.model,
        max_tokens: MAX_TOKENS,
        system: req.system,
        messages,
        ...(tools && { tools }),
        // The system prompt (instructions, memory, servers) is stable across
        // turns: cache it.
        ...(firstParty && { cache_control: { type: 'ephemeral' as const } }),
        // Chat answers don't need deep reasoning; keep latency and cost down.
        ...(known && { output_config: { effort: 'medium' as const } }),
    };
    try {
        const stream =
            firstParty && FALLBACK_MODELS.has(config.model)
                ? // A declined request is retried on a suitable model in the same call.
                  client.beta.messages.stream(
                      {
                          ...(base as Anthropic.Beta.MessageCreateParamsNonStreaming),
                          betas: ['server-side-fallback-2026-07-01'],
                          fallbacks: 'default',
                      },
                      { signal: req.signal },
                  )
                : client.messages.stream(base, { signal: req.signal });
        for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                req.onText(event.delta.text);
            }
        }
        const final = await stream.finalMessage();
        if (final.stop_reason === 'refusal') {
            req.onText('\n\nThe model declined to answer this request.');
        }
        return final;
    } catch (err) {
        if (req.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
        throw anthropicError(err);
    }
}

async function streamAnthropic(req: StreamRequest): Promise<StreamResult> {
    const final = await anthropicMessage(req, req.messages);
    return { stopReason: final.stop_reason };
}

/**
 * What to send back of a turn another model finished after a refusal: the
 * declined model's thinking and tool calls, before the last `fallback` marker,
 * must be left out; everything else goes back unchanged.
 */
export function replayable<T extends { type: string }>(content: T[]): T[] {
    const boundary = content.findLastIndex((b) => b.type === 'fallback');
    return content.filter(
        (b, i) => i >= boundary || !['thinking', 'redacted_thinking', 'tool_use'].includes(b.type),
    );
}

async function turnAnthropic(req: TurnRequest): Promise<TurnResult> {
    const messages = req.messages.map((m): Anthropic.MessageParam => {
        if (m.role === 'turn')
            return { role: 'assistant', content: m.raw as Anthropic.ContentBlockParam[] };
        if (m.role === 'results')
            return {
                role: 'user',
                content: m.results.map((r) => ({
                    type: 'tool_result',
                    tool_use_id: r.id,
                    content: r.content,
                    is_error: r.isError,
                })),
            };
        return m;
    });
    const tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.schema,
    }));
    const final = await anthropicMessage(req, messages, tools);
    const raw = replayable(final.content as { type: string }[]);
    const calls = raw
        .filter((b) => b.type === 'tool_use')
        .map((b) => {
            const { id, name, input } = b as unknown as ToolCall;
            return { id, name, input };
        });
    const stop =
        final.stop_reason === 'tool_use' && calls.length
            ? 'tools'
            : final.stop_reason === 'refusal'
              ? 'refusal'
              : final.stop_reason === 'max_tokens'
                ? 'length'
                : 'end';
    return { stop, calls, raw };
}

async function anthropicModels(config: AiConfig): Promise<string[]> {
    const client = anthropicClient(config);
    try {
        const ids: string[] = [];
        for await (const m of client.models.list()) {
            ids.push(m.id);
            if (ids.length >= 200) break;
        }
        return ids;
    } catch (err) {
        throw anthropicError(err);
    }
}

// ── OpenAI-compatible ────────────────────────────────────────────────────────

const openaiBase = (config: AiConfig) =>
    (config.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');

function openaiHeaders(config: AiConfig): Record<string, string> {
    return {
        'content-type': 'application/json',
        ...(config.apiKey && { authorization: `Bearer ${config.apiKey}` }),
    };
}

async function openaiFailure(res: Response): Promise<AiError> {
    let detail = '';
    try {
        const body = (await res.json()) as { error?: { message?: string } | string };
        detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? '');
    } catch {
        /* not JSON */
    }
    if (res.status === 401) return new AiError('The API key was rejected.', 400);
    if (res.status === 404)
        return new AiError('That model or endpoint was not found. Check Settings.', 400);
    if (res.status === 429)
        return new AiError(
            'The AI provider is rate limiting requests. Try again in a moment.',
            429,
        );
    return new AiError(
        `The AI provider returned an error (${res.status})${detail ? `: ${detail.slice(0, 300)}` : ''}.`,
        res.status >= 500 ? 502 : 400,
    );
}

interface OpenAIChunk {
    choices?: {
        delta?: {
            content?: string | null;
            tool_calls?: {
                index?: number;
                id?: string;
                function?: { name?: string; arguments?: string };
            }[];
        };
        finish_reason?: string | null;
    }[];
}

/** Post a streaming chat completion and hand out its chunks. */
async function* openaiChunks(
    req: Pick<StreamRequest, 'config' | 'system' | 'signal'>,
    messages: unknown[],
    tools?: unknown[],
): AsyncGenerator<OpenAIChunk> {
    const { config } = req;
    if (!config.apiKey && !config.baseUrl)
        throw new AiError('Add an OpenAI API key, or the URL of your own endpoint.', 400);
    let res: Response;
    try {
        res = await noRedirectFetch(`${openaiBase(config)}/chat/completions`, {
            method: 'POST',
            headers: openaiHeaders(config),
            body: JSON.stringify({
                model: config.model,
                stream: true,
                ...(process.env.AI_MAX_TOKENS && { max_tokens: MAX_TOKENS }),
                messages: [{ role: 'system', content: req.system }, ...messages],
                ...(tools && { tools }),
            }),
            signal: req.signal ?? AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (err) {
        if ((err as Error).name === 'AbortError') throw err;
        throw new AiError('Could not reach the AI endpoint.', 502);
    }
    if (!res.ok || !res.body) throw await openaiFailure(res);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') return;
            let chunk: OpenAIChunk;
            try {
                chunk = JSON.parse(data) as OpenAIChunk;
            } catch {
                continue; // keep-alive or partial line
            }
            yield chunk;
        }
    }
}

async function streamOpenAI(req: StreamRequest): Promise<StreamResult> {
    let stopReason: string | null = null;
    for await (const chunk of openaiChunks(req, req.messages)) {
        const choice = chunk.choices?.[0];
        if (choice?.delta?.content) req.onText(choice.delta.content);
        if (choice?.finish_reason) stopReason = choice.finish_reason;
    }
    return { stopReason };
}

async function turnOpenAI(req: TurnRequest): Promise<TurnResult> {
    const messages = req.messages.flatMap((m): unknown[] =>
        m.role === 'turn'
            ? [m.raw]
            : m.role === 'results'
              ? m.results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.content }))
              : [m],
    );
    const tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.schema },
    }));

    let text = '';
    let finish: string | null = null;
    const partial: { id: string; name: string; args: string }[] = [];
    for await (const chunk of openaiChunks(req, messages, tools)) {
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) finish = choice.finish_reason;
        if (choice?.delta?.content) {
            text += choice.delta.content;
            req.onText(choice.delta.content);
        }
        for (const t of choice?.delta?.tool_calls ?? []) {
            const slot = (partial[t.index ?? 0] ??= { id: '', name: '', args: '' });
            if (t.id) slot.id = t.id;
            if (t.function?.name) slot.name = t.function.name;
            slot.args += t.function?.arguments ?? '';
        }
    }
    const made = partial.filter((p) => p?.name);
    // Some servers leave ids out, and results are matched by id.
    for (const p of made) p.id ||= `call_${crypto.randomUUID()}`;
    const calls = made.map((p) => {
        try {
            return { id: p.id, name: p.name, input: JSON.parse(p.args || '{}') as unknown };
        } catch {
            return { id: p.id, name: p.name, input: undefined };
        }
    });
    const raw = {
        role: 'assistant',
        content: text || null,
        ...(made.length && {
            tool_calls: made.map((p) => ({
                id: p.id,
                type: 'function',
                function: { name: p.name, arguments: p.args || '{}' },
            })),
        }),
    };
    const stop =
        finish === 'length'
            ? 'length'
            : finish === 'content_filter'
              ? 'refusal'
              : calls.length
                ? 'tools'
                : 'end';
    return { stop, calls, raw };
}

async function openaiModels(config: AiConfig): Promise<string[]> {
    let res: Response;
    try {
        res = await noRedirectFetch(`${openaiBase(config)}/models`, {
            headers: openaiHeaders(config),
            signal: AbortSignal.timeout(20_000),
        });
    } catch {
        throw new AiError('Could not reach the AI endpoint.', 502);
    }
    if (!res.ok) throw await openaiFailure(res);
    const body = (await res.json()) as { data?: { id?: string }[] };
    return (body.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => !!id)
        .sort();
}

// ── Public ───────────────────────────────────────────────────────────────────

export async function streamChat(req: StreamRequest): Promise<StreamResult> {
    await guardEndpoint(req.config);
    return req.config.provider === 'anthropic' ? streamAnthropic(req) : streamOpenAI(req);
}

/** One model turn with tools (the agent's loop lives in ai-agent.service.ts). */
export async function streamTurn(req: TurnRequest): Promise<TurnResult> {
    await guardEndpoint(req.config);
    return req.config.provider === 'anthropic' ? turnAnthropic(req) : turnOpenAI(req);
}

export async function listModels(config: AiConfig): Promise<string[]> {
    await guardEndpoint(config);
    return config.provider === 'anthropic' ? anthropicModels(config) : openaiModels(config);
}
