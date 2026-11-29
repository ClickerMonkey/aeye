/**
 * A fake `fetch` for the SDK: records each request and answers from a
 * queue of replies (JSON bodies, error statuses, or server-sent event
 * streams), so the provider is tested over its real HTTP traffic.
 */

import { AI, type AIContextAny, type ModelInfo } from '@aeye/ai';
import { GoogleProvider, type GoogleConfig } from '../google.js';
import { googleModels } from '../../../models/src/models/google.js';

export interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

export type Reply =
  | { json: unknown; status?: number; headers?: Record<string, string> }
  | { sse: unknown[] }
  | { error: { code: number; message: string; status?: string; details?: unknown[] }; status: number }
  | ((sent: Sent) => Reply | Promise<Reply>);

export class FakeFetch {
  readonly sent: Sent[] = [];
  private readonly replies: Reply[] = [];
  /** The reply when the queue is empty */
  fallback?: Reply;

  reply(...replies: Reply[]): this {
    this.replies.push(...replies);
    return this;
  }

  /** The body of the nth request (default the last) */
  body(n = -1): any {
    return this.sent.at(n)?.body;
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? (input as Request).headers : undefined)).forEach((value, name) => { headers[name] = value; });
    let body: any = init?.body ?? (typeof input === 'object' && 'text' in input ? await (input as Request).clone().text() : undefined);
    if (body instanceof Uint8Array) body = new TextDecoder().decode(body);
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { /* raw */ }
    }
    const sent: Sent = { url, method: init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET'), headers, body };
    this.sent.push(sent);
    if (init?.signal?.aborted) {
      const error = new Error('This operation was aborted');
      error.name = 'AbortError';
      throw error;
    }
    let reply = this.replies.shift() ?? this.fallback;
    if (!reply) throw new Error(`No fake reply for ${sent.method} ${url}`);
    if (typeof reply === 'function') reply = await reply(sent);
    if ('sse' in reply) {
      const text = reply.sse.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join('');
      return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if ('error' in reply) {
      return new Response(JSON.stringify({ error: reply.error }), { status: reply.status, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200, headers: { 'content-type': 'application/json', ...reply.headers } });
  };
}

/** A provider over a fake fetch, with no retry delays. */
export function provider(fake: FakeFetch, config: Partial<GoogleConfig> = {}): GoogleProvider {
  return new GoogleProvider({ apiKey: 'test-key', fetch: fake.fetch as typeof fetch, retry: { maxRetries: 0, initialDelay: 1, maxDelay: 5 }, modelInfo: googleModels, ...config });
}

export const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };

/** Model info as the rules give it, for a model id. */
export function info(id: string, overrides: Partial<ModelInfo> = {}): ModelInfo {
  const found = googleModels.find(m => m.id === id);
  if (!found) throw new Error(`@aeye/models has no google model ${id}`);
  return { ...found, ...overrides };
}

export { googleModels };

/** A generateContent response with these parts. */
export function content(parts: unknown[], extra: Record<string, unknown> = {}, usage: Record<string, unknown> = { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }) {
  return { json: { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', ...extra }], usageMetadata: usage, modelVersion: 'test' } };
}
