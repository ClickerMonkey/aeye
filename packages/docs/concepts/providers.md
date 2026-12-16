# Providers

Providers are the bridge between @aeye and AI services. Each provider implements a common interface and handles the specifics of communicating with its respective API.

## Provider Interface

Every provider implements the `Provider` interface:

```typescript
interface Provider<TConfig = any> {
  readonly name: string;
  readonly config: TConfig;
  priority?: number;                // 0 = highest, default 10
  defaultMetadata?: Partial<AIBaseMetadata>;
  checkHealth(): Promise<boolean>;  // Health check (required)

  // Capabilities (optional — implement what the service supports)
  createExecutor?(): Executor;     // Non-streaming chat
  createStreamer?(): Streamer;     // Streaming chat
  generateImage?(): Function;      // Image generation
  generateImageStream?(): Function; // Image generation, streamed
  editImage?(): Function;          // Image editing
  editImageStream?(): Function;    // Image editing, streamed
  analyzeImage?(): Function;       // Image analysis
  analyzeImageStream?(): Function; // Image analysis, streamed
  speech?(): Function;             // Text-to-speech
  transcribe?(): Function;         // Speech-to-text
  transcribeStream?(): Function;   // Speech-to-text, text streamed out
  transcribeLive?(): Function;     // Speech-to-text, audio streamed in and text out
  embed?(): Function;              // Embeddings
  rerank?(): Function;             // Document reranking
  decide?(): Function;             // Decisions
  submitBatch?(): Function;        // Batches of chat requests
  getBatch?(): Function;           // Batch status and results
  listModels?(): Promise<ModelInfo[]>; // Model discovery
  zdrRefusal?(model): string | undefined; // why a model can't be called with zero data retention
  requiresZDR?(): boolean;             // the config requires ZDR for every call
}
```

## Available Providers

| Provider | Package | Capabilities |
|----------|---------|-------------|
| [OpenAI](/providers/openai) | `@aeye/openai` | Chat, Vision, Images, Speech, Transcription, Embeddings, Decisions, Batches, Reasoning |
| [Anthropic](/providers/anthropic) | `@aeye/anthropic` | Claude: chat, vision, PDFs, tools, structured output, thinking, prompt caching, web search/fetch, code execution, MCP, batches, token counting, files |
| [OpenRouter](/providers/openrouter) | `@aeye/openrouter` | Multi-provider access to hundreds of models, plus reranking, decisions, and batches |
| [Ollama](/providers/ollama) | `@aeye/ollama` | Local models: chat, vision, embeddings, decisions (System One) |
| [Replicate](/providers/replicate) | `@aeye/replicate` | Open-source models with adapter system |
| [AWS Bedrock](/providers/aws) | `@aeye/aws` | Claude, Llama, Mistral, Titan, Stability AI; transcription with Voxtral, live with Nova Sonic |
| [Google Gemini](/providers/google) | `@aeye/google` | Gemini API and Vertex AI: chat, vision, tools, structured output, thinking, images, speech, embeddings |
| [Custom](/providers/custom) | `@aeye/openai` | Any OpenAI-compatible API |

## Capability Detection

@aeye automatically detects what each provider can do based on which methods it implements:

```typescript
// These capabilities are detected automatically:
// chat, streaming, vision, image, audio, hearing,
// embedding, rerank, decision, tools, json, structured, reasoning, zdr
```

This information feeds into [model selection](/concepts/models) — a model is only considered if its provider supports the required capabilities.

## Provider Priority

When multiple providers offer the same model, the first provider registered takes priority:

```typescript
const ai = AI.with()
  .providers({
    openai,      // highest priority
    openrouter,  // second
    aws,         // third
  })
  .create();
```

## Provider Hooks

Each provider supports its own hook system for intercepting requests at the provider level:

```typescript
const openai = new OpenAIProvider({
  apiKey: '...',
  hooks: {
    chat: {
      beforeRequest: (request, params, ctx, metadata) => {
        console.log('OpenAI request:', params);
      },
      afterRequest: (request, response, responseComplete, ctx, metadata) => {
        console.log('OpenAI response:', responseComplete);
      },
      onError: (request, params, error, ctx, metadata) => {
        console.error('OpenAI error:', error);
      },
    },
  },
});
```

These are separate from [AI-level hooks](/concepts/hooks), which fire for all providers.

## Privacy

Every provider config takes `privacy: { requireZDR?, zdrAccount? }`: require [zero data retention](/guides/zero-data-retention) for every call through the provider, and say whether the account has a ZDR arrangement with it (needed by OpenAI, Anthropic and Bedrock).
