# Models & Selection

@aeye maintains a model registry and uses a weighted scoring algorithm to automatically select the best model for each request.

## Model Information

Every model is described by a `ModelInfo` object:

```typescript
interface ModelInfo {
  id: string;                          // e.g., 'gpt-5.4-mini', 'anthropic/claude-sonnet-4.5'
  provider: string;                    // e.g., 'openai', 'aws'
  name: string;                        // Human-readable name
  contextWindow: number;               // Max input tokens
  maxOutputTokens?: number;            // Max output tokens
  tier: ModelTier;                     // 'flagship' | 'efficient' | 'legacy' | 'experimental'
  capabilities: Set<ModelCapability>;  // What the model can do
  supportedParameters?: Set<ModelParameter>;
  pricing: ModelPricing;               // Cost per million tokens
  metrics?: ModelMetrics;              // Performance benchmarks
  reasoningEfforts?: ReasoningEffort[]; // Efforts the model accepts, lowest to highest (all when omitted)
  retiresAt?: string;                  // YYYY-MM-DD the provider stops serving it
  schema?: ModelSchema;                // Its JSON Schema dialects, strictness and exact limits (see below)
  providerOptions?: ModelProviderOptions; // What only its provider reads, e.g. providerOptions.anthropic
  embedding?: ModelEmbedding;        // Embedding models: native dimensions, dimensionRange, task prefixes ({ document, query })
  imageMask?: ModelImageMask;        // Image models: how an edit's mask reaches it ('real' | 'described' | 'dropped')
  privacy?: ModelPrivacy;              // Zero data retention: zdr, zdrBy, reason, zdrEndpoints
  maxQuestions?: number;               // Decision models: most questions per call
  maxRequestBytes?: number;            // Decision models: most bytes per request
  tokenizer?: ModelTokenizer;          // Tokenizer family
  strictFormat?: ResponseFormatType;   // Its strict tool inputs, overriding the provider's default
  batchOnly?: boolean;                 // Runs only in batches (ai.batch); never selected
  batchOf?: string;                    // For a batchOnly model, the id of the model it batches
  metadata?: Record<string, any>;      // Provider-specific data
}
```

