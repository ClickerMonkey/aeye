/**
 * Replicate overrides, merged over `scraped/replicate.json` by
 * `npm run models:merge` (see overrides/types.ts for the layers).
 *
 * Replicate keeps an API prediction's inputs, outputs, files and logs for an
 * hour before removing them, and has no zero-data-retention option
 * (replicate.com/docs/topics/predictions/data-retention, read 2026-11-30). The
 * scrape's `zdr` capability came from model cards, not from Replicate, so it
 * goes.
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
};
