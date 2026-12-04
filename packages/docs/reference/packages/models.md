# @aeye/models

A static catalog of `ModelInfo` for OpenAI, OpenRouter, Replicate, AWS Bedrock, Anthropic and Google Gemini: prices, limits, capabilities, parameters, schema rules (`schema`), provider options (`providerOptions`), zero data retention (`privacy`) and embedding sizes (`embedding`). Providers read this data, so nothing about a model is decided by matching its id.

```bash
npm install @aeye/models
```

```typescript
import { AI } from '@aeye/ai';
import { models } from '@aeye/models';

const ai = AI.with().providers({ openai }).create({ models });
```

## Exports

| Export | Description |
|---|---|
| `models` | Every provider's models |
| `openaiModels`, `openrouterModels`, `anthropicModels`, `googleModels`, `awsModels`, `replicateModels` | One provider's models |
| `replicateTransformers` | Adapters for Replicate's per-model APIs, for `ReplicateConfig.transformers` |
| `transformers` | All generated transformers |
| `strictSupport` | Model overrides marking strict-mode support, for `modelOverrides` |

```typescript
import { replicateTransformers } from '@aeye/models';
import { ReplicateProvider } from '@aeye/replicate';

const replicate = new ReplicateProvider({ apiKey: '...', transformers: replicateTransformers });
```

## Changing a model

`modelOverrides` is applied on top of the catalog and merges deeply, so you can change one field:

```typescript
const custom = AI.with().providers({ openai }).create({
  models,
  modelOverrides: [{ modelId: 'gpt-5.4-mini', overrides: { tier: 'flagship' } }],
});
```

Models marked `batchOnly` (OpenRouter's `:batch` variants) are used only through [batches](../../guides/batch.md#batch-only-models).

## Keeping it current

The catalog is generated from scraped snapshots plus override files; the [package README](https://github.com/ClickerMonkey/aeye/tree/main/packages/models) describes `models:refresh`, `models:merge` and live measuring.
