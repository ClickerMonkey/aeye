/**
 * What the provider knows about Gemini API models from their ids and the
 * models.list API: kinds, capabilities, the parameters each accepts, and how
 * it thinks. `@aeye/models` builds its Google catalog on these rules and adds
 * prices and the capabilities the docs pages list.
 *
 * Sources: https://aistudio.google.com/docs/models, /docs/thinking,
 * /api-reference/generate-content (sampling fields "no longer supported and
 * silently ignored on Gemini 3.6 Flash and newer models"), and live probes of
 * the API (2026-11-29: penalties, logprobs and `candidateCount` are refused
 * with 400 by every Gemini 3 model probed).
 */

import type { ModelCapability, ModelInfo, ModelParameter, ModelTier } from '@aeye/ai';
import type { ReasoningEffort } from '@aeye/core';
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
 * A model id without the `models/` (or `publishers/google/models/`) prefix.
 */
export function bareModelId(id: string): string {
  return id.replace(/^(projects\/[^/]+\/locations\/[^/]+\/)?(publishers\/google\/)?models\//, '');
}

/**
 * The kind of a model by its id.
 */
export function modelKind(id: string): GoogleModelKind {
  const m = bareModelId(id);
  if (/embedding/.test(m)) return 'embedding';
  if (/^imagen/.test(m)) return 'imagen';
  if (/decision/.test(m)) return 'decision';
  if (/-tts\b/.test(m)) return 'tts';
  if (/transcribe/.test(m)) return /live/.test(m) ? 'other' : 'transcribe';
  if (/-image\b|-image-|nano-banana/.test(m)) return 'image';
  // Live, music, video and agent models, and computer use ("This model requires the use of the Computer Use tool", measured 2026-11-29)
  if (/live|native-audio|lyria|genie|veo|omni|antigravity|deep-research|^aqa|translate|streaming|computer-use/.test(m)) return 'other';
  if (/^(gemini|gemma|learnlm)/.test(m)) return 'chat';
  return 'other';
}

/**
 * The generation of a Gemini model, e.g. 2.5, 3, 3.1, 4; undefined for
 * aliases (`gemini-flash-latest`) and non-Gemini models.
 */
export function geminiVersion(id: string): number | undefined {
  const match = /^gemini-(\d+(?:\.\d+)?)/.exec(bareModelId(id));
  return match ? parseFloat(match[1]) : undefined;
}

/**
 * Whether a model belongs to Gemini 3 or later, where thinking levels,
 * per-part media resolution, multimodal function responses and mandatory
 * function call thought signatures apply. Aliases point at current models.
 */
export function isGemini3Plus(id: string): boolean {
  const m = bareModelId(id);
  const version = geminiVersion(m);
  return version !== undefined ? version >= 3 : /-latest$/.test(m) || /nano-banana/.test(m);
}

/**
 * How a model's thinking is controlled: a token budget (Gemini 2.5 and
 * Robotics-ER 1.x), a level (Gemini 3 and later), or not at all.
 */
export type ThinkingStyle = 'budget' | 'level' | 'none';

/**
 * The thinking control a model takes.
 */
export function thinkingStyle(id: string, thinks = true): ThinkingStyle {
  const m = bareModelId(id);
  const kind = modelKind(m);
  if (!thinks || (kind !== 'chat' && kind !== 'image')) return 'none';
  // Gemma 4 takes MINIMAL and HIGH thinking levels (measured 2026-11-29)
  if (/^gemma/.test(m)) return /^gemma-[4-9]/.test(m) ? 'level' : 'none';
  if (/robotics-er-1/.test(m)) return 'budget';
  if (/robotics-er-2/.test(m)) return 'level';
  const version = geminiVersion(m);
  if (version !== undefined) return version < 3 ? 'budget' : 'level';
  return /-latest$/.test(m) || /nano-banana/.test(m) ? 'level' : 'none';
}

/**
 * Thinking levels each model accepts, lowest first (/docs/thinking
 * "Thinking levels", and the levels each model refused live on 2026-11-29:
 * `gemini-flash-latest` refuses MINIMAL like 3.8 Flash), by id pattern;
 * first match wins.
 */
const THINKING_LEVELS: Array<[RegExp, ReasoningEffort[]]> = [
  [/gemini-4-(neon|hydrogen)/, ['low', 'medium', 'high', 'xhigh']],
  [/gemini-4-/, ['low', 'medium', 'high']],
  [/gemini-3\.[78]-flash|gemini-flash-latest/, ['low', 'medium', 'high']],
  [/gemini-3\.1-flash-lite-image|gemini-3\.1-flash-image|nano-banana|^gemma/, ['minimal', 'high']],
  [/gemini-3-pro-image/, ['high']],
  [/gemini-3(\.\d)?-pro/, ['low', 'medium', 'high']],
  [/gemini-3[.\d]*-flash|robotics-er-2|flash(-lite)?-latest/, ['minimal', 'low', 'medium', 'high']],
  [/gemini-pro-latest/, ['low', 'medium', 'high']],
  [/gemini-\d/, ['low', 'medium', 'high']],
];

/**
 * Thinking budget ranges of budget models, and whether thinking can be
 * turned off (/docs/thinking "Thinking budgets").
 */
const THINKING_BUDGETS: Array<[RegExp, { min: number; max: number; off: boolean }]> = [
  [/gemini-2\.5-pro/, { min: 128, max: 32768, off: false }],
  [/gemini-2\.5-flash-lite/, { min: 512, max: 24576, off: true }],
  [/gemini-2\.5-flash-image/, { min: 0, max: 24576, off: true }],
  [/./, { min: 1, max: 24576, off: true }],
];

/**
 * The thinking budget range of a budget model.
 */
export function thinkingBudgetRange(id: string): { min: number; max: number; off: boolean } {
  const m = bareModelId(id);
  return THINKING_BUDGETS.find(([pattern]) => pattern.test(m))![1];
}

/**
 * The reasoning efforts a model accepts, lowest first, or undefined when it
 * doesn't think. Budget models take every effort, mapped to budgets, and
 * `none` when thinking can be turned off.
 */
export function modelReasoningEfforts(id: string, thinks = true): ReasoningEffort[] | undefined {
  const m = bareModelId(id);
  const style = thinkingStyle(m, thinks);
  if (style === 'none') return undefined;
  if (style === 'budget') {
    const efforts: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'max'];
    return thinkingBudgetRange(m).off ? ['none', ...efforts] : efforts;
  }
  return THINKING_LEVELS.find(([pattern]) => pattern.test(m))?.[1];
}

