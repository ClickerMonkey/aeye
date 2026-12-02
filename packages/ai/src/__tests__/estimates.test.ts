/**
 * Estimates before a call, as `beforeRequest` hands them to a budget: never $0 on a model that isn't free, rerank and
 * decisions priced the way the providers bill them, and chat cache-aware and conservative.
 */

import { a } from '@aeye/core';
import { AI } from '../ai.js';
import { DECISION_PROMPT_OVERHEAD } from '../apis/decide.js';
import { CHAT_OUTPUT_ESTIMATE } from '../apis/chat.js';
import { pricingStatus } from '../common.js';
import type { DecisionRequest, ModelInfo, ModelPricing, RerankRequest } from '../types.js';
import { createMockProvider } from './mocks/provider.mock.js';

const model = (id: string, capability: 'rerank' | 'decision' | 'chat', pricing: ModelPricing): ModelInfo => ({
  id, provider: 'mock', name: id, capabilities: new Set(capability === 'chat' ? ['chat', 'streaming', 'tools'] : [capability]), tier: 'efficient', pricing, contextWindow: 100_000, maxOutputTokens: 4096, supportedParameters: new Set(['maxTokens', 'tools', 'toolChoice']),
});

/** An AI over one model whose `beforeRequest` records each estimate. */
function setup(info: ModelInfo, config: { fallbackEstimate?: number } = {}) {
  const estimates: number[] = [];
  const provider = {
    ...createMockProvider({ name: 'mock', models: [info] }),
    rerank: async (request: RerankRequest) => ({ results: request.documents.map((_, index) => ({ index, score: 1 })), model: info.id }),
    decide: async (_request: DecisionRequest) => ({ answers: {}, model: info.id }),
  };
  const ai = AI.with().providers({ mock: provider }).create({ ...config }).withHooks({
    beforeRequest: (_ctx, _request, _selected, _usage, estimate) => { estimates.push(estimate); },
  });
  return { ai, estimates };
}

describe('pricingStatus', () => {
  it('tells paid, free and unpriced models apart', () => {
    expect(pricingStatus({ id: 'm', pricing: { perRequest: 0.002 } })).toBe('paid');
    expect(pricingStatus({ id: 'm', pricing: { text: { input: 0, output: 0 } } })).toBe('free');
    expect(pricingStatus({ id: 'm:free', pricing: {} })).toBe('free');
    expect(pricingStatus({ id: 'm', pricing: { text: {} } })).toBe('unknown');
  });
});

