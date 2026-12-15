/**
 * Google Provider
 *
 * Provider for the Gemini API (generativelanguage.googleapis.com), and Vertex
 * AI through the same SDK: chat with tools, structured output, thinking,
 * multimodal input and Google's hosted tools; image generation and editing
 * (Gemini image models, and Imagen on Vertex AI); speech; transcription;
 * embeddings; decisions; batches; token counting and context caching.
 */

import type {
  AIContextAny,
  AIMetadataAny,
  BatchJob,
  BatchResult,
  BatchStatus,
  DecisionRequest,
  DecisionResponse,
  EmbeddingRequest,
  EmbeddingResponse,
  ImageAnalyzeRequest,
  ImageEditRequest,
  ImageGenerationChunk,
  ImageGenerationRequest,
  ImageGenerationResponse,
  ModelInfo,
  Provider,
  SpeechRequest,
  SpeechResponse,
  TranscriptionChunk,
  TranscriptionRequest,
  TranscriptionResponse,
  TranscriptionSegment,
} from '@aeye/ai';
import { assertZDR, refuseHostedToolsUnderZDR, refuseUnderZDR, zdrRefusal, zdrRequested, type ProviderPrivacy, type ZDRPolicy } from '@aeye/ai';
import { embeddingInputs, embeddingTaskPrefix, embeddingTexts, isEmbeddingImage, isModelInfo, supportedRequest, withEmbeddingTask, type EmbeddingInput, type EmbeddingTask } from '@aeye/ai';
import {
  type BaseRequest,
  type Chunk,
  describeTool,
  type Executor,
  getModel,
  getResponseFromChunks,
  type Message,
  type MessageContent,
  type Model,
  type ModelInput,
  type ModelLike,
  planRequest,
  prepareRequest,
  deliverSchema,
  type Reasoning,
  type Request,
  replaysTo,
  type Resource,
  type Response,
  SchemaRejectedError,
  schemaRejection,
  sentOutput,
  sentTools,
  type Streamer,
  toBase64,
  toText,
  type ToolCall,
  type Usage,
} from '@aeye/core';
import {
  type CachedContent,
  type Content,
  type FunctionCallingConfigMode,
  type FunctionDeclaration,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type GenerateContentResponse,
  GoogleGenAI,
  type GoogleGenAIOptions,
  type Model as GeminiModel,
  type Part,
  type SafetySetting,
  type Tool,
  type ToolConfig,
} from '@google/genai';
import { createHash } from 'crypto';
import {
  candidateParts,
  endChunk,
  extensionOf,
  GOOGLE_PROVIDER,
  isFileUri,
  mimeTypeOf,
  pickMimeType,
  replayReasoning,
  ResponseState,
  responseChunks,
  SKIP_SIGNATURE,
  toHostedTool,
  toThinkingConfig,
  toUsage,
} from './convert.js';
import { decisionUsage, type GeminiDecision, type GeminiDecisionInput, type GeminiDecisionParams, toDecisionAnswer, toDecisionQuestion } from './decisions.js';
import { bytesStream, captions, imageSize, isWav, nearestAspectRatio, pcmToWav, pixelSize, sampleRate, seconds, wavToPcm } from './media.js';
import { bareModelId, defaultGoogleModel, googleOptions, isUsableModel, toModelInfo } from './models.js';
import { errorDetails, isContextWindowError, type RetryConfig, type RetryContext, type RetryEvents, toGoogleError, withRetry } from './retry.js';
import { GoogleContextWindowError, GoogleError, GoogleSafetyError } from './types.js';

// ============================================================================
// Configuration
// ============================================================================

/**
 * Hook called before a request is sent.
 */
export type PreRequestHook<TRequest, TParams> = (request: TRequest, params: TParams, ctx: AIContextAny, metadata?: AIMetadataAny) => void | Promise<void>;

/**
 * Hook called after a response is received.
 */
export type PostRequestHook<TRequest, TParams, TResponse> = (request: TRequest, params: TParams, response: TResponse, ctx: AIContextAny, metadata?: AIMetadataAny) => void | Promise<void>;

/**
 * Hook called when a request fails.
 */
export type ErrorHook<TRequest, TParams> = (request: TRequest, params: TParams, error: Error, ctx: AIContextAny, metadata?: AIMetadataAny) => void | Promise<void>;

/**
 * Each operation's @aeye request, the parameters sent for it, and its @aeye response.
 */
export interface GoogleOperations {
  chat: { request: Request; params: GenerateContentParameters; response: Response };
  imageGenerate: { request: ImageGenerationRequest; params: GenerateContentParameters | Record<string, any>; response: ImageGenerationResponse };
  imageEdit: { request: ImageEditRequest; params: GenerateContentParameters | Record<string, any>; response: ImageGenerationResponse };
  transcribe: { request: TranscriptionRequest; params: GenerateContentParameters; response: TranscriptionResponse };
  speech: { request: SpeechRequest; params: GenerateContentParameters; response: SpeechResponse };
  embed: { request: EmbeddingRequest; params: Record<string, any>; response: EmbeddingResponse };
  decide: { request: DecisionRequest; params: GeminiDecisionParams; response: DecisionResponse };
}

/**
 * Hooks around one operation.
 */
export interface OperationHooks<TOperation extends GoogleOperations[keyof GoogleOperations]> {
  beforeRequest?: PreRequestHook<TOperation['request'], TOperation['params']>;
  afterRequest?: PostRequestHook<TOperation['request'], TOperation['params'], TOperation['response']>;
  onError?: ErrorHook<TOperation['request'], TOperation['params']>;
}

/**
 * Hooks for each operation. Image analysis runs as chat.
 */
export type GoogleHooks = { [K in keyof GoogleOperations]?: OperationHooks<GoogleOperations[K]> };

/**
 * Explicit context caching (`cachedContents`) of the prompt prefix a
 * `cacheBreakpoint` ends. Off by default: Gemini caches prompt prefixes
 * implicitly (2.5 and later), and explicit caches bill storage by the hour.
 */
export interface GoogleCacheConfig {
  /** How long a cache lives, e.g. `'300s'` (default `'3600s'`) */
  ttl?: string;
}

/**
 * Configuration options for the Google provider.
 *
 * @example Gemini API
 * ```typescript
 * const google = new GoogleProvider({ apiKey: process.env.GEMINI_API_KEY! });
 * ```
 *
 * @example Vertex AI (Application Default Credentials)
 * ```typescript
 * const google = new GoogleProvider({ vertexai: true, project: 'my-project', location: 'global' });
 * ```
 */
export interface GoogleConfig {
  // Gemini API key; defaults to GEMINI_API_KEY, then GOOGLE_API_KEY
  apiKey?: string;
  /**
   * Zero data retention. The Gemini API offers none (it logs prompts for
   * abuse monitoring), so a call that requires it is refused. On Vertex AI
   * it is the project's setup (data caching off, an abuse-logging
   * exception): `zdrAccount` says the project has it. Under ZDR, Search and
   * Maps grounding, the Files API and explicit caching are refused: they
   * keep data.
   */
  privacy?: ProviderPrivacy;
  // Call Vertex AI (Gemini Enterprise Agent Platform) instead of the Gemini API
  vertexai?: boolean;
  // Vertex AI project and location
  project?: string;
  location?: string;
  // Vertex AI credentials (google-auth-library options)
  googleAuthOptions?: GoogleGenAIOptions['googleAuthOptions'];
  // API version, e.g. 'v1beta' (the SDK default) or 'v1'
  apiVersion?: string;
  // Custom base URL (a proxy)
  baseURL?: string;
  // Extra HTTP headers on every call
  headers?: Record<string, string>;
  // Per-attempt timeout in milliseconds (Google recommends 20 minutes for hard prompts)
  timeout?: number;
  // A fetch to make HTTP calls with (a proxy, or a fake in tests)
  fetch?: typeof fetch;
  // Retry configuration for all operations
  retry?: RetryConfig;
  // Retry lifecycle events
  retryEvents?: RetryEvents;
  // Hooks for intercepting requests and responses
  hooks?: GoogleHooks;
  // Safety settings sent with every generateContent request
  safetySettings?: SafetySetting[];
  // Parts larger than this many bytes go through the Files API instead of inline (default 20 MB)
  uploadThreshold?: number;
  // Explicit caching of the prefix a cacheBreakpoint ends (default off: implicit caching only)
  explicitCaching?: boolean | GoogleCacheConfig;
  // Model info (e.g. `googleModels` from @aeye/models) merged into listModels by id
  modelInfo?: ModelInfo[];
  // Default models
  defaultModels?: {
    chat?: ModelInput;
    imageGenerate?: ModelInput;
    imageEdit?: ModelInput;
    imageAnalyze?: ModelInput;
    transcription?: ModelInput;
    speech?: ModelInput;
    embedding?: ModelInput;
    decision?: ModelInput;
  };
}

/**
 * Default model for each operation.
 */
export type GoogleDefaultModels = NonNullable<GoogleConfig['defaultModels']>;

/**
 * Models used when neither the request, the context, nor the config names one.
 */
const DEFAULT_MODELS: GoogleDefaultModels = {
  imageGenerate: 'gemini-nano-banana-2.1',
  imageEdit: 'gemini-nano-banana-2.1',
  imageAnalyze: 'gemini-3.5-flash-lite',
  transcription: 'gemini-3.5-transcribe',
  speech: 'gemini-3.8-flash-lite-tts',
  embedding: 'gemini-embedding-2',
  decision: 'gemini-decision-1',
};

/**
 * Default upload threshold: parts above 20 MB go through the Files API.
 */
const UPLOAD_THRESHOLD = 20 * 1024 * 1024;

