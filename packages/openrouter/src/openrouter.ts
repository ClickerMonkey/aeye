/**
 * OpenRouter Provider
 *
 * Provider for OpenRouter API with provider-specific routing and fallback options.
 *
 * Strict structured output enforcement:
 *   OpenRouter may route a strict `json_schema` request to a best-effort provider
 *   that ignores `response_format`, so the model emits non-conforming JSON (e.g. it
 *   echoes the schema instead of an instance). To prevent this, whenever the outgoing
 *   request carries a strict json_schema response format, this provider sets
 *   `provider.require_parameters = true` — OpenRouter's documented routing enforcement
 *   that only picks providers honoring every supplied parameter (including the schema).
 *   This auto-enforcement is ON by default and can be opted out per-call by setting
 *   `defaultParams.providers.requireParameters` explicitly (`false` disables, `true`
 *   forces regardless of strictness). See {@link OpenRouterConfig.defaultParams}.
 */

import type { AIContextAny, BatchJob, EmbeddingInput, EmbeddingRequest, EmbeddingResponse, SpeechRequest, TranscriptionRequest, ImageEditRequest, ImageGenerationRequest, ImageGenerationResponse, ImageOutputOptions, Message, ModelCapability, ModelInfo, ModelParameter, ModelTokenizer, Provider } from '@aeye/ai';
import { detectTier, embeddingImageURL, INPUT_CAPABILITIES, isEmbeddingImage, OUTPUT_CAPABILITIES, refuseHostedToolsUnderZDR, refuseUnderZDR, type ModelPrivacy, type ZDRPolicy } from '@aeye/ai';
import { type Chunk, type GeneratedImage, type HostedTool, type MessageContent, type Reasoning, type ModelSchema, REASONING_EFFORTS, replaysTo, type Request, type Resource, type Response, type SchemaRejectedError, schemaRejection, type Usage, toBase64, withAllowedTools } from '@aeye/core';
import { type BatchSubmission, type DefaultModels, OpenAIConfig, OpenAIProvider, type OperationRun, ProviderError, type RerankParams, fromSystemOneAnswers, toSystemOneParams } from '@aeye/openai';
import OpenAI from 'openai';
import { fetchModels, fetchZDREndpoints } from './source.js';

/**
 * The schema rules of an OpenRouter model with none: lenient (see
 * `OpenRouterProvider.schemaDefaults`). `@aeye/models` gives each upstream
 * family's models their dialect.
 */
export const OPENROUTER_SCHEMA_DEFAULTS: ModelSchema = Object.freeze({ base: 'lenient' });
import type { OpenRouterBatch, OpenRouterChatChunk, OpenRouterDecision, OpenRouterEmbeddingInput, OpenRouterEndpoint, OpenRouterChatRequest, OpenRouterChatResponse, OpenRouterContentPart, OpenRouterCost, OpenRouterImage, OpenRouterMetrics, OpenRouterModel, OpenRouterOutput, OpenRouterPlugin, OpenRouterProviderPreferences, OpenRouterRequestMessage, OpenRouterRerank, OpenRouterServerTool, OpenRouterUsage } from './types.js';

/**
 * OpenRouter provider configuration. Requests always go through chat
 * completions, where OpenRouter serves routing, plugins, and server tools.
 */
export interface OpenRouterConfig extends Omit<OpenAIConfig, 'api'> {
  defaultParams?: {
    siteUrl?: string;
    appName?: string;
    providers?: {
      order?: string[];
      allowFallbacks?: boolean;
      /**
       * Controls OpenRouter's `provider.require_parameters` routing enforcement,
       * which restricts routing to providers that honor every supplied parameter.
       *
       * - `true`  — always force enforcement.
       * - `false` — never force it (opt out even for strict structured output).
       * - `undefined` (default) — auto-enable ONLY when the request carries a strict
       *   `json_schema` response format, so strict structured outputs are actually
       *   enforced instead of silently degrading to a best-effort provider.
       *
       * Non-strict requests are unaffected unless this is explicitly set.
       */
      requireParameters?: boolean;
      dataCollection?: OpenRouterProviderPreferences['data_collection'];
      /**
       * Route only to zero-data-retention endpoints, on every call (chat,
       * images, embeddings, speech, rerank, decisions). Like
       * `privacy.requireZDR`: every call requires zero data retention, so
       * selection skips models no ZDR endpoint serves and a call that can't
       * keep it (transcription, server tools, batches) is refused.
       */
      zdr?: boolean;
      // Only route to providers that allow training on outputs
      enforceDistillableText?: boolean;
      only?: string[];
      ignore?: string[];
      quantizations?: OpenRouterProviderPreferences['quantizations'];
      sort?: OpenRouterProviderPreferences['sort'];
      // Preferred median throughput floor (tokens/second) and latency ceiling (seconds)
      preferredMinThroughput?: number;
      preferredMaxLatency?: number;
      maxPrice?: OpenRouterProviderPreferences['max_price'];
    };
    // Models to fall back to, in order, when the requested one fails
    fallbackModels?: string[];
    // Plugins applied to every request
    plugins?: OpenRouterPlugin[];
    /**
     * @deprecated OpenRouter replaced transforms with plugins; `middle-out`
     * is sent as the `context-compression` plugin.
     */
    transforms?: string[];
  };
}

