# @aeye/models

**Static, pre-scraped model catalog** for the `@aeye` AI stack. Ships ready-to-use arrays of
`ModelInfo` records (ids, pricing, capabilities, context windows, metrics, metadata) scraped from
**OpenAI**, **OpenRouter**, **Replicate**, **AWS Bedrock**, **Anthropic**, and **Google Gemini**, each with its **schema rules**
(`schema`) and **provider options** (`providerOptions`), plus **Replicate request/response transformers** for models with
non-standard APIs. Providers read only this data: nothing about a model is decided by matching its id.

It contains **no runtime API calls** — everything is baked into TypeScript source at scrape time.
Import it, splat the data into an `AI` instance, and model selection works offline.

## When to use

- You are constructing an `@aeye/ai` `AI` instance and need a `models` list to select from.
- You need pricing / capability / context-window metadata for a known model id.
- You are using Replicate models whose input/output shape differs from the standard `@aeye`
  request/response format (you need the `replicateTransformers`).
- You want a model's strict-mode (JSON-Schema dialect) support without re-deriving it.

If you need the **type definitions** (`ModelInfo`, `ModelOverride`, etc.), those live in
`@aeye/ai` — this package only provides *data* typed against them.

## Install / import

```ts
import {
  models,              // ModelInfo[]  — all providers concatenated
  openaiModels,        // ModelInfo[]  — OpenAI only
  openrouterModels,    // ModelInfo[]  — OpenRouter only
  replicateModels,     // ModelInfo[]  — Replicate only
  awsModels,           // ModelInfo[]  — AWS Bedrock only
  anthropicModels,     // ModelInfo[]  — Anthropic (Claude, Messages API) only
  googleModels,        // ModelInfo[]  — Google Gemini API only
  strictSupport,       // ModelOverride[] — deprecated, empty (the data is on the models now)
  transformers,        // Record<string, ModelTransformer> — generic registry (currently empty)
  replicateTransformers, // Record<string, ReplicateTransformer> — per-model Replicate adapters
} from '@aeye/models';
```

There is a **single entry point** — `@aeye/models`. There are no subpath exports in
`package.json` (`exports` only maps `"."`). All the above come from the root.

> The `version` is published in lockstep with the rest of the monorepo (currently `0.12.0`).

## What data is provided

### The model arrays

Each provider array is a `ModelInfo[]` (type defined in `@aeye/ai`). The aggregate `models`
array is simply `[...openaiModels, ...openrouterModels, ...replicateModels, ...awsModels, ...anthropicModels, ...googleModels]`.

Approximate counts at last scrape: OpenAI ~98, OpenRouter ~714, Replicate ~304, AWS ~133, Anthropic 15, Google ~41.

`ModelInfo` shape (from `@aeye/ai`, abbreviated to the fields populated here):

```ts
interface ModelInfo {
  id: string;                         // e.g. "gpt-4o", "anthropic/claude-sonnet-4", "stability-ai/sdxl"
  provider: string;                   // "openai" | "openrouter" | "replicate" | "aws" | "anthropic" | "google"
  name: string;                       // human-readable name
  contextWindow: number;              // max context tokens (0 for non-text models like image OCR)
  maxOutputTokens?: number;
  maxQuestions?: number;              // decision models: most questions one call takes
  maxRequestBytes?: number;           // decision models: most bytes of text and questions per request
  tier: 'flagship' | 'efficient' | 'legacy' | 'experimental';
  tokenizer?: ModelTokenizer;         // 'GPT' | 'Claude' | 'Gemini' | 'Other' | ...
  capabilities: Set<ModelCapability>; // see below
  supportedParameters?: Set<ModelParameter>; // 'maxTokens' | 'temperature' | 'tools' | ...
  pricing: ModelPricing;              // see below
  metrics?: ModelMetrics;             // tokensPerSecond, timeToFirstToken, averageRequestDuration, ...
  schema?: ModelSchema;               // JSON Schema rules: base dialect, strictness, exact limits (see below)
  providerOptions?: ModelProviderOptions; // what only the provider reads, e.g. providerOptions.anthropic.thinking
  embedding?: ModelEmbedding;         // embedding models: native dimensions, dimensionRange, task prefixes
  imageMask?: ModelImageMask;         // image models: how an edit's mask reaches it ('real' | 'described' | 'dropped')
  privacy?: ModelPrivacy;             // zero data retention: whether and how a call keeps nothing (see below)
  reasoningEfforts?: ReasoningEffort[]; // efforts the model accepts, lowest to highest
  retiresAt?: string;                 // ISO date the provider stops serving it
  batchOnly?: boolean;                // runs only in provider batches (OpenRouter's :batch variants; see below)
  batchOf?: string;                   // for a batchOnly model, the id of the model it batches
  strictFormat?: string;              // legacy shorthand for schema: { base }; not in the generated data
  metadata?: Record<string, unknown>; // provider-specific extras (see per-provider notes)
}
```