/**
 * Hosted tools Google runs outside zero data retention: grounding with Google
 * Search keeps logs (30 days on the Gemini API, 3 on Vertex), and so does URL
 * context (aistudio.google.com/docs/zdr.md.txt; Vertex AI's zero data
 * retention page, read 2026-11-30).
 */
const ZDR_KEPT_TOOLS: Readonly<Record<string, string>> = {
  web_search: 'grounds with Google Search, which keeps its logs',
  web_fetch: 'reads URLs through grounding, which keeps its logs',
};

/**
 * Everything one API call needs.
 */
export interface OperationRun<TConfig> {
  config: TConfig;
  client: GoogleGenAI;
  ctx: AIContextAny;
  metadata?: AIMetadataAny;
  model: Model;
  modelInfo?: ModelInfo;
  // The call requires zero data retention (checked: the model can keep it)
  zdr: boolean;
  signal?: AbortSignal;
  retry<R>(call: (signal?: AbortSignal) => Promise<R>): Promise<R>;
}

/**
 * The result of a chat call, or the `length` response that stands in for a
 * request that overflowed the context window.
 */
type ChatSent<R> = { result: R } | { overflow: Response };

/**
 * Request `extra` keys the provider reads itself, which aren't config.
 */
const PROVIDER_EXTRA = new Set(['retry', 'retryEvents']);

/**
 * Text in a tool result that should be the function response object.
 */
function toolResponse(text: string, failed: boolean): Record<string, unknown> {
  if (failed) return { error: text };
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { output: parsed };
  } catch {
    return { output: text };
  }
}

/**
 * Parse tool call arguments, keeping raw text that isn't JSON.
 */
function toArgs(args: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(args || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { input: parsed };
  } catch {
    return { _raw: args };
  }
}

/**
 * Labels Gemini takes: lowercase letters, digits, `_` and `-`, at most 63.
 */
function toLabels(metadata: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!metadata) return undefined;
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 63);
  const entries = Object.entries(metadata).map(([k, v]) => [clean(k).replace(/^[^a-z]+/, 'k'), clean(String(v))] as const);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/**
 * The contents after a prefix of them, or undefined when the prefix isn't
 * one (contents of one role are merged, so the prefix may end inside a
 * content).
 */
function splitAfter(contents: Content[], prefix: Content[]): Content[] | undefined {
  if (!prefix.length || prefix.length > contents.length) return undefined;
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const last = prefix.length - 1;
  for (let i = 0; i < last; i++) {
    if (!same(contents[i], prefix[i])) return undefined;
  }
  const head = prefix[last].parts ?? [];
  const parts = contents[last].parts ?? [];
  if (contents[last].role !== prefix[last].role || !same(parts.slice(0, head.length), head)) return undefined;
  const rest = parts.slice(head.length);
  return [...(rest.length ? [{ role: contents[last].role, parts: rest }] : []), ...contents.slice(last + 1)];
}

// ============================================================================
// Google Provider
// ============================================================================

/**
 * Google Gemini provider for @aeye.
 *
 * @example
 * ```typescript
 * import { AI } from '@aeye/ai';
 * import { GoogleProvider } from '@aeye/google';
 * import { googleModels } from '@aeye/models';
 *
 * const google = new GoogleProvider({ apiKey: process.env.GEMINI_API_KEY! });
 * const ai = AI.with().providers({ google }).create({ models: googleModels });
 * const response = await ai.chat.get([{ role: 'user', content: 'Hello!' }], { metadata: { model: 'gemini-3.8-flash' } });
 * ```
 */
export class GoogleProvider<TConfig extends GoogleConfig = GoogleConfig> implements Provider<TConfig> {
  readonly name: string = GOOGLE_PROVIDER;
  readonly config: TConfig;
  defaultMetadata?: Provider['defaultMetadata'];

  // Models used when nothing names one
  protected readonly defaults: GoogleDefaultModels = DEFAULT_MODELS;

  // Explicit caches by prefix hash, and prefixes the API wouldn't cache
  private readonly caches = new Map<string, { name: string; expires: number }>();
  private readonly uncacheable = new Set<string>();

  constructor(config: TConfig = {} as TConfig) {
    this.config = config;
  }

  // ==========================================================================
  // Client
  // ==========================================================================

  /**
   * The SDK client for a config. The SDK never retries (no
   * `retryOptions`); `withRetry` does.
   */
  protected createClient(config: TConfig): GoogleGenAI {
    const apiKey = config.apiKey ?? (config.vertexai ? undefined : process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY);
    return new GoogleGenAI({
      apiKey,
      vertexai: config.vertexai,
      project: config.project,
      location: config.location,
      googleAuthOptions: config.googleAuthOptions,
      // The Gemini API's v1beta has every feature (explicit caching, the
      // Decisions API and Files are beta); the SDK defaults to v1
      apiVersion: config.apiVersion ?? (config.vertexai ? undefined : 'v1beta'),
      httpOptions: {
        baseUrl: config.baseURL,
        headers: config.headers,
        timeout: config.timeout,
        fetch: config.fetch as any,
      },
    });
  }

  /**
   * Families of schemas this provider sends (`@aeye/schema` profiles).
   */
  protected supportedStrictFamilies: ReadonlySet<string> = new Set<string>(['google']);

  /**
   * The schema rules of a model whose data has none: Gemini's JSON Schema
   * dialect (`@aeye/schema` base `google`).
   */
  protected schemaDefaults = { base: 'google' } as const;

  /** The options schemas are planned with: the families sent, and the default rules. */
  protected planOptions() {
    return { speaks: this.supportedStrictFamilies, defaults: this.schemaDefaults };
  }

  /** The model a call's schemas are planned for: its data. */
  protected schemaModel(run: OperationRun<TConfig>): ModelLike {
    return this.infoOf(run);
  }

  /**
   * Model info for an id: the configured model info (`config.modelInfo`,
   * e.g. `@aeye/models` `googleModels`), else the documented default
   * (`defaultGoogleModel`). No rules are applied to the id.
   */
  protected modelInfoFor(id: string, config: GoogleConfig = this.config): ModelInfo {
    const bare = bareModelId(id);
    return config.modelInfo?.find(m => m.id === bare) ?? defaultGoogleModel(bare, this.name);
  }

  /** The data of a call's model. */
  protected infoOf(run: OperationRun<TConfig>): ModelInfo {
    return run.modelInfo ?? this.modelInfoFor(run.model.id, run.config);
  }

  // ==========================================================================
  // Models
  // ==========================================================================

  /**
   * Models the API serves that @aeye can call, with what the rules and the
   * API say about each, merged with `config.modelInfo` (prices and the docs'
   * capabilities) where it has the model.
   */
  async listModels(config?: TConfig): Promise<ModelInfo[]> {
    const effective = { ...this.config, ...config };
    const client = this.createClient(effective);
    try {
      const pager = await withRetry(() => client.models.list({ config: { pageSize: 1000 } }), { operation: 'list models', provider: this.name, startTime: Date.now() }, effective.retry);
      const models: GeminiModel[] = [];
      for await (const model of pager) {
        models.push(model);
      }
      // With a catalog configured, a model it has no data for isn't offered (nothing says what it is)
      return models
        .filter(m => isUsableModel(m))
        .filter(m => !effective.modelInfo || effective.modelInfo.some(k => k.id === bareModelId(m.name ?? '')))
        .map(m => this.convertModel(m, effective));
    } catch (error) {
      throw toGoogleError(error);
    }
  }

  /**
   * A models.list entry as ModelInfo, merged with configured model info.
   */
  protected convertModel(model: GeminiModel, config: TConfig): ModelInfo {
    const info = toModelInfo(model, this.name);
    const known = config.modelInfo?.find(m => m.id === info.id);
    if (!known) return info;
    return {
      ...info,
      ...known,
      provider: this.name,
      contextWindow: info.contextWindow || known.contextWindow,
      maxOutputTokens: info.maxOutputTokens ?? known.maxOutputTokens,
      capabilities: new Set([...known.capabilities]),
      metadata: { ...info.metadata, ...known.metadata },
      providerOptions: { ...info.providerOptions, ...known.providerOptions, google: { ...googleOptions(info), ...googleOptions(known) } },
    };
  }

  /**
   * Whether the API answers with these credentials.
   */
  async checkHealth(config?: TConfig): Promise<boolean> {
    try {
      const pager = await this.createClient({ ...this.config, ...config }).models.list({ config: { pageSize: 1 } });
      void pager.page;
      return true;
    } catch {
      return false;
    }
  }

  // ==========================================================================
  // Calls
  // ==========================================================================

  /**
   * How Google holds zero data retention: never on the Gemini API; on Vertex
   * AI, only for a project set up for it (`privacy.zdrAccount`). The models'
   * data (`ModelInfo.privacy`) describes the Gemini API, so Vertex reads only
   * the project.
   */
  protected zdrPolicy(config: TConfig): ZDRPolicy {
    return config.vertexai
      ? { provider: this.name, by: 'account', account: config.privacy?.zdrAccount === true }
      : { provider: this.name, by: false, never: 'the Gemini API logs prompts and responses for abuse monitoring and offers no zero data retention (Vertex AI does, set up per project)' };
  }

  /**
   * Why a model can't be called with zero data retention here, or undefined
   * when it can.
   */
  zdrRefusal = (model: ModelInfo, config?: TConfig): string | undefined => {
    const effective = { ...this.config, ...config };
    return zdrRefusal(effective.vertexai ? { id: model.id } : model, this.zdrPolicy(effective));
  };

  /**
   * Whether the config requires zero data retention for every call.
   */
  requiresZDR = (config?: TConfig): boolean =>
    ({ ...this.config, ...config }).privacy?.requireZDR === true;

