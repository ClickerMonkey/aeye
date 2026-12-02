/**
 * Token usage from the shapes the endpoints really return (captured from
 * live gpt-6-luna calls): prompt totals split so each token is counted once,
 * cache writes included.
 */

import { AI } from '@aeye/ai';
import type OpenAI from 'openai';
import { chatUsage, responsesUsage, transcriptionUsage } from '../convert.js';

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

  it('prices 12-hour cache writes at their own rate (2.5x input, not the 30-minute 1.25x)', () => {
    const usage = responsesUsage({
      input_tokens: 5000,
      input_tokens_details: { cache_write_tokens: 4000, cache_write_tokens_details: { ttl_12h_tokens: 3000, ttl_30m_tokens: 1000 }, cached_tokens: 0 },
      output_tokens: 0,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 5000,
    } as OpenAI.Responses.ResponseUsage);

    expect(usage.text).toEqual({ input: 1000, cacheWrite: 1000, cacheWriteLong: 3000 });
    const priced = { ...model, pricing: { text: { ...pricing.text, cacheWriteLong: 0.25 } } };
    // 1000 × $0.10 + 1000 × $0.125 + 3000 × $0.25 per million
    expect(ai.calculateCost(priced, usage)).toBeCloseTo(0.000975, 10);
    // without a 12-hour price it costs what a write does
    expect(ai.calculateCost(model, usage)).toBeCloseTo(0.0006, 10);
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

describe('transcriptionUsage', () => {
  it('prices a token-billed transcript: the text it writes is text output, its audio is audio input', async () => {
    const { models } = await import('@aeye/models');
    const info = models.find((m) => m.provider === 'openai' && m.id === 'gpt-4o-transcribe');
    if (info === undefined) throw new Error('gpt-4o-transcribe is not in @aeye/models');
    const usage = transcriptionUsage({ type: 'tokens', input_tokens: 1000, output_tokens: 200, total_tokens: 1200, input_token_details: { audio_tokens: 1000, text_tokens: 0 } });
    expect(usage).toEqual({ text: { output: 200 }, audio: { input: 1000 } });
    // 1000 audio tokens at $6 and 200 transcript tokens at $10 per million: the transcript is no longer $0
    expect(ai.calculateCost(info, usage)).toBeCloseTo(0.006 + 0.002, 10);
  });
});
