/**
 * Chat API
 *
 * Provides chat completion functionality with automatic model selection, streaming support,
 * and lifecycle hooks. The Chat API is the primary interface for conversational AI.
 *
 * @example
 * ```typescript
 * // Simple chat completion
 * const response = await ai.chat.get([
 *   { role: 'user', content: 'What is TypeScript?' }
 * ]);
 * console.log(response.content);
 *
 * // Streaming chat
 * for await (const chunk of ai.chat.stream([
 *   { role: 'user', content: 'Write a poem about TypeScript' }
 * ])) {
 *   if (chunk.content) {
 *     process.stdout.write(chunk.content);
 *   }
 * }
 *
 * // With context and metadata
 * const response = await ai.chat.get(
 *   [{ role: 'user', content: 'Hello' }],
 *   {
 *     userId: '123',
 *     metadata: {
 *       model: 'gpt-4',
 *       required: ['chat', 'streaming']
 *     }
 *   }
 * );
 * ```
 */

import { getChunksFromResponse, getInputTokens, getResponseFromChunks, structuredOutput, type Executor, type MessageContentType, type ResponseFormat, type Streamer, type Usage } from '@aeye/core';
import { defaultMaxTokens, INPUT_CAPABILITIES, OUTPUT_CAPABILITIES, supportedRequest } from '../common.js';
import { LENIENT, type Bound } from '@aeye/core';
import type { AI } from '../ai.js';
import type {
  AIBaseTypes,
  AIContext,
  AIContextRequired,
  AIMetadataRequired,
  Chunk,
  ModelCapability,
  ModelHandlerFor,
  ModelInfo,
  ModelParameter,
  Request,
  Response,
  SelectedModelFor
} from '../types.js';
import { BaseAPI } from './base.js';

/**
 * Content whose capability is only preferred: most registries don't record
 * document support.
 */
const PREFERRED_CONTENT: MessageContentType[] = ['file'];

/**
 * Adds the capability mapped to each key present in the request.
 */
function addMapped<K extends string>(target: Set<ModelCapability>, map: Partial<Record<K, ModelCapability>>, keys: Iterable<K>) {
  for (const key of keys) {
    const capability = map[key];
    if (capability) {
      target.add(capability);
    }
  }
}

/**
 * Every content part type used across the request messages.
 */
function contentTypes(request: Request): MessageContentType[] {
  return request.messages.flatMap(message => Array.isArray(message.content) ? message.content.map(part => part.type) : []);
}

/**
 * How the request's output reaches the model: as structured output, JSON
 * mode, or neither (text, or a schema delivered as prompt text).
 */
function outputMode(format: ResponseFormat | undefined): 'structured' | 'json' | undefined {
  return structuredOutput(format) ? 'structured'
    : format === 'json' || (typeof format === 'object' && format.schemaDelivery === 'json') ? 'json'
    : undefined;
}

/**
 * Returns true when a `strict` field expresses a numeric (best-effort)
 * preference rather than a hard `true` / `false`. Default-omitted (undefined)
 * is treated as `1` per the v2 default policy in tool/prompt JSDoc, so it
 * also counts as numeric preference here.
 */
function isNumericStrictPreference(strict: boolean | number | undefined): boolean {
  if (strict === undefined) return true; // default 1
  if (typeof strict === 'number') return strict > 0;
  return false; // true and false are non-preferences for this purpose
}

/**
 * Chat request settings a model may not accept, which a request can do without: each parameter name (as models list
 * them in `supportedParameters`) and the request field that carries it. A model that doesn't list one is still
 * chosen, and the setting is left out of what it is sent.
 */
const SAMPLING: ReadonlyArray<readonly [ModelParameter, 'temperature' | 'topP' | 'frequencyPenalty' | 'presencePenalty' | 'logitBias' | 'seed']> = [
  ['temperature', 'temperature'],
  ['topP', 'topP'],
  ['frequencyPenalty', 'frequencyPenalty'],
  ['presencePenalty', 'presencePenalty'],
  ['logitBias', 'logitBias'],
  ['seed', 'seed'],
];

/**
 * ChatAPI provides methods for chat completions with automatic model selection.
 * Inherits get() and stream() methods from BaseAPI.
 *
 * @template T - AIBaseTypes container with all type information
 */
/** The answer tokens a chat call is estimated at (or its `maxTokens` when lower). */
export const CHAT_OUTPUT_ESTIMATE = 1024;

/** How many conversations' last prompt sizes the chat estimate remembers. */
const SENT_PROMPTS_KEPT = 1000;

