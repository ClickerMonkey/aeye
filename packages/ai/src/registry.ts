/**
 * Model Registry
 *
 * Centralized model management with provider ordering and adapter registration.
 * Provider order ensures deterministic model resolution: first provider to return a model ID wins.
 */

import { getModel, LENIENT, rulesFamily, rulesFor, sideProfiles, type Profile, type ProfileFamily } from '@aeye/core';
import { applyModelOverride, mergeData } from './common.js';
import { detectTier, isDeprecated } from './modelDetection.js';
import type {
  AIBaseMetadata,
  ModelCapability,
  ModelHandler,
  ModelInfo,
  ModelOverride,
  ModelSelectionWeights,
  ModelSource,
  Provider,
  Providers,
  ScoredModel,
  SelectedModel
} from './types.js';

// ============================================================================
// Strict-format resolution
// ============================================================================

/**
 * The strict schema family a model's data names, or `undefined` when it has
 * none: its `schema` rules (their base chain), else `strictFormat`
 * (`'none'` → none). Read from the model's data only, never from its
 * provider name or id.
 */
export function resolveStrictFormat(model: {
  id: string;
  provider: string;
  strictFormat?: ProfileFamily | 'none';
  schema?: ModelInfo['schema'];
}): ProfileFamily | undefined {
  if (!model.schema && (!model.strictFormat || model.strictFormat === 'none')) return undefined;
  const rules = rulesFor(model);
  const family = rulesFamily(rules);
  return family === LENIENT.family ? undefined : family;
}

// ============================================================================
// Generic Constraint Helpers
// ============================================================================

/**
 * Recursively checks if a model value satisfies min/max constraints.
 * Returns true if the value is acceptable, false otherwise.
 * 
 * For primitive values (number, string, boolean), compares directly.
 * For objects, recursively checks all properties that exist in both min/max and modelValue.
 */
function satisfiesConstraint<T>(
  modelValue: T | undefined,
  min: T | undefined,
  max: T | undefined
): boolean {
  // If no constraints, always satisfied
  if (min === undefined && max === undefined) {
    return true;
  }
  
  // If model doesn't have the value but constraints exist, it's not satisfied
  if (modelValue === undefined) {
    return false;
  }
  
  // Handle primitive types (numbers)
  if (typeof modelValue === 'number') {
    const minNum = min as number | undefined;
    const maxNum = max as number | undefined;
    
    if (minNum !== undefined && modelValue < minNum) {
      return false;
    }
    if (maxNum !== undefined && modelValue > maxNum) {
      return false;
    }
    return true;
  }
  
  // Handle objects recursively
  if (typeof modelValue === 'object' && modelValue !== null) {
    const minObj = min as any;
    const maxObj = max as any;
    
    // Check all properties that exist in constraints
    const propsToCheck = new Set<string>();
    if (minObj && typeof minObj === 'object') {
      Object.keys(minObj).forEach(key => propsToCheck.add(key));
    }
    if (maxObj && typeof maxObj === 'object') {
      Object.keys(maxObj).forEach(key => propsToCheck.add(key));
    }
    
    for (const key of propsToCheck) {
      const modelProp = (modelValue as any)[key];
      const minProp = minObj?.[key];
      const maxProp = maxObj?.[key];
      
      if (!satisfiesConstraint(modelProp, minProp, maxProp)) {
        return false;
      }
    }
    return true;
  }
  
  // For other types, just check existence
  return true;
}

/**
 * Recursively updates min/max range values based on a model value.
 * Updates min to the minimum and max to the maximum across all models.
 * Returns the updated min and max.
 */
function calculateRange<T>(
  modelValue: T | undefined,
  currentMin: T | undefined,
  currentMax: T | undefined
): { min: T | undefined; max: T | undefined } {
  // If model doesn't have the value, return current range
  if (modelValue === undefined) {
    return { min: currentMin, max: currentMax };
  }
  
  // Handle primitive types (numbers)
  if (typeof modelValue === 'number') {
    const minNum = currentMin as number | undefined;
    const maxNum = currentMax as number | undefined;
    
    return {
      min: (minNum === undefined ? modelValue : Math.min(minNum, modelValue)) as T,
      max: (maxNum === undefined ? modelValue : Math.max(maxNum, modelValue)) as T
    };
  }
  
  // Handle objects recursively
  if (typeof modelValue === 'object' && modelValue !== null) {
    const minObj = (currentMin ?? {}) as any;
    const maxObj = (currentMax ?? {}) as any;
    const resultMin: any = { ...minObj };
    const resultMax: any = { ...maxObj };
    
    // Process all properties in modelValue
    for (const key in modelValue) {
      const modelProp = (modelValue as any)[key];
      const { min: newMin, max: newMax } = calculateRange(
        modelProp,
        minObj[key],
        maxObj[key]
      );
      
      if (newMin !== undefined) {
        resultMin[key] = newMin;
      }
      if (newMax !== undefined) {
        resultMax[key] = newMax;
      }
    }
    
    return {
      min: (Object.keys(resultMin).length > 0 ? resultMin : undefined) as T | undefined,
      max: (Object.keys(resultMax).length > 0 ? resultMax : undefined) as T | undefined
    };
  }
  
  // For other types, just return the value
  return { min: modelValue, max: modelValue };
}

/**
 * Recursively calculates a normalized score based on how close modelValue is to target.
 * Returns a score between 0 and 1, where 1 is closest to target.
 * 
 * For primitive values, normalizes distance between min and max.
 * For objects, calculates the average score across all defined numeric properties.
 * Returns undefined if target is not specified or if no valid scores can be calculated.
 */
