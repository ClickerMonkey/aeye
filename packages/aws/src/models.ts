/**
 * What the Bedrock provider reads about a model, all of it from `ModelInfo`
 * (filled by `@aeye/models` from Bedrock's docs and `overrides/aws.ts`):
 *
 * - `schema`: the schema rules (`@aeye/schema`); a model without them is
 *   planned with {@link AWS_SCHEMA_DEFAULTS};
 * - `providerOptions.aws`: {@link AWSModelOptions};
 * - `reasoningEfforts`, `supportedParameters`, `pricing.text.cached` (cache points).
 *
 * The provider keeps no per-model table and never reads the model id.
 */

import type { ModelInfo } from '@aeye/ai';
import type { ModelSchema } from '@aeye/core';

/**
 * How an embedding model is called (InvokeModel bodies differ by family):
 *
 * - `titan-text`: Titan Text Embeddings, one text per call.
 * - `titan-multimodal`: Titan Multimodal Embeddings, one text or image per call.
 * - `nova-multimodal`: Nova Multimodal Embeddings, one text or image per call.
 * - `cohere`: Cohere Embed v3/v4, texts in batches and an image per call.
 */
export type AWSEmbeddingFamily = 'titan-text' | 'titan-multimodal' | 'nova-multimodal' | 'cohere';

/**
 * How `Request.reason` goes to a Converse model:
 *
 * - `claude-adaptive`: `thinking: adaptive` with Converse's `effort` (Claude 4.6 and later);
 * - `claude-budget`: `thinking: enabled` with a token budget (older Claude);
 * - `nova`: Nova's `reasoningConfig`;
 * - `effort`: an OpenAI-style `reasoning_effort` field (gpt-oss and other open-weight models);
 * - `none`: nothing is sent.
 */
export type AWSReasoning = 'claude-adaptive' | 'claude-budget' | 'nova' | 'effort' | 'none';

/**
 * Per-model options of the Bedrock provider (`ModelInfo.providerOptions.aws`).
 */
export interface AWSModelOptions {
  /** How reasoning is sent. Unset: `effort` when the model lists `reasoningEfforts`, else `none`. */
  reasoning?: AWSReasoning;
  /** Claude takes `thinking: disabled` (Claude that always thinks rejects it, and is then sent nothing). */
  thinkingOff?: boolean;
  /** Takes a forced tool choice (`any` / `tool`); without it the forced tools are offered alone instead. */
  forcedToolChoice?: boolean;
  /** Takes `temperature` and `topP` in one request; Claude after Sonnet 4 takes one or the other, and is sent the temperature. */
  samplingTogether?: boolean;
  /** How embeddings are called, for an embedding model. */
  embedding?: AWSEmbeddingFamily;
}

declare module '@aeye/ai' {
  interface ModelProviderOptions {
    aws?: AWSModelOptions;
  }
}

/**
 * The options of a model the provider has no data for: reasoning only as
 * an effort, and only when the model lists efforts; `thinking: disabled`,
 * forced tool choice and both sampling settings taken; Titan Text embeddings.
 */
export const AWS_MODEL_DEFAULTS: Readonly<Required<Omit<AWSModelOptions, 'reasoning'>>> & Pick<AWSModelOptions, 'reasoning'> = Object.freeze({
  thinkingOff: true,
  forcedToolChoice: true,
  samplingTogether: true,
  embedding: 'titan-text' as const,
});

/**
 * The schema rules of a model with none: lenient (no strict dialect).
 * Bedrock's Converse also takes no structured output without strict, so
 * the provider plans with `nonStrictOutput: false` for every model.
 */
export const AWS_SCHEMA_DEFAULTS: ModelSchema = Object.freeze({ base: 'lenient' });

/**
 * A model's options over the defaults, with `reasoning` resolved.
 */
export function awsModelOptions(model: Pick<ModelInfo, 'providerOptions' | 'reasoningEfforts'> | undefined): Required<AWSModelOptions> {
  const own = model?.providerOptions?.aws;
  const merged = { ...AWS_MODEL_DEFAULTS, ...own };
  return { ...merged, reasoning: merged.reasoning ?? (model?.reasoningEfforts?.length ? 'effort' : 'none') };
}
