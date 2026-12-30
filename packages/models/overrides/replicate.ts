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
 * Embedding models: the vector size each open model's card gives (Hugging
 * Face), which Replicate's listing doesn't say. OpenRouter's entries for the
 * same models fill the rest (fill.ts).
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
    'adirik/e5-mistral-7b-instruct': { embedding: { dimensions: 4096 } },
    'andreasjansson/clip-features': { embedding: { dimensions: 768 } },
    'andreasjansson/llama-2-13b-embeddings': { embedding: { dimensions: 5120 } },
    'beautyyuyanli/multilingual-e5-large': { embedding: { dimensions: 1024 } },
    'center-for-curriculum-redesign/bge_1-5_query_embeddings': { embedding: { dimensions: 1024 } },
    'cuuupid/gte-qwen2-7b-instruct': { embedding: { dimensions: 3584 } },
    'daanelson/imagebind': { embedding: { dimensions: 1024 } },
    'ibm-granite/granite-embedding-278m-multilingual': { embedding: { dimensions: 768 } },
    'krthr/clip-embeddings': { embedding: { dimensions: 768 } },
    'lucataco/nomic-embed-text-v1': { embedding: { dimensions: 768 } },
    'lucataco/snowflake-arctic-embed-l': { embedding: { dimensions: 1024 } },
    'mark3labs/embeddings-gte-base': { embedding: { dimensions: 768 } },
    'nateraw/jina-embeddings-v2-base-en': { embedding: { dimensions: 768 } },
    'replicate/all-mpnet-base-v2': { embedding: { dimensions: 768 } },
    'zsxkib/jina-clip-v2': { embedding: { dimensions: 1024 } },
  },
};
