/**
 * AI Class - Main Entry Point
 *
 * Instance-based AI library similar to OpenAI's SDK.
 * Provides type-safe, scoped access to AI capabilities with hooks and context injection.
 */

import { accumulateUsage, Agent, Events, Extend, Fn, FnResolved, mapSchemaArgs, MessageContentType, Prompt, resolveFn, RetoolResult, Tool, ToolCompatible, ToolResolution, Tuple } from '@aeye/core';
import { BatchAPI } from './apis/batch.js';
import { ChatAPI } from './apis/chat.js';
import { EmbedAPI } from './apis/embed.js';
import { RerankAPI } from './apis/rerank.js';
import { DecideAPI } from './apis/decide.js';
import { ImageAPI } from './apis/image.js';
import { ModelsAPI } from './apis/models.js';
import { SpeechAPI } from './apis/speech.js';
import { TranscribeAPI } from './apis/transcribe.js';
import { ModelRegistry } from './registry.js';
import { DEFAULT_FALLBACK_ESTIMATE, pricingStatus } from './common.js';
import type {
  AgentInput,
  AIBaseMetadata,
  AIBaseTypes,
  AIConfig,
  AIConfigOf,
  AIContext,
  AIContextOptional,
  AIContextRequired,
  AIContextUser,
  AIHooks,
  AIMetadata,
  AIMetadataRequired,
  AIMetadataUser,
  AIProviderNames,
  AIProviders,
  AITypesInfer,
  ComponentFor,
  ComponentInput,
  ComponentOutput,
  Context,
  CoreContext,
  LibraryStats,
  Message,
  ModelInfo,
  ModelOverride,
  PromptInput,
  Providers,
  Request,
  SelectedModelFor,
  StrictPartial,
  ToolInput,
  Usage
} from './types.js';

// Helper types for AI components

type AIToolInput<
  T extends AIBaseTypes,
  TName extends string = string,
  TParams extends object = {},
  TOutput = unknown,
  TRefs extends Tuple<ComponentFor<T>> = []
> = Omit<ToolInput<
  AIContext<T>,
  AIMetadata<T>,
  TName,
  TParams,
  TOutput,
  // @ts-ignore
  TRefs
>, 'types'>;

type AIPromptInput<
  T extends AIBaseTypes,
  TName extends string = string,
  TInput extends object = {},
  TOutput extends object | string = string,
  TTools extends Tuple<ToolCompatible<AIContextRequired<T>, AIMetadataRequired<T>>> = []
> = Omit<PromptInput<
  AIContext<T>,
  AIMetadata<T>,
  TName,
  TInput,
  TOutput,
  // @ts-ignore
  TTools
>, 'types' | 'retool'> & {
  retool?: Fn<RetoolResult<AIContextRequired<T>, AIMetadataRequired<T>, TTools>, [TInput | undefined, Context<T>]>;
};

type AIAgentInput<
  T extends AIBaseTypes,
  TName extends string = string,
  TInput extends object = {},
  TOutput = unknown,
  TRefs extends Tuple<ComponentFor<T>> = []
> = Omit<AgentInput<
  AIContext<T>,
  AIMetadata<T>,
  TName,
  TInput,
  TOutput,
  // @ts-ignore
  TRefs
>, 'types'>;

/**
 * AI Class
 *
 * @template T - AIBaseTypes container with all type information
 *
 * @example
 * ```typescript
 * const ai = AI.with<AppContext, AppMetadata>()
 *   .providers({ openai, openrouter })
 *   .create({
 *     defaultContext: { baseURL: 'https://api.example.com' },
 *     providedContext: async (ctx) => ({ db, user }),
 *     hooks: {
 *       beforeRequest: async (ctx, request, selected, estimatedTokens, estimatedCost) => {
 *         // Check budget
 *       },
 *       afterRequest: async (ctx, request, response, responseComplete, selected, usage, cost) => {
 *         // Track usage
 *       }
 *     }
 *   });
 *
 * // Use the API
 * const response = await ai.chat.get([{ role: 'user', content: 'Hi' }]);
 * ```
 */
export class AI<T extends AIBaseTypes> {
  // Configuration
  public readonly config: AIConfigOf<T>;
  public readonly registry: ModelRegistry<AIProviders<T>>;

  // API Surfaces
  public readonly chat: ChatAPI<T>;
  public readonly image: ImageAPI<T>;
  public readonly speech: SpeechAPI<T>;
  public readonly transcribe: TranscribeAPI<T>;
  public readonly embed: EmbedAPI<T>;
  public readonly rerank: RerankAPI<T>;
  public readonly decide: DecideAPI<T>;
  public readonly batch: BatchAPI<T>;
  public readonly models: ModelsAPI<AIProviders<T>>;

