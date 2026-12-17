/**
 * AWS Bedrock Provider
 *
 * Provider for AWS Bedrock models including Claude, Llama, Titan, Mistral, and more.
 * Uses AWS SDK v3 to automatically pick up credentials from environment, IAM roles, or credential files.
 * All chat LLM calls use the Bedrock Converse API for a unified request/response format across models.
 */

import type {
  AIContextAny,
  AIMetadataAny,
  EmbeddingRequest,
  EmbeddingResponse,
  ImageGenerationRequest,
  ImageGenerationResponse,
  LiveTranscriptionRequest,
  ModelInfo,
  Provider,
  TranscriptionChunk,
  TranscriptionRequest,
  TranscriptionResponse,
} from '@aeye/ai';
import { assertZDR, embeddingInputs, isEmbeddingImage, isModelInfo, supportedRequest, transcriptionStreaming, withEmbeddingTask, zdrRefusal, zdrRequested, type ProviderPrivacy, type ZDRPolicy } from '@aeye/ai';
import {
  Chunk,
  deliverSchema,
  describeTool,
  Executor,
  type FinishReason,
  getModel,
  getResponseFromChunks,
  type Model,
  ModelInput,
  type Reasoning,
  forcesTool,
  prepareRequest,
  Request,
  Response,
  schemaRejection,
  sentOutput,
  sentTools,
  Streamer,
  ToolCall,
  withAllowedTools,
} from '@aeye/core';
import {
  BedrockClient,
  BedrockClientConfig,
  type FoundationModelSummary,
  GetAccountDataRetentionCommand,
  GetModelInvocationLoggingConfigurationCommand,
  type InferenceProfileSummary,
  ListFoundationModelsCommand,
  ListInferenceProfilesCommand,
  type LoggingConfig,
} from '@aws-sdk/client-bedrock';
import {
  AudioFormat,
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseCommandInput,
  ConverseStreamCommand,
  type GuardrailStreamConfiguration,
  InvokeModelCommand,
  InvokeModelWithBidirectionalStreamCommand,
  Message as BedrockMessage,
  type OutputFormat,
  type PerformanceConfigLatency,
  Tool as BedrockTool,
  ToolChoice as BedrockToolChoice,
} from '@aws-sdk/client-bedrock-runtime';
import { convertAWSModel } from './common.js';
import { pickProfile, regionEntries, withoutVariantSuffix, type BedrockRegionEntry } from './region.js';
import { awsEmbeddingCalls, awsEmbeddingFamily, parseAWSEmbeddings } from './embeddings.js';
import { sonicTranscribe } from './live.js';
import { AWS_SCHEMA_DEFAULTS, awsModelOptions } from './models.js';
import {
  BEDROCK_PROVIDER,
  contentBlockChunk,
  endChunk,
  type ConverseSetting,
  refusedSettings,
  toAudioPart,
  streamChunk,
  toAssistantBlocks,
  toBedrockServiceTier,
  toContentBlocks,
  toDocument,
  toReasoningRequest,
  toSystemBlocks,
  toToolResultBlocks,
  withoutCachePoints,
} from './converse.js';
import { AWSAuthError, AWSContextWindowError, AWSError, AWSQuotaError, AWSRateLimitError, type ModelFamilyConfig } from './types.js';

// ============================================================================
// AWS Bedrock Provider Configuration
// ============================================================================

/**
 * Resolve the full ModelInfo for the request when available.
 *
 * BaseAPI injects `selected.model` into `ctx.metadata.model` after model
 * selection; on the standard execution path we read strict-format and
 * reasoning declarations from there. Returns undefined when no ModelInfo is
 * available (the convert call then falls back to LENIENT — silent best-effort).
 */
function pickAwsModelInfo(model: Model, ctx: AIContextAny | undefined): ModelInfo | undefined {
  if (isModelInfo(model)) {
    return model;
  }
  const selected = ctx?.metadata?.model;
  // An inference profile id (e.g. us.anthropic...) ends with the model id
  return selected && isModelInfo(selected) && (selected.id === model.id || model.id.endsWith(`.${selected.id}`))
    ? selected
    : undefined;
}

/**
 * Bedrock errors that mean the credentials aren't accepted.
 */
const AUTH_ERRORS = new Set(['UnrecognizedClientException', 'InvalidSignatureException', 'AccessDeniedException', 'ExpiredTokenException']);

/**
 * Bedrock errors that clear up when retried later.
 */
const RATE_LIMIT_ERRORS = new Set(['ThrottlingException', 'TooManyRequestsException', 'ServiceUnavailableException']);

/**
 * Messages Bedrock models reject an over-long prompt with, such as "Input is
 * too long for requested model", "prompt is too long: 210000 tokens > 200000
 * maximum" or Nova's "Input Tokens Exceeded".
 */
const CONTEXT_WINDOW_ERROR = /context (length|window)|token limit|too long|too many (input )?tokens|input tokens exceed/i;

/**
 * How Bedrock rejects a model id it serves in the region only through an
 * inference profile.
 */
const PROFILE_REQUIRED = /on-demand throughput isn.t supported/i;

/**
 * A model as the client region serves it ({@link AWSBedrockProvider.discoverModels}).
 */
export interface BedrockRegionModel extends ModelInfo {
  /** The id to send in this region: the base id on demand, else the region's own geography profile, else global. */
  id: string;
  metadata: {
    [key: string]: unknown;
    /** The model's own (base) id. */
    modelId: string;
    /** Callable by its base id. */
    onDemand: boolean;
    /** The system-defined, active inference profiles that serve it in this region. */
    profiles: string[];
    /** The registry model it was matched with (by id, else by id without a variant suffix such as `:128k`). */
    registryId?: string;
    /** Callable in this region, as sent by `id`. */
    inRegion: true;
    /** The same as `profiles`. */
    inferenceIds: string[];
  };
}

/**
 * What {@link AWSBedrockProvider.discoverModels} found.
 */
export interface BedrockDiscovery {
  /** The models this account can call in the client region. */
  models: BedrockRegionModel[];
  /** Base and registry ids to the id each is sent by in this region. */
  aliases: Map<string, string>;
}

/**
 * Whether zero data retention holds for the account in the client region
 * ({@link AWSBedrockProvider.zdrStatus}).
 */
export interface BedrockZDRStatus {
  /** Zero data retention holds: feed it to `privacy.zdrAccount`. */
  held: boolean;
  /** Model invocation logging: `on` when it delivers any data anywhere, `unknown` when it couldn't be read. */
  logging: 'on' | 'off' | 'unknown';
  /** The account's data retention mode (`none`, `default`, `aws_review`, `provider_data_share`, `inherit`), when it could be read. */
  retentionMode?: string;
  /** Why it doesn't hold, or what it rests on when it couldn't be checked. */
  reason?: string;
}

