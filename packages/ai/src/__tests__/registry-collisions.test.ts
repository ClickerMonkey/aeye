/**
 * A router's catalog id can read like another provider's qualified key
 * (OpenRouter's `google/gemini-3.5-flash-lite` is the Google provider's
 * `gemini-3.5-flash-lite` under `google/`). The registry keeps each model
 * under its own provider's key, never merges models of different providers,
 * and resolves an id the same whatever order the catalogs were registered in.
 */

import { ModelRegistry } from '../registry.js';
import type { ModelInfo } from '../types.js';
import { createMockProvider } from './mocks/provider.mock.js';

const model = (provider: string, id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  provider, id, name: id, capabilities: new Set(['chat']), tier: 'efficient', pricing: { text: { input: 1, output: 2 } }, contextWindow: 1000, ...extra,
});

const catalogs: ModelInfo[][] = [
  [model('openrouter', 'google/gemini-3.5-flash-lite', { contextWindow: 111 }), model('openrouter', 'openai/gpt-5.4-mini', { contextWindow: 222 }), model('openrouter', 'mistral/large')],
  [model('google', 'gemini-3.5-flash-lite', { contextWindow: 333 })],
  [model('openai', 'gpt-5.4-mini', { contextWindow: 444 })],
];

/** Every order of the catalogs. */
function orders<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest]));
}

function registryWith(order: ModelInfo[][], providers: string[] = ['openrouter', 'google', 'openai']) {
  const registry = new ModelRegistry(Object.fromEntries(providers.map(name => [name, createMockProvider({ name })])));
  for (const catalog of order) registry.registerModels(catalog);
  return registry;
}

const seen = (m: ModelInfo | undefined) => m && `${m.provider}:${m.id}:${m.contextWindow}`;

describe('registry: ids of different providers never collide', () => {
  it.each(orders(catalogs).map((order, i) => [i, order] as const))('resolves the same in catalog order %i', (_, order) => {
    const registry = registryWith(order as ModelInfo[][]);
    // A bare id is the model of the provider that owns it
    expect(seen(registry.getModel('gemini-3.5-flash-lite'))).toBe('google:gemini-3.5-flash-lite:333');
    expect(seen(registry.getModel('gpt-5.4-mini'))).toBe('openai:gpt-5.4-mini:444');
    // A qualified key is that provider's model, not the router's look-alike id
    expect(seen(registry.getModel('google/gemini-3.5-flash-lite'))).toBe('google:gemini-3.5-flash-lite:333');
    expect(seen(registry.getModel('openai/gpt-5.4-mini'))).toBe('openai:gpt-5.4-mini:444');
    // The router's own models under its key, untouched by the others
    expect(seen(registry.getModel('openrouter/google/gemini-3.5-flash-lite'))).toBe('openrouter:google/gemini-3.5-flash-lite:111');
    expect(seen(registry.getModel('openrouter/openai/gpt-5.4-mini'))).toBe('openrouter:openai/gpt-5.4-mini:222');
    expect(seen(registry.getModel('mistral/large'))).toBe('openrouter:mistral/large:1000');
    // Nothing merged across providers: five distinct models
    expect(registry.listModels().map(seen).sort()).toEqual([
      'google:gemini-3.5-flash-lite:333', 'openai:gpt-5.4-mini:444', 'openrouter:google/gemini-3.5-flash-lite:111',
      'openrouter:mistral/large:1000', 'openrouter:openai/gpt-5.4-mini:222',
    ]);
  });

  it('a router id that reads like a qualified key is the router model when the other provider is not registered', () => {
    for (const order of orders(catalogs)) {
      const registry = registryWith(order, ['openrouter']);
      expect(registry.getModel('google/gemini-3.5-flash-lite')?.provider).toBe('openrouter');
      expect(registry.getModel('openai/gpt-5.4-mini')?.provider).toBe('openrouter');
    }
  });

  it('merges the same model registered twice (same provider and id)', () => {
    const registry = registryWith([[model('openai', 'gpt-5.4-mini', { contextWindow: 444 })], [model('openai', 'gpt-5.4-mini', { contextWindow: 0, maxOutputTokens: 99 })]]);
    const found = registry.getModel('gpt-5.4-mini')!;
    expect([found.contextWindow, found.maxOutputTokens]).toEqual([444, 99]);
    expect(registry.listModels()).toHaveLength(1);
  });

  it('selects the owning provider for an explicitly named model', () => {
    for (const order of orders(catalogs)) {
      const selected = registryWith(order).selectModel({ model: 'gemini-3.5-flash-lite' } as never);
      expect([selected?.model.provider, selected?.model.id]).toEqual(['google', 'gemini-3.5-flash-lite']);
    }
  });
});