/**
 * Whether the model still honors `temperature`, `topP` and `topK`: they are
 * silently ignored from Gemini 3.5 Flash-Lite and 3.6 Flash on, and by
 * Gemini 4 (whose migration guides say to remove them).
 */
export function acceptsSampling(id: string): boolean {
  const m = bareModelId(id);
  if (/^gemma/.test(m)) return true;
  if (/-latest$/.test(m)) return /lite/.test(m) ? false : !/flash-latest/.test(m);
  const version = geminiVersion(m);
  if (version === undefined) return true;
  return version < 3.5;
}

/**
 * Whether the model takes presence and frequency penalties: Gemini 2.x Flash
 * models; every Gemini 3 model probed refuses them ("Penalty is not enabled
 * for this model").
 */
export function acceptsPenalties(id: string): boolean {
  const m = bareModelId(id);
  return /^gemini-2(\.\d)?-flash/.test(m) && !/image|tts/.test(m);
}

/**
 * Whether the model takes `serviceTier` (Flex and Priority inference, Gemini 3
 * and later).
 */
export function acceptsServiceTier(id: string): boolean {
  return isGemini3Plus(id) && modelKind(id) === 'chat';
}

/**
 * Whether explicit context caching (`cachedContents`) works for the model:
 * not on Gemini 4 (implicit caching only), not on image or speech models.
 */
export function supportsExplicitCaching(id: string, methods?: readonly string[]): boolean {
  const m = bareModelId(id);
  if (methods) return methods.includes('createCachedContent');
  return modelKind(m) === 'chat' && !/^gemini-4/.test(m) && !/^gemma/.test(m);
}

/**
 * The capabilities of a model by its kind and id.
 *
 * @param id - The model id
 * @param thinks - Whether the model thinks (models.list `thinking`)
 */
export function modelCapabilities(id: string, thinks = true): Set<ModelCapability> {
  const m = bareModelId(id);
  const caps = new Set<ModelCapability>();
  switch (modelKind(m)) {
    case 'chat': {
      caps.add('chat').add('streaming').add('vision').add('json');
      if (/^gemma/.test(m)) {
        // Gemma takes function declarations and response schemas (measured 2026-11-29), without VALIDATED-grade adherence
        caps.add('tools').add('structured');
        if (thinkingStyle(m, thinks) !== 'none') caps.add('reasoning');
        break;
      }
      caps.add('tools').add('toolsStrict').add('structured').add('files').add('videoInput').add('hearing');
      if (thinkingStyle(m, thinks) !== 'none') caps.add('reasoning');
      break;
    }
    case 'image':
      caps.add('chat').add('streaming').add('vision').add('image').add('json').add('structured');
      if (thinkingStyle(m, thinks) !== 'none') caps.add('reasoning');
      break;
    case 'imagen':
      caps.add('image');
      break;
    case 'tts':
      caps.add('audio');
      break;
    case 'transcribe':
      caps.add('hearing');
      break;
    case 'embedding':
      caps.add('embedding');
      if (!/embedding-0/.test(m)) caps.add('imageEmbedding').add('crossModalEmbedding');
      break;
    case 'decision':
      caps.add('decision').add('vision').add('hearing').add('videoInput').add('files');
      break;
  }
  return caps;
}

