# Anthropic API: measured support (2026-11)

Every model the Models API listed for the account on 2026-11-29 (Claude 4.5 through Fable 5.2; the Mythos models are verified-organization only and weren't listed), measured with real requests by `packages/anthropic/scripts/live-matrix.ts` (rerun it with `npm run live:matrix -w @aeye/anthropic -- all`, then `npm run live:report -w @aeye/anthropic`). Raw results: `packages/anthropic/live/*.json`.

**Where the results live.** The provider keeps no model table: it reads each model's `ModelInfo` (`providerOptions.anthropic`, `supportedParameters`, `reasoningEfforts`, `schema`). That data is `@aeye/models`' Anthropic catalog: `packages/models/scraped/anthropic.json` (what the docs and the Models API say) merged with `packages/models/overrides/anthropic.ts` (family defaults, hand corrections, and a `measured` block that `npm run models:measured -- anthropic` writes from these `live/*.json` results; `live:matrix` runs it at the end). `packages/anthropic/src/__tests__/support-table.test.ts` replays the parameter table against the request builder with that data, and `wire.test.ts` checks that nothing a model's data rules out is sent.

Sources the measurements were checked against: [Thinking](https://platform.claude.com/docs/en/build-with-claude/thinking) [ANT-TH], [Effort](https://platform.claude.com/docs/en/build-with-claude/effort) [ANT-EF], [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) [ANT-SO], [Strict tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use) [ANT-ST], [Mid-conversation system messages](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages) [ANT-MS], [Fast mode](https://platform.claude.com/docs/en/build-with-claude/fast-mode) [ANT-FM], [API version 2026-10-21](https://platform.claude.com/docs/en/api/migration-2026-10-21) [ANT-V], [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) [ANT-PR], [Errors](https://platform.claude.com/docs/en/api/errors) [ANT-ER].

## What the measurements changed

- **Sampling** [ANT-V, ANT-TH]: on API version `2026-10-21` (the SDK's) `temperature`, `top_p` and `top_k` are 400s on every model ("Extra inputs are not permitted"). On `2023-06-01` they work on Claude 4.6 and earlier only (Sonnet/Opus 4.6, Opus/Sonnet/Haiku 4.5), one of `temperature` and `top_p` at a time, and with thinking on only `temperature: 1` and `top_p` ≥ 0.95. Newer models answer "`temperature` is deprecated for this model". `supportedParameters` lists them only for those models on `2023-06-01`.
- **Thinking** [ANT-TH]: four kinds of model, matching the docs: always on (Opus 5.5, Fable 5, 5.1, 5.2: `disabled` and budgets 400), on by default (Opus 5, Sonnet 5, Haiku 5.5 with `disabled`; Sonnet 5.5 with `between_tools` only), on request (Opus 4.6–4.8, Sonnet 4.6: omitting `thinking` doesn't think), and budget (the 4.5 models: adaptive 400s). `disabled` with effort above `high` 400s on Opus 5 and Haiku 5.5; the provider sends no effort then.
- **Effort** [ANT-EF]: none on Sonnet 4.5 and Haiku 4.5; low–high on Opus 4.5; low–high and max (no xhigh) on the 4.6 models; all five elsewhere. Clamped per model.
- **Forced tool use**: `any`/`tool` 400 on Opus 5.5, Sonnet 5.5, Fable 5.1 and 5.2 (Fable 5 takes it); with a thinking budget it 400s everywhere. The provider narrows the tools instead, and drops the budget on a forced turn.
- **Mid-conversation system messages** [ANT-MS]: taken by Opus 4.8+, Sonnet 5 (not in the docs' list, but accepted), Sonnet 5.5, Haiku 5.5 and the Fable models; 400 on Opus 4.7, the 4.6 and the 4.5 models.
- **Prefill**: only the 4.5 models take a conversation that ends with the assistant; the provider adds a "Continue." turn elsewhere.
- **inference_geo**: 400 on the 4.5 models; sent only from 4.6 on.
- **Fast mode** [ANT-FM]: Opus 5.5 and Fable 5.2 without a header; Opus 5 and 4.8 need `fast-mode-2026-02-01` (and this account has no fast-mode rate limit for them: 429 "0 fast mode input tokens per minute"); Opus 4.6 accepts it with the header but runs at standard speed.
- **`max_tokens`** over a model's limit is a 400; the provider caps it.
- **Strict schemas** [ANT-SO, ANT-ST]: every model takes the same dialect (tables below). Beyond the documented limits (20 strict tools, 24 optional and 16 union parameters across the request), two undocumented ones that differ by model: "The compiled grammar is too large" past about 66 properties **across the whole request** on Opus 4.8 and the 5.x models (6 strict tools of 10 properties pass, 7 don't; no strict tool fits beside a 60-property output) and about 56 on Opus 4.7 and the 4.6 and 4.5 models (5 pass, 6 don't), and "Schema is too complex" past 38 properties in one object of a strict tool (35 on those older models), or past 13 optional properties in one object of structured output. Each model's `schema` data carries its own measured numbers (`limits.requestProperties`: 64 on the 5.x models measured, 66 on Opus 4.8, 54 on Opus 4.7 and the 4.6 and 4.5 models; `tools.limits.objectProperties` 38 or 35; `output.limits.objectOptionals` 13; from the `measured` block of `packages/models/overrides/anthropic.ts`), over `@aeye/schema`'s `anthropic` base, which keeps the smaller numbers with a margin for a model nobody measured (request total 54 properties, 34 per tool object, 12 optional per output object, the output with its own profile `anthropic-strict-output`). The planner sends what doesn't fit non-strict (tools) or as prompt text (output) instead of getting a 400.
- **Also accepted, though the docs say otherwise**: `minLength`/`maxLength` and `if`/`then`/`else` in strict schemas (whether they are enforced wasn't measured, so the profile still states them in words), `$ref: '#'` self-recursion (only `$defs` cycles are rejected), and non-object roots for structured output. The profile keeps the documented, conservative choices.


## Parameters (measured 2026-11-29)

✓ accepted, ✗ rejected (status). For accepted thinking probes, `think` means the response had a thinking block; for stop sequences, `stop` means it stopped on one; for tool probes the number of tool calls.

| | fable-5-2 | haiku-5-5 | sonnet-5-5 | opus-5-5 | fable-5-1 | opus-5 | sonnet-5 | fable-5 | opus-4-8 | opus-4-7 | sonnet-4-6 | opus-4-6 | opus-4-5 | haiku-4-5 | sonnet-4-5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| temperature=1 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| temperature=0.5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| top_p=0.9 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| top_k=5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| v2023 baseline | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| v2023 temperature=0.5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✓ |
| v2023 temperature=1 | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| v2023 top_p=0.9 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✓ |
| v2023 top_k=5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✓ |
| v2023 temperature+top_p | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| v2023 temperature+adaptive thinking | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| v2023 top_p=0.95+adaptive thinking | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |
| stop_sequences | ✓ think | ✓ stop | ✓ stop | ✓ stop | ✓ stop | ✓ stop | ✓ think | ✓ stop | ✓ stop | ✓ stop | ✓ stop | ✓ stop | ✓ stop | ✓ stop | ✓ stop |
| max_tokens=model max | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| max_tokens=model max+1 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| thinking adaptive | ✓ think | ✓ think | ✓ | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✗ 400 | ✗ 400 | ✗ 400 |
| thinking adaptive summarized | ✓ think | ✓ think | ✓ | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✗ 400 | ✗ 400 | ✗ 400 |
| thinking adaptive omitted | ✓ think | ✓ think | ✓ | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✗ 400 | ✗ 400 | ✗ 400 |
| thinking enabled budget=1024 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think |
| thinking disabled | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| thinking between_tools | ✗ 400 | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| no thinking field (does it think?) | ✓ think | ✓ think | ✓ | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| effort=low | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 |
| effort=medium | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 |
| effort=high | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 |
| effort=xhigh | ✓ think | ✓ | ✓ think | ✓ think | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| effort=max | ✓ think | ✓ think | ✓ think | ✓ think | ✓ | ✓ | ✓ think | ✓ think | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |
| thinking disabled+effort=xhigh | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| thinking disabled+effort=high | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 |
| tool_choice auto | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 |
| tool_choice any | ✗ 400 | ✓ 2 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 |
| tool_choice tool | ✗ 400 | ✓ 2 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 |
| tool_choice none | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| parallel tools (default) | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 |
| disable_parallel_tool_use | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 |
| strict tool | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ think | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 |
| thinking enabled+tool_choice any | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| output_config.format | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| system blocks + cache_control 1h | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| top-level cache_control | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| metadata.user_id | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| service_tier auto | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| inference_geo us | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |
| service_tier standard_only | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ think | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| speed fast | ✓ think | ✗ 400 | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| speed fast (beta header) | ✓ think | ✗ 400 | ✗ 400 | ✓ | ✗ 400 | ✗ 429 | ✗ 400 | ✗ 400 | ✗ 429 | ✗ 400 | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |
| mid-conversation system message | ✓ think | ✓ think | ✓ think | ✓ think | ✓ think | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| assistant prefill | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ |

### Rejections

- **temperature=1**: "temperature: Extra inputs are not permitted" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **temperature=0.5**: "temperature: Extra inputs are not permitted" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **top_p=0.9**: "top_p: Extra inputs are not permitted" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **top_k=5**: "top_k: Extra inputs are not permitted" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **v2023 temperature=0.5**: "`temperature` is deprecated for this model." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7)
- **v2023 top_p=0.9**: "`top_p` is deprecated for this model." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7)
- **v2023 top_k=5**: "`top_k` is deprecated for this model." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7)
- **v2023 temperature+top_p**: "`temperature` is deprecated for this model." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7); "`temperature` and `top_p` cannot both be specified for this model. Please use only one." (sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **v2023 temperature+adaptive thinking**: "`temperature` may only be set to 1 when thinking is enabled or in adaptive mode. Please consult our documentation at https://platform.claude.com/docs/en/build-with-claude/extended-thinking" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **v2023 top_p=0.95+adaptive thinking**: "`top_p` is deprecated for this model." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7); "adaptive thinking is not supported on this model" (opus-4-5, haiku-4-5, sonnet-4-5)
- **max_tokens=model max+1**: "max_tokens: N > N, which is the maximum allowed number of output tokens for <model>" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **thinking enabled budget=1024**: ""thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7)
- **thinking disabled**: ""thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior." (fable-5-2, opus-5-5, fable-5-1, fable-5); "To turn thinking off on this model, send "thinking": {"type": "between_tools"} instead of {"type": "disabled"}. The model does not think before responding. The short updates it writes between tool calls come back as thinking blocks." (sonnet-5-5)
- **thinking between_tools**: ""thinking.type.between_tools" is not supported for this model." (fable-5-2, haiku-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **thinking disabled+effort=xhigh**: ""thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior." (fable-5-2, opus-5-5, fable-5-1, fable-5); "output_config.effort 'xhigh' is not supported when thinking is disabled on this model. Use effort 'high' or below, or enable thinking." (haiku-5-5, opus-5); "To turn thinking off on this model, send "thinking": {"type": "between_tools"} instead of {"type": "disabled"}. The model does not think before responding. The short updates it writes between tool calls come back as thinking blocks." (sonnet-5-5); "This model does not support effort level 'xhigh'. Supported levels: high, low, max, medium." (sonnet-4-6, opus-4-6); "This model does not support effort level 'xhigh'. Supported levels: high, low, medium." (opus-4-5); "This model does not support the effort parameter." (haiku-4-5, sonnet-4-5)
- **thinking disabled+effort=high**: ""thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior." (fable-5-2, opus-5-5, fable-5-1, fable-5); "To turn thinking off on this model, send "thinking": {"type": "between_tools"} instead of {"type": "disabled"}. The model does not think before responding. The short updates it writes between tool calls come back as thinking blocks." (sonnet-5-5); "This model does not support the effort parameter." (haiku-4-5, sonnet-4-5)
- **tool_choice any**: "tool_choice: type "tool" and "any" are not supported for this model." (fable-5-2, sonnet-5-5, opus-5-5, fable-5-1)
- **tool_choice tool**: "tool_choice: type "tool" and "any" are not supported for this model." (fable-5-2, sonnet-5-5, opus-5-5, fable-5-1)
- **thinking enabled+tool_choice any**: "Thinking may not be enabled when tool_choice forces tool use." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **assistant prefill**: "This model does not support assistant message prefill. The conversation must end with a user message." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6)
- **speed fast**: "'<model>' does not support the `speed` parameter. This feature is only available on supported models." (haiku-5-5, sonnet-5-5, fable-5-1, sonnet-5, fable-5, opus-4-7, sonnet-4-6, opus-4-5, haiku-4-5, sonnet-4-5); "To use the `speed` parameter with '<model>', send the `anthropic-beta: fast-mode-N-02-01` header." (opus-5, opus-4-8, opus-4-6)
- **speed fast (beta header)**: "'<model>' does not support the `speed` parameter. This feature is only available on supported models." (haiku-5-5, sonnet-5-5, fable-5-1, sonnet-5, fable-5, opus-4-7, sonnet-4-6, opus-4-5, haiku-4-5, sonnet-4-5); "This request would exceed your rate limit of 0 fast mode input tokens per minute (org: 4aN-b69e-428e-8a75-22edNf1, model: <model>). For details, refer to: https://docs.claude.com/en/api/rate-limits. You can see the response headers for current usage. Reduce the prompt length or the maximum tokens requested, or try again later. View your current limits at https://console.anthropic.c" (opus-5); "This request would exceed your rate limit of 0 fast mode input tokens per minute (org: 4aN-b69e-428e-8a75-22edNf1, model: <model>). For details, refer to: https://docs.claude.com/en/api/rate-limits. You can see the response headers for current usage. Reduce the prompt length or the maximum tokens requested, or try again later. View your current limits at https://console.anthropic" (opus-4-8)
- **mid-conversation system message**: "role 'system' is not supported on this model" (opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **effort=xhigh**: "This model does not support effort level 'xhigh'. Supported levels: high, low, max, medium." (sonnet-4-6, opus-4-6); "This model does not support effort level 'xhigh'. Supported levels: high, low, medium." (opus-4-5); "This model does not support the effort parameter." (haiku-4-5, sonnet-4-5)
- **thinking adaptive**: "adaptive thinking is not supported on this model" (opus-4-5, haiku-4-5, sonnet-4-5)
- **thinking adaptive summarized**: "adaptive thinking is not supported on this model" (opus-4-5, haiku-4-5, sonnet-4-5)
- **thinking adaptive omitted**: "adaptive thinking is not supported on this model" (opus-4-5, haiku-4-5, sonnet-4-5)
- **effort=max**: "This model does not support effort level 'max'. Supported levels: high, low, medium." (opus-4-5); "This model does not support the effort parameter." (haiku-4-5, sonnet-4-5)
- **inference_geo us**: "'<model>' does not support inference_geo." (opus-4-5, haiku-4-5, sonnet-4-5)
- **effort=low**: "This model does not support the effort parameter." (haiku-4-5, sonnet-4-5)
- **effort=medium**: "This model does not support the effort parameter." (haiku-4-5, sonnet-4-5)
- **effort=high**: "This model does not support the effort parameter." (haiku-4-5, sonnet-4-5)

## JSON Schema as strict tool (measured 2026-11-29)

| | fable-5-2 | haiku-5-5 | sonnet-5-5 | opus-5-5 | fable-5-1 | opus-5 | sonnet-5 | fable-5 | opus-4-8 | opus-4-7 | sonnet-4-6 | opus-4-6 | opus-4-5 | haiku-4-5 | sonnet-4-5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| root $ref | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root anyOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 25 optional properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 17 union properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 21 strict tools | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| prefixItems (tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| items array (old tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| definitions + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| patternProperties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| object, all required | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| optional property | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| propertyNames | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| not | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties omitted | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties: true | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties: schema | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| default | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description and title | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description 10k chars | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| examples | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format email | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| if/then/else | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty schema property {} | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| typeless property | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| enum strings | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format date-time/uuid/uri | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format regex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| enum mixed primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum of objects | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 20 strict tools | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern simple | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 10 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 30 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern lookahead | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| pattern backreference | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 200 properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| enum 500 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern \b | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| const | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| type array nullable | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf of objects (discriminated) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| oneOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| allOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| allOf with $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| $defs + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via $defs | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| recursion via # | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minLength/maxLength | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minimum/maximum | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| exclusiveMinimum | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| multipleOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| array items | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 2 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| maxItems | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| uniqueItems | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 16 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 24 optional properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **root $ref**: "tools.0.custom.input_schema.type: Field required" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **root anyOf**: "tools.0.custom.input_schema.type: Field required" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **25 optional properties**: "Schemas contains too many optional parameters (25), which would make grammar compilation inefficient. Reduce the number of optional parameters in your tool schemas (limit: 24)." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **17 union properties**: "Schemas contains too many parameters with union types (17 parameters with type arrays or anyOf). This causes exponential compilation cost. Reduce the number of nullable or union-typed parameters (limit: 16 parameters with unions)." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **21 strict tools**: "Too many strict tools (21). The maximum number of strict tools supported is 20. Try reducing the number of tools marked as strict." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **prefixItems (tuple)**: "tools.0.custom: For 'array' type, property 'prefixItems' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **items array (old tuple)**: "tools.0.custom.input_schema: JSON schema is invalid. It must match JSON Schema draft N-12 (https://json-schema.org/draft/N-12). Learn more about tool use at https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **patternProperties**: "tools.0.custom: For 'object' type, property 'patternProperties' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **propertyNames**: "tools.0.custom: For 'object' type, property 'propertyNames' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **not**: "tools.0.custom: Schema keyword 'not' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **additionalProperties omitted**: "tools.0.custom: For 'object' type, 'additionalProperties' must be explicitly set to false" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **additionalProperties: true**: "tools.0.custom: For 'object' type, 'additionalProperties: true' is not supported. Please set 'additionalProperties' to false" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **additionalProperties: schema**: "tools.0.custom: For 'object' type, 'additionalProperties: object' is not supported. Please set 'additionalProperties' to false" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **empty schema property {}**: "tools.0.custom: Empty schema ({}) that accepts any JSON value is not supported. Please specify a concrete type." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **typeless property**: "tools.0.custom: Invalid schema: Schema type is missing for schema: {'description': 'anything'}" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **format regex**: "tools.0.custom: For 'string' type, format 'regex' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **enum of objects**: "tools.0.custom: Schema type 'enum - complex' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **pattern lookahead**: "tools.0.custom: Invalid regex in pattern field: Quantifier '?' without preceding element" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **pattern backreference**: "tools.0.custom: Unsupported regex feature in pattern field: Backreferences are not supported." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **200 properties**: "The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **pattern \b**: "tools.0.custom: Unsupported regex feature in pattern field: \b is not supported." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **minimum/maximum**: "tools.0.custom: For 'integer' type, properties maximum, minimum are not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **exclusiveMinimum**: "tools.0.custom: For 'number' type, property 'exclusiveMinimum' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **multipleOf**: "tools.0.custom: For 'integer' type, property 'multipleOf' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **minItems 2**: "tools.0.custom: For 'array' type, 'minItems' values other than 0 or 1 are not supported (got: [2, 5])" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **maxItems**: "tools.0.custom: For 'array' type, property 'maxItems' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **uniqueItems**: "tools.0.custom: For 'array' type, property 'uniqueItems' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **oneOf**: "tools.0.custom: Schema type 'oneOf' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **recursion via $defs**: "tools.0.custom: Invalid schema: Circular reference detected in schema definitions: Node -> Node. Self-referencing or mutually-referencing definitions are not supported." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)

## JSON Schema as structured output (output_config.format) (measured 2026-11-29)

| | fable-5-2 | haiku-5-5 | sonnet-5-5 | opus-5-5 | fable-5-1 | opus-5 | sonnet-5 | fable-5 | opus-4-8 | opus-4-7 | sonnet-4-6 | opus-4-6 | opus-4-5 | haiku-4-5 | sonnet-4-5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| root $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| root anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 25 optional properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 17 union properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| prefixItems (tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| items array (old tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| definitions + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| patternProperties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| object, all required | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| optional property | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| propertyNames | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| not | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties omitted | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties: true | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties: schema | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| default | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description and title | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description 10k chars | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| examples | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format email | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| if/then/else | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty schema property {} | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| typeless property | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| enum strings | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format date-time/uuid/uri | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format regex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| enum mixed primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum of objects | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root type array | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern simple | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 10 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 30 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern lookahead | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| pattern backreference | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 200 properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| enum 500 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern \b | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root type string | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| const | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| type array nullable | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf of objects (discriminated) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| oneOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| allOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| allOf with $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| $defs + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via $defs | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| recursion via # | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minLength/maxLength | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minimum/maximum | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| exclusiveMinimum | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| multipleOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| array items | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 2 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| maxItems | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| uniqueItems | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 16 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 24 optional properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |

### Rejections

- **additionalProperties omitted**: "output_config.format.schema: For 'object' type, 'additionalProperties' must be explicitly set to false" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **additionalProperties: true**: "output_config.format.schema: For 'object' type, 'additionalProperties: true' is not supported. Please set 'additionalProperties' to false" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **additionalProperties: schema**: "output_config.format.schema: For 'object' type, 'additionalProperties: object' is not supported. Please set 'additionalProperties' to false" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **enum of objects**: "output_config.format.schema: Schema type 'enum - complex' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **25 optional properties**: "Schemas contains too many optional parameters (25), which would make grammar compilation inefficient. Reduce the number of optional parameters in your tool schemas (limit: 24)." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **17 union properties**: "Schemas contains too many parameters with union types (17 parameters with type arrays or anyOf). This causes exponential compilation cost. Reduce the number of nullable or union-typed parameters (limit: 16 parameters with unions)." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **oneOf**: "output_config.format.schema: Schema type 'oneOf' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **recursion via $defs**: "output_config.format.schema: Invalid schema: Circular reference detected in schema definitions: Node -> Node. Self-referencing or mutually-referencing definitions are not supported." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **format regex**: "output_config.format.schema: For 'string' type, format 'regex' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **pattern lookahead**: "output_config.format.schema: Invalid regex in pattern field: Quantifier '?' without preceding element" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **pattern backreference**: "output_config.format.schema: Unsupported regex feature in pattern field: Backreferences are not supported." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **pattern \b**: "output_config.format.schema: Unsupported regex feature in pattern field: \b is not supported." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **minimum/maximum**: "output_config.format.schema: For 'integer' type, properties maximum, minimum are not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **exclusiveMinimum**: "output_config.format.schema: For 'number' type, property 'exclusiveMinimum' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **multipleOf**: "output_config.format.schema: For 'integer' type, property 'multipleOf' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **minItems 2**: "output_config.format.schema: For 'array' type, 'minItems' values other than 0 or 1 are not supported (got: [2, 5])" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **maxItems**: "output_config.format.schema: For 'array' type, property 'maxItems' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **uniqueItems**: "output_config.format.schema: For 'array' type, property 'uniqueItems' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **prefixItems (tuple)**: "output_config.format.schema: For 'array' type, property 'prefixItems' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **items array (old tuple)**: "output_config.format.schema: Invalid schema: Array types must be specified with a single object schema for 'items'." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **patternProperties**: "output_config.format.schema: For 'object' type, property 'patternProperties' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **propertyNames**: "output_config.format.schema: For 'object' type, property 'propertyNames' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **not**: "output_config.format.schema: Schema keyword 'not' is not supported" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **empty schema property {}**: "output_config.format.schema: Empty schema ({}) that accepts any JSON value is not supported. Please specify a concrete type." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **typeless property**: "output_config.format.schema: Invalid schema: Schema type is missing for schema: {'description': 'anything'}" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **200 properties**: "The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **24 optional properties**: "Schema is too complex." (sonnet-5, fable-5-2, fable-5-1, sonnet-5-5, opus-5-5, opus-5, haiku-5-5, fable-5, opus-4-8, opus-4-7, opus-4-6, haiku-4-5, sonnet-4-5, opus-4-5, sonnet-4-6)

## JSON Schema as tool (measured 2026-11-29)

| | fable-5-2 | haiku-5-5 | sonnet-5-5 | opus-5-5 | fable-5-1 | opus-5 | sonnet-5 | fable-5 | opus-4-8 | opus-4-7 | sonnet-4-6 | opus-4-6 | opus-4-5 | haiku-4-5 | sonnet-4-5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| root $ref | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root anyOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 25 optional properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 17 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| prefixItems (tuple) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| items array (old tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| definitions + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| patternProperties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| object, all required | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| optional property | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| propertyNames | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| not | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties omitted | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties: true | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties: schema | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| default | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description and title | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description 10k chars | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| examples | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format email | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| if/then/else | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty schema property {} | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| typeless property | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum strings | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format date-time/uuid/uri | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format regex | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum mixed primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum of objects | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern simple | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 10 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 30 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern lookahead | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern backreference | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 200 properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 500 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern \b | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| const | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| type array nullable | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf of objects (discriminated) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| oneOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| allOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| allOf with $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| $defs + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via $defs | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via # | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minLength/maxLength | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minimum/maximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| exclusiveMinimum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| multipleOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array items | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| maxItems | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| uniqueItems | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 16 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 24 optional properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 21 non-strict tools | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **items array (old tuple)**: "tools.0.custom.input_schema: JSON schema is invalid. It must match JSON Schema draft N-12 (https://json-schema.org/draft/N-12). Learn more about tool use at https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview." (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **root anyOf**: "tools.0.custom.input_schema.type: Field required" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)
- **root $ref**: "tools.0.custom.input_schema.type: Field required" (fable-5-2, haiku-5-5, sonnet-5-5, opus-5-5, fable-5-1, opus-5, sonnet-5, fable-5, opus-4-8, opus-4-7, sonnet-4-6, opus-4-6, opus-4-5, haiku-4-5, sonnet-4-5)

## Strict schema size limits (measured 2026-11-29, `scripts/live-limits.ts`)

The largest n accepted (binary search, one schema per request), and the error past it.

| | haiku-5-5 | opus-5-5 | sonnet-4-6 | opus-4-6 | opus-4-7 | haiku-4-5 | fable-5-2 | sonnet-5-5 | opus-4-5 | sonnet-4-5 | opus-4-8 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| strict tool: required strings | 38 | 38 | 35 | 35 | 35 | 35 | 38 | 38 | 35 | 35 | 38 |
| strict tool: optional strings | 24 | 24 | 24 | 24 | 24 | 24 |  |  |  |  |  |
| strict tool: union properties | 16 | 16 | 16 | 16 | 16 |  |  |  |  |  |  |
| strict tool: enum properties (10 values) | 66 | 66 | 57 | 57 | 57 |  |  |  |  |  |  |
| strict tool: nested objects (3 strings each) | 16 | 16 | 14 | 14 | 14 |  |  |  |  |  |  |
| strict tool: two objects of n required strings | 32 | 32 | 27 | 27 | 27 | 27 | 32 | 32 | 27 | 27 | 33 |
| strict tool: n required + 6 optional strings | 32 | 32 | 29 | 29 | 29 | 29 |  |  |  |  |  |
| strict tool: optional strings in nested objects (2 each) | 12 | 12 | 12 | 12 | 12 |  |  |  |  |  |  |
| output: required strings | 72 | 72 | 73 | 73 | 73 | 73 | 72 | 72 | 73 | 73 | 73 |
| output: optional strings | 13 | 13 | 13 | 13 |  | 13 |  |  |  |  |  |
| output: union properties | 16 | 16 | 16 | 16 |  |  |  |  |  |  |  |
| output: enum properties (10 values) | 72 | 72 | 73 | 73 |  |  |  |  |  |  |  |
| output: nested objects (3 strings each) | 18 | 18 | 18 | 18 |  |  |  |  |  |  |  |
| output: two objects of n required strings | 35 | 35 | 35 | 35 |  | 35 | 35 | 35 | 35 | 35 | 35 |
| output: n required + 6 optional strings | 66 | 66 | 67 | 67 |  | 67 |  |  |  |  |  |
| output: optional strings in nested objects (2 each) | 12 | 12 | 12 | 12 |  |  |  |  |  |  |  |

- "Schema is too complex."
- "Schemas contains too many optional parameters (25), which would make grammar compilation inefficient. Reduce the number of optional parameters in your tool schemas (limit: 24)."
- "Schemas contains too many parameters with union types (17 parameters with type arrays or anyOf). This causes exponential compilation cost. Reduce the number of nullable or union-typed parameters (limit: 16 parameters with unions)."
- "The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."
- "Schemas contains too many optional parameters (26), which would make grammar compilation inefficient. Reduce the number of optional parameters in your tool schemas (limit: 24)."

## @aeye/schema cases as strict tool (measured 2026-11-29)

✓ decoded and valid; `s` sent strict (tools) or as structured output (output), `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.

| | fable-5-2 | sonnet-5-5 | opus-5-5 | fable-5-1 | opus-5 | sonnet-5 | fable-5 | opus-4-8 | opus-4-7 | haiku-5-5 | sonnet-4-6 | opus-4-6 | opus-4-5 | haiku-4-5 | sonnet-4-5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| primitives | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| literals | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nullable and optional | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| union | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| discriminated union | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nested objects | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| arrays | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| tuple | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| record | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum-keyed record | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| recursive | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| refs reused | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| deep nesting (8) | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| long descriptions | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| constraints | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| defaults | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| array of unions | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| empty object | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| any and unknown | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| intersection | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| 60 properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 30 optional properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| deep nesting (20) | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |

### Problems

None.

## @aeye/schema cases as tool (measured 2026-11-29)

✓ decoded and valid; `s` sent strict (tools) or as structured output (output), `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.

| | fable-5-2 | sonnet-5-5 | opus-5-5 | fable-5-1 | opus-5 | sonnet-5 | fable-5 | opus-4-8 | opus-4-7 | haiku-5-5 | sonnet-4-6 | opus-4-6 | opus-4-5 | haiku-4-5 | sonnet-4-5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| literals | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nullable and optional | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| union | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| discriminated union | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested objects | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| arrays | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| tuple | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| record | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum-keyed record | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursive | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| refs reused | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| deep nesting (8) | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ decode | ✓ | ✓ | ✓ | ✓ | ✗ decode | ✓ | ✓ | ✗ decode | ✓ |
| long descriptions | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| constraints | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| defaults | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of unions | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| any and unknown | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| intersection | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 60 properties |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| 30 optional properties |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| deep nesting (20) |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |

### Problems

- sonnet-5 / deep nesting (8): {"ok":false,"tool":"case_2_deep_nesting_8_","issues":[{"path":["next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next"],"message":"Expected an object, got string."}],"message":"1 problem in the arguments of case_2_deep_nesting_8_:\n\nat next:\n{
- sonnet-4-6 / deep nesting (8): {"ok":false,"tool":"case_2_deep_nesting_8_","issues":[{"path":["next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next"],"message":"Expected a string, got an object."}],"message":"1 problem in the arguments of case_2_deep_nesting_8_
- haiku-4-5 / deep nesting (8): {"ok":false,"tool":"case_2_deep_nesting_8_","issues":[{"path":["next"],"codePath":["next"],"message":"Expected an object, got a string of JSON text that doesn't parse (Expected ',' or '}' after property value in JSON at position 161 (line 1 column 162)); send the value itself, not as a string."}],"m

## @aeye/schema cases as output (measured 2026-11-29)

✓ decoded and valid; `s` sent strict (tools) or as structured output (output), `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.

| | fable-5-2 | sonnet-5-5 | opus-5-5 | fable-5-1 | opus-5 | sonnet-5 | fable-5 | opus-4-8 | opus-4-7 | haiku-5-5 | sonnet-4-6 | opus-4-6 | opus-4-5 | haiku-4-5 | sonnet-4-5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| primitives | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| literals | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nullable and optional | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| union | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| discriminated union | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nested objects | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| arrays | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| tuple | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| record | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum-keyed record | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| recursive | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✗ s decode | ✓ s | ✓ s | ✓ s | ✗ s decode | ✓ s |
| refs reused | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| deep nesting (8) | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| long descriptions | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| constraints | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| defaults | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| array of unions | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| empty object | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| any and unknown | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| intersection | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| 60 properties | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p |
| 30 optional properties | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p | ✓ p |
| deep nesting (20) | ✓ s | ✓ s | ✓ s | ✗ s decode | ✓ s | ✓ s | ✗ s decode | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |

### Problems

- fable-5-1 / deep nesting (20): refusal: {"ok":false,"issues":[{"path":[],"codePath":[],"message":"Not valid JSON: Unexpected end of JSON input"}],"message":"1 problem in your answer:\n\n- at (root): Not valid JSON: Unexpected end of JSON in | content: 
- fable-5 / deep nesting (20): refusal: {"ok":false,"issues":[{"path":[],"codePath":[],"message":"Not valid JSON: Unexpected end of JSON input"}],"message":"1 problem in your answer:\n\n- at (root): Not valid JSON: Unexpected end of JSON in | content: 
- haiku-5-5 / recursive: stop: {"ok":false,"issues":[{"path":["children",0],"codePath":["children",0],"message":"Not valid JSON text: Unexpected non-whitespace character after JSON at position 173 (line 1 column 174)"}],"message":" | content: {"name": "root", "children": ["{\"name\": \"src\", \"children\": [\"{\\\"name\\\": \\\"index.ts\\\", \\\"children\\\": [
- haiku-4-5 / recursive: stop: {"ok":false,"issues":[{"path":["children",0],"codePath":["children",0],"message":"Not valid JSON text: Bad control character in string literal in JSON at position 44 (line 4 column 7)"}],"message":"1  | content: {"name":"root","children":["{\n  \"name\": \"child1\",\n  \"children\": [\n    \"{\n      \\\"name\\\": \\\"grandchild1\

## Features (measured 2026-11-29)

| Model | Feature | Result |
|---|---|---|
| - | listModels (Models API merged with curated info) | ✓ |
| - | checkHealth | ✓ |
| haiku-4-5 | stream: vision + strict tool + thinking, then tool result with thinking replayed | ✓ |
| haiku-4-5 | PDF document + structured output (+ token count) | ✓ |
| haiku-4-5 | prompt caching: write then read (cache_control on a breakpoint) | ✓ |
| haiku-4-5 | AI chat: temperature dropped where unsupported, stop sequence, user key, system mid-conversation | ✓ |
| haiku-4-5 | abort a stream mid-way | ✓ |
| sonnet-4-6 | stream: vision + strict tool + thinking, then tool result with thinking replayed | ✓ |
| sonnet-4-6 | PDF document + structured output (+ token count) | ✓ |
| sonnet-4-6 | prompt caching: write then read (cache_control on a breakpoint) | ✓ |
| sonnet-4-6 | AI chat: temperature dropped where unsupported, stop sequence, user key, system mid-conversation | ✓ |
| sonnet-4-6 | abort a stream mid-way | ✓ |
| haiku-5-5 | stream: vision + strict tool + thinking, then tool result with thinking replayed | ✓ |
| haiku-5-5 | PDF document + structured output (+ token count) | ✓ |
| haiku-5-5 | prompt caching: write then read (cache_control on a breakpoint) | ✓ |
| haiku-5-5 | AI chat: temperature dropped where unsupported, stop sequence, user key, system mid-conversation | ✓ |
| haiku-5-5 | abort a stream mid-way | ✓ |
| sonnet-5-5 | stream: vision + strict tool + thinking, then tool result with thinking replayed | ✓ |
| sonnet-5-5 | PDF document + structured output (+ token count) | ✓ |
| sonnet-5-5 | prompt caching: write then read (cache_control on a breakpoint) | ✓ |
| sonnet-5-5 | AI chat: temperature dropped where unsupported, stop sequence, user key, system mid-conversation | ✓ |
| sonnet-5-5 | abort a stream mid-way | ✓ |
| opus-5-5 | stream: vision + strict tool + thinking, then tool result with thinking replayed | ✓ |
| opus-5-5 | PDF document + structured output (+ token count) | ✓ |
| opus-5-5 | prompt caching: write then read (cache_control on a breakpoint) | ✓ |
| opus-5-5 | AI chat: temperature dropped where unsupported, stop sequence, user key, system mid-conversation | ✓ |
| opus-5-5 | abort a stream mid-way | ✓ |
| sonnet-5-5 | web search + web fetch: citations and search counts | ✓ |
| haiku-4-5 | web search + web fetch: citations and search counts | ✓ |
| haiku-5-5 | web search + web fetch: citations and search counts | ✓ |
| sonnet-5-5 | code execution | ✓ |
| sonnet-5-5 | deferred tools through tool search | ✓ |
| sonnet-5-5 | Files API: upload, use in a request, delete | ✓ |
| opus-5-5 | fast mode (serviceTier fast) | ✓ |
| sonnet-4-6 | API version 2023-06-01: temperature sent and accepted | ✓ |
| haiku-4-5 | context window overflow ends as length | ✓ |
| nope-9 | unknown model is an error, not retried | ✓ |
| haiku-5-5 | MCP server (DeepWiki, public) as a hosted tool | ✓ |
| haiku-5-5 | message batch: submit, poll, results in order at half price | ✓ |

## Spend

- 2026-11-29T11:45 params: 23 metered calls, $0.008
- 2026-11-29T11:46 params: 393 metered calls, $0.5913
- 2026-11-29T11:54 dialect: 840 metered calls, $3.7438
- 2026-11-29T11:59 schemas: 16 metered calls, $0.007
- 2026-11-29T12:05 schemas: 240 metered calls, $4.0991
- 2026-11-29T12:08 schemas: 112 metered calls, $1.85
- 2026-11-29T12:14 features: 40 metered calls, $0.3696
- 2026-11-29T12:19 features: 40 metered calls, $0.3687
- 2026-11-29T12:41 schemas: 255 metered calls, $5.027
- 2026-11-29T12:44 features: 41 metered calls, $0.3693
- 2026-11-29T12:59 schemas: 102 metered calls, $0.9769
- 2026-11-29T13:30 limits (live-limits.ts, live-limits-request.ts), integration tests, MCP check: printed $0.61 plus two stopped runs, estimated up to: 0 metered calls, $1

Total: **$18.4107** (from usage, at list prices).
