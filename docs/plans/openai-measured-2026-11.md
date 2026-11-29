# OpenAI API: measured support (2026-11)

Every chat model the Models API listed for the account on 2026-11-29 that `@aeye/models` has (34 aliases: gpt-4o and gpt-4.1 through gpt-6.2, chat-latest, the pro models, gpt-5.3-codex, o3 and o3-pro, the gpt-audio models; dated snapshots were not measured), plus every embedding, speech, transcription and image model, measured with real requests by `packages/openai/scripts/live-matrix.ts` (rerun it with `npm run live:matrix -w @aeye/openai -- all`, or one part: `params`, `media`, `dialect`, `limits`, `schemas`, `features`; then `npm run live:report -w @aeye/openai`, which rewrites the tables below the marker). Raw results: `packages/openai/live/*.json`. Live suites in `src/__integration__` run only with `OPENAI_LIVE=1` (a key in the environment alone no longer makes `npm test` spend money).

**Where the results live.** The provider keeps no model table and never reads a model id: it reads each model's `ModelInfo` (`supportedParameters`, `capabilities`, `reasoningEfforts`, `maxOutputTokens`, `schema`, `providerOptions.openai`). That data is `@aeye/models`' OpenAI catalog: `packages/models/scraped/openai.json` (what the docs and the Models API say) merged with `packages/models/overrides/openai.ts`, whose `measured` block `npm run models:measured -- openai` writes from these `live/*.json` results (`scripts/measured/openai.ts` is the reader; `live:matrix` runs it at the end), so a `models:refresh` keeps it. `packages/openai/src/__tests__/support-table.test.ts` replays the parameter table against the request builder with that data (whatever is sent to a model, on whichever API, was accepted live in the same combination), and `measured-behaviour.test.ts` pins each behaviour below to its data field.

Requests were packed to keep the count down: settings that should be independent go in one request, and a rejection drops the setting the error names (`error.param`) and resends the rest, or splits the pack when it names none, so each setting gets its own verdict for one paid call; a 400 costs nothing. Schema cases went many tools to a request, or many properties of one output object, peeled the same way by the tool index or property the error names.

## What the measurements changed

### Provider bugs fixed

- **Cache breakpoints were a 400 everywhere.** The provider sent `prompt_cache_breakpoint: {}`; the API requires `{ mode: 'explicit' }` ("Missing required parameter: 'messages[0].content[0].prompt_cache_breakpoint.mode'"). And only gpt-5.6 and later take a breakpoint at all ("prompt_cache_breakpoint is not supported on this model" on every older model, both APIs): `providerOptions.openai.cacheBreakpoints` says which, and the provider drops breakpoints elsewhere.
- **Tools on the newest models were a 400 on Chat Completions.** gpt-5.6 and gpt-6.x reason by default (Responses reports `reasoning.effort: medium` for a request that asks none), and Chat Completions refuses function tools while a model reasons ("Function tools with reasoning_effort are not supported for gpt-5.6-luna in /v1/chat/completions"), even when the request sets no effort. gpt-6-astra, 6.1-sol, 6.2-astra and 6.2-sol can't turn reasoning off at all (no `none`), so on Chat Completions they take no tools ever. The provider only moved a request to Responses for an explicit effort; it now also does when the model's `defaultEffort` reasons and `chatToolsWhileReasoning` is false, and it judges an asked effort by what the model would get (`none` asked of gpt-6.2-sol clamps to `low`, which still reasons).
- **Sampling on gpt-5.1 to gpt-6 was dropped entirely, or a 400.** `temperature`, `top_p`, `frequency_penalty`, `presence_penalty` and `logprobs` are taken by gpt-5.1, 5.2, 5.4 (all sizes), 5.5, 5.6, gpt-6-luna, 6-sol and 6.1-terra **only while the model doesn't reason** (with `reasoning_effort: none`; refused at `low`). The data said gpt-5.x take no temperature at all. Now `supportedParameters` lists them and `providerOptions.openai.reasoningOffOnly` names them: the provider sends them when the request's effort, or else the model's `defaultEffort`, is `none` (gpt-5.1–5.4 default to `none`; 5.5 and later to `medium`), and leaves them out otherwise. `seed` is taken by every chat model (now listed for gpt-5, o3 and the rest); `logit_bias` and `stop` only by gpt-4o and gpt-4.1.
- **`max` effort on gpt-5.6+/gpt-6 is Responses-only**; Chat Completions takes `none`/`low`…`xhigh` there ("does not support 'max'"). `chatEfforts` says so, and a request for an effort only Responses takes goes there. The other way round, o3 takes `xhigh` on Chat Completions but not on Responses: `responsesEfforts`, clamped on that API.
- **The gpt-6 models had no `reasoningEfforts`** (so nothing was clamped): measured `none`–`max` for gpt-6-luna, 6-sol, 6.1-terra; `low`–`max` for gpt-6-astra, 6.1-sol, 6.2-astra, 6.2-sol (no `none`). gpt-5-pro takes `high` only, gpt-5.2/5.4/5.5-pro `medium`–`xhigh`, o3 and o3-pro `low`–`high`, chat-latest `medium` only (it does reason: Responses reports `medium`).
- **o3 refuses `parallel_tool_calls`** on Chat Completions ("Unsupported parameter"): `parallelToolCalls: false`; Responses takes it.
- **A reasoning model that runs out of tokens is a 400 on Chat Completions** ("Could not finish the message because max_tokens or model output limit was reached", o3 and gpt-5 at minimal): the provider now ends it as `finishReason: 'length'`, as Responses does (`incomplete`).
- **Context overflow was not recognised.** OpenAI answers an overlong prompt with a 400 `context_length_exceeded`, which the retry layer only matched for 413/429; it now ends as `length` (and a `ContextWindowError` from `send`).
- **Images and audio Buffers went as `application/octet-stream`**, which every API refuses ("Invalid MIME type. Only image types are supported", Responses: "Expected a base64-encoded data URL with an image MIME type", image edits: "unsupported mimetype", transcription: "Unsupported file format" since the endpoint reads the format from the file name). `@aeye/core` `toBase64`/`toFile` now take a bare format name (`png`) as its MIME type and tell untyped bytes by their signature (PNG, JPEG, GIF, WebP, PDF, MP3, WAV, Ogg, FLAC, WebM, MP4, AAC), and a nameless file gets the type's extension. This affects every provider.
- **An aborted stream ended quietly** (the SDK stops iterating on abort): the stream now throws after an abort, chat and images.
- **A `ModelInfo` passed as `request.model` to a media call was ignored** (only selection metadata was read), so its data never applied to embeddings, speech, transcription or images; it is read now.
- **Hosted tool search** is refused by chat-latest, gpt-4.x, gpt-5/5-mini/5-nano/5-pro, gpt-5.1, gpt-5.2-pro, gpt-5.4-nano and the o-series ("Tool 'tool_search' is not supported"): `toolSearch: false`, and their deferred tools are sent up front. **Free-text (custom) tools** are refused by gpt-4o, gpt-4.1 and o3 ("Invalid value: 'custom'"): `customTools: false`, and they go as ordinary one-field functions (also no longer forcing Responses).
- **Service tiers**: `flex` is refused by chat-latest, gpt-4o, gpt-4.1, the gpt-audio models, gpt-6.2-astra/sol ("Use background=true…") and on Responses by the pro models and gpt-5.3-codex; `scale` by everything. `serviceTiers` lists the ones each model takes and another is left out (the request runs on the default tier). `fast` (OpenAI's newer name for priority) is taken everywhere and reported back as `priority`, which `@aeye` reads as `fast`.
- **Reasoning options**: `reasoning.mode: pro` only on the pro models, gpt-5.6 and the gpt-6 line; `reasoning.context: all_turns` from gpt-5.4 on (and chat-latest); o3/o3-pro take only `summary: detailed`/`auto` (not `concise`). `reasoningModes`, `reasoningContexts`, `reasoningSummaries` say which; another is dropped (a summary falls back to `auto`).
- **chat-latest takes `verbosity` on Chat Completions but not on Responses** (only `medium` there): `responsesRefuses`.
- **gpt-audio models** require audio in or out on every request, and the Responses API refuses them (`chatOnly: true`); they take no images, no `json_schema`/`json_object`, and gpt-audio-1.5/mini refuse logprobs (403).
- **`maxTokens`** is capped at the model's `maxOutputTokens` (one over is a 400 on Chat Completions; Responses doesn't check).
- **Media**: `text-embedding-ada-002` refuses `dimensions` (dropped by its data now); the diarizer refuses `prompt` and logprobs; only `whisper-1` takes `srt`/`vtt`/`verbose_json` (and timestamps), only the diarizer `diarized_json`, and whisper-1 refuses `chunking_strategy`; `whisper-1` accepts `stream: true` but answers with the whole text and no events, so `transcribeStream` transcribes it whole. A refused format falls back to `json` (`transcriptionFormats`); timestamps go only with `verbose_json`. gpt-image-2 refuses a transparent background, gpt-image-2 and later and gpt-image-1-mini refuse `input_fidelity`, gpt-image-2 and later stream no partial images (only the final one); no model takes 512×512. tts-1/tts-1-hd take `instructions` (silently) but not the newer voices (`marin`, `cedar`, `ballad`).
- **Model data**: `toolsStrict` was given to the transcription and TTS models by the `gpt-4o` pattern rule (now excluded); `files` (PDF input) is taken by gpt-5.6+/gpt-6 though their pages don't say; gpt-5.2-pro takes strict structured output.

### Schemas (strict tools and strict structured output)

- **Every model takes the same strict dialect on Chat Completions**, which `@aeye/schema`'s `openai-strict` profile already matches (tables below): every property required (optional as `anyOf … null`), `additionalProperties: false` on every object, `anyOf`, `$defs`/`definitions` with `$ref` and recursion (also `$ref: '#'` and a root `$ref`), `enum` of mixed primitives, numeric, length and item bounds, the formats `date-time`, `date`, `time`, `duration`, `email`, `hostname`, `ipv4`, `ipv6`, `uuid`; no `allOf`, `oneOf`, `not`, `if`, `contains`, `uniqueItems`, `prefixItems`, `patternProperties`, `propertyNames`, `minProperties`, `dependentRequired`, no `$ref` siblings, no `const`/typeless schemas without a `type`, no `uri`/`uri-reference`/`regex` formats, an object root. One model differs: **o3 refuses type arrays** (`type: ['string', 'null']`), which is why the profile spells nullable as `anyOf`.
- **Patterns**: lookaround is refused by gpt-5.6, gpt-6-luna and 6.2-sol ("regex lookaround is not supported") and is a 500 on others; backreferences and `\b` are 500s (or a "regex parse error") on most models; `\p{L}` is refused ("is not a 'regex'"). The profile's `pattern: 'basic'` subset already leaves these out (they're said in words).
- **Limits, per schema, the same on every model measured**: 5,000 object properties ("5001 parameters exceeds limit of 5000"), 10 levels of nesting ("11 levels of nesting exceeds limit of 10"), 1,000 enum values in total, and 120,000 characters of names and values ("Maximum schema size exceeded"). **The documented 15,000-character limit for an enum over 250 values isn't enforced**: a 251-value enum of 200-character values (50,200 characters) was taken; past about 120,000 characters the total-size limit applies. **Nothing is per request**: twelve strict tools of 1,000 properties each, beside a 3,000-property output, were taken. **128 tools** per request ("array too long"). Each measured model's `schema.tools.limits`/`schema.output.limits` (and `schema.limits.tools`) carry these numbers; they equal `openai-strict`'s, so the planner's behaviour is unchanged, but they are now measured rather than quoted.
- **The Responses API validates strict tools with a different, more permissive validator** ("At schema path /…" messages): it took 129 tools, a 1,001-value enum, lookaround, backreferences, `\b` and `\p{L}` on gpt-5.4-nano (and on gpt-6.2-sol, whose tool checks had to go through Responses). Structured output on Responses (`text.format`) uses the Chat Completions validator. The profile keeps the stricter rules, since a request may go to either API.
- **gpt-6-luna answers large strict tools with intermittent 500s** (searches ended on 500s at 2,083 to 3,300 properties, and five tools of 1,000 properties failed where twelve beside a 3,000-property output passed); its structured output took the full 5,000. The limits reader leaves a search that ended on a server error out of the data, so gpt-6-luna's tool limits keep the documented ones.
- **End to end through the provider** (`@aeye/schema` cases, simple to crazy: records, tuples, recursion, discriminated and recursive unions, 300-value enums, 200 properties, 60 optionals, 12-deep nesting, formats, constraints), nothing was rejected on any of the nine model/API pairs: every strict tool went strict and every output as strict structured output. What failed was decoding the escape hatch past 10 levels (the model must write the deepest level as JSON text inside a string, and most models write it badly), JSON-text fields (`a.json()`/`a.unknown()`) on gpt-5-nano, and non-strict tools (gpt-4o-mini, gpt-4.1-mini get records wrong without the grammar). o3 calls one tool per turn on Chat Completions, so its packed tool checks show most cases uncalled.

### Strict schema limits: documented vs measured

Measured on gpt-4o-mini, gpt-5.4-nano, gpt-5.6-luna and gpt-6-luna, as a strict tool and as strict structured output on Chat Completions (one schema per request, binary search; full table below).