/**
 * OpenRouter parameter names to our ModelParameter names
 */
const PARAMETERS: Partial<Record<string, ModelParameter>> = {
  max_tokens: 'maxTokens',
  max_completion_tokens: 'maxTokens',
  temperature: 'temperature',
  top_p: 'topP',
  frequency_penalty: 'frequencyPenalty',
  presence_penalty: 'presencePenalty',
  stop: 'stop',
  seed: 'seed',
  response_format: 'responseFormat',
  structured_outputs: 'structuredOutput',
  tools: 'tools',
  tool_choice: 'toolChoice',
  logit_bias: 'logitBias',
  logprobs: 'logProbabilities',
  top_logprobs: 'logProbabilities',
  reasoning: 'reason',
  reasoning_effort: 'reason',
  include_reasoning: 'reason',
  verbosity: 'verbosity',
};

/**
 * Capabilities a model has for each modality it produces: chat output, plus
 * OpenRouter's dedicated media and embedding endpoints.
 */
const PRODUCES: Partial<Record<OpenRouterOutput, ModelCapability>> = {
  ...OUTPUT_CAPABILITIES,
  text: 'chat',
  speech: 'audio',
  transcription: 'hearing',
  embeddings: 'embedding',
  rerank: 'rerank',
  decisions: 'decision',
};

/**
 * Capabilities a model has for each parameter it accepts.
 */
const PARAMETER_CAPABILITIES: Partial<Record<string, ModelCapability>> = {
  tools: 'tools',
  tool_choice: 'tools',
  reasoning: 'reasoning',
  include_reasoning: 'reasoning',
  response_format: 'json',
  structured_outputs: 'structured',
};

/**
 * Server tool call counts in usage, by the hosted tool they belong to.
 */
const SERVER_TOOL_USAGE: Partial<Record<string, HostedTool['type']>> = {
  web_search_requests: 'web_search',
  web_fetch_requests: 'web_fetch',
  image_generation_requests: 'image_generation',
};

/**
 * OpenRouter's server tools, which its zero data retention doesn't cover
 * (it covers routing to the model only: openrouter.ai/docs/features/zdr).
 */
const ZDR_KEPT_TOOLS: Readonly<Record<string, string>> = {
  web_search: 'runs at OpenRouter, outside the zero-data-retention routing',
  web_fetch: 'runs at OpenRouter, outside the zero-data-retention routing',
  image_generation: 'runs at OpenRouter, outside the zero-data-retention routing',
};

/**
 * Aspect ratios image models accept.
 */
const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

/**
 * Models used when neither the request, the context, nor the config names one.
 */
const DEFAULT_MODELS: DefaultModels = {
  imageGenerate: 'google/gemini-3.1-flash-image',
  imageEdit: 'google/gemini-3.1-flash-image',
  imageAnalyze: 'openai/gpt-5.4-mini',
  transcription: 'openai/gpt-transcribe',
  embedding: 'openai/text-embedding-3-small',
  rerank: 'cohere/rerank-v3.5',
  decision: 'typesafe/jev-1.14',
};

/**
 * Detect capabilities from modalities and supported parameters
 */
function detectCapabilities(model: OpenRouterModel): Set<ModelCapability> {
  const capabilities = new Set<ModelCapability>();
  const add = (capability: ModelCapability | undefined) => capability && capabilities.add(capability);

  model.architecture.input_modalities.forEach(modality => add(INPUT_CAPABILITIES[modality]));
  model.architecture.output_modalities.forEach(modality => add(PRODUCES[modality]));
  model.supported_parameters.forEach(param => add(PARAMETER_CAPABILITIES[param]));
  if (capabilities.has('chat')) {
    capabilities.add('streaming');
  }
  // An embedding model that reads images embeds them, in the space of its text
  const inputs = model.architecture.input_modalities;
  if (capabilities.has('embedding') && inputs.includes('image')) {
    capabilities.add('imageEmbedding');
    if (inputs.includes('text')) {
      capabilities.add('crossModalEmbedding');
    }
  }
  return capabilities;
}

/**
 * A price string as a number, or undefined when free or absent.
 */
function price(value: string | undefined): number | undefined {
  const parsed = Number(value);
  return parsed > 0 ? parsed : undefined;
}

/**
 * A per-token price string as dollars per million tokens.
 */
function perMillion(value: string | undefined): number | undefined {
  const parsed = price(value);
  return parsed && parsed * 1_000_000;
}

/**
 * The vector size an embedding model's description states (`768-dimensional`,
 * `1,536-dimension vectors`, `1024 dimensions`), when it states exactly one:
 * OpenRouter's listing has no field for it.
 *
 * @param description The model's description
 */
export function describedDimensions(description: string | undefined): number | undefined {
  const sizes = new Set([...(description ?? '').matchAll(/\b(\d{1,2},?\d{3}|\d{3})[- ]dimension(?:s|al)?\b/gi)].map(match => Number(match[1].replace(',', ''))));
  return sizes.size === 1 ? [...sizes][0] : undefined;
}

/**
 * What OpenRouter's zero-data-retention endpoint list (`/endpoints/zdr`) says
 * of each model, by model id: the endpoints (upstream tags) that serve it with
 * zero data retention, and which of them may keep flagged content for safety
 * review.
 *
 * @param endpoints The list's entries
 */