/**
 * Whether a model invocation logging configuration delivers data: a
 * destination and any data type delivered (a destination with no data type
 * stated counts as delivering).
 */
function loggingDelivers(config: LoggingConfig | undefined): boolean {
  if (!config || !(config.cloudWatchConfig?.logGroupName || config.s3Config?.bucketName)) {
    return false;
  }
  const delivered = [config.textDataDeliveryEnabled, config.imageDataDeliveryEnabled, config.embeddingDataDeliveryEnabled, config.videoDataDeliveryEnabled, config.audioDataDeliveryEnabled];
  return delivered.some(d => d === true) || delivered.every(d => d === undefined);
}

/**
 * Every page of a paginated Bedrock listing.
 */
async function allPages<T>(page: (nextToken: string | undefined) => Promise<{ items?: T[]; nextToken?: string }>): Promise<T[]> {
  const items: T[] = [];
  let token: string | undefined;
  do {
    const result = await page(token);
    items.push(...(result.items ?? []));
    token = result.nextToken;
  } while (token);
  return items;
}

/**
 * Hook called before a request is made to the provider.
 *
 * @template TRequest - The request type
 * @template TCommand - The AWS command type
 * @param request - The request object
 * @param command - The AWS SDK command being sent
 * @param ctx - The context object
 */
export type PreRequestHook<TRequest = any, TCommand = any> = (
  request: TRequest,
  command: TCommand,
  ctx: AIContextAny
) => void | Promise<void>;

/**
 * Hook called after a response is received from the provider.
 *
 * @template TRequest - The request type
 * @template TCommand - The AWS command type
 * @template TResponse - The response type
 * @param request - The request object
 * @param command - The AWS SDK command that was sent
 * @param response - The response object
 * @param ctx - The context object
 */
export type PostRequestHook<TRequest = any, TCommand = any, TResponse = any> = (
  request: TRequest,
  command: TCommand,
  response: TResponse,
  ctx: AIContextAny
) => void | Promise<void>;

/**
 * Hooks for different operation types.
 */
export interface AWSBedrockHooks {
  // Chat completion hooks (using Converse API); transcription is a chat call, and reports here too
  chat?: {
    beforeRequest?: PreRequestHook<Request, ConverseCommand | ConverseStreamCommand>;
    afterRequest?: PostRequestHook<Request, ConverseCommand | ConverseStreamCommand, Response>;
  };
  // Image generation hooks
  imageGenerate?: {
    beforeRequest?: PreRequestHook<ImageGenerationRequest, InvokeModelCommand>;
    afterRequest?: PostRequestHook<ImageGenerationRequest, InvokeModelCommand, ImageGenerationResponse>;
  };
  // Embedding hooks
  embed?: {
    beforeRequest?: PreRequestHook<EmbeddingRequest, InvokeModelCommand>;
    afterRequest?: PostRequestHook<EmbeddingRequest, InvokeModelCommand, EmbeddingResponse>;
  };
}

/**
 * Configuration options for the AWS Bedrock provider.
 *
 * Credentials are automatically discovered using the AWS SDK credential chain:
 * 1. Environment variables (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY)
 * 2. Shared credentials file (~/.aws/credentials)
 * 3. IAM roles (when running on EC2, ECS, Lambda, etc.)
 *
 * @example
 * ```typescript
 * const config: AWSBedrockConfig = {
 *   region: 'us-east-1', // Optional, defaults to AWS_REGION env var
 *   // Credentials are picked up automatically from environment
 * };
 * ```
 *
 * @example With a Bedrock API key
 * ```typescript
 * const config: AWSBedrockConfig = { region: 'us-east-1', apiKey: process.env.AWS_BEARER_TOKEN_BEDROCK! };
 * ```
 *
 * @example With explicit credentials
 * ```typescript
 * const config: AWSBedrockConfig = {
 *   region: 'us-west-2',
 *   credentials: {
 *     accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
 *     secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
 *   },
 * };
 * ```
 */
export interface AWSBedrockConfig {
  // AWS region (e.g., 'us-east-1', 'us-west-2')
  region?: string;
  /**
   * Zero data retention: `requireZDR` makes every call require it;
   * `zdrAccount` says the account's (or project's) data retention mode in
   * this Region is `none` (nothing written to durable storage or shared with
   * the model provider), without which a call that requires ZDR is refused.
   * Keep model invocation logging off too: it writes prompts to your S3 or
   * CloudWatch.
   */
  privacy?: ProviderPrivacy;
  // Optional explicit credentials (if not using default credential chain)
  credentials?: {
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
  };
  // Optional Bedrock API key, sent as `Authorization: Bearer <key>` (the SDK's
  // httpBearerAuth scheme) instead of signing with access keys. Wins over
  // `credentials` when both are given.
  apiKey?: string;
  // Optional HTTP handler for both Bedrock clients (a proxy, or a fake in tests)
  requestHandler?: BedrockClientConfig['requestHandler'];
  // Optional prefix for cross-region inference (e.g., 'us.', 'eu.', 'global.').
  // Without one, models Bedrock serves only through inference profiles use
  // the profile for the region's geography, or the global one.
  modelPrefix?: string;
  // Latency-optimized inference, for models that offer it
  latency?: PerformanceConfigLatency;
  // Guardrail applied to every chat request
  guardrail?: GuardrailStreamConfiguration;
  // Model family configurations
  modelFamilies?: Record<string, ModelFamilyConfig>;
  // Default models for different capabilities
  defaultModels?: {
    chat?: ModelInput;
    imageGenerate?: ModelInput;
    transcription?: ModelInput;
    embedding?: ModelInput;
  };
  // Hooks for intercepting requests and responses
  hooks?: AWSBedrockHooks;
}

// ============================================================================
// AWS Bedrock Provider Class
// ============================================================================

/**
 * AWS Bedrock provider implementation for the @aeye framework.
 *
 * Supports the full range of AWS Bedrock capabilities including:
 * - Chat completions with Claude, Llama, Mistral, Cohere, and more
 * - Image generation with Stability AI models
 * - Text embeddings with Amazon Titan
 * - Transcription with chat models that hear audio (Mistral Voxtral), and live with Nova Sonic
 * - Streaming responses
 *
 * Uses AWS SDK v3 for automatic credential discovery and management.
 *
 * @example Basic usage
 * ```typescript
 * import { AWSBedrockProvider } from '@aeye/aws';
 *
 * const provider = new AWSBedrockProvider({
 *   region: 'us-east-1',
 * });
 *
 * const executor = provider.createExecutor();
 * const response = await executor(
 *   {
 *     messages: [
 *       { role: 'user', content: 'Hello!' }
 *     ]
 *   },
 *   {},
 *   { model: 'anthropic.claude-3-sonnet-20240229-v1:0' }
 * );
 * ```
 */
