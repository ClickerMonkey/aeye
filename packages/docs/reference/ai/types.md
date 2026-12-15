# @aeye/ai — Types

Types specific to the AI layer.

## Context Types

### `AIBaseContext<T>`

```typescript
interface AIBaseContext<T extends AIBaseTypes> {
  ai: AI<T>;
  metadata?: AIMetadata<T>;
  signal?: AbortSignal;
}
```

### `AIContext<T>`

User context merged with `AIBaseContext`:

```typescript
type AIContext<T> = AIBaseContext<T> & UserContext<T>;
```

### `AIContextRequired<T>`

Context fields that must be provided at call time (fields not covered by defaults/providedContext).

### `AIContextOptional<T>`

Optional wrapper making all context fields optional.

## Metadata Types

### `AIBaseMetadata`

```typescript
interface AIBaseMetadata<TProviders> {
  model?: ModelInput;
  required?: ModelCapability[];
  optional?: ModelCapability[];
  requiredParameters?: ModelParameter[];
  optionalParameters?: ModelParameter[];
  providers?: {
    allow?: TProviders[];
    deny?: TProviders[];
  };
  pricing?: RangeConstraint<ModelPricing>;
  contextWindow?: RangeConstraint<number>;
  outputTokens?: RangeConstraint<number>;
  metrics?: RangeConstraint<ModelMetrics>;
  weights?: ModelSelectionWeights;
  weightProfile?: string;
  tier?: ModelTier;
  fallbackModels?: ModelInput[]; // tried in turn when the chosen model is unavailable (a provider's 404)
  zdr?: boolean;           // require zero data retention (see the Zero Data Retention guide)
}
```

### `RangeConstraint<T>`

```typescript
interface RangeConstraint<T> {
  min?: Partial<T>;
  max?: Partial<T>;
  target?: Partial<T>;
}
```

## Hooks

### `AIHooks<T>`

```typescript
interface AIHooks<T extends AIBaseTypes> {
  beforeModelSelection?: (ctx, request, metadata) => AIMetadata | Promise<AIMetadata>;
  onModelSelected?: (ctx, request, selected) => SelectedModel | void | Promise<...>;
  beforeRequest?: (ctx, request, selected, estimatedUsage, estimatedCost) => void | Promise<void>;
  afterRequest?: (ctx, request, response, complete, selected, usage, cost) => void | Promise<void>;
  afterBatch?: (ctx, job: BatchJob, usage, cost) => void | Promise<void>; // once, when a batch is first seen completed
  onError?: (errorType, message, error?, ctx?, request?) => void;
}
```

## Provider Types

### `Provider<TConfig>`

```typescript
interface Provider<TConfig = any> {
  name: string;
  config: TConfig;
  priority?: number;
  defaultMetadata?: Partial<AIBaseMetadata>;
  zdrRefusal?(model: ModelInfo, config?): string | undefined; // why a model can't be called with nothing kept
  requiresZDR?(config?): boolean;                             // whether this config requires it
  createExecutor?(config?): Executor;
  createStreamer?(config?): Streamer;
  generateImage?(request, ctx, config?): Promise<ImageGenerationResponse>;
  generateImageStream?(request, ctx, config?): AsyncIterable<ImageGenerationChunk>;
  editImage?(request, ctx, config?): Promise<ImageGenerationResponse>;
  editImageStream?(request, ctx, config?): AsyncIterable<ImageGenerationChunk>;
  analyzeImage?(request, ctx, config?): Promise<Response>;
  analyzeImageStream?(request, ctx, config?): AsyncIterable<Chunk>;
  speech?(request, ctx, config?): Promise<SpeechResponse>;
  transcribe?(request, ctx, config?): Promise<TranscriptionResponse>;
  transcribeStream?(request, ctx, config?): AsyncIterable<TranscriptionChunk>;
  transcribeLive?(request: LiveTranscriptionRequest, ctx, config?): AsyncIterable<TranscriptionChunk>;
  embed?(request, ctx, config?): Promise<EmbeddingResponse>;
  rerank?(request: RerankRequest, ctx, config?): Promise<RerankResponse>;
  decide?(request: DecisionRequest, ctx, config?): Promise<DecisionResponse>;
  submitBatch?(requests: Request[], ctx, config?): Promise<BatchJob>;
  getBatch?(job: BatchJob, ctx, config?): Promise<BatchJob>;
  listModels?(config?): Promise<ModelInfo[]>;
  checkHealth(config?): Promise<boolean>;
}
```

A provider that implements `rerank` gains the `rerank` capability, and one that implements `decide` gains `decision`.

### `ModelHandler`

Per-model overrides for the APIs. Besides `chat`, `imageGenerate`, `imageEdit`, `imageAnalyze`, `transcribe`, `speech`, and `embed`, a handler can supply `rerank.get` and `decide.get`.

## Model Capabilities

### `ModelCapability`

```typescript
type ModelCapability =
  | 'chat' | 'tools' | 'vision' | 'files' | 'videoInput' | 'hearing'
  | 'json' | 'structured' | 'streaming' | 'reasoning'
  | 'image' | 'audio' | 'embedding' | 'imageEmbedding' | 'crossModalEmbedding'
  | 'rerank'      // orders documents by relevance to a query
  | 'decision'    // typed answers (probabilities, choices, scores) about an input
  | 'zdr'         // can be called with zero data retention (ModelInfo.privacy)
  | 'toolsStrict';
```

`ai.rerank` requires `rerank` and `ai.decide` requires `decision`.

## Request / Response Types

| API | Request | Response | Reference |
|-----|---------|----------|-----------|
| `ai.embed` | `EmbeddingRequest` | `EmbeddingResponse` | [EmbedAPI](/reference/ai/embed-api) |
| `ai.rerank` | `RerankRequest` | `RerankResponse` | [RerankAPI](/reference/ai/rerank-api) |
| `ai.decide` | `DecisionRequest` (`DecisionQuestion`) | `DecisionResponse` (`DecisionAnswer`) | [DecideAPI](/reference/ai/decide-api) |
| `ai.batch` | `Request[]` | `BatchJob` (`BatchResult`, `BatchStatus`) | [BatchAPI](/reference/ai/batch-api) |

## Configuration

### `AIConfig`

```typescript
interface AIConfig<TContext, TMetadata, TProviders> {
  defaultContext?: StrictPartial<TContext>;
  providedContext?: (ctx) => Promise<StrictPartial<TContext>>;
  defaultMetadata?: StrictPartial<TMetadata & AIBaseMetadata>;
  providedMetadata?: (meta) => Promise<StrictPartial<TMetadata> & AIBaseMetadata>;
  providers: TProviders;
  models?: ModelInfo[];
  modelOverrides?: ModelOverride[];
  modelHandlers?: ModelHandler[];
  modelSources?: ModelSource[];
  defaultWeights?: ModelSelectionWeights;
  weightProfiles?: Record<string, ModelSelectionWeights>;
  tokens?: TokenConfig;
  defaultCostPerMillionTokens?: number;
  maxOutputTokens?: boolean | number; // always send an output token limit: the model's, or this many (default off)
  fallbackEstimate?: number; // estimate for a paid or unpriced model that came to $0 (default $0.01)
}
```

Hooks are not part of the config; attach them with `ai.withHooks(hooks)`.

## Statistics

### `LibraryStats`

```typescript
interface LibraryStats {
  totalModels: number;
  modelsByProvider: Record<string, number>;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  averageCost: number;
  averageLatency: number;
}
```