export function zdrIndex(endpoints: readonly OpenRouterEndpoint[]): Map<string, ModelPrivacy> {
  const index = new Map<string, ModelPrivacy & { zdrEndpoints: string[] }>();
  for (const endpoint of endpoints) {
    if (!endpoint.model_id) continue;
    const privacy = index.get(endpoint.model_id) ?? { zdr: true, zdrBy: 'request' as const, zdrEndpoints: [] };
    if (!privacy.zdrEndpoints.includes(endpoint.tag)) privacy.zdrEndpoints.push(endpoint.tag);
    if (endpoint.safety_retention && !privacy.safetyRetention?.includes(endpoint.tag)) (privacy.safetyRetention ??= []).push(endpoint.tag);
    index.set(endpoint.model_id, privacy);
  }
  for (const privacy of index.values()) {
    privacy.zdrEndpoints.sort();
    privacy.safetyRetention?.sort();
  }
  return index;
}

/**
 * A model's privacy from the zero-data-retention list: its ZDR endpoints, or
 * `zdr: false` when the list (known, not empty) has none for it. Undefined
 * when the list is unknown (empty: it failed to load).
 *
 * @param id The model id
 * @param zdr The list by model (`zdrIndex`), or just the ids of the models in it
 */
export function openRouterPrivacy(id: string, zdr: ReadonlySet<string> | ReadonlyMap<string, ModelPrivacy>): ModelPrivacy | undefined {
  if (zdr.size === 0) return undefined;
  const found = zdr instanceof Map ? zdr.get(id) : (zdr as ReadonlySet<string>).has(id) ? { zdr: true, zdrBy: 'request' as const } : undefined;
  if (!found) {
    return { zdr: false, reason: `no endpoint OpenRouter lists as zero data retention serves ${id}` };
  }
  return {
    ...found,
    ...(found.zdrEndpoints ? { zdrEndpoints: [...found.zdrEndpoints] } : {}),
    ...(found.safetyRetention ? { safetyRetention: [...found.safetyRetention] } : {}),
  };
}

/**
 * Whether an OpenRouter model runs only in batches, and the model it
 * batches: OpenRouter lists a `:batch` variant of each model `/batches`
 * takes, with the batch prices, served by `/api/v1/batches` alone (its
 * `endpoints`). A batch names the model itself (the variant's id without
 * `:batch`), so the variant is `batchOnly` with that id as `batchOf`.
 *
 * @param id The model id
 * @param endpoints The API routes that serve it, when the listing says
 */
export function openRouterBatchVariant(id: string, endpoints?: readonly string[] | null): Pick<ModelInfo, 'batchOnly' | 'batchOf'> | undefined {
  const batchRoutesOnly = !!endpoints?.length && endpoints.every(endpoint => /\/batches$/.test(endpoint));
  if (!batchRoutesOnly && !id.endsWith(':batch')) {
    return undefined;
  }
  return { batchOnly: true, batchOf: id.replace(/:batch$/, '') };
}

/**
 * Convert OpenRouter model to ModelInfo with full details
 */
export function convertOpenRouterModel(
  model: OpenRouterModel,
  zdr: ReadonlySet<string> | ReadonlyMap<string, ModelPrivacy>,
  metrics?: OpenRouterMetrics | null
): ModelInfo {
  const capabilities = detectCapabilities(model);
  const privacy = openRouterPrivacy(model.id, zdr);
  if (privacy?.zdr) {
    capabilities.add('zdr');
  }
  // A batch variant answers in batches only: nothing streams
  const batch = openRouterBatchVariant(model.id, model.endpoints);
  if (batch) {
    capabilities.delete('streaming');
  }
  const { pricing } = model;
  const embeds = capabilities.has('embedding');
  const dimensions = embeds ? describedDimensions(model.description) : undefined;
  const supportedEfforts = model.reasoning?.supported_efforts;

  return {
    provider: 'openrouter',
    id: model.id,
    name: model.name,
    capabilities,
    tier: detectTier(model.name),
    pricing: {
      text: embeds ? undefined : {
        input: perMillion(pricing.prompt),
        output: perMillion(pricing.completion),
        cached: perMillion(pricing.input_cache_read),
        cacheWrite: perMillion(pricing.input_cache_write),
      },
      image: price(pricing.image_token) || price(pricing.image_output)
        ? { input: perMillion(pricing.image_token), tokens: perMillion(pricing.image_output) }
        : undefined,
      audio: price(pricing.audio) || price(pricing.audio_output)
        ? { input: perMillion(pricing.audio), output: perMillion(pricing.audio_output) }
        : undefined,
      reasoning: price(pricing.internal_reasoning) ? { output: perMillion(pricing.internal_reasoning) } : undefined,
      embeddings: embeds ? { cost: perMillion(pricing.prompt) } : undefined,
      tools: price(pricing.web_search) ? { web_search: price(pricing.web_search) } : undefined,
      perRequest: price(pricing.request),
    },
    contextWindow: model.context_length,
    maxOutputTokens: model.top_provider.max_completion_tokens ?? undefined,
    tokenizer: model.architecture.tokenizer,
    supportedParameters: new Set(model.supported_parameters.flatMap(param => PARAMETERS[param] ?? [])),
    reasoningEfforts: supportedEfforts && REASONING_EFFORTS.filter(effort => supportedEfforts.includes(effort)),
    retiresAt: model.expiration_date?.slice(0, 10),
    ...batch,
    privacy,
    embedding: dimensions ? { dimensions } : undefined,
    // Only emit metrics for FINITE values. A scraped page value that fails to
    // parse yields NaN, which `JSON.stringify` turns into `null` — poisoning the
    // generated `ModelInfo` (whose metric fields are `number | undefined`).
    metrics: metrics && (Number.isFinite(metrics.latency) || Number.isFinite(metrics.throughput)) ? {
      timeToFirstToken: Number.isFinite(metrics.latency) ? metrics.latency : undefined,
      tokensPerSecond: Number.isFinite(metrics.throughput) ? metrics.throughput : undefined,
    } : undefined,
    metadata: {
      description: model.description,
      defaultParameters: model.default_parameters,
      canonicalSlug: model.canonical_slug,
      huggingFaceId: model.hugging_face_id,
      created: model.created,
      knowledgeCutoff: model.knowledge_cutoff ?? undefined,
      voices: model.supported_voices ?? undefined,
      uptime: Number.isFinite(metrics?.uptime) ? metrics?.uptime : undefined,
    },
  };
}