export class AWSBedrockProvider implements Provider<AWSBedrockConfig> {
  readonly name: string = BEDROCK_PROVIDER;
  readonly config: AWSBedrockConfig;
  defaultMetadata?: Provider['defaultMetadata'];

  private bedrockClient: BedrockClient;
  private bedrockRuntimeClient: BedrockRuntimeClient;
  // Models found to need an inference profile in this region
  private profileOnly = new Set<string>();
  // Settings models were found to refuse in any request, by model id
  private refused = new Map<string, Set<ConverseSetting>>();
  // Ids to the id the client region serves each by, from its listings
  private regionIds = new Map<string, string>();

  constructor(config: AWSBedrockConfig) {
    this.config = config;
    
    const clientConfig = AWSBedrockProvider.convertConfig(config);

    this.bedrockClient = new BedrockClient(clientConfig);
    this.bedrockRuntimeClient = new BedrockRuntimeClient(clientConfig);
  }

  /**
   * Convert AWSBedrockConfig to BedrockClientConfig
   * 
   * @param config 
   * @returns 
   */
  private static convertConfig(config: AWSBedrockConfig): BedrockClientConfig {
    const clientConfig: BedrockClientConfig = {
      region: config.region || process.env.AWS_REGION || 'us-east-1',
    };
    if (config.requestHandler) {
      clientConfig.requestHandler = config.requestHandler;
    }
    if (config.apiKey) {
      clientConfig.token = { token: config.apiKey };
      clientConfig.authSchemePreference = ['httpBearerAuth'];
      return clientConfig;
    }
    if (config.credentials && config.credentials.accessKeyId && config.credentials.secretAccessKey) {
      clientConfig.credentials = {
        accessKeyId: config.credentials.accessKeyId,
        secretAccessKey: config.credentials.secretAccessKey,
        sessionToken: config.credentials.sessionToken,
      };
    }
    return clientConfig;
  }

  /**
   * Prepend model prefix if configured
   * 
   * @param modelId - The base model ID
   * @returns Model ID with prefix prepended if configured
   */
  private applyModelPrefix(modelId: string): string {
    if (this.config.modelPrefix) {
      return `${this.config.modelPrefix}${modelId}`;
    }
    return modelId;
  }

  // ============================================================================
  // Provider Interface Implementation
  // ============================================================================

  /**
   * List available models from AWS Bedrock
   */
  /**
   * List the models the client region can call, by their base ids (the
   * registry's): ListFoundationModels plus the models served there only
   * through an inference profile (ListInferenceProfiles), each with
   * `metadata.inRegion` (on demand) and `metadata.inferenceIds` (its
   * profiles there). Models listed only for provisioned throughput are left
   * out. Calls then use what the region said, with no retry by profile.
   * Without permission to list inference profiles, the foundation model
   * listing alone is returned, as it stands.
   */
  async listModels(config?: AWSBedrockConfig): Promise<ModelInfo[]> {
    const own = !config || JSON.stringify(config) === JSON.stringify(this.config);
    const client = own ? this.bedrockClient : new BedrockClient(AWSBedrockProvider.convertConfig(config!));
    let summaries: FoundationModelSummary[];
    try {
      summaries = await this.listFoundationModels(client);
    } catch (error) {
      throw new AWSError('Failed to list models', error as Error);
    }
    let profiles: InferenceProfileSummary[];
    try {
      profiles = await this.listInferenceProfiles(client);
    } catch {
      return summaries.map(m => convertAWSModel(m)).filter(m => !!m);
    }
    const entries = regionEntries(await client.config.region(), summaries, profiles);
    if (own) {
      this.learnRegion(entries);
    }
    return entries.map(entry => {
      const listed = this.listedModel(entry);
      return { ...listed, metadata: { ...listed.metadata, inRegion: entry.onDemand, inferenceIds: entry.profiles } };
    });
  }

  /**
   * The models this account can call in the client region, from
   * ListFoundationModels + ListInferenceProfiles (system-defined, active; a
   * profile's models from their ARNs), each by the id to send there (the
   * base id on demand, else the region's own geography profile, else
   * global), cross-referenced with `registry` (such as `awsModels` from
   * `@aeye/models`) by id, else by id without a variant suffix
   * (`:128k`). The registry's data fills what the listings don't say.
   *
   * Calls through this provider then send what the region said, by base or
   * registry id too, with no retry by profile.
   *
   * @throws {AWSError} When the region can't be listed (both listings are needed)
   */
  async discoverModels(options?: { registry?: readonly ModelInfo[]; signal?: AbortSignal }): Promise<BedrockDiscovery> {
    const signal = options?.signal;
    let summaries: FoundationModelSummary[];
    let profiles: InferenceProfileSummary[];
    try {
      [summaries, profiles] = await Promise.all([
        this.listFoundationModels(this.bedrockClient, signal),
        this.listInferenceProfiles(this.bedrockClient, signal),
      ]);
    } catch (error) {
      throw new AWSError('Failed to discover models', error as Error);
    }
    const entries = regionEntries(await this.bedrockClient.config.region(), summaries, profiles);
    const registry = new Map<string, ModelInfo>();
    for (const model of options?.registry ?? []) {
      registry.set(model.id, model);
    }

    const aliases = new Map<string, string>();
    const models = entries.map((entry): BedrockRegionModel => {
      const known = registry.get(entry.modelId) ?? registry.get(withoutVariantSuffix(entry.modelId));
      const base = known ?? this.listedModel(entry);
      aliases.set(entry.modelId, entry.sendId);
      if (known && known.id !== entry.modelId && !aliases.has(known.id)) {
        aliases.set(known.id, entry.sendId);
      }
      return {
        ...base,
        id: entry.sendId,
        metadata: {
          ...base.metadata,
          modelId: entry.modelId,
          onDemand: entry.onDemand,
          profiles: entry.profiles,
          registryId: known?.id,
          inRegion: true,
          inferenceIds: entry.profiles,
        },
      };
    });
    this.learnRegion(entries, aliases);
    return { models, aliases };
  }

