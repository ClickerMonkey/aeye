/**
 * AI Common Helper Tests
 */

import { applyModelOverride, clampReasoningEffort, mergeData, OPTIONAL_REQUEST_PARAMETERS, supportedRequest } from '../common.js';
import type { ModelInfo } from '../types.js';

describe('clampReasoningEffort', () => {
  it('keeps an accepted effort', () => {
    expect(clampReasoningEffort('high', ['low', 'medium', 'high'])).toBe('high');
  });

  it('keeps any effort when acceptance is unknown', () => {
    expect(clampReasoningEffort('max')).toBe('max');
    expect(clampReasoningEffort('max', [])).toBe('max');
  });

  it('moves to the nearest accepted effort', () => {
    expect(clampReasoningEffort('max', ['low', 'medium', 'high'])).toBe('high');
    expect(clampReasoningEffort('none', ['low', 'medium', 'high'])).toBe('low');
  });

  it('prefers the lower effort on a tie', () => {
    expect(clampReasoningEffort('medium', ['low', 'high'])).toBe('low');
  });

  it('keeps reasoning on unless none is asked for', () => {
    // DeepSeek V4 takes none, high and xhigh; GPT-5.4 has no minimal
    expect(clampReasoningEffort('low', ['none', 'high', 'xhigh'])).toBe('high');
    expect(clampReasoningEffort('minimal', ['none', 'low', 'medium', 'high', 'xhigh'])).toBe('low');
    expect(clampReasoningEffort('none', ['none', 'high'])).toBe('none');
    expect(clampReasoningEffort('low', ['none'])).toBe('none');
  });
});

describe('supportedRequest', () => {
  const every = {
    messages: [], temperature: 0.5, topP: 0.9, frequencyPenalty: 0.1, presencePenalty: 0.1, logitBias: { '1': 1 }, seed: 7,
    stop: ['x'], logProbabilities: true, reason: { effort: 'high' as const }, verbosity: 'low' as const, serviceTier: 'flex' as const,
  };

  it('drops every optional setting the model does not list', () => {
    const { request, dropped } = supportedRequest(every, { supportedParameters: new Set(['maxTokens', 'stop', 'reason']) });
    expect(request).toEqual({ messages: [], stop: ['x'], reason: { effort: 'high' } });
    expect(dropped.sort()).toEqual(OPTIONAL_REQUEST_PARAMETERS.map(([p]) => p).filter(p => p !== 'stop' && p !== 'reason').sort());
  });

  it('keeps everything for a model whose parameters are unknown', () => {
    expect(supportedRequest(every, {}).request).toBe(every);
    expect(supportedRequest(every, { supportedParameters: new Set() }).request).toBe(every);
  });
});

describe('model overrides merge data deeply', () => {
  const model: ModelInfo = {
    id: 'm', provider: 'p', name: 'm', capabilities: new Set(['chat']), tier: 'flagship', pricing: { text: { input: 1, output: 2 } }, contextWindow: 1,
    schema: { base: 'anthropic', limits: { requestProperties: 54, requestOptionals: 24 } },
    providerOptions: { anthropic: { thinking: 'adaptive', forcedToolChoice: true } },
  };

  it('one limit or one provider option changes, the rest stays', () => {
    const out = applyModelOverride(model, { schema: { limits: { requestProperties: 66 } }, providerOptions: { anthropic: { forcedToolChoice: false } } });
    expect(out.schema).toEqual({ base: 'anthropic', limits: { requestProperties: 66, requestOptionals: 24 } });
    expect(out.providerOptions).toEqual({ anthropic: { thinking: 'adaptive', forcedToolChoice: false } });
    expect(out.pricing).toEqual(model.pricing);
  });

  it("an embedding model's data merges: one prefix changes, its size stays", () => {
    const embedder = { ...model, embedding: { dimensions: 768, prefixes: { document: 'title: none | text: ', query: 'q: ' } } };
    expect(applyModelOverride(embedder, { embedding: { prefixes: { query: 'task: search result | query: ' } } }).embedding)
      .toEqual({ dimensions: 768, prefixes: { document: 'title: none | text: ', query: 'task: search result | query: ' } });
  });

  it('arrays and sets replace, undefined keeps', () => {
    expect(mergeData({ a: [1, 2], b: 1 }, { a: [3], b: undefined })).toEqual({ a: [3], b: 1 });
    const caps = new Set(['x']);
    expect(applyModelOverride(model, { capabilities: caps as any }).capabilities).toBe(caps);
  });
});
