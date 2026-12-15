/**
 * A model that turns out to be unavailable (a 404) isn't retried: the call
 * goes to another model.
 */

import { ModelUnavailableError } from '@aeye/core';
import { AI } from '../ai.js';
import type { AIContextAny, AIMetadataAny, Executor, ModelInfo, Provider, Response, Streamer } from '../types.js';

const model = (id: string, input: number): ModelInfo => ({
  id, provider: 'rec', name: id, contextWindow: 100_000, maxOutputTokens: 4096, tier: 'efficient',
  capabilities: new Set(id.startsWith('embed') ? ['embedding'] : ['chat', 'streaming']), pricing: { text: { input, output: input } },
}) as ModelInfo;

/** Models named in `gone` fail as a provider's 404 does; `called` is every model asked. */
async function setup(gone: string[], options: { defaultMetadata?: object; error?: (id: string) => Error; late?: boolean } = {}) {
  const called: string[] = [];
  const ask = (request: any, ctx: any) => {
    const named = request.model ?? ctx.metadata.model;
    const id = typeof named === 'string' ? named : named.id;
    called.push(id);
    if (gone.includes(id)) throw options.error?.(id) ?? new ModelUnavailableError('rec', id, '404 No endpoints found', 404);
    return id;
  };
  const provider = {
    name: 'rec', config: {}, priority: 10,
    async listModels() { return [model('a', 1), model('b', 5), model('c', 20), model('embed-a', 1), model('embed-b', 2)]; },
    async checkHealth() { return true; },
    createExecutor: (): Executor<AIContextAny, AIMetadataAny> => async (request, ctx) => ({ content: ask(request, ctx), finishReason: 'stop' }) as Response,
    createStreamer: (): Streamer<AIContextAny, AIMetadataAny> => async function* (request, ctx) {
      if (options.late) yield { content: 'started ' };
      yield { content: ask(request, ctx), finishReason: 'stop' };
      return undefined as any;
    },
    embed: async (request: any, ctx: any) => { ask(request, ctx); return { embeddings: [], model: 'x' }; },
  } as unknown as Provider;
  const ai = AI.with().providers({ rec: provider }).create({ defaultMetadata: { weights: { cost: 1 }, ...options.defaultMetadata } } as any);
  await ai.models.refresh();
  const moves: string[] = [];
  const errors: unknown[] = [];
  ai.withHooks({
    onModelFallback: (_ctx, _request, from, to) => { moves.push(`${from.model.id}>${to.model.id}`); },
    onError: (_type, _message, error) => { errors.push(error); },
  } as any);
  return { ai: ai as any, called, moves, errors };
}

const hi = { messages: [{ role: 'user', content: 'Hi' }] };
async function streamed(ai: any, request: object, ctx?: object): Promise<string> {
  let out = '';
  for await (const chunk of ai.chat.stream(request, ctx)) out += chunk.content ?? '';
  return out;
}

describe('falling back from an unavailable model', () => {
  it('a selected model falls to the next best, for get and stream', async () => {
    const { ai, called, moves, errors } = await setup(['a']);
    expect((await ai.chat.get(hi)).content).toBe('b');
    expect(await streamed(ai, hi)).toBe('b');
    expect(called).toEqual(['a', 'b', 'a', 'b']);
    expect(moves).toEqual(['a>b', 'a>b']);
    expect(errors).toEqual([]);
  });

  it('gives up with the error once nothing is left', async () => {
    const { ai, called, errors } = await setup(['a', 'b', 'c']);
    await expect(ai.chat.get(hi)).rejects.toThrow(ModelUnavailableError);
    expect(called).toEqual(['a', 'b', 'c']);
    expect(errors).toHaveLength(1);
  });

  it('a named model fails on its own, and uses fallbackModels when there are any', async () => {
    const { ai, called } = await setup(['a', 'c']);
    await expect(ai.chat.get({ ...hi, model: 'a' })).rejects.toThrow(/a is unavailable/);
    expect(called).toEqual(['a']);
    expect((await ai.chat.get({ ...hi, model: 'a' }, { metadata: { fallbackModels: ['c', 'b'] } })).content).toBe('b');
    expect(called).toEqual(['a', 'a', 'c', 'b']);
    expect(await streamed(ai, hi, { metadata: { model: 'a', fallbackModels: ['b'] } })).toBe('b');
  });

  it('takes fallbackModels from the defaults, which no call changes', async () => {
    const { ai } = await setup(['a'], { defaultMetadata: { fallbackModels: ['c'] } });
    expect((await ai.chat.get(hi)).content).toBe('c');
    expect((await ai.chat.get(hi, { metadata: { required: ['streaming'], fallbackModels: ['b'] } })).content).toBe('b');
    expect(ai.config.defaultMetadata).toEqual({ weights: { cost: 1 }, fallbackModels: ['c'] });
  });

  it('counts a 404 under a provider error, and nothing else', async () => {
    const wrapped = (status: number) => (id: string) => Object.assign(new Error('[rec] failed'), { cause: Object.assign(new Error(`model: ${id}`), { status }) });
    expect((await (await setup(['a'], { error: wrapped(404) })).ai.chat.get(hi)).content).toBe('b');
    const other = await setup(['a'], { error: wrapped(500) });
    await expect(other.ai.chat.get(hi)).rejects.toThrow('[rec] failed');
    expect(other.called).toEqual(['a']);
  });

  it('never switches model once a stream has started', async () => {
    const { ai, called } = await setup(['a'], { late: true });
    await expect(streamed(ai, hi)).rejects.toThrow(ModelUnavailableError);
    expect(called).toEqual(['a']);
  });

  it('never embeds with another model unless one is named', async () => {
    const { ai, called } = await setup(['embed-a']);
    await expect(ai.embed.get({ texts: ['x'] })).rejects.toThrow(ModelUnavailableError);
    expect(called).toEqual(['embed-a']);
    await ai.embed.get({ texts: ['x'] }, { metadata: { fallbackModels: ['embed-b'] } });
    expect(called).toEqual(['embed-a', 'embed-a', 'embed-b']);
  });
});
