/**
 * AI Library Types (Instance-Based API)
 *
 * Type definitions for the class-based AI library.
 * Reuses core types from @server/ai/core for consistency.
 */

import type {
  AgentInput,
  AnyComponent,
  AudioFormat,
  BaseChunk,
  BaseRequest,
  BaseResponse,
  Chunk,
  Component,
  ComponentCompatible,
  ComponentInput,
  ComponentOutput,
  Context as CoreContext,
  ProfileFamily,
  Executor,
  GeneratedImage,
  HostedToolType,
  Message,
  Model,
  ModelInput,
  ModelSchema,
  OptionalParams,
  PromptInput,
  ReasoningEffort,
  Request,
  Resource,
  Response,
  Simplify,
  Streamer,
  ToolCompatible,
  ToolInput,
  Usage,
} from '@aeye/core';
import { AI } from './ai.js';

// ============================================================================
// Re-export Core Types
// ============================================================================

export type {
  AgentInput, AnyComponent, Chunk, Component, ComponentInput,
  ComponentOutput, CoreContext, Executor, Message, OptionalParams, PromptInput, Request,
  Response, Streamer, ToolInput, Usage
};

// ============================================================================
// Type Utilities
// ============================================================================

/**
 * Strict partial type - explicitly marks that a type should have partial properties.
 * Used throughout the library to indicate when context/metadata can be partially provided.
 */
export type StrictPartial<T> = Partial<T>;

/**
 * Relaxes required properties of T that are present in U, making them optional.
 * This is used to compute which context/metadata fields must be provided by the caller,
 * after accounting for fields satisfied by default or provided context.
 *
 * @template T - The full type with required properties
 * @template U - The partial type with properties that can be omitted
 */
export type Relax<T, U extends Partial<T>> = Omit<T, keyof U> & Partial<Pick<T, keyof U & keyof T>>;


// ============================================================================
// Provider Types
// ============================================================================

/**
 * Collection of AI providers mapped by name.
 * Each provider implements the Provider interface and can have its own configuration.
 */
export type Providers = Record<string, Provider<any>>;

// ============================================================================
// Model Capabilities & Tiers
// ============================================================================

/**
 * Capabilities that AI models can support.
 * Used for model selection to ensure the chosen model supports required features.
 *
 * - chat: Basic text completion
 * - tools: Function/tool calling
 * - vision: Image understanding
 * - files: Document (e.g. PDF) understanding
 * - videoInput: Video understanding
 * - json: JSON output mode
 * - structured: Structured output with schemas
 * - streaming: Streaming responses
 * - reasoning: Extended reasoning (like OpenAI o1)
 * - image: Image generation
 * - audio: Audio output (text-to-speech, or a chat model that speaks)
 * - hearing: Audio input (speech-to-text, or a chat model that listens)
 * - embedding: Text embeddings
 * - imageEmbedding: Image embeddings (`EmbeddingRequest.inputs` entries of `{ image }`)
 * - crossModalEmbedding: Text and image embeddings share one vector space, so they compare
 * - rerank: Ordering documents by relevance to a query
 * - decision: Typed answers (probabilities, choices, scores) about an input
 * - zdr: Zero data retention: the model can be called with nothing kept (`ModelInfo.privacy`)
 */
export type ModelCapability =
  | 'chat'
  | 'tools'
  | 'vision'
  | 'files'
  | 'videoInput'
  | 'json'
  | 'structured'
  | 'streaming'
  | 'reasoning'
  | 'image'
  | 'audio'
  | 'hearing'
  | 'embedding'
  | 'imageEmbedding'
  | 'crossModalEmbedding'
  | 'rerank'
  | 'decision'
  | 'zdr'
  // Strict tool-input enforcement. Auto-derived from `resolveStrictFormat(model)` returning a family.
  // Selection treats this as an *optional preference* when a request has any
  // strict-flagged tool — strict-capable models score higher but non-strict
  // models still match (silent best-effort fallback).
  // (`'structured'` already implies strict structured output and `'json'`
  // covers the lenient case, so no separate `structuredStrict` capability.)
  | 'toolsStrict';

/** Every {@link ModelCapability}, keyed so a capability added to the union must be listed here to compile. */
const CAPABILITY_KEYS: { readonly [K in ModelCapability]: true } = {
  chat: true, tools: true, vision: true, files: true, videoInput: true, json: true, structured: true, streaming: true,
  reasoning: true, image: true, audio: true, hearing: true, embedding: true, imageEmbedding: true,
  crossModalEmbedding: true, rerank: true, decision: true, zdr: true, toolsStrict: true,
};

/**
 * Every {@link ModelCapability} at runtime, for code that reads capability names from outside (config, a wire
 * format, a UI) and checks them.
 */
export const MODEL_CAPABILITIES: readonly ModelCapability[] = Object.freeze(
  Object.keys(CAPABILITY_KEYS).filter(isModelCapability),
);

/** Whether a string is one of the {@link ModelCapability} names. */
export function isModelCapability(name: string): name is ModelCapability {
  return Object.prototype.hasOwnProperty.call(CAPABILITY_KEYS, name);
}

/**
 * Model performance and quality tiers.
 * Used for categorizing models by their capabilities and cost.
 *
 * - flagship: Top-tier models with best performance
 * - efficient: Smaller, faster, more cost-effective models
 * - legacy: Older models, may be deprecated
 * - experimental: Preview/beta models
 */
export type ModelTier =
  | 'flagship'
  | 'efficient'
  | 'legacy'
  | 'experimental';

// ============================================================================
// Model Information
// ============================================================================

/**
 * Pricing information for a model.
 * All costs are specified per 1 million tokens unless otherwise noted.
 */
export interface ModelPricing {
  text?: {
    input?: number;
    output?: number;
    cached?: number;
    // Writing to the prompt cache, where billed separately
    cacheWrite?: number;
    // Writing to a longer-lived cache tier (OpenAI's 12-hour lifetime), where priced apart from `cacheWrite`
    cacheWriteLong?: number;
  };
  audio?: {
    input?: number;
    output?: number;
    perSecond?: number; // estimate
  };
  image?: {
    input?: number;
    // Output image tokens, for models that bill image output per token
    tokens?: number;
    // Per-image output prices, for models that bill per image
    output?: {
      quality: string; // e.g., low, medium, high
      sizes: {
        width: number;
        height: number;
        cost: number;
      }[]
    }[];
  };
  reasoning?: {
    input?: number;
    output?: number;
    cached?: number;
  };
  embeddings?: {
    // Per 1M input tokens
    cost?: number;
    // Per embedded image, for models that bill images per image
    perImage?: number;
  };
  // Cost per hosted tool call (not per 1M tokens), by tool type
  tools?: Partial<Record<HostedToolType, number>>;
  // Fixed cost per request
  perRequest?: number;
}

/**
 * Performance and usage metrics for a model.
 * Tracked over time to inform model selection decisions.
 */
export interface ModelMetrics {
  // Generation speed in tokens per second
  tokensPerSecond?: number;
  // Latency to first token in milliseconds
  timeToFirstToken?: number;
  // Average total request duration in milliseconds
  averageRequestDuration?: number;
  // Quality score (0-1)
  accuracyScore?: number;
  // Total number of requests made
  requestCount?: number;
  // Number of successful requests
  successCount?: number;
  // Number of failed requests
  failureCount?: number;
  // When metrics were last updated
  lastUpdated?: Date;
}

/**
 * Complete information about an AI model.
 * Contains capabilities, pricing, performance metrics, and metadata.
 *
 * @template TProvider - Provider name type (string union)
 */
