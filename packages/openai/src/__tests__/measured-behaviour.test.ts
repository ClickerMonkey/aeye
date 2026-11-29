/**
 * What the live matrix found, on the wire, from the model data alone
 * (docs/plans/openai-measured-2026-11.md): sampling only with reasoning off,
 * routing by efforts and tools, tiers, cache breakpoints, media options,
 * and the 400 a reasoning model answers when it runs out of tokens.
 */

import { AI, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import { OpenAIProvider } from '../openai.js';

const mockChatCreate = jest.fn();
const mockResponsesCreate = jest.fn();
const mockEmbed = jest.fn();
const mockTranscribe = jest.fn();
const mockImages = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({
  chat: { completions: { create: mockChatCreate } },
  responses: { create: mockResponsesCreate },
  embeddings: { create: mockEmbed },
  audio: { transcriptions: { create: mockTranscribe } },
  images: { generate: mockImages },
})));

const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };
const provider = new OpenAIProvider({ apiKey: 'test' });
const hi: Request['messages'] = [{ role: 'user', content: 'Hi' }];
const record = () => ({ name: 'record', description: 'Records a word.', parameters: a.object({ word: a.string() }).bind() });

const model = (openai: Record<string, unknown>, more: Partial<ModelInfo> = {}): ModelInfo => ({
  id: 'some-model', provider: 'openai', name: 'x', tier: 'flagship', pricing: {}, contextWindow: 1, maxOutputTokens: 1000,
  capabilities: new Set(['chat', 'tools', 'reasoning']),
  supportedParameters: new Set(['maxTokens', 'temperature', 'topP', 'seed', 'reason', 'serviceTier', 'tools']),
  reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  providerOptions: { openai },
  ...more,
});

beforeEach(() => {
  for (const m of [mockChatCreate, mockResponsesCreate, mockEmbed, mockTranscribe, mockImages]) m.mockReset();
  mockChatCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  mockResponsesCreate.mockResolvedValue({ output: [], status: 'completed', incomplete_details: null, usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 } } });
});

async function sent(info: ModelInfo, request: Request) {
  await provider.createExecutor()(request, ctx, { model: info });
  return mockResponsesCreate.mock.calls.length
    ? { api: 'responses' as const, params: mockResponsesCreate.mock.calls[0][0] }
    : { api: 'chat' as const, params: mockChatCreate.mock.calls[0][0] };
}

describe('sampling only with reasoning off (reasoningOffOnly)', () => {
  const info = model({ reasoningOffOnly: ['temperature', 'topP'], defaultEffort: 'medium' });

  it('is left out when the model reasons by default', async () => {
    const { params } = await sent(info, { messages: hi, temperature: 0.3, topP: 0.9, seed: 1 });
    expect([params.temperature, params.top_p, params.seed]).toEqual([undefined, undefined, 1]);
  });
  it('is left out when the request reasons', async () => {
    const { params } = await sent(model({ reasoningOffOnly: ['temperature'], defaultEffort: 'none' }), { messages: hi, temperature: 0.3, reason: { effort: 'low' } });
    expect(params.temperature).toBeUndefined();
  });
  it('is sent with effort none, or when the default is none', async () => {
    expect((await sent(info, { messages: hi, temperature: 0.3, reason: { effort: 'none' } })).params.temperature).toBe(0.3);
    mockChatCreate.mockClear();
    expect((await sent(model({ reasoningOffOnly: ['temperature'], defaultEffort: 'none' }), { messages: hi, temperature: 0.3 })).params.temperature).toBe(0.3);
  });
});

describe('routing', () => {
  it('tools on a model that reasons by default and whose Chat Completions refuse tools while reasoning go to Responses', async () => {
    expect((await sent(model({ defaultEffort: 'medium', chatToolsWhileReasoning: false }), { messages: hi, tools: [record()] })).api).toBe('responses');
  });
  it('...but stay on Chat Completions with reasoning off', async () => {
    expect((await sent(model({ defaultEffort: 'medium', chatToolsWhileReasoning: false }), { messages: hi, tools: [record()], reason: { effort: 'none' } })).api).toBe('chat');
  });
  it('effort none asked of a model without it still reasons, so tools go to Responses', async () => {
    const info = model({ defaultEffort: 'medium', chatToolsWhileReasoning: false, chatEfforts: ['low', 'medium'] }, { reasoningEfforts: ['low', 'medium', 'max'] });
    expect((await sent(info, { messages: hi, tools: [record()], reason: { effort: 'none' } })).api).toBe('responses');
  });
  it('an effort only Responses takes goes there; Chat Completions clamps to its own', async () => {
    const info = model({ chatEfforts: ['none', 'low', 'medium', 'high', 'xhigh'] });
    const max = await sent(info, { messages: hi, reason: { effort: 'max' } });
    expect([max.api, max.params.reasoning.effort]).toEqual(['responses', 'max']);
  });
  it('Responses clamps to responsesEfforts', async () => {
    const info = model({ responsesEfforts: ['low', 'medium', 'high'] }, { reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] });
    const { api, params } = await sent(info, { messages: hi, tools: [record()], reason: { effort: 'xhigh' } });
    expect([api, params.reasoning.effort]).toEqual(['responses', 'high']);
  });
  it('a chatOnly model never goes to Responses', async () => {
    expect((await sent(model({ chatOnly: true }), { messages: hi, tools: [record()], reason: { effort: 'high', summary: 'auto' } })).api).toBe('chat');
  });
});

