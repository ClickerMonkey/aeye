/**
 * OpenRouter overrides, merged over `scraped/openrouter.json` by
 * `npm run models:merge` (see overrides/types.ts for the layers).
 *
 * OpenRouter forwards each request to the upstream provider and passes the
 * tool and response schemas through, so what a model reads is its upstream
 * family's dialect. OpenRouter's model list (hundreds of models, new ones
 * weekly) doesn't say the dialect, so these rules, by the upstream vendor
 * named in the id and the model lines that vendor documents as strict, are
 * how its models get `schema` and `toolsStrict` (docs/plans/model-driven-
 * 2026-11-29.md § Pattern rules). Models no rule matches are lenient
 * (`@aeye/openrouter`'s default).
 *
 * Open-weight models under a vendor prefix (`openai/gpt-oss-*`,
 * `google/gemma-*`) are served by third-party hosts (Groq, Cerebras,
 * DeepInfra, …) with their own json_schema support, so they stay lenient
 * and never strict (docs/plans/schema-dialects-2026.md § 6).
 */

import type { ProviderOverrides } from './types.js';

const strict = (base: string) => ({ schema: { base }, capabilities: { add: ['toolsStrict' as const] } });

export const overrides: ProviderOverrides = {
  provider: 'openrouter',
  rules: [
    {
      match: '^~?openai/(gpt-4o|gpt-4\\.1|gpt-([5-9]|\\d{2,}|[a-z]+-latest)|o[1-9])',
      why: 'OpenAI models with Structured Outputs: the OpenAI strict dialect',
      over: true,
      set: strict('openai'),
    },
    {
      match: '^~?anthropic/claude-((opus|sonnet|haiku)-4\\.[5-9]|(opus|sonnet|haiku|fable|mythos)-([5-9]|latest))',
      why: 'Claude 4.5 and later: the Anthropic strict dialect',
      over: true,
      set: strict('anthropic'),
    },
    {
      match: '^~?google/gemini-([2-9]|flash|pro)',
      why: 'Gemini 2 and later: the Gemini dialect',
      over: true,
      set: strict('google'),
    },
    {
      match: '^~?x-ai/grok-([4-9]|latest)',
      why: 'Grok 4 and later: the xAI dialect (tools always strict)',
      over: true,
      set: strict('xai'),
    },
    {
      match: '^~?(openai/gpt-oss|google/gemma)',
      why: 'open-weight models served by third-party hosts: lenient, never strict',
      over: true,
      set: { schema: { base: 'lenient' }, capabilities: { remove: ['toolsStrict'] } },
    },
    // Embedding models: the vector size where the description doesn't state it (the scrape reads it from there), and
    // the task prefixes each model's card gives. The `:batch` ids are the same models.
    { match: '^openai/text-embedding-3-small(:|$)', why: 'OpenAI text-embedding-3-small: 1536 numbers', set: { embedding: { dimensions: 1536 } } },
    { match: '^openai/text-embedding-3-large(:|$)', why: 'OpenAI text-embedding-3-large: 3072 numbers', set: { embedding: { dimensions: 3072 } } },
    { match: '^openai/text-embedding-ada-002(:|$)', why: 'OpenAI text-embedding-ada-002: 1536 numbers', set: { embedding: { dimensions: 1536 } } },
    { match: '^google/gemini-embedding-(001|2)', why: 'Gemini embedding models give 3072 numbers unless asked for fewer', set: { embedding: { dimensions: 3072 } } },
    { match: '^amazon/titan-embed-image-v1$', why: 'Titan Multimodal Embeddings G1: 1024 numbers by default', set: { embedding: { dimensions: 1024 } } },
    { match: '^mistralai/codestral-embed', why: 'Codestral Embed: 1536 numbers by default', set: { embedding: { dimensions: 1536 } } },
    { match: '^cohere/embed-v4(:|$)', why: 'Cohere Embed v4: 1536 numbers unless asked for 256, 512 or 1024 (docs.cohere.com/docs/cohere-embed, read 2026-12-30)', set: { embedding: { dimensions: 1536 } } },
    { match: '^mongodb/voyage-(code-)?4(-large|-lite)?$', why: 'Voyage 4 models: 1024 numbers unless asked for 256, 512 or 2048 (docs.voyageai.com/docs/embeddings, read 2026-12-30)', set: { embedding: { dimensions: 1024 } } },
    { match: '^qwen/qwen3-embedding-4b$', why: 'Qwen3 Embedding 4B: 2560 numbers', set: { embedding: { dimensions: 2560 } } },
    { match: '^qwen/qwen3-embedding-8b$', why: 'Qwen3 Embedding 8B: 4096 numbers', set: { embedding: { dimensions: 4096 } } },
    {
      match: '^qwen/qwen3-embedding',
      why: 'Qwen3 Embedding: queries carry an instruction, documents none (huggingface.co/Qwen/Qwen3-Embedding-8B)',
      set: { embedding: { prefixes: { query: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:' } } },
    },
    {
      match: '^intfloat/(multilingual-)?e5-',
      why: 'E5 models read "query: " before queries and "passage: " before documents (huggingface.co/intfloat/e5-large-v2)',
      set: { embedding: { prefixes: { document: 'passage: ', query: 'query: ' } } },
    },
    {
      match: '^baai/bge-(small|base|large)-en-v1\.5$',
      why: 'BGE v1.5 English models read an instruction before queries (huggingface.co/BAAI/bge-large-en-v1.5)',
      set: { embedding: { prefixes: { query: 'Represent this sentence for searching relevant passages: ' } } },
    },
  ],

  models: {
    // Rerank prices, which the last scrape missed (it listed every rerank model with no price, so a rerank was
    // estimated at $0). From OpenRouter's model list (`/api/v1/models?output_modalities=all`, read 2026-12-01): Cohere
    // bills per request ($2.00 per 1,000 searches for v3.5), the others per 1M tokens read.
    'cohere/rerank-v3.5': { pricing: { perRequest: 0.002 } },
    'cohere/rerank-4-fast': { pricing: { perRequest: 0.0022 } },
    'cohere/rerank-4-pro': { pricing: { perRequest: 0.00275 } },
    'cohere/rerank-5-fast': { pricing: { text: { input: 0.02 } } },
    'cohere/rerank-5-pro': { pricing: { text: { input: 0.05 } } },
    'mongodb/rerank-2.5': { pricing: { text: { input: 0.05 } } },
    'mongodb/rerank-2.5-lite': { pricing: { text: { input: 0.02 } } },
    'mongodb/rerank-3': { pricing: { text: { input: 0.05 } } },
    'mongodb/rerank-3-lite': { pricing: { text: { input: 0.02 } } },
    'qwen/qwen3-reranker-0.6b': { pricing: { text: { input: 0.2 } } },
    'qwen/qwen3-reranker-8b': { pricing: { text: { input: 0.2 } } },

    // Jev (TypeSafe's System One decision model): "There is no limit on the number of questions in a request"
    // (docs.typesafe.ai/primitives.md), so no `maxQuestions`; the request body is "At most 32 MiB"
    // (docs.typesafe.ai/api/errors.md, Request rules). Read 2026-12-01.
    'typesafe/jev-1.13': { maxRequestBytes: 33_554_432 },
    'typesafe/jev-1.14': { maxRequestBytes: 33_554_432 },
    '~typesafe/jev-latest': { maxRequestBytes: 33_554_432 },
  },
};