  /**
   * Resolve what one call needs: config and client, model, retries.
   */
  protected prepare(
    operation: string,
    request: BaseRequest,
    ctx: AIContextAny,
    metadata: AIMetadataAny | undefined,
    config: TConfig | undefined,
    signal: AbortSignal | undefined,
    defaultModel: keyof GoogleDefaultModels,
  ): OperationRun<TConfig> {
    const effectiveConfig = { ...this.config, ...config };
    const model = getModel(
      request.model || ctx.metadata?.model || metadata?.model ||
      effectiveConfig.defaultModels?.[defaultModel] || this.defaults[defaultModel]
    );
    if (!model) {
      throw new GoogleError(`Model is required for ${this.name} ${operation} requests`);
    }
    const id = bareModelId(model.id);
    const normalized: Model = id === model.id ? model : { ...model, id };
    const retryConfig: RetryConfig = { ...effectiveConfig.retry, ...request.extra?.retry };
    const retryEvents: RetryEvents = request.extra?.retryEvents || effectiveConfig.retryEvents || {};
    const retryContext: RetryContext = { operation, model: id, provider: this.name, startTime: Date.now() };
    const effectiveSignal = signal || ctx.signal;
    const selected = [metadata?.model, ctx.metadata?.model, isModelInfo(model) ? model : undefined]
      .find((m): m is ModelInfo => !!m && isModelInfo(m) && bareModelId(m.id) === id);
    // Zero data retention: refused here, before anything is sent, when the call can't keep it
    const zdr = zdrRequested(ctx.metadata, metadata) || this.requiresZDR(effectiveConfig);
    if (zdr) {
      assertZDR(this.name, id, this.zdrRefusal({ id } as ModelInfo, effectiveConfig));
      refuseUnderZDR(!!effectiveConfig.explicitCaching, this.name, id, 'explicit context caching keeps the cached prompt for its lifetime');
      refuseHostedToolsUnderZDR(zdr, this.name, id, (request as { hostedTools?: Array<{ type: string }> }).hostedTools, ZDR_KEPT_TOOLS);
    }

    return {
      zdr,
      config: effectiveConfig,
      client: this.createClient(effectiveConfig),
      ctx,
      metadata,
      model: normalized,
      modelInfo: selected ?? effectiveConfig.modelInfo?.find(m => m.id === id),
      signal: effectiveSignal,
      retry: (call) => withRetry(call, retryContext, retryConfig, retryEvents, effectiveSignal),
    };
  }

  /**
   * Send one call with retries, around the before and error hooks. Failures
   * become the provider's errors.
   */
  protected async send<K extends keyof GoogleOperations, R>(
    op: K,
    run: OperationRun<TConfig>,
    request: GoogleOperations[K]['request'],
    params: GoogleOperations[K]['params'],
    call: (signal?: AbortSignal) => Promise<R>,
  ): Promise<R> {
    const hooks = run.config.hooks?.[op] as OperationHooks<GoogleOperations[K]> | undefined;
    await hooks?.beforeRequest?.(request, params, run.ctx, run.metadata);
    try {
      return await run.retry(call);
    } catch (e) {
      const error = toGoogleError(e);
      await hooks?.onError?.(request, params, error, run.ctx, run.metadata);
      throw error;
    }
  }

  /**
   * Report a response to the after hook and return it.
   */
  protected async finish<K extends keyof GoogleOperations>(
    op: K,
    run: OperationRun<TConfig>,
    request: GoogleOperations[K]['request'],
    params: GoogleOperations[K]['params'],
    response: GoogleOperations[K]['response'],
  ): Promise<GoogleOperations[K]['response']> {
    const hooks = run.config.hooks?.[op] as OperationHooks<GoogleOperations[K]> | undefined;
    await hooks?.afterRequest?.(request, params, response, run.ctx, run.metadata);
    return response;
  }

  /**
   * The schema a 400 rejected: Gemini names a function declaration by index
   * (`tools[0].function_declarations[3]`) or the response schema.
   */
  protected rejectedSchema(request: Request, error: Error): SchemaRejectedError | undefined {
    const { message } = errorDetails(error);
    const declaration = /function_?declarations\[(\d+)\]/i.exec(message);
    if (declaration) {
      const sent = sentTools(request)[Number(declaration[1])];
      const name = sent?.definition?.name;
      return new SchemaRejectedError(name ? { kind: 'tool', name } : { kind: 'tools' }, message, error);
    }
    if (/response_?(json_?)?schema|responseJsonSchema|generation_?config\.response/i.test(message) && typeof request.responseFormat === 'object') {
      return new SchemaRejectedError({ kind: 'output' }, message, error);
    }
    return schemaRejection(request, error, message);
  }

  /**
   * Send a chat call. A context window overflow ends as `length` so the
   * prompt can trim and retry; a rejected schema becomes a
   * SchemaRejectedError.
   */
  private async sendChat<R>(run: OperationRun<TConfig>, request: Request, params: GenerateContentParameters, call: (signal?: AbortSignal) => Promise<R>): Promise<ChatSent<R>> {
    try {
      return { result: await this.send('chat', run, request, params, call) };
    } catch (e) {
      if (e instanceof GoogleContextWindowError || isContextWindowError(e)) {
        const window = e instanceof GoogleContextWindowError ? e.contextWindow : undefined;
        const overflow: Response = { content: '', toolCalls: [], finishReason: 'length', lengthReason: 'context', model: run.model, usage: { text: { input: window } } };
        return { overflow: await this.finish('chat', run, request, params, overflow) };
      }
      const status = (e as { status?: number }).status;
      throw (status === 400 && e instanceof Error && this.rejectedSchema(request, e)) || e;
    }
  }

  // ==========================================================================
  // Content
  // ==========================================================================

  /**
   * Upload bytes through the Files API and wait until the file is usable
   * (videos are processed first).
   *
   * @param data - The bytes
   * @param mimeType - Their type
   * @param run - The call, for its client and signal
   * @param displayName - A name to show
   * @returns The file's URI and type
   */
  async uploadFile(data: Uint8Array | Blob, mimeType: string, run?: Pick<OperationRun<TConfig>, 'client' | 'signal' | 'retry'>, displayName?: string): Promise<{ uri: string; mimeType: string; name: string }> {
    const client = run?.client ?? this.createClient(this.config);
    const retry = run?.retry ?? (<R>(call: (signal?: AbortSignal) => Promise<R>) => withRetry(call, { operation: 'upload', provider: this.name, startTime: Date.now() }, this.config.retry));
    const blob = data instanceof Blob ? data : new Blob([data as unknown as ArrayBuffer], { type: mimeType });
    let file = await retry((signal) => client.files.upload({ file: blob, config: { mimeType, displayName, abortSignal: signal } }));
    for (let wait = 1000; file.state === 'PROCESSING' && wait < 5 * 60 * 1000; wait *= 1.5) {
      await new Promise(resolve => setTimeout(resolve, Math.min(wait, 10000)));
      if (run?.signal?.aborted) throw new GoogleError('Upload aborted');
      file = await retry((signal) => client.files.get({ name: file.name!, config: { abortSignal: signal } }));
    }
    if (file.state === 'FAILED') {
      throw new GoogleError(`File processing failed: ${file.error?.message ?? file.name}`);
    }
    return { uri: file.uri!, mimeType: file.mimeType ?? mimeType, name: file.name! };
  }

  /**
   * Delete a file uploaded through the Files API.
   */
  async deleteFile(name: string, config?: TConfig): Promise<void> {
    const client = this.createClient({ ...this.config, ...config });
    await client.files.delete({ name });
  }

  /**
   * One media resource as a Gemini part: files, Cloud Storage objects,
   * YouTube and other URLs of known type go by reference (`fileData`); bytes
   * go inline, or through the Files API above the upload threshold.
   */
  protected async convertMedia(part: MessageContent, run: OperationRun<TConfig>): Promise<Part> {
    const defaults: Record<string, string> = { image: 'image/png', audio: 'audio/mp3', video: 'video/mp4', file: 'application/pdf' };
    const content = part.content as Resource;
    const uri = content instanceof URL ? content.href
      : typeof content === 'string' && /^(https?|gs):\/\//.test(content) ? content
      : typeof content === 'object' && content && 'url' in content && typeof (content as { url: unknown }).url === 'function' ? (content as { url(): string }).url()
      : undefined;
    if (uri) {
      const mimeType = pickMimeType(part.format, extensionOf(part.name), extensionOf(uri));
      if (isFileUri(uri) || mimeType) {
        return this.withResolution({ fileData: { fileUri: uri, mimeType: /youtu/.test(uri) ? undefined : mimeType ?? defaults[part.type] } }, part, run);
      }
    }
    const dataUrl = await toBase64(content, mimeTypeOf(part.format));
    const [, dataMime, data = ''] = /^data:([^;,]+)?(?:;[^,]*)?,(.*)$/s.exec(dataUrl) ?? [];
    const mimeType = pickMimeType(part.format, dataMime, extensionOf(part.name)) ?? defaults[part.type] ?? 'application/octet-stream';
    const size = Math.floor(data.length * 3 / 4);
    if (size > (run.config.uploadThreshold ?? UPLOAD_THRESHOLD)) {
      refuseUnderZDR(run.zdr, this.name, run.model.id, `the Files API keeps uploaded files (this ${part.type} is over the inline limit)`);
      const file = await this.uploadFile(Buffer.from(data, 'base64'), mimeType, run, part.name);
      return this.withResolution({ fileData: { fileUri: file.uri, mimeType: file.mimeType } }, part, run);
    }
    return this.withResolution({ inlineData: { data, mimeType } }, part, run);
  }

  /**
   * A part with its media resolution, from the content's `detail` (Gemini 3
   * and later; earlier models take only a request-wide resolution).
   */
  private withResolution(part: Part, content: MessageContent, run: OperationRun<TConfig>): Part {
    const level = content.detail === 'low' ? 'MEDIA_RESOLUTION_LOW'
      : content.detail === 'high' ? 'MEDIA_RESOLUTION_HIGH'
      : content.detail === 'original' ? 'MEDIA_RESOLUTION_ULTRA_HIGH'
      : undefined;
    return level && googleOptions(this.infoOf(run)).partMediaResolution ? { ...part, mediaResolution: { level: level as any } } : part;
  }

