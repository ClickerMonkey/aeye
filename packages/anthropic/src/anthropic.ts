/**
 * Anthropic Provider
 *
 * Claude through the Anthropic Messages API: chat and streaming, tool use,
 * structured output, image and document input, thinking, prompt caching,
 * server tools (web search, web fetch, code execution, MCP), message
 * batches, token counting, the Files API and the Models API.
 */

import type {
  AIContextAny,
  AIMetadataAny,
  BatchJob,
  BatchResult,
  BatchStatus,
  ImageAnalyzeRequest,
  ModelCapability,
  ModelInfo,
  Provider,
} from '@aeye/ai';
import { assertZDR, isModelInfo, refuseHostedToolsUnderZDR, refuseUnderZDR, supportedRequest, zdrRefusal, zdrRequested, type ProviderPrivacy, type ZDRPolicy } from '@aeye/ai';
import {
  type BaseRequest,
  type Chunk,
  deliverSchema,
  type Executor,
  getModel,
  getResponseFromChunks,
  type MessageContent,
  type Model,
  type ModelInput,
  type ModelLike,
  prepareRequest,
  type ReasoningEffort,
  type Request,
  type Resource,
  type Response,
  schemaRejection,
  type Streamer,
  toFile,
  withAllowedTools,
  withSystemText,
} from '@aeye/core';
import Anthropic from '@anthropic-ai/sdk';
import {
  ANTHROPIC_PROVIDER,
  cacheableBlocks,
  claudeCost,
  JSON_INSTRUCTION,
  limitCacheBreakpoints,
  MAX_CACHE_BREAKPOINTS,
  messageChunks,
  StreamAccumulator,
  toMessages,
  toOutputFormat,
  toThinking,
  toTools,
  toWireServiceTier,
} from './convert.js';
import {
  type AnthropicApiVersion,
  type AnthropicModelOptions,
  claudeParameters,
  type ClaudeModelTraits,
  DEFAULT_API_VERSION,
  ANTHROPIC_SCHEMA_DEFAULTS,
  findModel,
  traitsOf,
} from './models.js';
import { abortError, errorStatus, isSpendLimit, retryAfterMs, type RetryConfig, type RetryContext, type RetryEvents, withRetry } from './retry.js';
import { ContextWindowError, ProviderAuthError, ProviderError, ProviderQuotaError, RateLimitError } from './types.js';

type MessageCreateParams = Anthropic.Messages.MessageCreateParamsNonStreaming;
type CountTokensParams = Anthropic.Messages.MessageCountTokensParams;

// ============================================================================
// Configuration
// ============================================================================

/**
 * Hook called before a request is sent, with the parameters going out.
 */
export type PreRequestHook<TRequest, TParams> = (
  request: TRequest,
  params: TParams,
  ctx: AIContextAny,
  metadata?: AIMetadataAny
) => void | Promise<void>;

/**
 * Hook called after a response is received.
 */
export type PostRequestHook<TRequest, TParams, TResponse> = (
  request: TRequest,
  params: TParams,
  response: TResponse,
  ctx: AIContextAny,
  metadata?: AIMetadataAny
) => void | Promise<void>;

/**
 * Hook called when a request fails.
 */
export type ErrorHook<TRequest, TParams> = (
  request: TRequest,
  params: TParams,
  error: Error,
  ctx: AIContextAny,
  metadata?: AIMetadataAny
) => void | Promise<void>;

/**
 * Each operation's @aeye request, the parameters sent for it, and its @aeye response.
 */
export interface AnthropicOperations {
  chat: { request: Request; params: MessageCreateParams; response: Response };
  countTokens: { request: Request; params: CountTokensParams; response: number };
  batch: { request: Request[]; params: Anthropic.Messages.BatchCreateParams; response: BatchJob };
}

/**
 * Hooks around one operation.
 */
export interface OperationHooks<TOperation extends AnthropicOperations[keyof AnthropicOperations]> {
  beforeRequest?: PreRequestHook<TOperation['request'], TOperation['params']>;
  afterRequest?: PostRequestHook<TOperation['request'], TOperation['params'], TOperation['response']>;
  onError?: ErrorHook<TOperation['request'], TOperation['params']>;
}

/**
 * Hooks by operation. Image analysis runs as chat, so it reports through
 * the chat hooks.
 */
export type AnthropicHooks = {
  [K in keyof AnthropicOperations]?: OperationHooks<AnthropicOperations[K]>;
};

/**
 * Configuration for the Anthropic provider.
 *
 * @example
 * ```typescript
 * const anthropic = new AnthropicProvider({
 *   apiKey: process.env.ANTHROPIC_API_KEY!,
 *   cache: { automatic: true },
 *   retry: { maxRetries: 4 },
 * });
 * ```
 */
