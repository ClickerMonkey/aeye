/**
 * The model rules, conversions and helpers on their own.
 */

import { charIndex, toFinishReason, toThinkingConfig, toUsage } from '../convert';
import { captions, imageSize, nearestAspectRatio, pcmToWav, wavToPcm } from '../media';
import { acceptsPenalties, acceptsSampling, modelCapabilities, modelKind, modelParameters, modelReasoningEfforts, modelTier, thinkingStyle, toModelInfo } from '../models';
import { calculateBackoff, errorDetails, isRetryableError, retryDelaySeconds, toGoogleError } from '../retry';

describe('model rules', () => {
  it('sorts models by kind', () => {
    expect(['gemini-3.8-flash', 'gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3.8-flash-tts', 'gemini-3.5-transcribe', 'gemini-3.5-transcribe-live', 'gemini-embedding-2', 'gemini-decision-1', 'imagen-4.0-generate-001', 'gemini-3.8-live', 'lyria-3.5', 'gemma-4-31b-it'].map(modelKind))
      .toEqual(['chat', 'image', 'image', 'tts', 'transcribe', 'other', 'embedding', 'decision', 'imagen', 'other', 'other', 'chat']);
  });

  it('knows which models honor sampling and penalties (measured 2026-11-29)', () => {
    expect(['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-3.1-pro-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-4-argon'].map(acceptsSampling))
      .toEqual([true, true, true, true, false, false, false, false]);
    expect(acceptsPenalties('gemini-2.5-flash')).toBe(true);
    expect(acceptsPenalties('gemini-3-flash-preview')).toBe(false);
    expect([...modelParameters('gemini-3.8-flash')]).not.toEqual(expect.arrayContaining(['temperature']));
    expect([...modelParameters('gemini-3.1-flash-lite')]).toEqual(expect.arrayContaining(['temperature', 'topP', 'seed', 'stop', 'reason', 'tools', 'serviceTier']));
    expect([...modelParameters('gemini-embedding-2')]).toEqual(['embeddingDimensions']);
  });

  it('knows how each model thinks', () => {
    expect(thinkingStyle('gemini-2.5-pro')).toBe('budget');
    expect(thinkingStyle('gemini-3.8-flash')).toBe('level');
    expect(thinkingStyle('gemma-4-31b-it')).toBe('level');
    expect(thinkingStyle('gemma-3-27b-it')).toBe('none');
    expect(modelReasoningEfforts('gemini-4-neon')).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(modelReasoningEfforts('gemini-3.8-flash')).toEqual(['low', 'medium', 'high']);
    expect(modelReasoningEfforts('gemini-3.6-flash')).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(modelReasoningEfforts('gemini-2.5-flash')).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'max']);
    expect(modelReasoningEfforts('gemini-2.5-pro')?.[0]).toBe('minimal');
  });

  it('gives capabilities and tiers', () => {
    expect([...modelCapabilities('gemini-3.8-flash')]).toEqual(expect.arrayContaining(['chat', 'tools', 'toolsStrict', 'structured', 'vision', 'hearing', 'videoInput', 'files', 'reasoning']));
    expect([...modelCapabilities('gemini-embedding-2')]).toEqual(['embedding', 'imageEmbedding', 'crossModalEmbedding']);
    expect([...modelCapabilities('gemini-embedding-001')]).toEqual(['embedding']);
    expect(modelTier('gemini-4-carbon')).toBe('flagship');
    expect(modelTier('gemini-3-flash-preview')).toBe('experimental');
    expect(modelTier('gemini-2.5-flash')).toBe('legacy');
  });

  it('turns a models.list entry into model info', () => {
    const model = toModelInfo({ name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true, supportedActions: ['generateContent', 'createCachedContent'] });
    expect(model).toMatchObject({ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', provider: 'google', contextWindow: 1048576, maxOutputTokens: 65536, tokenizer: 'Gemini', metadata: { explicitCaching: true, thinkingStyle: 'level' } });
  });
});

describe('thinking config', () => {
  it('maps efforts and budgets per style', () => {
    expect(toThinkingConfig('gemini-3.8-flash', { effort: 'minimal' }, ['low', 'medium', 'high'])).toEqual({ thinkingLevel: 'LOW', includeThoughts: true });
    expect(toThinkingConfig('gemini-3.8-flash', { maxTokens: 20000 }, ['low', 'medium', 'high'])).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true });
    expect(toThinkingConfig('gemini-3.8-flash', { summary: 'auto' }, undefined)).toEqual({ includeThoughts: true });
    expect(toThinkingConfig('gemini-2.5-flash', { effort: 'high' }, undefined, 4000)).toEqual({ thinkingBudget: 3999, includeThoughts: true });
    expect(toThinkingConfig('gemini-2.5-flash-lite', { effort: 'minimal' }, undefined)).toEqual({ thinkingBudget: 512, includeThoughts: true });
    expect(toThinkingConfig('gemma-3-27b-it', { effort: 'high' }, undefined)).toBeUndefined();
    expect(toThinkingConfig('gemma-4-31b-it', { effort: 'low' }, ['minimal', 'high'])).toEqual({ thinkingLevel: 'MINIMAL', includeThoughts: true });
    expect(toThinkingConfig('gemini-3.8-flash', undefined, undefined)).toBeUndefined();
  });
});

