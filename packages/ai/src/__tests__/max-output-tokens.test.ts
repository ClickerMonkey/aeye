/**
 * `AIConfig.maxOutputTokens`: every request says how long its answer may be,
 * so a provider's own small default never cuts it short.
 */

import { AI } from '../ai.js';
import { defaultMaxTokens } from '../common.js';
import type { ModelInfo, ModelParameter, Provider, Request } from '../types.js';

async function sentWith(maxOutputTokens: boolean | number | undefined, info: Partial<ModelInfo>, request: Partial<Request> = {}) {
  const sent: Request[] = [];
  const provider = {
    name: 'rec', config: {}, priority: 10,
    async listModels() {
      return [{ id: 'm', provider: 'rec', name: 'm', contextWindow: 100_000, maxOutputTokens: 32_000, tier: 'efficient', capabilities: new Set(['chat', 'streaming', 'vision']), pricing: {}, ...info }];
    },
    async checkHealth() { return true; },
    createExecutor: () => async (r: Request) => { sent.push(r); return { content: 'ok', finishReason: 'stop' }; },
    createStreamer: () => async function* (r: Request) { sent.push(r); yield { content: 'ok', finishReason: 'stop' }; },
    submitBatch: async (requests: Request[]) => { sent.push(...requests); return { id: '1', provider: 'rec', model: 'm', status: 'running' }; },
  } as unknown as Provider;
  const ai = AI.with().providers({ rec: provider }).create({ maxOutputTokens, defaultMetadata: { model: 'm' } } as any) as any;
  await ai.models.refresh();
  const chat = { messages: [{ role: 'user', content: 'Hi' }], ...request };
  await ai.chat.get(chat);
  for await (const _ of ai.chat.stream(chat)) { /* drained */ }
  await ai.batch.submit([chat], {});
  await ai.image.analyze.get({ prompt: 'What is it?', images: ['data:image/png;base64,AAAA'], maxTokens: request.maxTokens });
  expect(chat).not.toHaveProperty('maxTokens', request.maxTokens === undefined ? expect.anything() : 'never');
  return sent.map(r => r.maxTokens);
}

describe('AIConfig.maxOutputTokens', () => {
  it('is off by default', async () => {
    expect(await sentWith(undefined, {})).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('sends the model limit, or the number when lower, on chat, streams, batches and image analysis', async () => {
    expect(await sentWith(true, {})).toEqual([32_000, 32_000, 32_000, 32_000]);
    expect(await sentWith(8_000, {})).toEqual([8_000, 8_000, 8_000, 8_000]);
    expect(await sentWith(64_000, {})).toEqual([32_000, 32_000, 32_000, 32_000]);
  });

  it('leaves a request that sets its own alone', async () => {
    expect(await sentWith(true, { supportedParameters: new Set<ModelParameter>(['maxTokens']) }, { maxTokens: 50 })).toEqual([50, 50, 50, 50]);
  });

  it('sends nothing without the model limit, or to a model that takes none', async () => {
    const no = [undefined, undefined, undefined, undefined];
    expect(await sentWith(true, { maxOutputTokens: undefined })).toEqual(no);
    expect(await sentWith(8_000, { maxOutputTokens: undefined })).toEqual([8_000, 8_000, 8_000, 8_000]);
    expect(await sentWith(true, { supportedParameters: new Set<ModelParameter>(['stop']) })).toEqual(no);
  });

  it('leaves room for the prompt in the context window', () => {
    // Many catalogs list the whole window as the output limit, which providers refuse beside any prompt
    const whole = { contextWindow: 10_000, maxOutputTokens: 10_000 };
    expect(defaultMaxTokens(true, whole, 2_000)).toBe(10_000 - 2_500 - 256);
    expect(defaultMaxTokens(true, whole, 9_000)).toBeUndefined();
    expect(defaultMaxTokens(true, { contextWindow: 0, maxOutputTokens: 10_000 }, 9_000)).toBe(10_000);
  });
});
