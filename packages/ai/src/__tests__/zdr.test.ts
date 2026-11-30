/**
 * Zero data retention in the AI layer: selection, named models, defaults,
 * provider-level requirements, and the metadata the provider receives.
 */

import { AI } from '../ai.js';
import { zdrRefusal, ZDRError, zdrRequested } from '../privacy.js';
import type { AIContextAny, DecisionRequest, ModelInfo, Request } from '../types.js';
import { createMockProvider } from './mocks/provider.mock.js';

const model = (id: string, privacy: ModelInfo['privacy'], cost: number, capability: 'decision' | 'rerank' = 'decision'): ModelInfo => ({
  id,
  provider: 'mock',
  name: id,
  capabilities: new Set(privacy?.zdr ? [capability, 'zdr' as const] : [capability]),
  tier: 'efficient',
  pricing: { text: { input: cost } },
  contextWindow: 8192,
  privacy,
});

// The cheaper model keeps data; only the dearer one is ZDR
const KEEPER = model('keeper', { zdr: false, reason: 'keeps logs' }, 0.1);
const SAFE = model('safe', { zdr: true, zdrBy: 'request' }, 1);

function setup(options: { requiresZDR?: boolean; zdrRefusal?: boolean; defaultZDR?: boolean } = {}) {
  const seen: Array<{ request: DecisionRequest; ctx: AIContextAny }> = [];
  const provider = {
    ...createMockProvider({ name: 'mock', models: [KEEPER, SAFE] }),
    decide: async (request: DecisionRequest, ctx: AIContextAny) => {
      seen.push({ request, ctx });
      return { answers: {}, model: 'x', usage: {} };
    },
    zdrRefusal: options.zdrRefusal === false ? undefined : (m: ModelInfo) => zdrRefusal(m, { provider: 'mock', by: 'request' }),
    requiresZDR: () => options.requiresZDR === true,
  };
  const ai = AI.with().providers({ mock: provider }).create({ models: [KEEPER, SAFE], ...(options.defaultZDR ? { defaultMetadata: { zdr: true } } : {}) });
  return { ai, seen };
}

const ask: DecisionRequest = { input: 'x', questions: { yes: { type: 'predicate', instructions: 'Yes?' } } };
const picked = (seen: Array<{ ctx: AIContextAny }>) => (seen[0].ctx.metadata?.model as ModelInfo).id;

describe('zero data retention', () => {
  it('selection picks the cheapest model when ZDR is not required', async () => {
    const { ai, seen } = setup();
    await ai.decide.get(ask);
    expect(picked(seen)).toBe('keeper');
    expect(seen[0].ctx.metadata?.zdr).toBeUndefined();
  });

  it('selection skips models that can\'t keep it, and tells the provider', async () => {
    const { ai, seen } = setup();
    await ai.decide.get(ask, { metadata: { zdr: true } });
    expect(picked(seen)).toBe('safe');
    expect(seen[0].ctx.metadata?.zdr).toBe(true);
  });

  it('the AI\'s default metadata requires it for every call', async () => {
    const { ai, seen } = setup({ defaultZDR: true });
    await ai.decide.get(ask);
    expect(picked(seen)).toBe('safe');
    expect(seen[0].ctx.metadata?.zdr).toBe(true);
  });

  it('a provider that requires it is held to it even when the call doesn\'t ask', async () => {
    const { ai, seen } = setup({ requiresZDR: true });
    await ai.decide.get(ask);
    expect(picked(seen)).toBe('safe');
    expect(seen[0].ctx.metadata?.zdr).toBe(true);
  });

  it('refuses a named model that can\'t keep it, before calling the provider', async () => {
    const { ai, seen } = setup();
    await expect(ai.decide.get({ ...ask, model: 'keeper' }, { metadata: { zdr: true } })).rejects.toThrow(ZDRError);
    await expect(ai.decide.get({ ...ask, model: 'keeper' }, { metadata: { zdr: true } })).rejects.toThrow(/keeper on mock was not called: keeps logs/);
    expect(seen).toHaveLength(0);
  });

  it('a provider that doesn\'t say how it keeps no data is never called under ZDR', async () => {
    const { ai, seen } = setup({ zdrRefusal: false });
    await expect(ai.decide.get({ ...ask, model: 'safe' }, { metadata: { zdr: true } })).rejects.toThrow(/doesn't say how it keeps no data/);
    await expect(ai.decide.get(ask, { metadata: { zdr: true } })).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it('a call can\'t turn off a default requirement', () => {
    const { ai } = setup({ defaultZDR: true });
    expect(ai.mergeMetadata({ zdr: true }, { zdr: false }).zdr).toBe(true);
    expect(ai.mergeMetadata({}, { zdr: true }).zdr).toBe(true);
  });

  it('refuses batches', async () => {
    const provider = { ...createMockProvider({ name: 'mock', models: [SAFE] }), submitBatch: jest.fn(), zdrRefusal: () => undefined };
    const ai = AI.with().providers({ mock: provider }).create({ models: [SAFE] });
    const chat: Request = { messages: [{ role: 'user', content: 'hi' }], model: 'safe' };
    await expect(ai.batch.submit([chat], { metadata: { zdr: true } })).rejects.toThrow(ZDRError);
    expect(provider.submitBatch).not.toHaveBeenCalled();
  });
});

describe('zdrRefusal', () => {
  const m = (privacy?: ModelInfo['privacy']) => ({ id: 'm', privacy });

  it('reads the model over the provider\'s way', () => {
    expect(zdrRefusal(m(), { provider: 'p', by: 'request' })).toBeUndefined();
    expect(zdrRefusal(m(), { provider: 'p', by: 'host' })).toBeUndefined();
    expect(zdrRefusal(m({ zdr: false }), { provider: 'p', by: 'request' })).toMatch(/only with data retention/);
    expect(zdrRefusal(m(), { provider: 'p', by: false, never: 'never' })).toBe('never');
  });

  it('needs the account arrangement where ZDR is the account\'s', () => {
    expect(zdrRefusal(m({ zdr: true, zdrBy: 'account' }), { provider: 'p', by: 'request' })).toMatch(/zdrAccount/);
    expect(zdrRefusal(m({ zdr: true }), { provider: 'p', by: 'account', account: true })).toBeUndefined();
  });

  it('zdrRequested reads any of the metadata', () => {
    expect(zdrRequested(undefined, { zdr: false }, { zdr: true })).toBe(true);
    expect(zdrRequested(undefined, {})).toBe(false);
  });
});
