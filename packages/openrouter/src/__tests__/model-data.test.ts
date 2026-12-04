/**
 * The model data decides what goes on the wire: for every OpenRouter chat
 * model in @aeye/models, a request that asks for every optional setting is
 * sent only what the model's `supportedParameters` list, and its tool
 * schemas are written in the dialect its `schema` data names (lenient when
 * it has none), never one guessed from the id's vendor prefix.
 */

import { AI, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import type { ToolDefinition } from '@aeye/core';

// Loaded at run time so the package build doesn't compile @aeye/models' sources
const { openrouterModels } = require('../../../models/src/models/openrouter') as { openrouterModels: ModelInfo[] };
import { OpenRouterProvider } from '../openrouter.js';

let mockOpenAI: any;
jest.mock('openai', () => jest.fn().mockImplementation(() => mockOpenAI));

beforeEach(() => {
  mockOpenAI = {
    chat: { completions: { create: jest.fn().mockResolvedValue({ id: 'x', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) } },
    models: { list: jest.fn() },
  };
});

const provider = new OpenRouterProvider({ apiKey: 'test' });

/** The body sent for a request to a model. */
async function sent(model: ModelInfo, request: Request): Promise<any> {
  const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: { model } };
  await provider.createExecutor()(request, ctx, { model: model.id });
  return mockOpenAI.chat.completions.create.mock.calls[0][0];
}

const tool: ToolDefinition = { name: 'record', description: 'Record', parameters: a.object({ word: a.string(), note: a.string().optional() }).bind() };

/** A request with every optional setting. */
const everything: Request = {
  messages: [{ role: 'user', content: 'Hi' }],
  temperature: 0.5,
  topP: 0.9,
  frequencyPenalty: 0.1,
  presencePenalty: 0.1,
  logitBias: { '1': -1 },
  logProbabilities: true,
  seed: 7,
  stop: ['END'],
  reason: { effort: 'high' },
  verbosity: 'low',
  serviceTier: 'flex',
  tools: [tool],
};

const FIELDS: Record<string, string> = {
  temperature: 'temperature', topP: 'top_p', frequencyPenalty: 'frequency_penalty', presencePenalty: 'presence_penalty',
  logitBias: 'logit_bias', logProbabilities: 'logprobs', seed: 'seed', stop: 'stop', reason: 'reasoning', verbosity: 'verbosity', serviceTier: 'service_tier',
};

// Live chat models (batch-only variants are sent as the model they batch)
const chat = openrouterModels.filter(m => !m.batchOnly && m.capabilities.has('chat') && m.capabilities.has('tools'));

describe('batch variants', () => {
  const variants = openrouterModels.filter(m => m.id.endsWith(':batch'));

  it('are batch-only, batching the model their id names, and never stream', () => {
    expect(variants.length).toBeGreaterThan(0);
    for (const model of variants) {
      expect([model.id, model.batchOnly, model.batchOf]).toEqual([model.id, true, model.id.slice(0, -':batch'.length)]);
      expect([model.id, model.capabilities.has('streaming')]).toEqual([model.id, false]);
    }
  });

  it('are the only batch-only models', () => {
    expect(openrouterModels.filter(m => m.batchOnly).length).toBe(variants.length);
  });
});

describe.each(chat.map(m => [m.id, m] as const))('%s', (_, model) => {
  it('is sent only its supported settings, its tools in the dialect its data names', async () => {
    const request: Request & { tools: ToolDefinition[] } = { ...everything, tools: [{ ...tool }] };
    const body = await sent(model, request);
    for (const [param, field] of Object.entries(FIELDS)) {
      if (model.supportedParameters?.size && !model.supportedParameters.has(param as any)) {
        expect([param, body[field]]).toEqual([param, undefined]);
      }
    }
    const entry = request.tools[0].plan!.get('record');
    const family = model.schema?.base ?? 'lenient';
    expect(entry.profile.family).toBe(family === 'lenient' ? 'lenient' : family);
    if (!model.capabilities.has('toolsStrict')) expect(body.tools[0].function.strict).toBeFalsy();
  });
});

describe('behaviour follows the data, not the id', () => {
  const base: ModelInfo = { id: 'google/gemini-3-flash-preview', provider: 'openrouter', name: 'x', tier: 'flagship', pricing: {}, contextWindow: 1, capabilities: new Set(['chat', 'tools', 'toolsStrict']) };

  it('a vendor-prefixed id gets no dialect without data; schema data gives it one', async () => {
    const bare = { ...everything, tools: [{ ...tool, strict: true } as ToolDefinition] };
    await sent(base, bare);
    expect(bare.tools[0].plan!.get('record').profile.family).toBe('lenient');
    mockOpenAI.chat.completions.create.mockClear();
    const anthropic = { ...everything, tools: [{ ...tool, strict: true } as ToolDefinition] };
    const body = await sent({ ...base, schema: { base: 'anthropic' } }, anthropic);
    expect(anthropic.tools[0].plan!.get('record').profile.family).toBe('anthropic');
    expect(body.tools[0].function.strict).toBe(true);
  });

  it('supportedParameters leave settings off the wire', async () => {
    const body = await sent({ ...base, supportedParameters: new Set(['maxTokens', 'tools']) }, everything);
    for (const field of Object.values(FIELDS)) expect([field, body[field]]).toEqual([field, undefined]);
  });
});
