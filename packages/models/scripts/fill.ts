/**
 * Filling the blanks in a provider's catalog from OpenRouter: when the
 * provider's own docs don't give a chat model's price, context window, output
 * limit or parameters (or the scrape couldn't read them), OpenRouter's entry
 * for the same model says. Only blanks: anything the provider or an override
 * says stays. Read from the committed `scraped/openrouter.json`, so
 * `models:merge` stays offline and repeatable.
 */

import type { ModelInfo } from '@aeye/ai';
import { twinKey } from './scrapers/converse-params.js';

/** The catalogs that are filled, and whose models on OpenRouter are theirs (Bedrock serves every vendor's). */
const VENDORS: Readonly<Record<string, RegExp>> = { openai: /^openai\//, anthropic: /^anthropic\//, google: /^google\//, aws: /^/ };

/** Models with no price because they have none: the Gemini API serves Gemma only free of charge. */
const FREE: Readonly<Record<string, RegExp>> = { google: /^gemma-/ };

/** Whether a price (or a tree of them) has any number above 0. */
export function hasPrice(value: unknown): boolean {
  if (typeof value === 'number') return value > 0;
  return value !== null && typeof value === 'object' && Object.values(value).some(hasPrice);
}

/**
 * Models with their blanks filled from OpenRouter's. What was filled is named
 * in `metadata.fromOpenRouter`.
 *
 * On Bedrock the output limit isn't filled (it is sent with each request, and
 * one above Bedrock's own is refused), nor cache prices (a model with one is
 * sent cache points, which models without caching refuse).
 */
export function fillFromOpenRouter(provider: string, models: readonly ModelInfo[], openrouter: readonly ModelInfo[]): ModelInfo[] {
  const vendor = VENDORS[provider];
  if (!vendor) return [...models];
  // `:free` and `~latest` variants aren't the model itself
  const twins = new Map(openrouter.filter(m => vendor.test(m.id) && !/[:~]/.test(m.id)).map(m => [twinKey(m.name), m]));
  return models.map(model => {
    const twin = model.capabilities.has('chat') ? twins.get(twinKey(model.name)) : undefined;
    if (!twin) return model;
    const out = { ...model };
    const filled: string[] = [];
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
    if (!filled.length) return model;
    out.metadata = { ...model.metadata, fromOpenRouter: filled };
    return out;
  });
}
