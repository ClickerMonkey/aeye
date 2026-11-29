/**
 * What a Claude model takes, as data on its `ModelInfo`.
 *
 * The provider keeps no per-model table: everything model-specific comes
 * from the model's `ModelInfo` (`providerOptions.anthropic`,
 * `supportedParameters`, `reasoningEfforts`, `maxOutputTokens`, `schema`,
 * `pricing`). `@aeye/models` fills those from Anthropic's docs and Models
 * API (`scraped/anthropic.json`) with the live measurements merged in
 * (`overrides/anthropic.ts`, written by `npm run models:measured -- anthropic`).
 * A model the provider has no data for gets {@link ANTHROPIC_MODEL_DEFAULTS}.
 */

import type { ModelInfo, ModelParameter } from '@aeye/ai';
import type { ModelSchema } from '@aeye/core';

/**
 * The API versions this provider speaks. `2026-10-21` (the SDK's default)
 * rejects `temperature`, `top_p` and `top_k` on every model; `2023-06-01`
 * still takes them on the models whose `sampling` option says so.
 */
export type AnthropicApiVersion = '2026-10-21' | '2023-06-01';

/**
 * The API version requests go out on unless the config names another.
 */
export const DEFAULT_API_VERSION: AnthropicApiVersion = '2026-10-21';

/**
 * How a model thinks, which decides what `Request.reason` becomes:
 *
 * - `always`: adaptive thinking that can't be turned off (`disabled` and
 *   `budget_tokens` are 400s); effort is the only control.
 * - `default`: adaptive thinking on by default; turned off with
 *   `thinkingOff` (`disabled`, or `between_tools`).
 * - `adaptive`: off by default; `adaptive` turns it on.
 * - `budget`: extended thinking with a `budget_tokens` budget.
 */
export type ThinkingMode = 'always' | 'default' | 'adaptive' | 'budget';

/**
 * Prices that `ModelPricing` has no field for.
 */
export interface AnthropicExtraPricing {
  /** Per 1M tokens written to the 1-hour cache (2x input) */
  cacheWrite1h?: number;
  /** Prices for a request whose prompt is over `threshold` input tokens */
  longContext?: { threshold: number; input: number; output: number; cached: number; cacheWrite: number; cacheWrite1h: number };
  /** Fast mode prices per 1M tokens, on models that have it */
  fast?: { input: number; output: number };
}

/** @deprecated Use {@link AnthropicExtraPricing}. */
export type ClaudeExtraPricing = AnthropicExtraPricing;

/**
 * What a Claude model takes beyond the general `ModelInfo` fields, in
 * `ModelInfo.providerOptions.anthropic`. Every field is plain data; an
 * unset field takes its value from {@link ANTHROPIC_MODEL_DEFAULTS}.
 */
export interface AnthropicModelOptions {
  /** How the model thinks (see {@link ThinkingMode}) */
  thinking?: ThinkingMode;
  /** How thinking is turned off on a `default` model; unset leaves it on */
  thinkingOff?: 'disabled' | 'between_tools';
  /** Takes `temperature` and `top_p` on API version 2023-06-01 (one at a time, and only `top_p` ≥ 0.95 with thinking on) */
  sampling?: boolean;
  /** Takes `tool_choice` `any` and `tool`; otherwise a forced tool is narrowed to the tools allowed */
  forcedToolChoice?: boolean;
  /** Takes `role: 'system'` messages after the conversation starts; otherwise they join the system prompt */
  midConversationSystem?: boolean;
  /** Takes the `_20260209` web search and web fetch tools (dynamic filtering); otherwise the older versions go */
  dynamicWebTools?: boolean;
  /** Takes `inference_geo` */
  inferenceGeo?: boolean;
  /** Takes a conversation that ends with an assistant turn (prefill); otherwise a "Continue." turn is added */
  prefill?: boolean;
  /** Fast mode (`speed: 'fast'`): generally available, or behind the `fast-mode-2026-02-01` beta header; unset, never sent */
  fastMode?: 'ga' | 'beta';
  /** Extra prices */
  pricing?: AnthropicExtraPricing;
  /** Other ids the API serves this model under (dated snapshots, short names) */
  aliases?: string[];
  /** The model this entry is an alias of */
  aliasOf?: string;
}

