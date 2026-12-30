/**
 * Filling the blanks in a provider's catalog from OpenRouter: when the
 * provider's own docs don't give a chat model's price, context window, output
 * limit, parameters or tokenizer (or the scrape couldn't read them), or an
 * embedding model's vector size, OpenRouter's entry for the same model says.
 * Only blanks: anything the provider or an override says stays, and a value
 * that doesn't look right (a size that isn't a whole number in range, two
 * OpenRouter entries that disagree) fills nothing, so one odd entry never
 * stops a refresh. Read from the committed `scraped/openrouter.json` (and
 * the catalog generated from it), so `models:merge` stays offline and
 * repeatable.
 */

import type { ModelInfo } from '@aeye/ai';
import { twinKey } from './scrapers/converse-params.js';

/** The catalogs that are filled, and whose models on OpenRouter are theirs (Bedrock serves every vendor's). */
const VENDORS: Readonly<Record<string, RegExp>> = { openai: /^openai\//, anthropic: /^anthropic\//, google: /^google\//, aws: /^/ };

/** Tokenizer families that say nothing of how text is split, so they fill nothing. */
const VAGUE_TOKENIZERS: ReadonlySet<string> = new Set(['Other', 'Router', 'Media']);

/** The smallest and largest vector sizes a filled embedding size may be. */
const DIMENSIONS = { min: 16, max: 65_536 } as const;

/** Models with no price because they have none: the Gemini API serves Gemma only free of charge. */
const FREE: Readonly<Record<string, RegExp>> = { google: /^gemma-/ };

/** Whether a price (or a tree of them) has any number above 0. */
export function hasPrice(value: unknown): boolean {
  if (typeof value === 'number') return value > 0;
  return value !== null && typeof value === 'object' && Object.values(value).some(hasPrice);
}

/**
 * An embedding model's id reduced to the model it names, whoever serves it:
 * Bedrock's `cohere.embed-english-v3` and OpenRouter's
 * `cohere/embed-english-v3.0` are `embed-english-v3`; Replicate's
 * `nateraw/bge-large-en-v1.5` and OpenRouter's `baai/bge-large-en-v1.5` are
 * `bge-large-en-v1.5`.
 */
export function embeddingKey(id: string): string {
  return id.toLowerCase()
    .replace(/^[^/]+\//, '')            // the publisher (`baai/`, `nateraw/`)
    .replace(/^[a-z0-9]+\.(?=[a-z])/, '') // Bedrock's vendor (`cohere.`, `amazon.`)
    .replace(/:.*$/, '')                 // a version or variant (`:0`, `:batch`, `:free`)
    .replace(/(-v\d+)\.0$/, '$1');        // `v3.0` is `v3`
}

/** Whether a vector size is one a model could give: a whole number in range. */
function isDimensions(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= DIMENSIONS.min && value <= DIMENSIONS.max;
}

/** Vector sizes by {@link embeddingKey}, from OpenRouter's embedding models: only those all its entries for the model agree on. */
function embeddingSizes(sized: readonly ModelInfo[]): Map<string, number> {
  const found = new Map<string, Set<number>>();
  for (const model of sized) {
    if (!model.capabilities?.has?.('embedding') && !model.capabilities?.has?.('imageEmbedding')) continue;
    const size = model.embedding?.dimensions;
    if (!isDimensions(size)) continue;
    const key = embeddingKey(model.id);
    found.set(key, (found.get(key) ?? new Set()).add(size));
  }
  return new Map([...found].filter(([, sizes]) => sizes.size === 1).map(([key, sizes]) => [key, [...sizes][0]!]));
}

/**
 * Models with their blanks filled from OpenRouter's. What was filled is named
 * in `metadata.fromOpenRouter`.
 *
 * A chat model's twin is OpenRouter's model of the same vendor and name; it
 * gives prices, limits, parameters and the tokenizer. An embedding model's
 * vector size comes from OpenRouter's entries for the same model
 * ({@link embeddingKey}) in `sized`: its catalog with its overrides (the
 * sizes the descriptions don't state are there), `openrouter` when not
 * given. Replicate gets only the sizes.
 *
 * On Bedrock the output limit isn't filled (it is sent with each request, and
 * one above Bedrock's own is refused), nor cache prices (a model with one is
 * sent cache points, which models without caching refuse).
 */
export function fillFromOpenRouter(provider: string, models: readonly ModelInfo[], openrouter: readonly ModelInfo[], sized: readonly ModelInfo[] = openrouter): ModelInfo[] {
  if (provider === 'openrouter') return [...models];
  const vendor = VENDORS[provider];
  const sizes = embeddingSizes(sized);
  // `:free` and `~latest` variants aren't the model itself
  const twins = new Map(vendor ? openrouter.filter(m => vendor.test(m.id) && !/[:~]/.test(m.id)).map(m => [twinKey(m.name), m]) : []);
  return models.map(model => {
    const out = { ...model };
    const filled: string[] = [];
    const embeds = model.capabilities.has('embedding') || model.capabilities.has('imageEmbedding');
    const size = embeds && !model.embedding?.dimensions ? sizes.get(embeddingKey(model.id)) : undefined;
    if (size !== undefined) {
      out.embedding = { ...model.embedding, dimensions: size };
      filled.push('embedding.dimensions');
    }
    const twin = model.capabilities.has('chat') ? twins.get(twinKey(model.name)) : undefined;
    if (!twin) return filled.length ? { ...out, metadata: { ...model.metadata, fromOpenRouter: filled } } : model;
    if (!hasPrice(model.pricing) && hasPrice(twin.pricing.text) && !FREE[provider]?.test(model.id)) {
      const { cached, cacheWrite, ...text } = twin.pricing.text!;
      out.pricing = provider === 'aws' ? { text } : { ...twin.pricing, text: { ...text, ...(cached === undefined ? {} : { cached }) } };
      filled.push('pricing');
    }
    if (!model.contextWindow && twin.contextWindow) {
      out.contextWindow = twin.contextWindow;
      filled.push('contextWindow');
    }
    if (!model.maxOutputTokens && twin.maxOutputTokens && provider !== 'aws') {
      out.maxOutputTokens = twin.maxOutputTokens;
      filled.push('maxOutputTokens');
    }
    if (!model.supportedParameters?.size && twin.supportedParameters?.size) {
      out.supportedParameters = new Set(twin.supportedParameters);
      filled.push('supportedParameters');
    }
    if (!model.tokenizer && twin.tokenizer && !VAGUE_TOKENIZERS.has(twin.tokenizer)) {
      out.tokenizer = twin.tokenizer;
      filled.push('tokenizer');
    }
    if (!filled.length) return model;
    out.metadata = { ...model.metadata, fromOpenRouter: filled };
    return out;
  });
}