  /**
   * Message content as parts. Media that can't be read becomes a note.
   */
  protected async convertContent(content: string | MessageContent[], name: string, run: OperationRun<TConfig>): Promise<Part[]> {
    if (typeof content === 'string') {
      return content ? [{ text: content }] : [];
    }
    const parts = await Promise.all(content.map(async (part): Promise<Part[]> => {
      if (part.type === 'text') {
        const text = await toText(part.content).catch(() => `Text content sent by ${name} could not be read.`);
        return text ? [{ text }] : [];
      }
      try {
        return [await this.convertMedia(part, run)];
      } catch (e) {
        return [{ text: `${part.type[0].toUpperCase()}${part.type.slice(1)} content sent by ${name} could not be read and was left out.` }];
      }
    }));
    return parts.flat();
  }

  /**
   * Messages as Gemini contents and a system instruction.
   *
   * - System messages become the system instruction.
   * - Assistant turns become `model` contents with their text and function
   *   calls, and the thought signatures and server-side tool parts Gemini
   *   gave them (only Gemini's own reasoning is replayed). A function call
   *   Gemini 3+ needs signed but that has no signature (history from another
   *   model) gets the validator-skip signature.
   * - Tool results become `functionResponse` parts, named after their call;
   *   images and files in them ride inside the response on Gemini 3 and
   *   later, and as user parts after it before that.
   * - Consecutive contents of one role are merged, so parallel calls are
   *   answered in one turn.
   */
  protected async convertMessages(request: Request, run: OperationRun<TConfig>): Promise<{ contents: Content[]; systemInstruction?: Content }> {
    const callNames = new Map<string, string>();
    for (const message of request.messages) {
      for (const call of message.toolCalls ?? []) callNames.set(call.id, call.name);
    }
    const options = googleOptions(this.infoOf(run));
    const mediaInResponse = !!options.functionResponseParts;
    const replayed = new Set<Reasoning>();
    const system: Part[] = [];
    const raw: Content[] = [];

    for (const message of request.messages) {
      switch (message.role) {
        case 'system':
          system.push(...(await this.convertContent(message.content, message.name || 'system', run)).filter(p => p.text !== undefined));
          break;
        case 'user':
          raw.push({ role: 'user', parts: await this.convertContent(message.content, message.name || 'user', run) });
          break;
        case 'assistant':
          raw.push({ role: 'model', parts: await this.convertAssistant(message, replayed, !!options.thoughtSignatures, run) });
          break;
        case 'tool': {
          const parts = await this.convertContent(message.content, message.name || 'tool', run);
          const text = parts.filter(p => p.text !== undefined).map(p => p.text).join('\n');
          const media = parts.filter(p => p.inlineData || p.fileData);
          const id = message.toolCallId;
          const name = (id && callNames.get(id)) || message.name || 'tool';
          const response: Part = {
            functionResponse: {
              id,
              name,
              response: toolResponse(text, !!message.failure),
              ...(mediaInResponse && media.length ? { parts: media.map(p => ({ inlineData: p.inlineData, fileData: p.fileData })) as any } : {}),
            },
          };
          raw.push({ role: 'user', parts: [response, ...(!mediaInResponse ? media : [])] });
          break;
        }
      }
    }

    const contents: Content[] = [];
    for (const content of raw) {
      if (!content.parts?.length) continue;
      const last = contents[contents.length - 1];
      if (last && last.role === content.role) {
        // Function responses go before any media that came with them
        const parts = [...(last.parts ?? []), ...content.parts];
        last.parts = content.role === 'user' && parts.some(p => p.functionResponse)
          ? [...parts.filter(p => p.functionResponse), ...parts.filter(p => !p.functionResponse)]
          : parts;
      } else {
        contents.push({ role: content.role, parts: [...content.parts] });
      }
    }
    if (!contents.length) {
      contents.push({ role: 'user', parts: [{ text: 'Perform the requested operation.' }] });
    }
    return { contents, systemInstruction: system.length ? { parts: system } : undefined };
  }

  /**
   * An assistant message as model parts.
   */
  private async convertAssistant(message: Message, replayed: Set<Reasoning>, signed: boolean, run: OperationRun<TConfig>): Promise<Part[]> {
    const reasoning = message.reasoning && !replayed.has(message.reasoning) && replaysTo(message.reasoning, GOOGLE_PROVIDER) ? message.reasoning : undefined;
    if (message.reasoning) replayed.add(message.reasoning);
    const replay = replayReasoning(reasoning?.details);

    const content = await this.convertContent(message.content, message.name || 'assistant', run);
    const text = content.filter(p => p.text !== undefined && p.text !== '');
    const media = content.filter(p => p.inlineData || p.fileData);
    if (replay.text && text.length) {
      text[text.length - 1] = { ...text[text.length - 1], thoughtSignature: replay.text };
    }
    const calls = (message.toolCalls ?? []).map((call): Part => {
      const signature = replay.calls.get(call.id);
      return { functionCall: { id: call.id, name: call.name, args: toArgs(call.arguments) }, ...(signature ? { thoughtSignature: signature } : {}) };
    });
    if (signed && calls.length && !calls[0].thoughtSignature) {
      calls[0] = { ...calls[0], thoughtSignature: SKIP_SIGNATURE };
    }
    return [...replay.serverParts, ...text, ...media, ...calls];
  }

  /**
   * Tools as function declarations, in the plan's rendering
   * (`parametersJsonSchema`, Gemini's JSON Schema dialect), and hosted tools.
   */
  protected convertTools(request: Request, vertex = false): { tools?: Tool[]; strict: boolean } {
    const sent = sentTools(request);
    const declarations: FunctionDeclaration[] = sent.map(tool => ({
      name: tool.name,
      description: (tool.definition ? describeTool(tool.definition) : tool.description) ?? '',
      parametersJsonSchema: tool.parameters,
    }));
    const tools: Tool[] = [
      ...(declarations.length ? [{ functionDeclarations: declarations }] : []),
      ...(request.hostedTools ?? []).map(tool => toHostedTool(tool, vertex)),
    ];
    return { tools: tools.length ? tools : undefined, strict: sent.some(tool => tool.strict) };
  }

  /**
   * The tool choice as a function calling config:
   *
   * - `auto`: AUTO, or VALIDATED (constrained calls) when any tool was
   *   rendered strict
   * - `required`: ANY; `{ tool }`: ANY limited to it
   * - `{ allowed }`: VALIDATED (or ANY when required) limited to them, with
   *   every tool still sent
   * - `none`: NONE
   */
  protected convertToolChoice(request: Request, strict: boolean, hasFunctions: boolean): ToolConfig['functionCallingConfig'] | undefined {
    if (!hasFunctions) return undefined;
    const choice = request.toolChoice;
    const mode = (m: string) => m as FunctionCallingConfigMode;
    if (choice === 'none') return { mode: mode('NONE') };
    if (choice === 'required') return { mode: mode('ANY') };
    if (typeof choice === 'object' && 'tool' in choice) return { mode: mode('ANY'), allowedFunctionNames: [choice.tool] };
    if (typeof choice === 'object') return { mode: mode(choice.required ? 'ANY' : 'VALIDATED'), allowedFunctionNames: choice.allowed };
    return strict ? { mode: mode('VALIDATED') } : choice === 'auto' ? { mode: mode('AUTO') } : undefined;
  }

  /**
   * generateContent parameters for a chat request.
   *
   * @param request - The request, prepared (`prepareRequest`)
   * @param run - The resolved call
   */
  protected async buildChatParams(request: Request, run: OperationRun<TConfig>): Promise<GenerateContentParameters> {
    const modelId = run.model.id;
    const info = this.infoOf(run);
    const options = googleOptions(info);
    // Only what the model's data says it takes goes on the wire
    let sent = supportedRequest(request.plan ? request : { ...request, plan: planRequest(request, this.schemaModel(run), this.planOptions()) }, info).request;
    // A model that can't combine function calling with a response schema gets the schema as prompt text
    if (!options.toolsWithOutput && sent.tools?.length && sentOutput(sent)) {
      sent = deliverSchema(sent, 'prompt');
    }
    const { contents, systemInstruction } = await this.convertMessages(sent, run);
    const { tools, strict } = this.convertTools(sent, run.config.vertexai);
    const hasFunctions = !!tools?.some(t => t.functionDeclarations?.length);
    const functionCallingConfig = this.convertToolChoice(sent, strict, hasFunctions);
    const serverTools = !!sent.hostedTools?.length;
    const invocations = serverTools && hasFunctions && !!options.serverToolInvocations;
    const toolConfig: ToolConfig | undefined = functionCallingConfig || invocations
      ? { functionCallingConfig, ...(invocations ? { includeServerSideToolInvocations: true } : {}) }
      : undefined;

    const format = sent.responseFormat;
    const output = sentOutput(sent);
    const json = format === 'json' || !!output;
    const modalities = sent.modalities ?? [];
    const audio = modalities.includes('audio');
    const image = modalities.includes('image');
    const stop = sent.stop === undefined ? undefined : (Array.isArray(sent.stop) ? sent.stop : [sent.stop]).slice(0, 5);
    const tier = sent.serviceTier === 'flex' ? 'flex' : sent.serviceTier === 'fast' ? 'priority' : sent.serviceTier === 'default' ? 'standard' : undefined;
    const extra = Object.fromEntries(Object.entries(sent.extra ?? {}).filter(([key]) => !PROVIDER_EXTRA.has(key)));

    const config: GenerateContentConfig = {
      systemInstruction,
      tools,
      toolConfig,
      temperature: sent.temperature,
      topP: sent.topP,
      maxOutputTokens: sent.maxTokens,
      stopSequences: stop,
      seed: sent.seed,
      presencePenalty: sent.presencePenalty,
      frequencyPenalty: sent.frequencyPenalty,
      responseMimeType: json ? 'application/json' : undefined,
      responseJsonSchema: output?.schema,
      thinkingConfig: toThinkingConfig(options.thinking, sent.reason, info.reasoningEfforts, sent.maxTokens),
      responseModalities: audio ? ['AUDIO'] : image ? ['TEXT', 'IMAGE'] : undefined,
      speechConfig: audio && sent.audio?.voice ? this.voiceConfig(info, sent.audio.voice) : undefined,
      serviceTier: tier as GenerateContentConfig['serviceTier'],
      labels: run.config.vertexai ? toLabels(sent.metadata) : undefined,
      safetySettings: run.config.safetySettings,
      ...extra,
    };
    if (config.cachedContent) {
      // A cache holds the system instruction and tools itself
      delete config.systemInstruction;
      delete config.tools;
      delete config.toolConfig;
    }
    for (const key of Object.keys(config) as Array<keyof GenerateContentConfig>) {
      if (config[key] === undefined) delete config[key];
    }
    const params: GenerateContentParameters = { model: modelId, contents, config };
    return this.withExplicitCache(params, sent, run);
  }