/** A schema as the model reads it (its lenient JSON Schema), for estimating its tokens; empty when it can't render. */
function schemaText(schema: Bound<any>): string {
  try {
    return JSON.stringify(schema.render(LENIENT).jsonSchema);
  } catch {
    return '';
  }
}

export class ChatAPI<T extends AIBaseTypes> extends BaseAPI<
  T,
  Request,
  Response,
  Chunk
> {
  constructor(ai: AI<T>) {
    super(ai);
  }

  // ============================================================================
  // REQUIRED ABSTRACT METHOD IMPLEMENTATIONS
  // ============================================================================

  protected getRequiredCapabilities(provided: ModelCapability[], request: Request, forStreaming: boolean): ModelCapability[] {
    const capabilities = new Set<ModelCapability>(['chat', ...provided]);

    if (request) {
      addMapped(capabilities, INPUT_CAPABILITIES, contentTypes(request).filter(type => !PREFERRED_CONTENT.includes(type)));
      addMapped(capabilities, OUTPUT_CAPABILITIES, request.modalities ?? []);

      // Check if request uses reasoning
      if (request.reason !== undefined) {
        capabilities.add('reasoning');
      }

      // Check if request expects JSON output
      const output = outputMode(request.responseFormat);
      if (output) {
        capabilities.add(output);
      }

      // Check if request uses tools
      if (request.tools && request.tools.length > 0) {
        capabilities.add('tools');

        // Tri-state strict: any tool with `strict === true` is a HARD
        // requirement that the chosen model support strict tools. Numeric
        // priority is handled in `getOptionalCapabilities` (preference, not
        // filter). Default-omitted strict (treated as `1` downstream) is
        // *not* a hard requirement — selection still succeeds against
        // models without strict-family declarations.
        if (request.tools.some(t => t.strict === true)) {
          capabilities.add('toolsStrict');
        }
      }
    }

    return Array.from(capabilities);
  }

  protected getRequiredParameters(provided: ModelParameter[], request: Request, forStreaming: boolean): ModelParameter[] {
    const params = new Set<ModelParameter>([...provided]);

    if (request.maxTokens !== undefined) {
      params.add('maxTokens');
    }
    if (request.stop !== undefined) {
      params.add('stop');
    }
    if (request.logProbabilities !== undefined) {
      params.add('logProbabilities');
    }
    const output = outputMode(request.responseFormat);
    if (request.responseFormat === 'text' || output) {
      params.add('responseFormat');
    }
    if (output === 'structured') {
      params.add('structuredOutput');
    }
    if (request.reason !== undefined) {
      params.add('reason');
    }
    if (request.tools !== undefined || request.toolChoice !== undefined) {
      params.add('tools');
      if (request.toolChoice !== undefined) {
        params.add('toolChoice');
      }
    }

    return Array.from(params);
  }

  /**
   * Optional (preferred) capabilities. Adds `'toolsStrict'` when any tool
   * is requesting strict at numeric priority (or default-omitted, which is
   * treated as priority `1`). Hard `strict: true` is handled in the
   * required path; `strict: false` adds nothing.
   *
   * Optional preferences score strict-tool-capable models higher without
   * filtering anyone out, matching the best-effort philosophy.
   */
  protected getOptionalCapabilities(provided: ModelCapability[], request: Request, forStreaming: boolean): ModelCapability[] {
    const optional = new Set<ModelCapability>(provided);

    addMapped(optional, INPUT_CAPABILITIES, contentTypes(request).filter(type => PREFERRED_CONTENT.includes(type)));

    if ((request.tools?.length ?? 0) > 0) {
      const wantsStrictPreference = request.tools!.some(t => isNumericStrictPreference(t.strict));
      if (wantsStrictPreference) {
        optional.add('toolsStrict');
      }
    }

    return Array.from(optional);
  }

  /**
   * Optional (preferred) parameters. Same logic as
   * `getOptionalCapabilities` but at the parameter level.
   */
  protected getOptionalParameters(provided: ModelParameter[], request: Request, forStreaming: boolean): ModelParameter[] {
    const params = new Set<ModelParameter>(provided);

    // Sampling settings are preferences: a model that doesn't take them is still chosen, and they are left out of
    // what it is sent (`forModel`).
    for (const [param, field] of SAMPLING) {
      if (request[field] !== undefined) {
        params.add(param);
      }
    }

    if (request.tools?.some(t => isNumericStrictPreference(t.strict))) {
      params.add('toolsStrict');
    }
    if (request.seed !== undefined) {
      params.add('seed');
    }
    if (request.verbosity !== undefined) {
      params.add('verbosity');
    }
    if (request.serviceTier !== undefined) {
      params.add('serviceTier');
    }

    return Array.from(params);
  }

  protected getNoModelFoundError(): string {
    return 'No compatible model found for criteria';
  }

  protected getErrorType(operation: 'request' | 'stream'): string {
    return operation === 'request' ? 'chat-request-failed' : 'chat-stream-failed';
  }

  protected getErrorMessage(operation: 'request' | 'stream'): string {
    return operation === 'request' ? 'Chat request failed' : 'Chat streaming failed';
  }

  /**
   * The request without the optional settings the chosen model doesn't take (`supportedRequest`): sampling,
   * penalties, logit bias, seed, stop sequences, log probabilities, reasoning, verbosity and service tier that its
   * `supportedParameters` doesn't list are left out. A model that refuses, say, `temperature` (some reasoning models)
   * would otherwise fail the whole request. A model whose parameters aren't known gets the request unchanged.
   */
  protected forModel(request: Request, selected: SelectedModelFor<T>): Request {
    return this.withMaxTokens(supportedRequest(request, selected.model).request, selected.model);
  }

  /**
   * The request with the output token limit `AIConfig.maxOutputTokens` asks for, when it sets none.
   *
   * @internal
   */
  withMaxTokens(request: Request, model: ModelInfo): Request {
    const setting = this.ai.config.maxOutputTokens;
    if (!setting || request.maxTokens !== undefined) {
      return request;
    }
    const maxTokens = defaultMaxTokens(setting, model, this.promptTokens(request));
    return maxTokens === undefined ? request : { ...request, maxTokens };
  }

  /** A request's estimated prompt tokens: its messages, every tool's definition and the response schema. */
  private promptTokens(request: Request): number {
    const tokens = (text: string) => this.ai.estimateRequestUsage({ messages: [{ role: 'user', content: text }] }).text?.input ?? 0;
    const schemas = [
      ...(request.tools ?? []).map((tool) => `${tool.name} ${tool.description ?? ''} ${schemaText(tool.parameters)}`),
      ...(typeof request.responseFormat === 'object' ? [schemaText(request.responseFormat.type)] : []),
    ];
    return getInputTokens(this.ai.estimateRequestUsage(request)) + schemas.reduce((sum, text) => sum + tokens(text), 0);
  }

  /** The prompt tokens last sent per model and `cacheKey`: the part of the next prompt the provider has cached. */
  private readonly sentPrompts = new Map<string, number>();

  /**
   * A conservative estimate of a chat call, so a budget never holds less than it costs:
   *
   * - the prompt is the messages plus every tool's definition and the response schema (the model reads them all);
   * - cache-aware: a request with a `cacheKey` (one conversation) has the part of its prompt the last request with
   *   that key sent priced as a cache read, on a model that reads a cache; the rest, never seen before, is priced as a
   *   cache write where writes cost more than input. Without a `cacheKey` what the provider cached is unknowable, so
   *   the whole prompt is priced at the higher of input and cache write;
   * - the answer: `CHAT_OUTPUT_ESTIMATE` tokens, or `maxTokens` when lower (a typical answer, not the cap: the real
   *   cost settles after the call).
   */
  protected estimateRequestUsage(request: Request, selected: SelectedModelFor<T>): Usage {
    const usage = this.ai.estimateRequestUsage(request);
    const tokens = (text: string) => this.ai.estimateRequestUsage({ messages: [{ role: 'user', content: text }] }).text?.input ?? 0;
    const schemas = [
      ...(request.tools ?? []).map((tool) => `${tool.name} ${tool.description ?? ''} ${schemaText(tool.parameters)}`),
      ...(typeof request.responseFormat === 'object' ? [schemaText(request.responseFormat.type)] : []),
    ];
    const prompt = (usage.text?.input ?? 0) + schemas.reduce((sum, text) => sum + tokens(text), 0);

    const pricing = selected.model.pricing.text ?? {};
    const key = request.cacheKey === undefined ? undefined : `${selected.model.provider}/${selected.model.id}\0${request.cacheKey}`;
    const seen = key === undefined || pricing.cached === undefined ? 0 : Math.min(this.sentPrompts.get(key) ?? 0, prompt);
    if (key !== undefined) {
      this.sentPrompts.delete(key);
      this.sentPrompts.set(key, prompt);
      if (this.sentPrompts.size > SENT_PROMPTS_KEPT) this.sentPrompts.delete(this.sentPrompts.keys().next().value!);
    }
    const fresh = prompt - seen;
    const writes = (pricing.cacheWrite ?? 0) > (pricing.input ?? 0);
    const cap = selected.model.maxOutputTokens && selected.model.maxOutputTokens > 0 ? selected.model.maxOutputTokens : Infinity;
    const output = Math.min(request.maxTokens ?? CHAT_OUTPUT_ESTIMATE, CHAT_OUTPUT_ESTIMATE, cap);
    return {
      ...usage,
      text: {
        ...(writes ? { cacheWrite: fresh } : { input: fresh }),
        ...(seen > 0 ? { cached: seen } : {}),
        ...(output > 0 ? { output } : {}),
      },
    };
  }

  protected async executeRequest<TRuntimeContext extends AIContext<T>>(
    request: Request,
    selected: SelectedModelFor<T>,
    ctx: TRuntimeContext
  ): Promise<Response> {
    if (!selected.provider.createExecutor) {
      throw new Error(`Provider ${selected.provider.name} does not support chat requests`);
    }

    // The provider plans the request's schemas for the selected model
    // (`prepareRequest`): rendering, strict slots, prompt-text delivery.
    const executor = selected.provider.createExecutor(selected.providerConfig);
    return await executor(request, ctx, ctx.metadata);
  }

  protected async *executeStreamRequest<TRuntimeContext extends AIContext<T>>(
    request: Request,
    selected: SelectedModelFor<T>,
    ctx: TRuntimeContext
  ): AsyncIterable<Chunk> {
    if (!selected.provider.createStreamer) {
      throw new Error(`Provider ${selected.provider.name} does not support chat streaming`);
    }

    // The provider plans the request's schemas (see executeRequest).
    const streamer = selected.provider.createStreamer(selected.providerConfig);
    return yield* streamer(request, ctx, ctx.metadata);
  }

  protected responseToChunks(response: Response, model?: SelectedModelFor<T>): Chunk[] {
    return getChunksFromResponse(response);
  }

  protected chunksToResponse(chunks: Chunk[], model?: SelectedModelFor<T>): Response {
    return getResponseFromChunks(chunks, model?.model);
  }

  protected getHandlerGetMethod(
    handler?: ModelHandlerFor<T>
  ): (<TRuntimeContext extends AIContext<T>>(request: Request, ctx: TRuntimeContext) => Promise<Response>) | undefined {
    return handler?.chat?.get;
  }

  protected getHandlerStreamMethod(
    handler?: ModelHandlerFor<T>
  ): (<TRuntimeContext extends AIContext<T>>(request: Request, ctx: TRuntimeContext) => AsyncIterable<Chunk>) | undefined {
    return handler?.chat?.stream;
  }

  protected hasProviderExecutor(selected: SelectedModelFor<T>): boolean {
    return !!selected.provider.createExecutor;
  }

  protected hasProviderStreamer(selected: SelectedModelFor<T>): boolean {
    return !!selected.provider.createStreamer;
  }

  /**
   * Create an executor function for use in core Context.
   * This executor routes through ChatAPI's get method, allowing Prompts
   * to execute chat completions through the context.
   *
   * @returns Executor function
   * @internal
   */
  createExecutor<
    TRuntimeContext extends AIContextRequired<T>,
    TRuntimeMetadata extends AIMetadataRequired<T>
  >(): Executor<TRuntimeContext, TRuntimeMetadata> {
    return async (
      request: Request,
      ctx: TRuntimeContext,
      metadata?: TRuntimeMetadata,
      signal?: AbortSignal
    ): Promise<Response> => {
      return await this.get(request, { ...ctx, metadata, signal });
    };
  }

  /**
   * Create a streamer function for use in core Context.
   * This streamer routes through ChatAPI's stream method, allowing Prompts
   * to execute streaming chat completions through the context.
   *
   * @returns Streamer function
   * @internal
   */
  createStreamer<
    TRuntimeContext extends AIContextRequired<T>,
    TRuntimeMetadata extends AIMetadataRequired<T>
  >(): Streamer<TRuntimeContext, TRuntimeMetadata> {
    const chatAPI = this;
    return async function* (
      request: Request,
      ctx: TRuntimeContext,
      metadata?: TRuntimeMetadata,
      signal?: AbortSignal
    ): AsyncGenerator<Chunk, Response> {
      const chunks: Chunk[] = [];
      for await (const chunk of chatAPI.stream(request, { ...ctx, metadata, signal })) {
        yield chunk;
        chunks.push(chunk);
      }

      return chatAPI.chunksToResponse(chunks);
    };
  }
}