| Limit | Docs | Measured | In the data (`schema.*.limits`) |
|---|---|---|---|
| Object properties, one schema | 5,000 | 5,000 ("5001 parameters exceeds limit of 5000"), the same with unions or nested objects | `properties: 5000` |
| Nesting depth | 10 | 10 (objects or arrays of objects) | `depth: 10` |
| Enum values, one schema | 1,000 | 1,000 (one enum, or 100 enums of 10) | `enumValues: 1000` |
| Characters of names and values | 120,000 | 120,000 (1,200 names of 100 characters), "Maximum schema size exceeded" past it | `stringChars: 120000` |
| Characters of an enum over 250 values | 15,000 | not enforced: 251 values × 200 characters (50,200) taken | `largeEnumChars: 50200` |
| Tools per request | 128 | 128 ("array too long"); Responses took 129 | `limits.tools: 128` |
| Across the request | none | none: 12 strict tools × 1,000 properties beside a 3,000-property output taken | (none) |
| Optional / union properties | not allowed / none | every property must be required; 5,000 union properties taken | (the profile's `optional: 'null'`) |

gpt-6.2-sol's tool rows in the dialect tables were measured through Responses (its Chat Completions take no tools), so they show the Responses validator.

<!-- tables: written by `npm run live:report -w @aeye/openai`; edit above this line -->

## Chat Completions parameters (measured 2026-11-29)

✓ accepted, ✗ rejected (status). Notes on accepted probes: the number of tool calls, `r` reasoning tokens used, `L` it ran out of tokens (a 400 "Could not finish the message" counts as taken), the tier it ran on when not the default.

| | chat-latest | 4.1 | 4.1-mini | 4o | 4o-mini | 5 | 5-mini | 5-nano | 5-pro | 5.1 | 5.2 | 5.2-pro | 5.3-codex | 5.4 | 5.4-mini | 5.4-nano | 5.4-pro | 5.5 | 5.5-pro | 5.6-luna | 5.6-sol | 5.6-terra | 6-astra | 6-luna | 6-sol | 6.1-sol | 6.1-terra | 6.2-astra | 6.2-sol | audio | audio-1.5 | audio-mini | o3 | o3-pro |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L | ✗ 404 | ✓ | ✓ | ✗ 404 | ✗ 404 | ✓ | ✓ | ✓ | ✗ 404 | ✓ | ✗ 404 | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✗ 404 |
| max_tokens (legacy) | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L | ✗ 400 |  |
| temperature=1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| sampling: temperature=0.5 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| sampling: top_p=0.9 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| sampling: presence_penalty | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| sampling: frequency_penalty | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| sampling: logit_bias | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| sampling: logprobs+top_logprobs | ✗ 403 | ✓ | ✓ | ✓ | ✓ | ✗ 403 | ✗ 403 | ✗ 403 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 403 | ✗ 403 | ✗ 403 |  |
| sampling: stop | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| sampling: seed | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| sampling+effort=none: temperature=0.5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=none: top_p=0.9 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=none: frequency_penalty | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✗ 400 | ✗ 500 | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=none: presence_penalty | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✗ 400 | ✗ 500 | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=none: logit_bias | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=none: logprobs+top_logprobs | ✗ 403 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 403 | ✗ 403 | ✗ 403 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 403 | ✗ 403 | ✗ 403 |  |
| sampling+effort=none: seed | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=none: stop | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=low: temperature=0.5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=low: top_p=0.9 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=low: frequency_penalty | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=low: presence_penalty | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=low: logit_bias | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| sampling+effort=low: logprobs+top_logprobs | ✗ 403 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 403 | ✗ 403 | ✗ 403 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 403 | ✗ 403 | ✗ 403 |  |
| sampling+effort=low: seed | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ r | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L |  |
| sampling+effort=low: stop | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| misc: verbosity=low | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| misc: prompt_cache_key | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| misc: safety_identifier | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| misc: store=false | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| misc: moderation | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| misc: n=1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✓ r L |  |
| verbosity=high | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| metadata without store | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| effort=none | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| effort=minimal | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| effort=low | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L |  |
| effort=medium | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ r L | ✓ r L |  | ✓ L | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L |  |
| effort=high | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ r L | ✓ r L |  | ✓ r L | ✓ |  |  | ✓ | ✓ r L | ✓ r |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ r | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L |  |
| effort=xhigh | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✓ L |  |  | ✓ r L | ✓ r L | ✓ r L |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L |  |
| effort=max | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| service_tier=auto | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| service_tier=default | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| service_tier=flex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L flex | ✓ r L flex | ✓ r L flex |  | ✓ flex | ✓ flex |  |  | ✓ flex | ✓ flex | ✓ flex |  | ✓ flex |  | ✓ flex | ✓ flex | ✓ flex | ✓ flex | ✓ r L flex | ✓ flex | ✓ flex | ✓ flex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L flex |  |
| service_tier=priority | ✓ | ✓ priority | ✓ priority | ✓ priority | ✓ priority | ✓ r L priority | ✓ r L priority | ✓ r L |  | ✓ priority | ✓ priority |  |  | ✓ priority | ✓ priority | ✓ |  | ✓ priority |  | ✓ priority | ✓ priority | ✓ priority | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ | ✓ | ✓ | ✓ r L priority |  |
| service_tier=fast | ✓ | ✓ priority | ✓ priority | ✓ priority | ✓ priority | ✓ r L priority | ✓ r L priority | ✓ r L |  | ✓ priority | ✓ priority |  |  | ✓ priority | ✓ priority | ✓ |  | ✓ priority |  | ✓ priority | ✓ priority | ✓ priority | ✓ fast | ✓ r fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ | ✓ | ✓ | ✓ r L priority |  |
| service_tier=scale | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| developer message | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| system message | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| user name | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L |  |
| prompt_cache_breakpoint {} | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| prompt_cache_breakpoint explicit | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| max_completion_tokens=model max | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ r |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| max_completion_tokens=model max+1 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |  |
| image input | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r L |  | ✓ | ✓ | ✓ | ✓ r | ✓ L | ✓ | ✓ r | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L |  |
| pdf input | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ r L |  |
| audio input | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| audio output | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 | ✗ 400 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 |  |
| tools (parallel default) | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 r | ✓ 2 r | ✓ 2 r |  | ✓ 2 | ✓ 2 |  |  | ✓ 2 | ✓ 2 | ✓ 2 |  | ✓ 2 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 1 r |  |
| parallel_tool_calls=false | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 r | ✓ 1 r | ✓ 1 r |  | ✓ 1 | ✓ 1 |  |  | ✓ 1 | ✓ 1 | ✓ 1 |  | ✓ 1 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 | ✓ 1 | ✓ 1 | ✗ 400 |  |
| tool_choice required | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 r | ✓ 2 r | ✓ r L |  | ✓ 2 | ✓ 2 |  |  | ✓ 2 | ✓ 2 | ✓ 2 |  | ✓ 2 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 1 r |  |
| tool_choice named | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ r L | ✓ r L | ✓ r L |  | ✓ 1 | ✓ 1 |  |  | ✓ 1 | ✓ 1 | ✓ 1 |  | ✓ 1 r |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 r |  |
| tool_choice allowed_tools | ✓ 3 | ✓ 7 | ✓ 10 | ✓ 3 | ✓ 2 | ✓ 3 r | ✓ 2 r | ✓ r L |  | ✓ 2 | ✓ 2 |  |  | ✓ 45 L | ✓ 2 | ✓ 3 |  | ✓ 2 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 1 r |  |
| tool_choice none | ✓ | ✓ | ✓ | ✓ L | ✓ | ✓ r L | ✓ r L | ✓ r L |  | ✓ L | ✓ L |  |  | ✓ | ✓ | ✓ |  | ✓ r L |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L | ✓ r L |  |
| strict tool | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 r | ✓ 1 r | ✓ 1 r |  | ✓ 1 | ✓ 1 |  |  | ✓ 1 | ✓ 1 | ✓ 1 |  | ✓ 1 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 |  |
| tools+effort=low | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 2 r | ✓ 2 r | ✓ 2 |  | ✓ 2 r | ✓ 2 |  |  | ✗ 400 | ✗ 400 | ✗ 400 |  | ✗ 400 |  | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 |  |
| tools+effort=none | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  | ✓ 2 | ✓ 2 |  |  | ✓ 2 | ✓ 2 | ✓ 2 |  | ✓ 2 |  | ✓ 2 | ✓ 2 | ✓ 2 | ✗ 400 | ✓ 2 | ✓ 2 | ✗ 400 | ✓ 2 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |  |
| json_schema strict | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ r | ✓ | ✓ | ✓ r | ✓ r | ✓ r | ✓ r | ✓ r | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |  |
| json_schema non-strict | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r | ✓ r L |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ r | ✓ | ✓ | ✓ r | ✓ r | ✓ r | ✓ r | ✓ r | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r |  |
| json_object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r |  | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  | ✓ r |  | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ r | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |  |

### Rejections

- **max_tokens (legacy)**: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." (chat-latest, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling: temperature=0.5**: "Unsupported value: 'temperature' does not support 0.5 with this model. Only the default (1) value is supported." (chat-latest, 5, 5-mini, 5-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling: top_p=0.9**: "Unsupported parameter: 'top_p' is not supported with this model." (chat-latest, 5, 5-mini, 5-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling: presence_penalty**: "Unsupported parameter: 'presence_penalty' is not supported with this model." (chat-latest, 5, 5-mini, 5-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling: frequency_penalty**: "Unsupported parameter: 'frequency_penalty' is not supported with this model." (chat-latest, 5, 5-mini, 5-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling: logit_bias**: "Unsupported parameter: 'logit_bias' is not supported with this model." (chat-latest, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling: logprobs+top_logprobs**: "You are not allowed to request logprobs from this model" (chat-latest, 5, 5-mini, 5-nano, audio-1.5, audio-mini, o3); "Unsupported parameter: 'logprobs' is not supported with this model." (5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol); "This model does not support the 'logprobs' parameter." (audio)
- **sampling: stop**: "Unsupported parameter: 'stop' is not supported with this model." (chat-latest, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=none: temperature=0.5**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=none: top_p=0.9**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=none: frequency_penalty**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3); "The server had an error while processing your request. Sorry about that!" (6-luna)
- **sampling+effort=none: presence_penalty**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3); "The server had an error while processing your request. Sorry about that!" (6-luna)
- **sampling+effort=none: logit_bias**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported parameter: 'logit_bias' is not supported with this model." (5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-luna, 6-sol, 6.1-terra); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=none: logprobs+top_logprobs**: "You are not allowed to request logprobs from this model" (chat-latest, 5, 5-mini, 5-nano, audio-1.5, audio-mini, o3); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol); "This model does not support the 'logprobs' parameter." (audio)
- **sampling+effort=none: seed**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=none: stop**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported parameter: 'stop' is not supported with this model." (5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-luna, 6-sol, 6.1-terra); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=low: temperature=0.5**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'temperature' does not support 0.5 with this model. Only the default (1) value is supported." (5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=low: top_p=0.9**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported parameter: 'top_p' is not supported with this model." (5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=low: frequency_penalty**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported parameter: 'frequency_penalty' is not supported with this model." (5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=low: presence_penalty**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported parameter: 'presence_penalty' is not supported with this model." (5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=low: logit_bias**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported parameter: 'logit_bias' is not supported with this model." (5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **sampling+effort=low: logprobs+top_logprobs**: "You are not allowed to request logprobs from this model" (chat-latest, 5, 5-mini, 5-nano, audio-1.5, audio-mini, o3); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported parameter: 'logprobs' is not supported with this model." (5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol); "This model does not support the 'logprobs' parameter." (audio)
- **sampling+effort=low: seed**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini)
- **sampling+effort=low: stop**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported parameter: 'stop' is not supported with this model." (5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **effort=none**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **effort=minimal**: "Unsupported value: 'reasoning_effort' does not support 'minimal' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'minimal' with this model. Supported values are: 'none', 'low', 'medium', and 'high'." (5.1); "Unsupported value: 'reasoning_effort' does not support 'minimal' with this model. Supported values are: 'none', 'low', 'medium', 'high', and 'xhigh'." (5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-luna, 6-sol, 6.1-terra); "Unsupported value: 'reasoning_effort' does not support 'minimal' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **effort=low**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini)
- **effort=high**: "Unsupported value: 'reasoning_effort' does not support 'high' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini)
- **effort=xhigh**: "Unsupported value: 'reasoning_effort' does not support 'xhigh' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'xhigh' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'xhigh' with this model. Supported values are: 'none', 'low', 'medium', and 'high'." (5.1)
- **effort=max**: "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'none', 'low', 'medium', and 'high'." (5.1); "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'none', 'low', 'medium', 'high', and 'xhigh'." (5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-luna, 6-sol, 6.1-terra); "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol); "Invalid value: 'max'. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (o3)
- **service_tier=flex**: "Invalid service_tier argument" (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "This model does not support service_tier=flex. Use background=true with background_options.completion_window instead." (6.2-astra, 6.2-sol)
- **service_tier=scale**: "Invalid value: 'scale'. Supported values are: 'auto', 'default', 'fast', 'flex', and 'priority'." (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, audio, audio-1.5, audio-mini, o3)
- **prompt_cache_breakpoint {}**: "Missing required parameter: 'messages[0].content[0].prompt_cache_breakpoint.mode'." (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, audio, audio-1.5, audio-mini, o3)
- **prompt_cache_breakpoint explicit**: "prompt_cache_breakpoint is not supported on this model" (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, audio, audio-1.5, audio-mini, o3)
- **max_completion_tokens=model max+1**: "max_tokens is too large: N. This model supports at most N completion tokens, whereas you provided N." (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, audio, audio-1.5, audio-mini)
- **audio input**: "Invalid 'messages[0]'. Content blocks are expected to be either text or image_url type." (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3)
- **audio output**: "Unknown parameter: 'modalities'." (chat-latest, 5, 5-mini, 5-nano, 5.1, 5.2, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3); "The selected model does not support audio modality." (4.1, 4.1-mini, 4o, 4o-mini)
- **tools+effort=low**: "Unsupported value: 'reasoning_effort' does not support 'low' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol)
- **tools+effort=none**: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'medium'." (chat-latest); "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol, o3)
- **misc: verbosity=low**: "Unsupported value: 'verbosity' does not support 'low' with this model. Supported values are: 'medium'." (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini, o3)
- **verbosity=high**: "Unsupported value: 'verbosity' does not support 'high' with this model. Supported values are: 'medium'." (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini, o3)
- **effort=medium**: "Unrecognized request argument supplied: reasoning_effort" (4.1, 4.1-mini, 4o, 4o-mini, audio, audio-1.5, audio-mini)
- **baseline**: "This model is only supported in v1/responses and not in v1/chat/completions." (5-pro); "This is not a chat model and thus not supported in the v1/chat/completions endpoint. Did you mean to use v1/completions?" (5.2-pro, 5.4-pro, 5.5-pro, o3-pro); "This model is not supported in the v1/chat/completions endpoint. Use the v1/responses endpoint instead." (5.3-codex)
- **tools (parallel default)**: "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol)
- **parallel_tool_calls=false**: "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol); "Unsupported parameter: 'parallel_tool_calls' is not supported with this model." (o3)
- **tool_choice required**: "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol)
- **tool_choice named**: "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol)
- **tool_choice allowed_tools**: "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol)
- **tool_choice none**: "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol)
- **strict tool**: "Function tools with reasoning_effort are not supported for <model> in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." (5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol)
- **misc: n=1**: "Unsupported parameter: 'n' is not supported with this model. Omit 'n' from the request." (6.2-astra, 6.2-sol)
- **image input**: "This model does not support image_url content." (audio, audio-1.5, audio-mini)
- **json_schema strict**: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model. Learn more about supported models at the Structured Outputs guide: https://platform.openai.com/docs/guides/structured-outputs" (audio, audio-1.5, audio-mini)
- **json_schema non-strict**: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model. Learn more about supported models at the Structured Outputs guide: https://platform.openai.com/docs/guides/structured-outputs" (audio, audio-1.5, audio-mini)
- **json_object**: "Invalid parameter: 'response_format' of type 'json_object' is not supported with this model." (audio, audio-1.5, audio-mini)

## Responses parameters (measured 2026-11-29)

✓ accepted, ✗ rejected (status). Notes on accepted probes: the number of tool calls, `r` reasoning tokens used, `L` it ran out of tokens (a 400 "Could not finish the message" counts as taken), the tier it ran on when not the default.

| | chat-latest | 4.1 | 4.1-mini | 4o | 4o-mini | 5 | 5-mini | 5-nano | 5-pro | 5.1 | 5.2 | 5.2-pro | 5.3-codex | 5.4 | 5.4-mini | 5.4-nano | 5.4-pro | 5.5 | 5.5-pro | 5.6-luna | 5.6-sol | 5.6-terra | 6-astra | 6-luna | 6-sol | 6.1-sol | 6.1-terra | 6.2-astra | 6.2-sol | audio | audio-1.5 | audio-mini | o3 | o3-pro |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| responses baseline | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses sampling: temperature=0.5 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling: top_p=0.9 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling: top_logprobs | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling+effort=none: temperature=0.5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling+effort=none: top_p=0.9 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling+effort=none: top_logprobs | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling+effort=low: temperature=0.5 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling+effort=low: top_p=0.9 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses sampling+effort=low: top_logprobs | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses misc: verbosity=low | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses misc: prompt_cache_key | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses misc: safety_identifier | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses misc: metadata | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses misc: truncation=auto | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses misc: moderation | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses include reasoning.encrypted_content | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses effort=none | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses effort=minimal | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses effort=low | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L | ✗ 400 | ✓ r | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L auto | ✓ L |
| responses effort=medium | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L | ✗ 400 | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses effort=high | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L | ✓ L | ✓ L | ✓ r L | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ | ✓ L | ✓ r | ✓ r L | ✓ | ✓ | ✓ | ✓ r L | ✓ L | ✓ | ✓ | ✓ | ✓ r | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses effort=xhigh | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ L | ✓ r L | ✓ r L | ✓ r L | ✓ r L | ✓ r L | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ r | ✓ r L | ✓ | ✓ r L | ✓ | ✓ r | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses effort=max | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ | ✓ | ✓ L | ✓ | ✓ r L | ✓ L | ✓ r L | ✓ r L | ✓ L | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses summary=auto | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ r | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ r | ✓ r L | ✓ | ✓ | ✓ r | ✓ r | ✓ r | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ L |
| responses summary=concise | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r | ✓ r | ✓ r | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ r | ✓ r L | ✓ r | ✓ | ✓ | ✓ r | ✓ r | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses summary=detailed | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r | ✓ | ✓ r | ✓ L | ✓ | ✓ | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ r | ✓ r L | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ L |
| responses reasoning.mode=pro | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✗ 400 | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✗ 400 | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ r | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L |
| responses reasoning.context=all_turns | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✓ L | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses service_tier=flex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L flex | ✓ L flex | ✓ L flex | ✗ 400 | ✓ flex | ✓ flex | ✗ 429 | ✗ 400 | ✓ flex | ✓ flex | ✓ flex | ✗ 400 | ✓ flex | ✗ 400 | ✓ flex | ✓ flex | ✓ flex | ✓ flex | ✓ flex | ✓ flex | ✓ flex | ✓ flex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L flex | ✗ 400 |
| responses service_tier=priority | ✓ | ✓ priority | ✓ priority | ✓ priority | ✓ priority | ✓ L priority | ✓ L priority | ✓ L | ✓ L | ✓ priority | ✓ priority | ✓ | ✓ priority | ✓ priority | ✓ priority | ✓ | ✓ | ✓ priority | ✓ r | ✓ priority | ✓ priority | ✓ priority | ✓ fast | ✓ r L fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L priority | ✓ L |
| responses service_tier=fast | ✓ | ✓ priority | ✓ priority | ✓ priority | ✓ priority | ✓ L priority | ✓ L priority | ✓ L | ✓ L | ✓ priority | ✓ priority | ✓ | ✓ priority | ✓ priority | ✓ priority | ✓ | ✓ r L | ✓ priority | ✓ r | ✓ priority | ✓ priority | ✓ priority | ✓ fast | ✓ r fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✓ fast | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L priority | ✓ L |
| responses tools+effort=low | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 2 r | ✓ 2 | ✓ 2 | ✗ 400 | ✓ 2 r | ✓ 2 r | ✗ 400 | ✓ 2 r | ✓ 2 r | ✓ 2 r | ✓ 2 | ✗ 400 | ✓ 2 | ✗ 400 | ✓ 2 | ✓ 2 | ✓ 2 r | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✓ 2 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 r | ✓ L |
| responses strict tool | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ L | ✓ 1 | ✓ 1 | ✓ 1 L | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ r L | ✓ 1 | ✓ 1 L | ✓ 1 | ✓ 1 | ✓ 1 r | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 r | ✓ L |
| responses parallel_tool_calls=false | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ L | ✓ 1 | ✓ 1 | ✓ r L | ✓ 1 | ✓ 1 | ✓ 1 | ✓ 1 | ✓ r L | ✓ 1 | ✓ r L | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 | ✓ 1 | ✓ 1 r | ✓ 1 | ✓ 1 r | ✓ 1 | ✓ 1 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 r | ✓ L |
| responses json_schema strict | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r | ✓ r | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ r | ✓ r | ✓ r | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r L | ✓ L |
| responses image input | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ L | ✓ L | ✓ L | ✓ L | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ r L | ✓ r L | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ r | ✓ r L | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ L | ✓ L |
| responses prompt_cache_breakpoint explicit | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses max_output_tokens=model max+1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✓ | ✓ |
| responses tool_search (deferred tools) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ 1 r | ✗ 400 | ✓ | ✓ 1 r | ✓ 1 r | ✗ 400 | ✓ r L | ✓ 1 r | ✓ r L | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✓ 1 r | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| responses custom tool (regex grammar) | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ r | ✓ r | ✓ r | ✓ L | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ r L | ✓ | ✓ | ✓ | ✓ | ✓ r | ✓ r | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |

### Rejections

- **responses sampling: temperature=0.5**: "Unsupported parameter: 'temperature' is not supported with this model." (chat-latest, 5, 5-mini, 5-nano, 5-pro, 5.2-pro, 5.4-pro, 5.5, 5.5-pro, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3, o3-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses sampling: top_p=0.9**: "Unsupported parameter: 'top_p' is not supported with this model." (chat-latest, 5, 5-mini, 5-nano, 5-pro, 5.2-pro, 5.4-pro, 5.5, 5.5-pro, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3, o3-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses sampling: top_logprobs**: "logprobs are not supported with reasoning models." (chat-latest, 5, 5-mini, 5-nano, 5-pro, 5.2-pro, 5.4-pro, 5.5, 5.5-pro, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3, o3-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses sampling+effort=none: temperature=0.5**: "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', 'high', 'xhigh', and 'max'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', and 'high'." (o3, o3-pro)
- **responses sampling+effort=none: top_p=0.9**: "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', 'high', 'xhigh', and 'max'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', and 'high'." (o3, o3-pro)
- **responses sampling+effort=none: top_logprobs**: "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', 'high', 'xhigh', and 'max'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', and 'high'." (o3, o3-pro)
- **responses sampling+effort=low: temperature=0.5**: "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported parameter: 'temperature' is not supported with this model." (5, 5-mini, 5-nano, 5.1, 5.2, 5.3-codex, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3, o3-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses sampling+effort=low: top_p=0.9**: "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported parameter: 'top_p' is not supported with this model." (5, 5-mini, 5-nano, 5.1, 5.2, 5.3-codex, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3, o3-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses sampling+effort=low: top_logprobs**: "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "logprobs are not supported with reasoning models." (5, 5-mini, 5-nano, 5.1, 5.2, 5.3-codex, 5.4, 5.4-mini, 5.4-nano, 5.5, 5.6-luna, 5.6-sol, 5.6-terra, 6-astra, 6-luna, 6-sol, 6.1-sol, 6.1-terra, 6.2-astra, 6.2-sol, o3, o3-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses misc: verbosity=low**: "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, o3, o3-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses effort=none**: "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', 'high', 'xhigh', and 'max'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'none' is not supported with the '<model>' model. Supported values are: 'low', 'medium', and 'high'." (o3, o3-pro)
- **responses effort=minimal**: "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'none', 'low', 'medium', and 'high'." (5.1); "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'none', 'low', 'medium', 'high', and 'xhigh'." (5.2, 5.3-codex, 5.4, 5.4-mini, 5.4-nano, 5.5); "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'none', 'low', 'medium', 'high', 'xhigh', and 'max'." (5.6-luna, 5.6-sol, 5.6-terra, 6-luna, 6-sol, 6.1-terra); "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'low', 'medium', 'high', 'xhigh', and 'max'." (6-astra, 6.1-sol, 6.2-astra, 6.2-sol); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'minimal' is not supported with the '<model>' model. Supported values are: 'low', 'medium', and 'high'." (o3, o3-pro)
- **responses effort=low**: "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses effort=high**: "Unsupported value: 'high' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses effort=xhigh**: "Unsupported value: 'xhigh' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'xhigh' is not supported with the '<model>' model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'xhigh' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'xhigh' is not supported with the '<model>' model. Supported values are: 'none', 'low', 'medium', and 'high'." (5.1); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'xhigh' is not supported with the '<model>' model. Supported values are: 'low', 'medium', and 'high'." (o3, o3-pro)
- **responses effort=max**: "Unsupported value: 'max' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'max' is not supported with the '<model>' model. Supported values are: 'minimal', 'low', 'medium', and 'high'." (5, 5-mini, 5-nano); "Unsupported value: 'max' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'max' is not supported with the '<model>' model. Supported values are: 'none', 'low', 'medium', and 'high'." (5.1); "Unsupported value: 'max' is not supported with the '<model>' model. Supported values are: 'none', 'low', 'medium', 'high', and 'xhigh'." (5.2, 5.3-codex, 5.4, 5.4-mini, 5.4-nano, 5.5); "Unsupported value: 'max' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'max' is not supported with the '<model>' model. Supported values are: 'low', 'medium', and 'high'." (o3, o3-pro)
- **responses reasoning.mode=pro**: "`reasoning.mode` is not supported with this model." (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5.1, 5.2, 5.3-codex, 5.4, 5.4-mini, 5.4-nano, 5.5, audio, audio-1.5, audio-mini, o3)
- **responses service_tier=flex**: "Invalid service_tier argument" (chat-latest, 4.1); "There was an issue with your request. Please check your inputs and try again" (4.1-mini, 4o, 4o-mini, o3-pro); "Flex is not available for this model." (5-pro, 5.3-codex, 5.4-pro, 5.5-pro); "Flex tier does not have sufficient resources available to fulfill your request. You can try again later in case more resources are available, or change service_tier=default. Visit the docs at https://platform.openai.com/docs/guides/flex-processing to learn more." (5.2-pro); "This model does not support service_tier=flex. Use background=true with background_options.completion_window instead." (6.2-astra, 6.2-sol); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses tools+effort=low**: "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium'." (chat-latest); "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "Unsupported value: 'low' is not supported with the '<model>' model. Supported values are: 'medium', 'high', and 'xhigh'." (5.2-pro, 5.4-pro, 5.5-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses prompt_cache_breakpoint explicit**: "prompt_cache_breakpoint is not supported on this model" (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5-pro, 5.1, 5.2, 5.2-pro, 5.3-codex, 5.4, 5.4-mini, 5.4-nano, 5.4-pro, 5.5, 5.5-pro, o3, o3-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses effort=medium**: "Unsupported parameter: 'reasoning.effort' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'medium' is not supported with the '<model>' model. Supported values are: 'high'." (5-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses summary=concise**: "Unsupported parameter: 'reasoning.summary' is not supported with the '<model>' model." (4.1, 4.1-mini, 4o, 4o-mini); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini); "Unsupported value: 'concise' is not supported with the '<model>' model. Supported values are: 'detailed'." (o3, o3-pro)
- **responses summary=detailed**: "Unsupported parameter: 'reasoning.summary' is not supported with the '<model>' model." (4.1, 4.1-mini, 4o, 4o-mini); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses reasoning.context=all_turns**: "Unsupported parameter: 'reasoning.context' is not supported with this model." (4.1, 4.1-mini, 4o, 4o-mini); "Unsupported value: 'all_turns' is not supported with the '<model>' model. Supported values are: 'auto' and 'current_turn'." (5, 5-mini, 5-nano, 5-pro, 5.2-pro, o3, o3-pro); "Unsupported value: 'all_turns' is not supported with the '<model>' model. Supported values are: auto, current_turn." (5.1, 5.2, 5.3-codex); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses baseline**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses misc: prompt_cache_key**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses misc: safety_identifier**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses misc: metadata**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses misc: truncation=auto**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses misc: moderation**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses include reasoning.encrypted_content**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses summary=auto**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses service_tier=priority**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses service_tier=fast**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses strict tool**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses parallel_tool_calls=false**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses json_schema strict**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses image input**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses max_output_tokens=model max+1**: "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses tool_search (deferred tools)**: "Tool 'tool_search' is not supported with <model>." (chat-latest, 4.1, 4.1-mini, 4o, 4o-mini, 5, 5-mini, 5-nano, 5-pro, 5.1, 5.2-pro, 5.4-nano, o3, o3-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)
- **responses custom tool (regex grammar)**: "Invalid value: 'custom'" (4.1, 4.1-mini, 4o, 4o-mini, o3, o3-pro); "The requested model '<model>' is not supported with the Responses API." (audio, audio-1.5, audio-mini)

## Media: embed (measured 2026-11-29)

| | text-embedding-3-large | text-embedding-3-small | text-embedding-ada-002 |
|---|---|---|---|
| baseline | ✓ | ✓ | ✓ |
| options: dimensions=256 | ✓ | ✓ | ✗ 400 |
| options: encoding_format=base64 | ✓ | ✓ | ✓ |
| options: user | ✓ | ✓ | ✓ |
| input array of 3 | ✓ | ✓ | ✓ |

### Rejections

- **options: dimensions=256**: "This model does not support specifying dimensions." (text-embedding-ada-002)

## Media: speech (measured 2026-11-29)

| | 4o-mini-tts | tts-1 | tts-1-1106 | tts-1-hd | tts-1-hd-1106 |
|---|---|---|---|---|---|
| baseline | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: instructions | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: speed=1.2 | ✓ | ✓ | ✓ | ✓ | ✓ |
| response_format=opus | ✓ | ✓ | ✓ | ✓ | ✓ |
| response_format=aac | ✓ | ✓ | ✓ | ✓ | ✓ |
| response_format=flac | ✓ | ✓ | ✓ | ✓ | ✓ |
| response_format=wav | ✓ | ✓ | ✓ | ✓ | ✓ |
| response_format=pcm | ✓ | ✓ | ✓ | ✓ | ✓ |
| voice=marin | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| voice=cedar | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| voice=ballad | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| stream_format=sse | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **voice=marin**: "[{'type': 'enum', 'loc': ('body', 'voice'), 'msg': "Input should be 'nova', 'shimmer', 'echo', 'onyx', 'fable', 'alloy', 'ash', 'sage' or 'coral'", 'ctx': {'expected': "'nova', 'shimmer', 'echo', 'onyx', 'fable', 'alloy', 'ash', 'sage' or 'coral'"}}]" (tts-1, tts-1-1106, tts-1-hd, tts-1-hd-1106)
- **voice=cedar**: "[{'type': 'enum', 'loc': ('body', 'voice'), 'msg': "Input should be 'nova', 'shimmer', 'echo', 'onyx', 'fable', 'alloy', 'ash', 'sage' or 'coral'", 'ctx': {'expected': "'nova', 'shimmer', 'echo', 'onyx', 'fable', 'alloy', 'ash', 'sage' or 'coral'"}}]" (tts-1, tts-1-1106, tts-1-hd, tts-1-hd-1106)
- **voice=ballad**: "[{'type': 'enum', 'loc': ('body', 'voice'), 'msg': "Input should be 'nova', 'shimmer', 'echo', 'onyx', 'fable', 'alloy', 'ash', 'sage' or 'coral'", 'ctx': {'expected': "'nova', 'shimmer', 'echo', 'onyx', 'fable', 'alloy', 'ash', 'sage' or 'coral'"}}]" (tts-1, tts-1-1106, tts-1-hd, tts-1-hd-1106)

## Media: transcribe (measured 2026-11-29)

| | 4o-mini-tr | 4o-tr | 4o-tr-diarize | transcribe | whisper-1 |
|---|---|---|---|---|---|
| baseline | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: language | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: prompt | ✓ | ✓ | ✗ 400 | ✓ | ✓ |
| options: temperature | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: include logprobs | ✓ | ✓ | ✗ 400 | ✓ | ✓ |
| options: chunking_strategy | ✓ | ✓ | ✓ | ✓ | ✗ 400 |
| response_format=text | ✓ | ✓ | ✓ | ✓ | ✓ |
| response_format=srt | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| response_format=vtt | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| response_format=verbose_json | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| response_format=diarized_json | ✗ 400 | ✗ 400 | ✓ | ✗ 400 | ✗ 400 |
| timestamp_granularities word+segment | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| stream | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **response_format=srt**: "response_format 'srt' is not compatible with model '<model>'. Use 'json' or '<model>' instead." (4o-mini-tr, 4o-tr, 4o-tr-diarize, transcribe)
- **response_format=vtt**: "response_format 'vtt' is not compatible with model '<model>'. Use 'json' or '<model>' instead." (4o-mini-tr, 4o-tr, 4o-tr-diarize, transcribe)
- **response_format=verbose_json**: "response_format 'verbose_json' is not compatible with model '<model>'. Use 'json' or '<model>' instead." (4o-mini-tr, 4o-tr, 4o-tr-diarize, transcribe)
- **response_format=diarized_json**: "response_format 'diarized_json' is not compatible with model '<model>'." (4o-mini-tr, 4o-tr, transcribe); "chunking_strategy is not supported with this model" (whisper-1)
- **timestamp_granularities word+segment**: "response_format 'verbose_json' is not compatible with model '<model>'. Use 'json' or '<model>' instead." (4o-mini-tr, 4o-tr, 4o-tr-diarize, transcribe)
- **options: prompt**: "Prompt is not supported for diarization models" (4o-tr-diarize)
- **options: include logprobs**: "Logprobs are not supported for diarization models" (4o-tr-diarize)
- **options: chunking_strategy**: "chunking_strategy is not supported with this model" (whisper-1)

## Media: image (measured 2026-11-29)

| | chatgpt-image-latest | image-1-mini | image-1.5 | image-2 | image-2.5-flare | image-2.5-sunburst | image-2.6-flare | image-2.6-sunburst |
|---|---|---|---|---|---|---|---|---|
| baseline (1024x1024 low) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: background=transparent | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ |
| options: output_format=webp | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: output_compression=50 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: moderation=low | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| options: user | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| size=512x512 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| size=1536x1024 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| quality=auto size=auto | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| stream partial_images=1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **size=512x512**: "Invalid size '512x512'. Supported sizes are NxN, NxN, NxN, and auto." (chatgpt-image-latest, image-1-mini, image-1.5); "Invalid size '512x512'. Requested resolution is below the current minimum pixel budget." (image-2, image-2.5-flare, image-2.5-sunburst, image-2.6-flare, image-2.6-sunburst)
- **options: background=transparent**: "Transparent background is not supported for this model." (image-2)

## Media: edit (measured 2026-11-29)

| | chatgpt-image-latest | image-1-mini | image-1.5 | image-2 | image-2.5-flare | image-2.5-sunburst | image-2.6-flare | image-2.6-sunburst |
|---|---|---|---|---|---|---|---|---|
| edit: input_fidelity=high | ✓ | ✗ 400 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |

### Rejections

- **edit: input_fidelity=high**: "input_fidelity 'high' is not supported for <model>." (image-1-mini); "The model '<model>' does not support the 'input_fidelity' parameter." (image-2, image-2.5-flare, image-2.5-sunburst, image-2.6-flare, image-2.6-sunburst)

## JSON Schema as strict tool (measured 2026-11-29)

| | 4o-mini | 4.1-mini | 5-nano | o3 | 5.4-nano | 5.6-luna | 6-luna | 6.2-sol |
|---|---|---|---|---|---|---|---|---|
| optional property | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| allOf with $ref | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root anyOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via # | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 24 optional properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties omitted | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| definitions + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via $defs | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 25 optional properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| propertyNames | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| minProperties/maxProperties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| dependentRequired | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties: true | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| $ref with sibling description | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| not | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| $defs + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 1001 values | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| enum of objects | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 16 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| if/then/else | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 17 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 129 tools | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| const | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| empty schema property {} | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| $schema and $id keywords | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 1000 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| typeless property | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| anyOf of objects (discriminated) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| oneOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 128 tools | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 30 deep | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| allOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| format uri-reference | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| format date-time/uuid/uri | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| contains | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| format regex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| const object | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| uniqueItems | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| prefixItems (tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| object, all required | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties: schema | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested additionalProperties omitted | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| items array (old tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| nested 11 deep | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| patternProperties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| pattern unicode class | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| empty object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum strings | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum mixed primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 500 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| type array nullable | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ |
| anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| default | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description and title | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description 10k chars | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| examples | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format email | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern simple | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern lookahead | ✓ | ✗ 500 | ✗ 500 | ✗ 500 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |
| pattern backreference | ✓ | ✗ 500 | ✗ 500 | ✗ 503 | ✓ | ✓ | ✗ 500 | ✗ 400 |
| pattern \b | ✓ | ✗ 500 | ✗ 500 | ✗ 500 | ✓ | ✓ | ✗ 500 | ✗ 400 |
| minLength/maxLength | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minimum/maximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| exclusiveMinimum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| multipleOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array items | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| maxItems | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 10 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 200 properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nullable via anyOf null | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format date/time/duration | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format hostname/ipv4/ipv6 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems/maxItems 2..4 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 5 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 250 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| integer enum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| number minimum/maximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| exclusiveMaximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern anchors + quantifier | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf with null and object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of arrays | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| boolean schema true | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **optional property**: "Invalid schema for function 't1': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Missing 'b'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't1': At schema path /, required must include declared property "b"" (6.2-sol)
- **allOf with $ref**: "Invalid schema for function 't0': In context=('properties', 'a'), 'allOf' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't0': At schema path /properties/a, allOf is not supported for strict schemas" (6.2-sol)
- **root anyOf**: "Invalid schema for function 't0': schema must be a JSON Schema of 'type: "object"', got 'type: "None"'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **24 optional properties**: "Invalid schema for function 't0': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Missing '<model>'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't0': At schema path /, required must include declared property "o0"" (6.2-sol)
- **additionalProperties omitted**: "Invalid schema for function 't1': In context=(), 'additionalProperties' is required to be supplied and to be false." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't1': At schema path /, additionalProperties must be false for a strict schema" (6.2-sol)
- **25 optional properties**: "Invalid schema for function 't0': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Missing '<model>'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't0': At schema path /, required must include declared property "o0"" (6.2-sol)
- **propertyNames**: "Invalid schema for function 't0': In context=(), 'propertyNames' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[0].parameters': Unimplemented keys: ["propertyNames"]. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **minProperties/maxProperties**: "Invalid schema for function 't0': In context=(), 'minProperties' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't0': At schema path /, keyword "minProperties" is not supported for strict schemas" (6.2-sol)
- **dependentRequired**: "Invalid schema for function 't0': In context=(), 'dependentRequired' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[0].parameters': Unimplemented keys: ["dependentRequired"]. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **additionalProperties: true**: "Invalid schema for function 't1': In context=(), 'additionalProperties' is required to be supplied and to be false." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't1': At schema path /, additionalProperties must be false for a strict schema" (6.2-sol)
- **$ref with sibling description**: "Invalid schema for function 't0': context=('properties', 'a'), $ref cannot have keywords {'description'}." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't0': At schema path /properties/a, $ref cannot have sibling keyword "description" in strict schemas" (6.2-sol)
- **not**: "Invalid schema for function 't0': context=('properties', 'a'), Unsupported keywords ('not',)." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[0].parameters': Unimplemented keys: ["not"]. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **enum 1001 values**: "Invalid schema for function 't0': Expected at most N enum values in total within a single schema when using structured outputs, but received N. Consider reducing the number of enums, or use 'strict: false' to opt out of structured outputs." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna)
- **enum of objects**: "Invalid schema for function 't5'. Please ensure it is a valid JSON Schema." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't5': At schema path /properties/a, Unexpected constant value: {"k":1}" (6.2-sol)
- **if/then/else**: "Invalid schema for function 't0': In context=('properties', 'a'), 'if' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[0].parameters': Unimplemented keys: ["if", "then"]. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **129 tools**: "Invalid 'tools': array too long. Expected an array with maximum length 128, but got an array with length 129 instead." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna)
- **const**: "Invalid schema for function 't6': In context=('properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't6': At schema path /properties/a, schema must specify a type" (6.2-sol)
- **empty schema property {}**: "Invalid schema for function 't0': In context=('properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't0': At schema path /properties/a, schema must specify a type" (6.2-sol)
- **typeless property**: "Invalid schema for function 't0': In context=('properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't0': At schema path /properties/a, schema must specify a type" (6.2-sol)
- **anyOf of objects (discriminated)**: "Invalid schema for function 't8': In context=('properties', 'a', 'anyOf', '0', 'properties', 'kind'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't8': At schema path /properties/a/anyOf/0/properties/kind, schema must specify a type" (6.2-sol)
- **oneOf**: "Invalid schema for function 't8': In context=('properties', 'a'), 'oneOf' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't8': At schema path /properties/a, oneOf is not supported for strict schemas" (6.2-sol)
- **nested 30 deep**: "Invalid schema for function 't1': 30 levels of nesting exceeds limit of 10." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't1': At schema path /, schema nesting exceeds the limit of 10: 30" (6.2-sol)
- **allOf**: "Invalid schema for function 't8': In context=('properties', 'a'), 'allOf' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[15].parameters': Unsatisfiable schema: required property 'a' is unsatisfiable. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **format uri-reference**: "Invalid schema for function 't5': In context=('properties', 'a'), 'uri-reference' is not a valid format." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[8].parameters': Unknown format: uri-reference. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **format date-time/uuid/uri**: "Invalid schema for function 't13': In context=('properties', 'c'), 'uri' is not a valid format." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't1': At schema path /properties/c, format "uri" is not supported for strict schemas" (6.2-sol)
- **contains**: "Invalid schema for function 't6': In context=('properties', 'a'), 'contains' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[9].parameters': Unimplemented keys: ["contains"]. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **format regex**: "Invalid schema for function 't13': In context=('properties', 'a'), 'regex' is not a valid format." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[2].parameters': Unknown format: regex. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **const object**: "Invalid schema for function 't6': In context=('properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't6': At schema path /properties/a, schema must specify a type" (6.2-sol)
- **uniqueItems**: "Invalid schema for function 't25': In context=('properties', 'a'), 'uniqueItems' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for 'tools[5].parameters': Unimplemented keys: ["uniqueItems"]. Compilation limits apply to all strict schemas in the request." (6.2-sol)
- **prefixItems (tuple)**: "Invalid schema for function 't25': In context=('properties', 'a'), array schema items is not an object." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't5': At schema path /properties/a, array items must be an object schema" (6.2-sol)
- **nested additionalProperties omitted**: "Invalid schema for function 't6': In context=('properties', 'a'), 'additionalProperties' is required to be supplied and to be false." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't6': At schema path /properties/a, additionalProperties must be false for a strict schema" (6.2-sol)
- **items array (old tuple)**: "Invalid schema for function 't25': [{'type': 'string'}, {'type': 'integer'}] is not of type 'object', 'boolean'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't5': [{"type":"string"},{"type":"integer"}] is not of types "boolean", "object"." (6.2-sol)
- **nested 11 deep**: "Invalid schema for function 't7': 11 levels of nesting exceeds limit of 10." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't7': At schema path /, schema nesting exceeds the limit of 10: 11" (6.2-sol)
- **patternProperties**: "Invalid schema for function 't26': In context=(), object schema missing properties." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't6': At schema path /, object schema must define properties" (6.2-sol)
- **pattern unicode class**: "Invalid schema for function 't11': '^\\p{L}+$' is not a 'regex'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna)
- **type array nullable**: "Invalid schema for function 't6': In context=('properties', 'a'), schema must have a 'type' key." (o3)
- **pattern lookahead**: "Invalid JSON schema: regex lookaround is not supported. Found at $.properties.a.pattern." (5.6-luna, 6-luna, 6.2-sol); "The server had an error while processing your request. Sorry about that!" (5-nano, 4.1-mini, o3)
- **pattern backreference**: "The server had an error while processing your request. Sorry about that!" (6-luna, 5-nano, 4.1-mini); "Invalid schema for 'tools[0].parameters': regex parse error: ^(a)\1$ ^^ error: backreferences are not supported. Compilation limits apply to all strict schemas in the request." (6.2-sol); "The server is overloaded or not ready yet. Please try again later." (o3)
- **pattern \b**: "The server had an error while processing your request. Sorry about that!" (6-luna, 5-nano, 4.1-mini, o3); "Invalid schema for 'tools[0].parameters' at JSON pointer '/properties/a/pattern': lookarounds not supported yet; WordUnicode in regex /\bword\b/. Compilation limits apply to all strict schemas in the request." (6.2-sol)

## JSON Schema as strict structured output (response_format json_schema) (measured 2026-11-29)

| | 4o-mini | 4.1-mini | 5-nano | o3 | 5.4-nano | 5.6-luna | 6-luna | 6.2-sol |
|---|---|---|---|---|---|---|---|---|
| optional property | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| allOf with $ref | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root anyOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via # | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 24 optional properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties omitted | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| definitions + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via $defs | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 25 optional properties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| propertyNames | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| minProperties/maxProperties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| dependentRequired | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| additionalProperties: true | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| $ref with sibling description | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| not | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| $defs + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 1001 values | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| enum of objects | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 16 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| if/then/else | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 17 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| const | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| empty schema property {} | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| $schema and $id keywords | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 1000 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| typeless property | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| anyOf of objects (discriminated) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| oneOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| nested 30 deep | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| allOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| format uri-reference | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| format date-time/uuid/uri | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root type array | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| root type string | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| contains | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| format regex | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| const object | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| uniqueItems | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| prefixItems (tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| object, all required | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties: schema | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested additionalProperties omitted | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| items array (old tuple) | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| nested 11 deep | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| patternProperties | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| pattern unicode class | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| empty object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum strings | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum mixed primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 500 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| type array nullable | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| default | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description and title | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description 10k chars | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| examples | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format email | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern simple | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern lookahead | ✓ | ✗ 500 | ✗ 500 | ✗ 500 | ✓ | ✗ 400 | ✗ 400 | ✗ 400 |
| pattern backreference | ✓ | ✗ 500 | ✗ 500 | ✗ 503 | ✓ | ✓ | ✗ 500 | ✗ 500 |
| pattern \b | ✓ | ✗ 500 | ✗ 500 | ✗ 503 | ✓ | ✓ | ✗ 500 | ✗ 500 |
| minLength/maxLength | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minimum/maximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| exclusiveMinimum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| multipleOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array items | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| maxItems | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 10 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 200 properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nullable via anyOf null | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format date/time/duration | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format hostname/ipv4/ipv6 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems/maxItems 2..4 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 5 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 250 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| integer enum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| number minimum/maximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| exclusiveMaximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern anchors + quantifier | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf with null and object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of arrays | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| boolean schema true | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **allOf with $ref**: "Invalid schema for response_format 'response': In context=('properties', 'a'), 'allOf' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **propertyNames**: "Invalid schema for response_format 'response': In context=('properties', 'c0'), 'propertyNames' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **optional property**: "Invalid schema for response_format 'response': In context=('properties', 'c1'), 'required' is required to be supplied and to be an array including every key in properties. Missing 'b'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **if/then/else**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), 'if' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **additionalProperties omitted**: "Invalid schema for response_format 'response': In context=('properties', 'c1'), 'additionalProperties' is required to be supplied and to be false." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **root type array**: "Invalid schema for response_format 'response': schema must be a JSON Schema of 'type: "object"', got 'type: "array"'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **root type string**: "Invalid schema for response_format 'response': schema must be a JSON Schema of 'type: "object"', got 'type: "string"'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **empty schema property {}**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **additionalProperties: true**: "Invalid schema for response_format 'response': In context=('properties', 'c1'), 'additionalProperties' is required to be supplied and to be false." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **root anyOf**: "Invalid schema for response_format 'response': schema must be a JSON Schema of 'type: "object"', got 'type: "None"'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **24 optional properties**: "Invalid schema for response_format 'response': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Missing '<model>'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **25 optional properties**: "Invalid schema for response_format 'response': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Missing '<model>'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **typeless property**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **minProperties/maxProperties**: "Invalid schema for response_format 'response': In context=(), 'minProperties' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **dependentRequired**: "Invalid schema for response_format 'response': In context=(), 'dependentRequired' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **format uri-reference**: "Invalid schema for response_format 'response': In context=('properties', 'c7', 'properties', 'a'), 'uri-reference' is not a valid format." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **$ref with sibling description**: "Invalid schema for response_format 'response': context=('properties', 'a'), $ref cannot have keywords {'description'}." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **contains**: "Invalid schema for response_format 'response': In context=('properties', 'c8', 'properties', 'a'), 'contains' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **enum 1001 values**: "Invalid schema for response_format 'response': Expected at most N enum values in total within a single schema when using structured outputs, but received N. Consider reducing the number of enums, or use 'strict: false' to opt out of structured outputs." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **enum of objects**: "Invalid schema for response_format 'response'. Please ensure it is a valid JSON Schema." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **not**: "Invalid schema for response_format 'response': context=('properties', 'a'), Unsupported keywords ('not',)." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **const**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **anyOf of objects (discriminated)**: "Invalid schema for response_format 'response': In context=('properties', 'c2', 'properties', 'a', 'anyOf', '0', 'properties', 'kind'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **oneOf**: "Invalid schema for response_format 'response': In context=('properties', 'c2', 'properties', 'a'), 'oneOf' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **allOf**: "Invalid schema for response_format 'response': In context=('properties', 'c2', 'properties', 'a'), 'allOf' is not permitted." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **nested 30 deep**: "Invalid schema for response_format 'response': 30 levels of nesting exceeds limit of 10." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **format date-time/uuid/uri**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'c'), 'uri' is not a valid format." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **format regex**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), 'regex' is not a valid format." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **const object**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), schema must have a 'type' key." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **nested additionalProperties omitted**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), 'additionalProperties' is required to be supplied and to be false." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **nested 11 deep**: "Invalid schema for response_format 'response': 11 levels of nesting exceeds limit of 10." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **uniqueItems**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), 'uniqueItems' is not permitted." (4o-mini, 5.4-nano, 5.6-luna, 6-luna, 5-nano, 4.1-mini, o3, 6.2-sol)
- **prefixItems (tuple)**: "Invalid schema for response_format 'response': In context=('properties', 'a'), array schema items is not an object." (4o-mini, 5.4-nano, 5.6-luna, 6-luna, 5-nano, 4.1-mini, o3, 6.2-sol)
- **items array (old tuple)**: "Invalid schema for response_format 'response': [{'type': 'string'}, {'type': 'integer'}] is not of type 'object', 'boolean'." (4o-mini, 5.4-nano, 5.6-luna, 6-luna, 5-nano, 4.1-mini, o3, 6.2-sol)
- **patternProperties**: "Invalid schema for response_format 'response': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Extra required key 'c1' supplied." (4o-mini, 5.4-nano, 5.6-luna, 6-luna, 5-nano, 4.1-mini, o3, 6.2-sol)
- **pattern unicode class**: "Invalid schema for response_format 'response': '^\\p{L}+$' is not a 'regex'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna, 6.2-sol)
- **pattern lookahead**: "Invalid JSON schema: regex lookaround is not supported. Found at $.properties.a.pattern." (5.6-luna, 6-luna, 6.2-sol); "The server had an error while processing your request. Sorry about that!" (5-nano, 4.1-mini, o3)
- **pattern backreference**: "The server had an error while processing your request. Sorry about that!" (6-luna, 5-nano, 4.1-mini, 6.2-sol); "The server is overloaded or not ready yet. Please try again later." (o3)
- **pattern \b**: "The server had an error while processing your request. Sorry about that!" (6-luna, 5-nano, 4.1-mini, 6.2-sol); "The server is overloaded or not ready yet. Please try again later." (o3)

## JSON Schema as tool (measured 2026-11-29)

| | 4o-mini | 4.1-mini | 5-nano | o3 | 5.4-nano | 5.6-luna | 6-luna | 6.2-sol |
|---|---|---|---|---|---|---|---|---|
| optional property | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| allOf with $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| root anyOf | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| root $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via # | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 24 optional properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties omitted | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| definitions + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursion via $defs | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 25 optional properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| propertyNames | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minProperties/maxProperties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| dependentRequired | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties: true | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| $ref with sibling description | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| not | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| $defs + $ref | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 1001 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum of objects | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 |
| 16 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| if/then/else | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 17 union properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 129 tools | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| const | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| empty schema property {} | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| $schema and $id keywords | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 1000 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| typeless property | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf of objects (discriminated) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| oneOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 128 tools | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 30 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| allOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format uri-reference | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format date-time/uuid/uri | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| contains | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format regex | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| const object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| uniqueItems | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| prefixItems (tuple) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| object, all required | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| additionalProperties: schema | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested additionalProperties omitted | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| items array (old tuple) | ✓ | ✓ | ✓ | ✗ 400 | ✓ | ✓ | ✓ | ✓ |
| nested 11 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| patternProperties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern unicode class | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✗ 400 | ✓ |
| empty object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum strings | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum mixed primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 500 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| type array nullable | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| default | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description and title | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| description 10k chars | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| examples | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format email | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern simple | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern lookahead | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern backreference | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern \b | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minLength/maxLength | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minimum/maximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| exclusiveMinimum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| multipleOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array items | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 1 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems 2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| maxItems | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of anyOf | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 10 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 200 properties | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nullable via anyOf null | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format date/time/duration | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| format hostname/ipv4/ipv6 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| minItems/maxItems 2..4 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested 5 deep | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum 250 values | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| integer enum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| number minimum/maximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| exclusiveMaximum | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| pattern anchors + quantifier | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| anyOf with null and object | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| array of arrays | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| boolean schema true | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### Rejections

- **pattern unicode class**: "Invalid schema for function 't22': '^\\p{L}+$' is not a 'regex'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna)
- **enum of objects**: "Invalid schema for function 't8'. Please ensure it is a valid JSON Schema." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna); "Invalid schema for function 't8': At schema path /properties/a, Unexpected constant value: {"k":1}" (6.2-sol)
- **root anyOf**: "Invalid schema for function 't0': schema must be a JSON Schema of 'type: "object"', got 'type: "None"'." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna)
- **129 tools**: "Invalid 'tools': array too long. Expected an array with maximum length 128, but got an array with length 129 instead." (4o-mini, 4.1-mini, 5-nano, o3, 5.4-nano, 5.6-luna, 6-luna)
- **items array (old tuple)**: "Invalid schema for function 't36': [{'type': 'string'}, {'type': 'integer'}] is not of type 'object', 'boolean'." (o3)

## JSON Schema as responses strict tool (measured 2026-11-29)

| | 5.4-nano |
|---|---|
| optional property | ✗ 400 |
| allOf with $ref | ✗ 400 |
| root anyOf | ✗ 400 |
| root $ref | ✓ |
| recursion via # | ✓ |
| 24 optional properties | ✗ 400 |
| additionalProperties omitted | ✗ 400 |
| definitions + $ref | ✓ |
| recursion via $defs | ✓ |
| 25 optional properties | ✗ 400 |
| propertyNames | ✗ 400 |
| minProperties/maxProperties | ✗ 400 |
| dependentRequired | ✗ 400 |
| additionalProperties: true | ✗ 400 |
| $ref with sibling description | ✗ 400 |
| not | ✗ 400 |
| $defs + $ref | ✓ |
| enum 1001 values | ✓ |
| enum of objects | ✗ 400 |
| 16 union properties | ✓ |
| if/then/else | ✗ 400 |
| 17 union properties | ✓ |
| 129 tools | ✓ |
| const | ✗ 400 |
| empty schema property {} | ✗ 400 |
| $schema and $id keywords | ✓ |
| enum 1000 values | ✓ |
| typeless property | ✗ 400 |
| anyOf of objects (discriminated) | ✗ 400 |
| oneOf | ✗ 400 |
| 128 tools | ✓ |
| nested 30 deep | ✗ 400 |
| allOf | ✗ 400 |
| format uri-reference | ✗ 400 |
| format date-time/uuid/uri | ✗ 400 |
| contains | ✗ 400 |
| format regex | ✗ 400 |
| const object | ✗ 400 |
| uniqueItems | ✗ 400 |
| prefixItems (tuple) | ✗ 400 |
| object, all required | ✓ |
| additionalProperties: schema | ✓ |
| nested additionalProperties omitted | ✗ 400 |
| items array (old tuple) | ✗ 400 |
| nested 11 deep | ✗ 400 |
| patternProperties | ✗ 400 |
| pattern unicode class | ✓ |
| empty object | ✓ |
| enum strings | ✓ |
| enum mixed primitives | ✓ |
| enum 500 values | ✓ |
| type array nullable | ✓ |
| anyOf | ✓ |
| default | ✓ |
| description and title | ✓ |
| description 10k chars | ✓ |
| examples | ✓ |
| format email | ✓ |
| pattern simple | ✓ |
| pattern lookahead | ✓ |
| pattern backreference | ✓ |
| pattern \b | ✓ |
| minLength/maxLength | ✓ |
| minimum/maximum | ✓ |
| exclusiveMinimum | ✓ |
| multipleOf | ✓ |
| array items | ✓ |
| minItems 1 | ✓ |
| minItems 2 | ✓ |
| maxItems | ✓ |
| array of anyOf | ✓ |
| nested 10 deep | ✓ |
| 200 properties | ✓ |
| nullable via anyOf null | ✓ |
| format date/time/duration | ✓ |
| format hostname/ipv4/ipv6 | ✓ |
| minItems/maxItems 2..4 | ✓ |
| nested 5 deep | ✓ |
| enum 250 values | ✓ |
| integer enum | ✓ |
| number minimum/maximum | ✓ |
| exclusiveMaximum | ✓ |
| pattern anchors + quantifier | ✓ |
| anyOf with null and object | ✓ |
| array of arrays | ✓ |
| boolean schema true | ✓ |

### Rejections

- **optional property**: "Invalid schema for function 't1': At schema path /, required must include declared property "b"" (5.4-nano)
- **additionalProperties omitted**: "Invalid schema for function 't1': At schema path /, additionalProperties must be false for a strict schema" (5.4-nano)
- **additionalProperties: true**: "Invalid schema for function 't1': At schema path /, additionalProperties must be false for a strict schema" (5.4-nano)
- **enum of objects**: "Invalid schema for function 't5': At schema path /properties/a, Unexpected constant value: {"k":1}" (5.4-nano)
- **propertyNames**: "Invalid schema for function 't0': At schema path /, keyword "propertyNames" is not supported for strict schemas" (5.4-nano)
- **const**: "Invalid schema for function 't6': At schema path /properties/a, schema must specify a type" (5.4-nano)
- **allOf with $ref**: "Invalid schema for function 't0': At schema path /properties/a, allOf is not supported for strict schemas" (5.4-nano)
- **anyOf of objects (discriminated)**: "Invalid schema for function 't8': At schema path /properties/a/anyOf/0/properties/kind, schema must specify a type" (5.4-nano)
- **not**: "Invalid schema for function 't0': Error at #/properties/a: Unsupported keywords ["not"]" (5.4-nano)
- **oneOf**: "Invalid schema for function 't8': At schema path /properties/a, oneOf is not supported for strict schemas" (5.4-nano)
- **if/then/else**: "Invalid schema for function 't0': At schema path /properties/a, keyword "if" is not supported for strict schemas" (5.4-nano)
- **empty schema property {}**: "Invalid schema for function 't0': At schema path /properties/a, schema must specify a type" (5.4-nano)
- **allOf**: "Invalid schema for function 't8': At schema path /properties/a, allOf is not supported for strict schemas" (5.4-nano)
- **typeless property**: "Invalid schema for function 't0': At schema path /properties/a, schema must specify a type" (5.4-nano)
- **format date-time/uuid/uri**: "Invalid schema for function 't13': At schema path /properties/c, format "uri" is not supported for strict schemas" (5.4-nano)
- **format regex**: "Invalid schema for function 't13': At schema path /properties/a, format "regex" is not supported for strict schemas" (5.4-nano)
- **nested 30 deep**: "Invalid schema for function 't1': At schema path /, schema nesting exceeds the limit of 10: 30" (5.4-nano)
- **uniqueItems**: "Invalid schema for function 't25': At schema path /properties/a, keyword "uniqueItems" is not supported for strict schemas" (5.4-nano)
- **format uri-reference**: "Invalid schema for function 't5': At schema path /properties/a, format "uri-reference" is not supported for strict schemas" (5.4-nano)
- **prefixItems (tuple)**: "Invalid schema for function 't25': At schema path /properties/a, array items must be an object schema" (5.4-nano)
- **contains**: "Invalid schema for function 't6': At schema path /properties/a, keyword "contains" is not supported for strict schemas" (5.4-nano)
- **items array (old tuple)**: "Invalid schema for function 't25': [{"type":"string"},{"type":"integer"}] is not of types "boolean", "object"." (5.4-nano)
- **const object**: "Invalid schema for function 't6': At schema path /properties/a, schema must specify a type" (5.4-nano)
- **patternProperties**: "Invalid schema for function 't26': At schema path /, object schema must define properties" (5.4-nano)
- **nested additionalProperties omitted**: "Invalid schema for function 't6': At schema path /properties/a, additionalProperties must be false for a strict schema" (5.4-nano)
- **nested 11 deep**: "Invalid schema for function 't7': At schema path /, schema nesting exceeds the limit of 10: 11" (5.4-nano)
- **root anyOf**: "Invalid schema for function 't0': schema must be a JSON Schema of 'type: "object"', got 'type: "None"'." (5.4-nano)
- **24 optional properties**: "Invalid schema for function 't0': At schema path /, required must include declared property "o0"" (5.4-nano)
- **25 optional properties**: "Invalid schema for function 't0': At schema path /, required must include declared property "o0"" (5.4-nano)
- **minProperties/maxProperties**: "Invalid schema for function 't0': At schema path /, keyword "minProperties" is not supported for strict schemas" (5.4-nano)
- **dependentRequired**: "Invalid schema for function 't0': At schema path /, keyword "dependentRequired" is not supported for strict schemas" (5.4-nano)
- **$ref with sibling description**: "Invalid schema for function 't0': At schema path /properties/a, $ref cannot have sibling keyword "description" in strict schemas" (5.4-nano)

## JSON Schema as responses output (measured 2026-11-29)

| | 5.4-nano |
|---|---|
| optional property | ✗ 400 |
| allOf with $ref | ✗ 400 |
| root anyOf | ✗ 400 |
| root $ref | ✓ |
| recursion via # | ✓ |
| 24 optional properties | ✗ 400 |
| additionalProperties omitted | ✗ 400 |
| definitions + $ref | ✓ |
| recursion via $defs | ✓ |
| 25 optional properties | ✗ 400 |
| propertyNames | ✗ 400 |
| minProperties/maxProperties | ✗ 400 |
| dependentRequired | ✗ 400 |
| additionalProperties: true | ✗ 400 |
| $ref with sibling description | ✗ 400 |
| not | ✗ 400 |
| $defs + $ref | ✓ |
| enum 1001 values | ✓ |
| enum of objects | ✗ 400 |
| 16 union properties | ✓ |
| if/then/else | ✗ 400 |
| 17 union properties | ✓ |
| const | ✗ 400 |
| empty schema property {} | ✗ 400 |
| $schema and $id keywords | ✓ |
| enum 1000 values | ✓ |
| typeless property | ✗ 400 |
| anyOf of objects (discriminated) | ✗ 400 |
| oneOf | ✗ 400 |
| nested 30 deep | ✗ 400 |
| allOf | ✗ 400 |
| format uri-reference | ✗ 400 |
| format date-time/uuid/uri | ✗ 400 |
| root type array | ✗ 400 |
| root type string | ✗ 400 |
| contains | ✗ 400 |
| format regex | ✗ 400 |
| const object | ✗ 400 |
| uniqueItems | ✗ 400 |
| prefixItems (tuple) | ✗ 400 |
| object, all required | ✓ |
| additionalProperties: schema | ✓ |
| nested additionalProperties omitted | ✗ 400 |
| items array (old tuple) | ✗ 400 |
| nested 11 deep | ✗ 400 |
| patternProperties | ✗ 400 |
| pattern unicode class | ✗ 400 |
| empty object | ✓ |
| enum strings | ✓ |
| enum mixed primitives | ✓ |
| enum 500 values | ✓ |
| type array nullable | ✓ |
| anyOf | ✓ |
| default | ✓ |
| description and title | ✓ |
| description 10k chars | ✓ |
| examples | ✓ |
| format email | ✓ |
| pattern simple | ✓ |
| pattern lookahead | ✓ |
| pattern backreference | ✓ |
| pattern \b | ✓ |
| minLength/maxLength | ✓ |
| minimum/maximum | ✓ |
| exclusiveMinimum | ✓ |
| multipleOf | ✓ |
| array items | ✓ |
| minItems 1 | ✓ |
| minItems 2 | ✓ |
| maxItems | ✓ |
| array of anyOf | ✓ |
| nested 10 deep | ✓ |
| 200 properties | ✓ |
| nullable via anyOf null | ✓ |
| format date/time/duration | ✓ |
| format hostname/ipv4/ipv6 | ✓ |
| minItems/maxItems 2..4 | ✓ |
| nested 5 deep | ✓ |
| enum 250 values | ✓ |
| integer enum | ✓ |
| number minimum/maximum | ✓ |
| exclusiveMaximum | ✓ |
| pattern anchors + quantifier | ✓ |
| anyOf with null and object | ✓ |
| array of arrays | ✓ |
| boolean schema true | ✓ |

### Rejections

- **optional property**: "Invalid schema for response_format 'response': In context=('properties', 'c1'), 'required' is required to be supplied and to be an array including every key in properties. Missing 'b'." (5.4-nano)
- **additionalProperties omitted**: "Invalid schema for response_format 'response': In context=('properties', 'c1'), 'additionalProperties' is required to be supplied and to be false." (5.4-nano)
- **allOf with $ref**: "Invalid schema for response_format 'response': In context=('properties', 'a'), 'allOf' is not permitted." (5.4-nano)
- **additionalProperties: true**: "Invalid schema for response_format 'response': In context=('properties', 'c1'), 'additionalProperties' is required to be supplied and to be false." (5.4-nano)
- **propertyNames**: "Invalid schema for response_format 'response': In context=('properties', 'c0'), 'propertyNames' is not permitted." (5.4-nano)
- **if/then/else**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), 'if' is not permitted." (5.4-nano)
- **empty schema property {}**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), schema must have a 'type' key." (5.4-nano)
- **typeless property**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), schema must have a 'type' key." (5.4-nano)
- **format uri-reference**: "Invalid schema for response_format 'response': In context=('properties', 'c7', 'properties', 'a'), 'uri-reference' is not a valid format." (5.4-nano)
- **contains**: "Invalid schema for response_format 'response': In context=('properties', 'c8', 'properties', 'a'), 'contains' is not permitted." (5.4-nano)
- **not**: "Invalid schema for response_format 'response': context=('properties', 'a'), Unsupported keywords ('not',)." (5.4-nano)
- **enum of objects**: "Invalid schema for response_format 'response'. Please ensure it is a valid JSON Schema." (5.4-nano)
- **root type array**: "Invalid schema for response_format 'response': schema must be a JSON Schema of 'type: "object"', got 'type: "array"'." (5.4-nano)
- **root type string**: "Invalid schema for response_format 'response': schema must be a JSON Schema of 'type: "object"', got 'type: "string"'." (5.4-nano)
- **root anyOf**: "Invalid schema for response_format 'response': schema must be a JSON Schema of 'type: "object"', got 'type: "None"'." (5.4-nano)
- **24 optional properties**: "Invalid schema for response_format 'response': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Missing '<model>'." (5.4-nano)
- **25 optional properties**: "Invalid schema for response_format 'response': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Missing '<model>'." (5.4-nano)
- **const**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), schema must have a 'type' key." (5.4-nano)
- **nested 30 deep**: "Invalid schema for response_format 'response': 30 levels of nesting exceeds limit of 10." (5.4-nano)
- **anyOf of objects (discriminated)**: "Invalid schema for response_format 'response': In context=('properties', 'c2', 'properties', 'a', 'anyOf', '0', 'properties', 'kind'), schema must have a 'type' key." (5.4-nano)
- **oneOf**: "Invalid schema for response_format 'response': In context=('properties', 'c2', 'properties', 'a'), 'oneOf' is not permitted." (5.4-nano)
- **allOf**: "Invalid schema for response_format 'response': In context=('properties', 'c2', 'properties', 'a'), 'allOf' is not permitted." (5.4-nano)
- **minProperties/maxProperties**: "Invalid schema for response_format 'response': In context=(), 'minProperties' is not permitted." (5.4-nano)
- **dependentRequired**: "Invalid schema for response_format 'response': In context=(), 'dependentRequired' is not permitted." (5.4-nano)
- **$ref with sibling description**: "Invalid schema for response_format 'response': context=('properties', 'a'), $ref cannot have keywords {'description'}." (5.4-nano)
- **format date-time/uuid/uri**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'c'), 'uri' is not a valid format." (5.4-nano)
- **format regex**: "Invalid schema for response_format 'response': In context=('properties', 'c1', 'properties', 'a'), 'regex' is not a valid format." (5.4-nano)
- **const object**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), schema must have a 'type' key." (5.4-nano)
- **nested additionalProperties omitted**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), 'additionalProperties' is required to be supplied and to be false." (5.4-nano)
- **uniqueItems**: "Invalid schema for response_format 'response': In context=('properties', 'c0', 'properties', 'a'), 'uniqueItems' is not permitted." (5.4-nano)
- **prefixItems (tuple)**: "Invalid schema for response_format 'response': In context=('properties', 'a'), array schema items is not an object." (5.4-nano)
- **items array (old tuple)**: "Invalid schema for response_format 'response': [{'type': 'string'}, {'type': 'integer'}] is not of type 'object', 'boolean'." (5.4-nano)
- **patternProperties**: "Invalid schema for response_format 'response': In context=(), 'required' is required to be supplied and to be an array including every key in properties. Extra required key 'c1' supplied." (5.4-nano)
- **nested 11 deep**: "Invalid schema for response_format 'response': 11 levels of nesting exceeds limit of 10." (5.4-nano)
- **pattern unicode class**: "Invalid schema for response_format 'response': '^\\p{L}+$' is not a 'regex'." (5.4-nano)

