/**
 * Deprecated models: automatic selection skips them while a current model
 * qualifies, falls back to them (flagged) when none does, and a model named
 * by id still works.
 */

import { isDeprecated } from '../modelDetection.js';
import { ModelRegistry } from '../registry.js';
import type { ModelInfo } from '../types.js';
import { createMockProvider } from './mocks/provider.mock.js';

function chatModel(id: string, input: number, metadata?: Record<string, unknown>): ModelInfo {
  return {
    id,
    provider: 'mock',
    name: id,
    capabilities: new Set(['chat']),
    tier: 'flagship',
    pricing: { text: { input, output: input } },
    contextWindow: 100000,
    ...(metadata ? { metadata } : {}),
  };
}

async function registryWith(models: ModelInfo[]): Promise<ModelRegistry> {
  const registry = new ModelRegistry({ mock: createMockProvider({ name: 'mock' }) });
  await registry.refresh();
  // Only the chat models given here
  for (const model of registry.listModels()) {
    registry.registerModel({ ...model, retiresAt: '2020-01-01' });
  }
  registry.registerModels(models);
  return registry;
}

describe('isDeprecated', () => {
  it('reads metadata.lifecycle and the scrape\'s missingSince', () => {
    expect(isDeprecated({ metadata: { lifecycle: 'deprecated' } })).toBe(true);
    expect(isDeprecated({ metadata: { lifecycle: 'Deprecated' } })).toBe(true);
    expect(isDeprecated({ metadata: { lifecycle: 'retired' } })).toBe(true);
    expect(isDeprecated({ metadata: { missingSince: '2026-12-01' } })).toBe(true);
    expect(isDeprecated({ metadata: { lifecycle: 'active' } })).toBe(false);
    expect(isDeprecated({ metadata: { lifecycle: 'legacy' } })).toBe(false);
    expect(isDeprecated({ metadata: {} })).toBe(false);
    expect(isDeprecated({})).toBe(false);
  });
});

describe('ModelRegistry deprecated models', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it('skips a deprecated model even when it scores best', async () => {
    const registry = await registryWith([
      chatModel('old-cheap', 0.01, { lifecycle: 'deprecated', missingSince: '2026-11-30' }),
      chatModel('anthropic-old', 0.02, { lifecycle: 'deprecated' }),
      chatModel('current', 10, { lifecycle: 'active' }),
    ]);

    const selected = registry.selectModel({ required: ['chat'], weights: { cost: 1 } });
    expect(selected?.model.id).toBe('current');
    expect(selected?.deprecated).toBeUndefined();

    const ids = registry.searchModels({ required: ['chat'] }).map(s => s.model.id);
    expect(ids).toEqual(['current']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to deprecated models, flagged, when no current model qualifies', async () => {
    const registry = await registryWith([
      chatModel('old-cheap', 0.01, { lifecycle: 'deprecated' }),
      chatModel('old-dear', 10, { missingSince: '2026-11-30' }),
    ]);

    const scored = registry.searchModels({ required: ['chat'], weights: { cost: 1 } });
    expect(scored.map(s => s.model.id)).toEqual(['old-cheap', 'old-dear']);
    expect(scored.every(s => s.deprecated)).toBe(true);

    const selected = registry.selectModel({ required: ['chat'], weights: { cost: 1 } });
    expect(selected?.model.id).toBe('old-cheap');
    expect(selected?.deprecated).toBe(true);

    // Warned once per model, not on every pick
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('mock/old-cheap');
  });

  it('falls back only past the current models that meet the request', async () => {
    const registry = await registryWith([
      { ...chatModel('current-text', 1), capabilities: new Set(['chat']) },
      { ...chatModel('old-vision', 1, { lifecycle: 'deprecated' }), capabilities: new Set(['chat', 'vision']) },
    ]);

    expect(registry.selectModel({ required: ['chat'] })?.model.id).toBe('current-text');
    const vision = registry.selectModel({ required: ['chat', 'vision'] });
    expect(vision?.model.id).toBe('old-vision');
    expect(vision?.deprecated).toBe(true);
  });

  it('still serves a deprecated model named by id', async () => {
    const registry = await registryWith([
      chatModel('old', 1, { lifecycle: 'deprecated' }),
      chatModel('current', 1),
    ]);

    const selected = registry.selectModel({ model: 'mock/old', required: ['chat'] });
    expect(selected?.model.id).toBe('old');
    expect(selected?.deprecated).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
