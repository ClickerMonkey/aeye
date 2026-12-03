# Measured Gemini API support

The results don't stay here: `npm run matrix` ends with `npm run models:measured -w @aeye/models -- google`, which reads the newest `gemini-<date>.json` (`packages/models/scripts/measured/google.ts`) and writes what each model accepted or refused into the `measured` block of `packages/models/overrides/google.ts`, then regenerates `@aeye/models`' `googleModels`. That data is what the provider reads; it keeps no model rules of its own. To measure a new model: `npm run models:refresh -- --sources=google` (so the catalog has it), then `npm run matrix -w @aeye/google -- --models=<id>`.

`gemini-<date>.json` holds every probe of a run of `npm run matrix` (the raw API answers, including each refusal's message), and `gemini-<date>.md` is its tables (`npm run matrix:report`). Rerun both after model launches; a run over `--models=` adds to the day's file.

## What 2026-11-29 showed

Models: every model models.list returned that serves `generateContent` (chat), plus image, TTS and embedding models in the `media` phase. Gemini 2.5 Flash, Flash-Lite and Pro answer 404 to new keys ("no longer available to new users"), and `gemini-2.5-computer-use-preview-10-2025` only answers with the Computer Use tool, so they couldn't be probed.

Parameters:

- `presencePenalty`, `frequencyPenalty`, `responseLogprobs`/`logprobs` and `candidateCount` are refused with 400 by every Gemini 3 and 4 model and by Gemma 4 ("Penalty is not enabled for this model", "Logprobs is not enabled", "Multiple candidates is not enabled"). `@aeye/models`' `googleModels` lists penalties (in `supportedParameters`) only for Gemini 2.x Flash.
- `temperature`, `topP`, `topK`, `seed`, `stopSequences`, `maxOutputTokens`, JSON MIME type, `mediaResolution`, per-part media resolution, `safetySettings`, `includeThoughts` and `serviceTier: flex` are accepted everywhere they were tried. The reference says temperature, topP and topK are "silently ignored on Gemini 3.6 Flash and newer models" (https://aistudio.google.com/api-reference/generate-content), and the 3.6 / 3.5 Flash-Lite and Gemini 4 migration guides say to remove them (https://aistudio.google.com/docs/whats-new-gemini-3.6, /docs/whats-new-gemini-4-neon), so those models' `supportedParameters` leave them out and the ai layer doesn't send them.
- Gemini 3.1 Pro answered 503 ("high demand") for part of the day, so its parameters were measured again once it recovered; a lasting 503 is now bisected like a 400.

Thinking (https://aistudio.google.com/docs/thinking):

- Levels refused: `MINIMAL` on Gemini 3.8 Flash, `gemini-flash-latest`, Gemini 3.1 Pro and all of Gemini 4; `XHIGH` everywhere but Gemini 4 Neon and Hydrogen. Gemma 4 takes `MINIMAL` and `HIGH`.
- `thinkingBudget: 0` is refused by Gemini 3.5 Flash-Lite, `gemini-flash-lite-latest` and Gemini 3.1 Pro, and accepted by the other Gemini 3 and 4 models; budgets of 1024 and -1 are accepted everywhere. The provider sends levels to Gemini 3 and 4 and budgets only to Gemini 2.5.

Function calling: `AUTO`, `ANY` with `allowedFunctionNames`, `VALIDATED` and `NONE` are accepted by every model, and so is combining function declarations with a response schema on Gemini 3 and 4 (https://aistudio.google.com/docs/structured-output "Structured outputs with tools").

Caching: explicit caches are refused on Gemini 4 ("Explicit caching is not supported"), and exist (refused only as too small, minimum 1,024 tokens) on Gemini 3.x and Robotics-ER 2. `countTokens` works for every model.

Schemas: 18 cases, from primitives to recursion through `$defs`, a 60-property object, nine levels of nesting, tuples, records, discriminated unions, pattern/format/range/item constraints, `const`, defaults, an empty object and free JSON, rendered by `@aeye/schema` and sent both as JSON Schema (`responseJsonSchema`, `parametersJsonSchema`; `GOOGLE_STRICT`) and as OpenAPI schemas (`responseSchema`, `parameters`; `GOOGLE_OPENAPI`).

- No Gemini model refused any case in either dialect once records were fixed (below), and the answers decoded through the same rendering, with two kinds of exceptions that are the model's, not the schema's: with 18 functions in one call some models (Gemini 3.5 Flash, 3.6 Flash, Gemma) didn't call all of them, and in the OpenAPI dialect, which can't express recursion, a self-containing type goes as JSON text that some models wrote as an object instead.
- Fixed in `@aeye/schema`: `GOOGLE_OPENAPI` wrote record entries (`[{ key, value }]` pairs) with `additionalProperties: false`, which the OpenAPI `Schema` doesn't have; every model refused it ("Unknown name \"additionalProperties\" at 'generation_config.response_schema...'", https://aistudio.google.com/api-reference/generate-content#Resource:Schema). Pair entries now stay open in dialects that don't close objects.
- The provider uses the JSON Schema fields, whose `GOOGLE_STRICT` profile needed no change: strict tools are enforced with `VALIDATED` mode.