  // Direct Access
  public readonly providers: AIProviders<T>;
  public readonly components: ComponentFor<T>[] = [];
  public hooks: AIHooks<T>;

  // Cumulative tracking for statistics
  private cumulativeCost: number = 0;
  private cumulativeLatency: number = 0;
  private cumulativeRequestCount: number = 0;

  // Computed Values
  public readonly tokens: Record<MessageContentType, {
    divisor: number;
    base64Divisor: number;
    fallback: number;
    max?: number;
  }>;

  /**
   * Static builder for creating AI instances with type inference
   */
  public static with<TContext extends AIContextUser = {}, TMetadata extends AIMetadataUser = {}>() {
    return {
      providers: <TProviders extends Providers>(providers: TProviders) => {
        return {
          create: <TConfig extends Omit<AIConfig<TContext, TMetadata, TProviders>, 'providers'>>(
            config?: TConfig
          ) => {
            return new AI<AITypesInfer<TContext, TMetadata, TProviders, TConfig>>({
              providers,
              ...config,
            });
          },
        };
      },
    };
  }

  constructor(config: AIConfigOf<T>) {
    this.config = config;
    this.hooks = {};

    // Prepare model sources
    const modelSources = [...(config.modelSources || [])];

    // Register given models as a source so they are not lost on refresh
    if (config.models) {
      modelSources.unshift({
        name: 'config',
        fetchModels: async () => config.models!,
      });
    }

    // Initialize registry with model sources
    this.registry = new ModelRegistry<AIProviders<T>>(
      config.providers,
      config.modelOverrides || [],
      config.defaultCostPerMillionTokens || 5.0,
      modelSources,
      config.defaultWeights,
      config.weightProfiles || {}
    );

    // Push in given models without fetching
    if (config.models) {
      this.registry.registerModels(config.models);
    }

    // Register model handlers
    if (config.modelHandlers) {
      for (const handler of config.modelHandlers) {
        this.registry.registerHandler(handler);
      }
    }

    // Initialize API surfaces
    this.chat = new ChatAPI(this);
    this.image = new ImageAPI(this);
    this.speech = new SpeechAPI(this);
    this.transcribe = new TranscribeAPI(this);
    this.embed = new EmbedAPI(this);
    this.rerank = new RerankAPI(this);
    this.decide = new DecideAPI(this);
    this.batch = new BatchAPI(this);
    this.models = new ModelsAPI(this.registry);

    // Direct access to providers
    this.providers = config.providers;

    // Token calculation helpers
    this.tokens = {
      text: {
        divisor: this.config.tokens?.textDivisor || 4,
        base64Divisor: this.config.tokens?.textBase64Divisor || 3,
        fallback: this.config.tokens?.textFallback || 1000,
        max: this.config.tokens?.textMax,
      },
      image: {
        divisor: this.config.tokens?.imageDivisor || 1125,
        base64Divisor: this.config.tokens?.imageBase64Divisor || 1500,
        fallback: this.config.tokens?.imageFallback || 1360,
        max: this.config.tokens?.imageMax || 1360,
      },
      file: {
        divisor: this.config.tokens?.fileDivisor || 3,
        base64Divisor: this.config.tokens?.fileBase64Divisor || 4,
        fallback: this.config.tokens?.fileFallback || 1000,
        max: this.config.tokens?.fileMax,
      },
      audio: {
        divisor: this.config.tokens?.audioDivisor || 3,
        base64Divisor: this.config.tokens?.audioBase64Divisor || 4,
        fallback: this.config.tokens?.audioFallback || 200,
        max: this.config.tokens?.audioMax,
      },
      video: {
        divisor: this.config.tokens?.videoDivisor || 600,
        base64Divisor: this.config.tokens?.videoBase64Divisor || 800,
        fallback: this.config.tokens?.videoFallback || 15000,
        max: this.config.tokens?.videoMax,
      },
    };
  }

  /**
   * Sets the hooks for this AI instance and returns the instance.
   * 
   * @param hooks - Hooks to set
   * @returns this
   */
  withHooks(hooks: AIHooks<T>): this {
    this.hooks = hooks;
    return this;
  }

  /**
   * Build full context from required context
   *
   * Merges defaults → provided → required in that order
   *
   * @param requiredCtx - Required context provided by caller
   * @returns Full AIContext with all fields populated
   */
  async buildContext(requiredCtx: AIContextRequired<T>): Promise<AIContext<T>> {
    const { defaultContext, providedContext } = this.config;

    const ctx: AIContext<T> = {
      ...defaultContext,
      ...(await providedContext?.({
        ...defaultContext,
        ...requiredCtx,
      })),
      ...requiredCtx,
      ai: this,
    } as AIContext<T>;

    return ctx;
  }