export interface ModelInfo<TProvider extends string = string> extends Model {
  // Model identifier (e.g., "gpt-4", "claude-3-opus")
  id: string;
  // Provider name (e.g., "openai", "anthropic")
  provider: TProvider;
  // Human-readable model name
  name: string;
  // Set of capabilities this model supports
  capabilities: Set<ModelCapability>;
  // Performance/quality tier
  tier: ModelTier;
  // Pricing information
  pricing: ModelPricing;
  // Maximum context window size in tokens
  contextWindow: number;
  // Maximum output tokens (if different from context window)
  maxOutputTokens?: number;
  // Most questions one decision call takes (decision models); larger calls are refused, never split
  maxQuestions?: number;
  // Most bytes of text and questions one request takes, images aside (decision models); larger calls are refused
  maxRequestBytes?: number;
  // Performance metrics
  metrics?: ModelMetrics;
  // The tokenizer used by the model
  tokenizer?: ModelTokenizer;
  // The supported parameters
  supportedParameters?: Set<ModelParameter>;
  /**
   * Strict-mode JSON-Schema dialect this model expects.
   *
   * Used by both tools (gated by the `'toolsStrict'` capability) and
   * structured output (gated by `'structured'`). One field covers both
   * because every documented strict-capable model uses the same dialect
   * for both.
   *
   * - `'openai'`: records→array-of-pairs, tuples→object-numeric-keys, optional→nullable
   * - `'anthropic'`: closed objects + all-required, no recursion, per-request budgets
   * - `'google'`: prefixItems, `$ref: '#'` recursion, `propertyOrdering` emitted
   * - `'none'`: explicit opt-out — overrides the auto-resolution from
   *   `provider` / `id` and forces lenient mode
   * - any other registered family (via `registerProfile` in `@aeye/schema`)
   *   — custom dialect picked up at request-build time
   * - `undefined` (most models): auto-resolve via `resolveStrictFormat(model)`,
   *   which checks `provider` against registered family names, then the
   *   `[format]/...` prefix of `id`. The `'toolsStrict'` capability is
   *   auto-derived from a successful resolution.
   */
  strictFormat?: ProfileFamily | 'none';
  /**
   * The schemas this model reads, as plain data (`@aeye/schema`
   * `ModelSchema`): a named base (`'anthropic'`, `'openai'`, `'google'`,
   * `'xai'`, `'ollama'`, `'lenient'`, …) overridden field by field with the
   * tool-argument and structured-output dialects (the profile each extends,
   * then every shape rule of the strict and the non-strict one: `rules`,
   * `looseRules`), their strictness, output delivery, the enforced
   * constraint keywords and formats, and the model's exact limits (per
   * schema and per request). With no base it can say a whole dialect
   * inline; every option is listed in `@aeye/schema` `rules.ts`. `@aeye/models` fills it from the scrape
   * and the measured overrides; `profileFor(model)` reads only this (then
   * `strictFormat`, then the provider's declared default).
   *
   * @example { base: 'anthropic', limits: { requestProperties: 66 }, tools: { limits: { objectProperties: 38 } } }
   */
  schema?: ModelSchema;
  /**
   * What only one provider reads about this model, under the provider's
   * name: thinking kind and levels, forced tool choice, caching, media
   * rules, aliases, extra prices… Each provider package types its own key
   * (`ModelProviderOptions` is augmented by `@aeye/anthropic`,
   * `@aeye/google`, …). Providers read these fields and keep no per-model
   * tables of their own; general request parameters stay in
   * `supportedParameters`.
   */
  providerOptions?: ModelProviderOptions;
  /**
   * What an embedding model gives and how it is asked (models with
   * `embedding` or `imageEmbedding`): its vectors' size, the sizes
   * `EmbeddingRequest.dimensions` may ask for, and the text it was trained
   * to read before each input of a task (`EmbeddingRequest.task`).
   */
  embedding?: ModelEmbedding;
  /**
   * How an image edit's mask (`ImageEditRequest.mask`) reaches this model
   * (image models): as the model's own mask, described to it in words with
   * the mask as a picture after the one to edit, or dropped. `@aeye/models`
   * fills it from what each provider package does with a mask. Unset:
   * unknown (read it as `'dropped'`).
   */
  imageMask?: ModelImageMask;
  /**
   * What the provider keeps of a call to this model, and whether and how it
   * can keep nothing (zero data retention). `zdr` agrees with the `zdr`
   * capability. Read by selection and the providers when a call requires
   * ZDR (`AIBaseMetadata.zdr`, `Provider.requiresZDR`).
   */
  privacy?: ModelPrivacy;
  // Reasoning efforts the model accepts, lowest to highest (all when omitted)
  reasoningEfforts?: ReasoningEffort[];
  // ISO date (YYYY-MM-DD) the provider stops serving the model
  retiresAt?: string;
  /**
   * The model runs only in provider batches (`ai.batch`), never in a live
   * call: an entry a provider lists for its batch price, such as
   * OpenRouter's `:batch` variants. Selection never picks it, `ai.models`
   * lists leave it out unless asked, and a live call (chat, embed, image,
   * speech, transcribe, rerank, decide…) that names it is refused with
   * `BatchOnlyError`. `ai.batch` runs a batch that names it on `batchOf`
   * and prices the batch with this model's prices.
   */
  batchOnly?: boolean;
  /**
   * For a `batchOnly` model, the id of the model it batches (on the same
   * provider): the id a batch is sent with.
   */
  batchOf?: string;
  // Additional provider-specific metadata
  metadata?: Record<string, unknown>;
}

/**
 * How a provider keeps no data of a call:
 *
 * - `request`: the request asks for it, and the provider holds it per call
 *   (OpenRouter routes only to zero-data-retention endpoints on
 *   `provider.zdr: true`)
 * - `account`: only for an account with a zero-data-retention arrangement
 *   with the provider (OpenAI and Anthropic by agreement, an Amazon Bedrock
 *   account or project whose data retention mode is `none`); the provider's
 *   config says the account has one (`privacy.zdrAccount`)
 * - `host`: the host keeps nothing by design (a local Ollama, Ollama's cloud)
 */
export type ZDRMeans = 'request' | 'account' | 'host';

/**
 * What a provider keeps of a call to a model (`ModelInfo.privacy`), from
 * the provider's API where it reports it (OpenRouter's `/endpoints/zdr`) and
 * its documentation otherwise (docs/plans/zdr-2026-11-30.md).
 */
export interface ModelPrivacy {
  /**
   * Zero data retention: true when the model can be called with nothing
   * kept after the call (`zdrBy` says how), false when it can't (`reason`
   * says why), unset when unknown.
   */
  zdr?: boolean;
  // How the provider keeps nothing (the provider's own way when unset)
  zdrBy?: ZDRMeans;
  // Why the model can't be called with zero data retention
  reason?: string;
  /**
   * The provider's endpoints that serve the model with zero data retention
   * (OpenRouter: the upstream endpoint tags `provider.zdr` routes to, such
   * as `typesafe/zdr`)
   */
  zdrEndpoints?: string[];
  /**
   * Of `zdrEndpoints`, those that may keep content flagged for safety
   * review (OpenRouter's "Safety Retention"; an account set to strict ZDR
   * doesn't route to them)
   */
  safetyRetention?: string[];
}

/**
 * A provider's privacy settings (each provider's config takes them as
 * `privacy`).
 */
export interface ProviderPrivacy {
  /**
   * Every call through this provider requires zero data retention, as if
   * each call's metadata said `zdr: true`.
   */
  requireZDR?: boolean;
  /**
   * The account has a zero-data-retention arrangement with the provider
   * (OpenAI and Anthropic grant it by agreement; on Amazon Bedrock, the
   * account's or project's data retention mode is `none`). Without it those
   * providers refuse calls that require zero data retention.
   */
  zdrAccount?: boolean;
}

