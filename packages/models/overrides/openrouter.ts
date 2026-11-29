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
  ],
};