  /**
   * Build core context with executor and streamer injected from ChatAPI
   *
   * This is used by Prompts to get stream/execute functions in the context.
   *
   * @param requiredCtx - Required context provided by caller
   * @returns Full context with stream and execute functions
   */
  async buildCoreContext(requiredCtx: AIContextRequired<T>): Promise<Context<T>> {
    const ctx = await this.buildContext(requiredCtx);

    if (ctx.executor && ctx.streamer && ctx.estimateUsage) {
      return ctx;
    }

    // Get executor and streamer from ChatAPI
    const execute = this.chat.createExecutor();
    const stream = this.chat.createStreamer();
    const estimateUsage = this.estimateMessageUsage.bind(this);

    return {
      ...ctx,
      execute,
      stream,
      estimateUsage,
    } as Context<T>;
  }

  /**
   * Build full metadata from required metadata
   *
   * Merges defaults → provided → required in that order
   *
   * @param requiredMetadata - Required metadata provided by caller
   * @returns Full AIMetadata with all fields populated
   */
  async buildMetadata(requiredMetadata: AIMetadataRequired<T>): Promise<AIMetadata<T>> {
    const { defaultMetadata, providedMetadata } = this.config;

    const merged = this.mergeMetadata(
      defaultMetadata,
      requiredMetadata
    );

    return providedMetadata 
      ? this.mergeMetadata(
          defaultMetadata,
          await providedMetadata(merged),
          requiredMetadata,
        )
      : merged;
  }

  /**
   * Merges multiple metadata objects into one. Some properties may be
   * merged in a special way depending on their type. The metadata objects
   * are merged in the order they are provided, with later objects
   * overriding earlier ones.
   * 
   * @param metadatas 
   * @returns 
   */
  mergeMetadata(...metadatas: Array<Partial<AIMetadata<T> | undefined>>): AIMetadata<T> {
    const mergeArray = <V>(a?: V[], b?: V[]): V[] => {
      return a?.length && b?.length 
        ? Array.from(new Set([...a, ...b])) 
        : a?.length 
          ? a 
          : b?.length 
            ? b 
            : [];
    };
    const removeArray = <V>(a?: V[], b?: V[]): V[] | undefined => {
      if (a?.length && b?.length) {
        return a.filter(item => !b.includes(item));
      } else {
        return a?.length ? a : undefined;
      }
    };
    const mergeMin = (a?: number, b?: number): number | undefined => {
      return (a !== undefined && b !== undefined)
        ? Math.min(a, b)
        : a !== undefined ? a : b;
    };
    const mergeMax = (a?: number, b?: number): number | undefined => {
      return (a !== undefined && b !== undefined)
        ? Math.max(a, b)
        : a !== undefined ? a : b;
    };
    const mergeAverage = (a?: number, b?: number): number | undefined => {
      return (a !== undefined && b !== undefined)
        ? (a + b) / 2
        : a !== undefined ? a : b;
    };
    const mergeBudget = (a?: any, b?: any): any => {
      if (!a) return b;
      if (!b) return a;
      const merged: any = { ...a };
      for (const key in b) {
        switch (key) {
          case 'maxCostPerRequest':
            merged[key] = mergeMin(a[key], b[key]);
            break;
          case 'maxCostPerMillionTokens':
            merged[key] = mergeMax(a[key], b[key]);
            break;
          default: 
            merged[key] = b[key];
        }
      }
      return merged;
    };
    const mergeWeights = (a?: any, b?: any): any => {
      if (!a) return b;
      if (!b) return a;
      const merged: any = { ...a };
      for (const key in b) {
        switch (key) {
          case 'cost':
          case 'speed':
          case 'accuracy':
          case 'contextWindow':
            merged[key] = mergeAverage(a[key], b[key]);
            break;
          default: 
            merged[key] = b[key];
            break;
        }
      }
      return merged;
    };
    const mergeProviders = (a?: any, b?: any): any => {
      if (!a) return b;
      if (!b) return a;
      const merged: any = { ...a };
      for (const key in b) {
        switch (key) {
          case 'preferred':
            merged[key] = mergeArray(a[key], b[key]);
            break;
          case 'excluded':
            merged[key] = mergeArray(a[key], b[key]);
            break;
          default:
            merged[key] = b[key];
            break;
        }
      }
      merged.allow = removeArray(merged.allow, merged.deny);
      return merged;
    }

    // A copy: the first is often a shared default (`defaultMetadata`, a component's `metadata`)
    const merged = { ...metadatas[0] } as any;
    for (let i = 1; i < metadatas.length; i++) {
      const metadata = metadatas[i] as any;
      for (const key in metadata) {
        if (metadata[key] === undefined) {
          continue;
        }

        switch (key) {
          case 'zdr':
            // A requirement for zero data retention, once set, stays set
            merged[key] = merged[key] === true || metadata[key] === true;
            break;
          case 'required':
          case 'optional':
            merged[key] = mergeArray(merged[key], metadata[key]);
            break;
          case 'weights':
            merged[key] = mergeWeights(merged[key], metadata[key]);
            break;
          case 'providers':
            merged[key] = mergeProviders(merged[key], metadata[key]);
            break;
          case 'pricing':
          case 'contextWindow':
          case 'outputTokens':
          case 'metrics':
            // For constraint fields, later metadata takes precedence
            merged[key] = metadata[key];
            break;
          default:
            merged[key] = metadata[key];
            break;
        }
      }
    }

    return merged as AIMetadata<T>;
  }

