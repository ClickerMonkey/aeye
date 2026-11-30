/**
 * OpenRouter zero data retention and provider routing on every request kind:
 * `defaultParams.providers` goes on chat, embeddings, speech, rerank and
 * decisions alike, and a call that requires ZDR adds `zdr: true` with
 * `data_collection: 'deny'` or is refused before anything is sent.
 */

import { AI, ZDRError, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { openRouterPrivacy, OpenRouterProvider, zdrIndex } from '../openrouter.js';
import type { OpenRouterEndpoint } from '../types.js';

const mockCreate = jest.fn();
const mockEmbed = jest.fn();
const mockSpeech = jest.fn();
const mockTranscribe = jest.fn();
const mockPost = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({
  chat: { completions: { create: mockCreate } },
  embeddings: { create: mockEmbed },
  audio: { speech: { create: mockSpeech }, transcriptions: { create: mockTranscribe } },
  post: mockPost,
  baseURL: 'https://openrouter.ai/api/v1',
})));

const plain: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };
const zdr: AIContextAny = { ...plain, metadata: { zdr: true } };
const hi: Request = { messages: [{ role: 'user', content: 'Hi' }] };
const last = (mock: jest.Mock) => mock.mock.calls[mock.mock.calls.length - 1][0];
const ZDR_ROUTING = { zdr: true, data_collection: 'deny' };

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({ id: 'gen', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] });
  mockEmbed.mockResolvedValue({ data: [{ embedding: [0.1], index: 0 }], usage: { prompt_tokens: 1 } });
  mockSpeech.mockResolvedValue({ body: null, arrayBuffer: async () => new ArrayBuffer(0) });
  mockPost.mockImplementation(async (url: string) => url === '/rerank'
    ? { model: 'cohere/rerank-v3.5', results: [{ index: 0, relevance_score: 1 }] }
    : { answers: { yes: { type: 'noul', noul: 0.9 } }, usage: { input_tokens: 1, output_tokens: 1 } });
});

const routed = new OpenRouterProvider({ apiKey: 'k', defaultParams: { providers: { order: ['typesafe'], allowFallbacks: false } } });
const ROUTING = { order: ['typesafe'], allow_fallbacks: false };

describe('defaultParams.providers goes on every request kind', () => {
  it('chat', async () => {
    await routed.createExecutor()(hi, plain, { model: 'openai/gpt-5.4' });
    expect(last(mockCreate).provider).toEqual(ROUTING);
  });

  it('embeddings', async () => {
    await routed.embed!({ inputs: ['a'], model: 'openai/text-embedding-3-small' }, plain);
    expect(last(mockEmbed).provider).toEqual(ROUTING);
  });

  it('speech', async () => {
    await routed.speech!({ text: 'hi', model: 'openai/gpt-4o-mini-tts' }, plain).catch(() => undefined);
    expect(last(mockSpeech).provider).toEqual(ROUTING);
  });

  it('rerank', async () => {
    await routed.rerank!({ query: 'q', documents: ['d'] }, plain);
    expect(mockPost.mock.calls[0][1].body.provider).toEqual(ROUTING);
  });

  it('decisions', async () => {
    await routed.decide!({ input: 'x', questions: { yes: { type: 'predicate', instructions: 'Yes?' } } }, plain);
    expect(mockPost.mock.calls[0][1].body.provider).toEqual(ROUTING);
  });

  it('sends no provider object when nothing is set', async () => {
    const bare = new OpenRouterProvider({ apiKey: 'k' });
    await bare.embed!({ inputs: ['a'], model: 'openai/text-embedding-3-small' }, plain);
    await bare.decide!({ input: 'x', questions: { yes: { type: 'predicate', instructions: 'Yes?' } } }, plain);
    expect(last(mockEmbed)).not.toHaveProperty('provider');
    expect(mockPost.mock.calls[0][1].body).not.toHaveProperty('provider');
  });
});

