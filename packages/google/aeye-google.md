# @aeye/google

One-line purpose: Google Gemini provider for the `@aeye/ai` framework: the Gemini API (`generativelanguage.googleapis.com`, and Vertex AI) through the official `@google/genai` SDK, covering chat, streaming, function calling, structured output, thinking, multimodal input, Google's hosted tools, context caching, token counting, image generation and editing, speech, transcription, embeddings, decisions and batches.

## When to use

- You want Gemini models (Gemini 4, 3.x, 2.5; Nano Banana image models; Gemini TTS; Gemini 3.5 Transcribe; Gemini Embedding; Gemini Decision 1) through `@aeye/ai`.
- You want Gemini on Vertex AI (`vertexai: true`), including Imagen there.

## Install / import

```bash
npm install @aeye/google
```

```typescript
import {
  GoogleProvider,
  type GoogleConfig,
  type GoogleHooks,
  GoogleError, GoogleAuthError, GoogleRateLimitError, GoogleQuotaError, GoogleContextWindowError, GoogleSafetyError,
  // model data: what the provider reads (ModelInfo.providerOptions.google), and the default for a model with none
  type GoogleModelOptions, googleOptions, defaultGoogleModel, toModelInfo, bareModelId,
} from '@aeye/google';
```

Node >= 22. `@google/genai` (v3) is a dependency.

## Register with `@aeye/ai`

```typescript
import { AI } from '@aeye/ai';
import { GoogleProvider } from '@aeye/google';
import { googleModels } from '@aeye/models';

const google = new GoogleProvider({ modelInfo: googleModels }); // apiKey defaults to GEMINI_API_KEY, then GOOGLE_API_KEY
const ai = AI.with().providers({ google }).create({ models: googleModels });

await ai.chat.get({ messages: [{ role: 'user', content: 'Hi' }] }, { metadata: { model: 'gemini-3.8-flash' } });
```

`googleModels` carries prices (Standard tier on the scrape date), capabilities, thinking levels and each model's `supportedParameters`, so the ai layer leaves out sampling settings a model ignores or refuses.

## Configuration (`GoogleConfig`)

| Field | Notes |
| --- | --- |
| `apiKey` | Gemini API key; default `GEMINI_API_KEY`, then `GOOGLE_API_KEY` |
| `vertexai`, `project`, `location`, `googleAuthOptions` | Vertex AI (Application Default Credentials by default) |
| `apiVersion` | Default `v1beta` on the Gemini API (the SDK defaults to `v1`; caching, Files and the Decisions API are beta) |
| `baseURL`, `headers`, `timeout`, `fetch` | HTTP options passed to the SDK (`fetch` for proxies and tests) |
| `retry`, `retryEvents` | `withRetry` backoff with jitter; retries 0 (network), 429, 500, 502, 503, 504; honors `RetryInfo.retryDelay`; never retries daily quotas, `limit: 0`, auth, or context overflows. The SDK's own retries stay off |
| `hooks` | `beforeRequest` / `afterRequest` / `onError` for `chat`, `imageGenerate`, `imageEdit`, `transcribe`, `speech`, `embed`, `decide`; `params` is the SDK's request |
| `safetySettings` | Sent with every request |
| `uploadThreshold` | Parts above this many bytes go through the Files API (default 20 MB) |
| `explicitCaching` | `true` or `{ ttl }`: cache the prefix the last `cacheBreakpoint` ends |
| `modelInfo` | The models' data by id (`googleModels`): read per call, merged into `listModels` |
| `defaultModels` | Defaults: `gemini-nano-banana-2.1` (images), `gemini-3.5-flash-lite` (image analysis), `gemini-3.5-transcribe`, `gemini-3.8-flash-lite-tts`, `gemini-embedding-2`, `gemini-decision-1`; no chat default |
| `privacy` | Zero data retention: `requireZDR`, `zdrAccount` (Vertex AI project set up for it; the Gemini API has none, so ZDR calls there are refused) |

`request.extra` is spread into the `GenerateContentConfig` (`topK`, `mediaResolution`, `safetySettings`, `cachedContent`, `speechConfig`, `thinkingConfig`, ...), except `retry` / `retryEvents`.

## Request mapping

