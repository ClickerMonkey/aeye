/**
 * A fake Anthropic API over `fetch`: queued responses, recorded requests.
 * The real SDK runs on top of it, so request building, SSE parsing and
 * errors go through the code that runs in production.
 */

import { AI, type AIContextAny } from '@aeye/ai';
import { AnthropicProvider, type AnthropicConfig } from '../anthropic.js';

export interface SentRequest {
  url: string;
  method: string;
  headers: Headers;
  body: any;
}

type Reply = { status?: number; json?: unknown; sse?: unknown[]; jsonl?: unknown[]; headers?: Record<string, string> } | ((req: SentRequest) => Response);

export class FakeAPI {
  sent: SentRequest[] = [];
  private replies: Reply[] = [];

  /** Queue the next responses, in order. */
  reply(...replies: Reply[]): this {
    this.replies.push(...replies);
    return this;
  }

  /** The body of the last request. */
  get last(): any {
    return this.sent[this.sent.length - 1]?.body;
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    // The SDK reads data URLs of uploads through its fetch
    if (url.startsWith('data:')) return fetch(url);
    const text = typeof init?.body === 'string' ? init.body : undefined;
    let body: any = text;
    try { body = text ? JSON.parse(text) : init?.body; } catch { /* not JSON */ }
    const req: SentRequest = { url, method: init?.method ?? 'GET', headers: new Headers(init?.headers as HeadersInit), body };
    this.sent.push(req);
    if (init?.signal?.aborted) {
      throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
    }
    const reply = this.replies.shift();
    if (!reply) throw new Error(`No reply queued for ${req.method} ${url}`);
    if (typeof reply === 'function') return reply(req);
    const headers = { 'request-id': 'req_test', ...reply.headers };
    if (reply.sse) {
      const data = reply.sse.map((event: any) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
      return new Response(data, { status: reply.status ?? 200, headers: { 'content-type': 'text/event-stream', ...headers } });
    }
    if (reply.jsonl) {
      return new Response(reply.jsonl.map(line => JSON.stringify(line)).join('\n'), { status: 200, headers: { 'content-type': 'application/binary', ...headers } });
    }
    return new Response(JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200, headers: { 'content-type': 'application/json', ...headers } });
  };
}

/** A provider on a fake API, with quick retries. */
export function fakeProvider(config: AnthropicConfig = {}): { api: FakeAPI; provider: AnthropicProvider } {
  const api = new FakeAPI();
  const provider = new AnthropicProvider({ apiKey: 'test-key', fetch: api.fetch as typeof fetch, retry: { initialDelay: 1, maxDelay: 5 }, ...config });
  return { api, provider };
}

export const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };

/** A Messages API response. */
export function message(content: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content,
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    container: null,
    diagnostics: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: null, output_tokens_details: null, server_tool_use: null, service_tier: 'standard', speed: 'standard', inference_geo: 'global' },
    ...extra,
  };
}

/** Stream events for a message whose blocks arrive with the given deltas. */
export function streamEvents(blocks: Array<{ start: unknown; deltas?: unknown[] }>, end: { stop_reason?: string; usage?: Record<string, unknown> } = {}): unknown[] {
  return [
    { type: 'message_start', message: message([], { stop_reason: null, usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 4, cache_creation: null, output_tokens_details: null, server_tool_use: null, service_tier: 'standard', speed: 'standard', inference_geo: 'global' } }) },
    { type: 'ping' },
    ...blocks.flatMap((block, index) => [
      { type: 'content_block_start', index, content_block: block.start },
      ...(block.deltas ?? []).map(delta => ({ type: 'content_block_delta', index, delta })),
      { type: 'content_block_stop', index },
    ]),
    { type: 'message_delta', delta: { stop_reason: end.stop_reason ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: 20, ...end.usage } },
    { type: 'message_stop' },
  ];
}