  /**
   * Select a model based on metadata (used by API classes)
   * @internal
   */
  selectModel(metadata: AIMetadata<T>): SelectedModelFor<T> | undefined {
    return this.registry.selectModel(metadata) as SelectedModelFor<T> | undefined;
  }

  /**
   * Estimate usage for a message (used by API classes and Prompts)
   * 
   * @param message - Message to estimate usage for
   * @returns Usage statistics structured to match ModelPricing
   */
  estimateMessageUsage(message: Message): Usage {
    const usage: Usage = {};

    // If message has pre-calculated tokens, return as text input
    if (message.tokens !== undefined) {
      return {
        text: {
          input: message.tokens
        }
      };
    }

    let textTokens = 0;
    let imageTokens = 0;
    let audioTokens = 0;
    let fileTokens = 0;

    let addText = (text: string | undefined) => {
      if (text) {
        textTokens += Math.ceil(text.length / this.tokens.text.divisor);
      }
    };

    addText(message.role);
    addText(message.name || '');
    addText(message.refusal || '');
    addText(message.toolCallId || '');
    
    if (message.toolCalls?.length) {
      addText(JSON.stringify(message.toolCalls));
    }

    if (typeof message.content === 'string') {
      addText(message.content);
    } else if (Array.isArray(message.content)) {
      for (const content of message.content) {
        addText(content.type);

        const metrics = this.tokens[content.type || 'text'];
        let contentTokens = 0;

        if (typeof content.content === 'string') {
          if (content.content.startsWith('data:')) {
            // Base64 data
            contentTokens = metrics.max
              ? Math.min(metrics.max, Math.ceil(content.content.length / metrics.base64Divisor))
              : Math.ceil(content.content.length / metrics.base64Divisor);
          } else if (content.content.startsWith('http') && content.type !== 'text') {
            // URL - use fallback estimate
            contentTokens = metrics.fallback;
          } else {
            addText(content.content);
            continue; // Already added as text
          }
        } else if (content.content instanceof Uint8Array) {
          // Binary data
          contentTokens = Math.ceil(content.content.byteLength / metrics.divisor);
        } else if (content.content instanceof Blob) {
          // Blob data
          contentTokens = Math.ceil(content.content.size / metrics.divisor);
        } else {
          // URL or Stream - use fallback estimate
          contentTokens = metrics.fallback;
        }

        // Categorize tokens by content type
        switch (content.type) {
          case 'image':
            imageTokens += contentTokens;
            break;
          case 'audio':
            audioTokens += contentTokens;
            break;
          case 'file':
            fileTokens += contentTokens;
            break;
          default:
            textTokens += contentTokens;
        }
      }
    }

    // Build structured usage object
    if (textTokens > 0) {
      usage.text = { input: textTokens };
    }
    if (imageTokens > 0) {
      usage.image = { input: imageTokens };
    }
    if (audioTokens > 0) {
      usage.audio = { input: audioTokens };
    }
    // fileTokens are treated as text for now
    if (fileTokens > 0) {
      if (!usage.text) {
        usage.text = {};
      }
      usage.text.input = (usage.text.input || 0) + fileTokens;
    }

    return usage;
  }

  /**
   * Estimate usage for a request (used by API classes)
   * @internal
   */
  estimateRequestUsage(request: Request): Usage {
    const usage: Usage = {};
    
    for (const msg of request.messages) {
      const msgUsage = this.estimateMessageUsage(msg);
      accumulateUsage(usage, msgUsage);
    }
    
    return usage;
  }