/**
 * Per-provider model options (`ModelInfo.providerOptions`), keyed by
 * provider name. Provider packages add their typed key by augmentation:
 *
 * ```ts
 * declare module '@aeye/ai' {
 *   interface ModelProviderOptions { anthropic?: AnthropicModelOptions }
 * }
 * ```
 *
 * Every value is plain, serializable data, so `@aeye/models` can generate
 * it and an app can override it per model (`modelOverrides`).
 */
export interface ModelProviderOptions {
  [provider: string]: object | undefined;
}

/**
 * How an image edit's mask reaches a model (`ModelInfo.imageMask`):
 *
 * - `real`: the mask itself, as the model's mask input (transparent where
 *   the picture may change): OpenAI's image models, Replicate's fill and
 *   inpainting models
 * - `described`: told to the model in words, with the mask as a picture
 *   after the one to edit (it has no mask input): Gemini image models
 * - `dropped`: not sent; only the picture and its references are
 *   (OpenRouter, Bedrock, Replicate models without a mask input)
 */
export type ModelImageMask = 'real' | 'described' | 'dropped';

/**
 * Tokenizer type used by the model (`ModelInfo.tokenizer`); its characters
 * per token are in `TOKENIZER_CHARS_PER_TOKEN`.
 */
export type ModelTokenizer = 'Other' | 'GPT' | 'Mistral' | 'Llama3' | 'Qwen3' | 'Qwen' | 'Gemini' | 'Gemma' | 'DeepSeek' | 'Claude' | 'Grok' | 'Llama4' | 'Llama2' | 'Cohere' | 'Nova' | 'Router' | 'Media';

/**
 * Parameter names supported by models.
 */
export type ModelParameter = 
  // Chat Request
  | 'maxTokens' // max_tokens / max_completion_tokens
  | 'temperature' // temperature
  | 'topP' // top_p
  | 'frequencyPenalty' // frequency_penalty
  | 'presencePenalty' // presence_penalty
  | 'stop' // stop
  | 'seed' // seed
  | 'responseFormat' // response_format
  | 'structuredOutput' // structured_outputs
  | 'tools' // tools
  | 'toolChoice' // tool_choice
  | 'logitBias' // logit_bias
  | 'logProbabilities' // logprobs
  | 'reason' // reasoning
  | 'verbosity' // verbosity
  | 'serviceTier' // service_tier
  // Image
  | 'imageBackground' // background
  | 'imageMultiple' // n
  | 'imageFormat' // output_format ()
  | 'imageStream' // stream / partial_images
  | 'imageStyle'
  // Embedding
  | 'embeddingDimensions' // dimensions
  // Transcription
  | 'transcribeStream' // stream: the text of a whole clip streams back as it is heard
  | 'transcribePrompt' // prompt
  | 'transcribeLive' // realtime: audio streams in while it is spoken and the text streams back (`ai.transcribe.live`)
  // Speech
  | 'speechInstructions' // instructions
  | 'toolsStrict' // tools[].strict

/**
 * Override configuration for model properties.
 * Allows customizing model information without modifying the provider implementation.
 *
 * @template TProvider - Provider name type (string union)
 */
export interface ModelOverride<TProvider extends string = string> {
  // Match models from specific provider
  provider?: TProvider;
  // Match specific model ID
  modelId?: string;
  // Match model IDs using regex pattern
  modelPattern?: RegExp;
  // Properties to override
  overrides: Partial<Omit<ModelInfo<TProvider>, 'id' | 'provider'>>;
}

// ============================================================================
// Model Selection
// ===========================================`=================================

/**
 * Weights for scoring models during selection.
 * Higher weights prioritize that factor more heavily. Should sum to 1.0 for balanced scoring.
 */
export interface ModelSelectionWeights {
  // Weight for cost considerations (0-1)
  cost?: number;
  // Weight for speed/latency (0-1)
  speed?: number;
  // Weight for accuracy/quality (0-1)
  accuracy?: number;
  // Weight for context window size (0-1)
  contextWindow?: number;
}

/**
 * Model evaluation result from search/scoring.
 * Includes score and details about capability matching.
 *
 * @template TProvider - Provider name type
 */
export interface ScoredModel<TProvider extends string = string> {
  // The evaluated model
  model: ModelInfo<TProvider>;
  // Computed score (higher is better)
  score: number;
  // Required capabilities that matched
  matchedRequired: ModelCapability[];
  // Optional capabilities that matched
  matchedOptional: ModelCapability[];
  // Required capabilities that were missing
  missingRequired: ModelCapability[];
  // Set when the model is deprecated (`isDeprecated`) and listed only because no current model qualified
  deprecated?: boolean;
}

/**
 * Selected model with provider instance and configuration.
 * The result of model selection, ready to execute requests.
 *
 * @template TProviders - All available providers
 * @template TProviderName - Specific selected provider name
 */
export interface SelectedModel<
  TProviders extends Providers = Providers,
  TProviderName extends keyof TProviders = keyof TProviders
> {
  // Selected model information
  model: ModelInfo<TProviderName & string>;
  // Provider instance to use
  provider: TProviders[TProviderName];
  // Optional config override for this request
  providerConfig?: TProviders[TProviderName]['config'];
  // Selection score
  score: number;
  // Set when automatic selection fell back to a deprecated model (`isDeprecated`) because no current model qualified
  deprecated?: boolean;
}

export type SelectedModelFor<T extends AIBaseTypes> = SelectedModel<AIProviders<T>, AIProviderNames<T>>;

// ============================================================================
// AI Base Types Container
// ============================================================================

/**
 * Container for all type information about an AI instance
 * This is the single type parameter used throughout
 */
export type AIBaseTypes = AITypes<any, any, any, any, any, any, Providers>;

/**
 * Concrete instance of AIBaseTypes with specific types
 */
export type AITypes<
  TContext extends AIContextUser,
  TDefaultContext extends StrictPartial<TContext>,
  TProvidedContext extends StrictPartial<TContext>,
  TMetadata extends AIMetadataUser,
  TDefaultMetadata extends StrictPartial<TMetadata>,
  TProvidedMetadata extends StrictPartial<TMetadata>,
  TProviders extends Providers
> = {
  Context: TContext;
  DefaultContext: TDefaultContext;
  ProvidedContext: TProvidedContext;
  Metadata: TMetadata;
  DefaultMetadata: TDefaultMetadata;
  ProvidedMetadata: TProvidedMetadata;
  Providers: TProviders;
};

/**
 * Infer AIBaseTypes from AIConfig
 */
export type AITypesInfer<
  TContext extends object,
  TMetadata extends object,
  TProviders extends Providers,
  TConfig extends Omit<AIConfig<TContext, TMetadata, TProviders>, 'providers'>,
> = AITypes<
  TContext,
  TConfig['defaultContext'] extends (infer DC extends StrictPartial<TContext>) ? DC : {},
  TConfig['providedContext'] extends (ctx: StrictPartial<TContext>) => Promise<infer PC extends StrictPartial<TContext>> ? PC : {},
  TMetadata,
  TConfig['defaultMetadata'] extends (infer DM extends StrictPartial<TMetadata>) ? DM : {},
  TConfig['providedMetadata'] extends (metadata: any) => Promise<infer PM extends StrictPartial<TMetadata>> ? PM : {},
  TProviders
>;

// ============================================================================
// Context Types
// ============================================================================

/**
 * Extract provider names as string union
 */
export type AIProviderNames<T extends AIBaseTypes> = keyof AIProviders<T> & string;

/**
 * Range constraint for model selection criteria.
 * @template T - Type of the value being constrained
 */
