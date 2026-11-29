/**
 * Chat requests follow the chosen model's `supportedParameters`.
 *
 * Sampling settings (temperature, topP, penalties, logit bias, seed) are optional: a model that doesn't list one is
 * still chosen, and the setting is left out of what that model is sent. Some models refuse `temperature` outright
 * (Claude Haiku 5.5 on OpenRouter), and a provider that requires every parameter turns the whole request away.
 * A model whose parameters aren't known gets the request unchanged.
 */

import { AI } from '../ai.js';
import type { AIContextAny, AIMetadataAny, Executor, ModelInfo, ModelParameter, Provider, Request, Response } from '../types.js';

/** A provider with the given models whose executor records each request it is sent. */
function recordingProvider(models: ModelInfo[]): { provider: Provider; sent: Request[] } {
  const sent: Request[] = [];
  const provider: Provider = {
    name: 'rec',
    config: { apiKey: 'test-key-rec' },
    priority: 10,
    async listModels() { return models; },
    async checkHealth() { return true; },
    createExecutor(): Executor<AIContextAny, AIMetadataAny> {
      return async (request) => {
        sent.push(request as Request);
        return { content: 'ok', finishReason: 'stop', usage: { text: { input: 1, output: 1 } } } as Response;
      };
    },
  } as Provider;
  return { provider, sent };
}

function chatModel(id: string, supportedParameters?: ModelParameter[]): ModelInfo {
  return {
    id,
    provider: 'rec',
    name: id,
    contextWindow: 100_000,
    maxOutputTokens: 4096,
    tier: 'efficient',
    capabilities: new Set(['chat']),
    ...(supportedParameters === undefined ? {} : { supportedParameters: new Set(supportedParameters) }),
    pricing: { text: { input: 1, output: 1 } },
  } as ModelInfo;
}

const ask = (extra: Partial<Request>): Request => ({ messages: [{ role: 'user', content: 'Hi' }], ...extra });

describe('chat requests follow the model\'s supportedParameters', () => {
  it('leaves out temperature for a named model that does not take it, and keeps what it does take', async () => {
    const { provider, sent } = recordingProvider([chatModel('no-temp', ['maxTokens', 'stop'])]);
    const ai = AI.with().providers({ rec: provider }).create({});
    await ai.models.refresh();

    await ai.chat.get(ask({ temperature: 0, topP: 0.5, maxTokens: 50, stop: ['x'] }), { metadata: { model: 'no-temp' } });

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('temperature');
    expect(sent[0]).not.toHaveProperty('topP');
    expect(sent[0]?.maxTokens).toBe(50);
    expect(sent[0]?.stop).toEqual(['x']);
  });

  it('keeps temperature for a model that takes it', async () => {
    const { provider, sent } = recordingProvider([chatModel('with-temp', ['temperature', 'maxTokens'])]);
    const ai = AI.with().providers({ rec: provider }).create({});
    await ai.models.refresh();

    await ai.chat.get(ask({ temperature: 0.2 }), { metadata: { model: 'with-temp' } });

    expect(sent[0]?.temperature).toBe(0.2);
  });

  it('sends everything to a model whose parameters are not known', async () => {
    const { provider, sent } = recordingProvider([chatModel('unknown')]);
    const ai = AI.with().providers({ rec: provider }).create({});
    await ai.models.refresh();

    await ai.chat.get(ask({ temperature: 0, seed: 7 }), { metadata: { model: 'unknown' } });

    expect(sent[0]?.temperature).toBe(0);
    expect(sent[0]?.seed).toBe(7);
  });

  it('still chooses a model that does not take temperature when none is named', async () => {
    const { provider, sent } = recordingProvider([chatModel('only', ['maxTokens'])]);
    const ai = AI.with().providers({ rec: provider }).create({});
    await ai.models.refresh();

    await ai.chat.get(ask({ temperature: 0 }));

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('temperature');
  });

  it('leaves the caller\'s request object as it was', async () => {
    const { provider } = recordingProvider([chatModel('no-temp', ['maxTokens'])]);
    const ai = AI.with().providers({ rec: provider }).create({});
    await ai.models.refresh();
    const request = ask({ temperature: 0 });

    await ai.chat.get(request, { metadata: { model: 'no-temp' } });

    expect(request.temperature).toBe(0);
  });
});