/**
 * A hosted tool as an OpenRouter server tool.
 */
function toServerTool(tool: HostedTool): OpenRouterServerTool {
  switch (tool.type) {
    case 'web_search':
      return {
        type: 'openrouter:web_search',
        parameters: { max_results: tool.maxResults, allowed_domains: tool.allowedDomains, excluded_domains: tool.blockedDomains },
      };
    case 'web_fetch':
      return { type: 'openrouter:web_fetch' };
    case 'image_generation':
      return { type: 'openrouter:image_generation' };
    default:
      throw new ProviderError('openrouter', `The ${tool.type} hosted tool is not available on OpenRouter`);
  }
}

/**
 * The supported aspect ratio closest to a WIDTHxHEIGHT size.
 */
function aspectRatio(size: string): string {
  const [width, height] = size.split('x').map(Number);
  const ratio = (r: string) => { const [w, h] = r.split(':').map(Number); return w / h; };
  return ASPECT_RATIOS.reduce((best, r) =>
    Math.abs(ratio(r) - width / height) < Math.abs(ratio(best) - width / height) ? r : best
  );
}

/**
 * Images a chat model produced.
 */
function toImages(images: OpenRouterImage[] | undefined): GeneratedImage[] | undefined {
  return images?.length ? images.map(image => ({ url: image.image_url.url })) : undefined;
}

/**
 * Usage beyond what the OpenAI shape carries: server tool calls, and the
 * full cost, which with BYOK is OpenRouter's fee plus the provider's bill.
 */
function augmentUsage(target: Usage, usage: OpenRouterUsage) {
  for (const [key, calls] of Object.entries(usage.server_tool_use_details ?? {})) {
    const tool = SERVER_TOOL_USAGE[key];
    if (tool && calls) {
      target.tools = { ...target.tools, [tool]: calls };
    }
  }
  const cost = openRouterCost(usage);
  if (cost !== undefined) {
    target.cost = cost;
  }
}

/**
 * The full cost of a call as OpenRouter reports it: with BYOK, OpenRouter's
 * fee (`cost`, often 0) plus what the provider bills the key
 * (`upstream_inference_cost`). Undefined when it reported no cost.
 */
export function openRouterCost(usage: OpenRouterCost | null | undefined): number | undefined {
  if (usage?.cost === undefined) return undefined;
  return usage.cost + (usage.is_byok ? usage.cost_details?.upstream_inference_cost ?? 0 : 0);
}

/**
 * OpenRouter provider implementation extending base OpenAI-compatible provider
 */
export class OpenRouterProvider extends OpenAIProvider<OpenRouterConfig> implements Provider<OpenRouterConfig> {
  readonly name = 'openrouter';

  protected override readonly defaults = DEFAULT_MODELS;

  /**
   * OpenRouter is a router, not a model host: it speaks an OpenAI-shaped API
   * but forwards each request to the upstream provider that actually serves
   * the model, translating the tool/response schemas on the way. So the wire
   * dialect that matters is the UPSTREAM model's, which is the model's data
   * (`ModelInfo.schema`, set by `@aeye/models`' overrides/openrouter.ts for
   * each upstream family); this set is the families OpenRouter can carry.
   *
   * The inherited default is `['openai']` — correct for api.openai.com, wrong
   * here, and it silently forced EVERY tool schema through LENIENT no matter
   * which family the model belonged to. LENIENT encodes `z.any()` as a
   * self-referencing `$defs/Any`, which Gemini's function-calling grammar
   * compiler rejects with `400 INVALID_ARGUMENT` as soon as a tool call is
   * forced. (Before the @aeye/schema integration) the delivery fallback never hid this because it resolved
   * the family itself and only covered `response_format`, not tools — which was
   * why structured output looked family-aware while tools were not.
   */
  protected override supportedStrictFamilies: ReadonlySet<string> =
    new Set<string>(['openai', 'anthropic', 'google', 'xai']);