describe('the $0-estimate guard', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { warn.mockRestore(); });

  it('estimates an unpriced model at the fallback, not $0, and says so once', async () => {
    const { ai, estimates } = setup(model('unpriced-rerank', 'rerank', { text: {} }), { fallbackEstimate: 0.02 });
    await ai.models.refresh();
    await ai.rerank.get({ query: 'q', documents: ['a'] });
    await ai.rerank.get({ query: 'q', documents: ['b'] });
    expect(estimates).toEqual([0.02, 0.02]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('mock/unpriced-rerank');
  });

  it('estimates a paid model whose prices miss what the call bills at the fallback', async () => {
    // a rerank model priced only for output: the estimate's input tokens cost nothing
    const { ai, estimates } = setup(model('odd-rerank', 'rerank', { text: { output: 1 } }));
    await ai.models.refresh();
    await ai.rerank.get({ query: 'q', documents: ['a'] });
    expect(estimates).toEqual([0.01]);
  });

  it('leaves a free model at $0', async () => {
    const { ai, estimates } = setup(model('local-rerank', 'rerank', { text: { input: 0, output: 0 } }));
    await ai.models.refresh();
    await ai.rerank.get({ query: 'q', documents: ['a'] });
    expect(estimates).toEqual([0]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('rerank estimates', () => {
  it('prices a per-request model once per 100 documents', async () => {
    const { ai, estimates } = setup(model('cohere-like', 'rerank', { perRequest: 0.002 }));
    await ai.models.refresh();
    await ai.rerank.get({ query: 'capital of France', documents: ['Paris', 'Berlin'] });
    await ai.rerank.get({ query: 'q', documents: Array.from({ length: 150 }, (_, i) => `doc ${i}`) });
    expect(estimates[0]).toBeCloseTo(0.002, 10);
    expect(estimates[1]).toBeCloseTo(0.004, 10);
  });

  it('prices a per-token model on the query read with every document', async () => {
    const { ai, estimates } = setup(model('token-rerank', 'rerank', { text: { input: 1_000_000 } }));
    await ai.models.refresh();
    // 8 characters a query, 4 a document: (2 + 1) tokens for each of 2 documents at $1 a token
    await ai.rerank.get({ query: '12345678', documents: ['abcd', 'efgh'] });
    expect(estimates[0]).toBeGreaterThanOrEqual(6);
  });
});

describe('decision estimates', () => {
  it('include the prompt the model wraps the input and questions in', async () => {
    const { ai, estimates } = setup(model('jev-like', 'decision', { text: { input: 0.042 } }));
    await ai.models.refresh();
    await ai.decide.get({ input: 'I was charged twice for my order.', questions: { billing: { type: 'predicate', instructions: 'Is this about billing?' } } });
    // measured: this call billed 283 input tokens ($0.0000119); without the overhead it was estimated at ~30
    expect(DECISION_PROMPT_OVERHEAD).toBeGreaterThanOrEqual(283);
    expect(estimates[0]).toBeGreaterThanOrEqual((283 * 0.042) / 1_000_000);
  });
});

describe('chat estimates', () => {
  const pricing = { text: { input: 1, output: 2, cached: 0.1, cacheWrite: 1.25 } };
  const long = 'x'.repeat(4000);

  function chat() {
    const usages: Array<{ input?: number; cached?: number; cacheWrite?: number; output?: number }> = [];
    const info = model('cache-chat', 'chat', pricing);
    const ai = AI.with().providers({ mock: createMockProvider({ name: 'mock', models: [info] }) }).create({}).withHooks({
      beforeRequest: (_ctx, _request, _selected, usage) => { usages.push({ ...usage.text }); },
    });
    return { ai, usages };
  }

  it('prices an unknown prompt as all cache write, and adds the answer', async () => {
    const { ai, usages } = chat();
    await ai.models.refresh();
    await ai.chat.get({ messages: [{ role: 'user', content: long }] });
    expect(usages[0]?.input).toBeUndefined();
    expect(usages[0]?.cacheWrite).toBeGreaterThanOrEqual(1000);
    expect(usages[0]?.cached).toBeUndefined();
    expect(usages[0]?.output).toBe(CHAT_OUTPUT_ESTIMATE);
  });

  it('prices the part a conversation already sent as a cache read, the new part as a write', async () => {
    const { ai, usages } = chat();
    await ai.models.refresh();
    await ai.chat.get({ messages: [{ role: 'user', content: long }], cacheKey: 'session-1', maxTokens: 100 });
    await ai.chat.get({ messages: [{ role: 'user', content: long }, { role: 'assistant', content: 'ok' }, { role: 'user', content: long }], cacheKey: 'session-1', maxTokens: 100 });
    const [first, second] = usages;
    expect(second?.cached).toBe(first?.cacheWrite);
    expect(second?.cacheWrite).toBeGreaterThanOrEqual(1000);
    expect(second?.output).toBe(100);
    // another conversation has seen nothing
    await ai.chat.get({ messages: [{ role: 'user', content: long }], cacheKey: 'session-2' });
    expect(usages[2]?.cached).toBeUndefined();
  });

  it('counts the tools the model reads', async () => {
    const { ai, usages } = chat();
    await ai.models.refresh();
    const parameters = a.object({ query: a.string().describe('x'.repeat(2000)) }).bind();
    await ai.chat.get({ messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'search', description: 'Find things', parameters }] });
    await ai.chat.get({ messages: [{ role: 'user', content: 'hi' }] });
    expect((usages[0]?.cacheWrite ?? 0) - (usages[1]?.cacheWrite ?? 0)).toBeGreaterThanOrEqual(400);
  });
});