export interface RangeConstraint<T> {
  // Minimum acceptable value (models without this metric or below this value are excluded)
  min?: T;
  // Maximum acceptable value (models without this metric or above this value are excluded)
  max?: T;
  // Target value for scoring (models closer to this value score higher)
  target?: T;
}

/**
 * Base metadata that all AI operations need.
 * Provides model selection criteria and constraints.
 *
 * @template TProviders - Provider types for type-safe provider filtering
 */
export interface AIBaseMetadata<TProviders extends Providers> {
  // Specific model to use (bypasses selection)
  model?: ModelInput;
  /**
   * Models to try in turn when the chosen one turns out to be unavailable (`ModelUnavailableError`: a provider's 404,
   * such as OpenRouter's "No endpoints found"). Without it, a model picked by selection falls back to the next best
   * one, and a model that was named fails.
   */
  fallbackModels?: ModelInput[];
  // Required capabilities (model must have all)
  required?: ModelCapability[];
  // Optional capabilities (preferred but not required)
  optional?: ModelCapability[];
  // Required parameters (model must support all)
  requiredParameters?: ModelParameter[];
  // Optional parameters (preferred but not required)
  optionalParameters?: ModelParameter[];
  // Provider allowlist/denylist
  providers?: {
    allow?: (keyof TProviders)[];
    deny?: (keyof TProviders)[];
  };
  // Pricing constraints (per 1M tokens)
  pricing?: RangeConstraint<ModelPricing>;
  // Context window constraints (in tokens)
  contextWindow?: RangeConstraint<number>;
  // Output token constraints (in tokens)
  outputTokens?: RangeConstraint<number>;
  // Performance metrics constraints
  metrics?: RangeConstraint<ModelMetrics>;
  // Scoring weights for model selection (takes priority over weightProfile)
  weights?: ModelSelectionWeights;
  // Named weight profile to use (from weightProfiles config)
  weightProfile?: string;
  // The tier to use to pick the best model
  tier?: ModelTier;
  /**
   * Require zero data retention: selection picks only models that can be
   * called with nothing kept, a named model that can't is refused
   * (`ZDRError`), and the provider sends what holds it on its API. Once set
   * (by defaults or the call) it stays set.
   */
  zdr?: boolean;
}

/**
 * Base metadata with any types - for providers & handlers.
 */
export type AIMetadataAny = AIBaseMetadata<Providers>;

/**
 * The type of user context that can be provided by the caller.
 */
export type AIMetadataUser = { [P in PropertyKey]: P extends keyof AIMetadataAny ? never : any };

/**
 * Base context that all AI operations get
 */
export type AIBaseContext<T extends AIBaseTypes> = {
  ai: AI<T>; // Typed as any to avoid circular reference, will be AI<T> at runtime
  metadata?: AIMetadata<T>;
  signal?: AbortSignal;
};

/**
 * Base context with any types - for providers & handlers.
 */
export type AIContextAny = Partial<AIBaseContext<AIBaseTypes>>// & { [custom: string | number | symbol]: any };

/**
 * The type of user context that can be provided by the caller.
 */
export type AIContextUser = { [P in PropertyKey]?: P extends keyof AIContextAny ? never : any };

/**
 * Full context = base context + user context
 */
export type AIContext<T extends AIBaseTypes> = Simplify<AIBaseContext<T> & Omit<T['Context'], keyof AIContextAny>>;

/**
 * Infers the context type from an AI instance
 */
export type AIContextInfer<A> = A extends AI<infer T> ? AIContext<T> : never;

/**
 * Full context for given user/context/provider types
 */
export type AIContextFor<
  TContext extends AIContextUser,
  TMetadata extends AIMetadataUser,
  TProviders extends Providers
> = AIContext<
  AITypesInfer<TContext, TMetadata, TProviders, 
    AIConfig<TContext, TMetadata, TProviders>
  >
> & AIContextAny;

/**
 * Required context that must be provided by caller
 * This relaxes properties that are satisfied by defaults or providers
 */
export type AIContextRequired<T extends AIBaseTypes> = Simplify<
  Partial<Omit<AIBaseContext<T>, 'ai'>> &
  Omit<Relax<T['Context'], T['DefaultContext'] & T['ProvidedContext']>, keyof AIContextAny>
>;

/**
 * Optional context parameter type for method signatures
 */
export type AIContextOptional<T extends AIBaseTypes> = OptionalParams<[AIContextRequired<T>]>;

/**
 * Full metadata = base metadata + user metadata
 */
export type AIMetadata<T extends AIBaseTypes> = Simplify<AIBaseMetadata<AIProviders<T>> & Omit<T['Metadata'], keyof AIMetadataAny>>;

/**
 * Required metadata that must be provided by caller
 */
export type AIMetadataRequired<T extends AIBaseTypes> = Simplify<
  AIBaseMetadata<AIProviders<T>> &
  Omit<Relax<T['Metadata'], T['DefaultMetadata'] & T['ProvidedMetadata']>, keyof AIMetadataAny>
>;

/**
 * Extract providers from AI types
 */
export type AIProviders<T extends AIBaseTypes> = T['Providers'];

/**
 * Extract provider type union from AI types
 */
export type AIProvider<T extends AIBaseTypes> = T['Providers'][keyof T['Providers']];

/**
 * Context passed to components (includes core context fields)
 */
export type Context<T extends AIBaseTypes> = CoreContext<
  AIContext<T>,
  AIMetadata<T>
>;

/**
 * Infers the component context type from an AI instance
 */
export type ContextInfer<A> = A extends AI<infer T> ? Context<T> : never;

/**
 * Infers the component context type with required fields from an AI instance
 */
export type ComponentInfer<A> = A extends AI<infer T> ? ComponentCompatible<
  AIContextRequired<T>,
  AIMetadataRequired<T>
> : never;

/**
 * Component type for AI instance
 */
export type ComponentFor<T extends AIBaseTypes> = ComponentCompatible<
  AIContextRequired<T>,
  AIMetadataRequired<T>
>;

/**
 * Tool type for AI instance
 */
export type ToolInfer<A> = A extends AI<infer T> ? ToolCompatible<
  AIContextRequired<T>,
  AIMetadataRequired<T>
> : never;

// ============================================================================
// Request/Response Types for Capabilities
// ============================================================================

/**
 * Image quality, cheapest to best. Models accept different subsets.
 */
export type ImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Output options shared by image generation and editing.
 */
export interface ImageOutputOptions extends BaseRequest {
  // Text description of the desired image or edit
  prompt: string;
  // Number of images to produce
  n?: number;
  // Image size as WIDTHxHEIGHT; the nearest size the model supports is used
  size?: string;
  // Quality level
  quality?: ImageQuality;
  // Background type
  background?: 'transparent' | 'opaque' | 'auto';
  // Encoding of the returned image
  outputFormat?: 'png' | 'jpeg' | 'webp';
  // Compression level 0-100, for jpeg and webp
  outputCompression?: number;
  // Response format for models that can return URLs
  responseFormat?: 'url' | 'b64_json';
  // The number of partial images to stream for progress
  streamCount?: number;
  // Seed for reproducibility
  seed?: number;
  // Unique identifier for the user
  userIdentifier?: string;
}

/**
 * Request for generating images from text prompts.
 */
export interface ImageGenerationRequest extends ImageOutputOptions {
  // Style preference, for models that have styles
  style?: 'vivid' | 'natural';
  // Content moderation strictness
  moderation?: 'auto' | 'low';
}

/**
 * Request for editing existing images with text prompts.
 */