  /** Models whose $0 estimate was already reported, so each is reported once. */
  private readonly fallbackReported = new Set<string>();

  /**
   * A call's estimate, never $0 on a model that isn't free: a model with a
   * price whose estimate still came to $0 (an estimator that missed what it
   * bills), or one with no prices at all, gets `AIConfig.fallbackEstimate`
   * (default `DEFAULT_FALLBACK_ESTIMATE`) so a budget can still hold and
   * refuse it. Reported once per model and kind through `console.warn`.
   * @internal
   */
  guardEstimate(model: ModelInfo<AIProviderNames<T>>, estimate: number, kind: string): number {
    if (estimate > 0) return estimate;
    const status = pricingStatus(model);
    if (status === 'free') return estimate;
    const fallback = this.config.fallbackEstimate ?? DEFAULT_FALLBACK_ESTIMATE;
    const key = `${model.provider}/${model.id}/${kind}`;
    if (!this.fallbackReported.has(key)) {
      this.fallbackReported.add(key);
      console.warn(`@aeye/ai: the ${kind} estimate for ${model.provider}/${model.id} came to $0 (${status === 'paid' ? 'its prices miss what this call bills' : 'it lists no prices'}); estimating $${fallback} instead`);
    }
    return fallback;
  }

  /**
   * Calculate cost for a request (used by API classes)
   * Matches the structure of Usage to ModelPricing for accurate cost calculation.
   * @internal
   */
  calculateCost(
    model: ModelInfo<AIProviderNames<T>>,
    usage: Usage
  ): number {
    // Apply overrides if they match
    let pricing = model.pricing;
    if (this.config.modelOverrides) {
      for (const override of this.config.modelOverrides) {
        if (this.matchesOverride(model, override)) {
          pricing = { ...pricing, ...override.overrides.pricing };
        }
      }
    }
    
    // Hosted tools are priced per call
    const perCall = <K extends string>(calls: Partial<Record<K, number>>, prices: Partial<Record<K, number>>) => {
      let total = 0;
      for (const type in calls) {
        total += (calls[type] ?? 0) * (prices[type] ?? 0);
      }
      return total;
    };
    const perMillion = (tokens: number | undefined, price: number | undefined) =>
      tokens && price ? (tokens * price) / 1_000_000 : 0;

    // Unpriced cache reads and writes cost what input does, and unpriced
    // reasoning bills as the output it is.
    const { text = {}, audio = {}, image = {}, reasoning = {}, embeddings = {}, tools = {} } = pricing;
    let cost =
      perMillion(usage.text?.input, text.input) +
      perMillion(usage.text?.output, text.output) +
      perMillion(usage.text?.cached, text.cached ?? text.input) +
      perMillion(usage.text?.cacheWrite, text.cacheWrite ?? text.input) +
      perMillion(usage.text?.cacheWriteLong, text.cacheWriteLong ?? text.cacheWrite ?? text.input) +
      perMillion(usage.audio?.input, audio.input) +
      perMillion(usage.audio?.output, audio.output) +
      (usage.audio?.seconds ?? 0) * (audio.perSecond ?? 0) +
      perMillion(usage.image?.input, image.input) +
      perMillion(usage.image?.tokens, image.tokens) +
      perMillion(usage.reasoning?.input, reasoning.input ?? text.input) +
      perMillion(usage.reasoning?.output, reasoning.output ?? text.output) +
      perMillion(usage.reasoning?.cached, reasoning.cached ?? text.cached ?? text.input) +
      perMillion(usage.embeddings?.tokens, embeddings.cost) +
      (usage.embeddings?.images ?? 0) * (embeddings.perImage ?? 0) +
      (pricing.perRequest ?? 0);

    // Generated images are priced per image by quality and size
    for (const output of usage.image?.output ?? []) {
      const size = image.output
        ?.find(p => p.quality === output.quality)
        ?.sizes.find(s => s.width === output.size.width && s.height === output.size.height);
      cost += (size?.cost ?? 0) * output.count;
    }

    return cost + perCall(usage.tools ?? {}, tools);
  }

  /**
   * Determines whether a given override matches a model.
   * 
   * @param model - Model information
   * @param override - Model override to check
   * @returns 
   */
  matchesOverride(model: ModelInfo, override: ModelOverride): boolean {
    // Provider match
    if (override.provider && override.provider !== model.provider) {
      return false;
    }
  
    // Exact model ID match
    if (override.modelId && override.modelId !== model.id) {
      return false;
    }
  
    // Pattern match
    if (override.modelPattern && !override.modelPattern.test(model.id)) {
      return false;
    }
  
    return true;
  }

