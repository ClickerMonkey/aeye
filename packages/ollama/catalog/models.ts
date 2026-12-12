/**
 * The models the Ollama catalog lists (`src/catalog.ts`), maintained by hand: each by its name in Ollama's library,
 * what it is mainly for, a plain line on what it is good for, and the sizes to list (the library's featured sizes when
 * left out; `latest` for a model with one size). Everything else (sizes, memory, context, abilities, family,
 * parameters, quantization, digests) is read from Ollama's library and registry by `npm run catalog:refresh`, which
 * the daily model update runs.
 *
 * To add a model, add it here (in the group it belongs to) and run `npm run catalog:refresh -w @aeye/ollama`. Leave
 * out sizes that only run on Ollama's cloud or need a server's worth of memory (hundreds of gigabytes).
 */

import type { OllamaModelKind } from '../src/catalog.js';

/** One model the catalog lists. */
export interface CatalogListing {
  /** Its name in Ollama's library. */
  readonly name: string;
  readonly kind: OllamaModelKind;
  /** One plain line on what it is good for. */
  readonly description: string;
  /** The sizes (tags) to list, smallest first; absent, the library's featured sizes, or `latest` when it features none. */
  readonly tags?: readonly string[];
  /** The size to suggest first; absent, the one `latest` is, else the first. */
  readonly recommended?: string;
}

export const CATALOG_LISTINGS: readonly CatalogListing[] = [
  // ── everyday chat ──
  { name: 'qwen3.5', kind: 'chat', description: 'An all-round assistant from Alibaba that also reads pictures, uses tools and can think before it answers.', tags: ['0.8b', '2b', '4b', '9b', '27b', '35b'] },
  { name: 'gemma4', kind: 'chat', description: 'Google’s open model for chat, reasoning and tools; it also reads pictures.', tags: ['e2b', 'e4b', '12b', '26b', '31b'] },
  { name: 'qwen3', kind: 'chat', description: 'A dependable text assistant from Alibaba that uses tools and can think before it answers.', tags: ['0.6b', '1.7b', '4b', '8b', '14b', '30b', '32b'] },
  { name: 'llama3.2', kind: 'chat', description: 'Meta’s small text models: quick answers on modest machines, with tools.', tags: ['1b', '3b'] },
  { name: 'gpt-oss', kind: 'chat', description: 'OpenAI’s open-weight models for reasoning and agent work with tools.', tags: ['20b', '120b'] },
  { name: 'ministral-3', kind: 'chat', description: 'Mistral’s models for smaller machines: chat with tools, and they read pictures.', tags: ['3b', '8b', '14b'] },
  { name: 'mistral-small3.2', kind: 'chat', description: 'Mistral’s mid-size model: follows instructions well, calls tools and reads pictures.', tags: ['24b'] },
  { name: 'granite4', kind: 'chat', description: 'IBM’s small models, good at following instructions and calling tools.', tags: ['350m', '1b', '3b'], recommended: '3b' },
  { name: 'phi4-mini', kind: 'chat', description: 'Microsoft’s small model for reasoning and maths, with tools, in many languages.', tags: ['3.8b'] },
  { name: 'lfm3', kind: 'chat', description: 'Liquid AI’s small model for local agents: tools and thinking in under 2 GB.', tags: ['1.7b'] },
  { name: 'deepseek-r1', kind: 'chat', description: 'DeepSeek’s reasoning models: they think step by step before answering.', tags: ['1.5b', '7b', '8b', '14b', '32b', '70b'] },
  { name: 'qwen3.8', kind: 'chat', description: 'A strong Alibaba model for long, multi-step work, coding and research; reads pictures.', tags: ['27b'] },
  { name: 'qwen4', kind: 'chat', description: 'Alibaba’s newest open model for long, multi-step work and agents; reads pictures. Needs a big machine.', tags: ['35b-a3b'] },

  // ── writing code ──
  { name: 'qwen2.5-coder', kind: 'coder', description: 'Alibaba’s code models in many sizes: writing, explaining and fixing code.', tags: ['0.5b', '1.5b', '3b', '7b', '14b', '32b'] },
  { name: 'qwen3-coder', kind: 'coder', description: 'Alibaba’s long-context coding model for agent work across a codebase.', tags: ['30b'] },
  { name: 'qwen3-coder-next', kind: 'coder', description: 'Alibaba’s coding model tuned for agent coding on your own machine. Needs a big machine.', tags: ['latest'] },
  { name: 'devstral-small-2', kind: 'coder', description: 'Mistral’s coding-agent model: explores codebases and edits many files; reads pictures.', tags: ['24b'] },
  { name: 'deepseek-coder-v2', kind: 'coder', description: 'DeepSeek’s code model for writing and completing code.', tags: ['16b'] },
  { name: 'codegemma', kind: 'coder', description: 'Google’s light code models, good at filling in code in the middle of a file.', tags: ['2b', '7b'] },

  // ── reading pictures ──
  { name: 'qwen3-vl', kind: 'vision', description: 'Alibaba’s strongest picture-reading model: describes images and screenshots, with tools.', tags: ['2b', '4b', '8b', '30b', '32b'] },
  { name: 'gemma3', kind: 'vision', description: 'Google’s single-GPU model; from 4b up it reads pictures (the two smallest read text only).', tags: ['270m', '1b', '4b', '12b', '27b'] },
  { name: 'qwen2.5vl', kind: 'vision', description: 'Alibaba’s earlier vision model for reading pictures.', tags: ['3b', '7b', '32b'] },
  { name: 'llama3.2-vision', kind: 'vision', description: 'Meta’s model for questions about pictures.', tags: ['11b'] },
  { name: 'minicpm-v', kind: 'vision', description: 'A compact model for understanding pictures.', tags: ['8b'] },

  // ── search (embedding models) ──
  { name: 'embeddinggemma', kind: 'embedding', description: 'Google’s small search model, light enough for a CPU, in over 100 languages. Local search sets this one up.', tags: ['300m'] },
  { name: 'embeddinggemma-2', kind: 'embedding', description: 'Google’s newer search model, on Gemma 4; some sizes also search pictures.', tags: ['270m', '440m', '570m', '740m'] },
  { name: 'nomic-embed-text', kind: 'embedding', description: 'A popular search model that takes long passages.', tags: ['latest'] },
  { name: 'nomic-embed-text-v2-moe', kind: 'embedding', description: 'Nomic’s search model for many languages.', tags: ['latest'] },
  { name: 'mxbai-embed-large', kind: 'embedding', description: 'mixedbread’s large English search model.', tags: ['335m'] },
  { name: 'bge-m3', kind: 'embedding', description: 'BAAI’s search model for many languages and long texts.', tags: ['567m'] },
  { name: 'snowflake-arctic-embed2', kind: 'embedding', description: 'Snowflake’s search model for English and many other languages.', tags: ['568m'] },
  { name: 'qwen3-embedding', kind: 'embedding', description: 'Alibaba’s search models in three sizes, for many languages.', tags: ['0.6b', '4b', '8b'] },
  { name: 'granite-embedding', kind: 'embedding', description: 'IBM’s tiny search models: 30m for English, 278m for many languages.', tags: ['30m', '278m'] },
  { name: 'all-minilm', kind: 'embedding', description: 'Very small, quick English search models.', tags: ['22m', '33m'] },
];