export interface ImageEditRequest extends ImageOutputOptions {
  // Source image to edit
  image: Resource;
  // More images to combine with or take reference from
  references?: Resource[];
  // Optional mask indicating the edit region of the source image
  mask?: Resource;
  // How closely to preserve details of the input images
  inputFidelity?: 'low' | 'high';
}

/**
 * Response from image generation/editing operations.
 */
export interface ImageGenerationResponse extends BaseResponse {
  // Generated images
  images: GeneratedImage[];
}

/**
 * Streaming chunk for image generation progress.
 */
export interface ImageGenerationChunk extends BaseChunk {
  // Progress percentage (0-1)
  progress?: number;
  // Whether generation is complete
  done?: boolean;
  // Partial or final image
  image?: GeneratedImage;
}

/**
 * Request for transcribing audio to text.
 */
export interface TranscriptionRequest extends BaseRequest {
  // Audio data to transcribe
  audio: Resource;
  // Source language code (e.g., "en")
  language?: string;
  // Optional prompt to guide transcription
  prompt?: string;
  // Sampling temperature
  temperature?: number;
  // Output format; diarized_json labels each segment with its speaker
  responseFormat?: 'json' | 'text' | 'srt' | 'vtt' | 'verbose_json' | 'diarized_json';
  // Timestamp granularity
  timestampGranularities?: Array<'word' | 'segment'>;
  // Reference clips of known speakers, for diarization
  knownSpeakers?: Array<{ name: string; audio: Resource }>;
}

/**
 * A timed span of a transcription.
 */
export interface TranscriptionSegment {
  id: string;
  // Start time in seconds
  start: number;
  // End time in seconds
  end: number;
  text: string;
  // Speaker label, when diarized
  speaker?: string;
}

/**
 * Response from audio transcription.
 */
export interface TranscriptionResponse extends BaseResponse {
  // Transcribed text
  text: string;
  // Timed segments, when the format provides them
  segments?: TranscriptionSegment[];
}

/**
 * Streaming chunk for transcription progress.
 */
export interface TranscriptionChunk extends BaseChunk {
  // Transcribed text chunk delta
  delta?: string;
  // The full text transcribed
  text?: string;
  // A completed segment
  segment?: TranscriptionSegment;
  // Status message
  status?: string;
}

/**
 * Audio heard while it is spoken (`LiveTranscriptionRequest.audio`): raw 16-bit little-endian PCM, one channel, at
 * `sampleRate`, in chunks of any size as they are recorded. A provider that needs another rate gets it resampled.
 */
export interface LiveAudio {
  // The PCM chunks, in order; the transcription ends when they end
  chunks: AsyncIterable<Uint8Array>;
  // Samples per second of the chunks (16000, 24000, 48000, …)
  sampleRate: number;
}

/**
 * Request for transcribing audio while it is spoken (`ai.transcribe.live`).
 *
 * A model whose `supportedParameters` has `transcribeLive` hears the audio as it arrives and its text streams back
 * while the person speaks (OpenAI's Realtime transcription). Any other transcription model gets the whole clip, as
 * WAV, once the chunks end: its text streams back after that when it has `transcribeStream`, and comes in one piece
 * otherwise (`transcriptionStreaming` says which).
 */
export interface LiveTranscriptionRequest extends BaseRequest {
  // The audio, as it is recorded
  audio: LiveAudio;
  // Source language code (e.g., "en")
  language?: string;
  // Optional prompt to guide transcription (names, words to expect)
  prompt?: string;
}

/**
 * How a transcription model's text comes back (`transcriptionStreaming`):
 *
 * - `live`: audio streams in while it is spoken and the text streams back (`transcribeLive`)
 * - `text`: a whole clip goes when it ends, and its text streams back (`transcribeStream`)
 * - `none`: a whole clip goes when it ends, and its text comes in one piece
 */
export type TranscriptionStreaming = 'live' | 'text' | 'none';

/**
 * Request for generating speech from text.
 */
export interface SpeechRequest extends BaseRequest{
  // Text to convert to speech
  text: string;
  // Instructions for speech style/tone
  instructions?: string;
  // Voice name or custom voice id
  voice?: string;
  // Speech speed multiplier (0.25 - 4.0)
  speed?: number;
  // Audio format
  responseFormat?: AudioFormat;
}

/**
 * Response from speech synthesis.
 */
export interface SpeechResponse extends BaseResponse {
  // Generated audio data
  audio: ReadableStream<any>;
  // Audio format
  responseFormat?: AudioFormat;
}

/**
 * An image to embed. `image` is a Resource as in chat: an http(s), data or
 * file URL, bytes, a Blob, or a stream. `mimeType` names the type of bytes
 * that carry none (default `image/png`).
 */
export interface EmbeddingImage {
  image: Resource;
  mimeType?: string;
}

/**
 * What an embedding is for: `document` (what is stored and searched) or
 * `query` (what is searched for). Retrieval models embed the two
 * differently: a native task type where the API has one (Gemini's
 * `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`), else the model's prefixes
 * (`ModelEmbedding.prefixes`).
 */
export type EmbeddingTask = 'document' | 'query';

/**
 * What an embedding model gives and how it is asked (`ModelInfo.embedding`).
 * Every field is optional: a model that says nothing is asked plainly.
 */
export interface ModelEmbedding {
  /** Numbers in each vector when no `dimensions` is asked for (the model's native size). */
  dimensions?: number;
  /**
   * The sizes `EmbeddingRequest.dimensions` may ask for, on models with the
   * `embeddingDimensions` parameter (Matryoshka models): any size from `min`
   * to `max`, the `recommended` ones keeping the most quality.
   */
  dimensionRange?: { min: number; max: number; recommended?: number[] };
  /**
   * Text the model was trained to read before each input of a task. The
   * provider puts it there when a request names its `task` (and the API has
   * no task type of its own), so callers never match model names.
   *
   * @example { document: 'title: none | text: ', query: 'task: search result | query: ' } // EmbeddingGemma
   */
  prefixes?: Partial<Record<EmbeddingTask, string>>;
}

/**
 * One thing to embed: text, or an image (for models with `imageEmbedding`).
 */
export type EmbeddingInput = string | EmbeddingImage;

/**
 * Request for generating embeddings: one vector per input, in input order.
 * Give `inputs`, or `texts` for text only; not both.
 */
export interface EmbeddingRequest extends BaseRequest {
  // Texts and images to embed
  inputs?: EmbeddingInput[];
  // Texts to embed (text-only shorthand for `inputs`)
  texts?: string[];
  // Output dimensions (if supported by model)
  dimensions?: number;
  // What the inputs are for: the provider applies the model's task type or
  // prefixes (`ModelInfo.embedding.prefixes`); none, the inputs go as given
  task?: EmbeddingTask;
  // Encoding format
  encodingFormat?: 'float' | 'base64';
  // The unique identifier for the user
  userIdentifier?: string;
}

/**
 * Response from embedding generation.
 */
export interface EmbeddingResponse extends BaseResponse {
  // Generated embeddings
  embeddings: Array<{
    embedding: number[];
    index: number;
  }>;
}

/**
 * Request to order documents by how relevant they are to a query.
 */
export interface RerankRequest extends BaseRequest {
  query: string;
  documents: string[];
  // How many of the most relevant documents to return. Default all.
  topN?: number;
}

/**
 * Documents by relevance, most relevant first.
 */
export interface RerankResponse extends BaseResponse {
  results: Array<{
    // Position of the document in the request
    index: number;
    // Relevance to the query, from 0 to 1
    score: number;
  }>;
}

/**
 * A question a decision model answers about the input.
 *
 * - predicate: how likely a condition is true
 * - choice: which one of the choices applies, keyed by value with a
 *   description of when it applies
 * - score: where the input falls on ordered levels, lowest first
 */
