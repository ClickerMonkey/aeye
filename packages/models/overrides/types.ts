/**
 * The shape of a provider's overrides file (`overrides/<provider>.ts`).
 *
 * The generated model files (`src/models/<provider>.ts`) are
 * `scraped/<provider>.json` (what the scrapers read from the provider's
 * docs and APIs) with these overrides merged in by `npm run models:merge`.
 * A rescrape only rewrites `scraped/`, so nothing here is ever lost.
 *
 * Layers, in the order they apply:
 *
 * 1. `defaults`: every model of the provider, UNDER the scrape (the scrape
 *    wins wherever it says something). A model that appears in a new scrape
 *    gets these.
 * 2. `rules`: pattern rules (a regex source matched against the model id),
 *    UNDER the scrape unless `over: true`, in order. Data, not code: they
 *    exist for routers and catalogs whose models arrive by the hundred
 *    (OpenRouter, Bedrock) and for model families a provider documents as a
 *    family (see docs/plans/model-driven-2026-11-29.md § Pattern rules).
 * 3. `models`: exact model ids, OVER the scrape: hand corrections.
 * 4. `measured`: exact model ids, OVER everything: what a live matrix
 *    measured. Written by `npm run models:measured -- <provider>` between the
 *    `<measured>` markers; don't edit that block by hand (put a correction in
 *    `models`, which `measured` would only override for fields it measured).
 *
 * Models that drop out of the scrape drop out of the output; `models:merge`
 * lists their overrides (and rules that match nothing) as stale.
 */

import type { ModelCapability, ModelInfo, ModelParameter } from '@aeye/ai';

/** A set field in a patch: the whole set, or what to add and remove. */
export type SetPatch<T> = readonly T[] | { readonly add?: readonly T[]; readonly remove?: readonly T[] };

/** A change to one model. Nested data (`schema`, `providerOptions`, `pricing`, `metadata`) merges deeply. */
export interface ModelPatch extends Partial<Omit<ModelInfo, 'id' | 'provider' | 'capabilities' | 'supportedParameters'>> {
  capabilities?: SetPatch<ModelCapability>;
  supportedParameters?: SetPatch<ModelParameter>;
}

/** One pattern rule. */
export interface PatternRule {
  /** A regex source matched against the model id. */
  readonly match: string;
  /** Why the rule exists (shown when it matches nothing). */
  readonly why: string;
  /** Apply over the scrape instead of under it. */
  readonly over?: boolean;
  readonly set: ModelPatch;
}

/** A provider's overrides. */
export interface ProviderOverrides {
  /** The provider name the generated models carry (`ModelInfo.provider`). */
  readonly provider: string;
  readonly defaults?: ModelPatch;
  /**
   * Models the scrape lists that `@aeye` can't call (live, music, video and
   * agent models served on the same endpoints): a regex source matched
   * against the id, with why. They are left out of the generated catalog.
   */
  readonly exclude?: readonly { readonly match: string; readonly why: string }[];
  readonly rules?: readonly PatternRule[];
  readonly models?: Readonly<Record<string, ModelPatch>>;
  readonly measured?: Readonly<Record<string, ModelPatch>>;
}