Models whose `retiresAt` date has arrived are never selected, and neither are [batch-only models](/guides/batch#batch-only-models). A requested reasoning effort the model doesn't list in `reasoningEfforts` is clamped to the nearest one it does.

## Capabilities

Models declare their capabilities:

| Capability | Description |
|-----------|-------------|
| `chat` | Text chat completions |
| `tools` | Function/tool calling |
| `vision` | Image understanding |
| `files` | Document (e.g. PDF) understanding |
| `videoInput` | Video understanding |
| `hearing` | Audio input / speech-to-text |
| `json` | JSON output mode |
| `structured` | Schema-enforced output |
| `streaming` | Streaming responses |
| `reasoning` | Extended thinking |
| `image` | Image generation |
| `audio` | Audio output: text-to-speech, or a chat model that speaks |
| `embedding` | Text embeddings |
| `imageEmbedding` | Image embeddings |
| `crossModalEmbedding` | Text and image embeddings in one vector space |
| `rerank` | Ordering documents by relevance to a query |
| `decision` | Typed answers (probabilities, choices, scores) from decision models |
| `zdr` | Can be called with [zero data retention](/guides/zero-data-retention) (`privacy.zdr`) |
| `toolsStrict` | Strict tool inputs (in the model's data; also added by an explicit `strictFormat`) |

Chat infers what a request needs from its content and output: image parts require `vision`, audio `hearing`, video `videoInput`, and `modalities` of image or audio require `image` or `audio`. File parts only prefer `files`, since registries rarely record document support. `seed`, `verbosity`, and `serviceTier` are preferred parameters, never filters.

## Model Selection

### Automatic Selection

When no model is specified, @aeye uses weighted scoring:

```typescript
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'Hello' }],
});
// AI selected the best model based on defaultWeights
```

### Selection Weights

Four factors are scored and combined:

```typescript
interface ModelSelectionWeights {
  cost: number;         // Lower cost = higher score
  speed: number;        // Higher tokens/sec = higher score
  accuracy: number;     // Based on tier or metrics
  contextWindow: number; // Larger context = higher score (optional)
}
```

Default weights: `{ cost: 0.5, speed: 0.3, accuracy: 0.2 }`

### Selection Constraints

Narrow the candidate pool with metadata:

```typescript
const response = await ai.chat.get(
  { messages },
  {
    metadata: {
      // Required capabilities (model must have ALL)
      required: ['chat', 'tools', 'vision'],

      // Optional capabilities (bonus score if present)
      optional: ['streaming'],

      // Provider filtering
      providers: { allow: ['openai'], deny: ['replicate'] },

      // Context window constraints
      contextWindow: { min: 32000 },

      // Output token constraints
      outputTokens: { min: 4000 },

      // Pricing constraints
      pricing: {
        max: { text: { input: 10, output: 30 } }, // $/M tokens
      },

      // Model tier
      tier: 'flagship',

      // Custom weights for this request
      weights: { cost: 0.2, speed: 0.3, accuracy: 0.5 },

      // Only models that can be called with zero data retention
      zdr: true,
    },
  }
);
```

## Models API

Interact with the model registry directly:

```typescript
// List all available models
const all = ai.models.list();

// Get a specific model
const model = ai.models.get('gpt-5.4-mini');
const model2 = ai.models.get('openai/gpt-5.4-mini'); // with provider prefix
const model3 = ai.models.get('openrouter/openai/gpt-5.4-mini'); // OpenRouter's copy

// An id's first segment names the provider when one of that name is
// configured: with both OpenAI and OpenRouter, 'openai/gpt-5.4-mini' is
// OpenAI's model, and OpenRouter's is 'openrouter/openai/gpt-5.4-mini'.

// Search with scoring
const results = ai.models.search({
  required: ['chat', 'tools'],
  weights: { accuracy: 0.8, cost: 0.2 },
});

// Select the best match
const best = ai.models.select({
  required: ['chat', 'vision'],
});

// Refresh from providers and external sources
await ai.models.refresh();
```

## Model Overrides

Customize model properties without modifying providers:

```typescript
const ai = AI.with()
  .providers({ openai })
  .create({
    modelOverrides: [
      {
        modelPattern: /gpt-5\.5/,
        overrides: {
          pricing: { text: { input: 5, output: 30 } },
        },
      },
      {
        provider: 'openai',
        modelId: 'gpt-5.4-mini',
        overrides: {
          tier: 'efficient',
        },
      },
    ],
  });
```

## Model Sources

Fetch model information from external APIs:

```typescript
import { OpenRouterModelSource } from '@aeye/openrouter';

const ai = AI.with()
  .providers({ openrouter })
  .create({
    modelSources: [
      new OpenRouterModelSource({ apiKey: process.env.OPENROUTER_API_KEY }),
    ],
  });

// Models are fetched on first use or via refresh
await ai.models.refresh();
```

## Pre-built Model Registry

Use `@aeye/models` for static model definitions:

```typescript
import { models } from '@aeye/models';

const ai = AI.with()
  .providers({ openai, anthropic, google })
  .create({ models });
```

Every model in `@aeye/models` carries what its provider needs to know about it as data: its
capabilities and `supportedParameters`, its schema rules (`schema`) and its provider options
(`providerOptions`). Nothing is matched by model id at request time, so a model's own measured
limits and quirks reach the request. (`strictSupport`, the old pattern table, is now an empty,
deprecated array: splatting it still works and changes nothing.)

## Per-model schema rules and provider options

Two `ModelInfo` fields say exactly how a model is talked to:

- **`schema`**: the JSON Schema dialect of its tool arguments and of its structured output, whether
  each is sent strict, how output that isn't strict is delivered, the constraint keywords it
  enforces, and its exact limits. It names a base rule set (`'openai'`, `'anthropic'`, `'google'`,
  `'xai'`, `'ollama'`, `'lenient'`, …) and overrides it field by field.
- **`providerOptions`**: what only its provider reads, under the provider's name: for Claude the
  thinking kind, forced tool choice, mid-conversation system messages, prefill, `inference_geo`,
  fast mode and extra prices; for Gemini the model kind, thinking levels or budgets, explicit
  caching and image sizes; and so on. Each provider package types its own key.

General request settings stay in `supportedParameters`: the AI layer and every provider leave out
whatever a model doesn't list (sampling, penalties, seed, stop sequences, log probabilities,
reasoning, verbosity, service tier), so an unsupported setting is never put on the wire.

```typescript
import { models } from '@aeye/models';

const opus = models.find(m => m.provider === 'anthropic' && m.id === 'claude-opus-4-8')!;
opus.schema;
// { base: 'anthropic', limits: { requestProperties: 66 },
//   tools: { limits: { objectProperties: 38 } }, output: { limits: { objectProperties: 73 } } }
opus.providerOptions?.anthropic;
// { thinking: 'adaptive', thinkingOff: 'disabled', forcedToolChoice: true, midConversationSystem: true,
//   inferenceGeo: true, fastMode: 'beta', pricing: { cacheWrite1h: 10, fast: { input: 10, output: 50 } }, ... }
```

### Customizing them

Override either per model, when you register models or providers. `modelOverrides` merges
`schema`, `providerOptions`, `pricing` and `metadata` deeply, so you change one field and keep the
rest:

```typescript
import { AI } from '@aeye/ai';
import { AnthropicProvider } from '@aeye/anthropic';
import { models } from '@aeye/models';

const ai = AI.with()
  .providers({ anthropic: new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! }) })
  .create({
    models,
    modelOverrides: [
      {
        // Stay well under Opus 4.8's measured grammar ceiling, and never force a tool on it
        provider: 'anthropic',
        modelId: 'claude-opus-4-8',
        overrides: {
          schema: { limits: { requestProperties: 50 } },
          providerOptions: { anthropic: { forcedToolChoice: false } },
        },
      },
      {
        // Grok through OpenRouter: widen enums past 20 values to a string that lists them,
        // and send structured output without strict
        provider: 'openrouter',
        modelId: 'x-ai/grok-4.3',
        overrides: {
          schema: { tools: { limits: { enumSize: 20 } }, output: { strict: false } },
        },
      },
    ],
  });
```

The same fields work on models you list yourself (`models: [{ id, provider, ..., schema, providerOptions }]`)
and on the `ModelInfo` you hand a provider directly (`metadata: { model: info }`). A model with no
`schema` falls back to its `strictFormat` (a base name), then to the default its provider declares
(`anthropic` for `@aeye/anthropic`, `google` for `@aeye/google`, `openai` for `@aeye/openai`,
`ollama` for `@aeye/ollama`, `lenient` for OpenRouter and Bedrock), then to `lenient`. A model with
no `providerOptions` gets its provider's documented conservative defaults: features that aren't
known to be supported are not sent.

To add a dialect of your own, register its `Profile`s (`registerProfile`) and a base that names
them (`registerSchemaBase('acme', { tools: { dialect: 'acme-strict', loose: 'acme' } })`), then
set `schema: { base: 'acme' }` on its models.

### Regenerating the catalog

`@aeye/models` is generated: `scraped/<provider>.json` is what the scrapers read from each
provider's docs and APIs, and `overrides/<provider>.ts` holds family defaults, corrections and the
results the live test matrices measured. `npm run models:refresh` rescrapes, merges and prints what
changed; `npm run models:merge` regenerates from the committed snapshots without scraping. See the
[`@aeye/models` README](https://github.com/ClickerMonkey/aeye/blob/main/packages/models/README.md).
