/**
 * Nothing a model's data says it doesn't take goes on the wire: for every
 * Google model in @aeye/models, a request that sets every optional setting
 * is sent with only what that model's `supportedParameters`,
 * `reasoningEfforts` and `providerOptions.google` allow. And behaviour
 * follows the data, not the id: the same id with other data is sent other
 * things.
 */

import type { ModelInfo, ModelParameter } from '@aeye/ai';
import type { Request } from '@aeye/core';
import { googleOptions } from '../models.js';
import { content, ctx, FakeFetch, googleModels, info, provider } from './fake.js';

const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';

/** Every optional chat setting, a cache breakpoint and an image asking for its own resolution. */
const everything: Request = {
  messages: [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: [{ type: 'text', content: 'A long manual. '.repeat(5), cacheBreakpoint: true }, { type: 'image', content: PIXEL, detail: 'high' }] },
    { role: 'user', content: 'Hello' },
  ],
  temperature: 0.5,
  topP: 0.9,
  frequencyPenalty: 0.2,
  presencePenalty: 0.2,
  logitBias: { 1: 1 },
  logProbabilities: true,
  seed: 7,
  stop: ['END'],
  reason: { effort: 'high' },
  serviceTier: 'flex',
  maxTokens: 1000,
};

/** The generationConfig field each parameter is sent as. */
const FIELDS: Array<[ModelParameter, string]> = [
  ['temperature', 'temperature'],
  ['topP', 'topP'],
  ['frequencyPenalty', 'frequencyPenalty'],
  ['presencePenalty', 'presencePenalty'],
  ['seed', 'seed'],
  ['stop', 'stopSequences'],
  ['reason', 'thinkingConfig'],
  ['logProbabilities', 'responseLogprobs'],
];

/** What the provider sends a model for `everything` (the generateContent body, and whether a cache was made). */
async function sent(model: ModelInfo) {
  const fake = new FakeFetch();
  fake.fallback = (request) => /cachedContents/.test(request.url)
    ? { json: { name: 'cachedContents/x', expireTime: new Date(Date.now() + 3600_000).toISOString() } }
    : content([{ text: 'ok' }]);
  await provider(fake, { explicitCaching: true, modelInfo: [model] }).createExecutor()(everything, ctx, { model });
  const call = fake.sent.find(s => /:generateContent/.test(s.url))!;
  return { body: call.body, cached: fake.sent.some(s => /cachedContents/.test(s.url)) };
}

const chatModels = googleModels.filter(m => ['chat', 'image'].includes(googleOptions(m).kind ?? '')).map(m => [m.id, m] as const);

describe.each(chatModels)('%s: only what its data allows goes on the wire', (_id, model) => {
  it('sends each optional setting only when supportedParameters lists it', async () => {
    const { body } = await sent(model);
    const config = body.generationConfig ?? {};
    for (const [param, field] of FIELDS) {
      if (!model.supportedParameters?.has(param)) expect([param, config[field]]).toEqual([param, undefined]);
    }
    if (!model.supportedParameters?.has('serviceTier')) expect(body.serviceTier).toBeUndefined();
  });

  it('thinks only as its data says: a level it accepts, a budget in its range, or nothing', async () => {
    const { body } = await sent(model);
    const thinking = body.generationConfig?.thinkingConfig;
    const options = googleOptions(model).thinking;
    if (!thinking) return;
    if (thinking.thinkingLevel) {
      expect(options?.style).toBe('level');
      // A model newer than its docs page lists no levels: it is sent the ones every level model takes
      expect(model.reasoningEfforts ?? ['low', 'medium', 'high']).toContain(thinking.thinkingLevel.toLowerCase());
    }
    if (thinking.thinkingBudget !== undefined) {
      expect(options?.style).toBe('budget');
      expect(thinking.thinkingBudget).toBeGreaterThanOrEqual(options!.budget!.min);
      expect(thinking.thinkingBudget).toBeLessThanOrEqual(options!.budget!.max);
    }
  });

  it('caches explicitly and sets per-part media resolution only where its data says so', async () => {
    const { body, cached } = await sent(model);
    const options = googleOptions(model);
    expect(cached).toBe(!!options.explicitCaching);
    const parts = (body.contents ?? []).flatMap((c: any) => c.parts ?? []);
    const resolution = parts.some((p: any) => p.mediaResolution);
    if (!options.partMediaResolution) expect(resolution).toBe(false);
  });
});

const imageModels = googleModels.filter(m => googleOptions(m).kind === 'image').map(m => [m.id, m] as const);

describe.each(imageModels)('%s: image sizes and ratios from its data', (_id, model) => {
  it.each(['512x512', '4000x500', '3840x2160', '1080x1920'])('%s', async (size) => {
    const fake = new FakeFetch().reply(content([{ inlineData: { data: 'AA==', mimeType: 'image/png' } }]));
    await provider(fake, { modelInfo: [model] }).generateImage!({ prompt: 'x', size, quality: 'high', model }, ctx);
    const imageConfig = fake.body().generationConfig?.imageConfig ?? {};
    const image = googleOptions(model).image;
    if (imageConfig.imageSize !== undefined) expect(image?.sizes).toContain(imageConfig.imageSize);
    if (imageConfig.aspectRatio !== undefined) expect(image?.aspectRatios).toContain(imageConfig.aspectRatio);
    if (!image?.sizes.length) expect(imageConfig.imageSize).toBeUndefined();
  });
});

describe('behaviour follows the data, not the id', () => {
  it('the same id with other data is sent other things', async () => {
    const real = info('gemini-3.8-flash');
    const withSampling: ModelInfo = { ...real, supportedParameters: new Set([...real.supportedParameters!, 'temperature', 'presencePenalty']) };
    const noThinking: ModelInfo = { ...real, supportedParameters: new Set([...real.supportedParameters!].filter(p => p !== 'reason' && p !== 'serviceTier')) };
    const budget: ModelInfo = { ...real, providerOptions: { google: { ...googleOptions(real), thinking: { style: 'budget', budget: { min: 100, max: 200, off: false } }, explicitCaching: false, partMediaResolution: false } } };

    expect((await sent(real)).body.generationConfig.temperature).toBeUndefined();
    expect((await sent(withSampling)).body.generationConfig).toMatchObject({ temperature: 0.5, presencePenalty: 0.2 });

    const off = await sent(noThinking);
    expect(off.body.generationConfig.thinkingConfig).toBeUndefined();
    expect(off.body.serviceTier).toBeUndefined();

    const b = await sent(budget);
    expect(b.body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 200, includeThoughts: true });
    expect(b.cached).toBe(false);
    expect((b.body.contents as any[]).flatMap(c => c.parts).some((p: any) => p.mediaResolution)).toBe(false);
    const flagged = await sent(real);
    expect(flagged.cached).toBe(true);
  });

  it('a model it has no data for gets the documented conservative default', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }]));
    await provider(fake, { modelInfo: [] }).createExecutor()(everything, ctx, { model: 'gemini-9-flash' });
    const body = fake.body();
    expect(body.generationConfig).not.toHaveProperty('temperature');
    expect(body.generationConfig).not.toHaveProperty('presencePenalty');
    expect(body.serviceTier).toBeUndefined();
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true });
    expect(body.cachedContent).toBeUndefined();
  });
});