describe('responses', () => {
  it('maps finish reasons', () => {
    expect(toFinishReason('STOP', false)).toBe('stop');
    expect(toFinishReason('STOP', true)).toBe('tool_calls');
    expect(toFinishReason('MAX_TOKENS', false)).toBe('length');
    expect(toFinishReason('CONTINUATION', false)).toBe('length');
    expect(toFinishReason('SAFETY', false)).toBe('content_filter');
    expect(toFinishReason('PROHIBITED_CONTENT', true)).toBe('content_filter');
    expect(toFinishReason('MALFORMED_FUNCTION_CALL', false)).toBe('stop');
    expect(toFinishReason(undefined, false)).toBe('stop');
  });

  it('turns byte offsets into character offsets', () => {
    expect(charIndex('héllo', 3)).toBe(2);
    expect(charIndex('a😀b', 5)).toBe(3);
    expect(charIndex('abc', 10)).toBe(3);
  });

  it('reads usage with audio and image output', () => {
    expect(toUsage({ promptTokenCount: 10, candidatesTokenCount: 500, candidatesTokensDetails: [{ modality: 'AUDIO' as any, tokenCount: 500 }] })).toEqual({ text: { input: 10 }, audio: { output: 500 } });
    expect(toUsage(undefined)).toBeUndefined();
  });
});

describe('media', () => {
  it('picks aspect ratios and sizes', () => {
    expect(nearestAspectRatio('1024x1024', 'gemini-nano-banana-2.1')).toBe('1:1');
    expect(nearestAspectRatio('1080x1920', 'gemini-3-pro-image')).toBe('9:16');
    expect(nearestAspectRatio('4000x500', 'gemini-3.1-flash-image')).toBe('8:1');
    expect(nearestAspectRatio('4000x500', 'gemini-3-pro-image')).toBe('21:9');
    expect(imageSize({ size: '512x512' }, 'gemini-3.1-flash-image')).toBe('512');
    expect(imageSize({ size: '512x512' }, 'gemini-nano-banana-2.1')).toBe('1K');
    expect(imageSize({ size: '3840x2160' }, 'gemini-3-pro-image')).toBe('4K');
    expect(imageSize({ quality: 'high' }, 'gemini-3-pro-image')).toBe('2K');
    expect(imageSize({ size: '2048x2048' }, 'gemini-2.5-flash-image')).toBeUndefined();
  });

  it('wraps and unwraps WAV', () => {
    const pcm = Buffer.from([1, 2, 3, 4]);
    const wav = pcmToWav(pcm, 16000);
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wavToPcm(wav)).toEqual(pcm);
  });

  it('writes captions', () => {
    expect(captions([{ id: '0', start: 61.25, end: 62, text: 'Hi', speaker: 'spk_1' }], 'vtt')).toBe('WEBVTT\n\n00:01:01.250 --> 00:01:02.000\nspk_1: Hi\n');
  });
});

describe('errors and retries', () => {
  const apiError = (status: number, body: object) => Object.assign(new Error(JSON.stringify({ error: body })), { status });

  it('reads the SDK error body', () => {
    const e = apiError(429, { code: 429, message: 'Slow', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '12.5s' }] });
    expect(errorDetails(e)).toMatchObject({ status: 429, message: 'Slow' });
    expect(retryDelaySeconds(errorDetails(e).body, 'Slow')).toBe(12.5);
    expect(toGoogleError(e)).toMatchObject({ name: 'GoogleRateLimitError', retryAfter: 12.5 });
    expect(calculateBackoff(0, { initialDelay: 10, jitter: false }, e)).toBe(12500);
  });

  it('retries transient failures only', () => {
    expect(isRetryableError(apiError(503, { code: 503, message: 'overloaded' }), {})).toBe(true);
    expect(isRetryableError(apiError(400, { code: 400, message: 'bad' }), {})).toBe(false);
    expect(isRetryableError(apiError(429, { code: 429, message: 'Quota exceeded, limit: 0' }), {})).toBe(false);
    expect(isRetryableError(new TypeError('fetch failed'), {})).toBe(true);
    expect(isRetryableError(Object.assign(new Error('aborted'), { name: 'AbortError' }), {})).toBe(false);
  });
});