  /**
   * Run a component with AI instance context.
   *
   * @param component - Component to run
   * @param input - Input for the component
   * @param ctx - Optional context
   */
  async run<C extends ComponentFor<T>>(
    component: C,
    input: ComponentInput<C>,
    ...[ctx]: AIContextOptional<T>
  ): Promise<ComponentOutput<C>> {
    const coreContext = await this.buildCoreContext(ctx || {} as AIContextRequired<T>);
    if (component instanceof Prompt) {
      coreContext.metadata = this.mergeMetadata(component.input.metadata, coreContext.metadata) as any;
    }

    return await component.run(input, coreContext as any);
  }

  /**
   * Create an enhanced prompt bound to this AI instance.
   *
   * @template TName - Name of the prompt.
   * @template TInput - Input type for the prompt.
   * @template TOutput - Output type for the prompt.
   * @template TTools - Tools used by the prompt.
   * @param options - Prompt configuration options.
   * @returns - An enhanced prompt instance.
   */
  prompt<
    TName extends string = string,
    TInput extends object = {},
    TOutput extends object | string = string,
    TTools extends Tuple<ToolCompatible<AIContextRequired<T>, AIMetadataRequired<T>>> = []
  >(
    options: AIPromptInput<T, TName, TInput, TOutput, TTools>
  ) {
    const { input, schema, config, reconfig, retool, validate, review, applicable, metadataFn, onToolIntercept, resolveTool, ...rest } = options;

    const hydrateFn = <S, TResult>(optionWithInjection: S, getOptionWithoutInjection: (resolved: FnResolved<Exclude<S, undefined>>) => TResult) => {
      return typeof optionWithInjection === 'function'
        ? getOptionWithoutInjection(resolveFn(optionWithInjection) as FnResolved<S>)
        : optionWithInjection as unknown as TResult;
    };

    const getContext = (ctxPartial: AIContextRequired<T>) => {
      return this.buildContext(ctxPartial);
    };

    const prompt = new Prompt<
      AIContextRequired<T>,
      AIMetadataRequired<T>,
      TName,
      TInput,
      TOutput,
      TTools
    >({
      ...rest,
      input: hydrateFn(input, (r) => (async (input, ctxPartial, encode) => {
        return r(input, await getContext(ctxPartial), encode);
      })),
      // The schema's dynamic step gets the full context (`(ctx, input)`).
      schema: schema === undefined ? undefined : mapSchemaArgs(
        schema,
        async (ctxPartial: AIContextRequired<T>, promptInput: TInput) => [await getContext(ctxPartial), promptInput] as [AIContext<T>, TInput],
      ) as any,
      config: hydrateFn(config, (r) => (async (input ,ctxPartial) => {
        return r(input, await getContext(ctxPartial));
      })),
      reconfig: hydrateFn(reconfig, (r) => (async (newConfig, ctxPartial) => {
        return r(newConfig, await getContext(ctxPartial));
      })),
      retool: hydrateFn(retool, (r) => (async (input, ctxPartial) => {
        return r(input, await getContext(ctxPartial)) as Promise<RetoolResult<AIContextRequired<T>, AIMetadataRequired<T>, TTools>>;
      })),
      metadataFn: hydrateFn(metadataFn, (r) => (async (input, ctxPartial) => {
        return r(input, await getContext(ctxPartial));
      })),
      validate: hydrateFn(validate, (r) => (async (output, ctxPartial) => {
        return r(output, await getContext(ctxPartial));
      })),
      review: review && (async (output, context) => review(output, { ...context, ctx: await getContext(context.ctx) })),
      onToolIntercept: onToolIntercept && (async (tool, args, ctxPartial, call) => onToolIntercept(tool, args, await getContext(ctxPartial), call)),
      resolveTool: resolveTool && (async (name, ctxPartial, info) => resolveTool(name, await getContext(ctxPartial), info) as ToolResolution<AIContextRequired<T>, AIMetadataRequired<T>> | undefined),
      applicable: hydrateFn(applicable, (r) => (async (ctxPartial) => {
        return r(await getContext(ctxPartial));
      })),
    });

    // Wrap the prompt's stream method to inject executor/streamer via buildCoreContext
    const ai = this;
    // @ts-ignore
    const originalStream = prompt.stream.bind(prompt);
    prompt.stream = async function* <
      TRuntimeContext extends AIContextRequired<T>, 
      TRuntimeMetadata extends AIMetadataRequired<T>,
      TCoreContext extends CoreContext<TRuntimeContext, TRuntimeMetadata>,
    >(
      input: TInput, 
      preferStream: boolean, 
      toolsOnly: boolean,
      // @ts-ignore
      events: Events<any>, 
      ctxRequired: TCoreContext
    ): AsyncGenerator<any, any, any> {
      // Build core context with executor/streamer
      const coreContext = await ai.buildCoreContext(ctxRequired);
      coreContext.metadata = ai.mergeMetadata(prompt.input.metadata, coreContext.metadata) as any;

      const stream = originalStream(input, preferStream, toolsOnly, events, coreContext as any);
      let result = await stream.next();
      while (!result.done) {
        yield result.value;
        result = await stream.next();
      }
      return result.value;

    } as typeof prompt.stream;

    this.components.push(prompt as unknown as ComponentFor<T>);

    return prompt;
  }

