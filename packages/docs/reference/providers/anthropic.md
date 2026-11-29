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
  defaultModels?: { chat?: ModelInput; imageAnalyze?: ModelInput };
}
```

### Methods

| Method | Description |
|---|---|
| `listModels(config?)` | The Models API, merged with curated prices and traits |
| `checkHealth(config?)` | Whether the API answers |
| `createExecutor(config?)` / `createStreamer(config?)` | Chat |
| `countTokens(request, ctx?, config?)` | Input tokens for a request |
| `uploadFile(resource, { name, mimeType })` / `listFiles()` / `deleteFile(id)` | Files API |
| `submitBatch(requests, ctx)` / `getBatch(job, ctx)` | Message Batches |
| `analyzeImage` / `analyzeImageStream` | Vision as chat |

### Model data

| Export | Description |
|---|---|
| `anthropicModels(apiVersion?)` | Curated `ModelInfo[]` |
| `curatedModel(id, apiVersion?)` | One curated model (dated ids resolve to their alias) |
| `traitsFor(id, info?)` | What a model takes (`ClaudeModelTraits`): thinking mode, sampling, forced tool choice, mid-conversation system, server tool versions, inference geo, prefill |
| `claudeParameters(traits, apiVersion?)` | The `supportedParameters` for those traits |

### Errors

`ProviderError`, `ProviderAuthError` (401/403), `RateLimitError` (429/529 after retries, `retryAfter` seconds), `ProviderQuotaError` (spend limit), `ContextWindowError` (internal: an overflowing prompt returns a `length` response).

### Retry helpers

`withRetry`, `isRetryableError`, `calculateBackoff`, `retryAfterMs`, `isSpendLimit` — the retry rules (`x-should-retry`, `retry-after-ms`, `retry-after`, exponential backoff).