| @aeye | Gemini |
| --- | --- |
| system messages | `systemInstruction` |
| assistant / tool messages | `model` contents with `functionCall` parts; `functionResponse` parts (named after their call, `{ error }` for failures; images and files inside the response on Gemini 3+); consecutive same-role contents merged so parallel calls are answered in one turn |
| `tools` | `functionDeclarations` with `parametersJsonSchema` rendered by `@aeye/schema` (`google` family; strict tools `GOOGLE_STRICT`) |
| `toolChoice` | `auto` → AUTO (VALIDATED when a tool is strict), `required` → ANY, `{ tool }` → ANY + allowed, `{ allowed }` → VALIDATED (ANY when required) + allowed, `none` → NONE |
| `responseFormat` | schema → `responseJsonSchema` + `application/json`; `'json'` → JSON MIME type. Gemini 2.5 can't combine functions with a schema, so there it goes in the prompt |
| `reason` | Gemini 3/4: `thinkingLevel` from `effort` (clamped to `reasoningEfforts`; `none` → the lowest level; a lone `maxTokens` → the nearest level). Gemini 2.5: `thinkingBudget` from `maxTokens` or the effort, within the model's range (`none` → 0 where allowed). `includeThoughts` unless `exclude` |
| `temperature`, `topP`, `maxTokens`, `stop` (≤5), `seed`, penalties | `generationConfig` |
| `serviceTier` | `flex` → Flex, `fast` → Priority, `default` → Standard |
| `modalities` | `['image']` → TEXT+IMAGE; `['audio']` → AUDIO with `audio.voice` |
| `hostedTools` | `web_search` → `googleSearch` (`blockedDomains` → `excludeDomains` on Vertex only; `allowedDomains` refused), `web_fetch` → `urlContext`, `code_interpreter` → `codeExecution`, `file_search` → `fileSearch`, `mcp` → `mcpServers`; `image_generation` refused. With functions on Gemini 3+, `includeServerSideToolInvocations` |
| content parts | text; image/audio/video/file inline, by `fileData` (Files API, `gs://`, YouTube, http URLs of known type), or uploaded; `detail` → per-part `mediaResolution` on Gemini 3+; `cacheBreakpoint` → explicit cache when on |
| `metadata` | `labels` (Vertex AI only) |

## Response mapping

- Text, thought summaries (`reasoning.content`), tool calls (Gemini sends each whole; ids generated when missing), images, audio.
- Thought signatures are kept as `google-gemini-v1` reasoning details (`fc:<call id>`, `text:<n>`) and replayed on later turns, only for reasoning whose `provider` is `google` (or unset). A Gemini 3+ function call without a signature (history from another model) is sent with `skip_thought_signature_validator`. Server-side tool parts (search calls, code runs) are kept as `google.part` details and replayed.
- `finishReason`: STOP → stop (tool_calls when calls were made), MAX_TOKENS/CONTINUATION → length, SAFETY/RECITATION/BLOCKLIST/PROHIBITED_CONTENT/SPII/IMAGE_* /LANGUAGE → content_filter with a `refusal`; a blocked prompt → content_filter with the block reason.
- `usage`: prompt tokens by modality (text incl. video and documents, image, audio), server-side tool prompt tokens as input, cache reads as `text.cached` (out of the input), candidate tokens by modality (image tokens as `image.tokens`, audio as `audio.output`), thoughts as `reasoning.output`, and hosted tool calls (`web_search` per query, `web_fetch`, `code_interpreter`).
- `citations` from grounding chunks and supports, byte offsets turned into character offsets.
- A context window overflow ends as `finishReason: 'length'`; a 400 naming a function declaration or the response schema becomes a `SchemaRejectedError`.

## Other operations

