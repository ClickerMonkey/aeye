/**
 * Token usage from the shapes the endpoints really return (captured from
 * live gpt-6-luna calls): prompt totals split so each token is counted once,
 * cache writes included.
 */

import { AI } from '@aeye/ai';
import type OpenAI from 'openai';
import { chatUsage, responsesUsage } from '../convert.js';

const pricing = { text: { input: 0.1, output: 0.5, cached: 0.01, cacheWrite: 0.125 } };
const model = { id: 'gpt-6-luna', provider: 'openai', name: 'Luna', capabilities: new Set<never>(), tier: 'flagship' as const, pricing, contextWindow: 1_000_000 };
const ai = AI.with().providers({}).create({});

describe('responsesUsage', () => {
  it('counts a cache write apart from input, so the prompt adds up', () => {
    const wire = {
      input_tokens: 5613,
      input_tokens_details: { cache_write_tokens: 5610, cache_write_tokens_details: { ttl_12h_tokens: 0, ttl_30m_tokens: 5610 }, cached_tokens: 0 },
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 5618,
    } as OpenAI.Responses.ResponseUsage;

    const usage = responsesUsage(wire);

    expect(usage).toEqual({ text: { input: 3, output: 5, cached: undefined, cacheWrite: 5610 } });
    expect((usage.text?.input ?? 0) + (usage.text?.cached ?? 0) + (usage.text?.cacheWrite ?? 0)).toBe(wire.input_tokens);
    // 3 × $0.10 + 5610 × $0.125 + 5 × $0.50 per million
    expect(ai.calculateCost(model, usage)).toBeCloseTo(0.00070405, 10);
  });

  it('counts a cache read apart from input', () => {
    const usage = responsesUsage({
      input_tokens: 5613,
      input_tokens_details: { cache_write_tokens: 0, cached_tokens: 5610 },
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 5618,
    } as OpenAI.Responses.ResponseUsage);

    expect(usage).toEqual({ text: { input: 3, output: 5, cached: 5610, cacheWrite: undefined } });
    expect(ai.calculateCost(model, usage)).toBeCloseTo(0.0000589, 10);
  });

  it('takes reasoning out of output', () => {
    const usage = responsesUsage({
      input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 300, output_tokens_details: { reasoning_tokens: 259 }, total_tokens: 400,
    } as OpenAI.Responses.ResponseUsage);
    expect(usage).toEqual({ text: { input: 100, output: 41, cached: undefined, cacheWrite: undefined }, reasoning: { output: 259 } });
  });
});

describe('chatUsage', () => {
  it('splits an OpenRouter prompt into input, cache write and cache read', () => {
    const written = chatUsage({
      prompt_tokens: 5613, completion_tokens: 5, total_tokens: 5618,
      prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 5610, audio_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 0, audio_tokens: 0 },
    } as OpenAI.CompletionUsage);
    const read = chatUsage({
      prompt_tokens: 5613, completion_tokens: 5, total_tokens: 5618,
      prompt_tokens_details: { cached_tokens: 5610, cache_write_tokens: 0, audio_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 0, audio_tokens: 0 },
    } as OpenAI.CompletionUsage);

    expect(written.text).toEqual({ input: 3, output: 5, cached: undefined, cacheWrite: 5610 });
    expect(read.text).toEqual({ input: 3, output: 5, cached: 5610, cacheWrite: undefined });
  });
});
