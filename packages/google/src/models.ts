/**
 * What the provider reads about a Gemini API model, as data on its
 * `ModelInfo`: `providerOptions.google` ({@link GoogleModelOptions}),
 * `supportedParameters`, `capabilities` and `reasoningEfforts`.
 *
 * The provider keeps no per-model rules or tables. `@aeye/models`
 * (`googleModels`) carries the data for every model Google lists: what
 * models.list and the docs pages say (`packages/models/scraped/google.json`),
 * with the family defaults, corrections and live-measured results of
 * `packages/models/overrides/google.ts` merged in. Pass it as
 * `GoogleConfig.modelInfo` (or register it with the AI). A model the
 * provider has no data for is treated as {@link defaultGoogleModel} says.
 */

import type { ModelCapability, ModelInfo, ModelParameter } from '@aeye/ai';
import { providerOptionsOf } from '@aeye/ai';
import type { Model as GeminiModel } from '@google/genai';

/**
 * What a Gemini API model is for, which decides the endpoint it's called on.
 *
 * - chat: `generateContent` text (and multimodal) models
 * - image: Gemini image models (Nano Banana), `generateContent` with image output
 * - imagen: Imagen models, `generateImages` (Vertex AI; shut down on the Gemini API)
 * - tts: speech generation models, `generateContent` with audio output
 * - transcribe: speech recognition models (`audioTranscriptionConfig`)
 * - embedding: `embedContent`
 * - decision: the Decisions API
 * - other: served, but nothing @aeye calls it for (live, music, video, agents)
 */
export type GoogleModelKind = 'chat' | 'image' | 'imagen' | 'tts' | 'transcribe' | 'embedding' | 'decision' | 'other';

/**
 * How a model's thinking is controlled: a token budget (Gemini 2.5), a
 * level (Gemini 3 and later, Gemma 4), or not at all.
 */
export type ThinkingStyle = 'budget' | 'level' | 'none';

/**
 * What `@aeye/google` reads about one model (`ModelInfo.providerOptions.google`).
 * Every field is plain data; unset fields mean "no", so a model is never
 * sent a feature its data doesn't claim.
 */
export interface GoogleModelOptions {
  /** The endpoint the model is called on. */
  kind?: GoogleModelKind;
  /** How thinking is controlled; accepted levels are `ModelInfo.reasoningEfforts`. */
  thinking?: {
    style: ThinkingStyle;
    /** Budget range of a budget model, and whether a budget of 0 (off) is taken. */
    budget?: { min: number; max: number; off: boolean };
  };
  /** Explicit context caches (`cachedContents`) work (not Gemini 4, image or speech models). */
  explicitCaching?: boolean;
  /** Takes a media resolution per part (Gemini 3 and later; earlier take only the request-wide one). */
  partMediaResolution?: boolean;
  /** Takes images and files inside a function response (Gemini 3 and later); otherwise they follow it as user parts. */
  functionResponseParts?: boolean;
  /** Function calls replayed without a thought signature need the validator-skip signature (Gemini 3 and later). */
  thoughtSignatures?: boolean;
  /** Takes `includeServerSideToolInvocations` when hosted and function tools are combined (Gemini 3 and later). */
  serverToolInvocations?: boolean;
  /** Takes function declarations and a response schema in one call (Gemini 3 and later); otherwise the schema goes as prompt text. */
  toolsWithOutput?: boolean;
  /** Image output: the aspect ratios and `imageSize` values the model takes (no sizes: it takes none). */
  image?: { aspectRatios: string[]; sizes: string[] };
  /**
   * Speech: `voices` — any voice id as `voice` (`any`: prebuilt, designed and
   * replicated voices) or prebuilt voice names only; `style` — the speaking
   * style as `speechMetadata.style` or as a spoken direction in the text.
   */
  speech?: { voices?: 'any' | 'prebuilt'; style?: 'metadata' | 'prompt' };
  /** Embeddings: output sizes, and whether images (and task prefixes) are taken. */
  embedding?: { dimensions?: { default: number; recommended: number[] }; multimodal: boolean };
  /** The model this id serves as (aliases and routed deprecated models). */
  aliasOf?: string;
}

declare module '@aeye/ai' {
  interface ModelProviderOptions {
    google?: GoogleModelOptions;
  }
}

/**
 * A model id without the `models/` (or `publishers/google/models/`) prefix.
 * (This parses a resource name; it says nothing about the model.)
 */
