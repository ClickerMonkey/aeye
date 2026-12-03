# @aeye/google

## GoogleProvider

```typescript
class GoogleProvider<TConfig extends GoogleConfig = GoogleConfig> implements Provider<TConfig>
```

| Member | Description |
| --- | --- |
| `createExecutor()` / `createStreamer()` | Chat through `generateContent` / `streamGenerateContent` |
| `generateImage` / `generateImageStream` | Gemini image models (Imagen on Vertex AI) |
| `editImage` / `editImageStream` | Edit or combine images with a prompt |
| `speech` | Gemini TTS |
| `transcribe` / `transcribeStream` | Gemini Transcribe, or any Gemini model |
| `embed` | `gemini-embedding-2`, `gemini-embedding-001`; `task` → task type or task prefix |
| `decide` | Gemini Decision 1 |
| `submitBatch` / `getBatch` | The Batch API |
| `analyzeImage` / `analyzeImageStream` | Image analysis as chat |
| `listModels()` / `checkHealth()` | models.list, merged with `modelInfo` |
| `countTokens(request, config?)` | Prompt tokens of a request (`totalTokens`, `cachedContentTokenCount`) |
| `createCache(request, options)` / `deleteCache(name)` | Explicit context caches |
| `uploadFile(data, mimeType, run?, displayName?)` / `deleteFile(name)` | The Files API |

## GoogleConfig

| Field | Type | Description |
| --- | --- | --- |
| `apiKey` | `string` | Gemini API key; default `GEMINI_API_KEY`, then `GOOGLE_API_KEY` |
| `vertexai` | `boolean` | Call Vertex AI |
| `project`, `location` | `string` | Vertex AI project and location |
| `googleAuthOptions` | object | Vertex AI credentials |
| `apiVersion` | `string` | Default `v1beta` on the Gemini API |
| `baseURL`, `headers`, `timeout`, `fetch` | | HTTP options |
| `retry`, `retryEvents` | | Retries |
| `hooks` | `GoogleHooks` | Per-operation hooks |
| `safetySettings` | `SafetySetting[]` | Sent with every request |
| `uploadThreshold` | `number` | Files API above this many bytes (default 20 MB) |
| `explicitCaching` | `boolean \| { ttl }` | Cache `cacheBreakpoint` prefixes explicitly |
| `modelInfo` | `ModelInfo[]` | The models' data (`googleModels`): read per call, merged into `listModels` |
| `defaultModels` | object | Models per operation: `chat`, `imageGenerate` / `imageEdit` (default `gemini-nano-banana-2.1`), `imageAnalyze` (`gemini-3.5-flash-lite`), `transcription` (`gemini-3.5-transcribe`), `speech` (`gemini-3.8-flash-lite-tts`), `embedding` (`gemini-embedding-2`), `decision` (`gemini-decision-1`) |
| `privacy` | `ProviderPrivacy` | Zero data retention: `requireZDR`; `zdrAccount` for a Vertex AI project set up for it (the Gemini API has none, so ZDR calls there are refused) |

## Errors

`GoogleError`, `GoogleAuthError`, `GoogleRateLimitError`, `GoogleQuotaError`, `GoogleContextWindowError`, `GoogleSafetyError`.

## Model data

`GoogleModelOptions` is what the provider reads about a model (`ModelInfo.providerOptions.google`: `kind`, `thinking`, `explicitCaching`, `partMediaResolution`, `functionResponseParts`, `thoughtSignatures`, `serverToolInvocations`, `toolsWithOutput`, `image`, `speech`, `embedding`, `aliasOf`); `googleOptions(model)` reads it. `defaultGoogleModel(id)` is the documented, conservative default for a model with no data; `toModelInfo` and `isUsableModel` read a models.list entry from the API's own fields only. The data for every listed model is `@aeye/models` `googleModels` (scraped, with `packages/models/overrides/google.ts` merged in).