  /**
   * The schema rules of a model with none: lenient. OpenRouter's model list
   * doesn't say an upstream model's dialect, so it comes only from the
   * model's data (`@aeye/models`), never from the vendor prefix of its id.
   */
  protected override schemaDefaults: ModelSchema = OPENROUTER_SCHEMA_DEFAULTS;

  // Reasoning of each converted assistant message, re-attached when the
  // messages are assembled
  private readonly reasoningOf = new WeakMap<OpenAI.Chat.ChatCompletionMessageParam, Reasoning>();

  /**
   * OpenRouter holds zero data retention per request: `provider.zdr: true`
   * routes only to ZDR endpoints (and OpenRouter refuses a call none serves).
   */
  protected override zdrPolicy(config: OpenRouterConfig): ZDRPolicy {
    return { provider: this.name, by: 'request', account: config.privacy?.zdrAccount === true };
  }

  /**
   * Every call requires zero data retention when the config says so
   * (`privacy.requireZDR`) or routes only to ZDR endpoints
   * (`defaultParams.providers.zdr`).
   */
  override requiresZDR = (config?: OpenRouterConfig): boolean => {
    const effective = { ...this.config, ...config };
    return effective.privacy?.requireZDR === true || effective.defaultParams?.providers?.zdr === true;
  };

  /**
   * The provider routing every call sends (chat, images, embeddings, speech,
   * rerank, decisions): `defaultParams.providers` on the wire, and under zero
   * data retention `zdr: true` with `data_collection: 'deny'`. Undefined when
   * there is none.
   *
   * @param config The effective config
   * @param zdr Whether the call requires zero data retention
   */
  protected routing(config: OpenRouterConfig, zdr: boolean): OpenRouterProviderPreferences | undefined {
    const providers = config.defaultParams?.providers;
    if (!providers && !zdr) {
      return undefined;
    }
    const { allowFallbacks, requireParameters, dataCollection, enforceDistillableText, preferredMinThroughput, preferredMaxLatency, maxPrice, ...rest } = providers ?? {};
    const routing: OpenRouterProviderPreferences = {
      allow_fallbacks: allowFallbacks,
      require_parameters: requireParameters,
      data_collection: dataCollection,
      enforce_distillable_text: enforceDistillableText,
      preferred_min_throughput: preferredMinThroughput,
      preferred_max_latency: preferredMaxLatency,
      max_price: maxPrice,
      ...rest,
    };
    if (zdr) {
      routing.zdr = true;
      routing.data_collection = 'deny';
    }
    // Only what is set goes on the wire
    for (const key of Object.keys(routing) as Array<keyof OpenRouterProviderPreferences>) {
      if (routing[key] === undefined) delete routing[key];
    }
    return Object.keys(routing).length ? routing : undefined;
  }

  /**
   * Embeddings take the same provider routing as chat.
   */
  protected override augmentEmbeddingRequest<TParams extends OpenAI.EmbeddingCreateParams>(params: TParams, _request: EmbeddingRequest, config: OpenRouterConfig, run?: OperationRun<OpenRouterConfig>): void {
    const routing = this.routing(config, run?.zdr ?? this.requiresZDR(config));
    if (routing) {
      (params as TParams & { provider?: OpenRouterProviderPreferences }).provider = routing;
    }
  }

  /**
   * Speech takes the same provider routing as chat.
   */
  protected override augmentSpeechRequest<TParams extends OpenAI.Audio.SpeechCreateParams>(params: TParams, _request: SpeechRequest, config: OpenRouterConfig, run?: OperationRun<OpenRouterConfig>): void {
    const routing = this.routing(config, run?.zdr ?? this.requiresZDR(config));
    if (routing) {
      (params as TParams & { provider?: OpenRouterProviderPreferences }).provider = routing;
    }
  }

  /** OpenRouter passes on any audio format the model's provider takes (openrouter.ai/docs/guides/overview/multimodal/audio, read 2026-12-16). */
  protected override audioInputFormats: ReadonlySet<string> | undefined = undefined;

  /**
   * Transcription uploads the audio as a form, which carries no provider
   * routing: refused when the call requires zero data retention.
   */
  protected override augmentTranscriptionRequest<TParams extends OpenAI.Audio.TranscriptionCreateParams>(params: TParams, _request: TranscriptionRequest, config: OpenRouterConfig, run?: OperationRun<OpenRouterConfig>): void {
    refuseUnderZDR(run?.zdr ?? this.requiresZDR(config), this.name, params.model, 'transcription uploads audio as a form, which carries no zero-data-retention routing');
  }

