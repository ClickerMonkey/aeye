# Model-driven requests: schema rules and provider options on ModelInfo (2026-11-29)

## Phil's words

> "Did you make sure that if a property is requested that's not supported it's not sent on the request? Should all be driven through modelinfo so nothing is hard coded. I'm starting to think modelInfo should also have a eye schema stuff specified instead of matching on name it's defined on the models so the precise constraints are accurately on the model and it also would allow more customization"

> (after the design below was proposed) "Yeah let's do that, I don't want any harded tables or anything. Make sure changes survive scrape or have an easy path as possible for when I need to regenerate models because new ones are in or old ones are out."

## The problem

Before this change a request's shape was decided in three places that matched on model ids:

- `@aeye/schema` `familyOf`/`PROVIDER_FAMILY` picked a dialect from the provider name, then the `vendor/` id prefix, with regexes for `openai/gpt-oss`, `google/gemma`, Bedrock's `anthropic.claude` and OpenAI's `ft:`. The limits were per family, so every Claude model got the 54-property request budget although Opus 4.8 and the 5.x models measured about 66.
- Each new provider kept per-model tables and regexes: `@aeye/anthropic` a table of 18 models (sampling, forced tool choice, mid-conversation system, inference geo, prefill, thinking kind and efforts, extra prices, aliases, retirement) plus `ALWAYS_THINKING`/`NO_FORCED_TOOLS`/`ADAPTIVE`; `@aeye/google` regex tables for kinds, thinking levels and budgets, sampling, penalties, service tier, explicit caching, tiers and Nano Banana image rules; `@aeye/aws` Claude regexes for thinking; `@aeye/openai` `RESPONSES_ONLY_MODELS`; `@aeye/ollama` a thinking guess from the name.
- `@aeye/models` `strictSupport` was a pattern table users had to splat into `modelOverrides`, and the Anthropic scraper carried a `MEASURED` table and version-number heuristics.

And `forModel` only dropped sampling settings; a provider called directly put whatever the request said on the wire.

## The design