export interface AnthropicConfig {
  /**
   * Zero data retention: `requireZDR` makes every call require it;
   * `zdrAccount` says the organization has Anthropic's ZDR arrangement
   * (by agreement with Anthropic), without which a call that requires ZDR
   * is refused. Under ZDR, batches, file uploads, code execution and the MCP
   * connector are refused: they keep data.
   */
  privacy?: ProviderPrivacy;
  // API key. Without one (and without `authToken`) the SDK's credential chain applies:
  // ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, then an `ant auth login` profile.
  apiKey?: string;
  // OAuth access token, sent as a bearer token, instead of an API key
  authToken?: string;
  // Base URL for Anthropic-compatible endpoints (default https://api.anthropic.com)
  baseURL?: string;
  // API version: `2026-10-21` (default) or `2023-06-01`, which still takes
  // temperature and top_p on Claude 4.6 and earlier models
  apiVersion?: AnthropicApiVersion;
  // Beta headers sent with every Messages request
  betas?: string[];
  // Extra headers on every request
  defaultHeaders?: Record<string, string>;
  // Workspace for credentials that can act on more than one
  workspaceId?: string;
  // Where inference runs (`inference_geo`), such as `us`
  inferenceGeo?: string;
  // A fetch to make requests with (proxies, tests)
  fetch?: typeof fetch;
  // HTTP timeout per attempt in milliseconds (the SDK's default is 10 minutes)
  timeout?: number;
  // `max_tokens` when a request doesn't set one; by default 16,000 for
  // non-streaming requests and 64,000 for streaming ones, within the model's limit
  maxTokens?: number;
  // Prompt caching: `automatic` caches the conversation up to its last block
  // on every request (top-level `cache_control`); `ttl` is how long cached
  // prefixes live, for `cacheBreakpoint` parts as well
  cache?: { automatic?: boolean; ttl?: '5m' | '1h' };
  // How many times a turn paused by the API (`pause_turn`, during long
  // server tool use) is continued within one request (default 5)
  maxContinuations?: number;
  // Retry configuration for every operation
  retry?: RetryConfig;
  // Retry events
  retryEvents?: RetryEvents;
  // Hooks around requests
  hooks?: AnthropicHooks;
  // What the provider knows about models it is called with by id alone
  // (found by id or `providerOptions.anthropic.aliases`), e.g. `anthropicModels`
  // from `@aeye/models`. A model given as `ModelInfo` (as the AI layer does)
  // is read as given; a model found nowhere gets ANTHROPIC_MODEL_DEFAULTS.
  models?: ModelInfo[];
  // Default models
  defaultModels?: {
    chat?: ModelInput;
    imageAnalyze?: ModelInput;
  };
}

/**
 * Default model for each operation.
 */
export type DefaultModels = NonNullable<AnthropicConfig['defaultModels']>;

/**
 * Models used when neither the request, the context, nor the config names one.
 */
const DEFAULT_MODELS: DefaultModels = {
  imageAnalyze: 'claude-sonnet-5-5',
};

/**
 * Default `max_tokens` without and with streaming. Non-streaming stays under
 * the SDK's ten-minute ceiling; a larger non-streaming request is streamed
 * underneath.
 */
const DEFAULT_MAX_TOKENS = { get: 16_000, stream: 64_000 };

/**
 * The most `max_tokens` the SDK sends without streaming (ten minutes at its
 * estimate of 128,000 tokens an hour).
 */
const NON_STREAMING_LIMIT = 21_333;

/**
 * The beta header fast mode needs on its research-preview models.
 */
const FAST_MODE_BETA = 'fast-mode-2026-02-01';

/**
 * Keys of `Request.extra` that configure the call rather than go in the body.
 */
const CALL_KEYS = new Set(['retry', 'retryEvents', 'betas', 'headers']);

/**
 * Words the API uses when a prompt doesn't fit the context window.
 */