  /**
   * The parameters with the prefix the last cache breakpoint ends cached
   * explicitly, when explicit caching is on and the model has it: the
   * system instruction, tools and contents through the breakpoint go in a
   * cache (made once and reused while it lives), and the call sends the
   * rest. A prefix the API won't cache (too small) is sent whole from then on.
   */
  private async withExplicitCache(params: GenerateContentParameters, request: Request, run: OperationRun<TConfig>): Promise<GenerateContentParameters> {
    const setting = run.config.explicitCaching;
    const config = params.config ?? {};
    if (!setting || config.cachedContent || !googleOptions(this.infoOf(run)).explicitCaching) {
      return params;
    }
    const nonSystem = request.messages.filter(m => m.role !== 'system');
    const breakAt = nonSystem.map(m => Array.isArray(m.content) && m.content.some(p => p.cacheBreakpoint)).lastIndexOf(true);
    if (breakAt < 0) return params;
    // The contents of the messages through the breakpoint
    const prefixRequest: Request = { ...request, messages: [...request.messages.filter(m => m.role === 'system'), ...nonSystem.slice(0, breakAt + 1)] };
    const { contents: prefix } = await this.convertMessages(prefixRequest, run);
    const contents = params.contents as Content[];
    const suffix = splitAfter(contents, prefix);
    if (!suffix?.length) return params;
    const key = createHash('sha256').update(JSON.stringify({ model: params.model, prefix, system: config.systemInstruction, tools: config.tools, toolConfig: config.toolConfig })).digest('hex');
    if (this.uncacheable.has(key)) return params;

    let cache = this.caches.get(key);
    if (!cache || cache.expires < Date.now() + 10_000) {
      const ttl = (typeof setting === 'object' && setting.ttl) || '3600s';
      try {
        const created: CachedContent = await run.retry((signal) => run.client.caches.create({
          model: params.model,
          config: { contents: prefix, systemInstruction: config.systemInstruction, tools: config.tools as Tool[] | undefined, toolConfig: config.toolConfig, ttl, abortSignal: signal },
        }));
        cache = { name: created.name!, expires: created.expireTime ? Date.parse(created.expireTime) : Date.now() + parseFloat(ttl) * 1000 };
        this.caches.set(key, cache);
      } catch {
        this.uncacheable.add(key);
        return params;
      }
    }
    const { systemInstruction, tools, toolConfig, ...rest } = config;
    return { ...params, contents: suffix, config: { ...rest, cachedContent: cache.name } };
  }

  /**
   * Create an explicit cache of contents to reference with
   * `extra.cachedContent` (Gemini 2.5 and 3; Gemini 4 caches implicitly only).
   *
   * @param request - The messages (and tools) to cache
   * @param options - Model and time to live
   * @returns The cache's name and expiry
   */
  async createCache(request: Request, options: { model?: ModelInput; ttl?: string; displayName?: string } = {}, config?: TConfig): Promise<CachedContent> {
    const run = this.prepare('create cache', { model: options.model ?? request.model }, {}, undefined, config, undefined, 'chat');
    const sent = await prepareRequest(request, this.schemaModel(run), this.planOptions());
    const { contents, systemInstruction } = await this.convertMessages(sent, run);
    const { tools } = this.convertTools(sent);
    try {
      return await run.retry((signal) => run.client.caches.create({
        model: run.model.id,
        config: { contents, systemInstruction, tools, ttl: options.ttl ?? '3600s', displayName: options.displayName, abortSignal: signal },
      }));
    } catch (error) {
      throw toGoogleError(error);
    }
  }

  /**
   * Delete an explicit cache.
   */
  async deleteCache(name: string, config?: TConfig): Promise<void> {
    try {
      await this.createClient({ ...this.config, ...config }).caches.delete({ name });
    } catch (error) {
      throw toGoogleError(error);
    }
    for (const [key, cache] of this.caches) {
      if (cache.name === name) this.caches.delete(key);
    }
  }

  /**
   * Count the tokens a chat request's prompt takes, without generating.
   * The Gemini API counts the whole request (system instruction and tools
   * too) through `generateContentRequest`.
   *
   * @returns Total prompt tokens and any cached ones
   */
  async countTokens(request: Request, config?: TConfig): Promise<{ totalTokens: number; cachedContentTokenCount?: number }> {
    const run = this.prepare('count tokens', request, {}, undefined, config, undefined, 'chat');
    const sent = await prepareRequest(request, this.schemaModel(run), this.planOptions());
    const params = await this.buildChatParams(sent, run);
    const { systemInstruction, tools, toolConfig } = params.config ?? {};
    try {
      if (run.config.vertexai) {
        const result = await run.retry((signal) => run.client.models.countTokens({ model: run.model.id, contents: params.contents, config: { systemInstruction, tools: tools as Tool[] | undefined, abortSignal: signal } }));
        return { totalTokens: result.totalTokens ?? 0, cachedContentTokenCount: result.cachedContentTokenCount };
      }
      // The SDK refuses system instructions and tools here on the Gemini
      // API, so the whole request goes as `generateContentRequest`
      const result = await run.retry((signal) => run.client.models.countTokens({
        model: run.model.id,
        contents: params.contents,
        config: {
          abortSignal: signal,
          httpOptions: systemInstruction || tools ? { extraBody: { generateContentRequest: { model: `models/${run.model.id}`, contents: params.contents, systemInstruction, tools, toolConfig } } } : undefined,
        },
      }));
      return { totalTokens: result.totalTokens ?? 0, cachedContentTokenCount: result.cachedContentTokenCount };
    } catch (error) {
      throw toGoogleError(error);
    }
  }

  /**
   * The speech config for a voice: a model whose data says it takes any
   * voice id (`speech.voices: 'any'`, Gemini 3.8 TTS) gets it as `voice`
   * (prebuilt, designed `voice_...`, replicated `voicekey_...`); others
   * take prebuilt voice names, unless the voice is a designed or replicated one.
   */
  protected voiceConfig(info: ModelInfo, voice: string): GenerateContentConfig['speechConfig'] {
    const modern = googleOptions(info).speech?.voices === 'any' || /^voice(key)?_/.test(voice);
    return { voiceConfig: modern ? { voice } : { prebuiltVoiceConfig: { voiceName: voice } } };
  }

  // ==========================================================================
  // Chat
  // ==========================================================================

  /**
   * Run a chat request.
   */
  private async complete(request: Request, run: OperationRun<TConfig>): Promise<Response> {
    const params = await this.buildChatParams(request, run);
    const sent = await this.sendChat(run, request, params, (signal) => run.client.models.generateContent({ ...params, config: { ...params.config, abortSignal: signal } }));
    if ('overflow' in sent) return sent.overflow;
    const state = new ResponseState();
    const chunks = [...responseChunks(sent.result, state), endChunk(state, candidateParts(sent.result))];
    const response = getResponseFromChunks(chunks, run.model);
    return this.finish('chat', run, request, params, response);
  }

  /**
   * Stream a chat request.
   */
  private async *completeStream(request: Request, run: OperationRun<TConfig>): AsyncGenerator<Chunk, Response> {
    const params = await this.buildChatParams(request, run);
    const sent = await this.sendChat(run, request, params, (signal) => run.client.models.generateContentStream({ ...params, config: { ...params.config, abortSignal: signal } }));
    if ('overflow' in sent) return sent.overflow;

    const state = new ResponseState();
    const received: Chunk[] = [];
    const parts: Part[] = [];
    let response: Response | undefined;
    try {
      for await (const raw of sent.result) {
        if (run.signal?.aborted) throw new GoogleError('Request aborted');
        parts.push(...candidateParts(raw));
        for (const chunk of responseChunks(raw, state)) {
          received.push(chunk);
          yield chunk;
        }
      }
      const end = endChunk(state, parts);
      received.push(end);
      yield end;
    } catch (e) {
      throw toGoogleError(e);
    } finally {
      response = getResponseFromChunks(received, run.model);
      await this.finish('chat', run, request, params, response);
    }
    return response;
  }

  /**
   * Create an executor for chat requests.
   */
  createExecutor(config?: TConfig): Executor<AIContextAny, AIMetadataAny> {
    return async (request, ctx, metadata, signal) => {
      const run = this.prepare('chat', request, ctx, metadata, config, signal, 'chat');
      const sent = await prepareRequest(request, this.schemaModel(run), this.planOptions());
      return this.complete(sent, run);
    };
  }

