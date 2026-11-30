/**
 * What an Ollama embedding model gives and how it is asked
 * (`ModelInfo.embedding`): its vector size from the server
 * (`<architecture>.embedding_length` in `/api/show`), and the task prefixes
 * its model card gives, from `OLLAMA_EMBEDDING_MODELS` (data, keyed by the
 * model's name in Ollama's library, as `@aeye/models` keys hosted models by
 * id). A request that names its `task` gets the prefix put before each text.
 */

import type { ModelEmbedding } from '@aeye/ai';
import type { OllamaShow } from './api.js';

/**
 * Task prefixes of embedding models in Ollama's library, by the library's
 * name without a tag, from each model's card. Models trained without task
 * prompts (bge-m3, all-minilm) are absent: nothing is added for them.
 */
export const OLLAMA_EMBEDDING_MODELS: Readonly<Record<string, Pick<ModelEmbedding, 'prefixes'>>> = Object.freeze({
  // https://ai.google.dev/gemma/docs/embeddinggemma/model_card ("Prompt instructions": retrieval)
  embeddinggemma: { prefixes: { document: 'title: none | text: ', query: 'task: search result | query: ' } },
  // https://huggingface.co/nomic-ai/nomic-embed-text-v1.5 ("Task instruction prefixes")
  'nomic-embed-text': { prefixes: { document: 'search_document: ', query: 'search_query: ' } },
  // https://huggingface.co/mixedbread-ai/mxbai-embed-large-v1 (queries only)
  'mxbai-embed-large': { prefixes: { query: 'Represent this sentence for searching relevant passages: ' } },
  // https://huggingface.co/Snowflake/snowflake-arctic-embed-l-v2.0 (queries only)
  'snowflake-arctic-embed2': { prefixes: { query: 'query: ' } },
  // https://huggingface.co/Qwen/Qwen3-Embedding-0.6B (queries carry an instruction; documents none)
  'qwen3-embedding': { prefixes: { query: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:' } },
});

/**
 * A model's name in Ollama's library: no tag, no `library/` namespace
 * (`registry.ollama.ai/library/embeddinggemma:300m` → `embeddinggemma`).
 */
export function libraryName(model: string): string {
  const name = model.replace(/^(registry\.ollama\.ai\/)?library\//, '');
  const colon = name.lastIndexOf(':');
  return colon > name.lastIndexOf('/') && colon > 0 ? name.slice(0, colon) : name;
}

/**
 * The size of the vectors a model gives (`<architecture>.embedding_length`).
 */
export function embeddingLengthOf(show: OllamaShow): number | undefined {
  for (const [key, value] of Object.entries(show.model_info ?? {})) {
    if (key.endsWith('.embedding_length') && typeof value === 'number' && Number.isInteger(value) && value > 0) {
      return value;
    }
  }
  return undefined;
}

/**
 * What an embedding model gives and how it is asked: its size from the
 * server, its prefixes from `models` (`OLLAMA_EMBEDDING_MODELS` unless
 * given), or undefined when neither is known.
 *
 * @param model The model's name on the server (`embeddinggemma:latest`)
 * @param show What `/api/show` says about it
 * @param models Prefixes by library name
 */
export function embeddingOf(model: string, show: OllamaShow, models: Readonly<Record<string, Pick<ModelEmbedding, 'prefixes'>>> = OLLAMA_EMBEDDING_MODELS): ModelEmbedding | undefined {
  const dimensions = embeddingLengthOf(show);
  const prefixes = models[libraryName(model)]?.prefixes;
  if (dimensions === undefined && prefixes === undefined) {
    return undefined;
  }
  return { ...(dimensions === undefined ? {} : { dimensions }), ...(prefixes === undefined ? {} : { prefixes: { ...prefixes } }) };
}