function calculateScore<T>(
  modelValue: T | undefined,
  target: T | undefined,
  min: T | undefined,
  max: T | undefined
): number | undefined {
  // If no target or no model value, can't calculate score
  if (target === undefined || modelValue === undefined) {
    return undefined;
  }
  
  // Handle primitive types (numbers)
  if (typeof modelValue === 'number' && typeof target === 'number') {
    const minNum = min as number | undefined;
    const maxNum = max as number | undefined;
    
    // Need both min and max to normalize
    if (minNum === undefined || maxNum === undefined) {
      return undefined;
    }
    
    // If min and max are the same, perfect score if value matches
    const range = maxNum - minNum;
    if (range === 0) {
      return modelValue === target ? 1 : 0;
    }
    
    // Calculate normalized distance from target
    const distance = Math.abs(target - modelValue);
    const normalizedDistance = distance / range;
    
    // Score is 1 - normalizedDistance, clamped to [0, 1]
    return Math.max(0, Math.min(1, 1 - normalizedDistance));
  }
  
  // Handle objects recursively
  if (typeof modelValue === 'object' && modelValue !== null && typeof target === 'object' && target !== null) {
    const targetObj = target as any;
    const minObj = min as any;
    const maxObj = max as any;
    
    const scores: number[] = [];
    
    // Calculate scores for all properties in target
    for (const key in targetObj) {
      const modelProp = (modelValue as any)[key];
      const targetProp = targetObj[key];
      const minProp = minObj?.[key];
      const maxProp = maxObj?.[key];
      
      const score = calculateScore(modelProp, targetProp, minProp, maxProp);
      if (score !== undefined) {
        scores.push(score);
      }
    }
    
    // Return average of all defined scores
    if (scores.length === 0) {
      return undefined;
    }
    
    return scores.reduce((sum, score) => sum + score, 0) / scores.length;
  }
  
  // For other types, can't calculate meaningful score
  return undefined;
}

type ModelApplicability = { 
  matchedRequired: ModelCapability[]; 
  matchedOptional: ModelCapability[]; 
  missingRequired: ModelCapability[]
};

// ============================================================================
// Provider Capability Detection
// ============================================================================

/**
 * Determines which capabilities a provider supports based on its defined methods.
 * Treats streaming and non-streaming methods as equivalent for capability detection.
 *
 * This is useful for:
 * - Filtering providers during model selection
 * - Validating provider compatibility before requests
 * - Displaying provider capabilities in UI
 *
 * @param provider - The provider to inspect
 * @returns Set of capabilities the provider supports
 *
 * @example Basic usage
 * ```typescript
 * import { OpenAIProvider } from '@aeye/openai';
 * import { getProviderCapabilities } from '@aeye/ai';
 *
 * const openai = new OpenAIProvider({ apiKey: '...' });
 * const caps = getProviderCapabilities(openai);
 * console.log(caps);
 * // Set(['chat', 'streaming', 'image', 'audio', 'hearing', 'embedding'])
 * ```
 *
 * @example Checking specific capability
 * ```typescript
 * const openrouter = new OpenRouterProvider({ apiKey: '...' });
 * const caps = getProviderCapabilities(openrouter);
 *
 * if (caps.has('image')) {
 *   console.log('Provider supports image generation');
 * } else {
 *   console.log('Provider does not support image generation');
 * }
 * // Output: "Provider does not support image generation"
 * ```
 *
 * @example Filtering providers by capability
 * ```typescript
 * const providers = { openai, openrouter, anthropic };
 * const imageProviders = Object.entries(providers)
 *   .filter(([name, provider]) => getProviderCapabilities(provider).has('image'))
 *   .map(([name]) => name);
 * console.log(imageProviders); // ['openai']
 * ```
 */
export function getProviderCapabilities(provider: Provider): Set<ModelCapability> {
  const capabilities = new Set<ModelCapability>();

  // chat - Basic text completion
  if (provider.createExecutor !== undefined || provider.createStreamer !== undefined) {
    capabilities.add('chat');
  }

  // streaming - Real-time response streaming
  if (provider.createStreamer !== undefined) {
    capabilities.add('streaming');
  }

  // image - Image generation (DALL-E, Stable Diffusion, etc.)
  // Either method counts as supporting the capability
  if (provider.generateImage !== undefined || provider.generateImageStream !== undefined) {
    capabilities.add('image');
  }
  if (provider.editImage !== undefined || provider.editImageStream !== undefined) {
    capabilities.add('image');
  }

  // vision - Image understanding/analysis
  // Note: vision is a model capability, not a provider method
  // Vision is handled through chat messages with image content
  // It cannot be detected from provider methods alone
  capabilities.add('vision');

  // files, videoInput - Like vision, carried by chat messages
  capabilities.add('files');
  capabilities.add('videoInput');

  // audio - Text-to-speech synthesis
  if (provider.speech !== undefined) {
    capabilities.add('audio');
  }

  // hearing - Speech-to-text transcription
  if (provider.transcribe !== undefined || provider.transcribeStream !== undefined || provider.transcribeLive !== undefined) {
    capabilities.add('hearing');
  }

  // embedding - Text embeddings for semantic search; whether a model also
  // embeds images (in a space shared with text or not) is a model capability
  if (provider.embed !== undefined) {
    capabilities.add('embedding');
    capabilities.add('imageEmbedding');
    capabilities.add('crossModalEmbedding');
  }

  // rerank - Ordering documents by relevance
  if (provider.rerank !== undefined) {
    capabilities.add('rerank');
  }

  // decision - Typed answers about an input
  if (provider.decide !== undefined) {
    capabilities.add('decision');
  }

  // tools - Function/tool calling
  // Note: This is typically a model capability, not detected from provider methods
  // Function calling is handled through createExecutor with tools parameter
  capabilities.add('tools');

  // json - JSON output mode
  // Note: This is a model capability, not a provider method
  capabilities.add('json');

  // structured - Structured output with schemas
  // Note: This is a model capability, not a provider method
  capabilities.add('structured');

  // reasoning - Extended reasoning (like OpenAI o1)
  // Note: This is a model capability, not a provider method
  capabilities.add('reasoning');

  // zdr - Zero data retention
  // Note: This is a privacy/compliance feature, not detected from provider methods
  capabilities.add('zdr');

  return capabilities;
}