  /**
   * Create a streamer for chat requests.
   */
  createStreamer(config?: TConfig): Streamer<AIContextAny, AIMetadataAny> {
    const provider = this;
    return async function* (request, ctx, metadata, signal) {
      const run = provider.prepare('streaming chat', request, ctx, metadata, config, signal, 'chat');
      const sent = await prepareRequest(request, provider.schemaModel(run), { speaks: provider.supportedStrictFamilies });
      return yield* provider.completeStream(sent, run);
    };
  }

  // ==========================================================================
  // Images
  // ==========================================================================

  /**
   * generateContent parameters for image generation or editing with a
   * Gemini image model: the prompt (after any images), image output only,
   * and an aspect ratio and size from the requested size and quality.
   */
  private imageParams(request: ImageGenerationRequest | ImageEditRequest, run: OperationRun<TConfig>, images: Part[]): GenerateContentParameters {
    const image = googleOptions(this.infoOf(run)).image;
    const aspectRatio = request.size && request.size !== 'auto' ? nearestAspectRatio(request.size, image?.aspectRatios) : undefined;
    const size = imageSize(request, image?.sizes);
    const outputMimeType = request.outputFormat ? `image/${request.outputFormat}` : undefined;
    const imageConfig = aspectRatio || size || (outputMimeType && run.config.vertexai)
      ? { aspectRatio, imageSize: size, ...(run.config.vertexai ? { outputMimeType, outputCompressionQuality: request.outputCompression } : {}) }
      : undefined;
    const extra = Object.fromEntries(Object.entries(request.extra ?? {}).filter(([key]) => !PROVIDER_EXTRA.has(key)));
    return {
      model: run.model.id,
      contents: [{ role: 'user', parts: [...images, { text: request.prompt }] }],
      config: {
        responseModalities: ['IMAGE'],
        ...(imageConfig ? { imageConfig } : {}),
        ...(request.seed !== undefined ? { seed: request.seed } : {}),
        ...(run.config.safetySettings ? { safetySettings: run.config.safetySettings } : {}),
        ...extra,
      },
    };
  }

  /**
   * Run image generation or editing: `n` calls with a Gemini image model
   * (each makes one image), or one Imagen call.
   */
  private async makeImages<K extends 'imageGenerate' | 'imageEdit'>(op: K, request: GoogleOperations[K]['request'], run: OperationRun<TConfig>, images: Part[]): Promise<ImageGenerationResponse> {
    const image = googleOptions(this.infoOf(run)).image;
    if (googleOptions(this.infoOf(run)).kind === 'imagen') {
      if (!run.config.vertexai) {
        throw new GoogleError('Imagen is served on Vertex AI only (it was shut down on the Gemini API); use a Gemini image model such as gemini-nano-banana-2.1');
      }
      if (op === 'imageEdit') {
        throw new GoogleError('Imagen editing is not supported; edit with a Gemini image model');
      }
      const params = {
        model: run.model.id,
        prompt: request.prompt,
        config: {
          numberOfImages: request.n ?? 1,
          aspectRatio: request.size && request.size !== 'auto' ? nearestAspectRatio(request.size, image?.aspectRatios) : undefined,
          imageSize: imageSize(request, image?.sizes),
          outputMimeType: request.outputFormat ? `image/${request.outputFormat}` : undefined,
          outputCompressionQuality: request.outputCompression,
          seed: request.seed,
          ...request.extra,
        },
      };
      const result = await this.send(op, run, request, params, (signal) => run.client.models.generateImages({ ...params, config: { ...params.config, abortSignal: signal } }));
      const generated = (result.generatedImages ?? []).flatMap(g => g.image?.imageBytes ? [{ b64_json: g.image.imageBytes, revisedPrompt: g.enhancedPrompt }] : []);
      return this.finish(op, run, request, params, { images: generated, model: run.model, usage: { image: { output: [{ quality: 'standard', size: pixelSize(params.config.aspectRatio, params.config.imageSize), count: generated.length }] } } });
    }

    const params = this.imageParams(request, run, images);
    const count = Math.max(1, Math.min(request.n ?? 1, 8));
    const results = await Promise.all(Array.from({ length: count }, () =>
      this.send(op, run, request, params, (signal) => run.client.models.generateContent({ ...params, config: { ...params.config, abortSignal: signal } }))
    ));
    const usage: Usage = {};
    const generated = results.flatMap(result => {
      const state = new ResponseState();
      const chunks = [...responseChunks(result, state), endChunk(state)];
      const response = getResponseFromChunks(chunks, run.model);
      for (const [k, v] of Object.entries(response.usage ?? {})) {
        (usage as any)[k] = { ...(usage as any)[k] };
        for (const [field, n] of Object.entries(v as Record<string, number>)) {
          (usage as any)[k][field] = ((usage as any)[k][field] ?? 0) + n;
        }
      }
      if (!response.images?.length && response.finishReason === 'content_filter') {
        throw new GoogleSafetyError(response.refusal ?? 'The image was blocked', result.candidates?.[0]?.finishReason);
      }
      return (response.images ?? []).map(img => ({ ...img, revisedPrompt: response.content || undefined }));
    });
    return this.finish(op, run, request, params, { images: generated, model: run.model, usage });
  }

  /**
   * Generate images: Gemini image models (Nano Banana) through
   * generateContent, Imagen (Vertex AI) through generateImages.
   */
  generateImage: Provider['generateImage'] = async (request, ctx, config?: TConfig) => {
    const run = this.prepare('generate image', request, ctx, undefined, config, undefined, 'imageGenerate');
    return this.makeImages('imageGenerate', request, run, []);
  };

  /**
   * Edit or combine images with a prompt: the image, its references, and a
   * mask (described to the model, which has no mask input) go before the
   * prompt.
   */
  editImage: Provider['editImage'] = async (request, ctx, config?: TConfig) => {
    const run = this.prepare('edit image', request, ctx, undefined, config, undefined, 'imageEdit');
    const images = await this.editImages(request, run);
    return this.makeImages('imageEdit', request, run, images);
  };

  /**
   * The image parts of an edit.
   */
  private async editImages(request: ImageEditRequest, run: OperationRun<TConfig>): Promise<Part[]> {
    const parts = await Promise.all([request.image, ...request.references ?? []].map(image => this.convertMedia({ type: 'image', content: image }, run)));
    if (request.mask) {
      parts.push({ text: 'The next image is a mask: change only the areas of the first image where the mask is transparent or white.' });
      parts.push(await this.convertMedia({ type: 'image', content: request.mask }, run));
    }
    return parts;
  }

  /**
   * Stream image generation: the model's draft ("thought") images as
   * progress, then each final image.
   */
  generateImageStream: Provider['generateImageStream'] = async function* (this: GoogleProvider<TConfig>, request: ImageGenerationRequest, ctx: AIContextAny, config?: TConfig): AsyncIterable<ImageGenerationChunk> {
    const run = this.prepare('generate image stream', request, ctx, undefined, config, undefined, 'imageGenerate');
    yield* this.imageStream('imageGenerate', request, run, []);
  };

  /**
   * Stream image editing.
   */
  editImageStream: Provider['editImageStream'] = async function* (this: GoogleProvider<TConfig>, request: ImageEditRequest, ctx: AIContextAny, config?: TConfig): AsyncIterable<ImageGenerationChunk> {
    const run = this.prepare('edit image stream', request, ctx, undefined, config, undefined, 'imageEdit');
    yield* this.imageStream('imageEdit', request, run, await this.editImages(request, run));
  };

  /**
   * Stream one image call, with draft images as progress.
   */
  private async *imageStream<K extends 'imageGenerate' | 'imageEdit'>(op: K, request: GoogleOperations[K]['request'], run: OperationRun<TConfig>, images: Part[]): AsyncGenerator<ImageGenerationChunk> {
    if (googleOptions(this.infoOf(run)).kind === 'imagen') {
      const result = await this.makeImages(op, request, run, images);
      for (const image of result.images) yield { image, done: true, progress: 1, model: run.model, usage: result.usage };
      return;
    }
    const params = this.imageParams(request, run, images);
    const stream = await this.send(op, run, request, params, (signal) => run.client.models.generateContentStream({ ...params, config: { ...params.config, abortSignal: signal } }));
    const done: ImageGenerationResponse['images'] = [];
    let drafts = 0;
    let last: GenerateContentResponse | undefined;
    for await (const chunk of stream) {
      if (run.signal?.aborted) throw new GoogleError('Request aborted');
      last = chunk;
      for (const part of candidateParts(chunk)) {
        const data = part.inlineData?.data;
        if (!data || !(part.inlineData?.mimeType ?? '').startsWith('image/')) continue;
        const image = { b64_json: data, url: `data:${part.inlineData!.mimeType};base64,${data}` };
        if (part.thought) {
          drafts++;
          yield { image, done: false, progress: Math.min(0.9, drafts / (drafts + 1)), model: run.model };
        } else {
          done.push(image);
          yield { image, done: true, progress: 1, model: run.model, usage: toUsage(chunk.usageMetadata) };
        }
      }
    }
    if (!done.length && last?.candidates?.[0]?.finishReason && last.candidates[0].finishReason !== 'STOP') {
      throw new GoogleSafetyError(`No image was made (${last.candidates[0].finishReason})`, last.candidates[0].finishReason);
    }
    await this.finish(op, run, request, params, { images: done, model: run.model, usage: toUsage(last?.usageMetadata) });
  }

  // ==========================================================================
  // Speech
  // ==========================================================================

