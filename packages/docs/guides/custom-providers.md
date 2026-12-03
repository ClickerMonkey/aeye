# Custom Providers

Create custom providers for OpenAI-compatible APIs or build entirely new provider implementations.

## OpenAI-Compatible APIs

The simplest approach — use `OpenAIProvider` with a custom `baseURL`:

```typescript
import { OpenAIProvider } from '@aeye/openai';

const custom = new OpenAIProvider({
  apiKey: process.env.CUSTOM_API_KEY!,
  baseURL: 'https://api.custom-provider.com/v1',
});

const ai = AI.with()
  .providers({ custom })
  .create();
```

This works with services like Azure OpenAI, Together AI, Groq, Ollama, LM Studio, and others.

## Extending OpenAIProvider

For more control, extend the class:

```typescript
import { OpenAIProvider, OpenAIConfig } from '@aeye/openai';
import OpenAI from 'openai';

class MyProvider extends OpenAIProvider {
  readonly name = 'my-provider';

  protected createClient(config: OpenAIConfig) {
    return new OpenAI({
      apiKey: config.apiKey,
      baseURL: 'https://my-api.example.com/v1',
      defaultHeaders: {
        'X-Custom-Header': 'value',
      },
    });
  }
}
```

## Custom Provider from Scratch

Implement the `Provider` interface for non-OpenAI-compatible services. An executor and a streamer get `(request, ctx, metadata, signal)`; the selected model's `ModelInfo` arrives as `metadata.model`.

```typescript
import { isModelInfo } from '@aeye/ai';
import type { Provider, ModelInfo, AIContextAny, AIMetadataAny } from '@aeye/ai';
import { prepareRequest, sentTools, sentOutput } from '@aeye/core';
import type { Executor, Streamer, Request } from '@aeye/core';

class CustomProvider implements Provider<{ apiKey: string }> {
  readonly name = 'custom';
  readonly config: { apiKey: string };

  constructor(config: { apiKey: string }) {
    this.config = config;
  }

  async checkHealth(): Promise<boolean> {
    return true;
  }

  createExecutor(): Executor<AIContextAny, AIMetadataAny> {
    return async (request: Request, ctx, metadata, signal) => {
      const model = metadata?.model && isModelInfo(metadata.model) ? metadata.model : undefined;
      // Plan every schema of the request for this model (see below)
      const sent = await prepareRequest(request, model, { speaks: new Set(['openai']) });
      const result = await callMyAPI({
        messages: sent.messages,
        tools: sentTools(sent),          // [{ name, description, parameters (JSON Schema), strict }]
        output: sentOutput(sent),        // { schema, strict } | undefined
      }, signal);
      return {
        content: result.text,
        finishReason: 'stop',
        model: model ?? 'my-model',
        usage: { text: { input: result.inputTokens, output: result.outputTokens } },
      };
    };
  }

  createStreamer(): Streamer<AIContextAny, AIMetadataAny> {
    return async function* (request, ctx, metadata, signal) {
      // Yield chunks as they arrive
      let content = '';
      for await (const part of streamMyAPI(request, signal)) {
        content += part.text;
        yield { content: part.text };
      }
      yield { finishReason: 'stop' };
      return { content, finishReason: 'stop', model: 'my-model' };
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [{
      id: 'my-model',
      provider: 'custom',
      name: 'My Custom Model',
      contextWindow: 8192,
      maxOutputTokens: 4096,
      tier: 'flagship',
      capabilities: new Set(['chat', 'streaming']),
      supportedParameters: new Set(['temperature', 'maxTokens']),
      pricing: { text: { input: 1, output: 2 } },
    }];
  }
}
```

### Sending schemas

A request's tool `parameters` and `responseFormat.type` are bound [`@aeye/schema`](./schemas.md) schemas, not JSON Schema. `prepareRequest(request, model, { speaks })` renders them in the model's dialect (from `ModelInfo.schema`; `speaks` lists the families your API takes, others get lenient schemas), fits them to the request's limits, pins the plan so the prompt decodes the answer through it, and moves an output that must go as prompt text into the system message. Send `sentTools(sent)` and `sentOutput(sent)`. An API without structured output can call `deliverSchema(request, 'prompt')` instead. See [Schema Utilities](/reference/core/schema).

### Zero data retention

A provider without `zdrRefusal` is never called when a call requires [zero data retention](./zero-data-retention.md). Implement `zdrRefusal(model, config)` (why a model can't be called with ZDR, or `undefined`; the `zdrRefusal(model, policy)` helper from `@aeye/ai` reads `ModelInfo.privacy` over your policy) and, if your config can require it, `requiresZDR(config)`.

## Registering Custom Models

If your provider doesn't implement `listModels`, register models manually:

```typescript
const ai = AI.with()
  .providers({ custom })
  .create({
    models: [{
      id: 'my-model-v2',
      provider: 'custom',
      name: 'My Model v2',
      contextWindow: 32000,
      maxOutputTokens: 8000,
      tier: 'flagship',
      capabilities: new Set(['chat', 'tools', 'streaming']),
      supportedParameters: new Set(['temperature', 'maxTokens', 'topP']),
      pricing: { text: { input: 2, output: 6 } },
    }],
  });
```

## Local Models (Ollama)

```typescript
const ollama = new OpenAIProvider({
  apiKey: 'ollama', // Ollama doesn't need a real key
  baseURL: 'http://localhost:11434/v1',
});

const ai = AI.with()
  .providers({ ollama })
  .create({
    models: [{
      id: 'llama3',
      provider: 'ollama',
      name: 'Llama 3',
      contextWindow: 8192,
      maxOutputTokens: 4096,
      tier: 'efficient',
      capabilities: new Set(['chat', 'streaming']),
      supportedParameters: new Set(['temperature']),
      pricing: { text: { input: 0, output: 0 } }, // free!
    }],
  });
```