  /**
   * Whether zero data retention holds for this account in the client
   * region, as Bedrock answers it:
   *
   * - model invocation logging (GetModelInvocationLoggingConfiguration)
   *   delivering any data anywhere: it doesn't;
   * - the account's data retention mode (GetAccountDataRetention): `none`
   *   holds, any other mode doesn't, and `inherit` or an unreadable mode
   *   falls back to `privacy.zdrAccount`;
   * - logging that can't be read with mode `none` falls back to
   *   `privacy.zdrAccount` too.
   *
   * Nothing changes on its own: feed `held` to `privacy.zdrAccount`.
   */
  async zdrStatus(options?: { signal?: AbortSignal }): Promise<BedrockZDRStatus> {
    const abortSignal = options?.signal;
    const [logged, retained] = await Promise.allSettled([
      this.bedrockClient.send(new GetModelInvocationLoggingConfigurationCommand({}), { abortSignal }),
      this.bedrockClient.send(new GetAccountDataRetentionCommand({}), { abortSignal }),
    ]);
    abortSignal?.throwIfAborted();
    const logging = logged.status === 'rejected' ? 'unknown' : loggingDelivers(logged.value.loggingConfig) ? 'on' : 'off';
    const retentionMode = retained.status === 'fulfilled' ? retained.value.mode : undefined;
    const attested = this.config.privacy?.zdrAccount === true;
    const status = (held: boolean, reason?: string): BedrockZDRStatus => ({ held, logging, ...(retentionMode ? { retentionMode } : {}), ...(reason ? { reason } : {}) });

    if (logging === 'on') {
      return status(false, 'model invocation logging delivers prompts or outputs to CloudWatch or S3');
    }
    if (retentionMode && retentionMode !== 'none' && retentionMode !== 'inherit') {
      return status(false, `the account's data retention mode is ${retentionMode}, not none`);
    }
    if (retentionMode === 'none' && logging === 'off') {
      return status(true);
    }
    const unchecked = [
      logging === 'unknown' ? 'the model invocation logging configuration could not be read' : undefined,
      retentionMode === 'inherit' ? 'the data retention mode is inherited' : retentionMode ? undefined : 'the data retention mode could not be read',
    ].filter(Boolean).join(' and ');
    return status(attested, attested ? `${unchecked}; held on privacy.zdrAccount` : `${unchecked}, and privacy.zdrAccount is not set`);
  }

  /**
   * Every foundation model the client region lists.
   */
  private async listFoundationModels(client: BedrockClient, abortSignal?: AbortSignal): Promise<FoundationModelSummary[]> {
    const response = await client.send(new ListFoundationModelsCommand({}), { abortSignal });
    return (response.modelSummaries ?? []).filter(m => m.modelId);
  }

  /**
   * Every system-defined inference profile the client region lists.
   */
  private listInferenceProfiles(client: BedrockClient, abortSignal?: AbortSignal): Promise<InferenceProfileSummary[]> {
    return allPages(async nextToken => {
      const response = await client.send(new ListInferenceProfilesCommand({ typeEquals: 'SYSTEM_DEFINED', maxResults: 1000, nextToken }), { abortSignal });
      return { items: response.inferenceProfileSummaries, nextToken: response.nextToken };
    });
  }

  /**
   * A region's model as listed: its ListFoundationModels entry, or, for a
   * model served there only through profiles, just its id (the model data
   * fills the rest).
   */
  private listedModel(entry: BedrockRegionEntry): ModelInfo {
    return (entry.summary && convertAWSModel(entry.summary)) || {
      provider: 'aws',
      id: entry.modelId,
      name: entry.modelId,
      capabilities: new Set(),
      tier: 'flagship',
      contextWindow: 0,
      pricing: {},
      metadata: {},
    };
  }

  /**
   * Remember the ids the client region serves its models by.
   */
  private learnRegion(entries: readonly BedrockRegionEntry[], aliases?: ReadonlyMap<string, string>): void {
    for (const entry of entries) {
      this.regionIds.set(entry.modelId, entry.sendId);
    }
    for (const [id, sendId] of aliases ?? []) {
      this.regionIds.set(id, sendId);
    }
  }