  /**
   * Generate speech with a Gemini TTS model. Gemini speaks 24 kHz 16-bit
   * mono PCM, returned as WAV (the default) or raw PCM; other encodings
   * aren't offered and come back as WAV (`responseFormat` says which).
   * `instructions` and `speed` become the turn's speaking style
   * (`speechMetadata.style` on Gemini 3.8 TTS, a spoken direction before).
   */
  speech: Provider['speech'] = async (request, ctx, config?: TConfig) => {
    const run = this.prepare('speech', request, ctx, undefined, config, undefined, 'speech');
    const info = this.infoOf(run);
    const modern = googleOptions(info).speech?.style === 'metadata';
    const pace = request.speed === undefined || Math.abs(request.speed - 1) < 0.1 ? undefined
      : request.speed < 1 ? `speaking slowly (${request.speed}x)` : `speaking quickly (${request.speed}x)`;
    const style = [request.instructions, pace].filter(Boolean).join(', ') || undefined;
    const part: Part = modern
      ? { text: request.text, ...(style ? { speechMetadata: { style } } : {}) }
      : { text: style ? `Say in this style (${style}): ${request.text}` : request.text };
    const extra = Object.fromEntries(Object.entries(request.extra ?? {}).filter(([key]) => !PROVIDER_EXTRA.has(key)));
    const params: GenerateContentParameters = {
      model: run.model.id,
      contents: [{ role: 'user', parts: [part] }],
      config: { responseModalities: ['AUDIO'], speechConfig: this.voiceConfig(info, request.voice ?? 'Kore'), ...extra },
    };
    const result = await this.send('speech', run, request, params, (signal) => run.client.models.generateContent({ ...params, config: { ...params.config, abortSignal: signal } }));
    const inline = candidateParts(result).find(p => p.inlineData?.data)?.inlineData;
    if (!inline?.data) {
      throw new GoogleError(`Speech response had no audio (${result.candidates?.[0]?.finishReason ?? result.promptFeedback?.blockReason ?? 'unknown'})`);
    }
    const bytes = Buffer.from(inline.data, 'base64');
    const wav = isWav(bytes);
    const format = request.responseFormat === 'pcm' ? 'pcm' : 'wav';
    const audio = format === 'pcm' ? (wav ? wavToPcm(bytes) : bytes) : (wav ? bytes : pcmToWav(bytes, sampleRate(inline.mimeType)));
    return this.finish('speech', run, request, params, { model: run.model, audio: bytesStream(audio), responseFormat: format, usage: toUsage(result.usageMetadata) });
  };

  // ==========================================================================
  // Transcription
  // ==========================================================================

