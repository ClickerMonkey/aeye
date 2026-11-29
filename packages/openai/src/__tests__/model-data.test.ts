/**
 * The model data decides what goes on the wire: for every OpenAI chat model
 * in @aeye/models, a request that asks for every optional setting is sent
 * only what the model's `supportedParameters` list, on the API its
 * `providerOptions.openai` names, with the schemas its `schema` rules say.
 */

import { AI, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import { openaiModels } from '../../../models/src/models/openai.js';
import { OpenAIProvider } from '../openai.js';

const mockChatCreate = jest.fn();
const mockResponsesCreate = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({
  chat: { completions: { create: mockChatCreate } },
  responses: { create: mockResponsesCreate },
})));

const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };
const provider = new OpenAIProvider({ apiKey: 'test' });

beforeEach(() => {
  mockChatCreate.mockReset().mockResolvedValue({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  mockResponsesCreate.mockReset().mockResolvedValue({ output: [], status: 'completed', incomplete_details: null, usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 } } });
});

/** A request with every optional setting. */
const everything: Request = {
  messages: [{ role: 'user', content: 'Hi' }],
  temperature: 0.5,
  topP: 0.9,
  frequencyPenalty: 0.1,
  presencePenalty: 0.1,
  logitBias: { '50256': -100 },
  logProbabilities: true,
  seed: 7,
  stop: ['END'],
  reason: { effort: 'high' },
  verbosity: 'low',
  serviceTier: 'flex',
};

/** The parameters sent, and which API took them. */
async function sent(model: ModelInfo | string, request: Request = everything): Promise<{ api: 'chat' | 'responses'; params: any }> {
  await provider.createExecutor()(request, ctx, { model });
  return mockResponsesCreate.mock.calls.length
    ? { api: 'responses', params: mockResponsesCreate.mock.calls[0][0] }
    : { api: 'chat', params: mockChatCreate.mock.calls[0][0] };
}

/** The wire fields of each optional setting, per API. */
const FIELDS: Record<string, { chat: (p: any) => unknown; responses: (p: any) => unknown }> = {
  temperature: { chat: p => p.temperature, responses: p => p.temperature },
  topP: { chat: p => p.top_p, responses: p => p.top_p },
  frequencyPenalty: { chat: p => p.frequency_penalty, responses: () => undefined },
  presencePenalty: { chat: p => p.presence_penalty, responses: () => undefined },
  logitBias: { chat: p => p.logit_bias, responses: () => undefined },
  logProbabilities: { chat: p => p.logprobs, responses: () => undefined },
  seed: { chat: p => p.seed, responses: () => undefined },
  stop: { chat: p => p.stop, responses: () => undefined },
  reason: { chat: p => p.reasoning_effort, responses: p => p.reasoning },
  verbosity: { chat: p => p.verbosity, responses: p => p.text?.verbosity },
  serviceTier: { chat: p => p.service_tier, responses: p => p.service_tier },
};

const chat = openaiModels.filter(m => m.capabilities.has('chat'));

describe.each(chat.map(m => [m.id, m] as const))('%s', (_, model) => {
  it('is sent only the settings its supportedParameters list, on the API its data names', async () => {
    const { api, params } = await sent(model);
    for (const [param, field] of Object.entries(FIELDS)) {
      if (!model.supportedParameters?.has(param as any)) {
        expect([param, field[api](params)]).toEqual([param, undefined]);
      }
    }
    if (model.providerOptions?.openai?.responsesOnly) expect(api).toBe('responses');
  });
});

describe('behaviour follows the data, not the id', () => {
  const base: ModelInfo = { id: 'gpt-5.4', provider: 'openai', name: 'x', tier: 'flagship', pricing: {}, contextWindow: 1, capabilities: new Set(['chat', 'tools', 'toolsStrict']) };

  it('supportedParameters leave settings off the wire', async () => {
    const { params } = await sent({ ...base, supportedParameters: new Set(['maxTokens', 'temperature']) });
    expect(params.temperature).toBe(0.5);
    for (const key of ['top_p', 'frequency_penalty', 'presence_penalty', 'logit_bias', 'logprobs', 'seed', 'stop', 'reasoning_effort', 'verbosity', 'service_tier']) {
      expect([key, params[key]]).toEqual([key, undefined]);
    }
  });

  it('providerOptions.openai.responsesOnly routes any id to Responses', async () => {
    const { api } = await sent({ ...base, id: 'my-model', providerOptions: { openai: { responsesOnly: true } } }, { messages: [{ role: 'user', content: 'Hi' }] });
    expect(api).toBe('responses');
  });

  it('the schema rules pick the dialect: OpenAI strict by default, lenient when the data says so', async () => {
    const tools = [{ name: 'f', description: 'f', parameters: a.object({ note: a.string().optional() }).bind(), strict: true as const }];
    const request: Request = { messages: [{ role: 'user', content: 'Hi' }], tools };
    const strict = (await sent(base, request)).params.tools[0].function;
    expect(strict.strict).toBe(true);
    expect(strict.parameters.required).toEqual(['note']);
    mockChatCreate.mockClear();
    const lenient = (await sent({ ...base, schema: { base: 'lenient' } }, request)).params.tools[0].function;
    expect(lenient.strict).toBeFalsy();
    expect(lenient.parameters.required ?? []).toEqual([]);
  });

  it('a fine-tune listed by the API gets the fine-tune dialect from its owner, not its id', () => {
    const info = (provider as any).convertModel({ id: 'ft:gpt-4.1-mini:acme::x', owned_by: 'user-abc', created: 0, object: 'model' });
    expect(info.schema).toEqual({ base: 'openai-finetuned' });
    expect((provider as any).convertModel({ id: 'gpt-5.4', owned_by: 'system', created: 0, object: 'model' }).schema).toBeUndefined();
  });
});