  protected createClient(config: OpenRouterConfig): OpenAI {
    return new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL || 'https://openrouter.ai/api/v1',
      project: config.project,
      organization: config.organization,
      defaultHeaders: {
        'HTTP-Referer': config.defaultParams?.siteUrl,
        'X-Title': config.defaultParams?.appName,
      },
    });
  }

  protected convertModel(model: OpenAI.Model): ModelInfo {
    // This won't be used since we override listModels, but provide implementation
    return {
      provider: 'openrouter',
      id: model.id,
      name: model.id,
      capabilities: new Set(['chat', 'streaming']),
      tier: detectTier(model.id),
      pricing: {},
      contextWindow: 0,
      maxOutputTokens: undefined,
      metadata: {},
    };
  }

  /**
   * OpenRouter serves hosted tools and reasoning options through chat
   * completions, so the Responses API is never needed.
   */
  protected override usesResponses(): boolean {
    return false;
  }

  /**
   * OpenRouter doesn't honor `allowed_tools` (models still call the others,
   * and some upstreams reject it), so only the allowed tools are sent.
   */
  protected override buildChatParams(request: Request, run: OperationRun<OpenRouterConfig>, streaming: boolean) {
    return super.buildChatParams(withAllowedTools(request), run, streaming);
  }

  /**
   * Every OpenRouter 404 on a call is about routing: the model is gone, or no
   * endpoint for it fits the request ("No endpoints found that support…", or
   * that match the account's data policy). An id it doesn't know is a 400.
   */
  protected override isUnavailable(error: Error, status: number): boolean {
    return status === 404 || (status === 400 && /not a valid model id/i.test(error.message));
  }

  /**
   * OpenRouter reports an upstream's rejection as "Provider returned error",
   * with the upstream's own message in `metadata.raw`.
   */
  protected override rejectedSchema(request: Request, error: Error): SchemaRejectedError | undefined {
    const body = 'error' in error ? error.error : undefined;
    const metadata = body && typeof body === 'object' && 'metadata' in body ? body.metadata : undefined;
    const raw = metadata && typeof metadata === 'object' && 'raw' in metadata && typeof metadata.raw === 'string' ? metadata.raw : '';
    return schemaRejection(request, error, `${error.message} ${raw}`);
  }

  /**
   * OpenRouter strips `strict` from tools bound for Anthropic unless the
   * request carries Anthropic's structured-outputs beta flag, so a strict tool
   * would silently go unenforced (openrouter.ai/docs/guides/routing/provider-selection,
   * read 2026-11-04). Other upstreams ignore the header.
   */
  protected override chatHeaders(params: OpenAI.Chat.ChatCompletionCreateParams): Record<string, string> | undefined {
    const strictTool = params.tools?.some(tool => tool.type === 'function' && tool.function.strict);
    return strictTool ? { 'x-anthropic-beta': 'structured-outputs-2025-11-13' } : undefined;
  }

  /**
   * Augment chat request with OpenRouter-specific parameters
   */
  protected override augmentChatRequest(
    params: OpenRouterChatRequest,
    request: Request,
    config: OpenRouterConfig,
    run?: OperationRun<OpenRouterConfig>,
  ) {
    const dp = config.defaultParams;
    const zdr = run?.zdr ?? this.requiresZDR(config);

    // OpenRouter takes reasoning as one object with either a token budget or
    // an effort, not both; the effort arrives already clamped to what the
    // model accepts
    if (request.reason) {
      const { maxTokens, exclude, summary, mode, context } = request.reason;
      const budget = maxTokens ? { max_tokens: maxTokens } : { effort: params.reasoning_effort ?? undefined };
      params.reasoning = { enabled: true, ...budget, exclude, summary, mode, context };
    }
    delete params.reasoning_effort;
    // OpenRouter ignores OpenAI's inline moderation
    delete params.moderation;

    const routing = this.routing(config, zdr);
    if (routing) {
      params.provider = { ...params.provider, ...routing };
    }

    // Enforce strict structured output routing.
    //
    // The request's response_format is built by the OpenAIProvider parent before
    // this hook runs, so we can detect a strict json_schema here. When present,
    // default OpenRouter's `require_parameters` routing enforcement ON so the router
    // only picks a provider that honors the schema (otherwise it may fall back to a
    // best-effort provider that ignores response_format and echoes the schema).
    //
    // Opt-out: an explicit `requireParameters` (true/false) from config always wins;
    // we only auto-enable when it was left undefined. Non-strict requests are never
    // forced here.
    const isStrictStructured =
      params.response_format?.type === 'json_schema' &&
      params.response_format.json_schema?.strict === true;

    if (isStrictStructured && dp?.providers?.requireParameters === undefined) {
      params.provider = { ...params.provider, require_parameters: true };
    }

    // Some upstreams serve any response format as JSON mode, which refuses a
    // conversation that never says "json" (Alibaba for Qwen: "'messages' must
    // contain the word 'json' in some form", even for a strict json_schema,
    // 2026-11-04). Say it once when nothing else does.
    const saysJson = params.messages.some(message => /json/i.test(JSON.stringify(message.content ?? '')));
    if (params.response_format && params.response_format.type !== 'text' && !saysJson) {
      params.messages = [{ role: 'system', content: 'Respond in JSON.' }, ...params.messages];
    }

    const plugins: OpenRouterPlugin[] = [...dp?.plugins ?? []];
    // OpenRouter's zero data retention covers routing to the model, not its plugins and server tools
    if (plugins.some(plugin => plugin.id === 'file-parser')) {
      refuseUnderZDR(zdr, this.name, params.model, 'the file-parser plugin may send documents to a parsing service outside zero data retention');
    }
    refuseHostedToolsUnderZDR(zdr, this.name, params.model, request.hostedTools, ZDR_KEPT_TOOLS);
    if (dp?.transforms?.includes('middle-out')) {
      plugins.push({ id: 'context-compression', engine: 'middle-out' });
    }
    if (plugins.length) {
      params.plugins = plugins;
    }
    if (dp?.fallbackModels?.length) {
      params.models = dp.fallbackModels;
    }
    if (request.hostedTools?.length) {
      params.tools = [...params.tools ?? [], ...request.hostedTools.map(toServerTool)];
    }
    if (request.modalities?.includes('image')) {
      params.modalities = request.modalities;
    }
    params.user = request.userKey;
  }

  protected override augmentChatResponse(
    expected: OpenRouterChatResponse,
    response: Response,
    config: OpenRouterConfig
  ) {
    const message = expected.choices?.[0]?.message;
    if (message?.reasoning || message?.reasoning_details) {
      response.reasoning = { content: message.reasoning, details: message.reasoning_details, provider: this.name };
    }
    response.images = toImages(message?.images);
    if (expected.usage) {
      augmentUsage(response.usage ??= {}, expected.usage);
    }
  }

  protected override augmentChatChunk(
    expected: OpenRouterChatChunk,
    chunk: Chunk,
    config: OpenRouterConfig
  ) {
    const delta = expected.choices[0]?.delta;
    if (delta?.reasoning || delta?.reasoning_details?.length) {
      chunk.reasoning = { content: delta.reasoning, details: delta.reasoning_details, provider: this.name };
    }
    chunk.images = toImages(delta?.images);
    if (expected.usage) {
      augmentUsage(chunk.usage ??= {}, expected.usage);
    }
  }

  /**
   * OpenRouter marks cache breakpoints Anthropic-style and translates them
   * for each upstream provider.
   */
  protected override augmentChatContent(
    chatContent: OpenRouterContentPart,
  ) {
    if (chatContent.prompt_cache_breakpoint) {
      delete chatContent.prompt_cache_breakpoint;
      chatContent.cache_control = { type: 'ephemeral' };
    }
  }

  protected override augmentChatMessage(
    chatMessage: OpenAI.Chat.ChatCompletionMessageParam,
    message: Message,
  ) {
    if (chatMessage.role === 'assistant' && replaysTo(message.reasoning, this.name)) {
      this.reasoningOf.set(chatMessage, message.reasoning);
    }
  }

  /**
   * Assistant messages carry their reasoning back on the same message, which
   * OpenRouter relays with the turn's text and tool calls, once even when a
   * message was split into parts.
   */
  protected override async convertMessages(request: Request, config: OpenRouterConfig): Promise<OpenRouterRequestMessage[]> {
    const messages = await super.convertMessages(request, config);
    const replayed = new Set<Reasoning>();
    return messages.map((message): OpenRouterRequestMessage => {
      const reasoning = this.reasoningOf.get(message);
      if (!reasoning || replayed.has(reasoning)) {
        return message;
      }
      replayed.add(reasoning);
      return { ...message, reasoning: reasoning.content ?? undefined, reasoning_details: reasoning.details };
    });
  }

  /**
   * Produce images through chat: image models on OpenRouter answer with
   * images when asked for the image modality. Runs through the chat hooks.
   */
  private async chatImages(request: ImageOutputOptions, images: Resource[], ctx: AIContextAny, defaultModel: keyof DefaultModels, config?: OpenRouterConfig): Promise<ImageGenerationResponse> {
    const response = await this.createExecutor(config)({
      model: request.model,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', content: request.prompt },
          ...images.map((image): MessageContent => ({ type: 'image', content: image })),
        ],
      }],
      modalities: ['image', 'text'],
      extra: {
        image_config: request.size && request.size !== 'auto' ? { aspect_ratio: aspectRatio(request.size) } : undefined,
        ...request.extra,
      },
    }, ctx, { model: config?.defaultModels?.[defaultModel] ?? this.config.defaultModels?.[defaultModel] ?? this.defaults[defaultModel] });

    return { images: response.images ?? [], model: response.model, usage: response.usage };
  }

  override generateImage: Provider['generateImage'] = (request: ImageGenerationRequest, ctx: AIContextAny, config?: OpenRouterConfig) =>
    this.chatImages(request, [], ctx, 'imageGenerate', config);

  override editImage: Provider['editImage'] = (request: ImageEditRequest, ctx: AIContextAny, config?: OpenRouterConfig) =>
    this.chatImages(request, [request.image, ...request.references ?? []], ctx, 'imageEdit', config);

  /**
   * Image streaming is not offered; image requests fall back to the
   * non-streaming methods.
   */
  override generateImageStream = undefined;
  override editImageStream = undefined;

  /**
   * Transcription streaming is not offered; transcription falls back to
   * the non-streaming method.
   */
  override transcribeStream = undefined;

  /**
   * Order documents by relevance to a query.
   *
   * @param request Rerank request parameters
   * @param ctx Context object
   * @param config Optional configuration override
   * @returns Documents by relevance, most relevant first
   */
  rerank: Provider['rerank'] = async (request, ctx, config?: OpenRouterConfig) => {
    const run = this.prepare('rerank', request, ctx, undefined, config, undefined, 'rerank');
    const routing = this.routing(run.config, run.zdr);
    const params: RerankParams & { provider?: OpenRouterProviderPreferences } = { model: run.model.id, query: request.query, documents: request.documents, top_n: request.topN, ...(routing ? { provider: routing } : {}), ...request.extra };
    const result = await this.send('rerank', run, request, params, (signal) => run.client.post<OpenRouterRerank>('/rerank', { body: params, signal }));
    return this.finish('rerank', run, request, params, {
      results: result.results.map(({ index, relevance_score }) => ({ index, score: relevance_score })),
      model: run.model,
      usage: { cost: openRouterCost(result.usage) },
    });
  }

  /**
   * The cost OpenRouter reports for embeddings (with BYOK, the provider's
   * bill added), in place of pricing the tokens.
   */
  protected override augmentEmbeddingResponse(result: OpenAI.CreateEmbeddingResponse, response: EmbeddingResponse): void {
    const cost = openRouterCost((result as { usage?: OpenRouterCost }).usage);
    if (cost !== undefined) {
      response.usage = { ...response.usage, cost };
    }
  }

  /**
   * Embedding inputs: plain texts, or, when any input is an image, each
   * input in OpenRouter's multimodal form (a `content` array of one text or
   * `image_url` part).
   */
  protected override async convertEmbeddingInputs(inputs: EmbeddingInput[], model: string): Promise<OpenAI.EmbeddingCreateParams['input']> {
    if (!inputs.some(isEmbeddingImage)) {
      return super.convertEmbeddingInputs(inputs, model);
    }
    const multimodal = await Promise.all(inputs.map(async (input): Promise<OpenRouterEmbeddingInput> => ({
      content: [isEmbeddingImage(input)
        ? { type: 'image_url', image_url: { url: await embeddingImageURL(input) } }
        : { type: 'text', text: input }],
    })));
    // The OpenAI SDK types `input` as text or tokens only
    return multimodal as unknown as OpenAI.EmbeddingCreateParams['input'];
  }

  /**
   * Typed answers about an input, from System One models such as Jev and
   * Kev or other decision models. A conversation goes in as chat messages,
   * and images after it as data URLs (Jev takes PNG and JPEG). Decisions are an alpha endpoint, outside the versioned API.
   *
   * @param request Decision request parameters
   * @param ctx Context object
   * @param config Optional configuration override
   * @returns Answers by question name
   */
  override decide: Provider['decide'] = async (request, ctx, config?: OpenRouterConfig) => {
    const run = this.prepare('decide', request, ctx, undefined, config, undefined, 'decision');
    const { images = [], ...evidence } = request;
    const input = typeof request.input === 'string' ? request.input : await this.convertMessages({ messages: request.input }, run.config);
    // OpenRouter refuses System One's `images`: each goes in the state's list as a part, by data URL
    const state = images.length === 0 ? input : [
      ...(typeof input === 'string' ? [input] : input),
      ...await Promise.all(images.map(async (image) => ({ type: 'image_url' as const, image_url: { url: await toBase64(image, 'image/png') } }))),
    ];
    const routing = this.routing(run.config, run.zdr);
    const params = { ...await toSystemOneParams(run.model.id, state, evidence), ...(routing ? { provider: routing } : {}) };
    const url = new URL('../alpha/decisions', `${run.client.baseURL}/`).href;
    const result = await this.send('decide', run, request, params, (signal) => run.client.post<OpenRouterDecision>(url, { body: params, signal }));
    return this.finish('decide', run, request, params, {
      answers: fromSystemOneAnswers(result.answers),
      model: run.model,
      usage: { text: { input: result.usage.input_tokens, output: result.usage.output_tokens || undefined }, cost: openRouterCost(result.usage) },
    });
  }

  /**
   * Start a batch: OpenRouter takes the requests inline.
   */
  protected override async createBatch(batch: BatchSubmission, run: OperationRun<OpenRouterConfig>): Promise<BatchJob> {
    const body = { endpoint: batch.endpoint, model: batch.model, requests: batch.lines };
    const created = await run.retry((signal) => run.client.post<OpenRouterBatch>('/batches', { body, signal }));
    return this.toBatchJob(created, run);
  }

  /**
   * Read a batch: OpenRouter returns the results inline once it completes.
   */
  protected override async retrieveBatch(job: BatchJob, run: OperationRun<OpenRouterConfig>): Promise<BatchJob> {
    const batch = await run.retry((signal) => run.client.get<OpenRouterBatch>(`/batches/${job.id}`, { signal }));
    const results = batch.results && this.batchResults(batch.results, batch.request_counts.total, run);
    return { ...this.toBatchJob(batch, run), results: results ?? undefined };
  }

  /**
   * A batch as @aeye reports it.
   */
  private toBatchJob(batch: OpenRouterBatch, run: OperationRun<OpenRouterConfig>): BatchJob {
    const usage: Usage = {};
    if (batch.usage) {
      augmentUsage(usage, batch.usage);
    }
    return { id: batch.id, provider: this.name, model: run.model.id, status: batch.status, counts: batch.request_counts, error: batch.error?.message, cost: usage.cost };
  }

  /**
   * Override listModels to use OpenRouter's model API with ZDR support
   */
  override async listModels(config?: OpenRouterConfig): Promise<ModelInfo[]> {
    const { apiKey } = { ...this.config, ...config };
    try {
      const [models, zdrEndpoints] = await Promise.all([
        fetchModels(apiKey),
        fetchZDREndpoints(apiKey),
      ]);
      const zdr = zdrIndex(zdrEndpoints);
      return models.map((model) => convertOpenRouterModel(model, zdr));
    } catch (error) {
      throw new Error(`Failed to list OpenRouter models: ${error}`);
    }
  }
}
