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
scrape stays in its snapshot and the catalog, marked deprecated: `metadata.lifecycle: 'deprecated'`
and `metadata.missingSince`, the day its source first stopped listing it. Apps and saved choices
that name it keep working, and the mark is lifted when the source lists it again. `models:merge`
lists rules that match nothing so you can delete them.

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

## The daily refresh

`.github/workflows/daily-scrape-models.yml` runs every night at 12am Eastern on the repo's
self-hosted runner. It is scheduled at 04:00 and 05:00 UTC; the first run of a New York day
(no feed published yet for that date, `scripts/daily/gate.ts`) refreshes and the other stops, so
a late or failed first run is made up by the second. It scrapes the unattended set
(`scrape:auto`: OpenRouter with metrics, OpenAI, AWS Bedrock, Anthropic, Google) and the Ollama catalog
(`npm run catalog:refresh -w @aeye/ollama`: sizes, digests and abilities of the models its maintained list names, from
Ollama's library and registry; see packages/ollama/README.md), then pushes the refresh to main when it is safe:

- `npm run models:guard`: only `scraped/` and `src/models/` changed (and the Ollama catalog's `catalog/scraped.json` and `src/catalog-data.ts`) (otherwise nothing is pushed).
  A source that suddenly stopped listing more than 15% (`MODELS_DROP_LIMIT`) and more than 3
  (`MODELS_DROP_MIN`) of its models, which points to a broken scrape rather than real removals,
  is held back alone: its files stay as they were while the others are pushed and published. When
  the drop is real, run the workflow by hand with `accept_drop` set to the source
  (`MODELS_ACCEPT_DROP`); its missing models are then kept as deprecated;
- `npm run models:verify`: the catalog and the packages it is built on build, and the unit tests of the
  packages that read it pass (`scripts/daily/build-test.ps1`; again after a rebase when main moved during
  the run). When they fail, each source's new data is tried alone and only the ones that fail are held
  back. Live provider tests never run here, so a provider's outage or an empty balance can't stop the
  models.

The same goes for data lost without models going missing: a source where more than 15% of the models
lose a capability, or all their prices, parameters, reasoning efforts or embedding sizes, is held back.
A chat model whose provider gives no price, limits, parameters or tokenizer gets OpenRouter's for the same
model, and an embedding model with no vector size gets OpenRouter's size for the same model (`scripts/fill.ts`;
named in `metadata.fromOpenRouter`). A value that doesn't look right (a size out of range, OpenRouter entries that
disagree) fills nothing, so one odd entry never stops the refresh. Image models get `imageMask` from what their
provider does with an edit's mask (`scripts/masks.ts`).

A refusal, a held-back or failed source, or a day with no feed opens (or comments on) an issue
labelled `models-refresh`.

After the push it publishes the whole catalog as one signed file on the `models-data` release
(`npm run models:feed`, `scripts/daily/feed.ts`), which fnloom.com serves to installed apps:

- `models-v1.json`: `{ format: 1, generatedAt, aeyeVersion, commit, counts, models }`;
- `models-v1.manifest.json`: its size, SHA-256, and an Ed25519 signature of `aeye-models-v1:<sha256>`.

The workflow needs the repo secrets `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GEMINI_API_KEY` and `MODELS_SIGNING_KEY` (the PEM private key whose public half is
`FEED_PUBLIC_KEY` in `scripts/daily/feed.ts`). AWS Bedrock needs none.

## Scripts

| Script | What it does |
|---|---|
| `models:refresh` | Scrape (OpenRouter, OpenAI, AWS, Anthropic, Google), merge overrides, regenerate, print the diff |
| `models:merge` | Regenerate `src/models/*.ts` from `scraped/` + `overrides/`, print the diff |
| `models:check` | Exit 1 when `src/models` is out of date |
| `models:measured -- <provider>` | Write a live matrix's results into `overrides/<provider>.ts`, then merge |
| `models:privacy` | Refresh only OpenRouter's zero-data-retention data (`privacy`, the `zdr` capability) in `scraped/openrouter.json` from `/endpoints/zdr`; run `models:merge` after |
| `models:guard` | Whether a refresh is safe to push, holding back a source with a suspicious drop (see The daily refresh); `--report=<file>` writes a summary, `--held=<file>` the held-back sources |
| `models:feed` | Write the signed feed to `feed-out/` (`MODELS_SIGNING_KEY` or `--key=<file>`) |
| `test` | The daily refresh's tests (deprecated marks, the guard, the gate, the feed) |
| `scrape:<provider>` | One scraper (writes `scraped/<provider>.json`; run `models:merge` after) |

`models:refresh`, `models:merge`, `models:measured` and `models:privacy` also run from the repo
root (`npm run models:refresh -- --sources=anthropic`).
