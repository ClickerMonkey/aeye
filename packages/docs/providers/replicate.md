# Replicate Provider

Replicate runs open-source AI models in the cloud with a flexible adapter system.

## Installation

```bash
npm install @aeye/replicate replicate
```

## Configuration

```typescript
import { ReplicateProvider } from '@aeye/replicate';
import { replicateTransformers } from '@aeye/models';

const replicate = new ReplicateProvider({
  apiKey: process.env.REPLICATE_API_KEY!,
  transformers: replicateTransformers,  // model adapters
  hooks: {
    chat: {
      beforeRequest: (request, input, ctx) => {},
      afterRequest: (request, input, response, ctx) => {},
      onError: (request, input, error, ctx) => {},
    },
  },
});
```

## Model Adapters (Transformers)

Replicate models have diverse input/output schemas. Transformers adapt them to @aeye's unified interface:

```typescript
import { replicateTransformers } from '@aeye/models';

// Pre-built adapters for popular models
const replicate = new ReplicateProvider({
  apiKey: '...',
  transformers: replicateTransformers,
});
```

The `@aeye/models` package includes adapters for hundreds of Replicate models.

## Capabilities

| Capability | Models |
|-----------|--------|
| Chat | Llama 3, Mistral, etc. |
| Image Generation | SDXL, Flux, Stable Diffusion |
| Transcription | Whisper |
| Speech | Bark, etc. |
| Embeddings | E5, CLIP (text and images in one space), etc. |
| Image analysis and editing | BLIP, Kosmos, etc. |

Each operation works only for models with a transformer for it. `listModels()` reads a few featured collections and gives each model the capabilities its collection says (`COLLECTION_CAPABILITIES`), never read from the model's name.

## Usage

```typescript
const ai = AI.with()
  .providers({ replicate })
  .create();

// Chat with an open-source model
const response = await ai.chat.get(
  { messages },
  { metadata: { model: 'meta/meta-llama-3-70b-instruct' } }
);
```

Replicate models take no response format, so a schema `responseFormat` is delivered in the prompt: its JSON Schema is appended to the system prompt and the response is parsed from plain text.

## Error Types

Replicate has no error classes of its own: errors from the `replicate` SDK propagate after `hooks.<operation>.onError`, and calling a model without a transformer for the operation throws before anything is sent.

## Zero data retention

Replicate keeps every API prediction's inputs, outputs and logs for an hour and offers no zero data retention: a call that requires it (`metadata.zdr`, `privacy.requireZDR`) is refused with `ZDRError`.

## Version Pinning

Replicate models can be pinned to specific versions for reproducibility. This is handled through the transformer configuration.
