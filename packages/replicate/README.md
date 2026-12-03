# @aeye/replicate

Replicate provider for the @aeye (AI TypeScript) framework. This package provides integration with Replicate's platform for running AI models in the cloud.

## Features

- **Thousands of Models**: Access to a vast library of open-source AI models
- **Model Transformers**: Flexible adapter system for handling model-specific schemas, with ready-made ones for about 300 models in `@aeye/models`
- **Multiple Capabilities**: Chat, image generation, editing and analysis, transcription, speech, and embeddings (text, and images with CLIP-style models)
- **Streaming**: Real-time streaming for supported models
- **Custom Models**: Deploy and use your own models

## Installation

```bash
npm install @aeye/replicate @aeye/ai @aeye/core replicate
```

Add `@aeye/models` for the ready-made transformers (`replicateTransformers`).

## Important Note

**Replicate has no consistent API** - each model has its own input/output schema. Every model you call needs a transformer (a `ModelTransformer` from `@aeye/ai`) registered under its `owner/name` id. It converts the @aeye request into the model's input and parses the model's output back. Calling a model without one throws before anything is sent.

## Quick Start

```typescript
import { AI } from '@aeye/ai';
import { ReplicateProvider } from '@aeye/replicate';
import { replicateTransformers } from '@aeye/models';

// Create provider with transformers
const replicate = new ReplicateProvider({
  apiKey: process.env.REPLICATE_API_KEY!,
  transformers: replicateTransformers, // keyed by "owner/name"
});

// Use with AI instance
const ai = AI.with()
  .providers({ replicate })
  .create();

// Make a request
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'Explain neural networks' }],
}, {
  metadata: { model: 'anthropic/claude-4-sonnet' },
});

console.log(response.content);
```

## Configuration

### Basic Configuration

```typescript
import { ReplicateProvider, type ReplicateConfig } from '@aeye/replicate';
import { replicateTransformers } from '@aeye/models';

const config: ReplicateConfig = {
  apiKey: process.env.REPLICATE_API_KEY!,
  transformers: {
    // Register transformers for the models you want to use
    'black-forest-labs/flux-schnell': replicateTransformers['black-forest-labs/flux-schnell'],
    'openai/whisper': replicateTransformers['openai/whisper'],
  },
};

const provider = new ReplicateProvider(config);
```

### Custom Base URL

```typescript
const provider = new ReplicateProvider({
  apiKey: process.env.REPLICATE_API_KEY!,
  baseUrl: 'https://custom.replicate.com', // Optional custom endpoint
  transformers: {
    // ... your transformers
  },
});
```

## Model Transformers

A `ReplicateTransformer` is a `ModelTransformer` from `@aeye/ai` with one entry per operation (`chat`, `imageGenerate`, `imageEdit`, `imageAnalyze`, `transcribe`, `speech`, `embed`). Each entry has `convertRequest(request, ctx)` (the @aeye request to the model's input), `parseResponse(output, ctx)` (the model's output to the @aeye response), and, for streaming, `parseChunk(event, ctx)`.

### Ready-made Transformers

```typescript
import { replicateTransformers } from '@aeye/models';

const provider = new ReplicateProvider({
  apiKey: process.env.REPLICATE_API_KEY!,
  transformers: replicateTransformers, // about 300 models: Flux, SDXL, Whisper, CLIP, Claude, ...
});
```

### Creating Custom Transformers

```typescript
import type { ReplicateTransformer } from '@aeye/replicate';

const llamaTransformer: ReplicateTransformer = {
  chat: {
    // @aeye Request -> Replicate model input
    convertRequest: async (request) => ({
      prompt: request.messages.map((m) => `${m.role}: ${m.content}`).join('\n'),
      max_tokens: request.maxTokens,
      temperature: request.temperature,
    }),
    // Replicate output -> @aeye Response
    parseResponse: async (output) => ({
      content: Array.isArray(output) ? output.join('') : String(output),
      finishReason: 'stop',
    }),
    // Optional: a streamed event -> @aeye Chunk
    parseChunk: async (event) => ({ content: String(event) }),
  },
};

const replicate = new ReplicateProvider({
  apiKey: process.env.REPLICATE_API_KEY!,
  transformers: { 'meta/meta-llama-3-70b-instruct': llamaTransformer },
});
```

