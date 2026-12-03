# @aeye/google

Google Gemini provider for [@aeye](https://github.com/ClickerMonkey/aeye): the Gemini API (`generativelanguage.googleapis.com`) through the official [`@google/genai`](https://www.npmjs.com/package/@google/genai) SDK, and Vertex AI through the same SDK.

## Installation

```bash
npm install @aeye/google @aeye/ai @aeye/core
```

Requires Node 22 or later.

## Quick start

```typescript
import { AI } from '@aeye/ai';
import { GoogleProvider } from '@aeye/google';
import { googleModels } from '@aeye/models';

const google = new GoogleProvider({ apiKey: process.env.GEMINI_API_KEY }); // or GOOGLE_API_KEY, read when apiKey is left out
const ai = AI.with().providers({ google }).create({ models: googleModels });

const response = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Hello!' }] },
  { metadata: { model: 'gemini-3.8-flash' } },
);
```

`googleModels` (from `@aeye/models`) carries prices, capabilities, thinking levels, the parameters each model accepts and what the provider reads about it (`providerOptions.google`). Pass it as `modelInfo` too: the provider reads each model from it, and `listModels()` merges it into the live model list (offering only the models it has data for):

```typescript
const google = new GoogleProvider({ modelInfo: googleModels });
```

### Vertex AI

```typescript
const google = new GoogleProvider({ vertexai: true, project: 'my-project', location: 'global' });
```

Credentials come from Application Default Credentials, or `googleAuthOptions`.

## What it supports

| Request | Gemini |
| --- | --- |
| Chat and streaming | `generateContent` / `streamGenerateContent` |
| System instructions | System messages become `systemInstruction` |
| Function calling | Function declarations in Gemini's JSON Schema dialect (`parametersJsonSchema`); parallel calls; tool choice as `AUTO`, `ANY`, `NONE`, or `VALIDATED` (strict tools, and `{ allowed }`) |
| Structured output | `responseJsonSchema` with `application/json`; `responseFormat: 'json'` for JSON mode |
| Thinking | `reason.effort` as `thinkingLevel` (Gemini 3 and 4), or `thinkingBudget` (Gemini 2.5, from `reason.maxTokens` or the effort); thought summaries as `reasoning`; thought signatures replayed on later turns |
| Media input | Images, audio, video and documents (PDF, text, Office), inline, by URL (Files API, Cloud Storage, YouTube, http), or uploaded through the Files API above `uploadThreshold`; `detail` as per-part media resolution |
| Hosted tools | `web_search` (Google Search grounding, with citations), `web_fetch` (URL context), `code_interpreter` (code execution), `file_search` (File Search stores), `mcp` |
| Context caching | Implicit by default; `explicitCaching` caches the prefix a `cacheBreakpoint` ends; `createCache` / `deleteCache`; `extra.cachedContent` |
| Token counting | `countTokens(request)` |
| Image output | `modalities: ['image']` on image models; `ai.image.generate` / `edit` (and streaming) with Gemini image models; Imagen on Vertex AI |
| Speech | `ai.speech` with Gemini TTS models (WAV or PCM; `instructions` and `speed` as the speaking style) |
| Transcription | `ai.transcribe` with Gemini 3.5 Transcribe (languages, custom vocabulary, diarization, word timestamps, SRT/WebVTT), or any Gemini model |
| Embeddings | `ai.embed` with `gemini-embedding-2` (text and images, one space) and `gemini-embedding-001`; `dimensions`; `task: 'query' \| 'document'` as the task type (`gemini-embedding-001`) or the documented task prefix (`gemini-embedding-2`), the model data's prefixes first; `extra.taskType` wins over `task` |
| Decisions | `ai.decide` with Gemini Decision 1 |
| Batches | `ai.batch` (inlined requests, half price) |
| Service tiers | `serviceTier: 'flex' \| 'fast' \| 'default'` as Flex, Priority and Standard inference |
| Safety | `safetySettings` in the config (or `extra.safetySettings`); blocked prompts and filtered answers end as `content_filter` with a `refusal` |

Rerank isn't offered by Gemini, so the provider has no `rerank`.

## Configuration

| Option | Purpose |
| --- | --- |
| `apiKey` | Gemini API key (default `GEMINI_API_KEY`, then `GOOGLE_API_KEY`) |
| `vertexai`, `project`, `location`, `googleAuthOptions` | Vertex AI |
| `apiVersion` | API version (default `v1beta` on the Gemini API) |
| `baseURL`, `headers`, `timeout`, `fetch` | HTTP |
| `retry`, `retryEvents` | Retries with backoff; `retryDelay` from the API is honored |
| `hooks` | `beforeRequest` / `afterRequest` / `onError` per operation |
| `safetySettings` | Sent with every request |
| `uploadThreshold` | Bytes above which a part goes through the Files API (default 20 MB) |
| `explicitCaching` | `true` or `{ ttl }` to cache breakpoint prefixes explicitly |
| `modelInfo` | The models' data (`googleModels`): what the provider reads per model, merged into `listModels` |
| `defaultModels` | Models per operation; defaults: `gemini-nano-banana-2.1` (images), `gemini-3.5-flash-lite` (image analysis), `gemini-3.5-transcribe`, `gemini-3.8-flash-lite-tts`, `gemini-embedding-2`, `gemini-decision-1`; no chat default |
| `privacy` | Zero data retention: `requireZDR` (every call requires it), `zdrAccount` (a Vertex AI project set up for it). See [Zero data retention](#zero-data-retention) |

Anything in `request.extra` goes into the request's `GenerateContentConfig` (for example `topK`, `mediaResolution`, `safetySettings`, `cachedContent`, `speechConfig`).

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

## Errors

`GoogleAuthError`, `GoogleRateLimitError` (with `retryAfter`), `GoogleQuotaError` (daily limits, depleted credits), `GoogleContextWindowError`, `GoogleSafetyError`, and `GoogleError` for the rest, each with the HTTP `status` and error `body`. A request over the context window ends with `finishReason: 'length'` instead of throwing, so prompts can trim and retry; a rejected schema becomes a `SchemaRejectedError` naming the tool or output.

## Testing

```bash
npm test                    # unit tests (mocked HTTP)
npm run test:integration    # live tests; needs GEMINI_API_KEY or GOOGLE_API_KEY
npm run matrix              # live support matrix (parameters, thinking, tools, caching, schemas)
```

See `docs/measured/` for the measured support matrix.

## License

GPL-3.0

## Zero data retention

The Gemini API offers no zero data retention (it logs prompts for abuse monitoring), so a call that requires it (`metadata.zdr`, `privacy.requireZDR`) is refused with `ZDRError`. On Vertex AI (`vertexai: true`) it is the project's setup (data caching off, an abuse-logging exception): say so with `privacy: { zdrAccount: true }`; grounding, explicit caching and Files API uploads are then refused.
