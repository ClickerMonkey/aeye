# @aeye/anthropic — API Reference

## `AnthropicProvider`

```typescript
class AnthropicProvider implements Provider<AnthropicConfig>
```

Requires Node >= 22 and `@anthropic-ai/sdk` 1.x (API version `2026-10-21`).

### Constructor

```typescript
new AnthropicProvider(config?: AnthropicConfig)
```

### `AnthropicConfig`

```typescript
interface AnthropicConfig {
  privacy?: ProviderPrivacy;          // { requireZDR?, zdrAccount? }: zero data retention
  apiKey?: string;
  authToken?: string;
  baseURL?: string;
  apiVersion?: '2026-10-21' | '2023-06-01';
  betas?: string[];
  defaultHeaders?: Record<string, string>;
  workspaceId?: string;
  inferenceGeo?: string;
  fetch?: typeof fetch;
  timeout?: number;
  maxTokens?: number;
  cache?: { automatic?: boolean; ttl?: '5m' | '1h' };
  maxContinuations?: number;
  retry?: RetryConfig;
  retryEvents?: RetryEvents;
  hooks?: AnthropicHooks;
  models?: ModelInfo[];               // looked up for a bare model id (e.g. anthropicModels)
  defaultModels?: { chat?: ModelInput; imageAnalyze?: ModelInput }; // imageAnalyze default 'claude-sonnet-5-5'
}
```

### Methods

| Method | Description |
|---|---|
| `listModels(config?)` | The Models API (what it reports), with `config.models` data over it |
| `checkHealth(config?)` | Whether the API answers |
| `createExecutor(config?)` / `createStreamer(config?)` | Chat |
| `countTokens(request, ctx?, config?)` | Input tokens for a request |
| `uploadFile(resource, { name, mimeType })` / `listFiles()` / `deleteFile(id)` | Files API |
| `submitBatch(requests, ctx)` / `getBatch(job, ctx)` | Message Batches |
| `analyzeImage` / `analyzeImageStream` | Vision as chat |

### Model data

| Export | Description |
|---|---|
| `AnthropicModelOptions` | `ModelInfo.providerOptions.anthropic`: `thinking` (`always` / `default` / `adaptive` / `budget`), `thinkingOff`, `sampling`, `forcedToolChoice`, `midConversationSystem`, `dynamicWebTools`, `inferenceGeo`, `prefill`, `fastMode` (`ga` / `beta`), `pricing` (`cacheWrite1h`, `longContext`, `fast`), `aliases` |
| `ANTHROPIC_MODEL_DEFAULTS` | What a model with no data is assumed to take: nothing unproven |
| `ANTHROPIC_SCHEMA_DEFAULTS` | The schema rules of a model with no `schema` (`{ base: 'anthropic' }`) |
| `traitsOf(info?)` | A model's options with the defaults filled in |
| `findModel(models, id)` | A model by id or `providerOptions.anthropic.aliases` |
| `claudeParameters(traits, apiVersion?)` | The `supportedParameters` for those options on an API version |

The model data itself is `anthropicModels` in `@aeye/models` (no table in this package).

### Errors

`ProviderError`, `ProviderAuthError` (401/403), `RateLimitError` (429/529 after retries, `retryAfter` seconds), `ProviderQuotaError` (spend limit), `ContextWindowError` (internal: an overflowing prompt returns a `length` response).

### Retry helpers

`withRetry`, `isRetryableError`, `calculateBackoff`, `retryAfterMs`, `isSpendLimit` — the retry rules (`x-should-retry`, `retry-after-ms`, `retry-after`, exponential backoff).
