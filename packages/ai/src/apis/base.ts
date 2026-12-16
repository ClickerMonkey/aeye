/**
 * Base API
 *
 * Abstract base class for all AI API implementations.
 * Implements the template method pattern to eliminate code duplication.
 */

import { accumulateUsage, BaseChunk, BaseRequest, BaseResponse, getModel, isModelUnavailable, type ModelInput } from '@aeye/core';
import type { AI } from '../ai.js';
import { isModelInfo } from '../common.js';
import { assertZDR, zdrRequested } from '../privacy.js';
import { assertLiveModel } from './batch.js';
import type {
  AIBaseTypes,
  AIContext,
  AIContextRequired,
  AIMetadataAny,
  AIMetadataRequired,
  AIProviderNames,
  ModelCapability,
  ModelHandlerFor,
  ModelInfo,
  ModelParameter,
  OptionalParams,
  SelectedModelFor,
  Usage
} from '../types.js';

/** How many other models selection offers in turn when the ones it picked are unavailable. */
const SELECTION_FALLBACKS = 3;

/** What a call has tried, for falling back from an unavailable model. */
interface ModelFallback<T extends AIBaseTypes, TRequest> {
  // The request as the caller sent it
  readonly request: TRequest;
  readonly forStreaming: boolean;
  // Models that were unavailable, as `provider/id`
  readonly tried: Set<string>;
  // The named fallbacks left
  models?: ModelInput[];
  // How many more models selection may offer
  selections: number;
  // The model the last attempt used (onModelSelected may have replaced the chosen one)
  used?: SelectedModelFor<T>;
}

/**
 * Abstract base class for all API implementations
 *
 * Provides the complete lifecycle for AI operations with variation points
 * for subclass-specific behavior.
 *
 * @template T - AIBaseTypes container with all type information
 * @template TRequest - Request type for this API
 * @template TResponse - Response type for this API
 * @template TChunk - Chunk type for streaming (use never if no streaming)
 */
export abstract class BaseAPI<
  T extends AIBaseTypes,
  TRequest extends BaseRequest = BaseRequest,
  TResponse extends BaseResponse = BaseResponse,
  TChunk extends BaseChunk = BaseChunk
