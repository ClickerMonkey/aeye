/**
 * OpenRouter answers a model nothing can serve with a 404 ("No endpoints
 * found…"), as an HTTP status or as a code inside a 200 answer or a stream.
 * It's never retried and comes out as `ModelUnavailableError`, so the call
 * moves to another model.
 */

import { AI, type AIContextAny, type ModelInfo } from '@aeye/ai';
import { ModelUnavailableError } from '@aeye/core';
import { OpenRouterProvider } from '../openrouter.js';

const MESSAGE = 'No endpoints found that can handle the requested parameters.';
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const stream = (...events: unknown[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const fine = { id: '1', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hello' } }] };

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function answer(...replies: (() => Response)[]): { models: string[] } {
  const models: string[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    models.push(JSON.parse(String(init.body)).model);
    return (replies[models.length - 1] ?? replies[replies.length - 1])();
  }) as typeof fetch;
  return { models };
}

const provider = () => new OpenRouterProvider({ apiKey: 'test', retry: { maxRetries: 2, initialDelay: 1 } });
const request = { model: 'x/gone', messages: [{ role: 'user' as const, content: 'Hi' }] };
const ctx = {} as AIContextAny;

const unavailable: [string, () => Response][] = [
  ['a 404', () => reply({ error: { message: MESSAGE, code: 404 } }, 404)],
  ['a 200 with the 404 in its body', () => reply({ error: { message: MESSAGE, code: 404 } })],
  ['an unknown model id', () => reply({ error: { message: 'x/gone is not a valid model ID', code: 400 } }, 400)],
];

describe('an OpenRouter model nothing can serve', () => {
  it.each(unavailable)('is a ModelUnavailableError, sent once: %s', async (_, response) => {
    const { models } = answer(response);
    const error = await provider().createExecutor()(request, ctx, {}).catch(e => e);
    expect(error).toBeInstanceOf(ModelUnavailableError);
    expect(error).toMatchObject({ provider: 'openrouter', model: 'x/gone' });
    expect(models).toHaveLength(1);
  });

  it('is found when a stream opens and then says so', async () => {
    const { models } = answer(() => stream({ error: { message: MESSAGE, code: 404 } }));
    const run = async () => { for await (const _ of provider().createStreamer()(request, ctx, {})) { /* drained */ } };
    await expect(run()).rejects.toThrow(ModelUnavailableError);
    expect(models).toHaveLength(1);
  });

  it('still retries a busy upstream reported in the body', async () => {
    const { models } = answer(() => reply({ error: { message: 'Rate limited upstream', code: 429 } }), () => reply(fine));
    expect((await provider().createExecutor()(request, ctx, {})).content).toBe('hello');
    expect(models).toHaveLength(2);
  });

  it('leaves other bad requests as they are', async () => {
    answer(() => reply({ error: { message: 'temperature must be a number', code: 400 } }, 400));
    const error = await provider().createExecutor()(request, ctx, {}).catch(e => e);
    expect(error).not.toBeInstanceOf(ModelUnavailableError);
    expect(error.status).toBe(400);
  });

  it('moves a call to its next model, streaming or not', async () => {
    const info = (id: string): ModelInfo => ({ id, provider: 'openrouter', name: id, capabilities: new Set(['chat', 'streaming']), tier: 'flagship', pricing: {}, contextWindow: 1000 }) as ModelInfo;
    const ai = AI.with().providers({ openrouter: provider() }).create({ models: [info('x/gone'), info('x/up')], defaultMetadata: { fallbackModels: ['x/up'] } });
    let { models } = answer(unavailable[0][1], () => reply(fine));
    expect((await ai.chat.get(request)).content).toBe('hello');
    expect(models).toEqual(['x/gone', 'x/up']);

    ({ models } = answer(unavailable[0][1], () => stream({ ...fine, object: 'chat.completion.chunk', choices: [{ index: 0, finish_reason: 'stop', delta: { content: 'hello' } }] })));
    let text = '';
    for await (const chunk of ai.chat.stream(request)) text += chunk.content ?? '';
    expect(text).toBe('hello');
    expect(models).toEqual(['x/gone', 'x/up']);
  });
});