// ============================================================================
// Model Registry
// ============================================================================

export class ModelRegistry<
  TProviders extends Providers,
  TProviderKey extends keyof TProviders & string = keyof TProviders & string,
  TProvider extends TProviders[TProviderKey] = TProviders[TProviderKey]
> {

  // Each model under its own provider-qualified key, "provider/model" (never another provider's)
  private models: Map<string, ModelInfo<TProviderKey>> = new Map();
  // The qualified keys of the models with each bare id
  private byId: Map<string, Set<string>> = new Map();
  private modelHandlers: Map<string, ModelHandler> = new Map();
  private providers: Map<TProviderKey, TProvider> = new Map();
  private providerCapabilities: Map<TProviderKey, Set<ModelCapability>> = new Map();
  private modelSources: ModelSource[] = [];
  private modelOverrides: ModelOverride[];
  private defaultCostPerMillionTokens: number;
  private defaultWeights?: ModelSelectionWeights;
  private weightProfiles: Record<string, ModelSelectionWeights>;

  constructor(
    providers: TProviders,
    modelOverrides: ModelOverride[] = [],
    defaultCostPerMillionTokens: number = 5.0,
    modelSources: ModelSource[] = [],
    defaultWeights?: ModelSelectionWeights,
    weightProfiles: Record<string, ModelSelectionWeights> = {}
  ) {
    // Store providers
    this.providers = new Map(Object.entries(providers)) as Map<TProviderKey, TProvider>;

    // Pre-compute provider capabilities for efficient lookup during selection
    for (const [providerName, provider] of this.providers.entries()) {
      const capabilities = getProviderCapabilities(provider);
      this.providerCapabilities.set(providerName, capabilities);
    }

    // Set provider order (determines which provider "wins" for duplicate model IDs)
    this.modelOverrides = modelOverrides;
    this.defaultCostPerMillionTokens = defaultCostPerMillionTokens;
    this.modelSources = modelSources;
    this.defaultWeights = defaultWeights;
    this.weightProfiles = weightProfiles;
  }

  /**
   * Add model sources to the registry
   */
  addModelSources(sources: ModelSource[]): void {
    this.modelSources.push(...sources);
  }

  /**
   * Register a model in the registry, under its own provider-qualified key
   * (`provider/model.id`, e.g. "openai/gpt-4" or "openrouter/openai/gpt-4").
   * The same model registered again (same provider and id) is merged.
   * Models of different providers are never merged, even when one's id
   * reads like the other's qualified key (OpenRouter's "google/gemini-x"
   * and the Google provider's "gemini-x").
   */
  registerModel(model: ModelInfo<TProviderKey>): void {
    const processedModel = this.applyOverrides(model);
    const key = `${model.provider}/${model.id}`;
    const existing = this.models.get(key);
    this.models.set(key, existing ? this.mergeModelInfo(existing, processedModel) : processedModel);
    const keys = this.byId.get(model.id) ?? new Set<string>();
    keys.add(key);
    this.byId.set(model.id, keys);
  }

  /**
   * Register multiple models
   */
  registerModels(models: ModelInfo<TProviderKey>[]): void {
    for (const model of models) {
      this.registerModel(model);
    }
  }

  /**
   * Get a model by id: a provider-qualified key ("google/gemini-x" is the
   * Google provider's "gemini-x") or a model's own id ("gemini-x", or
   * OpenRouter's "google/gemini-x"). Of the models it can name, one whose
   * provider is registered wins, by provider priority, then the model the
   * key qualifies, then provider order. The order catalogs were registered
   * in never matters.
   */
  getModel(id: string): ModelInfo<TProviderKey> | undefined {
    const candidates = [...(this.models.has(id) ? [id] : []), ...[...this.byId.get(id) ?? []].filter(key => key !== id)];
    if (candidates.length <= 1) {
      return candidates.length ? this.models.get(candidates[0]) : undefined;
    }
    const order = [...this.providers.keys()] as string[];
    const rank = (key: string): [number, number, number, string] => {
      const model = this.models.get(key)!;
      const provider = this.providers.get(model.provider);
      const index = order.indexOf(model.provider);
      return [provider ? provider.priority ?? 10 : Infinity, key === id ? 0 : 1, index < 0 ? Infinity : index, key];
    };
    const ranked = candidates.map(key => ({ key, rank: rank(key) })).sort((a, b) =>
      a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    );
    return this.models.get(ranked[0].key);
  }

  /**
   * Gets the provider to use for a given model ID
   * 
   * @param id 
   * @returns 
   */
  getProviderFor(id: string): [TProviderKey, TProvider] | [] {
    let priorityProvider: TProvider | undefined = undefined;
    let priorityKey: TProviderKey | undefined = undefined;

    for (const [providerKey, provider] of this.providers.entries()) {
      const providerName = provider.name;
      if (id.startsWith(`${providerName}/`) || id.startsWith(`${providerKey}/`)) {
        return [providerKey, provider];
      }
      const priority = provider.priority ?? 10;
      if (!priorityProvider || priority < (priorityProvider.priority ?? 10)) {
        priorityProvider = provider;
        priorityKey = providerKey;
      }
    }

    return priorityKey && priorityProvider ? [priorityKey, priorityProvider] : [];
  }

  /**
   * List all models
   */
  listModels(): ModelInfo<TProviderKey>[] {
    return Array.from(this.models.values());
  }

  /**
   * List models for which we have providers. Models that run only in
   * batches (`ModelInfo.batchOnly`) are left out unless asked for: they
   * can't serve a live call.
   *
   * @param includeBatchOnly Also list models that run only in batches
   */
  providedModels(includeBatchOnly: boolean = false): ModelInfo<TProviderKey>[] {
    const seen = new Set<string>();
    return this.listModels().filter(model => {
      if (!this.providers.has(model.provider as TProviderKey)) {
        return false;
      }
      if (model.batchOnly && !includeBatchOnly) {
        return false;
      }
      // Create unique key based on provider and model ID
      const uniqueKey = `${model.provider}/${model.id}`;
      if (seen.has(uniqueKey)) {
        return false;
      }
      seen.add(uniqueKey);
      return true;
    });
  }

  /**
   * The batch-only model (`ModelInfo.batchOnly`) a provider lists for
   * batches of a model, whose prices are the batch prices: its `batchOf`
   * is the model's id, on the same provider.
   *
   * @param model The model a batch runs on
   */
  getBatchVariant(model: Pick<ModelInfo, 'id' | 'provider'>): ModelInfo<TProviderKey> | undefined {
    for (const candidate of this.models.values()) {
      if (candidate.batchOnly && candidate.batchOf === model.id && candidate.provider === model.provider) {
        return candidate;
      }
    }
    return undefined;
  }

  /**
   * Search and score models based on criteria. Never returns a model that
   * runs only in batches (`ModelInfo.batchOnly`).
   *
   * Deprecated models (`isDeprecated`) are left out while any other model
   * qualifies. When only deprecated models qualify, they are returned
   * rather than nothing, each flagged `deprecated: true`, and a warning is
   * logged once per model.
   *
   * @param metadata - The criteria
   * @param exclude - Models to leave out, as `provider/id` (ones that turned out to be unavailable)
   */
  searchModels(metadata: AIBaseMetadata<TProviders>, exclude?: ReadonlySet<string>): ScoredModel<TProviderKey>[] {
    // Filter list by models we have providers for
    const providedModels = this.providedModels();

    // Step 1: Filter to applicable models, current and deprecated apart
    const current: Array<{ model: ModelInfo<TProviderKey>; applicability: ModelApplicability }> = [];
    const deprecated: Array<{ model: ModelInfo<TProviderKey>; applicability: ModelApplicability }> = [];

    for (const model of providedModels) {
      if (exclude?.has(`${model.provider}/${model.id}`)) continue;
      const applicability = this.isModelApplicable(model, metadata);
      if (applicability) {
        (isDeprecated(model) ? deprecated : current).push({ model, applicability });
      }
    }

    const scored = this.scoreApplicable(current, metadata);
    if (scored.length > 0 || deprecated.length === 0) {
      return scored;
    }

    // Only deprecated models qualify: use them rather than fail, flagged
    const fallback = this.scoreApplicable(deprecated, metadata);
    for (const result of fallback) {
      result.deprecated = true;
    }
    if (fallback.length > 0) {
      this.warnDeprecatedFallback(fallback[0].model);
    }
    return fallback;
  }

  // Models already warned about being picked although deprecated
  private deprecatedWarned = new Set<string>();

  /** Warn, once per model, that automatic selection fell back to a deprecated model. */
  private warnDeprecatedFallback(model: ModelInfo<TProviderKey>): void {
    const key = `${model.provider}/${model.id}`;
    if (this.deprecatedWarned.has(key)) {
      return;
    }
    this.deprecatedWarned.add(key);
    console.warn(`@aeye/ai: no current model meets the request, so the deprecated ${key} was selected`);
  }

  /**
   * Score applicable models against each other and the criteria, best first;
   * models scoring 0 are left out.
   */
  private scoreApplicable(
    applicableModels: Array<{ model: ModelInfo<TProviderKey>; applicability: ModelApplicability }>,
    metadata: AIBaseMetadata<TProviders>
  ): ScoredModel<TProviderKey>[] {
    // If no applicable models, return empty
    if (applicableModels.length === 0) {
      return [];
    }

    // Step 2: Calculate ranges across all applicable models
    let rangeMin: Partial<ModelInfo<TProviderKey>> = {};
    let rangeMax: Partial<ModelInfo<TProviderKey>> = {};

    for (const { model } of applicableModels) {
      // Calculate range for pricing
      if (model.pricing) {
        const { min, max } = calculateRange(model.pricing, rangeMin.pricing, rangeMax.pricing);
        rangeMin.pricing = min;
        rangeMax.pricing = max;
      }

      // Calculate range for contextWindow
      if (model.contextWindow) {
        const { min, max } = calculateRange(model.contextWindow, rangeMin.contextWindow, rangeMax.contextWindow);
        rangeMin.contextWindow = min;
        rangeMax.contextWindow = max;
      }

      // Calculate range for maxOutputTokens
      if (model.maxOutputTokens) {
        const { min, max } = calculateRange(model.maxOutputTokens, rangeMin.maxOutputTokens, rangeMax.maxOutputTokens);
        rangeMin.maxOutputTokens = min;
        rangeMax.maxOutputTokens = max;
      }

      // Calculate range for metrics
      if (model.metrics) {
        const { min, max } = calculateRange(model.metrics, rangeMin.metrics, rangeMax.metrics);
        rangeMin.metrics = min;
        rangeMax.metrics = max;
      }
    }

    // Step 3: Score all applicable models with ranges
    const scored: ScoredModel<TProviderKey>[] = [];

    for (const { model, applicability } of applicableModels) {
      const result: ScoredModel<TProviderKey> = {
        model,
        score: 0,
        matchedRequired: applicability.matchedRequired,
        matchedOptional: applicability.matchedOptional,
        missingRequired: applicability.missingRequired,
      };

      // Determine weights
      let weights: ModelSelectionWeights;
      if (metadata.weights) {
        weights = metadata.weights;
      } else if (metadata.weightProfile && this.weightProfiles[metadata.weightProfile]) {
        weights = this.weightProfiles[metadata.weightProfile];
      } else if (this.defaultWeights) {
        weights = this.defaultWeights;
      } else {
        weights = { cost: 0.5, speed: 0.3, accuracy: 0.2 };
      }

      result.score = this.calculateWeightedScore(model, weights, metadata, rangeMin, rangeMax);
      
      if (result.score > 0) {
        scored.push(result);
      }
    }

    // Sort by score descending
    scored.sort((a, b) => b.score - a.score);

    return scored;
  }

  /**
   * Select best model based on criteria. A model that runs only in batches
   * (`ModelInfo.batchOnly`) is never selected, even by id: live calls can't
   * use it (`ai.batch` resolves a model it names itself). `exclude` leaves
   * models out, as `provider/id`.
   */
  selectModel(criteria: AIBaseMetadata<TProviders>, exclude?: ReadonlySet<string>): SelectedModel<TProviders, TProviderKey> | undefined {
    // If model explicitly specified, use it
    const model = getModel(criteria.model);
    const modelId = model?.id;

    if (modelId) {
      const model = this.getModel(modelId);
      if (!model || exclude?.has(`${model.provider}/${model.id}`)) {
        return undefined;
      }

      const provider = this.providers.get(model.provider);
      if (!provider) {
        return undefined;
      }

      // Check if model is applicable
      const applicability = this.isModelApplicable(model, criteria);
      if (!applicability) {
        return undefined;
      }

      return {
        model,
        provider,
        providerConfig: provider.config,
        score: 1.0,
      };
    }

    // Search and score all compatible models
    const scored = this.searchModels(criteria, exclude);
    if (scored.length === 0) {
      return undefined;
    }

    const best = scored[0];
    const provider = this.providers.get(best.model.provider);
    if (!provider) {
      return undefined;
    }

    return {
      model: best.model,
      provider,
      providerConfig: provider.config,
      score: best.score,
      ...(best.deprecated ? { deprecated: true } : {}),
    };
  }

  /**
   * Register a model handler
   */
  registerHandler(handler: ModelHandler<any>): void {
    handler.models.forEach(model => this.modelHandlers.set(model, handler));
  }

  /**
   * Get handler for a model
   */
  getHandler(provider: string, model: string): ModelHandler | undefined {
    return this.modelHandlers.get(model) ?? this.modelHandlers.get(`${provider}/${model}`);
  }

  /**
   * Get provider info
   */
  getProvider(name: TProviderKey): TProvider | undefined {
    return this.providers.get(name);
  }

  /**
   * Why a model can't serve a call that requires zero data retention, or
   * undefined when it can or ZDR isn't required. ZDR is required when the
   * call asks (`required`) or the model's provider requires it for every
   * call (`Provider.requiresZDR`). A provider that doesn't say how it keeps
   * no data (`Provider.zdrRefusal`) is refused.
   *
   * @param model The model
   * @param required Whether the call itself requires zero data retention
   */
  zdrRefusalFor(model: ModelInfo<TProviderKey>, required: boolean): string | undefined {
    const provider = this.providers.get(model.provider);
    if (!provider) {
      return undefined;
    }
    if (!required && !provider.requiresZDR?.(provider.config)) {
      return undefined;
    }
    return provider.zdrRefusal
      ? provider.zdrRefusal(model, provider.config)
      : `the ${model.provider} provider doesn't say how it keeps no data`;
  }

  /**
   * Get pre-computed capabilities for a provider
   * @param name - Provider name
   * @returns Set of capabilities the provider supports, or undefined if provider not found
   */
  getProviderCapabilities(name: TProviderKey): Set<ModelCapability> | undefined {
    return this.providerCapabilities.get(name);
  }

  /**
   * The strict schema profile (`@aeye/schema`) a strict-flagged request to
   * a model is written in.
   *
   * Returns `LENIENT` when the request is non-strict or when
   * `resolveStrictFormat` can't determine a family for the model — strict
   * is best-effort, the provider always gets *some* valid profile. Requests
   * themselves are planned with `prepareRequest` (`@aeye/core`).
   *
   * Tools and structured output share the same dialect (per-model), so this
   * helper takes no `kind` argument. Whether tools-strict or output-strict
   * is actually engaged is gated by the `'toolsStrict'` and `'structured'`
   * capabilities respectively, not by this helper.
   */
  getStrictFormat(
    model: ModelInfo<TProviderKey>,
    requested: boolean,
  ): Profile {
    if (!requested) return LENIENT;
    if (!resolveStrictFormat(model)) return LENIENT;
    return sideProfiles(rulesFor(model), 'tools').strict;
  }

  /**
   * Check if a model is applicable given the criteria.
   * Returns null if not applicable, or an object with matched capabilities if applicable.
   */
  private isModelApplicable(
    model: ModelInfo<TProviderKey>,
    criteria: AIBaseMetadata<TProviders>
  ): ModelApplicability | null {
    // Batch-only models serve no live call
    if (model.batchOnly) {
      return null;
    }

    // Retired models can no longer serve requests (ISO dates compare as strings)
    if (model.retiresAt && model.retiresAt <= new Date().toISOString().slice(0, 10)) {
      return null;
    }

    // Under zero data retention, only models the provider can call keeping nothing
    if (this.zdrRefusalFor(model, criteria.zdr === true) !== undefined) {
      return null;
    }

    // Check provider allowlist/blocklist
    if (criteria.providers) {
      if (criteria.providers.deny?.includes(model.provider)) {
        return null;
      }
      if (criteria.providers.allow && !criteria.providers.allow.includes(model.provider)) {
        return null;
      }
    }

    const matchedRequired: ModelCapability[] = [];
    const matchedOptional: ModelCapability[] = [];
    const missingRequired: ModelCapability[] = [];

    // Check required capabilities against both model AND provider
    if (criteria.required) {
      const providerCaps = this.providerCapabilities.get(model.provider);

      for (const cap of criteria.required) {
        // Check if model has the capability
        const modelHasCap = model.capabilities.has(cap);

        // Check if provider supports the capability
        // If provider capabilities are not cached, assume it's supported (backward compatibility)
        const providerSupportsCap = !providerCaps || providerCaps.has(cap);

        // Both model AND provider must support the capability
        if (modelHasCap && providerSupportsCap) {
          matchedRequired.push(cap);
        } else {
          missingRequired.push(cap);
        }
      }

      // If any required capabilities are missing, not applicable
      if (missingRequired.length > 0) {
        return null;
      }
    }

    // Check optional capabilities
    if (criteria.optional) {
      for (const cap of criteria.optional) {
        if (model.capabilities.has(cap)) {
          matchedOptional.push(cap);
        }
      }
    }

    // Check required parameters
    if (criteria.requiredParameters && criteria.requiredParameters.length > 0) {
      const optionalParams = criteria.optionalParameters || [];

      for (const param of criteria.requiredParameters) {
        // If this param is marked as optional, skip the requirement check
        if (optionalParams.includes(param)) {
          continue;
        }

        // Check if model supports this parameter
        const modelSupportsParam = model.supportedParameters?.has(param) ?? false;

        if (!modelSupportsParam) {
          // Required parameter not supported by model
          return null;
        }
      }
    }

    // Check pricing constraints
    if (!satisfiesConstraint(model.pricing, criteria.pricing?.min, criteria.pricing?.max)) {
      return null;
    }

    // Check context window constraints
    if (!satisfiesConstraint(model.contextWindow, criteria.contextWindow?.min, criteria.contextWindow?.max)) {
      return null;
    }

    // Check output tokens constraints
    if (!satisfiesConstraint(model.maxOutputTokens, criteria.outputTokens?.min, criteria.outputTokens?.max)) {
      return null;
    }

    // Check metrics constraints
    if (!satisfiesConstraint(model.metrics, criteria.metrics?.min, criteria.metrics?.max)) {
      return null;
    }

    if (criteria.tier && model.tier !== criteria.tier) {
      return null;
    }

    return { matchedRequired, matchedOptional, missingRequired };
  }

  /**
   * Score a model against criteria
   * @param skipApplicabilityCheck - If true, skips the applicability check (used when already filtered)
   * @param rangeMin - Minimum values across all applicable models (for target scoring)
   * @param rangeMax - Maximum values across all applicable models (for target scoring)
   */
  private scoreModel(
    model: ModelInfo<TProviderKey>,
    criteria: AIBaseMetadata<TProviders>,
    skipApplicabilityCheck: boolean = false,
    rangeMin?: Partial<ModelInfo<TProviderKey>>,
    rangeMax?: Partial<ModelInfo<TProviderKey>>
  ): ScoredModel<TProviderKey> {
    const result: ScoredModel<TProviderKey> = {
      model,
      score: 0,
      matchedRequired: [],
      matchedOptional: [],
      missingRequired: [],
    };

    // Check if model is applicable (unless already checked)
    if (!skipApplicabilityCheck) {
      const applicability = this.isModelApplicable(model, criteria);
      if (!applicability) {
        return result; // score = 0
      }
      result.matchedRequired = applicability.matchedRequired;
      result.matchedOptional = applicability.matchedOptional;
      result.missingRequired = applicability.missingRequired;
    }

    // Determine weights with priority: metadata.weights > weightProfile > defaultWeights
    let weights: ModelSelectionWeights;
    if (criteria.weights) {
      weights = criteria.weights;
    } else if (criteria.weightProfile && this.weightProfiles[criteria.weightProfile]) {
      weights = this.weightProfiles[criteria.weightProfile];
    } else if (this.defaultWeights) {
      weights = this.defaultWeights;
    } else {
      weights = { cost: 0.5, speed: 0.3, accuracy: 0.2 };
    }

    result.score = this.calculateWeightedScore(model, weights, criteria, rangeMin, rangeMax);

    return result;
  }

  /**
   * Calculate weighted score for a model
   * @param rangeMin - Minimum values across all applicable models (for target scoring)
   * @param rangeMax - Maximum values across all applicable models (for target scoring)
   */
  private calculateWeightedScore(
    model: ModelInfo,
    weights: ModelSelectionWeights,
    metadata: AIBaseMetadata<TProviders>,
    rangeMin?: Partial<ModelInfo<TProviderKey>>,
    rangeMax?: Partial<ModelInfo<TProviderKey>>
  ): number {
    let score = 0;
    let weighted = 0;

    // Cost score with optional target-based scoring
    if (weights.cost) {
      let costScore: number | undefined;
      
      // If target pricing specified and we have range, use target-based scoring
      if (metadata.pricing?.target && rangeMin && rangeMax) {
        costScore = calculateScore(
          model.pricing,
          metadata.pricing.target,
          rangeMin.pricing,
          rangeMax.pricing
        );
      }
      
      // Fallback to default scoring if no target or no range
      if (costScore === undefined) {
        // Extract average cost for simple scoring
        const inputCost = model.pricing?.text?.input ?? 0;
        const outputCost = model.pricing?.text?.output ?? 0;
        const avgCost = (inputCost + outputCost) / 2;
        
        if (avgCost > 0) {
          // Default: lower cost is better
          costScore = 1 / (1 + avgCost / 10);
        }
      }
      
      if (costScore !== undefined) {
        score += weights.cost * costScore;
        weighted++;
      }
    }

    // Speed score with optional target-based scoring
    if (weights.speed) {
      let speedScore: number | undefined;
      
      // If target metrics specified and we have range, use target-based scoring
      if (metadata.metrics?.target && rangeMin && rangeMax) {
        speedScore = calculateScore(
          model.metrics,
          metadata.metrics.target,
          rangeMin.metrics,
          rangeMax.metrics
        );
      }
      
      // Fallback to default scoring if no target or no range
      if (speedScore === undefined && model.metrics?.tokensPerSecond !== undefined) {
        // Default: higher speed is better (normalize to 0-1)
        speedScore = Math.min(model.metrics.tokensPerSecond / 100, 1);
      }
      
      if (speedScore !== undefined) {
        score += weights.speed * speedScore;
        weighted++;
      }
    }

    // Accuracy score - use metrics if available, otherwise tier-based
    if (weights.accuracy) {
      if (model.metrics?.accuracyScore) {
        score += weights.accuracy * model.metrics.accuracyScore;
        weighted++;
      } else if (model.tier) {
        // Fallback to tier-based accuracy when metrics not available
        const tierScore = model.tier === 'flagship' ? 1.0 : model.tier === 'efficient' ? 0.7 : 0.5;
        score += weights.accuracy * tierScore;
        weighted++;
      }
    }

    // Context window score with optional target-based scoring
    if (weights.contextWindow) {
      let contextScore: number | undefined;
      
      // If target context window specified and we have range, use target-based scoring
      if (metadata.contextWindow?.target && rangeMin && rangeMax) {
        contextScore = calculateScore(
          model.contextWindow,
          metadata.contextWindow.target,
          rangeMin.contextWindow,
          rangeMax.contextWindow
        );
      }
      
      // Fallback to default scoring if no target or no range
      if (contextScore === undefined && model.contextWindow > 0) {
        // Default: larger context window is better (normalize to 0-1)
        contextScore = Math.min(model.contextWindow / 100000, 1);
      }
      
      if (contextScore !== undefined) {
        score += weights.contextWindow * contextScore;
        weighted++;
      }
    }

    // Optional capabilities multiplier - models matching more optional caps get a score multiplier
    // This ensures optional capabilities are strongly preferred
    if (metadata.optional && metadata.optional.length > 0) {
      const optionalMatches = metadata.optional.filter(cap => model.capabilities.has(cap)).length;
      const matchRatio = optionalMatches / metadata.optional.length;
      // Apply 1.0x to 2.0x multiplier based on optional capability match rate
      // This allows optional caps to overcome significant cost differences
      const multiplier = 1.0 + matchRatio;
      score *= multiplier;
    }

    // Optional parameters bonus - models supporting optional parameters get a score boost
    if (metadata.optionalParameters && metadata.optionalParameters.length > 0) {
      let supportedOptionalParams = 0;
      for (const param of metadata.optionalParameters) {
        if (model.supportedParameters?.has(param)) {
          supportedOptionalParams++;
        }
      }
      const matchRatio = supportedOptionalParams / metadata.optionalParameters.length;
      // Apply 1.0x to 1.5x multiplier based on optional parameter match rate
      const multiplier = 1.0 + (matchRatio * 0.5);
      score *= multiplier;
    }

    return weighted === 0 ? Math.max(0.0000001, score) : score;
  }

  /**
   * Apply overrides to a model
   */
  private applyOverrides(model: ModelInfo<TProviderKey>): ModelInfo<TProviderKey> {
    let result = { ...model };

    for (const override of this.modelOverrides) {
      // Check if override matches
      if (override.provider && override.provider !== model.provider) {
        continue;
      }
      if (override.modelId && override.modelId !== model.id) {
        continue;
      }
      if (override.modelPattern && !override.modelPattern.test(model.id)) {
        continue;
      }

      // Apply overrides: pricing, metrics, metadata, schema and providerOptions merge deeply
      result = applyModelOverride(result, override.overrides);
    }

    // Capability is opt-IN, driven by the explicit `strictFormat` field —
    // the curated table (or a scraper) lists models that ACTUALLY support
    // strict. The fallback chain in `resolveStrictFormat` is only consulted
    // at request-build time to pick the dialect, not to gate support.
    //
    // - `strictFormat: 'openai' | 'anthropic' | 'google'` adds 'toolsStrict'.
    // - `strictFormat: 'none'` removes 'toolsStrict' if some upstream source
    //   (e.g. a scraper) had set it incorrectly.
    // - `strictFormat: undefined` leaves capabilities untouched.
    if (result.strictFormat === 'none') {
      if (result.capabilities.has('toolsStrict')) {
        result.capabilities = new Set(result.capabilities);
        result.capabilities.delete('toolsStrict');
      }
    } else if (result.strictFormat) {
      result.capabilities = new Set([...result.capabilities, 'toolsStrict']);
    }

    return result;
  }

  /**
   * Merge two ModelInfo objects intelligently
   * Prefers non-default values and combines capabilities
   */
  private mergeModelInfo(base: ModelInfo<TProviderKey>, source: ModelInfo<TProviderKey>): ModelInfo<TProviderKey> {
    // Merge capabilities
    const mergedCapabilities = new Set([...base.capabilities, ...source.capabilities]);

    // Merge pricing (prefer source if it has non-zero values)
    const mergedPricing = { ...base.pricing, ...source.pricing };

    // Merge metrics (prefer source if available)
    const mergedMetrics = source.metrics ?? base.metrics;

    // Merge metadata (combine, source takes priority for conflicts)
    const mergedMetadata = {
      ...base.metadata,
      ...source.metadata,
    };

    return {
      id: base.id,
      provider: base.provider,
      name: source.name || base.name,
      capabilities: mergedCapabilities,
      tier: source.tier !== 'experimental' ? source.tier : base.tier,
      pricing: mergedPricing,
      contextWindow: source.contextWindow > 0 ? source.contextWindow : base.contextWindow,
      maxOutputTokens: source.maxOutputTokens ?? base.maxOutputTokens,
      metrics: mergedMetrics,
      metadata: mergedMetadata,
      supportedParameters: source.supportedParameters ?? base.supportedParameters,
      tokenizer: source.tokenizer ?? base.tokenizer,
      strictFormat: source.strictFormat ?? base.strictFormat,
      // The source's (e.g. @aeye/models) schema rules and provider options over what the provider listed
      schema: source.schema || base.schema ? mergeData(base.schema ?? {}, source.schema) : undefined,
      providerOptions: source.providerOptions || base.providerOptions ? mergeData(base.providerOptions ?? {}, source.providerOptions) : undefined,
      embedding: source.embedding || base.embedding ? mergeData(base.embedding ?? {}, source.embedding) : undefined,
      reasoningEfforts: source.reasoningEfforts ?? base.reasoningEfforts,
      retiresAt: source.retiresAt ?? base.retiresAt,
    };
  }

  /**
   * Refresh models from all providers and model sources
   */
  async refresh(): Promise<void> {
    this.models.clear();
    this.byId.clear();

    // Step 1: Fetch from model sources (e.g., OpenRouter)
    const sourceModels = new Map<string, ModelInfo<TProviderKey>>();
    for (const source of this.modelSources) {
      try {
        const models = await source.fetchModels() as ModelInfo<TProviderKey>[];
        for (const model of models) {
          const key = `${model.provider}/${model.id}`;
          sourceModels.set(key, model);
        }
      } catch (error) {
        console.error(`Failed to fetch models from source ${source.name}:`, error);
      }
    }

    const providers = Array.from(this.providers.entries());
    providers.sort((a, b) => {
      const priorityA = a[1].priority ?? 10;
      const priorityB = b[1].priority ?? 10;
      return priorityA - priorityB;
    });

    // Step 2: Fetch from each provider and merge with source models
    for (const [providerName, provider] of providers) {
      
      try {
        // Skip if provider doesn't implement listModels
        if (!provider.listModels) {
          continue;
        }

        const modelInfos = await provider.listModels();

        // For each model from provider
        for (const modelInfo of modelInfos) {
          // Create key for looking up source info
          const key = `${providerName as string}/${modelInfo.id}`;

          // Create base model with defaults. Spread first so all fields the
          // provider declared (including future-added ones like
          // `strictFormat`, `supportedParameters`, `tokenizer`) reach the
          // registry; then override with the canonical defaults below.
          let fullModel: ModelInfo<TProviderKey> = {
            ...modelInfo,
            id: modelInfo.id,
            provider: providerName,
            name: modelInfo.name || modelInfo.id,
            capabilities: modelInfo.capabilities || new Set(['chat', 'streaming'] as ModelCapability[]),
            tier: modelInfo.tier || detectTier(modelInfo.name || modelInfo.id),
            pricing: modelInfo.pricing || {
              text: {
                input: this.defaultCostPerMillionTokens,
                output: this.defaultCostPerMillionTokens * 2,
              },
            },
            contextWindow: modelInfo.contextWindow || 8192,
            maxOutputTokens: modelInfo.maxOutputTokens,
            metrics: modelInfo.metrics,
            metadata: modelInfo.metadata || {},
          };

          // Merge with source model info if available
          const sourceModel = sourceModels.get(key);
          if (sourceModel) {
            fullModel = this.mergeModelInfo(fullModel, sourceModel);
          }

          this.registerModel(fullModel);
        }
      } catch (error) {
        // Continue with other providers if one fails
        console.error(`Failed to fetch models from ${providerName}:`, error);
      }
    }

    // Step 3: Register any source models that weren't in providers
    for (const [key, sourceModel] of sourceModels.entries()) {
      if (!this.models.has(key)) {
        this.registerModel(sourceModel);
      }
    }
  }

}