## Strict schema size limits (measured 2026-11-29, `live-matrix.ts limits`)

The largest n accepted (binary search, one schema per request; `≥` the top of the range searched), and the errors past it.

| | 5.4-nano | 4o-mini | 5.6-luna | 6-luna |
|---|---|---|---|---|
| strict tool: properties (flat, required strings) | 5000 | 5000 | 5000 | 2949 |
| strict tool: properties (100 objects of n strings) | 49 | 49 | 49 | 33 |
| strict tool: nesting depth (objects) | 10 | 10 | 10 | 10 |
| strict tool: nesting depth (arrays of objects) | 10 | 10 | 10 | 10 |
| strict tool: one enum of n values | 1000 | 1000 | 1000 | 1000 |
| strict tool: enum values over n properties of 10 | 100 | 100 | 100 | 100 |
| strict tool: chars of a 251-value enum (n per value) | ≥ 200 | ≥ 200 | ≥ 200 | ≥ 200 |
| strict tool: chars of a 250-value enum (n per value) | 479 | 479 | 479 | 479 |
| strict tool: chars of property names (n names of 100 chars) | 1200 | 1200 | 1200 | 1200 |
| strict tool: union properties (anyOf string|integer) | 5000 | 5000 | 5000 | 2083 |
| output: properties (flat, required strings) | 5000 | 5000 | 5000 | 5000 |
| output: properties (100 objects of n strings) | 49 | 49 | 49 | 49 |
| output: nesting depth (objects) | 10 | 10 | 10 | 10 |
| output: nesting depth (arrays of objects) | 10 | 10 | 10 | 10 |
| output: one enum of n values | 1000 | 1000 | 1000 | 1000 |
| output: enum values over n properties of 10 | 100 | 100 | 100 | 100 |
| output: chars of a 251-value enum (n per value) | ≥ 200 | ≥ 200 | ≥ 200 | ≥ 200 |
| output: chars of a 250-value enum (n per value) | 479 | 479 | 479 | 479 |
| output: chars of property names (n names of 100 chars) | 1200 | 1200 | 1200 | 1200 |
| output: union properties (anyOf string|integer) | 5000 | 5000 | 5000 | 3963 |
| request: strict tools of 1000 properties | ≥ 12 | ≥ 12 | ≥ 12 | 5 |
| request: strict tools of 1000 properties beside a 3000-property output | ≥ 12 | ≥ 12 | ≥ 12 | ≥ 12 |
| request: strict tools (1 property each) | 128 | 128 | 128 | 128 |

