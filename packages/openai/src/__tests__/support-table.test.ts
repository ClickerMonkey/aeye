/**
 * Replays the measured support table (live/params.json, from
 * `scripts/live-matrix.ts params` against the live API) against the request
 * builder: whatever the provider sends a model, on whichever API it picks,
 * must be something that model accepted live in the same combination
 * (sampling with and without reasoning, efforts per API, tools while
 * reasoning, service tiers, cache breakpoints, parallel tool calls,
 * reasoning options). The provider keeps no model table: every model comes
 * from @aeye/models (scraped data with overrides/openai.ts, whose measured
 * block is written from these same results), so this checks the data and
 * the provider's reading of it together.
 */

import { AI, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import fs from 'node:fs';
import path from 'node:path';
import { openaiModels } from '../../../models/src/models/openai.js';
import { OpenAIProvider } from '../openai.js';

const mockChatCreate = jest.fn();
const mockResponsesCreate = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({
  chat: { completions: { create: mockChatCreate } },
  responses: { create: mockResponsesCreate },
})));

interface Probe { model: string; api: 'chat' | 'responses'; probe: string; ok: boolean; status?: number }
const table = JSON.parse(fs.readFileSync(path.join(__dirname, '../../live/params.json'), 'utf8')) as { models: string[]; results: Probe[] };

const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };
const provider = new OpenAIProvider({ apiKey: 'test' });

beforeEach(() => {
  mockChatCreate.mockReset().mockResolvedValue({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  mockResponsesCreate.mockReset().mockResolvedValue({ output: [], status: 'completed', incomplete_details: null, usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 } } });
});

async function sent(model: ModelInfo, request: Request): Promise<{ api: 'chat' | 'responses'; params: any }> {
  mockChatCreate.mockClear();
  mockResponsesCreate.mockClear();
  await provider.createExecutor()(request, ctx, { model });
  return mockResponsesCreate.mock.calls.length
    ? { api: 'responses', params: mockResponsesCreate.mock.calls[0][0] }
    : { api: 'chat', params: mockChatCreate.mock.calls[0][0] };
}

const hi: Request['messages'] = [{ role: 'user', content: 'Hi' }];
const sampling: Partial<Request> = { temperature: 0.5, topP: 0.9, frequencyPenalty: 0.1, presencePenalty: 0.1, logitBias: { '1734': -1 }, logProbabilities: true, seed: 7, stop: ['zz'] };
const record = () => ({ name: 'record', description: 'Records a word.', parameters: a.object({ word: a.string() }).bind() });

/** The probe part that measured each sampling field, per API. */
const SAMPLING_PROBES: Array<[string, { chat?: string; responses?: string }]> = [
  ['temperature', { chat: 'temperature=0.5', responses: 'temperature=0.5' }],
  ['top_p', { chat: 'top_p=0.9', responses: 'top_p=0.9' }],
  ['frequency_penalty', { chat: 'frequency_penalty' }],
  ['presence_penalty', { chat: 'presence_penalty' }],
  ['logit_bias', { chat: 'logit_bias' }],
  ['logprobs', { chat: 'logprobs+top_logprobs' }],
  ['seed', { chat: 'seed' }],
  ['stop', { chat: 'stop' }],
];

