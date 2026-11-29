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

import type { ModelInfo } from '@aeye/ai';
import type { ModelSchema } from '@aeye/core';

/**
 * Per-model options of the OpenAI provider (`ModelInfo.providerOptions.openai`,
 * or the key of the provider's own name for providers built on it).
 */
export interface OpenAIModelOptions {
  /** The model is served only by the Responses API (OpenAI's model pages list no Chat Completions endpoint). */
  responsesOnly?: boolean;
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
export const OPENAI_MODEL_DEFAULTS: Readonly<Required<OpenAIModelOptions>> = Object.freeze({ responsesOnly: false });

/**
 * The schema rules of a model with none (no `schema`, no `strictFormat`):
 * OpenAI's dialect. Whether tools and output are strict still follows the
 * model's `'toolsStrict'` and `'structured'` capabilities.
 */
export const OPENAI_SCHEMA_DEFAULTS: ModelSchema = Object.freeze({ base: 'openai' });

/**
 * A model's options under a provider name, over the defaults.
 */
export function openaiModelOptions(model: Pick<ModelInfo, 'providerOptions'> | undefined, provider = 'openai'): Required<OpenAIModelOptions> {
  const own = model?.providerOptions?.[provider] as OpenAIModelOptions | undefined;
  return { ...OPENAI_MODEL_DEFAULTS, ...own };
}
