# @aeye/replicate — API Reference

## `ReplicateProvider`

```typescript
class ReplicateProvider implements Provider<ReplicateConfig>
```

### `ReplicateConfig`

```typescript
interface ReplicateConfig {
  apiKey: string;
  privacy?: ProviderPrivacy;   // Replicate has no zero data retention: requireZDR refuses every call
  baseUrl?: string;
  transformers?: Record<string, ReplicateTransformer>; // needed for every model you call
  hooks?: ReplicateHooks;
}
```

### `ReplicateTransformer`

Model adapters that normalize Replicate's per-model APIs. `ReplicateTransformer` is `ModelTransformer` from `@aeye/ai`: one entry per operation, each with its converters:

```typescript
type ReplicateTransformer = ModelTransformer<any, any, any>;

interface ModelTransformer {
  chat?: {
    convertRequest?: (request: Request, ctx) => Promise<object>;     // @aeye request -> model input
    parseResponse?: (output, ctx) => Promise<Omit<Response, 'model' | 'usage'>>; // model output -> @aeye response
    parseChunk?: (event, ctx) => Promise<Chunk>;                     // streamed event -> chunk
  };
  imageGenerate?: { /* same, with image requests and responses */ };
  imageEdit?: { /* ... */ };
  imageAnalyze?: { /* ... */ };
  transcribe?: { /* ... */ };
  speech?: { convertRequest?; parseResponse? };
  embed?: { convertRequest?; parseResponse? };
}
```

### `ReplicateHooks`

```typescript
interface ReplicateHooks {
  chat?: ReplicateHookObject;          // also imageGenerate, imageEdit, imageAnalyze, transcribe, speech, embed
}

interface ReplicateHookObject {
  beforeRequest?: (request, input, ctx) => void;
  afterRequest?: (request, input, response, ctx) => void;
  onError?: (request, input, error, ctx) => void;
}
```

`input` is the raw Replicate payload your transformer's `convertRequest` produced.

### Model listing

`listModels()` reads the `text-to-image`, `image-to-text`, `text-to-speech` and `speech-to-text` collections; `convertReplicateModel(model, collection?)` gives each the capabilities its collection says (`COLLECTION_CAPABILITIES`), never read from the name. What a listing doesn't say comes from `@aeye/models`' Replicate data.

## Pre-built Transformers

```typescript
import { replicateTransformers } from '@aeye/models';

// Includes adapters for hundreds of models
const replicate = new ReplicateProvider({
  apiKey: '...',
  transformers: replicateTransformers,
});
```
