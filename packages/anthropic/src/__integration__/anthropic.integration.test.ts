/**
 * Anthropic Provider Integration Tests
 *
 * Real API calls, kept small. Requires ANTHROPIC_API_KEY; skipped without it.
 * The full per-model matrix is `npm run live:matrix` (scripts/live-matrix.ts).
 */

import { AI, type ModelInfo, type Request } from '@aeye/ai';
import type { Chunk, Response } from '@aeye/core';
import { a } from '@aeye/schema';
import { AnthropicProvider } from '../anthropic.js';
import { anthropicModels } from '../../../models/src/models/anthropic.js';
import { getAPIKey, skipIfNoAPIKey } from './setup.js';

const describeIntegration = skipIfNoAPIKey();
const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];

async function drain(stream: AsyncGenerator<Chunk, Response>) {
  const chunks: Chunk[] = [];
  for (;;) {
    const next = await stream.next();
    if (next.done) return { chunks, response: next.value };
    chunks.push(next.value);
  }
}

describeIntegration('Anthropic Integration', () => {
  let provider: AnthropicProvider;
  let models: ModelInfo[];
  const model = (id: string) => models.find(m => m.id === id)!;

  beforeAll(async () => {
    // Prices and what each model takes come from @aeye/models
    provider = new AnthropicProvider({ apiKey: getAPIKey(), models: anthropicModels });
    models = await provider.listModels();
  }, 30000);

  it('lists models with prices and limits', () => {
    for (const id of MODELS) {
      expect(model(id)).toMatchObject({ provider: 'anthropic', schema: { base: 'anthropic' } });
      expect(model(id).pricing.text?.input).toBeGreaterThan(0);
      expect(model(id).contextWindow).toBeGreaterThan(0);
    }
  });

  it('passes the health check', async () => {
    expect(await provider.checkHealth()).toBe(true);
  }, 30000);

  describe.each(MODELS)('%s', (id) => {
    it('chats, with usage and cost', async () => {
      const response = await provider.createExecutor()({ messages: [{ role: 'user', content: 'Reply with exactly: Test successful' }], maxTokens: 2000 }, {}, { model: model(id) });
      expect(response.content).toContain('Test successful');
      expect(response.finishReason).toBe('stop');
      expect(response.usage?.text?.input).toBeGreaterThan(0);
      expect(response.usage?.cost).toBeGreaterThan(0);
    }, 120000);

    it('streams a strict tool call with thinking, then answers its result', async () => {
      const tools = [{ name: 'get_weather', description: 'Weather for a city', parameters: a.object({ city: a.string(), unit: a.enum(['c', 'f']) }).bind(), strict: true }];
      const request: Request = { messages: [{ role: 'user', content: 'What is the weather in Paris, in celsius? Use the tool.' }], tools, reason: { effort: 'low' }, maxTokens: 4000 };
      const { chunks, response } = await drain(provider.createStreamer()(request, {}, { model: model(id) }));
      expect(chunks.length).toBeGreaterThan(1);
      const call = response.toolCalls![0];
      expect(tools[0].parameters && request.tools![0].plan!.decodeCall(call.name, call.arguments)).toMatchObject({ ok: true, value: { city: expect.stringMatching(/paris/i), unit: 'c' } });
      const answer = await provider.createExecutor()({
        ...request,
        messages: [...request.messages, { role: 'assistant', content: response.content, toolCalls: response.toolCalls, reasoning: response.reasoning }, { role: 'tool', toolCallId: call.id, content: '21C and sunny' }],
      }, {}, { model: model(id) });
      expect(answer.content).toMatch(/21/);
    }, 180000);

    it('returns structured output that decodes', async () => {
      const request: Request = { messages: [{ role: 'user', content: 'Name three primary colors.' }], responseFormat: { type: a.object({ colors: a.array(a.string()) }).bind(), strict: true }, maxTokens: 2000 };
      const response = await provider.createExecutor()(request, {}, { model: model(id) });
      const parsed = (request.responseFormat as { plan?: { output?: { parseText(text: string): { ok: boolean; value?: unknown } } } }).plan!.output!.parseText(response.content);
      expect(parsed.ok).toBe(true);
    }, 120000);
  });

  it('drops temperature for models that reject it, through the AI', async () => {
    const ai = AI.with().providers({ anthropic: provider }).create({ models });
    const response = await ai.chat.get({ model: 'claude-opus-5-5', temperature: 0.2, messages: [{ role: 'user', content: 'Say OK.' }], maxTokens: 500 });
    expect(response.content).toMatch(/OK/i);
  }, 120000);

  it('counts tokens', async () => {
    const tokens = await provider.countTokens({ messages: [{ role: 'user', content: 'Hello there' }] }, { metadata: { model: 'claude-haiku-5-5' } });
    expect(tokens).toBeGreaterThan(0);
  }, 30000);
});