See [Creating Model Transformers](#creating-model-transformers) for more.

## Usage Examples

### Chat Completions

```typescript
const response = await ai.chat.get({
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'What is machine learning?' },
  ],
}, {
  metadata: { model: 'anthropic/claude-4-sonnet' },
});

console.log(response.content);
```

### Streaming Chat

```typescript
for await (const chunk of ai.chat.stream({
  messages: [{ role: 'user', content: 'Write a story about a robot' }],
}, {
  metadata: { model: 'anthropic/claude-4-sonnet' },
})) {
  if (chunk.content) {
    process.stdout.write(chunk.content);
  }
}
```

Replicate models take no response format, so a schema `responseFormat` is delivered as text: the JSON Schema is appended to the system prompt and the request asks for plain text, which the caller (or a Prompt) parses.

### Image Generation

```typescript
const imageResponse = await ai.image.generate.get({
  prompt: 'A serene mountain landscape at sunset',
  size: '1024x1024',
}, {
  metadata: { model: 'black-forest-labs/flux-schnell' },
});

console.log('Generated image URL:', imageResponse.images[0].url);
```

### Audio Transcription

```typescript
import fs from 'fs';

const audioBuffer = fs.readFileSync('audio.mp3');

const transcription = await ai.transcribe.get({
  audio: audioBuffer,
}, {
  metadata: { model: 'openai/whisper' },
});

console.log('Transcription:', transcription.text);
```

### Direct API Usage

```typescript
const executor = replicate.createExecutor();

const response = await executor(
  {
    messages: [
      { role: 'user', content: 'Hello!' },
    ],
    temperature: 0.7,
    maxTokens: 500,
  },
  {},
  { model: 'anthropic/claude-4-sonnet' },
);
```

### List Available Models

`listModels()` reads a few featured collections (`text-to-image`, `image-to-text`, `text-to-speech`, `speech-to-text`). Each model's capabilities come from the collection it was listed under (`COLLECTION_CAPABILITIES`), never from its name; what a listing doesn't say comes from `@aeye/models`' Replicate data, merged over it by the registry. You can call any model by its `owner/name` whatever `listModels` returns.

```typescript
const models = await replicate.listModels();

models.forEach((model) => {
  console.log(`${model.id}`);
  console.log(`  Description: ${model.metadata?.description}`);
  console.log(`  Runs: ${model.metadata?.runCount}`);
  console.log(`  Capabilities: ${Array.from(model.capabilities).join(', ')}`);
});
```

### Search Models

You can search for models with the Replicate client directly:

```typescript
import Replicate from 'replicate';

const client = new Replicate({ auth: process.env.REPLICATE_API_KEY! });

const results = await client.models.search('text generation');

for (const model of results.results) {
  console.log(model.owner + '/' + model.name);
}
```

## Configuration Options

### ReplicateConfig

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `apiKey` | `string` | Yes | Replicate API key from https://replicate.com/account/api-tokens (passed to the SDK as `auth`; nothing reads `REPLICATE_API_KEY` for you) |
| `baseUrl` | `string` | No | Custom base URL for API endpoint |
| `transformers` | `Record<string, ReplicateTransformer>` | No | Transformers by `owner/name`; needed for every model you call |
| `hooks` | `ReplicateHooks` | No | `beforeRequest(request, input, ctx)` / `afterRequest(request, input, response, ctx)` / `onError(request, input, error, ctx)` for `chat`, `imageGenerate`, `imageEdit`, `imageAnalyze`, `transcribe`, `speech`, `embed`; `input` is the raw Replicate payload |
| `privacy` | `ProviderPrivacy` | No | Replicate has no zero data retention: with `requireZDR` every call is refused |

### ModelTransformer Interface

```typescript
interface ModelTransformer {
  chat?: {
    convertRequest?: (request: Request, ctx: AIContextAny) => Promise<object>;
    parseResponse?: (output: any, ctx: AIContextAny) => Promise<Omit<Response, 'model' | 'usage'>>;
    parseChunk?: (event: any, ctx: AIContextAny) => Promise<Chunk>;
  };
  imageGenerate?: { /* the same, with ImageGenerationRequest / ImageGenerationResponse / ImageGenerationChunk */ };
  imageEdit?: { /* ImageEditRequest */ };
  imageAnalyze?: { /* ImageAnalyzeRequest */ };
  transcribe?: { /* TranscriptionRequest / TranscriptionResponse / TranscriptionChunk */ };
  speech?: { convertRequest?; parseResponse? };
  embed?: { convertRequest?; parseResponse? };
}
```

Embedding transformers read the request's inputs with `embeddingInputs` / `embeddingTexts` / `singleEmbeddingInput` from `@aeye/ai`; CLIP-style models embed `{ image }` inputs too.

## Error Handling

The provider has no error classes of its own: errors from the `replicate` SDK propagate after `hooks.<operation>.onError`, and a model without a transformer for the operation throws before anything is sent.

```typescript
try {
  const response = await ai.chat.get({ messages: [{ role: 'user', content: 'Hi' }] }, {
    metadata: { model: 'meta/meta-llama-3-70b-instruct' },
  });
} catch (error) {
  if (error instanceof Error && error.message.includes('requires a ModelTransformer')) {
    console.error('Missing transformer - register one for this model');
  } else {
    console.error('Error:', error);
  }
}
```

## Model Format

Replicate models use the format `owner/model-name`:

- `anthropic/claude-4-sonnet`
- `black-forest-labs/flux-schnell`
- `openai/whisper`
- `andreasjansson/clip-features`

Version pinning is the transformer's responsibility (the provider calls `client.run('owner/name', { input })`).

## Best Practices

1. **Register Transformers**: Every model you call needs one
   ```typescript
   transformers: {
     'owner/model': myTransformer,
   }
   ```

2. **Cache Model Lists**: Replicate's model list is large
   ```typescript
   const models = await replicate.listModels();
   // Cache the results
   ```

3. **Monitor Usage**: Replicate charges per prediction; usage is whatever the transformer's `parseResponse` reports

4. **Test Transformers**: Verify transformer behavior with test data
   ```typescript
   const testRequest = { messages: [{ role: 'user' as const, content: 'test' }] };
   const input = await llamaTransformer.chat!.convertRequest!(testRequest, {});
   console.log('Model input:', input);
   ```

## Creating Model Transformers

Here's a complete example of a chat transformer:

```typescript
import type { ReplicateTransformer } from '@aeye/replicate';

export const myModelTransformer: ReplicateTransformer = {
  chat: {
    convertRequest: async (request) => {
      // Extract the last user message as the prompt
      const lastMessage = request.messages[request.messages.length - 1];
      const prompt = typeof lastMessage.content === 'string'
        ? lastMessage.content
        : lastMessage.content.map((c) => String(c.content)).join(' ');

      // Build model-specific input
      return {
        prompt,
        temperature: request.temperature ?? 0.7,
        max_length: request.maxTokens ?? 500,
        top_p: request.topP,
        stop_sequences: Array.isArray(request.stop)
          ? request.stop
          : request.stop
            ? [request.stop]
            : undefined,
      };
    },

    parseResponse: async (output: string[]) => ({
      // Combine the output array into a single string
      content: output.join(''),
      finishReason: 'stop',
    }),

    parseChunk: async (event: string) => ({
      content: event,
    }),
  },
};
```

`response.model` is stamped by the provider, so `parseResponse` leaves out `model` and `usage`.

## API Reference

### ReplicateProvider

**Constructor**: `new ReplicateProvider(config: ReplicateConfig)`

**Methods**:
- `createExecutor(config?)` / `createStreamer(config?)` - Chat through the model's `chat` transformer
- `listModels(config?)` - List models from a few featured Replicate collections
- `checkHealth(config?)` - Whether the API answers
- `generateImage` / `generateImageStream` - Generate images
- `editImage` / `editImageStream` - Edit images
- `analyzeImage` / `analyzeImageStream` - Image analysis
- `transcribe` / `transcribeStream` - Transcribe audio
- `speech` - Generate speech
- `embed` - Generate embeddings

**Exports**: `ReplicateProvider`, `ReplicateConfig`, `ReplicateTransformer`, `ReplicateHooks`, `ReplicateHookObject`, `ReplicateModel`, `convertReplicateModel`, `COLLECTION_CAPABILITIES`.

## Supported Features

- ✅ Chat completions (with transformers)
- ✅ Streaming (model-dependent)
- ✅ Image generation, editing and analysis (with transformers)
- ✅ Audio transcription and speech (with transformers)
- ✅ Embeddings (with transformers)
- ✅ Custom models
- ❌ Function calling (model-dependent)
- ❌ Structured outputs (the schema goes in the prompt)

Feature availability depends on the specific model and transformer.

## Finding Models

Browse available models at:
- https://replicate.com/explore

Popular model categories:
- **Language Models**: Llama, Mistral, Mixtral, etc.
- **Image Generation**: SDXL, Flux, ControlNet, etc.
- **Audio**: Whisper, MusicGen, etc.
- **Video**: Stable Video Diffusion, etc.
- **Image Enhancement**: Upscaling, face restoration, etc.

## Getting an API Key

1. Visit https://replicate.com
2. Create an account or sign in
3. Navigate to https://replicate.com/account/api-tokens
4. Generate a new API token
5. Store it securely in your environment variables

## Related Packages

- **[@aeye/core](../core)**: Core @aeye framework types and interfaces
- **[@aeye/ai](../ai)**: AI abstractions and utilities
- **[@aeye/openai](../openai)**: OpenAI provider
- **[@aeye/anthropic](../anthropic)**: Anthropic Claude provider
- **[@aeye/openrouter](../openrouter)**: Multi-provider gateway

## Links

- [Replicate Website](https://replicate.com)
- [Replicate Documentation](https://replicate.com/docs)
- [Replicate Models](https://replicate.com/explore)
- [Replicate API Reference](https://replicate.com/docs/reference/http)
- [Replicate Pricing](https://replicate.com/pricing)

## License

GPL-3.0

## Contributing

Contributions are welcome, especially new model transformers! Please see the main [@aeye repository](https://github.com/ClickerMonkey/aeye) for contribution guidelines.

### Contributing Transformers

Ready-made transformers live in `@aeye/models` (`packages/models/src/transformers/replicate/`, one file per model, collected in `replicateTransformers`). To contribute one, add a file there, register it in that folder's `index.ts`, add tests, and submit a pull request.

## Support

For issues and questions:
- GitHub Issues: https://github.com/ClickerMonkey/aeye/issues
- Documentation: https://github.com/ClickerMonkey/aeye
- Replicate Discord: https://discord.gg/replicate

## Zero data retention

Replicate keeps every API prediction's inputs, outputs and logs for an hour and offers no zero data retention: a call that requires it (`metadata.zdr`, `privacy.requireZDR`) is refused with `ZDRError`.