- "N Invalid schema for function 't0': N parameters exceeds limit of N."
- "N Invalid schema for function 't0': N levels of nesting exceeds limit of N."
- "N Invalid schema for function 't0': Expected at most N enum values in total within a single schema when using structured outputs, but received N. Consider reducing the number of enums, or use 'strict: false' to opt out of structured outputs."
- "N Invalid schema for function 't0': Maximum schema size exceeded. Expected the total schema size (including property names, definition names, enum values, and const values) to be less than N characters, but your schema has more than N characters. Consider reducing the length or count of string literals in your schema, or use strict: false to opt out of structured outputs."
- "N Invalid schema for response_format 'response': N parameters exceeds limit of N."
- "N Invalid schema for response_format 'response': N levels of nesting exceeds limit of N."
- "N Invalid schema for response_format 'response': Expected at most N enum values in total within a single schema when using structured outputs, but received N. Consider reducing the number of enums, or use 'strict: false' to opt out of structured outputs."
- "N Invalid schema for response_format 'response': Maximum schema size exceeded. Expected the total schema size (including property names, definition names, enum values, and const values) to be less than N characters, but your schema has more than N characters. Consider reducing the length or count of string literals in your schema, or use strict: false to opt out of structured outputs."
- "N The server had an error while processing your request. Sorry about that!"
- "N Invalid 'tools': array too long. Expected an array with maximum length N, but got an array with length N instead."