**Capabilities** (`ModelCapability`): `chat`, `tools`, `vision`, `files`, `videoInput`, `json`,
`structured`, `streaming`, `reasoning`, `image`, `audio`, `hearing`, `embedding`, `imageEmbedding`,
`crossModalEmbedding`, `rerank`, `decision`, `zdr`, `toolsStrict`.
(`toolsStrict` is in the generated data, from the overrides where the scrape doesn't say.)

**Pricing** (`ModelPricing`) — text/reasoning costs are **per 1M tokens**:

```ts
interface ModelPricing {
  text?:       { input?: number; output?: number; cached?: number;
                 cacheWrite?: number; cacheWriteLong?: number };  // cache writes; long = OpenAI's 12-hour tier
  audio?:      { input?: number; output?: number; perSecond?: number };
  image?:      { input?: number; tokens?: number; output?: {...}[] };  // tokens: per-token image output
  reasoning?:  { input?: number; output?: number; cached?: number };
  embeddings?: { cost?: number; perImage?: number };
  tools?:      Partial<Record<HostedToolType, number>>;  // per hosted tool call (e.g. web search)
  perRequest?: number;   // fixed cost per request (Replicate, Cohere rerank on OpenRouter)
}
```

### Per-provider `metadata` differences

The `metadata` bag is provider-specific. Examples observed in the generated files:

- **OpenAI**: `{ knowledgeCutoff, performance, speed }`
- **OpenRouter**: `{ description, defaultParameters, canonicalSlug, huggingFaceId, created, uptime }`
  plus `metrics: { timeToFirstToken, tokensPerSecond }`
- **Replicate**: `{ owner, description, runCount, githubUrl, visibility, source, latestVersionId,
  cogVersion }` plus `metrics: { averageRequestDuration }`; pricing is usually `perRequest` or
  audio `perSecond`
- **AWS Bedrock**: `{ modelArn, providerName, responseStreamingSupported, customizationsSupported,
  inferenceTypesSupported, inputModalities, outputModalities }`
- **Anthropic**: `{ lifecycle, line, created, batch, citations, webSearch, codeExecution }` from the Models
  API. What `@aeye/anthropic` reads is in `providerOptions.anthropic` (below).
- **Google**: `{ version, description, methods, thinking, defaults, googleSearch, codeExecution, urlContext,
  fileSearch, googleMaps, computerUse, batch, cacheStoragePerHour, scheduledPricing, batchPricing,
  flexPricing, priorityPricing, docs }`. What `@aeye/google` reads (kind, thinking style and budget,
  caching, image and speech rules) is in `providerOptions.google`.

### `schema` and `providerOptions`: how each model is talked to

Every model carries two fields of plain data that its provider reads instead of keeping tables or
matching ids:

- **`schema`** (`ModelSchema` from `@aeye/schema`): a base rule set by name (`'openai'`,
  `'openai-finetuned'`, `'anthropic'`, `'google'`, `'google-openapi'`, `'xai'`, `'ollama'`,
  `'lenient'`) overridden field by field: `tools` and `output` (each `strict`, `dialect`, `loose`,
  `rules` (every shape field of the profile), `limits`, `constraints`, `formats`, and `looseRules`
  with the same four for the non-strict dialect), `delivery` of non-strict output, and request-wide
  `limits` (`tools`, `strictTools`, `requestProperties`, `requestOptionals`, `requestUnions`, and
  the other request totals). Every option is listed in `@aeye/schema`'s `rules.ts` header. The
  merge carries any of them through: an override may set one rule of one dialect. Claude
  models carry their measured grammar ceilings here, e.g. Opus 4.8
  `{ base: 'anthropic', limits: { requestProperties: 66 }, tools: { limits: { objectProperties: 38 } } }`.
  `profileFor(model)` builds the request's profiles from it.
- **`providerOptions`** (`ModelProviderOptions` from `@aeye/ai`, typed per provider by augmentation):
  `providerOptions.anthropic` (thinking kind and how it turns off, sampling on API 2023-06-01,
  forced tool choice, mid-conversation system messages, prefill, `inference_geo`, fast mode, extra
  prices, aliases), `providerOptions.google` (kind, thinking style and budget range, explicit
  caching, generation features, image ratios and sizes, voices, whether an embedding model takes images), and the
  options `@aeye/aws`, `@aeye/openai`, `@aeye/openrouter` and `@aeye/ollama` read. Each provider
  package documents its type.

- **`privacy`** (`ModelPrivacy` from `@aeye/ai`): zero data retention. `zdr` (agrees with the `zdr` capability),
  `zdrBy` (`request`: OpenRouter routes per call; `account`: OpenAI, Anthropic and Bedrock, only with the account's
  arrangement; `host`), `reason` when it can't, and on OpenRouter `zdrEndpoints` / `safetyRetention` (the upstream
  endpoints from `/endpoints/zdr`, refreshed alone by `npm run models:privacy`). The others are documented facts in the
  overrides: OpenAI image models other than gpt-image-2/1.5/1-mini, Claude Fable and Mythos (Anthropic and Bedrock),
  every Gemini API model and every Replicate model can't (docs/plans/zdr-2026-11-30.md).