describe('a call that requires zero data retention', () => {
  const provider = new OpenRouterProvider({ apiKey: 'k' });

  it('routes chat, embeddings, rerank and decisions to ZDR endpoints only', async () => {
    await provider.createExecutor()(hi, zdr, { model: 'openai/gpt-5.4' });
    expect(last(mockCreate).provider).toEqual(ZDR_ROUTING);

    await provider.embed!({ inputs: ['a'], model: 'openai/text-embedding-3-small' }, zdr);
    expect(last(mockEmbed).provider).toEqual(ZDR_ROUTING);

    await provider.rerank!({ query: 'q', documents: ['d'] }, zdr);
    await provider.decide!({ input: 'x', questions: { yes: { type: 'predicate', instructions: 'Yes?' } } }, zdr);
    expect(mockPost.mock.calls[0][1].body.provider).toEqual(ZDR_ROUTING);
    expect(mockPost.mock.calls[1][1].body.provider).toEqual(ZDR_ROUTING);
  });

  it('keeps the configured routing beside it, and data collection denied whatever the config says', async () => {
    const allowing = new OpenRouterProvider({ apiKey: 'k', defaultParams: { providers: { order: ['typesafe'], dataCollection: 'allow' } } });
    await allowing.decide!({ input: 'x', questions: { yes: { type: 'predicate', instructions: 'Yes?' } } }, zdr);
    expect(mockPost.mock.calls[0][1].body.provider).toEqual({ order: ['typesafe'], zdr: true, data_collection: 'deny' });
  });

  it('routes images (made through chat) to ZDR endpoints', async () => {
    await provider.generateImage!({ prompt: 'a cat', model: 'google/gemini-3.1-flash-image' }, zdr);
    expect(last(mockCreate).provider).toEqual(ZDR_ROUTING);
  });

  it('is required by the config: privacy.requireZDR or defaultParams.providers.zdr', async () => {
    const byPrivacy = new OpenRouterProvider({ apiKey: 'k', privacy: { requireZDR: true } });
    const byRouting = new OpenRouterProvider({ apiKey: 'k', defaultParams: { providers: { zdr: true } } });
    expect(byPrivacy.requiresZDR()).toBe(true);
    expect(byRouting.requiresZDR()).toBe(true);
    expect(provider.requiresZDR()).toBe(false);

    await byPrivacy.decide!({ input: 'x', questions: { yes: { type: 'predicate', instructions: 'Yes?' } } }, plain);
    expect(mockPost.mock.calls[0][1].body.provider).toEqual(ZDR_ROUTING);
    await byRouting.embed!({ inputs: ['a'], model: 'openai/text-embedding-3-small' }, plain);
    expect(last(mockEmbed).provider).toEqual(ZDR_ROUTING);
  });

  it('refuses a model no ZDR endpoint serves, before sending', async () => {
    const model: ModelInfo = {
      id: 'acme/keeper', provider: 'openrouter', name: 'Keeper', capabilities: new Set(['chat']), tier: 'efficient', pricing: {}, contextWindow: 1000,
      privacy: { zdr: false, reason: 'no endpoint OpenRouter lists as zero data retention serves acme/keeper' },
    };
    await expect(provider.createExecutor()(hi, { ...zdr, metadata: { zdr: true, model } }, { model })).rejects.toBeInstanceOf(ZDRError);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(provider.zdrRefusal(model)).toMatch(/no endpoint/);
  });

  it('refuses server tools, the file-parser plugin, transcription and batches', async () => {
    await expect(provider.createExecutor()({ ...hi, hostedTools: [{ type: 'web_search' }] }, zdr, { model: 'openai/gpt-5.4' })).rejects.toThrow(/web_search hosted tool/);
    const parsing = new OpenRouterProvider({ apiKey: 'k', defaultParams: { plugins: [{ id: 'file-parser' }] } });
    await expect(parsing.createExecutor()(hi, zdr, { model: 'openai/gpt-5.4' })).rejects.toThrow(/file-parser/);
    await expect(provider.transcribe!({ audio: Buffer.from('x'), model: 'openai/gpt-transcribe' }, zdr)).rejects.toBeInstanceOf(ZDRError);
    await expect(provider.submitBatch!([{ ...hi, model: 'openai/gpt-5.4' }], zdr)).rejects.toBeInstanceOf(ZDRError);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockTranscribe).not.toHaveBeenCalled();
  });
});

describe('the ZDR endpoint list', () => {
  const endpoint = (model_id: string, tag: string, safety_retention = false) =>
    ({ model_id, tag, model_name: `Name of ${model_id}`, name: `${tag} | ${model_id}`, safety_retention }) as OpenRouterEndpoint;

  it('indexes endpoints by model id (not display name), with safety-retention endpoints apart', () => {
    const index = zdrIndex([endpoint('typesafe/jev-1.14', 'typesafe/zdr'), endpoint('openai/gpt-5.4', 'azure'), endpoint('openai/gpt-5.4', 'openai', true)]);
    expect(index.get('typesafe/jev-1.14')).toEqual({ zdr: true, zdrBy: 'request', zdrEndpoints: ['typesafe/zdr'] });
    expect(index.get('openai/gpt-5.4')).toEqual({ zdr: true, zdrBy: 'request', zdrEndpoints: ['azure', 'openai'], safetyRetention: ['openai'] });
    expect(index.has('Name of typesafe/jev-1.14')).toBe(false);
  });

  it('marks a model the list leaves out as not ZDR, and says nothing when the list is unknown', () => {
    const index = zdrIndex([endpoint('typesafe/jev-1.14', 'typesafe/zdr')]);
    expect(openRouterPrivacy('acme/keeper', index)).toMatchObject({ zdr: false });
    expect(openRouterPrivacy('acme/keeper', new Map())).toBeUndefined();
  });
});

describe('the ZDR data in @aeye/models', () => {
  // Loaded at run time so the package build doesn't compile @aeye/models' sources
  const { models } = require('../../../models/src/models/index') as { models: ModelInfo[] };
  const find = (provider: string, id: string) => models.find(m => m.provider === provider && m.id === id)!;

  it('agrees with the zdr capability on every model', () => {
    for (const model of models) {
      expect([model.id, model.capabilities.has('zdr')]).toEqual([model.id, model.privacy?.zdr === true]);
    }
  });

  it('says how each provider keeps no data, from its API or its documentation', () => {
    expect(find('openrouter', 'typesafe/jev-1.14').privacy).toMatchObject({ zdr: true, zdrBy: 'request', zdrEndpoints: ['typesafe/zdr'] });
    expect(find('openai', 'gpt-5.4-mini').privacy).toEqual({ zdr: true, zdrBy: 'account' });
    expect(find('openai', 'chatgpt-image-latest').privacy?.zdr).toBe(false);
    expect(find('openai', 'gpt-image-2').privacy?.zdr).toBe(true);
    expect(find('anthropic', 'claude-fable-5').privacy?.zdr).toBe(false);
    expect(find('aws', 'anthropic.claude-mythos-5-2').privacy?.zdr).toBe(false);
    expect(models.filter(m => m.provider === 'google').every(m => m.privacy?.zdr === false)).toBe(true);
    expect(models.filter(m => m.provider === 'replicate').every(m => m.privacy?.zdr === false)).toBe(true);
  });
});