declare module '@aeye/ai' {
  interface ModelProviderOptions {
    anthropic?: AnthropicModelOptions;
  }
}

/**
 * The options as the provider reads them: every switch decided.
 */
export type ClaudeModelTraits = Required<Pick<AnthropicModelOptions,
  'thinking' | 'sampling' | 'forcedToolChoice' | 'midConversationSystem' | 'dynamicWebTools' | 'inferenceGeo' | 'prefill'>>
  & Pick<AnthropicModelOptions, 'thinkingOff' | 'fastMode' | 'pricing'>;

/**
 * What the provider assumes about a model it has no `ModelInfo` for (or
 * whose `providerOptions.anthropic` leaves a field unset): nothing that
 * isn't known to be taken is sent.
 *
 * - `thinking: 'adaptive'`: thinking only when asked for, as adaptive thinking;
 * - no sampling, no forced tool choice (a forced tool is narrowed to the
 *   allowed tools instead), no mid-conversation system messages (they join
 *   the system prompt), no prefill (a "Continue." turn is added), no
 *   `inference_geo`, no fast mode, the older server tool versions.
 *
 * Give the provider real data with `config.models` (e.g. `anthropicModels`
 * from `@aeye/models`) or through the AI registry.
 */
export const ANTHROPIC_MODEL_DEFAULTS: Readonly<ClaudeModelTraits> = Object.freeze({
  thinking: 'adaptive',
  sampling: false,
  forcedToolChoice: false,
  midConversationSystem: false,
  dynamicWebTools: false,
  inferenceGeo: false,
  prefill: false,
});

/**
 * The schema rules of a model whose `ModelInfo` has no `schema`: the
 * Anthropic dialect (`@aeye/schema` base `anthropic`, at its conservative
 * request limits). Whether tools and output are sent strict still follows
 * the model's capabilities, so a bare id is planned without strict.
 */
export const ANTHROPIC_SCHEMA_DEFAULTS = Object.freeze({ base: 'anthropic' }) as ModelSchema;

/**
 * A model's options with the defaults filled in.
 *
 * @param info - The model's registry entry, when known.
 */
export function traitsOf(info?: Pick<ModelInfo, 'providerOptions'>): ClaudeModelTraits {
  const options = info?.providerOptions?.anthropic ?? {};
  const out: Record<string, unknown> = { ...ANTHROPIC_MODEL_DEFAULTS };
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined) out[key] = value;
  }
  return out as ClaudeModelTraits;
}

/**
 * The chat parameters the Messages API takes on every model.
 */
const BASE_PARAMETERS: ModelParameter[] = ['maxTokens', 'stop', 'tools', 'toolChoice', 'toolsStrict', 'responseFormat', 'structuredOutput', 'reason', 'serviceTier'];

/**
 * The parameters a model takes on an API version: sampling only on
 * `2023-06-01`, and only on models whose `sampling` option says so.
 */
export function claudeParameters(traits: Pick<ClaudeModelTraits, 'sampling'>, apiVersion: AnthropicApiVersion = DEFAULT_API_VERSION): Set<ModelParameter> {
  return new Set<ModelParameter>([...BASE_PARAMETERS, ...(traits.sampling && apiVersion === '2023-06-01' ? ['temperature', 'topP'] as ModelParameter[] : [])]);
}

/**
 * The entry for a model id among some models: by id, else by one of its
 * `providerOptions.anthropic.aliases`.
 */
export function findModel(models: readonly ModelInfo[] | undefined, id: string): ModelInfo | undefined {
  if (!models) return undefined;
  return models.find(m => m.id === id) ?? models.find(m => m.providerOptions?.anthropic?.aliases?.includes(id));
}
