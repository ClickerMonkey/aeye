# BatchAPI

Runs chat requests as one provider batch: about half the price, with results within a day. See the [Batches guide](/guides/batch).

## Methods

### `submit(requests, ctx)`

Submit chat requests to run as one batch on one model. The model is selected for the first request, so pin one with `metadata.model` when the requests differ in what they need. Throws when there are no requests, when the selected model's provider doesn't offer batches, or (`ZDRError`) when zero data retention is required.

A [batch-only model](../../guides/batch.md#batch-only-models) (`ModelInfo.batchOnly`) may be named: the batch is sent as the model in its `batchOf`.

```typescript
const job = await ai.batch.submit([
  { messages: [{ role: 'user', content: 'Summarize: ...' }] },
  { messages: [{ role: 'user', content: 'Summarize: ...' }] },
], { metadata: { model: 'gpt-5.4-mini' } });
```

### `get(job, ctx)`

The batch as it stands now, with `results` once it completes.

```typescript
const current = await ai.batch.get(job, {});
```

### `wait(job, ctx, options?)`

Check the batch until it reaches `completed`, `failed`, `expired`, or `cancelled`, then return it.

```typescript
const done = await ai.batch.wait(job, {}, { interval: 60_000 });
```

```typescript
interface BatchWaitOptions {
  interval?: number;     // milliseconds between checks (default 30 seconds)
  signal?: AbortSignal;  // stops waiting when aborted
}
```

## Types

### `BatchJob`

```typescript
interface BatchJob {
  id: string;
  provider: string;            // provider running the batch
  model: string;               // model every request runs on
  status: BatchStatus;
  counts?: { total: number; completed: number; failed: number };
  error?: string;              // why the batch failed, when it did
  cost?: number;               // dollars billed, where the provider reports it (OpenRouter)
  results?: BatchResult[];     // one per request, in request order, once complete
}
```

### `BatchResult`

```typescript
interface BatchResult {
  response?: Response;
  error?: string;              // set when this request failed
}
```

### `BatchStatus`

```typescript
type BatchStatus = 'validating' | 'in_progress' | 'finalizing' | 'completed'
  | 'failed' | 'expired' | 'cancelling' | 'cancelled';
```

## Providers

A provider offers batches by implementing `submitBatch(requests, ctx, config?)` and `getBatch(job, ctx, config?)`. `@aeye/openai` (JSONL upload, 24 hour window), `@aeye/openrouter` (inline `/batches`), `@aeye/anthropic` (Message Batches) and `@aeye/google` (batch jobs) do.

## Errors

```typescript
import { BatchOnlyError, assertLiveModel } from '@aeye/ai';
```

A live call that names a batch-only model throws `BatchOnlyError` (`provider`, `model`, `batchOf?`). `assertLiveModel(model)` is the check a provider can run itself.

::: info
`submit` runs `onModelSelected` once and `beforeRequest` for each request (at the batch price estimate). `get` and `wait` report a completed batch once to `afterBatch(ctx, job, usage, cost)`. `afterRequest` doesn't run for batched requests.
:::