  /**
   * Create an enhanced tool bound to this AI instance
   */
  tool<
    TName extends string = string,
    TParams extends object = {},
    TOutput = unknown,
    TRefs extends Tuple<ComponentFor<T>> = []
  >(
    options: AIToolInput<T, TName, TParams, TOutput, TRefs>
  ) {
    const { input, schema, call, validate, applicable, parallelClaims, ...rest } = options;

    const hydrateFn = <S, TResult>(optionWithInjection: S, getOptionWithoutInjection: (resolved: FnResolved<Exclude<S, undefined>>) => TResult) => {
      return typeof optionWithInjection === 'function'
        ? getOptionWithoutInjection(resolveFn(optionWithInjection) as FnResolved<S>)
        : optionWithInjection as unknown as TResult;
    };

    const getContext = (ctxPartial: AIContextRequired<T>) => {
      return this.buildContext(ctxPartial) as Promise<AIContext<T>>;
    };

    const tool = new Tool<
      AIContextRequired<T>,
      AIMetadataRequired<T>,
      TName,
      TParams,
      Promise<Awaited<TOutput>>,
      TRefs
    >({
      ...rest,
      instructionsFn: hydrateFn(rest.instructionsFn, (r) => (async (ctxPartial, encode) => {
        return r(await getContext(ctxPartial), encode);
      })),
      descriptionFn: hydrateFn(rest.descriptionFn, (r) => (async (ctxPartial) => {
        return r(await getContext(ctxPartial));
      })),
      metadataFn: hydrateFn(rest.metadataFn, (r) => (async (params, ctxPartial) => {
        return r(params, await getContext(ctxPartial));
      })),
      input: hydrateFn(input, (r) => (async (ctxPartial, encode) => {
        return r(await getContext(ctxPartial), encode);
      })),
      // The schema's dynamic step gets the full context.
      schema: mapSchemaArgs(schema, async (ctxPartial: AIContextRequired<T>) => [await getContext(ctxPartial)] as [AIContext<T>]) as any,
      call: hydrateFn(call, (r) => async (params, refs, ctxPartial): Promise<Awaited<TOutput>> => {
        return await r(params, refs, await getContext(ctxPartial));
      }),
      validate: hydrateFn(validate, (r) => (async (params, ctxPartial) => {
        return r(params, await getContext(ctxPartial));
      })),
      applicable: hydrateFn(applicable, (r) => (async (ctxPartial) => {
        return r(await getContext(ctxPartial));
      })),
      parallelClaims: hydrateFn(parallelClaims, (r) => (async (params, ctxPartial) => {
        return r(params, await getContext(ctxPartial));
      })),
    });

    this.components.push(tool as unknown as ComponentFor<T>);

    return tool;
  }

  /**
   * Create an enhanced agent bound to this AI instance
   */
  agent<
    TName extends string = string,
    TInput extends object = {},
    TOutput = unknown,
    TRefs extends Tuple<ComponentFor<T>> = []
  >(
    options: AIAgentInput<T, TName, TInput, TOutput, TRefs>
  ) {
    const { call, applicable, metadataFn, ...rest } = options;

    const hydrateFn = <S, TResult>(optionWithInjection: S, getOptionWithoutInjection: (resolved: FnResolved<Exclude<S, undefined>>) => TResult) => {
      return typeof optionWithInjection === 'function'
        ? getOptionWithoutInjection(resolveFn(optionWithInjection) as FnResolved<S>)
        : optionWithInjection as unknown as TResult;
    };

    const getContext = (ctxPartial: AIContextRequired<T>) => {
      return this.buildContext(ctxPartial) as Promise<AIContext<T>>;
    };

    const agent = new Agent<
      AIContextRequired<T>,
      AIMetadataRequired<T>,
      TName,
      TInput,
      Promise<Awaited<TOutput>>,
      TRefs
    >({
      ...rest,
      call: hydrateFn(call, (r) => (async (input, refs, ctxPartial): Promise<Awaited<TOutput>> => {
        return await r(input, refs, await getContext(ctxPartial));
      })),
      applicable: hydrateFn(applicable, (r) => (async (ctxPartial) => {
        return r(await getContext(ctxPartial));
      })),
      metadataFn: hydrateFn(metadataFn, (r) => (async (input, ctxPartial) => {
        return r(input, await getContext(ctxPartial));
      })),
    });

    this.components.push(agent as unknown as ComponentFor<T>);

    return agent;
  }