## @aeye/schema cases as strict tool (measured 2026-11-29)

✓ decoded and valid; `s` sent strict (tools) or as strict structured output (output), `n` structured but not strict, `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.

| | 4o-mini | 4.1-mini | 5-nano | o3 | 5.4-nano | 5.4-nano@responses | 5.6-luna | 6-luna | 6.2-sol |
|---|---|---|---|---|---|---|---|---|---|
| primitives | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| literals | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nullable and optional | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| union | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| discriminated union | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nested objects | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| arrays | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| tuple | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| record | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum-keyed record | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| record of objects | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| recursive | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| refs reused | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| recursive expression union | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| deep nesting (8) | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| long descriptions | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| constraints | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| formats | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| defaults | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| array of unions | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| tuple of objects | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| nullable union of objects | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| empty object | ✓ s | ✓ s | ✓ s | – | ✓ s | – | ✓ s | ✓ s | ✓ s |
| any and unknown | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| intersection | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum of 300 | ✓ s | ✓ s | ✓ s | – | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| 200 properties | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| 60 optional properties | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| deep nesting (12) | ✗ s decode | ✓ s | ✗ s decode | ✓ s | ✗ s decode | ✗ s decode | ✗ s decode | ✓ s | ✓ s |

### Problems

- 4o-mini / deep nesting (12): {"ok":false,"tool":"case_0_deep_nesting_12_","issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not valid JSON text: Unexpected non-whitespace character after JSON at 
- 5-nano / deep nesting (12): {"ok":false,"tool":"case_0_deep_nesting_12_","issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not valid JSON text: Unexpected non-whitespace character after JSON at 
- 5.4-nano / deep nesting (12): {"ok":false,"tool":"case_0_deep_nesting_12_","issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not valid JSON text: Unexpected token ':', \":{\" is not valid JSON"}],
- 5.4-nano@responses / deep nesting (12): {"ok":false,"tool":"case_0_deep_nesting_12_","issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not valid JSON text: Unexpected token 'd', \"done\" is not valid JSON"}
- 5.6-luna / deep nesting (12): {"ok":false,"tool":"case_0_deep_nesting_12_","issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not valid JSON text: Unexpected token 'e', \"example\" is not valid JSO

## @aeye/schema cases as tool (measured 2026-11-29)

✓ decoded and valid; `s` sent strict (tools) or as strict structured output (output), `n` structured but not strict, `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.