1. **Schema rules on the model.** `ModelInfo.schema` (`ModelSchema`, `packages/schema/src/rules.ts`) is plain data: a named base (`registerSchemaBase`: `lenient`, `openai`, `openai-finetuned`, `anthropic`, `google`, `google-openapi`, `xai`, `ollama`) overridden field by field: `tools` and `output` (each `strict`, `dialect`, `loose`, `rules`, `limits`, `constraints`, `formats`, and `looseRules` for the non-strict dialect), `delivery`, and request-wide `limits`. Every `Profile` field but `id`/`family`/`strict` is settable this way, so a model can also say its whole dialect inline with no base (2026-11-29). `profileFor(model)` builds the `Profile`s from it alone (memoized, so the same rules give the same profile ids). A model with no `schema` uses `strictFormat` (a base name), else the default its provider declares (`PlanOptions.defaults`), else `lenient`.
2. **Provider options on the model.** `ModelInfo.providerOptions` holds what only one provider reads, under its name, typed by each provider package through `ModelProviderOptions` augmentation (`providerOptions.anthropic`, `.google`, `.aws`, `.openai`, `.ollama`, …). Providers read ModelInfo only; each declares one documented, conservative default for a model it has no data for. General parameters stay in `supportedParameters`; `supportedRequest` (in `@aeye/ai`) drops every optional setting a model doesn't list (sampling, penalties, logit bias, seed, stop, log probabilities, reasoning, verbosity, service tier), in `forModel` and again in every provider's request builder.
3. **One source of truth that survives a rescrape.** `@aeye/models`: `scraped/<provider>.json` (what the scrapers read), `overrides/<provider>.ts` (defaults, rules, corrections, measured block), merged by `npm run models:merge` into the committed `src/models/<provider>.ts`. `npm run models:refresh` = scrape → merge → diff summary. `npm run models:measured -- <provider>` turns a live matrix's results into the measured block.
4. **Customization.** `modelOverrides` (and the registry's merge of provider listings with `@aeye/models`) merge `schema`, `providerOptions`, `pricing` and `metadata` deeply, so an app changes one limit or one option and keeps the rest. Documented in `packages/docs/concepts/models.md` and `guides/strict-mode.md`.

## Pattern rules

Pattern rules exist only inside `packages/models/overrides/*.ts`, as data with a `why`, applied under the scrape (unless `over: true`). They are there because:

- **OpenRouter** lists about 680 models, most of them routed to a vendor whose dialect the OpenRouter API doesn't report. One rule per upstream family (OpenAI, Claude 4.5+, Gemini 2+, Grok 4+, and the open-weight `gpt-oss`/`gemma` back to `lenient`) replaces what would otherwise be hundreds of exact ids that go stale every week, and gives a new routed model the right dialect on its first scrape.
- **Bedrock** serves the same Claude models under regional ids (`us.`, `eu.`, `global.` …) and dated versions.
- **OpenAI**'s Structured Outputs guide names the lines that have strict mode (gpt-4o, gpt-4.1, gpt-5 and later, `chat-latest`, the o-series, `gpt-realtime`), not snapshots; five rules give each new dated snapshot `toolsStrict` without an edit.
- **Google** documents some facts per family or generation, which the scrape can't read for a model whose docs page doesn't say them: six rules (flagship tier for Pro/Ultra/Gemini 4 Carbon and Neon; Gemini 2.x budget thinking, sampling and legacy tier; penalties on 2.x Flash only; sampling honoured before 3.5 Flash-Lite / 3.6 Flash; Gemma's tokenizer and lack of strict tools; preview/experimental tier).

Exact ids are used everywhere else, and everything measured is by exact id.

## Decided

- Rules and options are data on `ModelInfo` (`schema`, `providerOptions`); no provider, and not `@aeye/schema`, matches a model id or provider name to decide anything. `bareModelId`-style parsing of a resource name stays.
- The overrides layer is one TS file per provider in `packages/models/overrides/`, with four layers (`defaults` < scrape < `rules` with `over` / `models` < `measured`); rules under the scrape apply most-specific first, so a later rule beats an earlier one and every rule beats the defaults.
- The scrape is committed as JSON (`scraped/`), so `models:merge` works offline from a clean checkout and an override edit needs no rescrape. `data/` stays gitignored scratch.
- Stale overrides (exact ids the scrape no longer has) and rules that match nothing are reported by `models:merge`, never silently kept in the output.
- Measured limits are written exactly as measured, per model (Opus 4.8 `requestProperties: 66`; Haiku 5.5, Opus 5.5, Sonnet 5.5 and Fable 5.2 64; the 4.5–4.7 models 54; `objectProperties` 38 on those 4.8+ models, 35 on the older ones; output `objectOptionals` 13 where measured, output `objectProperties` 72/73). The `anthropic` base keeps the earlier conservative numbers (54 / 34 / 12) for a model nobody measured (today Opus 5, Sonnet 5, Fable 5 and 5.1).
- Precedence inside an overrides file: the scrape beats rules applied under it, a later rule beats an earlier one, every rule beats `defaults`; `over: true` rules, then `models`, then `measured` are applied over the scrape. Google's `exclude` list drops models `@aeye` can't call (live, music, video, agent, computer-use) from the catalog.
- Each provider declares one documented conservative default for a model it has no data for (`ANTHROPIC_MODEL_DEFAULTS`, `defaultGoogleModel`, `OPENAI_MODEL_DEFAULTS`, `AWS_MODEL_DEFAULTS`, and the `*_SCHEMA_DEFAULTS` passed to planning): features not known to be supported are not sent.
- Not changed: `detectTier(name)` in `@aeye/ai`, the tier fallback `listModels` uses when a provider's API gives none. It only feeds selection scoring, never what goes on the wire, and `@aeye/models` data (tier from the scrape and overrides) replaces it in the registry.
- The models scripts run with `tsx --tsconfig scripts/tsconfig.json`, which maps `@aeye/*` to the workspace sources, so `models:merge` needs no build.
- `strictSupport` stays exported as an empty, deprecated array so existing configs keep working; `strictFormat` stays as a shorthand for `schema: { base }`.
- An unknown schema base is an error, not a silent `lenient`.