- **`batchOnly`** / **`batchOf`**: a model that runs only in provider batches, and the id of the model it batches.
  OpenRouter lists a `:batch` variant of every model its `/batches` endpoint takes, at the batch prices, served by
  `/api/v1/batches` alone; the scrape marks each one `batchOnly` with `batchOf` the id without `:batch`, and leaves
  `streaming` out of its capabilities (the others say what a batched request may carry). `@aeye/ai` never selects one
  for a live call, refuses a live call that names one (`BatchOnlyError`), and runs `ai.batch` on `batchOf` priced at the
  variant's prices.

- **`embedding`** (`ModelEmbedding` from `@aeye/ai`) on embedding models: the vector size returned
  when no `dimensions` is asked (`dimensions`), the sizes `dimensions` may ask for (`dimensionRange`:
  OpenAI v3 1 to native, Gemini 128 to 3072 with 768/1536/3072 recommended), and the text the model
  reads before each input of a task (`prefixes`: E5, BGE v1.5 and Qwen3 Embedding on OpenRouter).
  Sizes come from the Gemini model pages, OpenRouter descriptions (`describedDimensions`) and the
  overrides, and a model whose provider doesn't say gets OpenRouter's size for the same model
  (`scripts/fill.ts`, matched by id across providers: Bedrock's `cohere.embed-english-v3` is OpenRouter's
  `cohere/embed-english-v3.0`); prefixes from each model's card (overrides). Providers apply them for
  `EmbeddingRequest.task`.

- **`imageMask`** on image models: how `ImageEditRequest.mask` reaches the model, from what each provider
  package does with it (`scripts/masks.ts`): `real` (OpenAI; Replicate models whose transformer passes the mask,
  the fill and inpainting ones), `described` (Gemini: in words, the mask as a picture after the one to edit),
  `dropped` (OpenRouter, Bedrock, other Replicate models).

- **`tokenizer`** says which family's characters-per-token ratio estimates use (`charsPerToken`, `estimateTokens`
  and `TOKENIZER_CHARS_PER_TOKEN` in `@aeye/ai`). OpenAI's models are `GPT`, Bedrock's by vendor (overrides) or
  OpenRouter's twin.

General request parameters stay in `supportedParameters`; the AI layer and the providers leave out
whatever a model doesn't list. Every chat model of `awsModels`, `openaiModels`, `anthropicModels` and
`googleModels` has them (tested: `scripts/daily/parameters.test.ts`). Bedrock publishes no such list, so
the scraper works it out (`scripts/scrapers/converse-params.ts`) from the model card, OpenRouter's Amazon
Bedrock endpoints for the same model, and its other hosts; rules in `overrides/aws.ts` hold new Claude,
GPT and Kimi K3 models to what their family refuses.