| | 4o-mini | 4.1-mini | 5-nano | o3 | 5.4-nano | 5.4-nano@responses | 5.6-luna | 6-luna | 6.2-sol |
|---|---|---|---|---|---|---|---|---|---|
| primitives | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| literals | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| nullable and optional | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| union | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| discriminated union | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| nested objects | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| arrays | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| tuple | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| record | ✗ decode | ✗ decode | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum-keyed record | ✗ decode | ✗ decode | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| record of objects | ✗ decode | ✗ decode | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursive | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| refs reused | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| recursive expression union | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| deep nesting (8) | ✓ | ✓ | ✓ | – | ✓ | ✗ decode | ✓ | ✓ | ✓ |
| long descriptions | ✓ | ✓ | ✓ | – | – | – | ✓ | ✓ | ✓ |
| constraints | ✓ | ✓ | ✓ | – | – | – | ✗ decode | ✓ | ✓ |
| formats | ✓ | ✓ | ✓ | – | – | – | ✓ | ✓ | ✓ |
| defaults | ✓ | ✓ | ✓ | – | – | – | ✓ | ✓ | ✓ |
| array of unions | ✓ | ✓ | ✓ | – | – | – | ✓ | ✓ | ✓ |
| tuple of objects | ✓ | ✓ | ✓ | – | – | – | ✓ | ✓ | ✓ |
| nullable union of objects | ✓ | ✓ | ✓ | – | – | – | ✓ | ✓ | ✓ |
| empty object | ✓ | ✓ | ✓ | – | – | – | ✓ | ✓ | ✓ |
| any and unknown | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| intersection | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| enum of 300 | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ |
| 200 properties |  |  |  |  |  |  |  |  |  |
| 60 optional properties |  |  |  |  |  |  |  |  |  |
| deep nesting (12) |  |  |  |  |  |  |  |  |  |