  /**
   * Extend this AI instance with additional context type
   *
   * Creates a new AI instance that shares the base model registry but can have
   * its own models, overrides, handlers, and extended context type.
   *
   * @example
   * ```typescript
   * const chatAI = ai.extend<{ chat: Chat, chatMessage: ChatMessage }>({
   *   defaultContext: { chat, chatMessage },
   *   modelOverrides: [...]
   * });
   * const chatAgent = chatAI.agent({...});
   * ```
   */
  extend<
    TExtendedContext extends object = {},
    TExtendedMetadata extends object = {},
  >(
    config?: Partial<AIConfig<
      Extend<T['Context'], TExtendedContext>,
      Extend<T['Metadata'], TExtendedMetadata>,
      AIProviders<T>
    >>
  ) {
    type TConfig = typeof config & {};
    type TContext = Extend<T['Context'], TExtendedContext>;
    type TMetadata = Extend<T['Metadata'], TExtendedMetadata>;
    type TProviders = AIProviders<T>;

    return new AI<AITypesInfer<
      TContext,
      TMetadata,
      TProviders,
      TConfig
    >>({
      // Base config
      ...this.config,
      // Override with new options
      ...config,

      // Merge objects additively
      defaultContext: {
        ...this.config.defaultContext,
        ...config?.defaultContext,
      },
      defaultMetadata: this.mergeMetadata(this.config.defaultMetadata, config?.defaultMetadata) as StrictPartial<TMetadata & AIBaseMetadata<TProviders>>,
      providers: {
        ...this.config.providers,
        ...config?.providers,
      },

      // Merge arrays additively
      models: [
        ...(this.config.models || []),
        ...(config?.models || []),
      ],
      modelOverrides: [
        ...(this.config.modelOverrides || []),
        ...(config?.modelOverrides || []),
      ],
      modelHandlers: [
        ...(this.config.modelHandlers || []),
        ...(config?.modelHandlers || []),
      ],

      // Token estimation numbers
      tokens: {
        ...this.config.tokens,
        ...config?.tokens,
      },

      // Default scoring weights
      defaultWeights: {
        ...this.config.defaultWeights,
        ...config?.defaultWeights,
      },
      // Weight profiles: merge
      weightProfiles: {
        ...this.config.weightProfiles,
        ...config?.weightProfiles,
      },
    } as AIConfig<TContext, TMetadata, TProviders>);
  }

  /**
   * Track a request's cost and latency for statistics.
   * Called internally by API classes after successful requests.
   *
   * @param cost - Cost of the request in dollars
   * @param latency - Latency of the request in milliseconds
   * @internal
   */
  trackRequest(cost: number, latency: number): void {
    this.cumulativeCost += cost;
    this.cumulativeLatency += latency;
    this.cumulativeRequestCount += 1;
  }

  /**
   * Get library statistics
   */
  stats(): LibraryStats {
    const models = this.registry.listModels();
    const modelsByProvider: Record<string, number> = {};

    for (const model of models) {
      modelsByProvider[model.provider] = (modelsByProvider[model.provider] || 0) + 1;
    }

    // Calculate aggregate metrics
    let totalRequests = 0;
    let successfulRequests = 0;
    let failedRequests = 0;

    for (const model of models) {
      if (model.metrics) {
        totalRequests += model.metrics.requestCount || 0;
        successfulRequests += model.metrics.successCount || 0;
        failedRequests += model.metrics.failureCount || 0;
      }
    }

    return {
      totalModels: models.length,
      modelsByProvider,
      totalRequests,
      successfulRequests,
      failedRequests,
      averageCost: this.cumulativeRequestCount > 0 ? this.cumulativeCost / this.cumulativeRequestCount : 0,
      averageLatency: this.cumulativeRequestCount > 0 ? this.cumulativeLatency / this.cumulativeRequestCount : 0,
    };
  }
}