export type DecisionQuestion =
  | { type: 'predicate'; instructions: string }
  | { type: 'choice'; instructions: string; choices: Record<string, string> }
  | { type: 'score'; instructions: string; levels: string[] };

/**
 * A decision model's answer to one question. Probabilities run from 0 to 1;
 * a score is the probability-weighted average of the level indices, so it
 * can fall between levels.
 */
export type DecisionAnswer =
  | { type: 'predicate'; probability: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: 'score'; score: number; probabilities: number[]; confidence: number }
  | { type: 'refusal' };

/**
 * Request for typed answers about an input, from a decision model.
 */
export interface DecisionRequest extends BaseRequest {
  // The evidence: text, or a conversation
  input: string | Message[];
  // Questions by name
  questions: Record<string, DecisionQuestion>;
  // Images shared by every question, for decision models with vision
  images?: Resource[];
}

/**
 * Answers to a decision request.
 */
export interface DecisionResponse extends BaseResponse {
  // Answers by question name
  answers: Record<string, DecisionAnswer>;
}

/**
 * Request for analyzing images with vision models.
 */
export interface ImageAnalyzeRequest extends BaseRequest{
  // Analysis prompt/question
  prompt: string;
  // Image URLs or base64 data
  images: string[];
  // Maximum tokens in response
  maxTokens?: number;
  // Sampling temperature
  temperature?: number;
}

/**
 * Where a batch is in its run.
 */
export type BatchStatus = 'validating' | 'in_progress' | 'finalizing' | 'completed' | 'failed' | 'expired' | 'cancelling' | 'cancelled';

/**
 * A batch of chat requests running at a provider: cheaper than running
 * them one by one, with results within about a day.
 */
export interface BatchJob {
  id: string;
  // Provider running the batch
  provider: string;
  // Model every request runs on
  model: string;
  status: BatchStatus;
  // How many requests there are, and how many finished or failed so far
  counts?: { total: number; completed: number; failed: number };
  // Why the batch failed, when it did
  error?: string;
  // Dollars billed so far, where the provider reports it for the batch
  cost?: number;
  // One per request, in request order, once the batch completes
  results?: BatchResult[];
}

/**
 * The outcome of one request in a batch.
 */
export interface BatchResult {
  response?: Response;
  error?: string;
}

// ============================================================================
// Model Handler
// ============================================================================

/**
 * Model-specific handler that overrides default provider behavior.
 * Use handlers to provide custom implementations for specific models that differ
 * from the provider's standard API (e.g., special Replicate models).
 *
 * @template TContext - Context type passed to handler methods
 * @template TProvider - Provider name type
 *
 * @example
 * ```typescript
 * const handler: ModelHandler = {
 *   provider: 'replicate',
 *   modelId: 'stability-ai/sdxl',
 *   imageGenerate: {
 *     get: async (request, ctx) => {
 *       // Custom implementation for this specific model
 *       return customImageGeneration(request, ctx);
 *     }
 *   }
 * };
 * ```
 */
export interface ModelHandler<TContext extends AIContextAny = AIContextAny> {
  models: string[];

  chat?: {
    get?: <TRuntimeContext extends TContext>(request: Request, ctx: TRuntimeContext) => Promise<Response>;
    stream?: <TRuntimeContext extends TContext>(request: Request, ctx: TRuntimeContext) => AsyncIterable<Chunk>;
  };

  imageGenerate?: {
    get?: <TRuntimeContext extends TContext>(request: ImageGenerationRequest, ctx: TRuntimeContext) => Promise<ImageGenerationResponse>;
    stream?: <TRuntimeContext extends TContext>(request: ImageGenerationRequest, ctx: TRuntimeContext) => AsyncIterable<ImageGenerationChunk>;
  };

  imageEdit?: {
    get?: <TRuntimeContext extends TContext>(request: ImageEditRequest, ctx: TRuntimeContext) => Promise<ImageGenerationResponse>;
    stream?: <TRuntimeContext extends TContext>(request: ImageEditRequest, ctx: TRuntimeContext) => AsyncIterable<ImageGenerationChunk>;
  };

  imageAnalyze?: {
    get?: <TRuntimeContext extends TContext>(request: ImageAnalyzeRequest, ctx: TRuntimeContext) => Promise<Response>;
    stream?: <TRuntimeContext extends TContext>(request: ImageAnalyzeRequest, ctx: TRuntimeContext) => AsyncIterable<Chunk>;
  };

  transcribe?: {
    get?: <TRuntimeContext extends TContext>(request: TranscriptionRequest, ctx: TRuntimeContext) => Promise<TranscriptionResponse>;
    stream?: <TRuntimeContext extends TContext>(request: TranscriptionRequest, ctx: TRuntimeContext) => AsyncIterable<TranscriptionChunk>;
  };

  speech?: {
    get?: <TRuntimeContext extends TContext>(request: SpeechRequest, ctx: TRuntimeContext) => Promise<SpeechResponse>;
  };

  embed?: {
    get?: <TRuntimeContext extends TContext>(request: EmbeddingRequest, ctx: TRuntimeContext) => Promise<EmbeddingResponse>;
  };

  rerank?: {
    get?: <TRuntimeContext extends TContext>(request: RerankRequest, ctx: TRuntimeContext) => Promise<RerankResponse>;
  };

  decide?: {
    get?: <TRuntimeContext extends TContext>(request: DecisionRequest, ctx: TRuntimeContext) => Promise<DecisionResponse>;
  };
}

/**
 * Model handler for AIBaseTypes instance
 */
export type ModelHandlerFor<T extends AIBaseTypes> = ModelHandler<AIContext<T>>;

/**
 * Model transformer response type - omits model and usage fields.
 */
export type ModelTransformerResponse<T> = Omit<T, 'model' | 'usage'>;

/**
 * Model transformer for providers with inconsistent request/response shapes.
 * Transforms standard requests/responses to/from provider-specific formats.
 * Useful for adapting providers like Replicate that have model-specific APIs.
 *
 * @template TRequest - A specific type for transformed requests if any
 * @template TResponse - A specific type for transformed responses if any
 * @template TChunk - A specific type for transformed streaming chunks if any
 */
export interface ModelTransformer<
  TRequest = object,
  TResponse = object,
  TChunk = object,
> {
  chat?: {
    convertRequest?: (request: Request, ctx: AIContextAny) => Promise<TRequest>;
    parseResponse?: (response: TResponse, ctx: AIContextAny) => Promise<ModelTransformerResponse<Response>>;
    parseChunk?: (chunk: TChunk, ctx: AIContextAny) => Promise<Chunk>;
  };

  imageGenerate?: {
    convertRequest?: (request: ImageGenerationRequest, ctx: AIContextAny) => Promise<TRequest>;
    parseResponse?: (response: TResponse, ctx: AIContextAny) => Promise<ModelTransformerResponse<ImageGenerationResponse>>;
    parseChunk?: (chunk: TChunk, ctx: AIContextAny) => Promise<ImageGenerationChunk>;
  };

  imageEdit?: {
    convertRequest?: (request: ImageEditRequest, ctx: AIContextAny) => Promise<TRequest>;
    parseResponse?: (response: TResponse, ctx: AIContextAny) => Promise<ModelTransformerResponse<ImageGenerationResponse>>;
    parseChunk?: (chunk: TChunk, ctx: AIContextAny) => Promise<ImageGenerationChunk>;
  };

  imageAnalyze?: {
    convertRequest?: (request: ImageAnalyzeRequest, ctx: AIContextAny) => Promise<TRequest>;
    parseResponse?: (response: TResponse, ctx: AIContextAny) => Promise<ModelTransformerResponse<Response>>;
    parseChunk?: (chunk: TChunk, ctx: AIContextAny) => Promise<Chunk>;
  };

  transcribe?: {
    convertRequest?: (request: TranscriptionRequest, ctx: AIContextAny) => Promise<TRequest>;
    parseResponse?: (response: TResponse, ctx: AIContextAny) => Promise<ModelTransformerResponse<TranscriptionResponse>>;
    parseChunk?: (chunk: TChunk, ctx: AIContextAny) => Promise<TranscriptionChunk>;
  };

  speech?: {
    convertRequest?: (request: SpeechRequest, ctx: AIContextAny) => Promise<TRequest>;
    parseResponse?: (response: TResponse, ctx: AIContextAny) => Promise<ModelTransformerResponse<SpeechResponse>>;
  };

  embed?: {
    convertRequest?: (request: EmbeddingRequest, ctx: AIContextAny) => Promise<TRequest>;
    parseResponse?: (response: TResponse, ctx: AIContextAny) => Promise<ModelTransformerResponse<EmbeddingResponse>>;
  };
}