### Problems

- 4o-mini / record: {"ok":false,"tool":"case_9_record","issues":[{"path":["value"],"codePath":["value"],"message":"Required."}],"message":"1 problem in the arguments of case_9_record:\n\n- at value: Required."}
- 4o-mini / enum-keyed record: {"ok":false,"tool":"case_10_enum_keyed_record","issues":[{"path":["value","red"],"codePath":["value","red"],"message":"Expected one of: a, b."},{"path":["value","green"],"codePath":["value","green"],"message":"Expected one of: a, b."}],"message":"2 problems in the arguments of case_10_enum_keyed_rec
- 4o-mini / record of objects: {"ok":false,"tool":"case_11_record_of_objects","issues":[{"path":["value","object1","qty"],"codePath":["value","object1","qty"],"message":"Required."},{"path":["value","object2","qty"],"codePath":["value","object2","qty"],"message":"Required."}],"message":"2 problems in the arguments of case_11_reco
- 4.1-mini / record: {"ok":false,"tool":"case_9_record","issues":[{"path":["value","key1"],"codePath":["value","key1"],"message":"Expected a number, got string."}],"message":"1 problem in the arguments of case_9_record:\n\n{\n  \"value\": {\n    \"key1\": \"value1\",\n            ^^^^^^^^ value.key1: Expected a number, 
- 4.1-mini / enum-keyed record: {"ok":false,"tool":"case_10_enum_keyed_record","issues":[{"path":["value","red"],"codePath":["value","red"],"message":"Expected one of: a, b."},{"path":["value","green"],"codePath":["value","green"],"message":"Expected one of: a, b."},{"path":["value","blue"],"codePath":["value","blue"],"message":"E
- 4.1-mini / record of objects: {"ok":false,"tool":"case_11_record_of_objects","issues":[{"path":["value","obj1","qty"],"codePath":["value","obj1","qty"],"message":"Required."},{"path":["value","obj2","qty"],"codePath":["value","obj2","qty"],"message":"Required."}],"message":"2 problems in the arguments of case_11_record_of_object
- 5.4-nano@responses / deep nesting (8): {"ok":false,"tool":"case_3_deep_nesting_8_","issues":[{"path":["next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next"],"message":"Expected a string, got an object."}],"message":"1 problem in the arguments of case_3_deep_nesting_8_
- 5.6-luna / constraints: {"ok":false,"tool":"case_5_constraints","issues":[{"path":["code"],"codePath":["code"],"message":"Must match /^[A-Z]+$/."}],"message":"1 problem in the arguments of case_5_constraints:\n\n{\n  \"code\": \"ABC123\",\n          ^^^^^^^^ code: Must match /^[A-Z]+$/.\n  \"email\": \"user@example.com\",\

## @aeye/schema cases as output (measured 2026-11-29)

✓ decoded and valid; `s` sent strict (tools) or as strict structured output (output), `n` structured but not strict, `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.

| | 4o-mini | 4.1-mini | 5-nano | o3 | 5.4-nano | 5.4-nano@responses | 5.6-luna | 6-luna | 6.2-sol |
|---|---|---|---|---|---|---|---|---|---|
| primitives | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| literals | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nullable and optional | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| union | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| discriminated union | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nested objects | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| arrays | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| tuple | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| record | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum-keyed record | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| record of objects | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| recursive | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| refs reused | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| recursive expression union | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| deep nesting (8) | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| long descriptions | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| constraints | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| formats | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| defaults | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| array of unions | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| tuple of objects | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| nullable union of objects | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| empty object | ✓ s | ✓ s | ✗ s decode | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| any and unknown | ✓ s | ✓ s | ✗ s decode | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| intersection | ✓ s | ✓ s | ✗ s decode | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| enum of 300 | ✓ s | ✓ s | ✗ s decode | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| 200 properties | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| 60 optional properties | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s | ✓ s |
| deep nesting (12) | ✗ s decode | ✓ s | ✗ s decode | ✗ s decode | ✗ s decode | ✗ s decode | ✗ s decode | ✗ s decode | ✗ s decode |

### Problems

- 4o-mini / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not  | content: {"level":1,"next":{"level":2,"next":{"level":3,"next":{"level":4,"next":{"level":5,"next":{"level":6,"next":{"level":7,"
- 5-nano / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not  | content: {"level":7,"next":{"level":4,"next": 
 		{"level":2,"next": 
 			{"level":1,"next": 	{"level":0,"next": 
 					{"level":
- 5-nano / empty object: stop: {"ok":false,"issues":[{"path":["case_1","meta"],"codePath":["case_1","meta"],"message":"Not valid JSON text: Unexpected token 'S', \"Sample out\"... is not valid JSON"},{"path":["case_1","extra"],"cod | content: {"case_0":{},"case_1":{"meta":"Sample output: job_id=78910; status=complete; processed_records=152","extra":"It represen
- 5-nano / any and unknown: stop: {"ok":false,"issues":[{"path":["case_1","meta"],"codePath":["case_1","meta"],"message":"Not valid JSON text: Unexpected token 'S', \"Sample out\"... is not valid JSON"},{"path":["case_1","extra"],"cod | content: {"case_0":{},"case_1":{"meta":"Sample output: job_id=78910; status=complete; processed_records=152","extra":"It represen
- 5-nano / intersection: stop: {"ok":false,"issues":[{"path":["case_1","meta"],"codePath":["case_1","meta"],"message":"Not valid JSON text: Unexpected token 'S', \"Sample out\"... is not valid JSON"},{"path":["case_1","extra"],"cod | content: {"case_0":{},"case_1":{"meta":"Sample output: job_id=78910; status=complete; processed_records=152","extra":"It represen
- 5-nano / enum of 300: stop: {"ok":false,"issues":[{"path":["case_1","meta"],"codePath":["case_1","meta"],"message":"Not valid JSON text: Unexpected token 'S', \"Sample out\"... is not valid JSON"},{"path":["case_1","extra"],"cod | content: {"case_0":{},"case_1":{"meta":"Sample output: job_id=78910; status=complete; processed_records=152","extra":"It represen
- o3 / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not  | content: {"level":1,"next":{"level":2,"next":{"level":3,"next":{"level":4,"next":{"level":5,"next":{"level":6,"next":{"level":7,"
- 5.4-nano / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next","(json)","next"],"codePath":["next","next","next","next","next","next","next","next","next","next", | content: {"level":1,"next":{"level":2,"next":{"level":3,"next":{"level":4,"next":{"level":5,"next":{"level":6,"next":{"level":7,"
- 5.4-nano@responses / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not  | content: {"level":1,"next":{"level":2,"next":{"level":3,"next":{"level":4,"next":{"level":5,"next":{"level":6,"next":{"level":7,"
- 5.6-luna / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not  | content: {"level":1,"next":{"level":2,"next":{"level":3,"next":{"level":4,"next":{"level":5,"next":{"level":6,"next":{"level":7,"
- 6-luna / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next"],"codePath":["next","next","next","next","next","next","next","next","next","next"],"message":"Not  | content: {"level":1,"next":{"level":2,"next":{"level":3,"next":{"level":4,"next":{"level":5,"next":{"level":6,"next":{"level":7,"
- 6.2-sol / deep nesting (12): stop: {"ok":false,"issues":[{"path":["next","next","next","next","next","next","next","next","next","next","(json)","next"],"codePath":["next","next","next","next","next","next","next","next","next","next", | content: {
  "level": 1,
  "next": {
    "level": 2,
    "next": {
      "level": 3,
      "next": {
        "level": 4,
        

## Features (measured 2026-11-29)

| Model | Feature | Result |
|---|---|---|
| gpt-4.1 | wire: every optional setting + reason none | ✓ |
| gpt-4.1 | wire: every optional setting + reason low | ✓ |
| gpt-4.1 | wire: every optional setting | ✓ |
| chat-latest | wire: every optional setting | ✓ |
| chat-latest | wire: every optional setting + reason low | ✓ |
| chat-latest | wire: every optional setting + reason none | ✓ |
| chat-latest | wire: strict output + strict tool + cache breakpoint | ✓ |
| chat-latest | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-4.1-mini | wire: every optional setting | ✓ |
| gpt-4.1 | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-4.1-mini | wire: every optional setting + reason low | ✓ |
| gpt-4.1 | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-4.1-mini | wire: every optional setting + reason none | ✓ |
| gpt-4o | wire: every optional setting | ✓ |
| gpt-4.1-mini | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-4o | wire: every optional setting + reason low | ✓ |
| gpt-4o | wire: every optional setting + reason none | ✓ |
| gpt-4.1-mini | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-4o | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-4o-mini | wire: every optional setting | ✓ |
| gpt-4o | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-4o-mini | wire: every optional setting + reason low | ✓ |
| gpt-4o-mini | wire: every optional setting + reason none | ✓ |
| gpt-4o-mini | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-4o-mini | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5 | wire: every optional setting | ✓ |
| gpt-5 | wire: every optional setting + reason none | ✓ |
| gpt-5 | wire: every optional setting + reason low | ✓ |
| gpt-5-mini | wire: every optional setting | ✓ |
| gpt-5-mini | wire: every optional setting + reason low | ✓ |
| gpt-5-mini | wire: every optional setting + reason none | ✓ |
| gpt-5-nano | wire: every optional setting + reason low | ✓ |
| gpt-5-nano | wire: every optional setting + reason none | ✓ |
| gpt-5-nano | wire: every optional setting | ✓ |
| gpt-5-mini | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5-mini | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5-nano | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5 | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5 | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.1 | wire: every optional setting | ✓ |
| gpt-5.1 | wire: every optional setting + reason low | ✓ |
| gpt-5.1 | wire: every optional setting + reason none | ✓ |
| gpt-5-nano | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.1 | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.1 | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.2 | wire: every optional setting + reason low | ✓ |
| gpt-5.2 | wire: every optional setting | ✓ |
| gpt-5.2 | wire: every optional setting + reason none | ✓ |
| gpt-5.2 | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.2 | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5-pro | wire: every optional setting | ✓ |
| gpt-5-pro | wire: every optional setting + reason low | ✓ |
| gpt-5.2-pro | wire: every optional setting | ✓ |
| gpt-5.2-pro | wire: every optional setting + reason low | ✓ |
| gpt-5.3-codex | wire: every optional setting | ✓ |
| gpt-5.3-codex | wire: every optional setting + reason low | ✓ |
| gpt-5.2-pro | wire: every optional setting + reason none | ✓ |
| gpt-5.3-codex | wire: every optional setting + reason none | ✓ |
| gpt-5-pro | wire: every optional setting + reason none | ✓ |
| gpt-5.3-codex | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.4 | wire: every optional setting + reason low | ✓ |
| gpt-5.4 | wire: every optional setting | ✓ |
| gpt-5.3-codex | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.4 | wire: every optional setting + reason none | ✓ |
| gpt-5.4-mini | wire: every optional setting | ✓ |
| gpt-5.4 | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.4-mini | wire: every optional setting + reason low | ✓ |
| gpt-5.4-mini | wire: every optional setting + reason none | ✓ |
| gpt-5.4-nano | wire: every optional setting | ✓ |
| gpt-5.4-mini | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.4-nano | wire: every optional setting + reason none | ✓ |
| gpt-5.4 | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.4-nano | wire: every optional setting + reason low | ✓ |
| gpt-5.4-nano | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.4-nano | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.2-pro | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.4-mini | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.2-pro | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.5 | wire: every optional setting | ✓ |
| gpt-5.5 | wire: every optional setting + reason low | ✓ |
| gpt-5.5 | wire: every optional setting + reason none | ✓ |
| gpt-5.5 | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.4-pro | wire: every optional setting | ✓ |
| gpt-5.5 | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.4-pro | wire: every optional setting + reason none | ✓ |
| gpt-5.5-pro | wire: every optional setting + reason none | ✓ |
| gpt-5.5-pro | wire: every optional setting + reason low | ✓ |
| gpt-5.4-pro | wire: every optional setting + reason low | ✓ |
| gpt-5.5-pro | wire: every optional setting | ✓ |
| gpt-5-pro | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.6-luna | wire: every optional setting | ✓ |
| gpt-5.6-luna | wire: every optional setting + reason low | ✓ |
| gpt-5.6-luna | wire: every optional setting + reason none | ✓ |
| gpt-5.6-luna | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.6-luna | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.6-sol | wire: every optional setting | ✓ |
| gpt-5.6-sol | wire: every optional setting + reason low | ✓ |
| gpt-5.6-sol | wire: every optional setting + reason none | ✓ |
| gpt-5.6-sol | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.6-sol | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-5.6-terra | wire: every optional setting | ✓ |
| gpt-5.6-terra | wire: every optional setting + reason low | ✓ |
| gpt-5.6-terra | wire: every optional setting + reason none | ✓ |
| gpt-5.6-terra | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-5.6-terra | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6-astra | wire: every optional setting | ✓ |
| gpt-5-pro | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6-astra | wire: every optional setting + reason low | ✓ |
| gpt-6-luna | wire: every optional setting | ✓ |
| gpt-6-astra | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6-astra | wire: every optional setting + reason none | ✓ |
| gpt-5.5-pro | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6-luna | wire: every optional setting + reason low | ✓ |
| gpt-6-luna | wire: every optional setting + reason none | ✓ |
| gpt-5.5-pro | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6-astra | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6-luna | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6-sol | wire: every optional setting | ✓ |
| gpt-6-luna | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6-sol | wire: every optional setting + reason low | ✓ |
| gpt-6-sol | wire: every optional setting + reason none | ✓ |
| gpt-6-sol | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6.1-sol | wire: every optional setting + reason low | ✓ |
| gpt-6-sol | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6.1-sol | wire: every optional setting | ✓ |
| gpt-6.1-sol | wire: every optional setting + reason none | ✓ |
| gpt-5.4-pro | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6.1-terra | wire: every optional setting + reason low | ✓ |
| gpt-6.1-sol | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6.1-terra | wire: every optional setting | ✓ |
| gpt-6.1-sol | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6.1-terra | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6.1-terra | wire: every optional setting + reason none | ✓ |
| gpt-6.2-sol | wire: every optional setting | ✓ |
| gpt-6.1-terra | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-6.2-astra | wire: every optional setting | ✓ |
| gpt-6.2-astra | wire: every optional setting + reason low | ✓ |
| gpt-6.2-astra | wire: every optional setting + reason none | ✓ |
| gpt-6.2-sol | wire: every optional setting + reason low | ✓ |
| gpt-6.2-sol | wire: every optional setting + reason none | ✓ |
| gpt-6.2-astra | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6.2-sol | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-6.2-sol | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-audio | wire: every optional setting + reason low | ✓ |
| gpt-audio | wire: every optional setting | ✓ |
| gpt-6.2-astra | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-audio | wire: every optional setting + reason none | ✓ |
| gpt-audio | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-audio-1.5 | wire: every optional setting + reason low | ✓ |
| gpt-audio-1.5 | wire: every optional setting | ✓ |
| gpt-audio | wire: strict output + strict tool + cache breakpoint | ✓ |
| gpt-audio-1.5 | wire: every optional setting + reason none | ✓ |
| gpt-audio-1.5 | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-audio-1.5 | wire: strict output + strict tool + cache breakpoint | ✓ |
| o3 | wire: every optional setting | ✓ |
| o3 | wire: every optional setting + reason low | ✓ |
| gpt-5.4-pro | wire: tools + reason high + summary (Responses) | ✓ |
| o3 | wire: every optional setting + reason none | ✓ |
| gpt-audio-mini | wire: every optional setting | ✓ |
| gpt-audio-mini | wire: every optional setting + reason none | ✓ |
| gpt-audio-mini | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-audio-mini | wire: every optional setting + reason low | ✓ |
| gpt-audio-mini | wire: strict output + strict tool + cache breakpoint | ✓ |
| o3 | wire: tools + reason high + summary (Responses) | ✓ |
| o3 | wire: strict output + strict tool + cache breakpoint | ✓ |
| o3-pro | wire: every optional setting | ✓ |
| o3-pro | wire: every optional setting + reason low | ✓ |
| o3-pro | wire: every optional setting + reason none | ✓ |
| o3-pro | wire: strict output + strict tool + cache breakpoint | ✓ |
| o3-pro | wire: tools + reason high + summary (Responses) | ✓ |
| gpt-4.1-mini | stream: vision + strict tool, then the tool result | ✓ |
| gpt-5.4-nano | stream: vision + strict tool, then the tool result | ✓ |
| gpt-6-luna | stream: vision + strict tool, then the tool result | ✓ |
| gpt-4o-mini | stream: vision + strict tool, then the tool result | ✓ |
| gpt-5.6-luna | stream: vision + strict tool, then the tool result | ✓ |
| gpt-4.1-mini | PDF file + strict structured output | ✓ |
| gpt-4o-mini | PDF file + strict structured output | ✓ |
| gpt-6-luna | Responses stream: reasoning summary + tool, then the result with reasoning replayed (encrypted) | ✓ |
| gpt-5-mini | stream: vision + strict tool, then the tool result | ✓ |
| gpt-4.1-mini | parallel tool calls, then one at a time | ✓ |
| gpt-5.4-nano | Responses stream: reasoning summary + tool, then the result with reasoning replayed (encrypted) | ✓ |
| gpt-5.4-nano | PDF file + strict structured output | ✓ |
| gpt-4.1-mini | moderated chat + logprobs + seed + flex tier where taken | ✓ |
| gpt-4o-mini | parallel tool calls, then one at a time | ✓ |
| gpt-4.1-mini | abort a stream mid-way | ✓ |
| gpt-4o-mini | moderated chat + logprobs + seed + flex tier where taken | ✓ |
| gpt-6-luna | PDF file + strict structured output | ✓ |
| gpt-4o-mini | abort a stream mid-way | ✓ |
| gpt-5.4-nano | parallel tool calls, then one at a time | ✓ |
| gpt-5.6-luna | Responses stream: reasoning summary + tool, then the result with reasoning replayed (encrypted) | ✓ |
| gpt-5.6-luna | PDF file + strict structured output | ✓ |
| gpt-6-luna | parallel tool calls, then one at a time | ✓ |
| gpt-5-mini | Responses stream: reasoning summary + tool, then the result with reasoning replayed (encrypted) | ✓ |
| gpt-5.6-luna | parallel tool calls, then one at a time | ✓ |
| gpt-6-luna | moderated chat + logprobs + seed + flex tier where taken | ✓ |
| gpt-5.4-nano | moderated chat + logprobs + seed + flex tier where taken | ✓ |
| gpt-6-luna | abort a stream mid-way | ✓ |
| gpt-5.6-luna | moderated chat + logprobs + seed + flex tier where taken | ✓ |
| gpt-5.4-nano | abort a stream mid-way | ✓ |
| gpt-5.6-luna | abort a stream mid-way | ✓ |
| gpt-5-mini | PDF file + strict structured output | ✓ |
| gpt-5-mini | parallel tool calls, then one at a time | ✓ |
| gpt-5-mini | moderated chat + logprobs + seed + flex tier where taken | ✓ |
| gpt-5-mini | abort a stream mid-way | ✓ |
| - | listModels | ✓ |
| - | checkHealth | ✓ |
| nope-9 | unknown model is an error, not retried | ✓ |
| gpt-4o-mini | context window overflow ends as length | ✓ |
| gpt-5.4-nano | prompt caching: cacheKey + breakpoint, second call reads the cache | ✓ |
| gpt-5.4-nano | hosted web search: citations and search count | ✓ |
| gpt-5.4-nano | hosted code interpreter | ✓ |
| gpt-5.4-nano | free-text (custom) tool with a regex grammar | ✓ |
| gpt-5.4-nano | deferred tools through hosted tool search | ✓ |
| gpt-5.4-nano | serviceTier flex runs on flex | ✓ |
| gpt-audio-mini | audio output (wav) and an audio question | ✓ |
| gpt-6-luna | decisions: predicate, choice and score | ✓ |
| gpt-5.4-nano | analyzeImage | ✓ |
| gpt-5.4-nano | batch: submit, poll, results in order | ✓ |
| text-embedding-3-small | embed two texts at 256 dimensions where taken | ✓ |
| text-embedding-3-large | embed two texts at 256 dimensions where taken | ✓ |
| text-embedding-ada-002 | embed two texts at 256 dimensions where taken | ✓ |
| tts-1 | speech with instructions where taken (wav) | ✓ |
| gpt-4o-mini-tts | speech with instructions where taken (wav) | ✓ |
| whisper-1 | transcribe (verbose_json) with a prompt, and stream where taken | ✓ |
| gpt-4o-mini-transcribe | transcribe (json) with a prompt, and stream where taken | ✓ |
| gpt-4o-transcribe-diarize | transcribe (diarized_json) with a prompt, and stream where taken | ✓ |
| gpt-transcribe | transcribe (json) with a prompt, and stream where taken | ✓ |
| gpt-image-1-mini | generate (low, webp) then stream partials then edit | ✓ |

## Spend

- 2026-11-29T18:33 params: 94 metered calls, $0.0025
- 2026-11-29T18:40 params: 1361 metered calls, $0.5456
- 2026-11-29T18:42 media: 125 metered calls, $0.8665
- 2026-11-29T18:48 params: 1437 metered calls, $0.6955
- 2026-11-29T18:49 dialect: 154 metered calls, $0.0339
- 2026-11-29T18:56 dialect: 226 metered calls, $0.1433
- 2026-11-29T18:59 dialect: 71 metered calls, $0.1096
- 2026-11-29T19:02 schemas: 180 metered calls, $0.3098
- 2026-11-29T19:05 dialect: 188 metered calls, $0.1342
- 2026-11-29T19:05 features: 206 metered calls, $0.3183
- 2026-11-29T19:11 params: 42 metered calls, $0.0934
- 2026-11-29T19:15 features: 239 metered calls, $0.3849
- 2026-11-29T19:18 features: 12 metered calls, $0.026
- 2026-11-29T19:20 limits: 1 metered calls, $0.0004
- 2026-11-29T19:20 limits (live-limits.ts on gpt-4o-mini, gpt-5.4-nano, gpt-5.6-luna, gpt-6-luna; its calls were not metered into the ledger, estimated from schema sizes at list prices): 0 metered calls, $1

Total: **$4.6639** (from usage, at list prices; image, speech and transcription estimated).