This replaced the hand-maintained `strictSupport` table: its patterns are now rules in
`overrides/openai.ts`, `overrides/openrouter.ts` and `overrides/aws.ts`, and every model's
`schema` and `toolsStrict` capability are in the generated data. `strictSupport` is still exported
as an empty, deprecated array so existing configs keep working.

Override either per model with `modelOverrides` (merged deeply, so one field changes and the rest
stays):

```ts
modelOverrides: [
  { provider: 'anthropic', modelId: 'claude-opus-4-8', overrides: { schema: { limits: { requestProperties: 50 } } } },
  { provider: 'anthropic', modelId: 'claude-sonnet-5', overrides: { providerOptions: { anthropic: { midConversationSystem: false } } } },
],
```


### Transformers

`@aeye` providers expect a standard request/response shape. Replicate models each define their
own input/output schema, so they need a per-model adapter (`ModelTransformer` from `@aeye/ai`;
`ReplicateTransformer = ModelTransformer<any, any, any>` in `@aeye/replicate`).

- `replicateTransformers: Record<string, ReplicateTransformer>` — keyed by Replicate model id
  (e.g. `"black-forest-labs/flux-schnell"`). Aggregated from ~300 individual files in
  `src/transformers/replicate/`. Each file exports a default `{ [modelId]: transformer }` and the
  index spreads them together. A transformer provides operation-specific
  `convertRequest` / `parseResponse` / `parseChunk` hooks for `chat`, `imageGenerate`,
  `imageEdit`, `imageAnalyze`, etc.
- `transformers: Record<string, ModelTransformer>` — a generic cross-provider registry. **Currently
  empty** (`src/transformers/index.ts` is a placeholder stub); prefer `replicateTransformers`.

Example transformer (`black-forest-labs/flux-schnell`):

```ts
{
  imageGenerate: {
    convertRequest: async (request, ctx) => ({
      prompt: request.prompt, num_outputs: request.n, seed: request.seed, ...request.extra,
    }),
    parseResponse: async (response, ctx) => ({
      images: await Promise.all(response.map(async (url) => ({ url: await toURL(url) }))),
    }),
  },
}
```

## How to use it

### Wire into an `AI` instance (typical)

```ts
import { AI } from '@aeye/ai';
import { ReplicateProvider } from '@aeye/replicate';
import { models, replicateTransformers } from '@aeye/models';

const replicate = new ReplicateProvider({
  apiKey: process.env.REPLICATE_API_TOKEN!,
  transformers: replicateTransformers,     // adapt non-standard Replicate models
});

const ai = new AI({
  providers: { replicate /* , openai, openrouter, aws ... */ },
  models,                                  // the catalog to select from
  modelOverrides: [/* your own, deep-merged */],
});
```

This mirrors how `@aeye/cletus` (`packages/cletus/src/ai.ts`) and `@aeye/ginny`
(`packages/ginny/src/ai.ts`) consume the package. Model selection scores across every entry in
`models`; `modelOverrides` is applied on top, so you can append your own overrides after
the data, so you can change one field of a model's `schema` or `providerOptions` and keep the rest.

### Query the data directly

It is plain data — use normal array/Set operations:

```ts
import { models } from '@aeye/models';

// Look up by id
const m = models.find(x => x.id === 'gpt-4o');

// Capability filter (capabilities is a Set)
const visionModels = models.filter(x => x.capabilities.has('vision'));

// Cheapest text model with tools + a large context window
const candidate = models
  .filter(x => x.capabilities.has('tools') && x.contextWindow >= 128_000)
  .filter(x => x.pricing.text?.input != null)
  .sort((a, b) => (a.pricing.text!.input! - b.pricing.text!.input!))[0];

// Per-provider slices are also exported directly
import { awsModels } from '@aeye/models';
const bedrockClaude = awsModels.filter(x => x.id.startsWith('anthropic.'));
```

### Custom provider re-tagging

`cletus` copies entries from `models` and rewrites `provider` to `'custom'` to expose the same
metadata under a custom provider — a pattern you can reuse: build a `Map(models.map(m => [m.id, m]))`,
clone matched entries, and override `provider`.

## How the data is generated (and how to refresh it)