// ============================================================================
// Model Source Interface
// ============================================================================

/**
 * External source of model information.
 * Model sources fetch model metadata from external registries (e.g., OpenRouter)
 * to enrich provider model information with pricing, capabilities, and metrics.
 *
 * @example
 * ```typescript
 * const openRouterSource: ModelSource = {
 *   name: 'openrouter',
 *   fetchModels: async () => {
 *     const response = await fetch('https://openrouter.ai/api/v1/models');
 *     return parseModels(response);
 *   }
 * };
 * ```
 */
export interface ModelSource {
  // Identifier for this model source
  name: string;
  // Fetch models from this source
  fetchModels(config?: Record<string, unknown>): Promise<ModelInfo[]>;
}

// ============================================================================
// Provider Interface
// ============================================================================

/**
 * AI provider implementation interface.
 * Providers implement the actual communication with AI services (OpenAI, Anthropic, etc.).
 * They expose methods for different capabilities (chat, images, speech, etc.).
 *
 * Every optional member is `T | undefined`: a capability a provider does not
 * offer may be left out or set to `undefined` (a subclass switching off an
 * inherited capability does the latter), so a provider class is a `Provider`
 * as it stands under `exactOptionalPropertyTypes` too. Callers test a
 * capability with `provider.x?.(…)` / `provider.x !== undefined`.
 *
 * @template TConfig - Provider-specific configuration type
 *
 * @example
 * ```typescript
 * const openai: Provider<OpenAIConfig> = {
 *   name: 'openai',
 *   config: { apiKey: process.env.OPENAI_API_KEY },
 *
 *   async listModels() {
 *     // Fetch available models from OpenAI
 *     return [...];
 *   },
 *
 *   async checkHealth() {
 *     // Verify API is accessible
 *     return true;
 *   },
 *
 *   createExecutor() {
 *     // Return chat completion function
 *     return async (request, ctx, metadata) => {
 *       // Make API call
 *       return response;
 *     };
 *   },
 *
 *   // ... other methods
 * };
 * ```
 */
export interface Provider<TConfig = any> {
  // Provider identifier
  name: string;
  // Provider configuration
  config: TConfig;
  // Provider priority for model selection, 0=highest priority, default priority=10
  priority?: number | undefined;
  // Default metadata for all requests to this provider
  defaultMetadata?: Partial<AIBaseMetadata<any>> | undefined;
  /**
   * Why a model can't be called through this provider with zero data
   * retention, or undefined when it can (see `zdrRefusal`). A provider
   * without it is never called when a call requires zero data retention.
   */
  zdrRefusal?: ((model: ModelInfo, config?: TConfig) => string | undefined) | undefined;
  /**
   * Whether this provider's config requires zero data retention for every
   * call to it (`privacy.requireZDR`, or OpenRouter's
   * `defaultParams.providers.zdr`).
   */
  requiresZDR?: ((config?: TConfig) => boolean) | undefined;

  // List models available from this provider
  listModels?: ((config?: TConfig) => Promise<ModelInfo[]>) | undefined;
  // Health check for provider availability
  checkHealth(config?: TConfig): Promise<boolean>;

  createExecutor?: ((
    config?: TConfig
  ) => Executor<AIContextAny, AIMetadataAny>) | undefined;

  createStreamer?: ((
    config?: TConfig
  ) => Streamer<AIContextAny, AIMetadataAny>) | undefined;

