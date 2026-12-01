/**
 * What the OpenAI provider reads about a model, all of it from `ModelInfo`
 * (filled by `@aeye/models` from OpenAI's docs and `overrides/openai.ts`):
 *
 * - `schema`: the schema rules (`@aeye/schema`); a model without them is
 *   planned with {@link OPENAI_SCHEMA_DEFAULTS};
 * - `providerOptions.openai`: {@link OpenAIModelOptions};
 * - `supportedParameters`: the request settings the model takes (the rest
 *   are never sent).
 *
 * The provider keeps no per-model table and never reads the model id.
 */

import type { ModelInfo, ModelParameter } from '@aeye/ai';
import type { ModelSchema, ReasoningEffort, ServiceTier } from '@aeye/core';

/**
 * Per-model options of the OpenAI provider (`ModelInfo.providerOptions.openai`,
 * or the key of the provider's own name for providers built on it). The
 * measured ones are written by `npm run models:measured -- openai` from the
 * live matrix (docs/plans/openai-measured-2026-11.md); unset means "not
 * known", and the provider then sends the request as asked.
 */
export interface OpenAIModelOptions {
  /** The model is served only by the Responses API (OpenAI's model pages list no Chat Completions endpoint). */
  responsesOnly?: boolean;
  /** The Responses API refuses the model (the gpt-audio models): chat always goes to Chat Completions. */
  chatOnly?: boolean;
  /**
   * Settings the model takes only while it doesn't reason: sent when the
   * request's effort, or else the model's `defaultEffort`, is `none`, and
   * left out otherwise (gpt-5.1 to gpt-6: temperature, top_p, the penalties
   * and logprobs are 400s once the model reasons).
   */
  reasoningOffOnly?: ModelParameter[];
  /** The effort the model reasons at when a request asks none (as Responses reports it). */
  defaultEffort?: ReasoningEffort;
  /**
   * The efforts Chat Completions takes, when fewer than `reasoningEfforts`
   * (which Responses takes): a request for an effort only Responses takes
   * goes there.
   */
  chatEfforts?: ReasoningEffort[];
  /** The efforts Responses takes, when fewer than `reasoningEfforts` (o3 takes `xhigh` on Chat Completions only): clamped to these there. */
  responsesEfforts?: ReasoningEffort[];
  /** Settings Chat Completions takes but Responses refuses for this model (chat-latest's `verbosity`): left out there. */
  responsesRefuses?: ModelParameter[];
  /** Whether Chat Completions takes function tools while the model reasons (false: those requests go to Responses). */
  chatToolsWhileReasoning?: boolean;
  /** Whether Chat Completions takes `parallel_tool_calls` (o3 refuses the parameter). */
  parallelToolCalls?: boolean;
  /** The service tiers the model takes; another is left out, so the request runs on the default tier. */
  serviceTiers?: ServiceTier[];
  /** Whether Responses takes the hosted `tool_search` tool (false: deferred tools are sent up front). */
  toolSearch?: boolean;
  /** Whether Responses takes a free-text (custom) tool with a grammar. */
  customTools?: boolean;
  /** Whether content parts may carry `prompt_cache_breakpoint` (gpt-5.6 and later). */
  cacheBreakpoints?: boolean;
  /** The `reasoning.mode` values the model takes (`pro`). */
  reasoningModes?: string[];
  /** The `reasoning.context` values the model takes. */
  reasoningContexts?: Array<'auto' | 'current_turn' | 'all_turns'>;
  /** The `reasoning.summary` values the model takes. */
  reasoningSummaries?: Array<'auto' | 'concise' | 'detailed'>;
  /** Embeddings: whether the model takes `dimensions` (text-embedding-ada-002 doesn't). */
  dimensions?: boolean;
  /** Transcription: the `response_format` values the model takes (another falls back to `json`). */
  transcriptionFormats?: string[];
  /** Transcription: whether the model takes `chunking_strategy`. */
  transcriptionChunking?: boolean;
  /**
   * Live transcription (`transcribeLive`, the Realtime API's transcription sessions): how a stretch of speech ends.
   * `vad`: the server hears the pauses (`server_vad`), and each stretch's text streams after its pause
   * (gpt-4o-transcribe, gpt-4o-mini-transcribe); `client`: the model transcribes as the audio arrives and the client
   * commits the audio when it ends (gpt-live-transcribe and gpt-realtime-whisper refuse server VAD). Absent: `vad`.
   */
  liveTurns?: 'vad' | 'client';
  /** Images: whether the model makes transparent backgrounds. */
  transparentBackground?: boolean;
  /** Images: whether edits take `input_fidelity`. */
  inputFidelity?: boolean;
  /** Images: whether a stream sends partial images (false: only the final one arrives). */
  partialImages?: boolean;
}

declare module '@aeye/ai' {
  interface ModelProviderOptions {
    openai?: OpenAIModelOptions;
  }
}

/**
 * The options of a model the provider has no data for: Chat Completions
 * unless the request needs Responses.
 */
export const OPENAI_MODEL_DEFAULTS: Readonly<Pick<Required<OpenAIModelOptions>, 'responsesOnly'>> & OpenAIModelOptions = Object.freeze({ responsesOnly: false });

/**
 * The schema rules of a model with none (no `schema`, no `strictFormat`):
 * OpenAI's dialect. Whether tools and output are strict still follows the
 * model's `'toolsStrict'` and `'structured'` capabilities.
 */
export const OPENAI_SCHEMA_DEFAULTS: ModelSchema = Object.freeze({ base: 'openai' });

/**
 * A model's options under a provider name, over the defaults.
 */
export function openaiModelOptions(model: Pick<ModelInfo, 'providerOptions'> | undefined, provider = 'openai'): OpenAIModelOptions & { responsesOnly: boolean } {
  const own = model?.providerOptions?.[provider] as OpenAIModelOptions | undefined;
  return { ...OPENAI_MODEL_DEFAULTS, ...own };
}
