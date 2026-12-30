/**
 * Replicate overrides, merged over `scraped/replicate.json` by
 * `npm run models:merge` (see overrides/types.ts for the layers).
 *
 * Replicate keeps an API prediction's inputs, outputs, files and logs for an
 * hour before removing them, and has no zero-data-retention option
 * (replicate.com/docs/topics/predictions/data-retention, read 2026-11-30). The
 * scrape's `zdr` capability came from model cards, not from Replicate, so it
 * goes.
 *
 * Embedding models: the vector size of each open model, which Replicate's
 * listing doesn't say: the output size in the model's own config on Hugging
 * Face (`hidden_size`, or `projection_dim` for CLIP models;
 * huggingface.co/<repo>/raw/main/config.json, read 2026-12-30), the repo
 * named beside each. OpenRouter's entries for the same models fill the rest
 * (fill.ts: nateraw/bge-large-en-v1.5).
 */

import type { ProviderOverrides } from './types.js';

export const overrides: ProviderOverrides = {
  provider: 'replicate',
  rules: [
    {
      match: '.',
      why: 'Replicate keeps every prediction for an hour: no zero data retention',
      over: true,
      set: {
        privacy: { zdr: false, reason: 'Replicate keeps a prediction\'s inputs, outputs and logs for an hour' },
        capabilities: { remove: ['zdr'] },
      },
    },
  ],
  models: {
    'adirik/e5-mistral-7b-instruct': { embedding: { dimensions: 4096 } }, // intfloat/e5-mistral-7b-instruct
    'andreasjansson/clip-features': { embedding: { dimensions: 768 } }, // openai/clip-vit-large-patch14 (projection_dim)
    'andreasjansson/llama-2-13b-embeddings': { embedding: { dimensions: 5120 } }, // Llama 2 13B (NousResearch/Llama-2-13b-hf)
    'beautyyuyanli/multilingual-e5-large': { embedding: { dimensions: 1024 } }, // intfloat/multilingual-e5-large
    'center-for-curriculum-redesign/bge_1-5_query_embeddings': { embedding: { dimensions: 1024 } }, // BAAI/bge-large-en-v1.5
    'cuuupid/gte-qwen2-7b-instruct': { embedding: { dimensions: 3584 } }, // Alibaba-NLP/gte-Qwen2-7B-instruct
    // imagebind_huge: out_embed_dim=1024 (github.com/facebookresearch/ImageBind, imagebind/models/imagebind_model.py)
    'daanelson/imagebind': { embedding: { dimensions: 1024 } },
    'ibm-granite/granite-embedding-278m-multilingual': { embedding: { dimensions: 768 } }, // ibm-granite/granite-embedding-278m-multilingual
    'krthr/clip-embeddings': { embedding: { dimensions: 768 } }, // openai/clip-vit-large-patch14 (projection_dim)
    'lucataco/nomic-embed-text-v1': { embedding: { dimensions: 768 } }, // nomic-ai/nomic-embed-text-v1
    'lucataco/snowflake-arctic-embed-l': { embedding: { dimensions: 1024 } }, // Snowflake/snowflake-arctic-embed-l
    'mark3labs/embeddings-gte-base': { embedding: { dimensions: 768 } }, // thenlper/gte-base
    'nateraw/jina-embeddings-v2-base-en': { embedding: { dimensions: 768 } }, // jinaai/jina-embeddings-v2-base-en
    'replicate/all-mpnet-base-v2': { embedding: { dimensions: 768 } }, // sentence-transformers/all-mpnet-base-v2
    'zsxkib/jina-clip-v2': { embedding: { dimensions: 1024 } }, // jinaai/jina-clip-v2 (projection_dim; Matryoshka down to 32)
  },
};
