import { models } from '@aeye/models';
/**
 * Strict-mode support tests.
 *
 * Verifies that:
 * - `'toolsStrict'` capability is auto-derived when `resolveStrictFormat`
 *   returns a family — explicit `strictFormat`, provider name, or id prefix.
 * - `getStrictFormat` returns the right profile for each (model, requested) combo
 * - Optional capability scoring biases selection toward strict-capable models without filtering
 * - `strictFormat: 'none'` opts a model out even when provider/id would auto-resolve
 */

import {
  ANTHROPIC_STRICT,
  GOOGLE_STRICT,
  LENIENT,
  OPENAI_STRICT,
  registerProfile,
} from '@aeye/schema';
import { ModelRegistry, resolveStrictFormat } from '../registry.js';
import type { ModelInfo, ModelOverride } from '../types.js';
import { createMockProvider } from './mocks/provider.mock.js';

function makeMockModel(provider: string, id: string, overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id,
    provider,
    name: id,
    capabilities: new Set(['chat', 'tools']),
    tier: 'flagship',
    pricing: { text: { input: 1, output: 1 } },
    contextWindow: 8192,
    maxOutputTokens: 4096,
    ...overrides,
  };
}

describe('resolveStrictFormat', () => {
  it('returns explicit strictFormat when set to a family', () => {
    expect(resolveStrictFormat({ id: 'foo', provider: 'aws', strictFormat: 'anthropic' })).toBe('anthropic');
  });

  it("returns undefined for explicit 'none' even when provider/id would auto-resolve", () => {
    expect(resolveStrictFormat({ id: 'gpt-3.5-turbo', provider: 'openai', strictFormat: 'none' })).toBeUndefined();
  });

  it('reads the schema rules on the model', () => {
    expect(resolveStrictFormat({ id: 'gpt-4o', provider: 'openai', schema: { base: 'openai' } })).toBe('openai');
    expect(resolveStrictFormat({ id: 'anthropic/claude-opus-4.8', provider: 'openrouter', schema: { base: 'anthropic', limits: { requestProperties: 66 } } })).toBe('anthropic');
    expect(resolveStrictFormat({ id: 'x', provider: 'p', schema: { tools: { dialect: 'google-strict', loose: 'google' } } })).toBe('google');
    expect(resolveStrictFormat({ id: 'openai/gpt-oss-120b', provider: 'openrouter', schema: { base: 'lenient' } })).toBeUndefined();
  });

  it('never infers a family from the provider name or the id', () => {
    expect(resolveStrictFormat({ id: 'gpt-4o', provider: 'openai' })).toBeUndefined();
    expect(resolveStrictFormat({ id: 'claude-opus-4', provider: 'anthropic' })).toBeUndefined();
    expect(resolveStrictFormat({ id: 'openai/gpt-4o', provider: 'openrouter' })).toBeUndefined();
    expect(resolveStrictFormat({ id: '~anthropic/claude-sonnet-latest', provider: 'openrouter' })).toBeUndefined();
    expect(resolveStrictFormat({ id: 'anthropic.claude-opus-4', provider: 'aws' })).toBeUndefined();
  });
});

