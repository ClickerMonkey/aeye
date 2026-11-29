/**
 * OpenAI overrides, merged over `scraped/openai.json` by
 * `npm run models:merge` (see overrides/types.ts for the layers).
 *
 * - `defaults`: every OpenAI model writes its schemas in OpenAI's dialect.
 *   Whether they go strict follows the `toolsStrict` / `structured`
 *   capabilities, so legacy models stay non-strict.
 * - `rules`: strict tools ('toolsStrict'), which OpenAI's model pages don't
 *   list per model, by model line as the Structured Outputs guide states it
 *   (gpt-4o, gpt-4.1, gpt-5 and later, the o-series, gpt-realtime):
 *   https://developers.openai.com/api/docs/guides/structured-outputs. Each
 *   new snapshot of a line (gpt-6.2, o5-mini, …) gets it without an edit
 *   (docs/plans/model-driven-2026-11-29.md § Pattern rules).
 */

import type { ProviderOverrides } from './types';

const strictTools = { capabilities: { add: ['toolsStrict' as const] } };

export const overrides: ProviderOverrides = {
  provider: 'openai',
  defaults: {
    schema: { base: 'openai' },
  },
  rules: [
    { match: '^gpt-4o(\\b|[-_])', why: 'gpt-4o and its snapshots take strict tools', set: strictTools },
    { match: '^gpt-4\\.1(\\b|[-_])', why: 'gpt-4.1 and its snapshots take strict tools', set: strictTools },
    { match: '^(gpt-([5-9]|\\d{2,})(\\b|[-_.])|chat-latest$)', why: 'gpt-5 and later (and chat-latest) take strict tools', set: strictTools },
    { match: '^o[1-9](-mini|-preview|-pro)?(\\b|[-_])', why: 'the o-series takes strict tools', set: strictTools },
    { match: '^gpt-realtime', why: 'gpt-realtime takes strict function calling', set: strictTools },
  ],
};
