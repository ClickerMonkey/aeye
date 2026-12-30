# Model Registry

The `ModelRegistry` class manages model registration, search, scoring, and selection.

## Key Types

### `ModelInfo`

```typescript
interface ModelInfo<TProvider = string> {
  id: string;
  provider: TProvider;
  name: string;
  contextWindow: number;
  maxOutputTokens?: number;
  tier: ModelTier;
  capabilities: Set<ModelCapability>;
  supportedParameters?: Set<ModelParameter>;
  pricing: ModelPricing;
  metrics?: ModelMetrics;
  tokenizer?: ModelTokenizer;
  strictFormat?: ProfileFamily | 'none';   // shorthand for schema: { base }
  schema?: ModelSchema;                     // the schema dialects and limits it reads (@aeye/schema)
  providerOptions?: ModelProviderOptions;   // what only one provider reads, under its name
  embedding?: ModelEmbedding;               // vector size, dimensions, task prefixes
  imageMask?: ModelImageMask;               // how an image edit's mask reaches the model
  privacy?: ModelPrivacy;                   // zero data retention
  maxQuestions?: number;                    // decision models: questions per request
  maxRequestBytes?: number;
  reasoningEfforts?: ReasoningEffort[]; // accepted efforts, lowest to highest (all when omitted)
  retiresAt?: string;                   // YYYY-MM-DD; retired models are never selected
  batchOnly?: boolean;                  // runs only in batches (ai.batch)
  batchOf?: string;                     // the model a batchOnly model batches
  metadata?: Record<string, any>;
}
```

A `batchOnly` model is never selected. `providedModels(includeBatchOnly?)` leaves such models out unless asked, and `getBatchVariant({ id, provider })` finds the batch-only model whose `batchOf` is that model. See [batch-only models](../../guides/batch.md#batch-only-models).

### `ModelCapability`

```typescript
type ModelCapability =
  | 'chat' | 'tools' | 'vision' | 'files' | 'videoInput' | 'hearing'
  | 'json' | 'structured' | 'streaming' | 'reasoning'
  | 'image' | 'audio' | 'embedding' | 'imageEmbedding' | 'crossModalEmbedding'
  | 'rerank' | 'decision' | 'zdr'
  | 'toolsStrict';
```

### `ModelTier`

```typescript
type ModelTier = 'flagship' | 'efficient' | 'legacy' | 'experimental';
```

### `ModelPricing`

```typescript
interface ModelPricing {
  text?: { input?: number; output?: number; cached?: number; cacheWrite?: number; cacheWriteLong?: number };
  audio?: { input?: number; output?: number; perSecond?: number };
  image?: {
    input?: number;
    tokens?: number; // per 1M output image tokens (GPT Image 2 and later)
    output?: Array<{ quality: string; sizes: Array<{ width: number; height: number; cost: number }> }>; // per image
  };
  reasoning?: { input?: number; output?: number; cached?: number };
  embeddings?: { cost?: number; perImage?: number };
  tools?: Partial<Record<HostedToolType, number>>; // per hosted tool call
  perRequest?: number;
}
```

Prices are in **dollars per million tokens** (text, reasoning, embeddings, image tokens). `tools` is per call and `perRequest` per request. When a model has no reasoning price, reasoning tokens bill as output; unpriced cache reads and writes bill as input.

### `ModelMetrics`

```typescript
interface ModelMetrics {
  tokensPerSecond?: number;         // generation speed
  timeToFirstToken?: number;        // ms
  averageRequestDuration?: number;  // ms
  accuracyScore?: number;           // 0-1
  requestCount?: number;
  successCount?: number;
  failureCount?: number;
  lastUpdated?: Date;
}
```

### `ModelSelectionWeights`

```typescript
interface ModelSelectionWeights {
  cost: number;
  speed: number;
  accuracy: number;
  contextWindow?: number;
}
```

### `ScoredModel`

```typescript
interface ScoredModel<TProvider = string> {
  model: ModelInfo<TProvider>;
  score: number;
  matchedRequired: ModelCapability[];
  matchedOptional: ModelCapability[];
  missingRequired: ModelCapability[];
}
```

### `SelectedModel`

```typescript
interface SelectedModel<TProviders, TProviderName> {
  model: ModelInfo<TProviderName>;
  provider: TProviders[TProviderName];
  providerConfig?: TProviders[TProviderName]['config'];
  score: number;
}
```

### `ModelParameter`

```typescript
type ModelParameter =
  // chat
  | 'maxTokens' | 'temperature' | 'topP' | 'frequencyPenalty' | 'presencePenalty'
  | 'stop' | 'seed' | 'responseFormat' | 'structuredOutput'
  | 'tools' | 'toolsStrict' | 'toolChoice' | 'logitBias' | 'logProbabilities'
  | 'reason' | 'verbosity' | 'serviceTier'
  // image
  | 'imageBackground' | 'imageMultiple' | 'imageFormat' | 'imageStream' | 'imageStyle'
  // embedding, transcription, speech
  | 'embeddingDimensions'
  | 'transcribeStream' | 'transcribePrompt' | 'transcribeLive'
  | 'speechInstructions';
```

### `ModelOverride`

```typescript
interface ModelOverride<TProvider = string> {
  provider?: TProvider;
  modelId?: string;
  modelPattern?: RegExp;
  overrides: Partial<Omit<ModelInfo, 'id' | 'provider'>>;
}
```

### `ModelSource`

```typescript
interface ModelSource {
  name: string;
  fetchModels(config?: any): Promise<ModelInfo[]>;
}
```

## Scoring Algorithm

See [Model Selection guide](/guides/model-selection) for the full scoring algorithm explanation.
