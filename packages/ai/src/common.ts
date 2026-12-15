import { MessageContentType, ModelInput, OutputModality, REASONING_EFFORTS, ReasoningEffort, Request } from "@aeye/core";
import { ModelCapability, ModelInfo, ModelParameter, ModelProviderOptions } from "./types.js";

/**
 * The capability a model needs to read each kind of message content.
 */
export const INPUT_CAPABILITIES: Partial<Record<MessageContentType, ModelCapability>> = {
  image: 'vision',
  file: 'files',
  audio: 'hearing',
  video: 'videoInput',
};

/**
 * The capability a chat model needs to produce each output modality beyond text.
 */
export const OUTPUT_CAPABILITIES: Partial<Record<OutputModality, ModelCapability>> = {
  image: 'image',
  audio: 'audio',
};

/**
* Type guard to check if a ModelInput is a ModelInfo object.
* 
* @param input - The model input to check.
* @returns True if the input is a ModelInfo object, false otherwise.
*/
export function isModelInfo<TProvider extends string = string>(input: ModelInput): input is ModelInfo<TProvider> {
  return typeof input === 'object'
    && ('id' in input)
    && ('provider' in input)
    && ('name' in input)
    && ('capabilities' in input)
    && ('tier' in input)
    && ('pricing' in input)
    && ('contextWindow' in input);
}

/**
 * The accepted reasoning effort closest to the one asked for, preferring the
 * lower on a tie, and `none` only when asked for or alone accepted. Returns
 * the effort unchanged when acceptance is unknown.
 *
 * @param effort - The effort asked for.
 * @param accepted - The efforts the model accepts, lowest to highest.
 * @returns The effort to send.
 */
export function clampReasoningEffort(effort: ReasoningEffort, accepted?: readonly ReasoningEffort[]): ReasoningEffort {
  if (!accepted?.length || accepted.includes(effort)) {
    return effort;
  }
  // Reasoning asked for stays on
  const reasoning = accepted.filter(e => e !== 'none');
  const candidates = effort === 'none' || !reasoning.length ? accepted : reasoning;
  const distance = (e: ReasoningEffort) => Math.abs(REASONING_EFFORTS.indexOf(e) - REASONING_EFFORTS.indexOf(effort));
  return candidates.reduce((best, e) => distance(e) < distance(best) ? e : best);
}

// ============================================================================
// Model data: supported parameters, provider options, merging
// ============================================================================

/**
 * The optional request settings a model may not take, and the
 * `supportedParameters` entry that says it does. A model whose
 * `supportedParameters` doesn't list one is never sent it.
 */
export const OPTIONAL_REQUEST_PARAMETERS: ReadonlyArray<readonly [ModelParameter, keyof Request]> = [
  ['temperature', 'temperature'],
  ['topP', 'topP'],
  ['frequencyPenalty', 'frequencyPenalty'],
  ['presencePenalty', 'presencePenalty'],
  ['logitBias', 'logitBias'],
  ['seed', 'seed'],
  ['stop', 'stop'],
  ['logProbabilities', 'logProbabilities'],
  ['reason', 'reason'],
  ['verbosity', 'verbosity'],
  ['serviceTier', 'serviceTier'],
];

/**
 * A request without the optional settings the model doesn't take (by its
 * `supportedParameters`; see {@link OPTIONAL_REQUEST_PARAMETERS}), and the
 * names of those dropped. A model whose parameters aren't known (no
 * `supportedParameters`, or an empty set) gets the request unchanged. The
 * AI layer applies it to every chat request (`forModel`) and providers
 * apply it again on the wire, so a provider called directly with a
 * `ModelInfo` is held to the same data.
 */
export function supportedRequest<R extends Partial<Request>>(request: R, model: Pick<ModelInfo, 'supportedParameters'> | undefined): { request: R; dropped: ModelParameter[] } {
  const supported = model?.supportedParameters;
  if (!supported || supported.size === 0) {
    return { request, dropped: [] };
  }
  const dropped = OPTIONAL_REQUEST_PARAMETERS.filter(([param, field]) => request[field] !== undefined && !supported.has(param));
  if (dropped.length === 0) {
    return { request, dropped: [] };
  }
  const sent = { ...request };
  for (const [, field] of dropped) {
    delete sent[field];
  }
  return { request: sent, dropped: dropped.map(([param]) => param) };
}

