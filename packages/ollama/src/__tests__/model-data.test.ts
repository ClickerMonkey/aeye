/**
 * The model data decides what goes on the wire: an Ollama model is sent only
 * the optional settings its `supportedParameters` list, and its schemas are
 * written with its `schema` rules (Ollama's by default), never guessed from
 * its name.
 */

import { AI, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import { OllamaProvider } from '../ollama.js';

/** A fake Ollama `/v1/chat/completions` recording what it was sent. */
function fake() {
  const bodies: any[] = [];
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    bodies.push(body);
    return new Response(JSON.stringify({ id: 'c', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { provider: new OllamaProvider({ fetch: fetcher }), bodies };
}

const everything: Request = {
  messages: [{ role: 'user', content: 'Hi' }],
  temperature: 0.5, topP: 0.9, frequencyPenalty: 0.1, presencePenalty: 0.1, seed: 7, stop: ['END'],
  logProbabilities: true, logitBias: { '1': -1 }, reason: { effort: 'high' }, verbosity: 'low', serviceTier: 'flex',
};

const FIELDS: Record<string, string> = {
  temperature: 'temperature', topP: 'top_p', frequencyPenalty: 'frequency_penalty', presencePenalty: 'presence_penalty', seed: 'seed',
  stop: 'stop', logProbabilities: 'logprobs', logitBias: 'logit_bias', reason: 'reasoning_effort', verbosity: 'verbosity', serviceTier: 'service_tier',
};

const model = (id: string, overrides: Partial<ModelInfo> = {}): ModelInfo => ({
  id, provider: 'ollama', name: id, tier: 'efficient', pricing: {}, contextWindow: 8_192, capabilities: new Set(['chat', 'streaming', 'json', 'tools']), ...overrides,
});

const MODELS: ModelInfo[] = [
  model('llama3.2', { supportedParameters: new Set(['maxTokens', 'temperature', 'topP', 'stop', 'seed', 'tools']) }),
  model('deepseek-r1:7b', { supportedParameters: new Set(['maxTokens', 'reason']) }),
  model('qwen2.5:3b', { supportedParameters: new Set(['maxTokens', 'temperature', 'frequencyPenalty', 'presencePenalty']) }),
];

describe.each(MODELS.map(m => [m.id, m] as const))('%s', (_, info) => {
  it('is sent only its supported settings', async () => {
    const { provider, bodies } = fake();
    const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: { model: info } };
    await provider.createExecutor()(everything, ctx, { model: info.id });
    for (const [param, field] of Object.entries(FIELDS)) {
      const sent = bodies[0][field];
      expect([param, sent !== undefined]).toEqual([param, info.supportedParameters!.has(param as any)]);
    }
  });
});

describe('schemas follow the data', () => {
  const tools = [{ name: 'f', description: 'f', parameters: a.object({ any: a.json() }).bind(), strict: true as const }];

  it('a model with no data is planned with Ollama\'s rules (never strict)', async () => {
    const { provider, bodies } = fake();
    const request: Request = { messages: [{ role: 'user', content: 'Hi' }], tools: [...tools] };
    await provider.createExecutor()(request, { ai: AI.with().providers({}).create({}), metadata: {} }, { model: 'deepseek-r1:7b' });
    expect(request.tools![0].plan!.get('f').profile.family).toBe('ollama');
    expect(bodies[0].tools[0].function.strict).toBeFalsy();
  });

  it('schema data on the model wins over the default', async () => {
    const { provider } = fake();
    const info = model('custom', { schema: { base: 'lenient' } });
    const request: Request = { messages: [{ role: 'user', content: 'Hi' }], tools: [...tools] };
    await provider.createExecutor()(request, { ai: AI.with().providers({}).create({}), metadata: { model: info } }, { model: info.id });
    expect(request.tools![0].plan!.get('f').profile.family).toBe('lenient');
  });
});
