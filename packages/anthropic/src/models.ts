/**
 * Claude model information.
 *
 * HUMAN-CURATED from Anthropic's model, pricing, thinking and effort pages
 * (platform.claude.com/docs, checked 2026-11-29). The Models API reports
 * context windows, output limits, effort levels, thinking modes and input
 * types, and `listModels` takes those from it; prices, sampling support,
 * forced tool choice and the server-tool versions a model takes aren't in
 * the Models API, so they come from here.
 */

import type { ModelCapability, ModelInfo, ModelParameter, ModelPricing, ModelTier } from '@aeye/ai';
import type { ReasoningEffort } from '@aeye/core';

/**
 * The API versions this provider speaks. `2026-10-21` (the SDK's default)
 * rejects `temperature`, `top_p` and `top_k` on every model; `2023-06-01`
 * still takes them on Claude 4.6 and earlier models.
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
 * - `default`: adaptive thinking on by default; turned off with `disabled`
 *   (or `between_tools` on Claude Sonnet 5.5).
 * - `adaptive`: off by default; `adaptive` turns it on.
 * - `budget`: extended thinking with a `budget_tokens` budget.
 */
export type ThinkingMode = 'always' | 'default' | 'adaptive' | 'budget';

/**
 * Prices that `ModelPricing` has no field for, kept in `ModelInfo.metadata.pricing`.
 */
export interface ClaudeExtraPricing {
  /** Per 1M tokens written to the 1-hour cache (2x input) */
  cacheWrite1h?: number;
  /** Prices for a request whose prompt is over `threshold` input tokens (Claude Haiku 5.5) */
  longContext?: { threshold: number; input: number; output: number; cached: number; cacheWrite: number; cacheWrite1h: number };
  /** Fast mode prices per 1M tokens, on models that have it */
  fast?: { input: number; output: number };
  /** Fast mode needs the `fast-mode-2026-02-01` beta (research preview) */
  fastBeta?: boolean;
}

/**
 * What a Claude model accepts beyond `ModelInfo`, in `ModelInfo.metadata`.
 */
export interface ClaudeModelTraits {
  thinking: ThinkingMode;
  /** How thinking is turned off, for `default` models */
  thinkingOff?: 'disabled' | 'between_tools';
  /** Takes `temperature`, `top_p` and `top_k` (on API version 2023-06-01 only, and only without thinking) */
  sampling: boolean;
  /** Takes `tool_choice` `any` and `tool` */
  forcedToolChoice: boolean;
  /** Takes `role: 'system'` messages after the conversation starts */
  midConversationSystem: boolean;
  /** Takes the `_20260209` web search and web fetch tools (dynamic filtering) */
  dynamicWebTools: boolean;
  /** Takes `inference_geo` (Claude 4.6 and later; measured 2026-11-29) */
  inferenceGeo?: boolean;
  /** Takes a conversation that ends with an assistant turn (prefill; Claude 4.5 only, measured 2026-11-29) */
  prefill?: boolean;
  /** Extra prices */
  pricing?: ClaudeExtraPricing;
}

/**
 * One curated model.
 */
interface ClaudeModelSpec extends ClaudeModelTraits {
  id: string;
  name: string;
  tier: ModelTier;
  contextWindow: number;
  maxOutputTokens: number;
  input: number;
  output: number;
  cached: number;
  efforts?: ReasoningEffort[];
  vision?: boolean;
  retiresAt?: string;
  aliases?: string[];
}

const ALL_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORTS_4_6: ReasoningEffort[] = ['low', 'medium', 'high', 'max'];
const EFFORTS_4_5: ReasoningEffort[] = ['low', 'medium', 'high'];

/**
 * Claude Fable / Mythos (5.1 and later) and Opus 5.5 and Sonnet 5.5 share
 * this request surface: no forced tools, mid-conversation system messages.
 */
const FRONTIER = { sampling: false, forcedToolChoice: false, midConversationSystem: true, dynamicWebTools: true } as const;