/**
 * The output token limit `AIConfig.maxOutputTokens` gives a request that sets
 * none, or undefined to send none: the model's limit (or the configured
 * number when lower), within what the prompt leaves of the context window.
 *
 * @param setting - `AIConfig.maxOutputTokens`
 * @param model - The model the request goes to
 * @param promptTokens - The prompt's estimated tokens
 */
export function defaultMaxTokens(setting: boolean | number | undefined, model: Pick<ModelInfo, 'maxOutputTokens' | 'contextWindow' | 'supportedParameters'>, promptTokens: number): number | undefined {
  if (!setting || (model.supportedParameters?.size && !model.supportedParameters.has('maxTokens'))) {
    return undefined;
  }
  const limits = [typeof setting === 'number' ? setting : undefined, model.maxOutputTokens || undefined].filter(limit => limit !== undefined);
  if (limits.length === 0) {
    return undefined;
  }
  // Providers refuse a limit that doesn't fit beside the prompt. The estimate is rough, so it gets a margin.
  const room = model.contextWindow ? model.contextWindow - Math.ceil(promptTokens * 1.25) - 256 : Infinity;
  const limit = Math.floor(Math.min(...limits, room));
  return limit > 0 ? limit : undefined;
}

/**
 * A model's options for one provider (`ModelInfo.providerOptions[name]`),
 * typed by the provider's `ModelProviderOptions` key.
 */
export function providerOptionsOf<K extends keyof ModelProviderOptions & string>(model: Pick<ModelInfo, 'providerOptions'> | undefined, provider: K): NonNullable<ModelProviderOptions[K]> | undefined {
  return model?.providerOptions?.[provider] as NonNullable<ModelProviderOptions[K]> | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Set) && !(value instanceof Map) && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Deep merge of plain data (`providerOptions`, `schema`, metadata): objects
 * merge key by key, `over` wins; arrays, sets and other values replace; an
 * `undefined` in `over` leaves the base value.
 */
export function mergeData<T>(base: T, over: unknown): T {
  if (over === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(over)) return over as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    out[key] = mergeData(out[key], value);
  }
  return out as T;
}

/**
 * A model with overrides applied: every field of `over` replaces the
 * model's, except `pricing`, `metrics`, `metadata`, `schema`,
 * `providerOptions` and `embedding`, which merge deeply (so an override can change one
 * limit or one provider option and keep the rest). Sets in `over`
 * (capabilities, supportedParameters) replace.
 */
export function applyModelOverride<M extends ModelInfo>(model: M, over: Partial<ModelInfo>): M {
  const { pricing, metrics, metadata, schema, providerOptions, embedding, ...rest } = over;
  return {
    ...model,
    ...rest,
    ...(pricing ? { pricing: mergeData(model.pricing, pricing) } : {}),
    ...(metrics ? { metrics: mergeData(model.metrics ?? {}, metrics) } : {}),
    ...(metadata ? { metadata: mergeData(model.metadata ?? {}, metadata) } : {}),
    ...(schema ? { schema: mergeData(model.schema ?? {}, schema) } : {}),
    ...(providerOptions ? { providerOptions: mergeData(model.providerOptions ?? {}, providerOptions) } : {}),
    ...(embedding ? { embedding: mergeData(model.embedding ?? {}, embedding) } : {}),
  };
}

/**
 * What a model's prices say about paying for it: `paid` when any price is
 * above 0, `free` when it says so (prices listed and all 0, as a local
 * Ollama model's are, or an OpenRouter `:free` id), `unknown` when it lists
 * no price at all (a scrape that missed it, a router priced per call).
 */
export function pricingStatus(model: Pick<ModelInfo, 'id' | 'pricing'>): 'paid' | 'free' | 'unknown' {
  if (model.id.endsWith(':free')) return 'free';
  const prices: number[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'number') prices.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
  };
  collect(model.pricing);
  if (prices.some((price) => price > 0)) return 'paid';
  return prices.length > 0 ? 'free' : 'unknown';
}

/** The estimate a call gets when its model isn't free but its estimate came to $0 (`AIConfig.fallbackEstimate`). */
export const DEFAULT_FALLBACK_ESTIMATE = 0.01;