  /**
   * Transcription parameters: Gemini Transcribe models take an
   * `audioTranscriptionConfig` (languages, custom vocabulary from the
   * prompt, diarization and word timestamps for the formats that show
   * them); other Gemini models are asked to transcribe.
   */
  private async transcriptionParams(request: TranscriptionRequest, run: OperationRun<TConfig>): Promise<GenerateContentParameters> {
    const audio = await this.convertMedia({ type: 'audio', content: request.audio }, run);
    const extra = Object.fromEntries(Object.entries(request.extra ?? {}).filter(([key]) => !PROVIDER_EXTRA.has(key)));
    if (googleOptions(this.infoOf(run)).kind === 'transcribe') {
      const format = request.responseFormat;
      const diarization = format === 'diarized_json' || undefined;
      const wordTimestamp = format === 'srt' || format === 'vtt' || (format === 'verbose_json' && !!request.timestampGranularities?.length) || diarization || undefined;
      // Custom vocabulary can't be combined with diarization or timestamps
      const customVocabulary = !diarization && !wordTimestamp && request.prompt
        ? request.prompt.split(/[,\n]/).map(term => term.trim()).filter(Boolean).slice(0, 1000)
        : undefined;
      return {
        model: run.model.id,
        contents: [{ role: 'user', parts: [audio] }],
        config: {
          audioTranscriptionConfig: {
            ...(request.language ? { languageCodes: [request.language] } : {}),
            ...(customVocabulary?.length ? { customVocabulary } : {}),
            ...(diarization ? { diarization } : {}),
            ...(wordTimestamp ? { wordTimestamp } : {}),
            ...extra.audioTranscriptionConfig,
          },
          ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'audioTranscriptionConfig')),
        },
      };
    }
    const instruction = [
      'Transcribe the speech in this audio verbatim. Reply with only the transcript.',
      request.language ? `The language is ${request.language}.` : '',
      request.prompt ? `Context: ${request.prompt}` : '',
    ].filter(Boolean).join(' ');
    return {
      model: run.model.id,
      contents: [{ role: 'user', parts: [audio, { text: instruction }] }],
      config: { ...(request.temperature !== undefined ? { temperature: request.temperature } : {}), ...extra },
    };
  }

  /**
   * Transcript text and timed segments from a response.
   */
  private transcript(result: GenerateContentResponse): { text: string; segments: TranscriptionSegment[] } {
    const segments: TranscriptionSegment[] = [];
    const texts: string[] = [];
    for (const part of candidateParts(result)) {
      const t = part.audioTranscription;
      if (t) {
        const words = t.words ?? [];
        const text = t.text ?? words.map(w => w.word).join(' ');
        if (text) texts.push(text);
        if (words.length || t.startOffset) {
          segments.push({
            id: String(segments.length),
            start: seconds(t.startOffset ?? words[0]?.startOffset),
            end: seconds(t.endOffset ?? words[words.length - 1]?.endOffset),
            text,
            speaker: t.speakerLabel,
          });
        }
      } else if (part.text && !part.thought) {
        texts.push(part.text);
      }
    }
    return { text: texts.join(segments.length ? ' ' : ''), segments };
  }

  /**
   * Transcribe audio. SRT and WebVTT are built from word timestamps.
   */
  transcribe: Provider['transcribe'] = async (request, ctx, config?: TConfig) => {
    const run = this.prepare('transcribe', request, ctx, undefined, config, undefined, 'transcription');
    const params = await this.transcriptionParams(request, run);
    const result = await this.send('transcribe', run, request, params, (signal) => run.client.models.generateContent({ ...params, config: { ...params.config, abortSignal: signal } }));
    const { text, segments } = this.transcript(result);
    const format = request.responseFormat;
    return this.finish('transcribe', run, request, params, {
      text: (format === 'srt' || format === 'vtt') && segments.length ? captions(segments, format) : text.trim(),
      segments: segments.length ? segments : undefined,
      model: run.model,
      usage: toUsage(result.usageMetadata),
    });
  };

  /**
   * Transcribe audio, streaming text as it's recognized.
   */
  transcribeStream: Provider['transcribeStream'] = async function* (this: GoogleProvider<TConfig>, request: TranscriptionRequest, ctx: AIContextAny, config?: TConfig): AsyncIterable<TranscriptionChunk> {
    const run = this.prepare('transcribe stream', request, ctx, undefined, config, undefined, 'transcription');
    const params = await this.transcriptionParams(request, run);
    const stream = await this.send('transcribe', run, request, params, (signal) => run.client.models.generateContentStream({ ...params, config: { ...params.config, abortSignal: signal } }));
    let text = '';
    let usage: Usage | undefined;
    for await (const chunk of stream) {
      if (run.signal?.aborted) throw new GoogleError('Request aborted');
      usage = toUsage(chunk.usageMetadata) ?? usage;
      const { text: delta, segments } = this.transcript(chunk);
      if (delta) {
        const piece = text && !text.endsWith(' ') && segments.length ? ` ${delta}` : delta;
        text += piece;
        yield { delta: piece };
      }
      for (const segment of segments) yield { segment };
    }
    yield { text: text.trim(), usage, model: run.model };
  };

  // ==========================================================================
  // Embeddings
  // ==========================================================================

  /**
   * Task prefixes Gemini Embedding 2 reads in place of a task type
   * (/docs/embeddings "Task types with Embeddings 2").
   */
  private static readonly TASK_PREFIXES: Record<string, (text: string, title?: string) => string> = {
    RETRIEVAL_QUERY: (t) => `task: search result | query: ${t}`,
    QUESTION_ANSWERING: (t) => `task: question answering | query: ${t}`,
    FACT_VERIFICATION: (t) => `task: fact checking | query: ${t}`,
    CODE_RETRIEVAL_QUERY: (t) => `task: code retrieval | query: ${t}`,
    CLASSIFICATION: (t) => `task: classification | query: ${t}`,
    CLUSTERING: (t) => `task: clustering | query: ${t}`,
    SEMANTIC_SIMILARITY: (t) => `task: sentence similarity | query: ${t}`,
    RETRIEVAL_DOCUMENT: (t, title) => `title: ${title ?? 'none'} | text: ${t}`,
  };

  /**
   * The API's task type for an embedding task (`EmbeddingRequest.task`).
   */
  private static readonly TASK_TYPES: Record<EmbeddingTask, string> = {
    document: 'RETRIEVAL_DOCUMENT',
    query: 'RETRIEVAL_QUERY',
  };

  /**
   * Embed texts, and images with Gemini Embedding 2. Each input is its own
   * content, so each gets its own vector. `extra.taskType` sets the task
   * (gemini-embedding-001) or the task prefix (Gemini Embedding 2), as
   * `task` does from the model's data (prefixes, else the task type);
   * `dimensions` is the output dimensionality.
   */
  embed: Provider['embed'] = async (request, ctx, config?: TConfig) => {
    const run = this.prepare('embed', request, ctx, undefined, config, undefined, 'embedding');
    const info = this.infoOf(run);
    const multimodal = !!googleOptions(info).embedding?.multimodal;
    if (!multimodal) embeddingTexts(request, run.model.id);
    const { taskType: extraTaskType, title, ...extra } = Object.fromEntries(Object.entries(request.extra ?? {}).filter(([key]) => !PROVIDER_EXTRA.has(key))) as Record<string, any>;
    // `task`: the model's prefixes when its data has them, else the API's task type (gemini-embedding-001), or for
    // Gemini Embedding 2 that task's documented prefix; an explicit `extra.taskType` wins over both
    const prefixed = extraTaskType === undefined && embeddingTaskPrefix(info, request.task) !== undefined;
    const taskType = extraTaskType ?? (prefixed || request.task === undefined ? undefined : GoogleProvider.TASK_TYPES[request.task]);
    const inputs: EmbeddingInput[] = prefixed ? withEmbeddingTask(embeddingInputs(request), request.task, info) : embeddingInputs(request);
    const prefix = multimodal && typeof taskType === 'string' ? GoogleProvider.TASK_PREFIXES[taskType] : undefined;
    const contents: Content[] = await Promise.all(inputs.map(async (input): Promise<Content> => isEmbeddingImage(input)
      ? { parts: [await this.convertMedia({ type: 'image', content: input.image, format: input.mimeType }, run)] }
      : { parts: [{ text: prefix ? prefix(input, title) : input }] }
    ));
    const params = {
      model: run.model.id,
      contents,
      config: {
        outputDimensionality: request.dimensions,
        ...(!multimodal && taskType ? { taskType } : {}),
        ...(!multimodal && title ? { title } : {}),
        ...extra,
      },
    };
    const result = await this.send('embed', run, request, params, (signal) => run.client.models.embedContent({ ...params, config: { ...params.config, abortSignal: signal } }));
    const embeddings = (result.embeddings ?? []).map((e, index) => ({ embedding: e.values ?? [], index }));
    if (embeddings.length !== inputs.length) {
      throw new GoogleError(`Expected ${inputs.length} embeddings from ${run.model.id}, got ${embeddings.length}`);
    }
    const images = inputs.filter(isEmbeddingImage).length;
    const tokens = (result as { usageMetadata?: { promptTokenCount?: number } }).usageMetadata?.promptTokenCount;
    return this.finish('embed', run, request, params, {
      embeddings,
      model: run.model,
      usage: { embeddings: { count: embeddings.length, ...(tokens ? { tokens } : {}), ...(images ? { images } : {}) } },
    });
  };

  // ==========================================================================
  // Decisions
  // ==========================================================================

  /**
   * Typed answers about an input with Gemini Decision 1. A conversation is
   * serialized as text (the API takes no turns); images go as image blocks.
   * A blocked input answers every question with a refusal.
   */
  decide: Provider['decide'] = async (request, ctx, config?: TConfig) => {
    const run = this.prepare('decide', request, ctx, undefined, config, undefined, 'decision');
    const text = typeof request.input === 'string'
      ? request.input
      : (await Promise.all(request.input.map(async m => `${m.role}: ${typeof m.content === 'string' ? m.content : (await Promise.all(m.content.filter(p => p.type === 'text').map(p => toText(p.content)))).join('\n')}`))).join('\n\n');
    const media: GeminiDecisionInput[] = [];
    const resources = [
      ...(request.images ?? []).map(image => ({ type: 'image' as const, content: image })),
      ...(typeof request.input === 'string' ? [] : request.input.flatMap(m => typeof m.content === 'string' ? [] : m.content.filter(p => p.type !== 'text'))),
    ];
    for (const resource of resources) {
      const part = await this.convertMedia(resource, run);
      const type = (resource.type === 'file' ? 'document' : resource.type) as 'image' | 'audio' | 'video' | 'document';
      media.push(part.inlineData
        ? { type, data: part.inlineData.data, mime_type: part.inlineData.mimeType! }
        : { type, uri: part.fileData?.fileUri, mime_type: part.fileData?.mimeType ?? 'image/png' } as GeminiDecisionInput);
    }
    const params: GeminiDecisionParams = {
      model: run.model.id,
      input: media.length ? [{ type: 'text', text }, ...media] : text,
      questions: Object.fromEntries(Object.entries(request.questions).map(([name, q]) => [name, toDecisionQuestion(q)])),
      ...request.extra,
    };
    const refusals = () => Object.fromEntries(Object.keys(request.questions).map(name => [name, { type: 'refusal' as const }]));
    let result: GeminiDecision;
    try {
      result = await this.send('decide', run, request, params, (signal) => run.client.decisions.create(params as any, { signal } as any) as Promise<GeminiDecision>);
    } catch (e) {
      const { status, body, message } = errorDetails((e as GoogleError).cause ?? e);
      const code = (body as { code?: unknown } | undefined)?.code;
      if (status === 400 && (typeof code === 'string' || /safety|blocked|prohibited/i.test(message))) {
        return this.finish('decide', run, request, params, { answers: refusals(), model: run.model });
      }
      throw e;
    }
    if (result.prompt_feedback?.block_reason) {
      return this.finish('decide', run, request, params, { answers: refusals(), model: run.model, usage: decisionUsage(result.usage) });
    }
    const answers = Object.fromEntries(Object.entries(request.questions).map(([name, q]) =>
      [name, toDecisionAnswer(result.answers?.[name], q.type === 'score' ? q.levels.length : 0)]));
    return this.finish('decide', run, request, params, { answers, model: run.model, usage: decisionUsage(result.usage) });
  };

  // ==========================================================================
  // Batches
  // ==========================================================================

  /**
   * Run chat requests as one batch on one model (half price, results
   * within a day). Each request is the call a direct request would make.
   */
  submitBatch: Provider['submitBatch'] = async (requests, ctx, config?: TConfig) => {
    const [first] = requests;
    if (!first) throw new GoogleError('A batch needs at least one request');
    const run = this.prepare('submit batch', first, ctx, undefined, { ...config, explicitCaching: false } as TConfig, undefined, 'chat');
    const inlined = await Promise.all(requests.map(async (request) => {
      const sent = await prepareRequest(request, this.schemaModel(run), this.planOptions());
      const params = await this.buildChatParams(sent, run);
      return { contents: params.contents, config: params.config };
    }));
    try {
      const job = await run.retry((signal) => run.client.batches.create({ model: run.model.id, src: inlined as any, config: { abortSignal: signal } }));
      return this.batchJob(job, run);
    } catch (error) {
      throw toGoogleError(error);
    }
  };

  /**
   * A batch as it stands, with its results once it completes.
   */
  getBatch: Provider['getBatch'] = async (job, ctx, config?: TConfig) => {
    const run = this.prepare('get batch', { model: job.model }, ctx, undefined, config, undefined, 'chat');
    try {
      const batch = await run.retry((signal) => run.client.batches.get({ name: job.id, config: { abortSignal: signal } }));
      const result = this.batchJob(batch, run);
      if (result.status !== 'completed') return result;
      const results: BatchResult[] = (batch.dest?.inlinedResponses ?? []).map((line): BatchResult => {
        if (line.error || !line.response) return { error: line.error?.message ?? 'No result' };
        const state = new ResponseState();
        return { response: getResponseFromChunks([...responseChunks(line.response, state), endChunk(state, candidateParts(line.response))], run.model) };
      });
      return { ...result, results };
    } catch (error) {
      throw toGoogleError(error);
    }
  };

  /**
   * A batch job as @aeye reports it.
   */
  private batchJob(batch: { name?: string; state?: string; error?: { message?: string }; completionStats?: { successfulCount?: string; failedCount?: string; incompleteCount?: string }; dest?: { inlinedResponses?: unknown[] } }, run: OperationRun<TConfig>): BatchJob {
    const states: Record<string, BatchStatus> = {
      JOB_STATE_QUEUED: 'validating', JOB_STATE_PENDING: 'validating', JOB_STATE_RUNNING: 'in_progress', JOB_STATE_UPDATING: 'in_progress',
      JOB_STATE_PAUSED: 'in_progress', JOB_STATE_SUCCEEDED: 'completed', JOB_STATE_PARTIALLY_SUCCEEDED: 'completed',
      JOB_STATE_FAILED: 'failed', JOB_STATE_CANCELLING: 'cancelling', JOB_STATE_CANCELLED: 'cancelled', JOB_STATE_EXPIRED: 'expired',
      BATCH_STATE_PENDING: 'validating', BATCH_STATE_RUNNING: 'in_progress', BATCH_STATE_SUCCEEDED: 'completed', BATCH_STATE_FAILED: 'failed',
      BATCH_STATE_CANCELLED: 'cancelled', BATCH_STATE_EXPIRED: 'expired',
    };
    const stats = batch.completionStats;
    const completed = Number(stats?.successfulCount ?? 0);
    const failed = Number(stats?.failedCount ?? 0);
    return {
      id: batch.name ?? '',
      provider: this.name,
      model: run.model.id,
      status: states[batch.state ?? ''] ?? 'in_progress',
      counts: stats ? { total: completed + failed + Number(stats.incompleteCount ?? 0), completed, failed } : undefined,
      error: batch.error?.message,
    };
  }

  // ==========================================================================
  // Image analysis
  // ==========================================================================

  /**
   * An image analysis request as a chat request.
   */
  private analysisChat(request: ImageAnalyzeRequest, config?: TConfig): [Request, AIMetadataAny] {
    const chat: Request = {
      model: request.model,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', content: request.prompt },
          ...request.images.map((image): MessageContent => ({ type: 'image', content: image })),
        ],
      }],
      temperature: request.temperature,
      maxTokens: request.maxTokens,
    };
    return [chat, { model: config?.defaultModels?.imageAnalyze ?? this.config.defaultModels?.imageAnalyze ?? this.defaults.imageAnalyze }];
  }

  /**
   * Analyze images with a vision model, as chat.
   */
  analyzeImage: Provider['analyzeImage'] = (request, ctx, config?: TConfig) => {
    const [chat, metadata] = this.analysisChat(request, config);
    return this.createExecutor(config)(chat, ctx, metadata);
  };

  /**
   * Analyze images, streaming the answer.
   */
  analyzeImageStream: Provider['analyzeImageStream'] = (request, ctx, config?: TConfig) => {
    const [chat, metadata] = this.analysisChat(request, config);
    return this.createStreamer(config)(chat, ctx, metadata);
  };
}