  /**
   * Check if AWS Bedrock is accessible
   */
  async checkHealth(config?: AWSBedrockConfig): Promise<boolean> {
    
    try {
      const client = config && JSON.stringify(config) !== JSON.stringify(this.config)
        ? new BedrockClient(AWSBedrockProvider.convertConfig(config)) 
        : this.bedrockClient;

      const command = new ListFoundationModelsCommand({});
      await client.send(command);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Create an executor for chat completion requests
   */
  /**
   * How Bedrock holds zero data retention: only for an account or project
   * whose data retention mode is `none` (`privacy.zdrAccount`); there is no
   * request parameter.
   */
  protected zdrPolicy(config: AWSBedrockConfig): ZDRPolicy {
    return { provider: this.name, by: 'account', account: config.privacy?.zdrAccount === true };
  }

  /**
   * Why a model can't be called with zero data retention here, or undefined
   * when it can.
   */
  zdrRefusal = (model: ModelInfo, config?: AWSBedrockConfig): string | undefined =>
    zdrRefusal(model, this.zdrPolicy({ ...this.config, ...config }));

  /**
   * Whether the config requires zero data retention for every call.
   */
  requiresZDR = (config?: AWSBedrockConfig): boolean =>
    ({ ...this.config, ...config }).privacy?.requireZDR === true;

  /**
   * Refuse a call that requires zero data retention when its model can't
   * keep it, before anything is sent.
   */
  private checkZDR(modelInput: ModelInput, ctx: AIContextAny, metadata: AIMetadataAny | undefined, config: AWSBedrockConfig): void {
    if (!zdrRequested(ctx.metadata, metadata) && !this.requiresZDR(config)) {
      return;
    }
    const model = getModel(modelInput)!;
    const info = [modelInput, ctx.metadata?.model, metadata?.model].find((m): m is ModelInfo => !!m && typeof m === 'object' && isModelInfo(m) && m.id === model.id);
    assertZDR(this.name, model.id, zdrRefusal(info ?? { id: model.id }, this.zdrPolicy(config)));
  }

  createExecutor(config?: AWSBedrockConfig): Executor<AIContextAny, AIMetadataAny> {
    const effectiveConfig = { ...this.config, ...config };
    const self = this;

    return async (request: Request, ctx: AIContextAny, metadata?: AIMetadataAny): Promise<Response> => {
      const modelInput = request.model || ctx.metadata?.model || metadata?.model || effectiveConfig.defaultModels?.chat;
      if (!modelInput) {
        throw new AWSError('Model is required for AWS Bedrock requests');
      }
      self.checkZDR(modelInput, ctx, metadata, effectiveConfig);
      // The request's schemas are planned for the model when it's converted
      return self.executeWithConverse(modelInput, request, ctx);
    };
  }

  /**
   * Create a streamer for streaming chat completion requests
   */
  createStreamer(config?: AWSBedrockConfig): Streamer<AIContextAny, AIMetadataAny> {
    const effectiveConfig = { ...this.config, ...config };
    const self = this;

    return async function* (
      request: Request,
      ctx: AIContextAny,
      metadata?: AIMetadataAny
    ): AsyncGenerator<Chunk> {
      const modelInput = request.model || ctx.metadata?.model || metadata?.model || effectiveConfig.defaultModels?.chat;
      if (!modelInput) {
        throw new AWSError('Model is required for AWS Bedrock requests');
      }
      self.checkZDR(modelInput, ctx, metadata, effectiveConfig);
      yield* self.streamWithConverse(modelInput, request, ctx);
    };
  }

  // ============================================================================
  // Unified Converse API Implementation
  // ============================================================================

  /**
   * The id to call a chat model by. A configured `modelPrefix` picks a
   * cross-region inference profile. Otherwise what the client region's
   * listings said (`listModels` / `discoverModels`) wins; failing that, a
   * model Bedrock serves only through inference profiles (per the registry,
   * or as Bedrock answered an earlier call in this region) uses the profile
   * for the client region's geography, most local first (`jp.` before
   * `apac.` in Tokyo), or the global one.
   */
  private async resolveModelId(id: string, info: ModelInfo | undefined): Promise<string> {
    const prefix = this.config.modelPrefix;
    if (prefix) {
      return id.startsWith(prefix) ? id : `${prefix}${id}`;
    }
    const known = this.regionIds.get(id);
    if (known) {
      return known;
    }
    if (info?.metadata?.inRegion !== false && !this.profileOnly.has(id)) {
      return id;
    }
    const listed = info?.metadata?.inferenceIds;
    const profiles = Array.isArray(listed) ? listed.filter((p): p is string => typeof p === 'string') : [];
    return pickProfile(id, await this.bedrockRuntimeClient.config.region(), profiles);
  }

  /**
   * Make a chat call, and when Bedrock answers that the model needs an
   * inference profile in this region (the registry's `inRegion` holds for
   * the region it was gathered in), make it again by profile.
   */
  private async byProfileWhenRequired<T>(id: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (this.config.modelPrefix || this.profileOnly.has(id) || this.regionIds.has(id) || !(error instanceof Error && PROFILE_REQUIRED.test(error.message))) {
        throw error;
      }
      this.profileOnly.add(id);
      return call();
    }
  }

  /**
   * Make a chat call, and when the model refuses an optional setting
   * (`temperature`, `topP`, stop sequences, the service tier), make it again
   * without it. The model data (`supportedParameters`) already keeps settings
   * a model doesn't take off the wire; this is for a call without that data (a
   * model called by id alone, or newer than the data). What a model refuses in
   * any request is left out of its later calls.
   */
  private async withoutRefusedSettings<T>(model: Model, request: Request, ctx: AIContextAny, call: (input: Omit<ConverseCommandInput, 'guardrailConfig'>) => Promise<T>): Promise<T> {
    const omitted = new Set(this.refused.get(model.id));
    for (;;) {
      let sent = new Set<ConverseSetting>();
      try {
        return await this.byProfileWhenRequired(model.id, async () => {
          const { serviceTier, inferenceConfig = {}, ...input } = await this.convertRequestToConverse(model, request, ctx);
          const inference = { ...inferenceConfig };
          const tier = omitted.has('serviceTier') ? undefined : serviceTier;
          for (const setting of ['temperature', 'topP', 'stopSequences'] as const) {
            if (omitted.has(setting)) inference[setting] = undefined;
          }
          sent = new Set((['temperature', 'topP', 'stopSequences'] as const).filter(setting => inference[setting] !== undefined));
          if (tier) sent.add('serviceTier');
          return call({ ...input, inferenceConfig: inference, serviceTier: tier });
        });
      } catch (error) {
        // Only settings that were sent are named, so each try sends fewer and this ends
        const refusal = refusedSettings(error, sent);
        if (!refusal) {
          throw error;
        }
        for (const setting of refusal.settings) {
          omitted.add(setting);
        }
        if (refusal.always) {
          this.refused.set(model.id, new Set([...this.refused.get(model.id) ?? [], ...refusal.settings]));
        }
      }
    }
  }

  /**
   * Build the Converse input from a generic @aeye/core Request, without the
   * guardrail, whose shape differs between Converse and ConverseStream.
   */
  private async convertRequestToConverse(model: Model, request: Request, ctx?: AIContextAny): Promise<Omit<ConverseCommandInput, 'guardrailConfig'>> {
    const info = pickAwsModelInfo(model, ctx);
    const modelId = await this.resolveModelId(model.id, info);
    // The request's schemas, planned for the model as the OpenAI provider
    // plans them: strict slots, Anthropic's request totals, prompt text for
    // an output Converse can't take.
    // Only what the model takes goes on the wire (its supportedParameters); a model without schema data is planned lenient,
    // and Converse takes no structured output without strict, so non-strict output goes as prompt text.
    const options = awsModelOptions(info);
    request = supportedRequest(request, info).request;
    const planned = await prepareRequest(request, info ?? { id: model.id, provider: this.name }, { speaks: this.supportedStrictFamilies, defaults: AWS_SCHEMA_DEFAULTS, nonStrictOutput: false });
    // Bedrock can't limit which tools a model calls, so only the allowed ones are sent
    const allowed = withAllowedTools(planned);
    // A model that rejects a forced tool choice (Claude that always thinks) is
    // offered only the forced tools instead
    const choice = allowed.toolChoice;
    const offered = !options.forcedToolChoice && forcesTool(choice)
      ? withAllowedTools({ ...allowed, toolChoice: { allowed: typeof choice === 'object' && 'tool' in choice ? [choice.tool] : (allowed.tools ?? []).map(tool => tool.name) } })
      : allowed;
    const toolConfig = this.convertToolsToConverse(offered);
    const textFormat = this.convertResponseFormat(planned);
    // A schema Converse can't take natively (not strict) goes in the prompt
    const sent = typeof planned.responseFormat === 'object' && !textFormat ? deliverSchema(planned, 'prompt') : planned;
    const maxTokens = request.maxTokens ?? (info ?? model).maxOutputTokens;
    const reasoning = toReasoningRequest(options, request.reason, info?.reasoningEfforts, maxTokens, forcesTool(offered.toolChoice));
    const fields = reasoning.fields || request.extra ? { ...reasoning.fields, ...request.extra } : undefined;
    const messages = await this.convertMessagesToConverse(sent);
    const system = await toSystemBlocks(sent.messages);
    // Models the registry prices no cache reads for reject cache points
    const caches = !info || info.pricing.text?.cached !== undefined;

    return {
      modelId,
      messages: caches ? messages : messages.map(message => ({ ...message, content: withoutCachePoints(message.content) })),
      system: caches ? system : withoutCachePoints(system),
      inferenceConfig: {
        maxTokens,
        temperature: request.temperature,
        // A model that takes one sampling setting or the other is sent the temperature
        topP: options.samplingTogether || request.temperature === undefined ? request.topP : undefined,
        stopSequences: request.stop
          ? Array.isArray(request.stop) ? request.stop : [request.stop]
          : undefined,
        ...reasoning.cleared,
      },
      toolConfig,
      outputConfig: textFormat || reasoning.effort ? { textFormat, effort: reasoning.effort } : undefined,
      serviceTier: toBedrockServiceTier(request.serviceTier),
      performanceConfig: this.config.latency && { latency: this.config.latency },
      requestMetadata: request.metadata,
      additionalModelRequestFields: fields,
    };
  }

  /**
   * Execute a non-streaming chat completion using the Converse API.
   */
  private async executeWithConverse(modelInput: ModelInput, request: Request, ctx: AIContextAny): Promise<Response> {
    const model = getModel(modelInput);
    const guardrail = this.config.guardrail;

    try {
      const { command, response } = await this.withoutRefusedSettings(model, request, ctx, async input => {
        const command = new ConverseCommand({
          ...input,
          guardrailConfig: guardrail && { guardrailIdentifier: guardrail.guardrailIdentifier, guardrailVersion: guardrail.guardrailVersion, trace: guardrail.trace },
        });
        await this.config.hooks?.chat?.beforeRequest?.(request, command, ctx);
        return { command, response: await this.bedrockRuntimeClient.send(command) };
      });
      const result = getResponseFromChunks([
        ...(response.output?.message?.content ?? []).map(contentBlockChunk),
        endChunk(response.stopReason, response.usage, response.serviceTier),
      ], modelInput);

      await this.config.hooks?.chat?.afterRequest?.(request, command, result, ctx);

      return result;
    } catch (error: any) {
      this.handleAWSError(error, request);
      throw error;
    }
  }

  /**
   * Execute a streaming chat completion using the Converse Stream API.
   */
  private async* streamWithConverse(modelInput: ModelInput, request: Request, ctx: AIContextAny): AsyncGenerator<Chunk> {
    const model = getModel(modelInput);

    try {
      const { command, response } = await this.withoutRefusedSettings(model, request, ctx, async input => {
        const command = new ConverseStreamCommand({ ...input, guardrailConfig: this.config.guardrail });
        await this.config.hooks?.chat?.beforeRequest?.(request, command, ctx);
        return { command, response: await this.bedrockRuntimeClient.send(command) };
      });

      if (!response.stream) {
        throw new AWSError('No stream in streaming response');
      }

      // Tool calls in progress, by content block index
      const calls = new Map<number, ToolCall>();
      const chunks: Chunk[] = [];
      try {
        for await (const event of response.stream) {
          const chunk = streamChunk(event, calls);
          if (chunk) {
            chunks.push(chunk);
            yield chunk;
          }
        }
      } finally {
        await this.config.hooks?.chat?.afterRequest?.(request, command, getResponseFromChunks(chunks, modelInput), ctx);
      }
    } catch (error: any) {
      this.handleAWSError(error, request);
      throw error;
    }
  }

  /**
   * Convert @aeye/core messages to AWS Bedrock Converse API message format.
   * Filters out system messages (handled via toSystemBlocks).
   * Merges consecutive messages with the same role as required by the API.
   */
  private async convertMessagesToConverse(request: Request): Promise<BedrockMessage[]> {
    // An assistant turn split across messages replays its reasoning once
    const replayed = new Set<Reasoning>();
    const rawMessages = await Promise.all(request.messages.map(async (msg): Promise<BedrockMessage | undefined> => {
      switch (msg.role) {
        case 'system':
          return undefined;
        case 'user':
          return { role: 'user', content: await toContentBlocks(msg.content) };
        case 'assistant':
          return { role: 'assistant', content: await toAssistantBlocks(msg, replayed) };
        case 'tool':
          return { role: 'user', content: await toToolResultBlocks(msg) };
      }
    }));

    // Merge consecutive messages with the same role (required by Converse API)
    const merged: BedrockMessage[] = [];
    for (const msg of rawMessages) {
      if (!msg?.content?.length) {
        continue;
      }
      const last = merged[merged.length - 1];
      if (last && last.role === msg.role) {
        last.content = [...(last.content ?? []), ...msg.content];
      } else {
        merged.push(msg);
      }
    }

    // Ensure there is at least one user message
    if (merged.length === 0) {
      merged.push({ role: 'user', content: [{ text: 'Perform the requested operation.' }] });
    }

    return merged;
  }

  /**
   * Convert @aeye/core tool definitions to AWS Bedrock Converse API tool format.
   *
   * Strict-tool support is best-effort and per-model: the request is
   * planned for the model (`prepareRequest`). Bedrock surfaces both
   * Anthropic-family Claude models and (in some regions) OpenAI-shaped
   * tools. Models without strict support get their family's non-strict
   * rendering, and models without a family Bedrock speaks the lenient one.
   * Tools rendered strict are sent with Converse's `strict` flag, which
   * constrains the model's calls to the schema; the prompt decodes each call
   * through the same plan.
   *
   * Anthropic enforces per-request limits (20 strict tools, 24 optional
   * params, 16 union types across the whole request): the plan fits the
   * request to them, the least wanted tools going non-strict (still
   * validated) rather than failing the API call.
   *
   * Converse has no free-text tools, so those go as their one-field function
   * with any grammar in the description. It has no `none` choice either, so
   * tools are left out then, unless the conversation already used them
   * (Converse rejects tool blocks without a tool config).
   */
  private convertToolsToConverse(
    request: Request,
  ): ConverseCommandInput['toolConfig'] {
    if (!request.tools || request.tools.length === 0) return undefined;
    const choice = request.toolChoice;
    if (choice === 'none' && !request.messages.some(m => m.role === 'tool' || m.toolCalls?.length)) return undefined;

    const tools = sentTools(request).map((tool): BedrockTool => ({
      toolSpec: {
        name: tool.name,
        description: tool.definition ? describeTool(tool.definition) : tool.description,
        inputSchema: {
          json: toDocument(JSON.stringify(tool.parameters)),
        },
        strict: tool.strict || undefined,
      },
    }));

    const toolChoice: BedrockToolChoice | undefined =
      choice === 'auto' ? { auto: {} }
      : choice === 'required' ? { any: {} }
      : typeof choice === 'object' && 'tool' in choice ? { tool: { name: choice.tool } }
      : undefined;

    return { tools, toolChoice };
  }

  /**
   * Convert a schema response format to Converse structured output. Converse
   * rejects schemas outside its strict subset, so a schema goes only when the
   * plan rendered it strict; otherwise it goes in the prompt. Plain JSON has
   * no Converse mode.
   */
  private convertResponseFormat(request: Request): OutputFormat | undefined {
    const output = sentOutput(request);
    if (!output?.strict) return undefined;

    return {
      type: 'json_schema',
      structure: {
        jsonSchema: { name: 'response', schema: JSON.stringify(output.schema) },
      },
    };
  }

  /**
   * The schema families (`@aeye/schema` profiles) this provider can speak
   * through Bedrock. Defaults to `['openai', 'anthropic', 'google']` — Bedrock
   * surfaces all three. Subclasses can extend to accept custom registered
   * families.
   */
  protected supportedStrictFamilies: ReadonlySet<string> = new Set<string>(['openai', 'anthropic', 'google']);

  // ============================================================================
  // Image Generation (Stability AI)
  // ============================================================================

  generateImage: Provider['generateImage'] = async (request, ctx, config: AWSBedrockConfig) => {
    const effectiveConfig = { ...this.config, ...config };
    const model = getModel(request.model || effectiveConfig.defaultModels?.imageGenerate);
    
    if (!model) {
      throw new AWSError('Model is required for image generation');
    }
    this.checkZDR(model, ctx, undefined, effectiveConfig);

    // Parse size string (e.g., "1024x1024")
    let width = 1024;
    let height = 1024;
    if (request.size) {
      const sizeMatch = request.size.match(/^(\d+)x(\d+)$/);
      if (sizeMatch) {
        width = parseInt(sizeMatch[1], 10);
        height = parseInt(sizeMatch[2], 10);
      }
    }

    const body = {
      text_prompts: [
        {
          text: request.prompt,
          weight: 1,
        },
      ],
      cfg_scale: 7,
      steps: 30,
      seed: request.seed,
      width,
      height,
    };

    try {
      const command = new InvokeModelCommand({
        modelId: this.applyModelPrefix(model.id),
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify(body),
      });

      // Call pre-request hook with command
      await effectiveConfig.hooks?.imageGenerate?.beforeRequest?.(request, command, ctx);

      const response = await this.bedrockRuntimeClient.send(command);
      const responseBody = JSON.parse(new TextDecoder().decode(response.body));

      const images = responseBody.artifacts?.map((artifact: any) => ({
        url: `data:image/png;base64,${artifact.base64}`,
        base64: artifact.base64,
        revisedPrompt: undefined,
      })) || [];

      const result = {
        images,
        model,
      };

      // Call post-request hook with command
      await effectiveConfig.hooks?.imageGenerate?.afterRequest?.(request, command, result, ctx);

      return result;
    } catch (error: any) {
      this.handleAWSError(error);
      throw error;
    }
  };

  // ============================================================================
  // Transcription (recordings: chat models that hear, such as Voxtral; live: Nova Sonic)
  // ============================================================================

  /**
   * The model a transcription goes to. Its data says whether it can do it:
   * `hearing` for any transcription, and `transcribeLive` for which kind.
   * Refused before anything is sent when it can't, or can't keep a zero data
   * retention call; a model with no data is tried.
   */
  private transcriptionModel(request: TranscriptionRequest | LiveTranscriptionRequest, ctx: AIContextAny, config: AWSBedrockConfig, live: boolean): ModelInput {
    const modelInput = request.model || ctx.metadata?.model || config.defaultModels?.transcription;
    if (!modelInput) {
      throw new AWSError('Model is required for transcription');
    }
    this.checkZDR(modelInput, ctx, undefined, config);
    const model = getModel(modelInput);
    const info = pickAwsModelInfo(model, ctx);
    if (info && !info.capabilities.has('hearing')) {
      throw new AWSError(`${model.id} can't transcribe`);
    }
    if (info && live !== (transcriptionStreaming(info) === 'live')) {
      throw new AWSError(live ? `${model.id} hears only whole recordings, not live audio` : `${model.id} hears only live audio, not recordings`);
    }
    return modelInput;
  }

  /**
   * A transcription as the chat call that makes it: the recording, then what
   * to do with it.
   */
  private async transcriptionCall(request: TranscriptionRequest, ctx: AIContextAny, config?: AWSBedrockConfig): Promise<{ model: ModelInput; chat: Request }> {
    const modelInput = this.transcriptionModel(request, ctx, { ...this.config, ...config }, false);
    const audio = await toAudioPart(request.audio).catch((error: Error) => {
      throw new AWSError('The audio to transcribe could not be read', error);
    });
    if (!audio) {
      throw new AWSError(`The audio to transcribe is in a format Bedrock doesn't take, or one that can't be told; it takes ${Object.values(AudioFormat).join(', ')}`);
    }
    const instruction = [
      'Transcribe the speech in this audio verbatim. Reply with only the transcript.',
      request.language && `The language is ${request.language}.`,
      request.prompt && `Context: ${request.prompt}`,
    ].filter(Boolean).join(' ');
    return {
      model: modelInput,
      chat: {
        messages: [{ role: 'user', content: [audio, { type: 'text', content: instruction }] }],
        // The same words each time, unless asked otherwise
        temperature: request.temperature ?? 0,
        extra: request.extra,
      },
    };
  }

  /**
   * Refuse a transcript that isn't whole.
   */
  private checkTranscript(finishReason: FinishReason | undefined): void {
    if (finishReason === 'length') {
      throw new AWSError('The transcript was cut off at the model\'s output limit; send the audio in shorter pieces');
    }
    if (finishReason === 'content_filter') {
      throw new AWSError('The transcript was blocked by a content filter');
    }
  }

  /**
   * Transcribe audio with a chat model that hears it. The answer is plain
   * text: Converse gives no timing, so there are no segments, and
   * `responseFormat` and `timestampGranularities` change nothing.
   */
  transcribe: Provider['transcribe'] = async (request, ctx, config?: AWSBedrockConfig): Promise<TranscriptionResponse> => {
    const { model, chat } = await this.transcriptionCall(request, ctx, config);
    const response = await this.executeWithConverse(model, chat, ctx);
    this.checkTranscript(response.finishReason);
    return { text: response.content.trim(), model, usage: response.usage };
  };

  /**
   * Transcribe audio, streaming the text as the model writes it.
   */
  transcribeStream: Provider['transcribeStream'] = async function* (this: AWSBedrockProvider, request: TranscriptionRequest, ctx: AIContextAny, config?: AWSBedrockConfig): AsyncIterable<TranscriptionChunk> {
    const { model, chat } = await this.transcriptionCall(request, ctx, config);
    const chunks: Chunk[] = [];
    for await (const chunk of this.streamWithConverse(model, chat, ctx)) {
      chunks.push(chunk);
      if (chunk.content) {
        yield { delta: chunk.content };
      }
    }
    const response = getResponseFromChunks(chunks, model);
    this.checkTranscript(response.finishReason);
    yield { text: response.content.trim(), model, usage: response.usage };
  };

  /**
   * Transcribe audio while it is recorded, with a model that hears it live
   * (Nova Sonic, see `live.ts`): its text comes after each pause.
   */
  transcribeLive: Provider['transcribeLive'] = async function* (this: AWSBedrockProvider, request: LiveTranscriptionRequest, ctx: AIContextAny, config?: AWSBedrockConfig): AsyncIterable<TranscriptionChunk> {
    const modelInput = this.transcriptionModel(request, ctx, { ...this.config, ...config }, true);
    if (this.config.apiKey) {
      throw new AWSError('Bedrock takes no API key for live audio (InvokeModelWithBidirectionalStream); use access keys or a role');
    }
    const { id } = getModel(modelInput);
    const modelId = await this.resolveModelId(id, pickAwsModelInfo(getModel(modelInput), ctx));
    const session = request.extra?.session;
    try {
      yield* sonicTranscribe({
        model: id,
        audio: request.audio.chunks,
        sampleRate: request.audio.sampleRate,
        language: request.language,
        prompt: request.prompt,
        signal: ctx.signal,
        ...(session && typeof session === 'object' ? { session: session as Record<string, unknown> } : {}),
        open: async (body) => {
          const response = await this.bedrockRuntimeClient.send(new InvokeModelWithBidirectionalStreamCommand({ modelId, body }), { abortSignal: ctx.signal });
          if (!response.body) {
            throw new AWSError('No stream in live transcription');
          }
          return response.body;
        },
      });
    } catch (error: any) {
      if (error instanceof AWSError || ctx.signal?.aborted) {
        throw error;
      }
      this.handleAWSError(error);
    }
  };

  // ============================================================================
  // Embeddings (Titan, Titan Multimodal, Nova Multimodal, Cohere Embed)
  // ============================================================================

  /**
   * Embed texts and, with a multimodal model, images. A request becomes one
   * InvokeModel call per input (Cohere: per batch of texts, per image); the
   * hooks run around each call.
   */
  embed: Provider['embed'] = async (request, ctx, config: AWSBedrockConfig) => {
    const effectiveConfig = { ...this.config, ...config };
    const model = getModel(request.model || ctx.metadata?.model || effectiveConfig.defaultModels?.embedding);
    if (model) {
      this.checkZDR(model, ctx, undefined, effectiveConfig);
    }

    if (!model) {
      throw new AWSError('Model is required for embeddings');
    }

    const info = pickAwsModelInfo(model, ctx);
    // The model's prefix for the task (ModelInfo.embedding.prefixes); how it embeds comes from its data (providerOptions.aws.embedding)
    const inputs = withEmbeddingTask(embeddingInputs(request), request.task, info);
    const family = awsEmbeddingFamily(info);
    const calls = await awsEmbeddingCalls(family, inputs, request, model.id);

    try {
      const embeddings: EmbeddingResponse['embeddings'] = [];
      let tokens: number | undefined;
      for (const call of calls) {
        const command = new InvokeModelCommand({
          modelId: this.applyModelPrefix(model.id),
          contentType: 'application/json',
          accept: 'application/json',
          body: JSON.stringify(call.body),
        });

        await effectiveConfig.hooks?.embed?.beforeRequest?.(request, command, ctx);

        const response = await this.bedrockRuntimeClient.send(command);
        const parsed = parseAWSEmbeddings(family, JSON.parse(new TextDecoder().decode(response.body)));
        if (parsed.vectors.length !== call.indices.length) {
          throw new AWSError(`Expected ${call.indices.length} embeddings from ${model.id}, got ${parsed.vectors.length}`);
        }
        parsed.vectors.forEach((embedding, i) => embeddings.push({ embedding, index: call.indices[i] }));
        if (parsed.tokens !== undefined) {
          tokens = (tokens ?? 0) + parsed.tokens;
        }

        const partial: EmbeddingResponse = { embeddings: [...embeddings], model };
        await effectiveConfig.hooks?.embed?.afterRequest?.(request, command, partial, ctx);
      }

      const images = inputs.filter(isEmbeddingImage).length;
      const result: EmbeddingResponse = {
        embeddings: embeddings.sort((a, b) => a.index - b.index),
        model,
        usage: {
          embeddings: {
            count: embeddings.length,
            ...(tokens !== undefined ? { tokens } : {}),
            ...(images ? { images } : {}),
          },
        },
      };

      return result;
    } catch (error: any) {
      this.handleAWSError(error);
      throw error;
    }
  };

  // ============================================================================
  // Error Handling
  // ============================================================================

  private handleAWSError(error: any, request?: Request): void {
    const errorName = error.name || '';
    const errorMessage = error.message || '';

    // Authentication errors
    if (AUTH_ERRORS.has(errorName)) {
      throw new AWSAuthError(error);
    }

    // Rate limiting, and capacity that's busy for now
    if (RATE_LIMIT_ERRORS.has(errorName)) {
      throw new AWSRateLimitError('Rate limit exceeded', undefined, error);
    }

    // Quota errors
    if (errorName === 'ServiceQuotaExceededException') {
      throw new AWSQuotaError(error);
    }

    // Context window errors
    if (CONTEXT_WINDOW_ERROR.test(errorMessage)) {
      throw new AWSContextWindowError('Context window exceeded', undefined, error);
    }

    // A rejected tool schema
    const rejected = errorName === 'ValidationException' && request ? schemaRejection(request, error) : undefined;
    if (rejected) {
      throw rejected;
    }

    // Re-throw as generic AWS error
    throw new AWSError(errorMessage || 'Unknown AWS Bedrock error', error);
  }
}