- `generateImage` / `editImage` (and streams): Gemini image models via `generateContent`, `n` calls for `n` images, `size` → nearest `aspectRatio` + `imageSize` (512/1K/2K/4K), `quality` → size; edits send image, references and a described mask before the prompt. Imagen on Vertex AI only.
- `speech`: Gemini TTS; WAV (default) or PCM out; `instructions`/`speed` → `speechMetadata.style` (3.8 TTS) or a spoken direction; voice ids (`voice_...`, `voicekey_...`) on 3.8.
- `transcribe` / `transcribeStream`: Gemini 3.5 Transcribe with `audioTranscriptionConfig` (`language` → `languageCodes`, `prompt` → custom vocabulary, `diarized_json` → diarization, `srt`/`vtt`/`verbose_json` → word timestamps and captions); other models are prompted to transcribe.
- `embed`: one content per input so each gets a vector; `dimensions` → `outputDimensionality`; `task` (`'query' | 'document'`) → the model data's prefixes when it has them, else `taskType` (`RETRIEVAL_QUERY` / `RETRIEVAL_DOCUMENT`) on `gemini-embedding-001` or that task's documented prefix on `gemini-embedding-2`; `extra.taskType` (and `title`) wins over `task`; images on `gemini-embedding-2` only.
- `decide`: Gemini Decision 1 (`noul`/`choice`/`score`); conversations are serialized as text; a blocked input answers every question with `refusal`.
- `submitBatch` / `getBatch`: inlined requests.
- `countTokens(request)`, `createCache` / `deleteCache`, `uploadFile` / `deleteFile`, `listModels`, `checkHealth`.
- No `rerank` (Gemini has none).

## Gotchas

- Gemini 3.5 Flash-Lite, 3.6 Flash and later, and Gemini 4 silently ignore `temperature`/`topP`/`topK`; their `supportedParameters` leave them out. Gemini 3 models refuse penalties, `logprobs` and `candidateCount` (measured).
- Gemini 3.8 Flash and Gemini 4 have no `minimal` level; only Gemini 4 Neon and Hydrogen take `xhigh`.
- Gemini 4 has no explicit caching; implicit caching applies from 4,096 tokens.
- The 2.5 models answer 404 to new users; `gemini-2.5-pro`/`-flash` route to 3.8 Flash / 3.5 Flash-Lite from December 1, 2026.
- Measured support: `docs/measured/` in this package (`npm run matrix` re-runs it).

## Zero data retention

The Gemini API offers no zero data retention (it logs prompts for abuse monitoring), so a call that requires it (`metadata.zdr`, `privacy.requireZDR`) is refused with `ZDRError`. On Vertex AI (`vertexai: true`) it is the project's setup (data caching off, an abuse-logging exception): say so with `privacy: { zdrAccount: true }`; grounding, explicit caching and Files API uploads are then refused.

## Where the model rules live

The provider keeps no per-model rules, tables or id patterns. Everything it decides per model it reads from the model's `ModelInfo`:

- `supportedParameters`: sampling, penalties, seed, stop sequences, thinking (`reason`) and `serviceTier` are sent only when listed (`supportedRequest` from `@aeye/ai`, applied on the wire as well as by the ai layer);
- `reasoningEfforts`: the thinking levels a level model takes;
- `providerOptions.google` (`GoogleModelOptions`): `kind` (chat, image, imagen, tts, transcribe, embedding, decision), `thinking` (`level`, `budget` with its range and whether 0 turns it off, or `none`), `explicitCaching`, the Gemini 3 request features (`partMediaResolution`, `functionResponseParts`, `thoughtSignatures`, `serverToolInvocations`, `toolsWithOutput`), `image` (aspect ratios and sizes), `speech` (voices and style), `embedding` (sizes, multimodal) and `aliasOf`;
- `schema`: the schema rules (`{ base: 'google' }`).

That data is `@aeye/models`' `googleModels`: what models.list and the docs pages say (`packages/models/scraped/google.json`) with `packages/models/overrides/google.ts` merged in (family defaults, a few documented per-generation rules, corrections, and the live matrix's results in its `measured` block). Give it to the provider as `modelInfo`. A model the provider has no data for gets `defaultGoogleModel`: a current Gemini chat model that thinks by level and is sent nothing it isn't known to take (no sampling, penalties, service tier, explicit caching or Gemini 3 request features). To change one model, override its data (`modelOverrides`, or your own `modelInfo`):

```typescript
const ai = AI.with().providers({ google }).create({
  models: googleModels,
  modelOverrides: [{ provider: 'google', modelId: 'gemini-3.8-flash', overrides: { providerOptions: { google: { explicitCaching: false } } } }],
});
```