> {
  constructor(protected ai: AI<T>) {}

  /**
   * Whether an unavailable model that selection picked is replaced by the
   * next best one. Off where another model's results can't stand in for the
   * first's (embeddings); `fallbackModels` still applies.
   */
  protected get selectsFallback(): boolean {
    return true;
  }

  /**
   * Gets the selected model for a given request and context.
   * 
   * @param request - The request to get the model for
   * @param ctx - The AI context
   * @param forStreaming - Whether the response streams
   * @param exclude - Models selection leaves out, as `provider/id`
   * @returns 
   */
  async getModelFor<TRuntimeContext extends AIContext<T>>(request: TRequest, ctx: TRuntimeContext, forStreaming: boolean, exclude?: ReadonlySet<string>): Promise<SelectedModelFor<T> | null> {
    const { hooks, registry } = this.ai;

    // Check if model is already specified
    const model = getModel(request.model || ctx.metadata?.model);
    if (model) {
      const modelInfo = isModelInfo<AIProviderNames<T>>(model)
        ? model
        : registry.getModel(model.id);

      if (modelInfo) {
        const provider = registry.getProvider(modelInfo.provider)
          ?? registry.getProviderFor(model.id)[1];
          
        if (!provider) {
          return null;
        }

        return {
          model: modelInfo,
          provider: provider,
          score: 1.0,
        };
      } else {
        const { contextWindow = 0, maxOutputTokens = 0 } = model;
        const [providerKey, provider] = this.ai.registry.getProviderFor(model.id);
        if (!provider || !providerKey) {
          return null;
        }

        return {
          model: {
            id: model.id,
            provider: providerKey,
            name: model.id,
            capabilities: new Set<ModelCapability>(),
            tier:'flagship',
            pricing: {},
            contextWindow,
            maxOutputTokens,
          },
          provider,
          score: 1.0,
        };
      }
    } else {
      // No model specified - use selection system
      // Build metadata with required + optional capabilities and parameters.
      // Optional entries are *preferences* (registry scores them with up to
      // 2x for capabilities, 1.5x for parameters) — they bias selection
      // toward capable models without filtering anyone out. Required entries
      // are hard filters. ChatAPI promotes per-tool/per-prompt `strict`
      // requests into the right tier here (true → required, number →
      // optional preference); see `getRequiredCapabilities` and
      // `getOptionalCapabilities` in chat.ts.
      const metadataRequired: AIMetadataRequired<T> = {
        ...ctx.metadata,
        required: this.getRequiredCapabilities(ctx.metadata?.required || [], request, forStreaming),
        optional: this.getOptionalCapabilities(ctx.metadata?.optional || [], request, forStreaming),
        requiredParameters: this.getRequiredParameters(ctx.metadata?.requiredParameters || [], request, forStreaming),
        optionalParameters: this.getOptionalParameters(ctx.metadata?.optionalParameters || [], request, forStreaming),
      } as AIMetadataRequired<T>;

      // Build metadata from what used passed in context
      const metadata = await this.ai.buildMetadata(metadataRequired);

      // Run beforeModelSelection hook to affect which model might be selected (like restricting providers, zdr, etc)
      const enrichedMetadata = hooks.beforeModelSelection
        ? await hooks.beforeModelSelection(ctx, request, metadata)
        : metadata;

      // Select model
      const unfit = this.ai.registry.listModels().filter(model => !this.canSelect(model)).map(model => `${model.provider}/${model.id}`);
      const dynamicSelection = registry.selectModel(enrichedMetadata, unfit.length ? new Set([...exclude ?? [], ...unfit]) : exclude);
      if (!dynamicSelection) {
        return null;
      }

      return dynamicSelection;
    }
  }

  /**
   * Whether selection may pick a model for this API, beyond the required
   * capabilities and parameters. A model named outright isn't asked about.
   *
   * @param _model The model
   */
  protected canSelect(_model: ModelInfo): boolean {
    return true;
  }

  /**
   * Whether a call requires zero data retention: its metadata or the AI's
   * default metadata asks, or the chosen model's provider requires it.
   * When it does, a model that can't keep it is refused (`ZDRError`, nothing
   * sent), and the context's metadata says `zdr: true` so the provider sends
   * what holds it on its API.
   *
   * @param ctx The call's context (its metadata gets `zdr: true`)
   * @param selected The model the call goes to, after `onModelSelected`
   * @returns Whether the call requires zero data retention
   * @throws {ZDRError} When it does and the model can't keep it
   */
  protected applyZDR(ctx: AIContext<T>, selected: { model: ModelInfo; provider: { requiresZDR?: ((config?: any) => boolean) | undefined; zdrRefusal?: ((model: ModelInfo, config?: any) => string | undefined) | undefined; config?: unknown } }): boolean {
    const { model, provider } = selected;
    const zdr = zdrRequested(this.ai.config.defaultMetadata as { zdr?: boolean } | undefined, ctx.metadata as { zdr?: boolean } | undefined)
      || provider.requiresZDR?.(provider.config) === true;
    if (!zdr) {
      return false;
    }
    const refusal = provider.zdrRefusal
      ? provider.zdrRefusal(model, provider.config)
      : `the ${model.provider} provider doesn't say how it keeps no data`;
    assertZDR(model.provider, model.id, refusal);
    ctx.metadata = { ...ctx.metadata, zdr: true } as typeof ctx.metadata;
    return true;
  }

  /**
   * The model a request goes to next when the chosen one is unavailable
   * (`isModelUnavailable`: a 404, which no retry helps): the next of
   * `fallbackModels`, else the next best by selection when no model was
   * named. Undefined when the error is another kind or nothing is left.
   *
   * @param fallback - The call's fallback state
   * @param ctx - The call's context, its metadata as it was before a model was chosen
   * @param selected - The model that was chosen
   * @param error - What it failed with
   */
  private async nextModel(fallback: ModelFallback<T, TRequest>, ctx: AIContext<T>, selected: SelectedModelFor<T>, error: unknown): Promise<SelectedModelFor<T> | undefined> {
    if (!isModelUnavailable(error) || ctx.signal?.aborted) {
      return undefined;
    }
    const key = ({ model }: SelectedModelFor<T>) => `${model.provider}/${model.id}`;
    const { request, forStreaming, tried } = fallback;
    const unavailable = fallback.used ?? selected;
    tried.add(key(selected)).add(key(unavailable));

    const defaults = this.ai.config.defaultMetadata as AIMetadataAny | undefined;
    const metadata = ctx.metadata as AIMetadataAny | undefined;
    fallback.models ??= [...metadata?.fallbackModels ?? defaults?.fallbackModels ?? []];
    let next: SelectedModelFor<T> | null = null;
    while (!next && fallback.models.length > 0) {
      const found = await this.getModelFor({ ...request, model: fallback.models.shift() }, ctx, forStreaming);
      if (found && !tried.has(key(found))) next = found;
    }
    if (!next && this.selectsFallback && fallback.selections > 0 && !getModel(request.model || metadata?.model)) {
      fallback.selections--;
      next = await this.getModelFor(request, ctx, forStreaming, tried);
    }
    if (!next) {
      return undefined;
    }
    await this.ai.hooks.onModelFallback?.(ctx, request, unavailable, next, error as Error);
    return next;
  }

  /**
   * Execute a non-streaming request
   *
   * Single optional context parameter pattern
   */
  async get<TRuntimeContext extends AIContextRequired<T>>(
    request: TRequest,
    ...[ctx]: OptionalParams<[TRuntimeContext]>
  ): Promise<TResponse> {
    const { hooks, registry } = this.ai;
    let latestCtx: TRuntimeContext | AIContext<T> | undefined = ctx;

    try {
      // Build full context
      const fullCtx = await this.ai.buildContext(ctx || {} as AIContextRequired<T>);
      latestCtx = fullCtx;

      // Get model for request
      const chosen = await this.getModelFor(request, fullCtx, false);
      if (!chosen) {
        throw new Error(this.getNoModelFoundError());
      }

      let selected: SelectedModelFor<T> = chosen;
      const { metadata } = fullCtx;
      const fallback: ModelFallback<T, TRequest> = { request, forStreaming: false, tried: new Set(), selections: SELECTION_FALLBACKS };
      for (;;) {
        try {
          return await this.getFrom(request, fullCtx, selected, fallback);
        } catch (error) {
          fullCtx.metadata = metadata;
          const next = await this.nextModel(fallback, fullCtx, selected, error);
          if (!next) throw error;
          selected = next;
          request = { ...fallback.request, model: undefined };
        }
      }
    } catch (error) {
      hooks.onError?.(
        this.getErrorType('request'),
        this.getErrorMessage('request'),
        error instanceof Error ? error : undefined,
        latestCtx,
        request,
      );
      throw error;
    }
  }

  /** One `get` from one model. */
  private async getFrom(request: TRequest, fullCtx: AIContext<T>, selected: SelectedModelFor<T>, fallback: ModelFallback<T, TRequest>): Promise<TResponse> {
    const { hooks, registry } = this.ai;

    // Inject selected model into context for provider access
    fullCtx.metadata = {
      ...fullCtx.metadata,
      model: selected.model,
    } as typeof fullCtx.metadata;

    // Run onModelSelected hook
    const finalSelected = (await hooks.onModelSelected?.(fullCtx, request, selected)) || selected;

    fallback.used = finalSelected;

    // A model that runs only in batches serves no live call
    assertLiveModel(finalSelected.model);

    // Under zero data retention, refuse a model that can't keep it and tell the provider to hold it
    this.applyZDR(fullCtx, finalSelected);

    // Send only what the chosen model accepts (its `supportedParameters`): optional settings it doesn't list go.
    request = this.forModel(request, finalSelected);

    // Estimate usage
    const estimatedUsage = this.estimateRequestUsage(request, finalSelected);
    const estimatedCost = this.ai.guardEstimate(finalSelected.model, this.estimateRequestCost(estimatedUsage, finalSelected), this.getErrorType('request').replace(/-failed$/, ''));

    // Run beforeRequest hook (hook can override provider config)
    await hooks.beforeRequest?.(fullCtx, request, finalSelected, estimatedUsage, estimatedCost);

    // Get handler if available
    const handler = registry.getHandler(finalSelected.model.provider, finalSelected.model.id);

    // Execute request with fallback logic
    const response = await this.executeRequestWithFallback(
      request,
      finalSelected,
      fullCtx,
      handler
    );

    // Calculate cost and extract usage
    const usage = this.extractUsage(response, estimatedUsage);
    const cost = this.calculateResponseCost(response, finalSelected, estimatedUsage);

    // Run afterRequest hook
    await hooks.afterRequest?.(fullCtx, request, response, true, finalSelected, usage, cost);

    return response;
  }

  /**
   * Execute a streaming request
   *
   * Single optional context parameter pattern
   */
  async *stream<TRuntimeContext extends AIContextRequired<T>>(
    request: TRequest,
    ...[ctx]: OptionalParams<[TRuntimeContext]>
  ): AsyncIterable<TChunk> {
    const { hooks, registry } = this.ai;
    let latestCtx: TRuntimeContext | AIContext<T> | undefined = ctx;

    try {
      // Build full context
      const fullCtx = await this.ai.buildContext(ctx || {} as AIContextRequired<T>);
      latestCtx = fullCtx;

      // Get model for request
      const chosen = await this.getModelFor(request, fullCtx, true);
      if (!chosen) {
        throw new Error(this.getNoModelFoundErrorForStreaming());
      }

      let selected: SelectedModelFor<T> = chosen;
      const { metadata } = fullCtx;
      const fallback: ModelFallback<T, TRequest> = { request, forStreaming: true, tried: new Set(), selections: SELECTION_FALLBACKS };
      for (;;) {
        let started = false;
        try {
          for await (const chunk of this.streamFrom(request, fullCtx, selected, fallback)) {
            started = true;
            yield chunk;
          }
          return;
        } catch (error) {
          fullCtx.metadata = metadata;
          const next = started ? undefined : await this.nextModel(fallback, fullCtx, selected, error);
          if (!next) throw error;
          selected = next;
          request = { ...fallback.request, model: undefined };
        }
      }
    } catch (error) {
      hooks.onError?.(
        this.getErrorType('stream'),
        this.getErrorMessage('stream'),
        error instanceof Error ? error : undefined,
        latestCtx,
        request,
      );
      throw error;
    }
  }

  /** One `stream` from one model. */
  private async *streamFrom(request: TRequest, fullCtx: AIContext<T>, selected: SelectedModelFor<T>, fallback: ModelFallback<T, TRequest>): AsyncIterable<TChunk> {
    const { hooks, registry } = this.ai;

    // Inject the FULL selected ModelInfo (symmetric with the non-streaming
    // get() path ~line 158). Previously streaming passed only `.id`, so
    // `pickModelInfo` couldn't resolve capabilities and structured-output
    // strict mode was silently dropped for streaming. Opt out of strict per
    // request via the component's `strict` policy, not by starving this.
    fullCtx.metadata = {
      ...fullCtx.metadata,
      model: selected.model,
    } as typeof fullCtx.metadata;

    // Run onModelSelected hook
    const finalSelected = hooks.onModelSelected
      ? (await hooks.onModelSelected(fullCtx, request, selected)) || selected
      : selected;

    fallback.used = finalSelected;

    // A model that runs only in batches serves no live call
    assertLiveModel(finalSelected.model);

    // Under zero data retention, refuse a model that can't keep it and tell the provider to hold it
    this.applyZDR(fullCtx, finalSelected);

    // Send only what the chosen model accepts (its `supportedParameters`): optional settings it doesn't list go.
    request = this.forModel(request, finalSelected);

    // Estimate usage
    const estimatedUsage = this.estimateRequestUsage(request, finalSelected);
    const estimatedCost = this.ai.guardEstimate(finalSelected.model, this.estimateRequestCost(estimatedUsage, finalSelected), this.getErrorType('request').replace(/-failed$/, ''));

    // Run beforeRequest hook
    await hooks.beforeRequest?.(fullCtx, request, finalSelected, estimatedUsage, estimatedCost);

    // Get handler if available
    const handler = registry.getHandler(finalSelected.model.provider, finalSelected.model.id);

    // Stream request and accumulate usage
    const accumulatedUsage: Usage = {};
    const chunks: TChunk[] = [];
    let finished = false;

    try {
      for await (const chunk of this.streamRequestWithFallback(request, finalSelected, fullCtx, handler)) {
        const usage = chunk.usage;
        if (usage) {
          accumulateUsage(accumulatedUsage, usage);
        }
        chunks.push(chunk);
        yield chunk;
      }
      
      finished = true
    } finally {
        // Calculate cost
      const cost = this.calculateStreamCost(accumulatedUsage, finalSelected);

      // Build response from chunks
      const response = this.chunksToResponse(chunks, finalSelected);

      // Run afterRequest hook
      await hooks.afterRequest?.(fullCtx, request, response, finished, finalSelected, accumulatedUsage, cost);
    }
  }

  // ============================================================================
  // ABSTRACT METHODS (must be implemented by subclasses)
  // ============================================================================

  /**
   * Get required capabilities for model selection
   * @param provided - Additional capabilities provided by caller
   * @param request - Optional request to analyze for additional capability needs
   */
  protected abstract getRequiredCapabilities(provided: ModelCapability[], request: TRequest, forStreaming: boolean): ModelCapability[];

  /**
   * Get required parameters for model selection based on the request
   * @param request - The request to analyze
   * @returns Set of parameters required by this request
   */
  protected abstract getRequiredParameters(provided: ModelParameter[], request: TRequest, forStreaming: boolean): ModelParameter[];

  /**
   * Get error message when no compatible model is found
   */
  protected abstract getNoModelFoundError(): string;

  /**
   * Get error type string for error handling
   * @param operation - Whether this is a request or stream operation
   */
  protected abstract getErrorType(operation: 'request' | 'stream'): string;

  /**
   * Get error message for error handling
   * @param operation - Whether this is a request or stream operation
   */
  protected abstract getErrorMessage(operation: 'request' | 'stream'): string;

  /**
   * Execute the request with the selected provider
   * Called by executeRequestWithFallback when handler doesn't provide get method
   * @param request - The request to execute
   * @param selected - The selected model and provider
   * @param ctx - The execution context
   */
  protected abstract executeRequest<TRuntimeContext extends AIContext<T>>(
    request: TRequest,
    selected: SelectedModelFor<T>,
    ctx: TRuntimeContext
  ): Promise<TResponse>;

  /**
   * Stream the request with the selected provider
   * Called by streamRequestWithFallback when handler doesn't provide stream method
   * @param request - The request to stream
   * @param selected - The selected model and provider
   * @param ctx - The execution context
   */
  protected abstract executeStreamRequest<TRuntimeContext extends AIContext<T>>(
    request: TRequest,
    selected: SelectedModelFor<T>,
    ctx: TRuntimeContext
  ): AsyncIterable<TChunk>;

  /**
   * Convert a response to a single chunk (for executor-to-streamer fallback)
   * @param response - The response to convert
   */
  protected abstract responseToChunks(response: TResponse, model: SelectedModelFor<T>): TChunk[];

  /**
   * Convert accumulated chunks to a response (for streamer-to-executor fallback)
   * @param chunks - Array of chunks to convert
   */
  protected abstract chunksToResponse(chunks: TChunk[], model: SelectedModelFor<T>): TResponse;

  /**
   * Check if the provider supports non-streaming execution for this operation
   * @param selected - The selected model and provider
   */
  protected abstract hasProviderExecutor(selected: SelectedModelFor<T>): boolean;

  /**
   * Check if the provider supports streaming execution for this operation
   * @param selected - The selected model and provider
   */
  protected abstract hasProviderStreamer(selected: SelectedModelFor<T>): boolean;

  /**
   * Get the appropriate handler get method for this API
   * Subclasses can override to specify which handler method to use
   */
  protected abstract getHandlerGetMethod<TRuntimeContext extends AIContext<T>>(
    handler?: ModelHandlerFor<T>
  ): ((request: TRequest, ctx: TRuntimeContext) => Promise<TResponse>) | undefined;

  /**
   * Get the appropriate handler stream method for this API
   * Subclasses can override to specify which handler method to use
   */
  protected abstract getHandlerStreamMethod<TRuntimeContext extends AIContext<T>>(
    handler?: ModelHandlerFor<T>
  ): ((request: TRequest, ctx: TRuntimeContext) => AsyncIterable<TChunk>) | undefined;

  // ============================================================================
  // OPTIONAL OVERRIDES (default implementations provided)
  // ============================================================================

  /**
   * Get optional (preferred) capabilities for model selection.
   *
   * Default implementation returns just what the caller provided. Subclasses
   * override to auto-derive preferences from request shape — e.g. ChatAPI
   * adds `'toolsStrict'` when any tool has `strict: true`. Optional entries
   * never filter models out; they bias selection scoring toward capable models.
   */
  protected getOptionalCapabilities(provided: ModelCapability[], request: TRequest, forStreaming: boolean): ModelCapability[] {
    return [...provided];
  }

  /**
   * Get optional (preferred) parameters for model selection. Same role as
   * `getOptionalCapabilities` but for parameter-level matching.
   */
  protected getOptionalParameters(provided: ModelParameter[], request: TRequest, forStreaming: boolean): ModelParameter[] {
    return [...provided];
  }

  /**
   * The request as it is sent to the chosen model. The default sends it unchanged; an API whose requests carry
   * optional settings a model may not accept (chat's sampling settings) drops the ones the model's
   * `supportedParameters` doesn't list, so a model that refuses, say, `temperature` still answers. A model whose
   * parameters aren't known (no `supportedParameters`, or an empty set) gets the request unchanged.
   */
  protected forModel(request: TRequest, selected: SelectedModelFor<T>): TRequest {
    return request;
  }

  /**
   * Get required capabilities for streaming (default: adds 'streaming')
   * @param provided - Additional capabilities provided by caller
   * @param request - Optional request to analyze for additional capability needs
   */
  protected getRequiredCapabilitiesForStreaming(provided: ModelCapability[], request: TRequest): ModelCapability[] {
    return [...this.getRequiredCapabilities(provided, request, true), 'streaming'];
  }

  /**
   * Get error message for streaming when no compatible model is found
   * (default: modifies base error to mention streaming)
   */
  protected getNoModelFoundErrorForStreaming(): string {
    return this.getNoModelFoundError().replace('criteria', 'streaming criteria');
  }

  /**
   * Estimate usage for the request
   * (default: returns empty usage, subclasses should override)
   * @param request - The request to estimate
   * @param selected - The selected model and provider
   */
  protected estimateRequestUsage(request: TRequest, selected: SelectedModelFor<T>): Usage {
    return {};
  }

  /**
   * Estimate cost for a request before execution
   * 
   * @param estimatedUsage - Estimated usage statistics
   * @param selected - The selected model and provider
   * @returns Estimated cost
   */
  protected estimateRequestCost(
    estimatedUsage: Usage,
    selected: SelectedModelFor<T>
  ): number {
    // If no cost provided, calculate it
    return this.ai.calculateCost(selected.model, estimatedUsage);
  }

  /**
   * Calculate cost for a completed response
   * (default: extracts from response.cost or calculates from usage)
   * @param response - The response
   * @param selected - The selected model and provider
   * @param estimatedUsage - Estimated usage statistics
   */
  protected calculateResponseCost(
    response: TResponse,
    selected: SelectedModelFor<T>,
    estimatedUsage: Usage
  ): number {
    // Otherwise extract usage and check if cost is included
    const usage = this.extractUsage(response, estimatedUsage);
    if (usage.cost !== undefined) {
      return usage.cost;
    }

    // If no cost provided, calculate it
    return this.ai.calculateCost(selected.model, usage);
  }

  /**
   * Calculate cost for a completed stream
   * (default: calculates from accumulated usage)
   * @param usage - Accumulated token usage
   * @param selected - The selected model and provider
   */
  protected calculateStreamCost(
    usage: Usage,
    selected: SelectedModelFor<T>
  ): number {
    // If cost is already included in usage, return it
    if (usage.cost !== undefined) {
      return usage.cost;
    }

    return this.ai.calculateCost(selected.model, usage);
  }

  /**
   * Extract usage from response
   * (default: extracts from response.usage or uses estimate)
   * @param response - The response
   * @param estimatedUsage - Estimated usage statistics
   */
  protected extractUsage(response: TResponse, estimatedUsage: Usage): Usage {
    // Try to extract from response
    const usage = response.usage;
    if (usage) return usage;

    // Otherwise use estimate
    return estimatedUsage;
  }

  /**
   * Execute request with fallback logic:
   * 1. Try handler.get() if available
   * 2. Try handler-specific method (e.g., handler.chat.get)
   * 3. Try executeRequest() (provider method)
   * 4. Try streamer-to-executor conversion if provider has streamer
   */
  protected async executeRequestWithFallback<TRuntimeContext extends AIContext<T>>(
    request: TRequest,
    selected: SelectedModelFor<T>,
    ctx: TRuntimeContext,
    handler?: ModelHandlerFor<T>
  ): Promise<TResponse> {
    // Try handler first
    const handlerMethod = this.getHandlerGetMethod(handler);
    if (handlerMethod) {
      return await handlerMethod(request, ctx);
    }

    // Try provider executor
    if (this.hasProviderExecutor(selected)) {
      return await this.executeRequest(request, selected, ctx);
    }

    // Fallback: try converting streamer to executor
    const streamerMethod = this.getHandlerStreamMethod(handler);
    if (streamerMethod) {
      const chunks: TChunk[] = [];
      for await (const chunk of streamerMethod(request, ctx)) {
        chunks.push(chunk);
      }
      return this.chunksToResponse(chunks, selected);
    }

    // Try provider streamer as fallback
    if (this.hasProviderStreamer(selected)) {
      const chunks: TChunk[] = [];
      for await (const chunk of this.executeStreamRequest(request, selected, ctx)) {
        chunks.push(chunk);
      }
      return this.chunksToResponse(chunks, selected);
    }

    throw new Error(
      `Provider "${selected.model.provider}" does not support non-streaming requests for this operation and no fallback is available`
    );
  }

  /**
   * Stream request with fallback logic:
   * 1. Try handler.stream() if available
   * 2. Try handler-specific method (e.g., handler.chat.stream)
   * 3. Try executeStreamRequest() (provider streaming method)
   * 4. Try executor-to-streamer conversion if provider has executor
   */
  protected async *streamRequestWithFallback<TRuntimeContext extends AIContext<T>>(
    request: TRequest,
    selected: SelectedModelFor<T>,
    ctx: TRuntimeContext,
    handler?: ModelHandlerFor<T>
  ): AsyncIterable<TChunk> {
    // Try handler first
    const handlerMethod = this.getHandlerStreamMethod(handler);
    if (handlerMethod) {
      return yield* handlerMethod(request, ctx);
    }

    // Try provider streamer
    if (this.hasProviderStreamer(selected)) {
      return yield* this.executeStreamRequest(request, selected, ctx);
    }

    // Fallback: try converting executor to streamer
    const getMethod = this.getHandlerGetMethod(handler);
    if (getMethod) {
      const response = await getMethod(request, ctx);
      for (const chunk of this.responseToChunks(response, selected)) {
        yield chunk;
      }
      return;
    }

    // Try provider executor as fallback
    if (this.hasProviderExecutor(selected)) {
      const response = await this.executeRequest(request, selected, ctx);
      for (const chunk of this.responseToChunks(response, selected)) {
        yield chunk;
      }
      return;
    }

    throw new Error(
      `Provider "${selected.model.provider}" does not support streaming requests for this operation and no fallback is available`
    );
  }
}