describe('Strict-mode capability handling', () => {
  describe('applyOverrides auto-derivation', () => {
    it("derives 'toolsStrict' capability when explicit strictFormat is set via overrides", async () => {
      const provider = createMockProvider({
        name: 'p',
        models: [makeMockModel('p', 'capable-model')],
      });

      const overrides: ModelOverride[] = [{
        provider: 'p',
        modelId: 'capable-model',
        overrides: { strictFormat: 'openai' },
      }];

      const registry = new ModelRegistry({ p: provider }, overrides);
      await registry.refresh();

      const model = registry.getModel('capable-model');
      expect(model).toBeDefined();
      expect(model!.strictFormat).toBe('openai');
      expect(model!.capabilities.has('toolsStrict')).toBe(true);
    });

    it("does NOT derive 'toolsStrict' just because provider is a family name", async () => {
      // Capability is opt-IN: a provider name that auto-resolves to a family
      // (via resolveStrictFormat's fallback chain) is NOT enough to mark
      // the model strict-capable. The curated table or scraper must set
      // `strictFormat` explicitly. This protects legacy models like
      // gpt-3.5-turbo from being silently treated as strict.
      const provider = createMockProvider({
        name: 'openai',
        models: [makeMockModel('openai', 'gpt-3.5-turbo')],
      });
      const registry = new ModelRegistry({ openai: provider });
      await registry.refresh();

      const model = registry.getModel('gpt-3.5-turbo')!;
      expect(model.capabilities.has('toolsStrict')).toBe(false);
    });

    it("does NOT derive 'toolsStrict' from id prefix alone", async () => {
      // Same principle for OpenRouter-style ids — the prefix lets the
      // dialect resolve at runtime, but doesn't itself opt the model in.
      const provider = createMockProvider({
        name: 'openrouter',
        models: [makeMockModel('openrouter', 'openai/some-future-legacy-model')],
      });
      const registry = new ModelRegistry({ openrouter: provider });
      await registry.refresh();

      const model = registry.getModel('openai/some-future-legacy-model')!;
      expect(model.capabilities.has('toolsStrict')).toBe(false);
    });

    it("does NOT derive 'toolsStrict' when provider isn't a family and id has no family prefix", async () => {
      const provider = createMockProvider({
        name: 'aws',
        models: [makeMockModel('aws', 'anthropic.claude-3-5-sonnet')],
      });
      const registry = new ModelRegistry({ aws: provider });
      await registry.refresh();

      const model = registry.getModel('anthropic.claude-3-5-sonnet')!;
      expect(model.capabilities.has('toolsStrict')).toBe(false);
    });

    it("'strictFormat: none' removes 'toolsStrict' that an upstream source had set", async () => {
      // Belt-and-suspenders opt-out: if a future scraper incorrectly added
      // 'toolsStrict' to a model that doesn't support strict, the curated
      // table can clear it.
      const provider = createMockProvider({
        name: 'p',
        models: [makeMockModel('p', 'wrongly-cap', {
          capabilities: new Set(['chat', 'tools', 'toolsStrict']),
        })],
      });
      const overrides: ModelOverride[] = [{
        provider: 'p',
        modelId: 'wrongly-cap',
        overrides: { strictFormat: 'none' },
      }];
      const registry = new ModelRegistry({ p: provider }, overrides);
      await registry.refresh();

      const model = registry.getModel('wrongly-cap')!;
      expect(model.strictFormat).toBe('none');
      expect(model.capabilities.has('toolsStrict')).toBe(false);
    });
  });

  describe('getStrictFormat', () => {
    it('returns LENIENT when requested is false', async () => {
      const provider = createMockProvider({
        name: 'p',
        models: [makeMockModel('p', 'm', { strictFormat: 'openai' })],
      });
      const registry = new ModelRegistry({ p: provider });
      await registry.refresh();
      const model = registry.getModel('m')!;
      expect(registry.getStrictFormat(model, false)).toBe(LENIENT);
    });

    it('returns LENIENT when the model has no resolvable family', async () => {
      const provider = createMockProvider({
        name: 'aws',
        models: [makeMockModel('aws', 'plain-model')],
      });
      const registry = new ModelRegistry({ aws: provider });
      await registry.refresh();
      const model = registry.getModel('plain-model')!;
      expect(registry.getStrictFormat(model, true)).toBe(LENIENT);
    });

    it('returns the right strict profile per resolved family', async () => {
      const provider = createMockProvider({
        name: 'p',
        models: [
          makeMockModel('p', 'oai', { strictFormat: 'openai' }),
          makeMockModel('p', 'ant', { strictFormat: 'anthropic' }),
          makeMockModel('p', 'gog', { strictFormat: 'google' }),
        ],
      });
      const registry = new ModelRegistry({ p: provider });
      await registry.refresh();

      expect(registry.getStrictFormat(registry.getModel('oai')!, true)).toBe(OPENAI_STRICT);
      expect(registry.getStrictFormat(registry.getModel('ant')!, true)).toBe(ANTHROPIC_STRICT);
      // The google base's tools: Gemini's strict dialect with no recursion and 3 levels
      const gog = registry.getStrictFormat(registry.getModel('gog')!, true);
      expect({ ...gog, id: GOOGLE_STRICT.id, recursion: GOOGLE_STRICT.recursion, maxDepth: undefined, limits: undefined, loose: undefined })
        .toEqual({ ...GOOGLE_STRICT, maxDepth: undefined, limits: undefined, loose: undefined });
      expect([gog.recursion, gog.maxDepth, gog.loose?.recursion, gog.loose?.maxDepth]).toEqual([false, 3, false, 3]);
    });
  });

  describe('custom profile families', () => {
    it('resolveStrictFormat finds a custom family registered in @aeye/schema', () => {
      registerProfile({
        ...OPENAI_STRICT,
        id: 'cohere-strict',
        family: 'cohere',
      });

      // Named by the model's data, as a strictFormat or as its schema's dialects
      expect(resolveStrictFormat({ id: 'command-r', provider: 'cohere', strictFormat: 'cohere' })).toBe('cohere');
      expect(resolveStrictFormat({ id: 'cohere/command-r', provider: 'openrouter', schema: { tools: { dialect: 'cohere-strict' } } })).toBe('cohere');
      // Never by its provider name or id prefix
      expect(resolveStrictFormat({ id: 'cohere/command-r', provider: 'cohere' })).toBeUndefined();
    });

    it("auto-derives 'toolsStrict' from explicit custom strictFormat", async () => {
      registerProfile({
        ...OPENAI_STRICT,
        id: 'mistral-strict',
        family: 'mistral',
      });

      const provider = createMockProvider({
        name: 'p',
        models: [makeMockModel('p', 'mistral-large', { strictFormat: 'mistral' })],
      });
      const registry = new ModelRegistry({ p: provider });
      await registry.refresh();

      const model = registry.getModel('mistral-large')!;
      expect(model.strictFormat).toBe('mistral');
      expect(model.capabilities.has('toolsStrict')).toBe(true);
      // getStrictFormat resolves to the registered profile.
      const desc = registry.getStrictFormat(model, true);
      expect(desc.id).toBe('mistral-strict');
    });
  });

  describe("'toolsStrict' as an optional preference", () => {
    it('does NOT filter out non-strict models when set as optional', async () => {
      const provider = createMockProvider({
        name: 'p',
        models: [
          makeMockModel('p', 'strict-capable', { strictFormat: 'openai' }),
          makeMockModel('p', 'plain'),
        ],
      });
      const registry = new ModelRegistry({ p: provider });
      await registry.refresh();

      const selection = registry.selectModel({
        required: ['chat'],
        optional: ['toolsStrict'],
      });

      expect(selection).toBeDefined();
    });

    it('filters out non-strict models when toolsStrict is REQUIRED', async () => {
      const provider = createMockProvider({
        name: 'aws',
        models: [
          makeMockModel('aws', 'plain'),
        ],
      });
      const registry = new ModelRegistry({ aws: provider });
      await registry.refresh();

      const selection = registry.selectModel({
        required: ['chat', 'toolsStrict'],
      });

      expect(selection).toBeUndefined();
    });
  });
});