export function bareModelId(id: string): string {
  return id.replace(/^(projects\/[^/]+\/locations\/[^/]+\/)?(publishers\/google\/)?models\//, '');
}

/**
 * A model's Google options (empty when it has none).
 */
export function googleOptions(model: Pick<ModelInfo, 'providerOptions'> | undefined): GoogleModelOptions {
  return providerOptionsOf(model, 'google') ?? {};
}

/**
 * The chat parameters the default model takes: no sampling, penalties,
 * log probabilities or service tier, since current Gemini models ignore or
 * refuse them.
 */
const DEFAULT_PARAMETERS: ModelParameter[] = ['maxTokens', 'stop', 'seed', 'responseFormat', 'structuredOutput', 'tools', 'toolChoice', 'toolsStrict', 'reason'];

/**
 * The model info of a model the provider has no data for: a current Gemini
 * chat model (text, images, tools, structured output, thinking by level at
 * low, medium and high). It is conservative: no sampling, penalties, log
 * probabilities, service tier, explicit caching, per-part media resolution,
 * media in function responses, server-side tool invocations or tools
 * combined with a response schema, which it doesn't know the model takes.
 * Function calls replayed from elsewhere get the skip signature current
 * models require. Give the provider the model's data (`@aeye/models`
 * `googleModels` as `GoogleConfig.modelInfo`) for anything else.
 */
export function defaultGoogleModel(id: string, provider = 'google'): ModelInfo {
  return {
    provider,
    id: bareModelId(id),
    name: bareModelId(id),
    capabilities: new Set<ModelCapability>(['chat', 'streaming', 'vision', 'json', 'tools', 'toolsStrict', 'structured', 'reasoning']),
    supportedParameters: new Set(DEFAULT_PARAMETERS),
    tier: 'efficient',
    pricing: {},
    contextWindow: 0,
    tokenizer: 'Gemini',
    reasoningEfforts: ['low', 'medium', 'high'],
    schema: { base: 'google' },
    providerOptions: { google: { kind: 'chat', thinking: { style: 'level' }, thoughtSignatures: true } },
  };
}

/**
 * The kind a models.list entry's methods say it is: `embedContent`,
 * `createDecision` and `predict` name their kinds; anything else that
 * generates content is taken for chat (only data says it's an image, speech
 * or transcription model).
 */
function kindByMethods(methods: readonly string[]): GoogleModelKind {
  if (methods.includes('embedContent')) return 'embedding';
  if (methods.includes('createDecision')) return 'decision';
  if (methods.includes('predict')) return 'imagen';
  return methods.includes('generateContent') ? 'chat' : 'other';
}

/**
 * A models.list entry as ModelInfo, from the API's own data (limits,
 * methods, the thinking flag) over {@link defaultGoogleModel}. Prices and
 * everything the API doesn't say come from `@aeye/models`.
 *
 * @param model - The API's model
 * @param provider - The provider name to record
 */
export function toModelInfo(model: GeminiModel & { supportedGenerationMethods?: string[] }, provider = 'google'): ModelInfo {
  const base = defaultGoogleModel(model.name ?? '', provider);
  const methods = model.supportedActions ?? model.supportedGenerationMethods ?? [];
  const kind = kindByMethods(methods);
  const thinks = model.thinking === true;
  const options: GoogleModelOptions = {
    ...googleOptions(base),
    kind,
    thinking: thinks && kind === 'chat' ? { style: 'level' } : { style: 'none' },
    explicitCaching: methods.includes('createCachedContent'),
  };
  const chat = kind === 'chat';
  const capabilities = new Set<ModelCapability>(
    chat ? [...base.capabilities].filter(c => thinks || c !== 'reasoning')
      : kind === 'embedding' ? ['embedding']
      : kind === 'decision' ? ['decision']
      : kind === 'imagen' ? ['image']
      : []
  );
  const parameters = new Set<ModelParameter>(
    chat ? [...base.supportedParameters!].filter(p => thinks || p !== 'reason')
      : kind === 'embedding' ? ['embeddingDimensions']
      : kind === 'imagen' ? ['imageMultiple', 'imageFormat']
      : []
  );
  return {
    ...base,
    name: model.displayName || base.id,
    capabilities,
    supportedParameters: parameters,
    contextWindow: model.inputTokenLimit ?? 0,
    maxOutputTokens: model.outputTokenLimit,
    reasoningEfforts: thinks && chat ? base.reasoningEfforts : undefined,
    ...(kind === 'decision' ? { maxQuestions: 1000 } : {}),
    providerOptions: { google: options },
    metadata: { version: model.version, description: model.description, methods },
  };
}

/**
 * Whether a models.list entry is one @aeye can call: it generates content,
 * embeds, predicts or decides (live-only and music-streaming models aren't).
 */
export function isUsableModel(model: GeminiModel & { supportedGenerationMethods?: string[] }): boolean {
  const methods = model.supportedActions ?? model.supportedGenerationMethods ?? [];
  return methods.some(m => ['generateContent', 'embedContent', 'createDecision', 'predict'].includes(m));
}