const CONTEXT_WINDOW = /prompt is too long|context window|context length|exceeds? the (?:model'?s? )?(?:maximum )?context/i;

/**
 * Hosted tools Anthropic runs outside its zero data retention
 * (platform.claude.com/docs/en/manage-claude/api-and-data-retention, read
 * 2026-11-30).
 */
const ZDR_KEPT_TOOLS: Readonly<Record<string, string>> = {
  code_interpreter: 'runs code execution in a container Anthropic keeps up to 30 days',
  mcp: 'goes through the MCP connector, which is outside zero data retention',
};

/**
 * Everything one API call needs, resolved once from the request, context,
 * and config.
 */
export interface OperationRun {
  config: AnthropicConfig;
  client: Anthropic;
  ctx: AIContextAny;
  metadata?: AIMetadataAny;
  model: Model;
  // The full model, when selection provided one (or the curated table knows it)
  modelInfo?: ModelInfo;
  traits: ClaudeModelTraits;
  apiVersion: AnthropicApiVersion;
  // The call requires zero data retention (checked: the model can keep it)
  zdr: boolean;
  signal?: AbortSignal;
  retry<R>(call: (signal?: AbortSignal) => Promise<R>): Promise<R>;
}

/**
 * The parameters of one Messages request, and what goes with them.
 */
export interface BuiltParams {
  params: MessageCreateParams;
  // The request as sent (planned, with only its allowed tools)
  sent: Request;
  betas: string[];
  headers: Record<string, string>;
}

/**
 * The model the request names, or the selected one in its context.
 */
function pickModelInfo(metadata: AIMetadataAny | undefined, ctx: AIContextAny | undefined, modelId: string): ModelInfo | undefined {
  return [metadata?.model, ctx?.metadata?.model].find(
    (candidate): candidate is ModelInfo => !!candidate && isModelInfo(candidate) && candidate.id === modelId
  );
}

// ============================================================================
// Provider
// ============================================================================

/**
 * Anthropic provider for the @aeye framework: Claude through the Messages
 * API.
 *
 * - Chat and streaming, with tool use (parallel calls, tool choice, strict
 *   tools), structured output, and image, PDF and text document input
 * - Thinking: adaptive with effort, or a token budget on older models,
 *   returned as signed reasoning that is replayed on later turns
 * - Prompt caching (`cacheBreakpoint`, or automatic), with cache reads and
 *   writes in usage and cost
 * - Server tools: web search, web fetch, code execution, MCP servers
 * - Message batches, token counting, the Files API, and the Models API
 *
 * Claude has no embeddings, image generation, speech or transcription, so
 * the provider offers none of them.
 *
 * @example
 * ```typescript
 * import { AnthropicProvider } from '@aeye/anthropic';
 *
 * const anthropic = new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! });
 * const response = await anthropic.createExecutor()(
 *   { messages: [{ role: 'user', content: 'Hello!' }] },
 *   {},
 *   { model: 'claude-haiku-5-5' },
 * );
 * ```
 */
export class AnthropicProvider implements Provider<AnthropicConfig> {
  readonly name: string = ANTHROPIC_PROVIDER;
  readonly config: AnthropicConfig;
  defaultMetadata?: Provider['defaultMetadata'];
  protected readonly defaults: DefaultModels = DEFAULT_MODELS;

  constructor(config: AnthropicConfig = {}) {
    this.config = config;
  }

  // ============================================================================
  // Client
  // ============================================================================

  /**
   * The SDK client for a config. Its own retries are off: `withRetry` does
   * them, so retry events fire.
   */
  protected createClient(config: AnthropicConfig): Anthropic {
    const credential = config.apiKey ? { apiKey: config.apiKey } : config.authToken ? { authToken: config.authToken } : {};
    return new Anthropic({
      ...credential,
      baseURL: config.baseURL,
      maxRetries: 0,
      timeout: config.timeout,
      fetch: config.fetch,
      defaultHeaders: {
        ...(config.apiVersion && config.apiVersion !== DEFAULT_API_VERSION ? { 'anthropic-version': config.apiVersion } : {}),
        ...(config.workspaceId ? { 'anthropic-workspace-id': config.workspaceId } : {}),
        ...config.defaultHeaders,
      },
    });
  }

  /**
   * How Anthropic holds zero data retention: only for an organization with
   * its ZDR arrangement (`privacy.zdrAccount`); there is no request
   * parameter.
   */
  protected zdrPolicy(config: AnthropicConfig): ZDRPolicy {
    return { provider: this.name, by: 'account', account: config.privacy?.zdrAccount === true };
  }

  /**
   * Why a model can't be called with zero data retention here, or undefined
   * when it can.
   */
  zdrRefusal = (model: ModelInfo, config?: AnthropicConfig): string | undefined =>
    zdrRefusal(model, this.zdrPolicy({ ...this.config, ...config }));

  /**
   * Whether the config requires zero data retention for every call.
   */
  requiresZDR = (config?: AnthropicConfig): boolean =>
    ({ ...this.config, ...config }).privacy?.requireZDR === true;

  /**
   * Resolve what one API call needs: the effective config and its client,
   * the model (request, then context, then metadata, then defaults), what
   * the model takes, and retries.
   */
  protected prepare(operation: string, request: BaseRequest, ctx: AIContextAny, metadata: AIMetadataAny | undefined, config: AnthropicConfig | undefined, signal: AbortSignal | undefined, defaultModel: keyof DefaultModels): OperationRun {
    const effectiveConfig = { ...this.config, ...config };
    const model = getModel(
      request.model || ctx.metadata?.model || metadata?.model ||
      effectiveConfig.defaultModels?.[defaultModel] || this.defaults[defaultModel]
    );
    if (!model) {
      throw new ProviderError(this.name, `Model is required for ${this.name} requests`);
    }
    const apiVersion = effectiveConfig.apiVersion ?? DEFAULT_API_VERSION;
    const modelInfo = (isModelInfo(model) ? model as ModelInfo : undefined) ?? pickModelInfo(metadata, ctx, model.id) ?? findModel(effectiveConfig.models, model.id);
    const retryConfig: RetryConfig = { ...effectiveConfig.retry, ...request.extra?.retry };
    const retryEvents: RetryEvents = request.extra?.retryEvents || effectiveConfig.retryEvents || {};
    const retryContext: RetryContext = { operation, model: model.id, provider: this.name, startTime: Date.now() };
    const effectiveSignal = signal || ctx.signal;
    // Zero data retention: refused here, before anything is sent, when the model or a hosted tool can't keep it
    const zdr = zdrRequested(ctx.metadata, metadata) || this.requiresZDR(effectiveConfig);
    if (zdr) {
      assertZDR(this.name, model.id, zdrRefusal(modelInfo ?? { id: model.id }, this.zdrPolicy(effectiveConfig)));
      refuseHostedToolsUnderZDR(zdr, this.name, model.id, (request as { hostedTools?: Array<{ type: string }> }).hostedTools, ZDR_KEPT_TOOLS);
    }

    return {
      config: effectiveConfig,
      client: this.createClient(effectiveConfig),
      ctx,
      metadata,
      model,
      modelInfo,
      traits: traitsOf(modelInfo),
      apiVersion,
      zdr,
      signal: effectiveSignal,
      retry: (call) => withRetry(call, retryContext, retryConfig, retryEvents, effectiveSignal),
    };
  }

  /**
   * The model a call's schemas are planned for: its `ModelInfo`, or its id
   * alone (then planned with {@link ANTHROPIC_SCHEMA_DEFAULTS} and no strict
   * capabilities, so nothing is sent strict that isn't known to be taken).
   */
  protected schemaModel(run: OperationRun): ModelLike {
    return run.modelInfo ?? { id: run.model.id, provider: this.name };
  }

  /**
   * The schema families this provider sends on the wire.
   */
  protected supportedStrictFamilies: ReadonlySet<string> = new Set<string>(['anthropic']);

  /**
   * How a request's schemas are planned: the families the provider speaks,
   * and the rules of a model whose `ModelInfo` has no `schema`.
   */
  protected planOptions() {
    return { speaks: this.supportedStrictFamilies, defaults: ANTHROPIC_SCHEMA_DEFAULTS };
  }

  // ============================================================================
  // Models
  // ============================================================================

  /**
   * A Models API entry as `ModelInfo`, from what the API reports alone:
   * limits, effort levels, thinking modes (`always` when thinking can't be
   * turned off, `budget` without adaptive thinking, `adaptive` otherwise,
   * which only thinks when asked), input types and strict-schema support.
   * Everything the API doesn't report (prices, sampling, forced tool choice,
   * mid-conversation system messages, prefill, fast mode, measured schema
   * limits) is left to the model's data: the AI registry merges
   * `@aeye/models` over these entries, and `config.models` entries are used
   * as they are.
   */
  protected convertModel(model: Anthropic.Models.ModelInfo, apiVersion: AnthropicApiVersion): ModelInfo {
    const known = findModel(this.config.models, model.id);
    const caps = model.capabilities;
    const capabilities = new Set<ModelCapability>(known?.capabilities ?? ['chat', 'streaming', 'tools', 'json']);
    const toggle = (capability: ModelCapability, supported: boolean | undefined) => {
      if (supported === true) capabilities.add(capability);
      if (supported === false) capabilities.delete(capability);
    };
    if (caps) {
      toggle('vision', caps.image_input?.supported);
      toggle('files', caps.pdf_input?.supported);
      toggle('reasoning', caps.thinking?.supported);
      toggle('structured', caps.structured_outputs?.supported);
      toggle('toolsStrict', caps.structured_outputs?.supported);
    }
    const levels: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
    const efforts = caps?.effort?.supported
      ? levels.filter(level => (caps.effort as unknown as Record<string, { supported?: boolean } | null>)[level]?.supported)
      : caps?.effort ? undefined : known?.reasoningEfforts;

    const types = caps?.thinking?.types;
    const listed: AnthropicModelOptions = types ? {
      thinking: types.adaptive?.supported && !types.disabled?.supported && !types.between_tools?.supported ? 'always'
        : !types.adaptive?.supported && types.enabled?.supported ? 'budget'
        : 'adaptive',
      thinkingOff: types.between_tools?.supported ? 'between_tools' : types.disabled?.supported ? 'disabled' : undefined,
    } : {};
    const options: AnthropicModelOptions = { ...listed, ...known?.providerOptions?.anthropic };
    const traits = traitsOf({ providerOptions: { anthropic: options } });

    return {
      // Without data: no prices, and the tier from the API's lifecycle (not from the id)
      ...(known ?? { pricing: {}, tier: model.lifecycle && model.lifecycle !== 'active' ? 'legacy' as const : 'flagship' as const, tokenizer: 'Claude' as const }),
      id: model.id,
      provider: this.name,
      name: model.display_name || known?.name || model.id,
      capabilities,
      contextWindow: model.max_input_tokens ?? known?.contextWindow ?? 0,
      maxOutputTokens: model.max_tokens ?? known?.maxOutputTokens,
      supportedParameters: claudeParameters(traits, apiVersion),
      reasoningEfforts: efforts,
      retiresAt: model.retires_at?.slice(0, 10) ?? known?.retiresAt,
      schema: known?.schema ?? (caps?.structured_outputs?.supported ? ANTHROPIC_SCHEMA_DEFAULTS : undefined),
      providerOptions: { ...known?.providerOptions, anthropic: options },
      metadata: {
        ...known?.metadata,
        created: model.created_at,
        lifecycle: model.lifecycle,
        line: model.line,
        batch: caps?.batch?.supported,
        citations: caps?.citations?.supported,
        webSearch: caps?.server_tools?.web_search?.supported,
        codeExecution: caps?.server_tools?.code_execution?.supported,
      },
    };
  }

  /**
   * List the models the account can use (the Models API), from what the API
   * reports (see `convertModel`) and `config.models`.
   */
  async listModels(config?: AnthropicConfig): Promise<ModelInfo[]> {
    const effective = { ...this.config, ...config };
    const client = this.createClient(effective);
    const apiVersion = effective.apiVersion ?? DEFAULT_API_VERSION;
    try {
      const models: ModelInfo[] = [];
      for await (const model of client.models.list({ limit: 1000 })) {
        models.push(this.convertModel(model, apiVersion));
      }
      return models;
    } catch (error) {
      throw new ProviderError(this.name, 'Failed to list models', error instanceof Error ? error : undefined);
    }
  }

  /**
   * Whether the API answers with these credentials.
   */
  async checkHealth(config?: AnthropicConfig): Promise<boolean> {
    try {
      await this.createClient({ ...this.config, ...config }).models.list({ limit: 1 });
      return true;
    } catch {
      return false;
    }
  }

  // ============================================================================
  // Requests
  // ============================================================================

  /**
   * A request without the optional settings the model's data says it
   * doesn't take (`supportedRequest` over its `supportedParameters`, with
   * `temperature` and `top_p` on API version 2023-06-01 for a model whose
   * `sampling` option says so). A model with no `supportedParameters` keeps
   * them; the options decide the rest.
   */
  protected supported(request: Request, run: OperationRun): Request {
    const listed = run.modelInfo?.supportedParameters;
    if (!listed?.size) return request;
    const sampling = run.traits.sampling && run.apiVersion === '2023-06-01' ? ['temperature', 'topP'] as const : [];
    return supportedRequest(request, { supportedParameters: new Set([...listed, ...sampling]) }).request;
  }

  /**
   * The Messages parameters for a request (prepared by `prepareRequest`):
   *
   * - only the allowed tools, and forced tool use as the model takes it;
   * - structured output when the plan rendered the schema strict, otherwise
   *   the schema in the prompt; JSON without a schema as an instruction;
   * - thinking and effort for the model (`toThinking`), sampling only where
   *   the model and API version take it, and never `temperature` (or a
   *   `top_p` under 0.95) with thinking on;
   * - cache breakpoints, at most four, automatic caching, service tier and
   *   fast mode, `metadata.user_id` from `userKey`;
   * - `request.extra` on top (but `retry`, `retryEvents`, `betas` and
   *   `headers`, which configure the call).
   *
   * @param streaming - Whether the response streams, which sets the default `max_tokens`.
   */
  protected async buildParams(planned: Request, run: OperationRun, streaming: boolean): Promise<BuiltParams> {
    const { traits, modelInfo, config } = run;
    // Only what the model's data says it takes goes on the wire
    const request = this.supported(planned, run);
    const cache: Anthropic.Messages.CacheControlEphemeral = config.cache?.ttl ? { type: 'ephemeral', ttl: config.cache.ttl } : { type: 'ephemeral' };
    const allowed = withAllowedTools(request);
    const tools = toTools(allowed, traits, this.name);

    const format = toOutputFormat(allowed);
    let sent = typeof allowed.responseFormat === 'object' && !format ? deliverSchema(allowed, 'prompt') : allowed;
    if (sent.responseFormat === 'json') {
      sent = { ...sent, messages: withSystemText(sent.messages, JSON_INSTRUCTION) };
    }
    const { system, messages } = await toMessages(sent.messages, traits, cache);
    // A model that takes no prefill rejects a conversation that ends with the assistant
    if (!traits.prefill && messages[messages.length - 1]?.role === 'assistant') {
      messages.push({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });
    }

    const limit = modelInfo?.maxOutputTokens || undefined;
    const fallback = config.maxTokens ?? (streaming ? DEFAULT_MAX_TOKENS.stream : DEFAULT_MAX_TOKENS.get);
    // A max_tokens over the model's limit is a 400, so it's capped
    const maxTokens = Math.min(request.maxTokens ?? fallback, limit ?? Number.MAX_SAFE_INTEGER);
    const thinking = toThinking(traits, request.reason, modelInfo?.reasoningEfforts, maxTokens, tools.forced, limit);
    const thinkingOn = thinking.thinking?.type === 'adaptive' || thinking.thinking?.type === 'enabled' || (!thinking.thinking && traits.thinking !== 'adaptive' && traits.thinking !== 'budget');

    // Sampling: only on 2023-06-01, only on models whose data says so, one of
    // temperature and top_p, and with thinking on only a top_p of 0.95 to 1
    const sampling = traits.sampling && run.apiVersion === '2023-06-01';
    const temperature = sampling && !thinkingOn ? request.temperature : undefined;
    const topP = sampling && temperature === undefined && request.topP !== undefined
      ? thinkingOn ? Math.min(1, Math.max(0.95, request.topP)) : request.topP
      : undefined;

    const extra = Object.fromEntries(Object.entries(request.extra ?? {}).filter(([key]) => !CALL_KEYS.has(key)));
    const fast = request.serviceTier === 'fast' && !!traits.fastMode;
    const fastBeta = fast && traits.fastMode === 'beta';
    const stop = request.stop === undefined ? undefined : Array.isArray(request.stop) ? request.stop : [request.stop];

    const params = {
      model: run.model.id,
      max_tokens: thinking.maxTokens,
      messages,
      ...(system.length ? { system } : {}),
      ...(tools.tools ? { tools: tools.tools } : {}),
      ...(tools.toolChoice ? { tool_choice: tools.toolChoice } : {}),
      ...(tools.mcpServers ? { mcp_servers: tools.mcpServers } : {}),
      ...(thinking.thinking ? { thinking: thinking.thinking } : {}),
      ...(format || thinking.effort ? { output_config: { ...(format ? { format } : {}), ...(thinking.effort ? { effort: thinking.effort } : {}) } } : {}),
      ...(stop?.length ? { stop_sequences: stop } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(topP !== undefined ? { top_p: topP } : {}),
      ...(request.userKey ? { metadata: { user_id: request.userKey } } : {}),
      ...(toWireServiceTier(request.serviceTier) ? { service_tier: toWireServiceTier(request.serviceTier) } : {}),
      ...(fast ? { speed: 'fast' } : {}),
      ...(config.inferenceGeo && traits.inferenceGeo ? { inference_geo: config.inferenceGeo } : {}),
      ...(config.cache?.automatic ? { cache_control: cache } : {}),
      ...extra,
    } as MessageCreateParams;

    limitCacheBreakpoints(cacheableBlocks(params.tools, system, messages), config.cache?.automatic ? MAX_CACHE_BREAKPOINTS - 1 : MAX_CACHE_BREAKPOINTS);

    const betas = [...new Set([...config.betas ?? [], ...tools.betas, ...(fastBeta ? [FAST_MODE_BETA] : []), ...(request.extra?.betas ?? [])])];
    const headers: Record<string, string> = { ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}), ...request.extra?.headers };
    return { params, sent, betas, headers };
  }

  /**
   * An API error as the provider reports it: a context-window overflow, a
   * rejected schema, bad credentials, a reached spend limit, or a rate limit
   * that outlasted the retries. Other errors pass through unchanged.
   */
  protected mapError(error: unknown, request?: Request): unknown {
    if (!(error instanceof Error) || error.name === 'AbortError' || error instanceof Anthropic.APIUserAbortError) {
      return error;
    }
    const status = errorStatus(error);
    const message = (error as { apiMessage?: string | null }).apiMessage ?? error.message;
    if ((status === 400 || status === 413) && CONTEXT_WINDOW.test(message)) {
      const [, , limit] = /(\d+)\s*tokens?\s*>\s*(\d+)/.exec(message) ?? [];
      return new ContextWindowError(this.name, message, limit ? Number(limit) : undefined, error);
    }
    if (status === 400 && request) {
      const rejected = schemaRejection(request, error, message);
      if (rejected) return rejected;
    }
    if (status === 401 || status === 403) {
      return new ProviderAuthError(this.name, error);
    }
    if (isSpendLimit(error)) {
      return new ProviderQuotaError(this.name, error);
    }
    if (status === 429 || status === 529) {
      const after = retryAfterMs(error);
      return new RateLimitError(this.name, status === 529 ? 'API overloaded' : 'Rate limit exceeded', after === undefined ? undefined : after / 1000, error);
    }
    return error;
  }

  /**
   * Send one call with retries, around the operation's before and error hooks.
   */
  protected async send<K extends keyof AnthropicOperations, R>(
    op: K,
    run: OperationRun,
    request: AnthropicOperations[K]['request'],
    params: AnthropicOperations[K]['params'],
    call: (signal?: AbortSignal) => Promise<R>,
  ): Promise<R> {
    const hooks = run.config.hooks?.[op] as OperationHooks<AnthropicOperations[K]> | undefined;
    await hooks?.beforeRequest?.(request, params, run.ctx, run.metadata);
    try {
      return await run.retry(call);
    } catch (e) {
      const mapped = this.mapError(e, op === 'chat' ? request as Request : undefined);
      if (mapped instanceof Error) {
        await hooks?.onError?.(request, params, mapped, run.ctx, run.metadata);
      }
      throw mapped;
    }
  }

  /**
   * Report a response to the operation's after hook and return it.
   */
  protected async finish<K extends keyof AnthropicOperations>(op: K, run: OperationRun, request: AnthropicOperations[K]['request'], params: AnthropicOperations[K]['params'], response: AnthropicOperations[K]['response']): Promise<AnthropicOperations[K]['response']> {
    const hooks = run.config.hooks?.[op] as OperationHooks<AnthropicOperations[K]> | undefined;
    await hooks?.afterRequest?.(request, params, response, run.ctx, run.metadata);
    return response;
  }

  /**
   * Chunks of a complete message, its usage priced.
   */
  private priced(chunks: Chunk[], usage: Anthropic.Messages.Usage, run: OperationRun, batch = false): Chunk[] {
    const cost = claudeCost(usage, run.modelInfo, batch);
    if (cost !== undefined) {
      const end = chunks[chunks.length - 1];
      end.usage = { ...end.usage, cost };
    }
    return chunks;
  }

  /**
   * Run a chat request without streaming. A turn the API pauses (long
   * server tool use) is continued with what it produced so far, up to
   * `maxContinuations` times. A request too long for a plain call streams
   * underneath. A prompt that overflows the context window ends as `length`,
   * so the prompt loop can trim and retry.
   */
  private async complete(request: Request, run: OperationRun): Promise<Response> {
    const built = await this.buildParams(request, run, false);
    if (built.params.max_tokens > NON_STREAMING_LIMIT) {
      return this.drain(this.streamBuilt(request, built, run), run);
    }
    const { params, headers } = built;
    const chunks: Chunk[] = [];
    let body = params;
    try {
      for (let continuation = 0; ; continuation++) {
        const message = await this.send('chat', run, request, body, (signal) => run.client.messages.create({ ...body, stream: false }, { signal, headers }));
        const offset = chunks.reduce((n, chunk) => n + (chunk.content?.length ?? 0), 0);
        chunks.push(...this.priced(messageChunks(message, offset, continuation * 1000), message.usage, run));
        if (message.stop_reason !== 'pause_turn' || continuation >= (run.config.maxContinuations ?? 5)) {
          break;
        }
        body = { ...body, messages: [...body.messages, { role: 'assistant', content: message.content as Anthropic.Messages.ContentBlockParam[] }] };
      }
    } catch (e) {
      if (!(e instanceof ContextWindowError)) throw e;
      return this.finish('chat', run, request, params, { content: '', toolCalls: [], finishReason: 'length', lengthReason: 'context', model: run.model, usage: { text: { input: e.contextWindow } } });
    }
    return this.finish('chat', run, request, params, getResponseFromChunks(chunks, run.model));
  }

  /**
   * A stream's response.
   */
  private async drain(stream: AsyncGenerator<Chunk, Response>, run: OperationRun): Promise<Response> {
    for (;;) {
      const next = await stream.next();
      if (next.done) return next.value;
    }
  }

  /**
   * Stream a built request, continuing paused turns, reporting the
   * assembled response to the after hook (even when the stream fails part
   * way) and returning it.
   */
  private async *streamBuilt(request: Request, built: BuiltParams, run: OperationRun): AsyncGenerator<Chunk, Response> {
    const { params, headers } = built;
    const received: Chunk[] = [];
    let body = params;
    let response: Response | undefined;
    let accumulator = new StreamAccumulator();
    try {
      for (let continuation = 0; ; continuation++) {
        let stream: AsyncIterable<Anthropic.Messages.RawMessageStreamEvent>;
        try {
          stream = await this.send('chat', run, request, body, (signal) => run.client.messages.create({ ...body, stream: true }, { signal, headers }));
        } catch (e) {
          if (e instanceof ContextWindowError && continuation === 0) {
            response = { content: '', toolCalls: [], finishReason: 'length', lengthReason: 'context', model: run.model, usage: { text: { input: e.contextWindow } } };
            await this.finish('chat', run, request, params, response);
            return response;
          }
          throw e;
        }
        try {
          for await (const event of stream) {
            if (run.signal?.aborted) {
              throw abortError(run.signal);
            }
            const chunk = accumulator.event(event);
            if (!chunk) continue;
            if (event.type === 'message_stop') {
              const cost = claudeCost(accumulator.counts, run.modelInfo);
              if (cost !== undefined && chunk.usage) chunk.usage.cost = cost;
              // A paused turn isn't finished
              if (accumulator.message?.stop_reason === 'pause_turn') delete chunk.finishReason;
            }
            received.push(chunk);
            yield chunk;
          }
          // The SDK ends an aborted stream quietly, as if it had finished
          if (run.signal?.aborted) {
            throw abortError(run.signal);
          }
        } catch (e) {
          throw this.mapError(e, request);
        }
        const message = accumulator.message;
        if (message?.stop_reason !== 'pause_turn' || continuation >= (run.config.maxContinuations ?? 5)) {
          break;
        }
        body = { ...body, messages: [...body.messages, { role: 'assistant', content: message.content as Anthropic.Messages.ContentBlockParam[] }] };
        accumulator = new StreamAccumulator(accumulator.length, (continuation + 1) * 1000);
      }
    } finally {
      if (!response) {
        response = getResponseFromChunks(received, run.model);
        await this.finish('chat', run, request, params, response);
      }
    }
    return response;
  }

  /**
   * Plan a request's schemas for the model and resolve the call.
   */
  private async start(operation: string, request: Request, ctx: AIContextAny, metadata: AIMetadataAny | undefined, config: AnthropicConfig | undefined, signal: AbortSignal | undefined): Promise<[Request, OperationRun]> {
    const run = this.prepare(operation, request, ctx, metadata, config, signal, 'chat');
    const sent = await prepareRequest(request, this.schemaModel(run), this.planOptions());
    return [sent, run];
  }

  /**
   * Create an executor for chat requests.
   */
  createExecutor(config?: AnthropicConfig): Executor<AIContextAny, AIMetadataAny> {
    return async (request, ctx, metadata, signal) => {
      const [sent, run] = await this.start('chat', request, ctx, metadata, config, signal);
      return this.complete(sent, run);
    };
  }

  /**
   * Create a streamer for chat requests.
   */
  createStreamer(config?: AnthropicConfig): Streamer<AIContextAny, AIMetadataAny> {
    const provider = this;
    return async function* (request, ctx, metadata, signal) {
      const [sent, run] = await provider.start('streaming chat', request, ctx, metadata, config, signal);
      const built = await provider.buildParams(sent, run, true);
      return yield* provider.streamBuilt(sent, built, run);
    };
  }

  // ============================================================================
  // Token counting
  // ============================================================================

  /**
   * Count the input tokens a chat request would take on a model, as the API
   * counts them (system prompt, tools, images and documents included),
   * without running it. Free, and rate limited apart from requests.
   *
   * @param request - The chat request.
   * @param ctx - Context; its `metadata.model` names the model when the request doesn't.
   * @param config - Per-call config override.
   * @returns The input tokens.
   */
  async countTokens(request: Request, ctx: AIContextAny = {}, config?: AnthropicConfig): Promise<number> {
    const [sent, run] = await this.start('count tokens', request, ctx, undefined, config, undefined);
    const { params, headers } = await this.buildParams(sent, run, false);
    const { model, messages, system, tools, tool_choice, thinking, output_config, speed } = params as MessageCreateParams & { speed?: 'standard' | 'fast' };
    const counted: CountTokensParams = {
      model, messages,
      ...(system ? { system } : {}),
      ...(tools ? { tools: tools as CountTokensParams['tools'] } : {}),
      ...(tool_choice ? { tool_choice } : {}),
      ...(thinking ? { thinking } : {}),
      ...(output_config ? { output_config } : {}),
      ...(speed ? { speed } : {}),
    };
    const result = await this.send('countTokens', run, request, counted, (signal) => run.client.messages.countTokens(counted, { signal, headers }));
    return this.finish('countTokens', run, request, counted, result.input_tokens);
  }

  // ============================================================================
  // Files
  // ============================================================================

  /**
   * Upload a file to the Files API. Its id (`file_...`) can then stand in
   * for the file as image or file content in any later request, without
   * sending the bytes again.
   *
   * @param file - The file's content.
   * @param options - Its name and type, when the content doesn't carry them.
   */
  async uploadFile(file: Resource, options: { name?: string; mimeType?: string; config?: AnthropicConfig } = {}): Promise<Anthropic.Files.FileMetadata> {
    const run = this.prepare('upload file', { model: 'files' }, {}, undefined, options.config, undefined, 'chat');
    refuseUnderZDR(run.zdr, this.name, run.model.id, 'the Files API keeps uploaded files until they are deleted');
    const upload = await toFile(file, options.mimeType, options.name);
    return run.retry((signal) => run.client.files.upload({ file: upload }, { signal }));
  }

  /**
   * The files uploaded to the Files API.
   */
  async listFiles(config?: AnthropicConfig): Promise<Anthropic.Files.FileMetadata[]> {
    const client = this.createClient({ ...this.config, ...config });
    const files: Anthropic.Files.FileMetadata[] = [];
    for await (const file of client.files.list({ limit: 1000 })) {
      files.push(file);
    }
    return files;
  }

  /**
   * Delete an uploaded file.
   */
  async deleteFile(id: string, config?: AnthropicConfig): Promise<void> {
    const run = this.prepare('delete file', { model: 'files' }, {}, undefined, config, undefined, 'chat');
    await run.retry((signal) => run.client.files.delete(id, {}, { signal }));
  }

  // ============================================================================
  // Batches
  // ============================================================================

  /**
   * Run chat requests as one Message Batch, at half price, on one model.
   * Each request becomes the call a direct request would make.
   *
   * @param requests - Chat requests, whose results come back in this order.
   */
  submitBatch: Provider['submitBatch'] = async (requests, ctx, config?: AnthropicConfig) => {
    const [first] = requests;
    if (!first) {
      throw new ProviderError(this.name, 'A batch needs at least one request');
    }
    const run = this.prepare('submit batch', first, ctx, undefined, config, undefined, 'chat');
    refuseUnderZDR(run.zdr, this.name, run.model.id, 'a batch keeps its requests and results for 29 days');
    const entries = await Promise.all(requests.map(async (request, index) => {
      const sent = await prepareRequest({ ...request, model: run.model }, this.schemaModel(run), this.planOptions());
      const { params } = await this.buildParams(sent, run, false);
      return { custom_id: String(index), params };
    }));
    const body: Anthropic.Messages.BatchCreateParams = { requests: entries };
    const created = await this.send('batch', run, requests, body, (signal) => run.client.messages.batches.create(body, { signal }));
    return this.finish('batch', run, requests, body, this.batchJob(created, run));
  }

  /**
   * A batch as it stands now, with its results once it has ended.
   */
  getBatch: Provider['getBatch'] = async (job, ctx, config?: AnthropicConfig) => {
    const run = this.prepare('get batch', { model: job.model }, ctx, undefined, config, undefined, 'chat');
    const batch = await run.retry((signal) => run.client.messages.batches.retrieve(job.id, {}, { signal }));
    const current = this.batchJob(batch, run);
    if (batch.processing_status !== 'ended') {
      return current;
    }
    const total = current.counts?.total ?? 0;
    const results = Array.from({ length: total }, (): BatchResult => ({ error: 'No result' }));
    const decoder = await run.retry((signal) => run.client.messages.batches.results(job.id, {}, { signal }));
    for await (const line of decoder) {
      const index = Number(line.custom_id);
      const result = line.result;
      results[index] = result.type === 'succeeded'
        ? { response: getResponseFromChunks(this.priced(messageChunks(result.message), result.message.usage, run, true), run.model) }
        : { error: result.type === 'errored' ? result.error.error?.message ?? 'Request failed' : `Request ${result.type}` };
    }
    return { ...current, results };
  }

  /**
   * A batch as @aeye reports it.
   */
  private batchJob(batch: Anthropic.Messages.MessageBatch, run: OperationRun): BatchJob {
    const counts = batch.request_counts;
    const failed = counts.errored + counts.canceled + counts.expired;
    const status: BatchStatus = batch.processing_status === 'ended' ? (counts.succeeded === 0 && failed > 0 ? (counts.expired === failed ? 'expired' : counts.canceled === failed ? 'cancelled' : 'failed') : 'completed')
      : batch.processing_status === 'canceling' ? 'cancelling'
      : 'in_progress';
    return {
      id: batch.id,
      provider: this.name,
      model: run.model.id,
      status,
      counts: { total: counts.processing + counts.succeeded + failed, completed: counts.succeeded, failed },
    };
  }

  // ============================================================================
  // Image analysis
  // ============================================================================

  /**
   * An image analysis request as a chat request, and the metadata naming
   * the configured analysis model as the fallback.
   */
  private analysisChat(request: ImageAnalyzeRequest, config?: AnthropicConfig): [Request, AIMetadataAny] {
    const chat: Request = {
      model: request.model,
      messages: [{
        role: 'user',
        content: [
          ...request.images.map((image): MessageContent => ({ type: 'image', content: image })),
          { type: 'text', content: request.prompt },
        ],
      }],
      temperature: request.temperature,
      maxTokens: request.maxTokens,
    };
    const model = config?.defaultModels?.imageAnalyze ?? this.config.defaultModels?.imageAnalyze ?? this.defaults.imageAnalyze;
    return [chat, { model }];
  }

  /**
   * Analyze images with a vision model, as a chat request.
   */
  analyzeImage: Provider['analyzeImage'] = (request, ctx, config?: AnthropicConfig) => {
    const [chat, metadata] = this.analysisChat(request, config);
    return this.createExecutor(config)(chat, ctx, metadata);
  }

  /**
   * Analyze images with a vision model, streaming the answer.
   */
  analyzeImageStream: Provider['analyzeImageStream'] = (request, ctx, config?: AnthropicConfig) => {
    const [chat, metadata] = this.analysisChat(request, config);
    return this.createStreamer(config)(chat, ctx, metadata);
  }
}