describe('measured support (@aeye/models)', () => {
  describe.each(table.models.filter(id => openaiModels.some(m => m.id === id)))('%s', (id) => {
    const info = openaiModels.find(m => m.id === id)!;
    const find = (api: 'chat' | 'responses', probe: string) => table.results.find(r => r.model === id && r.api === api && r.probe === (api === 'responses' ? `responses ${probe}` : probe));
    /** Taken live: accepted, or a 429/5xx that says nothing against it. */
    const taken = (api: 'chat' | 'responses', probe: string) => {
      const r = find(api, probe);
      return !!r && (r.ok || ![400, 403, 404, 422].includes(r.status ?? 0));
    };
    const expectTaken = (api: 'chat' | 'responses', probe: string) => expect([id, api, probe, taken(api, probe)]).toEqual([id, api, probe, true]);

    it('goes to an API that serves it', async () => {
      const { api } = await sent(info, { messages: hi });
      expectTaken(api, 'baseline');
    });

    it.each(['', 'none', 'low', 'high'] as const)('sends only sampling it took with effort %s', async (effort) => {
      const { api, params } = await sent(info, { messages: hi, ...sampling, ...(effort ? { reason: { effort } } : {}) });
      const sentEffort = api === 'chat' ? params.reasoning_effort : params.reasoning?.effort;
      if (sentEffort) expectTaken(api, `effort=${sentEffort}`);
      // Reasoning packs were measured at effort low; a model that refuses low (chat-latest) is checked alone
      const pack = sentEffort === 'none' ? 'sampling+effort=none' : sentEffort && taken(api, 'effort=low') ? 'sampling+effort=low' : 'sampling';
      for (const [field, probes] of SAMPLING_PROBES) {
        const probe = probes[api];
        if (params[field] === undefined && !(api === 'responses' && field === 'logprobs' && params.top_logprobs !== undefined)) continue;
        expect([field, probe]).not.toEqual([field, undefined]);
        expectTaken(api, `${pack}: ${probe}`);
      }
    });

    it('sends tools only where the API takes them while it reasons', async () => {
      for (const effort of [undefined, 'none', 'low', 'max'] as const) {
        const { api, params } = await sent(info, { messages: hi, tools: [record()], ...(effort ? { reason: { effort } } : {}) });
        const sentEffort = api === 'chat' ? params.reasoning_effort : params.reasoning?.effort;
        const reasoning = sentEffort && sentEffort !== 'none' && taken(api, 'effort=low');
        if (api === 'chat') expectTaken('chat', sentEffort === 'none' ? 'tools+effort=none' : reasoning ? 'tools+effort=low' : 'tools (parallel default)');
        else expectTaken('responses', reasoning ? 'tools+effort=low' : 'strict tool');
        if (sentEffort) expectTaken(api, `effort=${sentEffort}`);
      }
    });

    it('sends parallel_tool_calls only where taken', async () => {
      const { api, params } = await sent(info, { messages: hi, tools: [record()], toolsOneAtATime: true });
      if (params.parallel_tool_calls !== undefined) expectTaken(api, 'parallel_tool_calls=false');
    });

    it('sends only service tiers it took', async () => {
      for (const tier of ['auto', 'default', 'flex', 'fast', 'scale'] as const) {
        const { api, params } = await sent(info, { messages: hi, serviceTier: tier });
        if (params.service_tier === undefined) continue;
        if (api === 'responses' && ['auto', 'default'].includes(params.service_tier)) expectTaken('responses', 'baseline');
        else expectTaken(api, `service_tier=${params.service_tier}`);
      }
    });

    it('sends cache breakpoints only where taken', async () => {
      const { api, params } = await sent(info, { messages: [{ role: 'user', content: [{ type: 'text', content: 'Hi', cacheBreakpoint: true }] }] });
      const parts = api === 'chat' ? params.messages[0].content : params.input[0].content;
      if (parts[0].prompt_cache_breakpoint) expectTaken(api, 'prompt_cache_breakpoint explicit');
    });

    it('sends reasoning mode, context and summary only where taken', async () => {
      const { api, params } = await sent(info, { messages: hi, reason: { mode: 'pro', context: 'all_turns', summary: 'concise' } });
      if (api !== 'responses') return;
      if (params.reasoning?.mode) expectTaken('responses', 'reasoning.mode=pro');
      if (params.reasoning?.context) expectTaken('responses', `reasoning.context=${params.reasoning.context}`);
      if (params.reasoning?.summary) expectTaken('responses', `summary=${params.reasoning.summary}`);
    });

    it('keeps max tokens within the model limit', async () => {
      const { api, params } = await sent(info, { messages: hi, maxTokens: 10_000_000 });
      if (api === 'chat') {
        expect(params.max_completion_tokens).toBeLessThanOrEqual(info.maxOutputTokens!);
        expectTaken('chat', 'max_completion_tokens=model max');
      }
    });
  });
});