```
scraped/<provider>.json     what the scrapers read from the provider's docs and APIs (committed)
overrides/<provider>.ts     defaults, pattern rules, corrections, measured block (committed, hand + live matrices)
        │  npm run models:merge   (scripts/generate.ts: scripts/merge.ts + scripts/codegen.ts)
        ▼
src/models/<provider>.ts    the generated catalog (committed; "Do not edit" is literal)
```

The scrapers (`scripts/scrapers/`) write only `scraped/<provider>.json` (`scripts/scraped.ts`),
never the generated files. `npm run models:merge` merges each snapshot with its overrides file in
four layers (`overrides/types.ts`): `defaults` for every model (under the scrape), `rules` (regex
sources on the id, under the scrape unless `over: true`), `models` (exact ids, over the scrape) and
`measured` (exact ids, over everything; written by `npm run models:measured -- <provider>` from a
live matrix's committed results, between the `// <measured>` markers). It prints what changed
against the files it replaces (models added and removed; per model `capabilities +x -y`,
`supportedParameters +x -y`, `schema`, `providerOptions`, `pricing`, …) and warns about overrides
for models the scrape no longer has and rules that match nothing.

When new models come out or old ones go:

```sh
npm run models:refresh                          # scrape OpenRouter, OpenAI, AWS, Anthropic, Google, then merge + diff
npm run models:refresh -- --sources=anthropic   # one source
```

Then check the new models (they get the scrape plus the provider's `defaults`), delete the stale
overrides it lists, re-measure new models live where the provider has a matrix
(`npm run live:matrix -w @aeye/anthropic -- params --models <id>`, `npm run matrix -w @aeye/google -- --models=<id>`;
both end by running `models:measured`), and run the provider's tests (the support-table tests
replay the measured results against this data). From a clean checkout, `npm run models:merge`
regenerates everything offline; `npm run models:check` fails when `src/models` is out of date.

| Script | What it does |
|---|---|
| `npm run models:refresh` | Scrape OpenRouter (with metrics), OpenAI, AWS, Anthropic, Google; merge; diff |
| `npm run models:merge` | Regenerate `src/models/*.ts` from `scraped/` + `overrides/`; diff |
| `npm run models:check` | Exit 1 when `src/models` is out of date |
| `npm run models:measured -- <provider>` | Write a live matrix's results into `overrides/<provider>.ts`, then merge |
| `npm run models:privacy` | Refresh only OpenRouter's `privacy` / `zdr` in `scraped/openrouter.json` from `/endpoints/zdr` (run `models:merge` after) |
| `npm run scrape` | Every scraper including Replicate, then merge |
| `npm run scrape:auto` | The unattended set the daily workflow runs (see README.md § The daily refresh) |
| `npm run scrape:openai` | OpenAI only (reads the Markdown versions of OpenAI's docs pages) |
| `npm run scrape:openrouter` | OpenRouter only (API via `@aeye/openrouter`); `:full` adds metrics |
| `npm run scrape:replicate` | Replicate models via the `replicate` npm SDK (`:models`, `:chunk`, `:test`, `:patch` variants) |
| `npm run scrape:aws` | AWS Bedrock from the user guide's model cards and the public price list (no credentials) |
| `npm run scrape:anthropic` | Anthropic: the Models API (needs `ANTHROPIC_API_KEY`) and the pricing, thinking, fast mode and mid-conversation system message docs pages |
| `npm run scrape:google` | Google Gemini API: models.list (needs `GEMINI_API_KEY`) plus each model's docs page and the pricing page |
| `npm run build` / `typecheck` / `clean` | Standard `tsc` build / typecheck / clean |

A single `scrape:<provider>` only writes the snapshot; run `npm run models:merge` after it.

Source-specific notes:

- **OpenAI**: lists models through the API, then reads each model's docs page as Markdown.
- **OpenRouter metrics**: from the endpoints API (`--metrics`, one request per model).
- **OpenRouter**: pulls from OpenRouter API endpoints via `@aeye/openrouter` (`fetchModels`,
  `fetchZDREndpoints` / `zdrIndex`, `fetchEndpointMetrics`, `convertOpenRouterModel`). The upstream dialect of each model comes from the
  rules in `overrides/openrouter.ts`. Batch variants are recognized by `openRouterBatchVariant` (served by
  `/api/v1/batches` alone in the listing's `endpoints`, or a `:batch` id) and written `batchOnly` with `batchOf`.
- **Replicate**: uses the `replicate` SDK + `openapi-typescript` to turn each model's OpenAPI schema
  into TS types, then generates a per-model transformer (LLM-assisted; the prompt template is
  `scripts/scrapers/extract.md`). Responses are cached under `cache/replicate/`.
- **AWS**: reads the Markdown model cards of the Bedrock user guide (ids, modalities, Converse
  support, features, limits, end-of-life dates) and prices them from AWS's public price list offer
  files (`AmazonBedrock`, `AmazonBedrockFoundationModels`), or from a card's own pricing table.
  Prices are the lowest standard on-demand rate (global cross-region inference, no regional
  premium). Only models the `bedrock-runtime` endpoint serves are kept; `metadata.inRegion` is false
  for models that need an inference profile (`modelPrefix`), listed in `metadata.inferenceIds`.
  `scrape:aws` accepts `--region=` for the price list region (default `us-east-1`).
- **Anthropic**: lists models through the Models API (limits, effort levels, thinking types,
  image/PDF input, structured outputs, server tools, retirement), prices them from the pricing page
  (base, 5-minute and 1-hour cache writes, cache hits, output; long-prompt prices; web search per
  call; fast mode), and reads from the thinking and mid-conversation pages which models reject
  sampling parameters and forced tool use and which take system messages mid-conversation. What
  the live API showed (`packages/anthropic/live`, `docs/plans/anthropic-measured-2026-11.md`) is in
  the measured block of `overrides/anthropic.ts` and wins over the docs.
- **Google**: lists models through the Gemini API (`GEMINI_API_KEY` or `GOOGLE_API_KEY`; skipped
  without one) and reads each model's Markdown docs page (`aistudio.google.com/docs/models/<id>.md`)
  for modalities, capability badges, thinking levels and Flex/Priority support, and prices; models
  without a page are priced from the pricing page or as the model they alias. Prices are the
  Standard tier in effect on the scrape date (`--date=` to pick another day); shutdown dates come
  from the deprecations page. Family facts the docs state per generation are rules in
  `overrides/google.ts`; the live matrix's results (`packages/google/docs/measured`) are its
  measured block.

After merging, run `npm run build` to compile to `dist/` (the published `main`/`types` point at
`dist/src/index.*`).


## Who consumes it

- `@aeye/cletus` — `models`, `replicateTransformers`, `strictSupport`
- `@aeye/ginny` — `models`, `strictSupport`
- `@aeye/ai` tests (`ai.test.ts`, `embed-api`, `image-api`, `speech-api`) — for realistic model data

Dependencies it pulls in: `@aeye/ai` (types), `@aeye/aws`, `@aeye/google`, `@aeye/openrouter`, `@aeye/replicate`.

## Gotchas

- **The data is a static snapshot and goes stale.** Pricing, context windows, new model ids, and
  deprecations only update when the scrapers re-run (the weekly workflow proposes OpenRouter,
  OpenAI, AWS, Anthropic and Google refreshes as a draft PR) and the package is re-published. Treat it as a starting
  catalog, not a source of truth for live pricing/availability.
- **`capabilities` and `supportedParameters` are `Set`s**, not arrays — use `.has(...)`, and remember
  `JSON.stringify` will not serialize them as arrays.
- **`schema` and `providerOptions` are generated.** Change them in `overrides/<provider>.ts` (then
  `npm run models:merge`) or per app with `modelOverrides`; a model with neither gets its provider's
  documented defaults.
- **`contextWindow` is `0`** for non-text models (image, OCR, TTS, etc.) — don't treat `0` as
  "unknown"; it means "not token-based".
- **`transformers` (generic) is empty** — use `replicateTransformers`. Don't expect cross-provider
  transformers here.
- **Do not hand-edit** `src/models/*.ts` or the index files — re-scraping overwrites them. The only
  hand-maintained sources are `overrides/*.ts` (and `scraped/*.json` is only ever written by the scrapers).
- **Scrapers have external requirements**: an OpenAI key (model list), an OpenRouter key, a
  Replicate token + an LLM key for transformer generation, an Anthropic key (Models API), a Gemini API key. AWS needs none. They are dev-only
  (`devDependencies`) and not needed to *consume* the package.
</content>
</invoke>
