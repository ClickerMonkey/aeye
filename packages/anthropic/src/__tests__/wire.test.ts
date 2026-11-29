/**
 * Nothing a model's data says it doesn't take goes on the wire: for every
 * Claude model in `@aeye/models`, a request that sets every optional
 * setting is sent only what the model's `supportedParameters` and
 * `providerOptions.anthropic` allow. And the provider follows the data, not
 * the model's id: change the data and what is sent changes.
 */

import type { ModelInfo, Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import { anthropicModels } from '../../../models/src/models/anthropic.js';
import { ANTHROPIC_MODEL_DEFAULTS, type AnthropicApiVersion, traitsOf } from '../models.js';
import { ctx, fakeProvider, message } from './fake.js';

const tools = [
  { name: 'record', description: 'Records a word.', parameters: a.object({ word: a.string() }).bind() },
  { name: 'other', description: 'Something else.', parameters: a.object({ n: a.number() }).bind() },
];

/** A request that asks for everything. */
const everything = (): Request => ({
  messages: [
    { role: 'user', content: 'Hi' },
    { role: 'system', content: 'Be terse.' },
    { role: 'assistant', content: 'Hello.' },
    { role: 'user', content: 'Pick a word.' },
    { role: 'assistant', content: 'Well,' },
  ],
  temperature: 0.5,
  topP: 0.9,
  frequencyPenalty: 0.5,
  presencePenalty: 0.5,
  seed: 7,
  stop: ['END'],
  logProbabilities: true,
  logitBias: { '1': 1 },
  verbosity: 'low',
  serviceTier: 'fast',
  reason: { effort: 'xhigh' },
  tools,
  toolChoice: { tool: 'record' },
});

async function wire(info: ModelInfo, apiVersion?: AnthropicApiVersion, request: Request = everything()) {
  const { api, provider } = fakeProvider({ inferenceGeo: 'us', apiVersion });
  api.reply({ json: message([]) });
  await provider.createExecutor()(request, ctx, { model: info });
  return { body: api.last, beta: api.sent[0].headers.get('anthropic-beta') ?? '' };
}

describe.each(anthropicModels.map(m => [m.id, m] as const))('%s: only what its data allows goes on the wire', (_, info) => {
  const traits = traitsOf(info);
  const params = info.supportedParameters!;

  it.each(['2026-10-21', '2023-06-01'] as const)('API version %s', async (version) => {
    const { body, beta } = await wire(info, version);
    // Sampling: only on 2023-06-01 for a model whose data says it samples
    const samples = traits.sampling && version === '2023-06-01';
    if (!samples) {
      expect(body.temperature).toBeUndefined();
      expect(body.top_p).toBeUndefined();
    }
    // Claude has no penalties, seed, log probabilities, logit bias or verbosity
    for (const key of ['frequency_penalty', 'presence_penalty', 'seed', 'logprobs', 'logit_bias', 'verbosity']) {
      expect([key, body[key]]).toEqual([key, undefined]);
    }
    if (!params.has('stop')) expect(body.stop_sequences).toBeUndefined();
    // Forced tool choice
    if (!traits.forcedToolChoice) {
      expect(['any', 'tool']).not.toContain(body.tool_choice?.type);
      expect(body.tools.map((t: { name: string }) => t.name)).toEqual(['record']);
    } else {
      expect(body.tool_choice).toMatchObject({ type: 'tool', name: 'record' });
    }
    // Mid-conversation system messages and prefill
    expect(body.messages.some((m: { role: string }) => m.role === 'system')).toBe(traits.midConversationSystem);
    expect(body.messages.at(-1).role === 'assistant').toBe(traits.prefill);
    // inference_geo and fast mode
    expect(!!body.inference_geo).toBe(traits.inferenceGeo);
    expect(body.speed === 'fast').toBe(!!traits.fastMode);
    expect(beta.includes('fast-mode')).toBe(traits.fastMode === 'beta');
    // Thinking and effort as the model takes them
    const type = body.thinking?.type;
    if (traits.thinking === 'budget') expect(['enabled', undefined]).toContain(type);
    else expect(['adaptive', 'disabled', 'between_tools', undefined]).toContain(type);
    if (type === 'disabled') expect(traits.thinkingOff ?? (traits.thinking === 'adaptive' ? 'disabled' : undefined)).toBe('disabled');
    const effort = body.output_config?.effort;
    if (effort) expect(info.reasoningEfforts ?? []).toContain(effort);
    if (!info.reasoningEfforts?.length) expect(effort).toBeUndefined();
  });

  it('turns thinking off only the way the model takes', async () => {
    const { body } = await wire(info, undefined, { messages: [{ role: 'user', content: 'Hi' }], reason: { effort: 'none' } });
    const type = body.thinking?.type;
    if (traits.thinking === 'always') expect(type).toBe('adaptive');
    if (traits.thinking === 'default') expect(type).toBe(traits.thinkingOff ?? 'adaptive');
    if (type === 'between_tools') expect(traits.thinkingOff).toBe('between_tools');
  });
});

describe('the provider follows the data, not the id', () => {
  const haiku = anthropicModels.find(m => m.id === 'claude-haiku-5-5')!;
  const withOptions = (anthropic: Record<string, unknown>): ModelInfo => ({ ...haiku, providerOptions: { anthropic: { ...haiku.providerOptions?.anthropic, ...anthropic } } });
  const forced: Request = { messages: [{ role: 'user', content: 'Hi' }], tools, toolChoice: 'required' };

  it('forced tool choice', async () => {
    expect((await wire(haiku, undefined, forced)).body.tool_choice).toMatchObject({ type: 'any' });
    const narrowed = (await wire(withOptions({ forcedToolChoice: false }), undefined, forced)).body;
    expect(narrowed.tool_choice?.type).not.toBe('any');
  });

  it('mid-conversation system, prefill, inference_geo and fast mode', async () => {
    const request = everything();
    const on = (await wire(withOptions({ midConversationSystem: true, prefill: true, inferenceGeo: true, fastMode: 'beta' }), undefined, request));
    expect(on.body.messages.some((m: { role: string }) => m.role === 'system')).toBe(true);
    expect(on.body.messages.at(-1).role).toBe('assistant');
    expect(on.body.inference_geo).toBe('us');
    expect(on.body.speed).toBe('fast');
    expect(on.beta).toContain('fast-mode-2026-02-01');
    const off = (await wire(withOptions({ midConversationSystem: false, prefill: false, inferenceGeo: false, fastMode: undefined }), undefined, request));
    expect(off.body.messages.some((m: { role: string }) => m.role === 'system')).toBe(false);
    expect(off.body.messages.at(-1).role).toBe('user');
    expect(off.body.inference_geo).toBeUndefined();
    expect(off.body.speed).toBeUndefined();
  });

  it('supportedParameters: a parameter the data drops is never sent', async () => {
    const noStop: ModelInfo = { ...haiku, supportedParameters: new Set([...haiku.supportedParameters!].filter(p => p !== 'stop')) };
    expect((await wire(haiku)).body.stop_sequences).toEqual(['END']);
    expect((await wire(noStop)).body.stop_sequences).toBeUndefined();
  });

  it('a model without data gets the conservative defaults', async () => {
    expect(traitsOf(undefined)).toEqual(ANTHROPIC_MODEL_DEFAULTS);
    const { api, provider } = fakeProvider({ inferenceGeo: 'us', apiVersion: '2023-06-01' });
    api.reply({ json: message([]) });
    await provider.createExecutor()(everything(), ctx, { model: 'claude-new-9' });
    const body = api.last;
    expect(body).not.toHaveProperty('inference_geo');
    expect(body).not.toHaveProperty('speed');
    expect(body).not.toHaveProperty('temperature');
    expect(['any', 'tool']).not.toContain(body.tool_choice?.type);
    expect(body.messages.some((m: { role: string }) => m.role === 'system')).toBe(false);
    expect(body.messages.at(-1).role).toBe('user');
  });

  it('config.models gives a bare id its data, also by alias', async () => {
    const { api, provider } = fakeProvider({ models: anthropicModels, inferenceGeo: 'us' });
    api.reply({ json: message([]) }, { json: message([]) });
    await provider.createExecutor()(everything(), ctx, { model: 'claude-haiku-5-5' });
    expect(api.last.inference_geo).toBe('us');
    await provider.createExecutor()(everything(), ctx, { model: 'claude-haiku-4-5' });
    // Haiku 4.5 (by its undated alias) takes prefill and no inference_geo
    expect(api.last.messages.at(-1).role).toBe('assistant');
    expect(api.last.inference_geo).toBeUndefined();
  });
});