describe('@aeye/models: strict support is data on each model', () => {
  // What used to be the curated strictSupport table (modelPattern -> strictFormat) is now each model's own
  // schema rules and 'toolsStrict' capability, generated from packages/models/overrides/*.ts.
  const of = (provider: string, id: string) => {
    const model = models.find(m => m.provider === provider && m.id === id);
    if (!model) throw new Error(`${provider}/${id} is not in @aeye/models`);
    return [resolveStrictFormat(model), model.capabilities.has('toolsStrict')];
  };

  it.each([
    ['openai', 'gpt-5.4-mini', 'openai', true],
    ['openai', 'chat-latest', 'openai', true],
    ['openai', 'gpt-4.1-mini', 'openai', true],
    // Measured 2026-11-29: gpt-audio takes strict function tools (with audio output)
    ['openai', 'gpt-audio', 'openai', true],
    ['aws', 'anthropic.claude-sonnet-4-5-20250929-v1:0', 'anthropic', true],
    ['aws', 'anthropic.claude-opus-5', 'anthropic', true],
    ['aws', 'anthropic.claude-opus-4-1-20250805-v1:0', 'anthropic', false],
    ['openrouter', 'anthropic/claude-opus-4.8', 'anthropic', true],
    ['openrouter', '~anthropic/claude-sonnet-latest', 'anthropic', true],
    ['openrouter', 'openai/gpt-5.4', 'openai', true],
    ['openrouter', 'google/gemini-3.5-flash', 'google', true],
    ['openrouter', 'x-ai/grok-4.3', 'xai', true],
    ['openrouter', 'openai/gpt-oss-120b', undefined, false],
    ['openrouter', 'meta-llama/llama-4-maverick', undefined, false],
  ] as const)('%s %s -> %s (toolsStrict %s)', (provider, id, family, strict) => {
    expect(of(provider, id)).toEqual([family, strict]);
  });
});
