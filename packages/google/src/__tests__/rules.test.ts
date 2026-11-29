/**
 * The model data (from @aeye/models), conversions and helpers on their own.
 */

import { charIndex, toFinishReason, toThinkingConfig, toUsage } from '../convert.js';
import { captions, imageSize, nearestAspectRatio, pcmToWav, wavToPcm } from '../media.js';
import { defaultGoogleModel, googleOptions, toModelInfo } from '../models.js';
import { calculateBackoff, errorDetails, isRetryableError, retryDelaySeconds, toGoogleError } from '../retry.js';
import { googleModels, info } from './fake.js';

const kind = (id: string) => googleOptions(info(id)).kind;
const params = (id: string) => [...info(id).supportedParameters!];

describe('model data (@aeye/models: scraped + overrides/google.ts)', () => {
  it('sorts models by kind', () => {
    expect(['gemini-3.8-flash', 'gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3.8-flash-tts', 'gemini-3.5-transcribe', 'gemini-embedding-2', 'gemini-decision-1', 'gemma-4-31b-it', 'gemini-3-pro-image-preview'].map(kind))
      .toEqual(['chat', 'image', 'image', 'tts', 'transcribe', 'embedding', 'decision', 'chat', 'image']);
    // Live, music, video and agent models aren't in the catalog
    expect(googleModels.some(m => /live|lyria|omni|antigravity|deep-research|computer-use/.test(m.id))).toBe(false);
  });

  it('lists sampling and penalties only where honored (measured 2026-11-29)', () => {
    const sampling = ['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-3.1-pro-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-4-argon'].map(id => params(id).includes('temperature'));
    expect(sampling).toEqual([true, true, true, true, false, false, false, false]);
    expect(params('gemini-2.5-flash')).toEqual(expect.arrayContaining(['presencePenalty', 'frequencyPenalty']));
    expect(params('gemini-3-flash-preview')).not.toContain('presencePenalty');
    expect(params('gemini-3.1-flash-lite')).toEqual(expect.arrayContaining(['temperature', 'topP', 'seed', 'stop', 'reason', 'tools', 'serviceTier']));
    expect(params('gemini-embedding-2')).toEqual(['embeddingDimensions']);
  });

  it('knows how each model thinks', () => {
    const thinking = (id: string) => googleOptions(info(id)).thinking;
    expect(thinking('gemini-2.5-pro')).toEqual({ style: 'budget', budget: { min: 128, max: 32768, off: false } });
    expect(thinking('gemini-3.8-flash')?.style).toBe('level');
    expect(thinking('gemma-4-31b-it')?.style).toBe('level');
    expect(thinking('gemini-3.8-flash-tts')?.style).toBe('none');
    expect(info('gemini-4-neon').reasoningEfforts).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(info('gemini-3.8-flash').reasoningEfforts).toEqual(['low', 'medium', 'high']);
    expect(info('gemini-3.6-flash').reasoningEfforts).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(info('gemini-2.5-flash').reasoningEfforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'max']);
    expect(info('gemini-2.5-pro').reasoningEfforts?.[0]).toBe('minimal');
  });

  it('gives capabilities, tiers and generation features', () => {
    expect([...info('gemini-3.8-flash').capabilities]).toEqual(expect.arrayContaining(['chat', 'tools', 'toolsStrict', 'structured', 'vision', 'hearing', 'videoInput', 'files', 'reasoning']));
    expect([...info('gemini-embedding-2').capabilities].sort()).toEqual(['crossModalEmbedding', 'embedding', 'imageEmbedding']);
    expect([...info('gemini-embedding-001').capabilities]).toEqual(['embedding']);
    expect(info('gemini-4-carbon').tier).toBe('flagship');
    expect(info('gemini-3-flash-preview').tier).toBe('experimental');
    expect(info('gemini-2.5-flash').tier).toBe('legacy');
    expect(googleOptions(info('gemini-2.5-flash'))).toMatchObject({ partMediaResolution: false, thoughtSignatures: false, toolsWithOutput: false });
    expect(googleOptions(info('gemini-3.8-flash'))).toMatchObject({ partMediaResolution: true, thoughtSignatures: true, toolsWithOutput: true, explicitCaching: true });
    // Explicit caches are refused on Gemini 4 (measured 2026-11-29)
    expect(googleOptions(info('gemini-4-argon')).explicitCaching).toBe(false);
    expect(info('gemini-3.8-flash').schema).toEqual({ base: 'google' });
  });

  it('turns a models.list entry into model info from the API alone', () => {
    const model = toModelInfo({ name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', inputTokenLimit: 1048576, outputTokenLimit: 65536, thinking: true, supportedActions: ['generateContent', 'createCachedContent'] });
    expect(model).toMatchObject({ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', provider: 'google', contextWindow: 1048576, maxOutputTokens: 65536, tokenizer: 'Gemini' });
    expect(googleOptions(model)).toMatchObject({ kind: 'chat', explicitCaching: true, thinking: { style: 'level' } });
    expect(googleOptions(toModelInfo({ name: 'models/x-embed', supportedActions: ['embedContent'] })).kind).toBe('embedding');
  });

  it('documents a conservative default for a model with no data', () => {
    const model = defaultGoogleModel('models/gemini-9-flash');
    expect(model.id).toBe('gemini-9-flash');
    expect([...model.supportedParameters!]).toEqual(expect.not.arrayContaining(['temperature', 'topP', 'frequencyPenalty', 'presencePenalty', 'logProbabilities', 'serviceTier']));
    expect(googleOptions(model)).toEqual({ kind: 'chat', thinking: { style: 'level' }, thoughtSignatures: true });
  });
});

describe('thinking config', () => {
  const level = { style: 'level' as const };
  it('maps efforts and budgets per style', () => {
    expect(toThinkingConfig(level, { effort: 'minimal' }, ['low', 'medium', 'high'])).toEqual({ thinkingLevel: 'LOW', includeThoughts: true });
    expect(toThinkingConfig(level, { maxTokens: 20000 }, ['low', 'medium', 'high'])).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true });
    expect(toThinkingConfig(level, { summary: 'auto' }, undefined)).toEqual({ includeThoughts: true });
    expect(toThinkingConfig(googleOptions(info('gemini-2.5-flash')).thinking, { effort: 'high' }, undefined, 4000)).toEqual({ thinkingBudget: 3999, includeThoughts: true });
    expect(toThinkingConfig(googleOptions(info('gemini-2.5-flash-lite')).thinking, { effort: 'minimal' }, undefined)).toEqual({ thinkingBudget: 512, includeThoughts: true });
    expect(toThinkingConfig({ style: 'none' }, { effort: 'high' }, undefined)).toBeUndefined();
    expect(toThinkingConfig(undefined, { effort: 'high' }, undefined)).toBeUndefined();
    expect(toThinkingConfig(level, { effort: 'low' }, ['minimal', 'high'])).toEqual({ thinkingLevel: 'MINIMAL', includeThoughts: true });
    expect(toThinkingConfig(level, undefined, undefined)).toBeUndefined();
    // A budget model whose range isn't known is never sent a budget of 0
    expect(toThinkingConfig({ style: 'budget' }, { effort: 'none' }, undefined)).toEqual({ thinkingBudget: 1, includeThoughts: true });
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
  it('picks aspect ratios and sizes from the model\'s data', () => {
    const image = (id: string) => googleOptions(info(id)).image;
    expect(nearestAspectRatio('1024x1024', image('gemini-nano-banana-2.1')?.aspectRatios)).toBe('1:1');
    expect(nearestAspectRatio('1080x1920', image('gemini-3-pro-image')?.aspectRatios)).toBe('9:16');
    expect(nearestAspectRatio('4000x500', image('gemini-3.1-flash-image')?.aspectRatios)).toBe('8:1');
    expect(nearestAspectRatio('4000x500', image('gemini-3-pro-image')?.aspectRatios)).toBe('21:9');
    expect(nearestAspectRatio('4000x500', undefined)).toBeUndefined();
    expect(imageSize({ size: '512x512' }, image('gemini-3.1-flash-image')?.sizes)).toBe('512');
    expect(imageSize({ size: '512x512' }, image('gemini-nano-banana-2.1')?.sizes)).toBe('1K');
    expect(imageSize({ size: '3840x2160' }, image('gemini-3-pro-image')?.sizes)).toBe('4K');
    expect(imageSize({ quality: 'high' }, image('gemini-3-pro-image')?.sizes)).toBe('2K');
    expect(imageSize({ size: '2048x2048' }, image('gemini-2.5-flash-image')?.sizes)).toBeUndefined();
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
