# @aeye/models

A static catalog of `ModelInfo` for the `@aeye` stack: OpenAI, OpenRouter, Replicate, AWS Bedrock,
Anthropic and Google Gemini models with their prices, limits, capabilities, the parameters each
takes, their JSON Schema rules (`schema`) and what their provider needs to know about them
(`providerOptions`), whether a call can keep no data (`privacy`, zero data retention) and, for
embedding models, their vector sizes and task prefixes (`embedding`). Providers read only this data, so nothing about a model is decided by
matching its id at request time.

```ts
import { AI } from '@aeye/ai';
import { models } from '@aeye/models';

const ai = new AI({ providers: { /* ... */ }, models });
```

See [aeye-models.md](./aeye-models.md) for the data in detail.

## Where the data comes from

```
scraped/<provider>.json     what the scrapers read from the provider's docs and APIs (committed)
overrides/<provider>.ts     family defaults, pattern rules, hand corrections, and the measured block (committed)
        │  npm run models:merge
        ▼
src/models/<provider>.ts    the generated catalog (committed; don't edit)
```

`overrides/<provider>.ts` is applied in four layers (see `overrides/types.ts`):

1. `defaults`: every model of the provider, under the scrape (the scrape wins where it says something). A new model gets these.
2. `rules`: pattern rules (a regex source on the model id), under the scrape unless `over: true`. Only for catalogs whose models arrive by the hundred (OpenRouter, Bedrock) and for facts a provider documents per model family.
3. `models`: exact ids, over the scrape: hand corrections.
4. `measured`: exact ids, over everything: what a live matrix measured, written between the `// <measured>` markers by `npm run models:measured`. Don't edit that block by hand.

A rescrape only rewrites `scraped/`, so overrides are never lost. A model that drops out of the
scrape drops out of the catalog, and `models:merge` lists its overrides as stale (and any rule
that matches nothing) so you can delete them.

## When models come out (or go away)

```sh
# keys are read from the environment: ANTHROPIC_API_KEY, GEMINI_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY
npm run models:refresh                          # scrape OpenRouter, OpenAI, AWS, Anthropic, Google; merge; print the diff
npm run models:refresh -- --sources=anthropic   # just one
```

It prints, per provider, the models added and removed and, per model, the capabilities and
parameters added (`+x`) or removed (`-y`) and the other fields that changed (`schema`,
`providerOptions`, `pricing`, …), then the stale-override warnings. Then:

1. Look at each new model: it has the scrape plus the provider's `defaults` (and matching
   `rules`). If its provider documents something the scrape can't read, add it to `models` in the
   overrides file.
2. Delete the overrides listed as stale.
3. Re-measure the new model live (below) if its provider has a matrix.
4. `npm run build -w @aeye/models` and the provider's tests (the support-table tests replay the
   measured results against this data).

`npm run models:merge` regenerates `src/models/*.ts` from the committed snapshots and overrides
without scraping (after editing an overrides file, or from a clean checkout); `npm run models:check`
fails when the generated files are out of date.

Replicate isn't in `models:refresh` (its scrape generates transformers with an LLM); run
`npm run scrape:replicate` for it.

## Re-measuring a model live

- **Anthropic**: `npm run live:matrix -w @aeye/anthropic -- params --models claude-new-model`
  (and `npx tsx scripts/live-limits.ts` in packages/anthropic for the grammar ceilings); the results
  land in `packages/anthropic/live/*.json` and `live:matrix` ends with `npm run models:measured -w @aeye/models -- anthropic`, which writes the
  measured block of `overrides/anthropic.ts` and regenerates. `npm run live:report -w @aeye/anthropic`
  rewrites the tables in `docs/plans/anthropic-measured-2026-11.md`.
- **Google**: `npm run matrix -w @aeye/google -- --models=gemini-new-model`; results land in
  `packages/google/docs/measured/gemini-<date>.json`, then `npm run models:measured -w @aeye/models -- google`
  runs the same way.

`npm run models:measured -- <provider>` can be run on its own at any time: it reads the
committed results, so it costs nothing.

## Scripts

| Script | What it does |
|---|---|
| `models:refresh` | Scrape (OpenRouter, OpenAI, AWS, Anthropic, Google), merge overrides, regenerate, print the diff |
| `models:merge` | Regenerate `src/models/*.ts` from `scraped/` + `overrides/`, print the diff |
| `models:check` | Exit 1 when `src/models` is out of date |
| `models:measured -- <provider>` | Write a live matrix's results into `overrides/<provider>.ts`, then merge |
| `models:privacy` | Refresh only OpenRouter's zero-data-retention data (`privacy`, the `zdr` capability) in `scraped/openrouter.json` from `/endpoints/zdr`; run `models:merge` after |
| `scrape:<provider>` | One scraper (writes `scraped/<provider>.json`; run `models:merge` after) |

`models:refresh`, `models:merge`, `models:measured` and `models:privacy` also run from the repo
root (`npm run models:refresh -- --sources=anthropic`).