const SPECS: ClaudeModelSpec[] = [
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 8, output: 40, cached: 0.2, efforts: ALL_EFFORTS, thinking: 'always', ...FRONTIER, pricing: { cacheWrite1h: 16, fast: { input: 16, output: 80 } } },
  { id: 'claude-mythos-5-2', name: 'Claude Mythos 5.2', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 8, output: 40, cached: 0.2, efforts: ALL_EFFORTS, thinking: 'always', ...FRONTIER, pricing: { cacheWrite1h: 16, fast: { input: 16, output: 80 } } },
  { id: 'claude-fable-5-1', name: 'Claude Fable 5.1', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 10, output: 50, cached: 0.25, efforts: ALL_EFFORTS, thinking: 'always', ...FRONTIER, pricing: { cacheWrite1h: 20 } },
  { id: 'claude-mythos-5-1', name: 'Claude Mythos 5.1', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 10, output: 50, cached: 0.25, efforts: ALL_EFFORTS, thinking: 'always', ...FRONTIER, pricing: { cacheWrite1h: 20 } },
  { id: 'claude-fable-5', name: 'Claude Fable 5', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 10, output: 50, cached: 1, efforts: ALL_EFFORTS, thinking: 'always', ...FRONTIER, forcedToolChoice: true, pricing: { cacheWrite1h: 20 } },
  { id: 'claude-mythos-5', name: 'Claude Mythos 5', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 10, output: 50, cached: 1, efforts: ALL_EFFORTS, thinking: 'always', ...FRONTIER, forcedToolChoice: true, pricing: { cacheWrite1h: 20 } },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 4, output: 20, cached: 0.2, efforts: ALL_EFFORTS, thinking: 'always', ...FRONTIER, pricing: { cacheWrite1h: 8, fast: { input: 8, output: 40 } } },
  { id: 'claude-opus-5', name: 'Claude Opus 5', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 5, output: 25, cached: 0.5, efforts: ALL_EFFORTS, thinking: 'default', thinkingOff: 'disabled', ...FRONTIER, forcedToolChoice: true, pricing: { cacheWrite1h: 10, fast: { input: 10, output: 50 }, fastBeta: true } },
  { id: 'claude-opus-4-8', name: 'Claude Opus 4.8', tier: 'legacy', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 5, output: 25, cached: 0.5, efforts: ALL_EFFORTS, thinking: 'adaptive', ...FRONTIER, forcedToolChoice: true, pricing: { cacheWrite1h: 10 } },
  { id: 'claude-opus-4-7', name: 'Claude Opus 4.7', tier: 'legacy', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 5, output: 25, cached: 0.5, efforts: ALL_EFFORTS, thinking: 'adaptive', ...FRONTIER, forcedToolChoice: true, midConversationSystem: false, pricing: { cacheWrite1h: 10 } },
  { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', tier: 'legacy', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 5, output: 25, cached: 0.5, efforts: EFFORTS_4_6, thinking: 'adaptive', sampling: true, forcedToolChoice: true, midConversationSystem: false, dynamicWebTools: true, pricing: { cacheWrite1h: 10 } },
  { id: 'claude-opus-4-5', name: 'Claude Opus 4.5', tier: 'legacy', contextWindow: 200_000, maxOutputTokens: 64_000, input: 5, output: 25, cached: 0.5, efforts: EFFORTS_4_5, thinking: 'budget', sampling: true, forcedToolChoice: true, midConversationSystem: false, dynamicWebTools: false, inferenceGeo: false, prefill: true, pricing: { cacheWrite1h: 10 }, retiresAt: '2027-01-22', aliases: ['claude-opus-4-5-20251101'] },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', tier: 'flagship', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 2, output: 10, cached: 0.1, efforts: ALL_EFFORTS, thinking: 'default', thinkingOff: 'between_tools', ...FRONTIER, pricing: { cacheWrite1h: 4 } },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', tier: 'legacy', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 2, output: 10, cached: 0.2, efforts: ALL_EFFORTS, thinking: 'default', thinkingOff: 'disabled', ...FRONTIER, forcedToolChoice: true, pricing: { cacheWrite1h: 4 } },
  { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', tier: 'legacy', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 3, output: 15, cached: 0.3, efforts: EFFORTS_4_6, thinking: 'adaptive', sampling: true, forcedToolChoice: true, midConversationSystem: false, dynamicWebTools: true, pricing: { cacheWrite1h: 6 } },
  { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', tier: 'legacy', contextWindow: 200_000, maxOutputTokens: 64_000, input: 3, output: 15, cached: 0.3, thinking: 'budget', sampling: true, forcedToolChoice: true, midConversationSystem: false, dynamicWebTools: false, inferenceGeo: false, prefill: true, pricing: { cacheWrite1h: 6 }, retiresAt: '2026-11-30', aliases: ['claude-sonnet-4-5-20250929'] },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', tier: 'efficient', contextWindow: 1_000_000, maxOutputTokens: 128_000, input: 0.1, output: 0.5, cached: 0.01, efforts: ALL_EFFORTS, thinking: 'default', thinkingOff: 'disabled', sampling: false, forcedToolChoice: true, midConversationSystem: true, dynamicWebTools: true, pricing: { cacheWrite1h: 0.2, longContext: { threshold: 100_000, input: 0.5, output: 2.5, cached: 0.05, cacheWrite: 0.625, cacheWrite1h: 1 } } },
  { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', tier: 'legacy', contextWindow: 200_000, maxOutputTokens: 64_000, input: 1, output: 5, cached: 0.1, thinking: 'budget', sampling: true, forcedToolChoice: true, midConversationSystem: false, dynamicWebTools: false, inferenceGeo: false, prefill: true, pricing: { cacheWrite1h: 2 }, aliases: ['claude-haiku-4-5-20251001'] },
];

/**
 * Web search costs $10 per 1,000 searches; web fetch only costs its tokens.
 */
const TOOL_PRICES: ModelPricing['tools'] = { web_search: 0.01, web_fetch: 0 };

/**
 * The chat parameters every Claude model takes.
 */
const BASE_PARAMETERS: ModelParameter[] = ['maxTokens', 'stop', 'tools', 'toolChoice', 'toolsStrict', 'responseFormat', 'structuredOutput', 'reason', 'serviceTier'];

/**
 * The parameters a model takes on an API version: sampling only on
 * `2023-06-01`, and only on models that ever took it.
 */
export function claudeParameters(traits: Pick<ClaudeModelTraits, 'sampling'>, apiVersion: AnthropicApiVersion = DEFAULT_API_VERSION): Set<ModelParameter> {
  return new Set<ModelParameter>([...BASE_PARAMETERS, ...(traits.sampling && apiVersion === '2023-06-01' ? ['temperature', 'topP'] as ModelParameter[] : [])]);
}

/**
 * The capabilities of a curated model.
 */
function specCapabilities(spec: ClaudeModelSpec): Set<ModelCapability> {
  return new Set<ModelCapability>(['chat', 'streaming', 'tools', 'toolsStrict', 'vision', 'files', 'json', 'structured', 'reasoning']);
}

/**
 * The traits stored in `ModelInfo.metadata`.
 */
function traitsOf(spec: ClaudeModelSpec): ClaudeModelTraits {
  const { thinking, thinkingOff, sampling, forcedToolChoice, midConversationSystem, dynamicWebTools, inferenceGeo = true, prefill = false, pricing } = spec;
  return { thinking, thinkingOff, sampling, forcedToolChoice, midConversationSystem, dynamicWebTools, inferenceGeo, prefill, pricing };
}

/**
 * A curated model as `ModelInfo`.
 */
function toModelInfo(spec: ClaudeModelSpec, apiVersion: AnthropicApiVersion, id = spec.id): ModelInfo {
  return {
    id,
    provider: 'anthropic',
    name: spec.name,
    capabilities: specCapabilities(spec),
    tier: spec.tier,
    pricing: {
      text: { input: spec.input, output: spec.output, cached: spec.cached, cacheWrite: spec.input * 1.25 },
      tools: TOOL_PRICES,
    },
    contextWindow: spec.contextWindow,
    maxOutputTokens: spec.maxOutputTokens,
    tokenizer: 'Claude',
    supportedParameters: claudeParameters(spec, apiVersion),
    strictFormat: 'anthropic',
    reasoningEfforts: spec.efforts,
    retiresAt: spec.retiresAt,
    metadata: { ...traitsOf(spec), ...(id !== spec.id ? { aliasOf: spec.id } : {}) },
  };
}

/**
 * Curated Claude models, by id and by dated alias.
 */
const BY_ID = new Map<string, ClaudeModelSpec>(SPECS.flatMap(spec => [[spec.id, spec], ...(spec.aliases ?? []).map((alias): [string, ClaudeModelSpec] => [alias, spec])]));

/**
 * The curated spec for a model id: exact, a dated snapshot of a curated
 * alias (`claude-x-y-YYYYMMDD`), or undefined.
 */
function specFor(id: string): ClaudeModelSpec | undefined {
  return BY_ID.get(id) ?? BY_ID.get(id.replace(/-\d{8}$/, ''));
}

/**
 * The curated Claude models as `ModelInfo`, for an `AI` config's `models`
 * when the Models API isn't consulted (`listModels` merges the same table
 * with what the API reports).
 *
 * @param apiVersion - The API version requests go out on, which decides
 *   whether sampling parameters are listed.
 */
export function anthropicModels(apiVersion: AnthropicApiVersion = DEFAULT_API_VERSION): ModelInfo[] {
  return SPECS.map(spec => toModelInfo(spec, apiVersion));
}

/**
 * The curated `ModelInfo` for a model id, or undefined when it isn't curated.
 */
export function curatedModel(id: string, apiVersion: AnthropicApiVersion = DEFAULT_API_VERSION): ModelInfo | undefined {
  const spec = specFor(id);
  return spec && toModelInfo(spec, apiVersion, id);
}

/**
 * Claude models that always think (Opus 5.5, Fable, Mythos): `thinking:
 * disabled` and budgets are 400s.
 */
const ALWAYS_THINKING = /^claude-(?:opus-5-5|fable|mythos)/;

/**
 * Claude models that reject a forced tool choice (`any` / `tool`).
 */
const NO_FORCED_TOOLS = /^claude-(?:opus-5-5|sonnet-5-5|(?:fable|mythos)-5-[1-9])/;

/**
 * Claude 4.6+ think adaptively; earlier ones take a budget.
 */
const ADAPTIVE = /^claude-(?:[a-z]+-)?(?:4-[6-9]|[5-9])/;

/**
 * The traits of a model: from its `ModelInfo` metadata when it carries them,
 * the curated table, or else guessed from the id (a model newer than this
 * table is assumed to work like the newest ones).
 *
 * @param id - The model id.
 * @param info - The model's registry entry, when known.
 */
export function traitsFor(id: string, info?: ModelInfo): ClaudeModelTraits {
  const meta = info?.metadata as Partial<ClaudeModelTraits> | undefined;
  if (meta?.thinking) {
    return meta as ClaudeModelTraits;
  }
  const spec = specFor(id);
  if (spec) {
    return traitsOf(spec);
  }
  const legacy = !ADAPTIVE.test(id);
  return {
    thinking: legacy ? 'budget' : ALWAYS_THINKING.test(id) ? 'always' : 'default',
    // How a model this table doesn't know turns thinking off isn't known: it's left on
    thinkingOff: legacy ? 'disabled' : undefined,
    sampling: legacy,
    forcedToolChoice: !NO_FORCED_TOOLS.test(id),
    midConversationSystem: false,
    dynamicWebTools: !legacy,
    inferenceGeo: !legacy,
    prefill: legacy,
  };
}