describe('settings the data rules out', () => {
  it('a service tier the model doesn\'t list is left out', async () => {
    expect((await sent(model({ serviceTiers: ['auto', 'default'] }), { messages: hi, serviceTier: 'flex' })).params.service_tier).toBeUndefined();
    mockChatCreate.mockClear();
    expect((await sent(model({ serviceTiers: ['auto', 'flex'] }), { messages: hi, serviceTier: 'flex' })).params.service_tier).toBe('flex');
  });
  it('cache breakpoints only where taken, with the mode the API requires', async () => {
    const request: Request = { messages: [{ role: 'user', content: [{ type: 'text', content: 'Hi', cacheBreakpoint: true }] }] };
    expect((await sent(model({ cacheBreakpoints: false }), request)).params.messages[0].content[0].prompt_cache_breakpoint).toBeUndefined();
    mockChatCreate.mockClear();
    expect((await sent(model({ cacheBreakpoints: true }), request)).params.messages[0].content[0].prompt_cache_breakpoint).toEqual({ mode: 'explicit' });
  });
  it('parallel_tool_calls only where taken', async () => {
    const { params } = await sent(model({ parallelToolCalls: false }), { messages: hi, tools: [record()], toolsOneAtATime: true, reason: { effort: 'none' } });
    expect(params.parallel_tool_calls).toBeUndefined();
  });
  it('reasoning mode, context and summary only where taken (a summary falls back to auto)', async () => {
    const { params } = await sent(model({ reasoningModes: [], reasoningContexts: ['auto', 'current_turn'], reasoningSummaries: ['auto', 'detailed'] }), { messages: hi, reason: { mode: 'pro', context: 'all_turns', summary: 'concise' } });
    expect(params.reasoning).toMatchObject({ summary: 'auto' });
    expect(params.reasoning.mode).toBeUndefined();
    expect(params.reasoning.context).toBeUndefined();
  });
  it('maxTokens is capped at maxOutputTokens', async () => {
    expect((await sent(model({}), { messages: hi, maxTokens: 5000 })).params.max_completion_tokens).toBe(1000);
  });
});

describe('running out of tokens', () => {
  it('the 400 a reasoning model answers ends as length', async () => {
    mockChatCreate.mockRejectedValue(Object.assign(new Error('400 Could not finish the message because max_tokens or model output limit was reached. Please try again with higher max_tokens.'), { status: 400 }));
    const response = await provider.createExecutor()({ messages: hi, maxTokens: 16 }, ctx, { model: model({}) });
    expect(response.finishReason).toBe('length');
  });
});

describe('media options from the data', () => {
  it('embedding dimensions only where listed', async () => {
    mockEmbed.mockResolvedValue({ data: [{ embedding: [1], index: 0 }], usage: { prompt_tokens: 1 } });
    const ada: ModelInfo = { id: 'ada', provider: 'openai', name: 'ada', tier: 'efficient', pricing: {}, contextWindow: 1, capabilities: new Set(['embedding']), providerOptions: { openai: { dimensions: false } } };
    await provider.embed!({ texts: ['x'], dimensions: 256, model: ada }, ctx, undefined);
    expect(mockEmbed.mock.calls[0][0].dimensions).toBeUndefined();
  });
  it('transcription: a refused format falls back to json, prompt only where listed, timestamps only with verbose_json', async () => {
    mockTranscribe.mockResolvedValue({ text: 'hi' });
    const info: ModelInfo = { id: 'tr', provider: 'openai', name: 'tr', tier: 'efficient', pricing: {}, contextWindow: 1, capabilities: new Set(['hearing']), supportedParameters: new Set(['transcribeStream']), providerOptions: { openai: { transcriptionFormats: ['json', 'text', 'diarized_json'], transcriptionChunking: true } } };
    await provider.transcribe!({ audio: Buffer.from('x'), responseFormat: 'verbose_json', prompt: 'p', timestampGranularities: ['word'], model: info }, ctx, undefined);
    const params = mockTranscribe.mock.calls[0][0];
    expect([params.response_format, params.prompt, params.timestamp_granularities]).toEqual(['json', undefined, undefined]);
  });
  it('a model that doesn\'t stream transcription is transcribed whole', async () => {
    mockTranscribe.mockResolvedValue({ text: 'the fox' });
    const info: ModelInfo = { id: 'w', provider: 'openai', name: 'w', tier: 'efficient', pricing: {}, contextWindow: 1, capabilities: new Set(['hearing']), supportedParameters: new Set(['transcribePrompt']) };
    let text = '';
    for await (const chunk of provider.transcribeStream!({ audio: Buffer.from('x'), model: info }, ctx, undefined)) text += chunk.delta ?? '';
    expect(text).toBe('the fox');
    expect(mockTranscribe.mock.calls[0][0].stream).toBe(false);
  });
  it('a transparent background only where the model makes one', async () => {
    mockImages.mockResolvedValue({ data: [{ b64_json: 'x' }] });
    const info: ModelInfo = { id: 'img', provider: 'openai', name: 'img', tier: 'efficient', pricing: {}, contextWindow: 1, capabilities: new Set(['image']), providerOptions: { openai: { transparentBackground: false } } };
    await provider.generateImage!({ prompt: 'x', background: 'transparent', model: info }, ctx, undefined);
    expect(mockImages.mock.calls[0][0].background).toBeUndefined();
  });
});
