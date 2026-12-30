/**
 * Token estimates without a tokenizer: a text's length over its model's
 * characters per token. Each tokenizer family (`ModelInfo.tokenizer`) has a
 * measured average; a model whose tokenizer isn't known reads at GPT's.
 * Estimates are for sizing and budgets before a call, never for billing:
 * the provider's reported usage is what a call costs. Also at `@aeye/ai/tokens`,
 * which imports nothing at runtime (browser bundles).
 */

import type { ModelInfo, ModelTokenizer } from './types.js';

/** Characters per token when the tokenizer isn't known (GPT-like tokenizers). */
export const DEFAULT_CHARS_PER_TOKEN = 4;

/**
 * Average characters per token of English prose and code, by tokenizer
 * family. Families with no measured average of their own (`Other`, `Router`,
 * `Media`) read at the default.
 */
export const TOKENIZER_CHARS_PER_TOKEN: Readonly<Record<ModelTokenizer, number>> = Object.freeze({
  GPT: 4,
  Claude: 3.8,
  Gemini: 4,
  Gemma: 3.8,
  Grok: 4,
  Mistral: 3.6,
  Llama2: 3.6,
  Llama3: 3.5,
  Llama4: 3.5,
  Qwen: 3.5,
  Qwen3: 3.5,
  DeepSeek: 3.5,
  Cohere: 4,
  Nova: 4,
  Other: DEFAULT_CHARS_PER_TOKEN,
  Router: DEFAULT_CHARS_PER_TOKEN,
  Media: DEFAULT_CHARS_PER_TOKEN,
});

/** A model, or just its tokenizer, as the estimates read it. */
export type TokenizerOf = Pick<ModelInfo, 'tokenizer'> | ModelTokenizer | undefined;

/**
 * The characters per token of a model (or a tokenizer family): its
 * family's average, else {@link DEFAULT_CHARS_PER_TOKEN}.
 *
 * @example charsPerToken(model) // 3.8 for a Claude model
 */
export function charsPerToken(model?: TokenizerOf): number {
  const tokenizer = typeof model === 'string' ? model : model?.tokenizer;
  return (tokenizer !== undefined && TOKENIZER_CHARS_PER_TOKEN[tokenizer]) || DEFAULT_CHARS_PER_TOKEN;
}

/**
 * The estimated tokens of a text (or of a number of characters) for a model:
 * its length over the model's characters per token, rounded up; 0 for
 * nothing.
 *
 * @example estimateTokens(prompt, model)
 * @example estimateTokens(text.length) // at the default 4 characters a token
 */
export function estimateTokens(text: string | number, model?: TokenizerOf): number {
  const chars = typeof text === 'number' ? text : text.length;
  return chars > 0 ? Math.ceil(chars / charsPerToken(model)) : 0;
}