/**
 * The request parameters a model accepts (`ModelInfo.supportedParameters`),
 * so the ai layer leaves out the ones it would ignore or refuse.
 */
export function modelParameters(id: string, thinks = true): Set<ModelParameter> {
  const m = bareModelId(id);
  const params = new Set<ModelParameter>();
  const kind = modelKind(m);
  if (kind === 'chat' || kind === 'image') {
    params.add('maxTokens').add('stop').add('seed').add('responseFormat');
    if (acceptsSampling(m)) params.add('temperature').add('topP');
    if (acceptsPenalties(m)) params.add('frequencyPenalty').add('presencePenalty');
    if (thinkingStyle(m, thinks) !== 'none') params.add('reason');
    if (kind === 'chat') params.add('structuredOutput').add('tools').add('toolChoice');
    if (kind === 'chat' && !/^gemma/.test(m)) params.add('toolsStrict');
    if (kind === 'image') params.add('structuredOutput').add('imageMultiple');
    if (acceptsServiceTier(m)) params.add('serviceTier');
  } else if (kind === 'embedding') {
    params.add('embeddingDimensions');
  } else if (kind === 'tts') {
    params.add('speechInstructions');
  } else if (kind === 'transcribe') {
    params.add('transcribePrompt').add('transcribeStream');
  } else if (kind === 'imagen') {
    params.add('imageMultiple').add('imageFormat');
  }
  return params;
}

/**
 * The tier of a model by its id.
 */
export function modelTier(id: string): ModelTier {
  const m = bareModelId(id);
  if (/preview|exp/.test(m)) return 'experimental';
  const version = geminiVersion(m);
  if (version !== undefined && version < 3) return 'legacy';
  if (/pro|ultra|gemini-4-(carbon|neon)/.test(m)) return 'flagship';
  return 'efficient';
}

/**
 * Output embedding sizes of embedding models: default (and largest), and the
 * sizes Google recommends (Matryoshka; any size up to the default works).
 */
export function embeddingDimensions(id: string): { default: number; recommended: number[] } | undefined {
  return modelKind(id) === 'embedding' ? { default: 3072, recommended: [768, 1536, 3072] } : undefined;
}

/**
 * Turn a models.list entry into ModelInfo: limits and thinking from the API,
 * everything else by the rules above. Pricing comes from `@aeye/models`.
 *
 * @param model - The API's model
 * @param provider - The provider name to record
 */
export function toModelInfo(model: GeminiModel & { supportedGenerationMethods?: string[] }, provider = 'google'): ModelInfo {
  const id = bareModelId(model.name ?? '');
  const thinks = model.thinking ?? true;
  const methods = model.supportedActions ?? model.supportedGenerationMethods;
  const efforts = modelReasoningEfforts(id, thinks);
  return {
    provider,
    id,
    name: model.displayName || id,
    capabilities: modelCapabilities(id, thinks),
    supportedParameters: modelParameters(id, thinks),
    tier: modelTier(id),
    pricing: {},
    contextWindow: model.inputTokenLimit ?? 0,
    maxOutputTokens: model.outputTokenLimit,
    tokenizer: /^gemma/.test(id) ? 'Gemma' : 'Gemini',
    ...(efforts ? { reasoningEfforts: efforts } : {}),
    ...(modelKind(id) === 'decision' ? { maxQuestions: 1000 } : {}),
    metadata: {
      kind: modelKind(id),
      version: model.version,
      description: model.description,
      methods,
      thinking: thinks,
      thinkingStyle: thinkingStyle(id, thinks),
      explicitCaching: supportsExplicitCaching(id, methods),
      ...(embeddingDimensions(id) ? { embeddingDimensions: embeddingDimensions(id) } : {}),
      defaults: { temperature: model.temperature, topP: model.topP, topK: model.topK, maxTemperature: model.maxTemperature },
    },
  };
}

/**
 * Whether a models.list entry is one @aeye can call: it generates content,
 * embeds, or decides, and isn't a live, music, video or agent model.
 */
export function isUsableModel(model: GeminiModel & { supportedGenerationMethods?: string[] }): boolean {
  const methods = model.supportedActions ?? model.supportedGenerationMethods ?? [];
  const callable = methods.some(m => ['generateContent', 'embedContent', 'createDecision', 'predict'].includes(m));
  return callable && modelKind(model.name ?? '') !== 'other';
}