  generateImage?: ((
    request: ImageGenerationRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<ImageGenerationResponse>) | undefined;

  generateImageStream?: ((
    request: ImageGenerationRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => AsyncIterable<ImageGenerationChunk>) | undefined;

  editImage?: ((
    request: ImageEditRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<ImageGenerationResponse>) | undefined;

  editImageStream?: ((
    request: ImageEditRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => AsyncIterable<ImageGenerationChunk>) | undefined;

  transcribe?: ((
    request: TranscriptionRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<TranscriptionResponse>) | undefined;

  transcribeStream?: ((
    request: TranscriptionRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => AsyncIterable<TranscriptionChunk>) | undefined;

  /**
   * Transcribe audio while it is spoken: the request's PCM chunks go to the provider as they arrive, and the text
   * comes back as it is heard (`delta` chunks; a `segment` per finished stretch of speech), ending with one chunk of
   * the whole `text` and the call's `usage`. Called only for models with `transcribeLive` (`ai.transcribe.live`
   * sends the others the whole clip).
   */
  transcribeLive?: ((
    request: LiveTranscriptionRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => AsyncIterable<TranscriptionChunk>) | undefined;

  speech?: ((
    request: SpeechRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<SpeechResponse>) | undefined;

  embed?: ((
    request: EmbeddingRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<EmbeddingResponse>) | undefined;

  rerank?: ((
    request: RerankRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<RerankResponse>) | undefined;

  decide?: ((
    request: DecisionRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<DecisionResponse>) | undefined;

  analyzeImage?: ((
    request: ImageAnalyzeRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<Response>) | undefined;

  analyzeImageStream?: ((
    request: ImageAnalyzeRequest,
    ctx: AIContextAny,
    config?: TConfig
  ) => AsyncIterable<Chunk>) | undefined;

  submitBatch?: ((
    requests: Request[],
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<BatchJob>) | undefined;

  getBatch?: ((
    job: BatchJob,
    ctx: AIContextAny,
    config?: TConfig
  ) => Promise<BatchJob>) | undefined;
}

// ============================================================================
// AI Configuration
// ============================================================================

/**
 * Lifecycle hooks for AI operations.
 * Hooks allow you to intercept and modify AI operations at key points:
 * - Model selection
 * - Before/after requests
 * - Error handling
 *
 * @template T - AIBaseTypes container
 *
 * @example
 * ```typescript
 * const hooks: AIHooks<MyAITypes> = {
 *   beforeRequest: async (ctx, selected, tokens, cost) => {
 *     console.log(`Using ${selected.model.id}, estimated ${tokens} tokens, cost ${cost}`);
 *
 *     // Check budget
 *     if (ctx.user.budget < estimatedCost) {
 *       throw new Error('Insufficient budget');
 *     }
 *   },
 *
 *   afterRequest: async (ctx, selected, usage, cost) => {
 *     // Track usage in database
 *     await db.logUsage(ctx.user.id, usage, cost);
 *   },
 *
 *   onError: (type, message, error, ctx) => {
 *     logger.error(`AI Error [${type}]: ${message}`, error);
 *   }
 * };
 * ```
 */
export interface AIHooks<T extends AIBaseTypes> {
  /**
   * Called before model selection, allows modifying metadata.
   * Use this to dynamically adjust model selection criteria based on context.
   */
  beforeModelSelection?: (
    ctx: AIContext<T>,
    request: BaseRequest,
    metadata: AIMetadata<T>
  ) => Promise<AIMetadata<T>> | AIMetadata<T>;

  /**
   * Called after model selection, can override the selected model or config.
   * Return a modified SelectedModel to change the selection, or void to accept it.
   */
  onModelSelected?: (
    ctx: AIContext<T>,
    request: BaseRequest,
    selected: SelectedModelFor<T>
  ) => Promise<SelectedModelFor<T> | void> | SelectedModelFor<T> | void;

  /**
   * Called when the chosen model is unavailable and the request goes to another one (`fallbackModels`, or the next
   * best by selection). `onModelSelected` and `beforeRequest` then run for the new model.
   */
  onModelFallback?: (
    ctx: AIContext<T>,
    request: BaseRequest,
    unavailable: SelectedModelFor<T>,
    next: SelectedModelFor<T>,
    error: Error
  ) => Promise<void> | void;

  /**
   * Called before making the API request.
   * Use this for budget checks, rate limiting, or logging.
   * Throw an error to cancel the request.
   */
  beforeRequest?: (
    ctx: AIContext<T>,
    request: BaseRequest,
    selected: SelectedModelFor<T>,
    estimatedUsage: Usage,
    estimatedCost: number
  ) => Promise<void> | void;

  /**
   * Called after successful request completion.
   * Use this to track usage, update budgets, or log metrics.
   */
  afterRequest?: (
    ctx: AIContext<T>,
    request: BaseRequest,
    response: BaseResponse,
    responseComplete: boolean,
    selected: SelectedModelFor<T>,
    usage: Usage,
    cost: number
  ) => Promise<void> | void;

  /**
   * Called once when a batch is first seen completed (`ai.batch.get` or
   * `wait`), with its total usage and cost. Batches don't run afterRequest:
   * a completed batch read back later no longer has its requests.
   */
  afterBatch?: (
    ctx: AIContext<T>,
    job: BatchJob,
    usage: Usage,
    cost: number
  ) => Promise<void> | void;

  /**
   * Called when an error occurs in any AI operation.
   * Use this for centralized error logging and monitoring.
   */
  onError?: (
    errorType: string,
    message: string,
    error?: Error,
    ctx?: AIContext<T> | AIContextRequired<T>,
    request?: BaseRequest,
  ) => void;
}

/**
 * Configuration for creating an AI instance.
 * Defines providers, context, metadata, and model management settings.
 *
 * @template TContext - Custom context type
 * @template TMetadata - Custom metadata type
 * @template TProviders - Available providers
 *
 * @example
 * ```typescript
 * const config: AIConfig<AppContext, AppMetadata, typeof providers> = {
 *   // Context management
 *   defaultContext: {
 *     apiVersion: 'v1'
 *   },
 *   providedContext: async (ctx) => ({
 *     user: await getUser(ctx.userId),
 *     db: database
 *   }),
 *
 *   // Providers
 *   providers: { openai, anthropic },
 *
 *   // Model configuration
 *   models: customModels,
 *   modelOverrides: [
 *     {
 *       modelPattern: /gpt-4/,
 *       overrides: { pricing: customPricing }
 *     }
 *   ],
 *
 *   // Model sources
 *   modelSources: [openRouterSource],
 *
 *   // Selection profiles
 *   defaultWeights: { cost: 0.6, speed: 0.4 },
 *   profiles: {
 *     costPriority: { cost: 0.9, speed: 0.1 },
 *     performance: { cost: 0.1, speed: 0.5, accuracy: 0.4 }
 *   }
 * };
 * ```
 */
export interface AIConfig<
  TContext extends AIContextUser,
  TMetadata extends AIMetadataUser,
  TProviders extends Providers
> {
  // Default context values (always available)
  defaultContext?: StrictPartial<TContext>;
  // Async context provider (e.g., fetch from database)
  providedContext?: (ctx: StrictPartial<TContext>) => Promise<StrictPartial<TContext>>;
  
  // Default metadata values
  defaultMetadata?: StrictPartial<Omit<TMetadata, keyof AIMetadataAny> & AIBaseMetadata<TProviders>>;
  // Async metadata provider
  providedMetadata?: (metadata: StrictPartial<Omit<TMetadata, keyof AIMetadataAny> & AIBaseMetadata<TProviders>>) => Promise<StrictPartial<TMetadata> & AIBaseMetadata<TProviders>>;

  // Provider instances
  providers: TProviders;

  // Custom model registrations
  models?: ModelInfo[];
  // Model property overrides
  modelOverrides?: ModelOverride[];
  // Model-specific handlers
  modelHandlers?: ModelHandler<AIContextFor<TContext, TMetadata, TProviders>>[];
  // External model sources
  modelSources?: ModelSource[];

  // Default scoring weights for model selection
  defaultWeights?: ModelSelectionWeights;
  // Named weight profiles for model selection
  weightProfiles?: Record<string, ModelSelectionWeights>;

  tokens?: {
    textDivisor?: number;        // Default: 4
    textBase64Divisor?: number;  // Default: 3
    textFallback?: number;       // Default: 1000
    textMax?: number;            // Default: none
    imageDivisor?: number;       // Default: 1125
    imageBase64Divisor?: number; // Default: 1500
    imageFallback?: number;      // Default: 1360
    imageMax?: number;           // Default: 1360
    fileDivisor?: number;        // Default: 3
    fileBase64Divisor?: number;  // Default: 4
    fileFallback?: number;       // Default: 1000
    fileMax?: number;            // Default: none
    audioDivisor?: number;       // Default: 3
    audioBase64Divisor?: number; // Default: 4
    audioFallback?: number;      // Default: 200 (per minute)
    audioMax?: number;           // Default: none
    videoDivisor?: number;       // Default: 600
    videoBase64Divisor?: number; // Default: 800
    videoFallback?: number;      // Default: 15000 (about a minute)
    videoMax?: number;           // Default: none
  };

  // Default cost for unknown models (per 1M tokens)
  defaultCostPerMillionTokens?: number;

  // The estimate (in dollars) a call gets when its model isn't free but its estimate came to $0, so a budget can
  // still hold and refuse it (default `DEFAULT_FALLBACK_ESTIMATE`, $0.01). See `AI.guardEstimate`.
  fallbackEstimate?: number;

  /**
   * Always send an output token limit. Some providers cap a reply at a small default of their own when the request
   * has no `maxTokens`, which cuts answers short. `true` sends the chosen model's `maxOutputTokens`; a number sends
   * that, or the model's limit when lower. Either is lowered when the prompt leaves less room in the context window.
   * A request's own `maxTokens` wins, and nothing is sent when the model's limit isn't known (with `true`) or the
   * model doesn't take one. Default off: some providers hold the whole limit against rate limits or credit until the
   * reply ends, so use a number there.
   */
  maxOutputTokens?: boolean | number;
}

/**
 * Extract AIConfig type from AIBaseTypes
 */
export type AIConfigOf<T extends AIBaseTypes> = AIConfig<T['Context'], T['Metadata'], AIProviders<T>>;

// ============================================================================
// Library Stats
// ============================================================================

/**
 * Runtime statistics about the AI instance.
 * Provides insights into model usage and performance.
 */
export interface LibraryStats {
  // Total number of registered models
  totalModels: number;
  // Model count by provider
  modelsByProvider: Record<string, number>;
  // Total requests made
  totalRequests: number;
  // Successfully completed requests
  successfulRequests: number;
  // Failed requests
  failedRequests: number;
  // Average cost per request
  averageCost: number;
  // Average latency in milliseconds
  averageLatency: number;
}
