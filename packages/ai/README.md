# @aeye/ai

> **Multi-provider AI library with intelligent model selection, type-safe context management, and comprehensive hooks system.**

The `@aeye/ai` package is the main AI library built on `@aeye/core`, providing a unified interface for working with multiple AI providers with automatic model selection, cost tracking, and extensible architecture.

```ts
import { AI } from '@aeye/ai';
import { OpenAIProvider } from '@aeye/openai';
import { a } from '@aeye/core';

const openai = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! });

const ai = AI.with<MyContext>()
  .providers({ openai })
  .create({ /* defaultContext, providedContext, defaultWeights, ... */ })
  .withHooks({ /* beforeRequest, afterRequest, afterBatch, onError, ... */ });

// Low-level APIs
ai.chat.get(request, ctx?)           // or .stream(request, ctx?)
ai.image.generate.get(request, ctx?) // or .stream(request, ctx?)
ai.image.edit.get(request, ctx?)     // or .stream(request, ctx?)
ai.image.analyze.get(request, ctx?)  // or .stream(request, ctx?)
ai.transcribe.get(request, ctx?)     // or .stream(request, ctx?)
ai.speech.get(request, ctx?)         // or .stream(request, ctx?)
ai.embed.get(request, ctx?)
ai.rerank.get(request, ctx?)         // order documents by relevance
ai.decide.get(request, ctx?)         // typed answers from decision models
ai.batch.submit(requests, ctx)       // .get(job, ctx), .wait(job, ctx, options?)
ai.models.list()  // .get(id), .search(criteria), .select(criteria), .refresh()

// Components bound to this AI instance
const myTool   = ai.tool({ name, description, schema, call, ... });
const myPrompt = ai.prompt({ name, description, content, tools, schema, ... });
const myAgent  = ai.agent({ name, description, refs, call });

myTool.run(input, ctx?)
myPrompt.run(input, ctx?)                    // streaming generator
myPrompt.get('result', input, ctx?)          // awaitable result
myPrompt.get('stream', input, ctx?)          // stream all events
myPrompt.get('streamContent', input, ctx?)   // stream text only
myAgent.run(input, ctx?)
```

## Features

- **Multi-Provider Support**: Single interface for OpenAI, OpenRouter, Replicate, AWS Bedrock, and custom providers
- **Intelligent Model Selection**: Automatic model selection based on capabilities, cost, speed, and quality
- **Type-Safe Context**: Strongly-typed context and metadata with compiler validation
- **Comprehensive APIs**: Chat, Image Generation/Analysis/Editing, Speech Synthesis, Transcription, Embeddings, Reranking, Decisions, Batches
- **Lifecycle Hooks**: Intercept and modify operations at every stage
- **Cost Tracking**: Automatic token usage and cost calculation, with estimates a budget can hold
- **Zero Data Retention**: `metadata.zdr` selects only models that can be called with nothing kept
- **Streaming Support**: Full streaming support across all compatible capabilities
- **Model Registry**: Centralized model management with external sources (OpenRouter, etc.)
- **Extensible**: Custom providers, model handlers, and transformers

## Table of Contents

- [Installation](#installation)
- [Quick Start](#quick-start)
- [Architecture](#architecture)
- [Core Concepts](#core-concepts)
- [API Reference](#api-reference)
  - [Chat API](#chat-api)
  - [Image API](#image-api)
  - [Speech API](#speech-api)
  - [Transcribe API](#transcribe-api)
  - [Embed API](#embed-api)
  - [Rerank API](#rerank-api)
  - [Decide API](#decide-api)
  - [Batch API](#batch-api)
  - [Models API](#models-api)
- [Tools, Prompts & Agents](#tools-prompts--agents)
- [Advanced Features](#advanced-features)
  - [Custom Context & Metadata](#custom-context--metadata)
  - [Lifecycle Hooks](#lifecycle-hooks)
  - [Model Selection](#model-selection)
  - [Zero Data Retention](#zero-data-retention)
  - [Cost Tracking & Estimates](#cost-tracking--estimates)
  - [Model Sources](#model-sources)
  - [Custom Providers](#custom-providers)
  - [Extending AI Instances](#extending-ai-instances)
- [Examples](#examples)

## Installation

```bash
npm install @aeye/ai @aeye/core
```

You'll also need provider packages:

```bash
npm install @aeye/openai openai       # OpenAI
npm install @aeye/openrouter          # OpenRouter
npm install @aeye/replicate replicate # Replicate
npm install @aeye/aws                 # AWS Bedrock
```

## Quick Start

```typescript
import { AI } from '@aeye/ai';
import { OpenAIProvider } from '@aeye/openai';
import { OpenRouterProvider } from '@aeye/openrouter';

const openai = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! });
const openrouter = new OpenRouterProvider({ apiKey: process.env.OPENROUTER_API_KEY! });

const ai = AI.with()
  .providers({ openai, openrouter })
  .create();

// Simple chat completion
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'What is TypeScript?' }]
});
console.log(response.content);

// Streaming
for await (const chunk of ai.chat.stream({
  messages: [{ role: 'user', content: 'Write a poem' }]
})) {
  if (chunk.content) {
    process.stdout.write(chunk.content);
  }
}
```

## Architecture

```mermaid
graph TD
    AI["<b>AI Class</b><br/>Context Management<br/>Model Registry<br/>Lifecycle Hooks"]
    APIs["<b>APIs</b><br/>Chat · Image<br/>Speech · Embed"]
    Registry["<b>Registry</b><br/>Models · Search · Select"]
    Providers["<b>Providers</b><br/>OpenAI · OpenRouter<br/>Replicate · AWS · Custom"]

    AI --> APIs
    AI --> Registry
    Registry --> Providers
    APIs --> Providers
```

## Core Concepts

### Context

Context is data passed through your entire AI operation:

- **Default Context**: Static values provided at AI creation via `defaultContext`
- **Provided Context**: Async-loaded values (e.g., from a database) via `providedContext`
- **Required Context**: Values that must be supplied per-call

```typescript
interface AppContext {
  userId: string;
  user?: User;       // loaded by providedContext
  db?: Database;     // loaded by providedContext
}

const ai = AI.with<AppContext>()
  .providers({ openai })
  .create({
    providedContext: async (ctx) => ({
      user: await db.users.findById(ctx.userId!),
      db,
    }),
  });

// At call time only userId is required — the rest is loaded automatically
const response = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Hi!' }] },
  { userId: 'user123' }
);
```

### Metadata

Metadata controls model selection and per-request configuration:

```typescript
interface AppMetadata {
  priority: 'cost' | 'speed' | 'quality';
}

const ai = AI.with<{}, AppMetadata>()
  .providers({ openai, openrouter })
  .create({
    defaultMetadata: { priority: 'cost' },
  });

// Override per request via context
const response = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Hello' }] },
  {
    metadata: {
      model: 'openai/gpt-4o',        // pin a specific model
      weights: { cost: 0.2, speed: 0.3, accuracy: 0.5 },
      priority: 'quality',
    },
  }
);
```

## API Reference

### Chat API

**`chat.get(request, ctx?)`** — Non-streaming chat completion.

```typescript
const response = await ai.chat.get({
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Hello!' },
  ],
  temperature: 0.7,
  maxTokens: 1024,
});

console.log(response.content);
console.log(response.usage?.text?.input, 'input tokens');
console.log(response.usage?.text?.output, 'output tokens');
console.log(response.usage?.cost, 'cost in dollars');
console.log(response.finishReason); // 'stop' | 'length' | 'tool_calls' | ...
```

**`chat.stream(request, ctx?)`** — Streaming chat completion.

```typescript
for await (const chunk of ai.chat.stream({
  messages: [{ role: 'user', content: 'Count to 10' }]
})) {
  if (chunk.content) {
    process.stdout.write(chunk.content);
  }
  if (chunk.finishReason) {
    console.log('\nFinished:', chunk.finishReason);
  }
}
```

**Vision:**

```typescript
const response = await ai.chat.get({
  messages: [{
    role: 'user',
    content: [
      { type: 'text', content: 'What is in this image?' },
      { type: 'image', content: 'https://example.com/image.jpg' },
    ],
  }],
});
// vision capability is detected automatically from the message content
```

**Reasoning:**

```typescript
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'Solve step by step: 15! / 13!' }],
  reason: { effort: 'low' },
});
console.log(response.reasoning?.content);
```

The effort is clamped to the nearest one the model accepts (`clampReasoningEffort`), and reasoning asked for stays on: `none` is only sent when asked for or when nothing else is accepted. Keep the assistant message's `reasoning` in the conversation: each provider replays only the reasoning it produced (`Reasoning.provider`) or that names none, so a conversation can move between providers. See the [reasoning guide](../docs/guides/reasoning.md).

### Image API

**`image.generate.get(request, ctx?)`** — Generate images from a text prompt.

```typescript
const response = await ai.image.generate.get({
  prompt: 'A futuristic city at sunset',
  n: 2,
  size: '1024x1024',
  quality: 'high',
});

for (const image of response.images) {
  console.log(image.url ?? image.b64_json);
}
```

**`image.edit.get(request, ctx?)`** — Edit an image with inpainting.

```typescript
import fs from 'fs';

const response = await ai.image.edit.get({
  prompt: 'Add a sunset in the background',
  image: fs.readFileSync('photo.png'),
  mask: fs.readFileSync('mask.png'),
  size: '1024x1024',
});
```

**`image.analyze.get(request, ctx?)`** — Analyze image content (uses a vision chat model).

```typescript
const response = await ai.image.analyze.get({
  prompt: 'Describe this image in detail',
  images: ['https://example.com/photo.jpg'],
});
console.log(response.content);
```

### Speech API

**`speech.get(request, ctx?)`** — Text-to-speech synthesis.

```typescript
import fs from 'fs';

const response = await ai.speech.get({
  text: 'Hello, this is a text-to-speech example.',
  voice: 'alloy',
  speed: 1.0,
});

// Write the audio stream to a file
fs.writeFileSync('output.mp3', Buffer.from(await new Response(response.audio).arrayBuffer()));
```

### Transcribe API

**`transcribe.get(request, ctx?)`** — Speech-to-text transcription.

```typescript
import fs from 'fs';

const response = await ai.transcribe.get({
  audio: fs.readFileSync('recording.mp3'),
  language: 'en',
});

console.log(response.text);
```

**`transcribe.live.stream(request, ctx?)`** — Live transcription: 16-bit mono PCM chunks go in as they are recorded, text comes out as it is heard (`transcribe.live.get` waits for all of it).

```typescript
async function* microphone(): AsyncIterable<Uint8Array> { /* yield PCM16 chunks as they are recorded */ }

for await (const chunk of ai.transcribe.live.stream({
  audio: { chunks: microphone(), sampleRate: 24000 },
  language: 'en',
})) {
  process.stdout.write(chunk.delta ?? '');
}
```

A model that hears live audio (`transcribeLive` in its `supportedParameters`, e.g. OpenAI's realtime transcription models) gets the chunks as they arrive; any other transcription model gets the whole clip as WAV once the chunks end, and its text streams back if it streams. `transcriptionStreaming(model)` says which: `'live' | 'text' | 'none'`. Either way it is one request to the hooks. PCM helpers: `Pcm16Resampler`, `resamplePcm16`, `pcm16Wav`, `pcm16Seconds`.

### Embed API

**`embed.get(request, ctx?)`** — Generate text embeddings.

```typescript
const response = await ai.embed.get({
  texts: [
    'TypeScript is a typed superset of JavaScript',
    'Python is a high-level programming language',
  ],
});

response.embeddings.forEach(({ embedding, index }) => {
  console.log(`Text ${index}: ${embedding.length} dimensions`);
});

// Say what the inputs are for: the provider applies the model's task type,
// or its task prefixes (ModelInfo.embedding.prefixes, e.g. E5's "query: ")
const query = await ai.embed.get({ texts: ['how do I reset my password?'], task: 'query' });
```

A request gives `texts` or `inputs` (texts and `{ image }` entries, for models with `imageEmbedding`), never both. `dimensions` asks for a size within the model's `ModelInfo.embedding.dimensionRange`; `ModelInfo.embedding.dimensions` is its native size.

### Rerank API

**`rerank.get(request, ctx?)`** — Order documents by relevance to a query. Needs a model with the `rerank` capability (OpenRouter: Cohere, Voyage, Qwen, Nemotron).

```typescript
const documents = ['Paris is the capital of France.', 'Berlin is the capital of Germany.'];
const { results } = await ai.rerank.get({ query: 'capital of France', documents, topN: 1 });

console.log(documents[results[0].index], results[0].score);
```

### Decide API

**`decide.get(request, ctx?)`** — Typed answers about text or a conversation from a decision model (`decision` capability; OpenAI `gpt-6-luna`, OpenRouter System One models). Questions are `predicate` (probability), `choice` (one of a set), or `score` (ordered levels). Much faster and cheaper than structured output for classification and routing.

```typescript
const { answers } = await ai.decide.get({
  input: 'I was charged twice for my order.',
  questions: {
    billing: { type: 'predicate', instructions: 'Is this a billing problem?' },
    team: { type: 'choice', instructions: 'Which team handles it?', choices: { payments: 'Charges and refunds', web: 'Website bugs' } },
    urgency: { type: 'score', instructions: 'How urgent is it?', levels: ['Can wait', 'This week', 'Now'] },
  },
});

const team = answers.team;
if (team.type === 'choice') {
  console.log(team.choice, team.confidence);
}
```

### Batch API

**`batch.submit(requests, ctx)`** — Run chat requests as one provider batch (OpenAI, OpenRouter): about half the price, with results within a day. `batch.get(job, ctx)` checks it; `batch.wait(job, ctx, { interval?, signal? })` waits for it to finish. Results come back in request order, and a failed request carries `error`. `submit` runs the `onModelSelected` hook once and `beforeRequest` for each request at the batch price estimate (so a budget check can stop the batch), and a completed batch is reported once to `afterBatch` with its usage and cost.

```typescript
const job = await ai.batch.submit(
  reviews.map(review => ({ messages: [{ role: 'user', content: `Classify: ${review}` }] })),
  {},
);

const done = await ai.batch.wait(job, {});
for (const result of done.results ?? []) {
  console.log(result.response?.content ?? result.error);
}
```

**Batch-only models.** A model with `batchOnly: true` (OpenRouter's `:batch` variants in `@aeye/models`) runs only in batches; `batchOf` names the model it batches. Selection never picks one, `ai.models.list()` leaves them out (`list(providedOnly, true)` includes them), and any live call (chat, image, speech, transcribe, embed, rerank, decide), whether it names one or an `onModelSelected` hook swaps one in, is refused with `BatchOnlyError` before anything is sent. `batch.submit` may name one: the batch goes to the provider as `batchOf`, the id its batch endpoint takes. A batch is priced at the prices of the model's batch variant when the catalog lists one, and at half the regular price otherwise.

**Deprecated models.** A model whose `metadata.lifecycle` is `'deprecated'` (or `'retired'`), as Anthropic's Models API reports and as the daily model scrape marks a model its source stopped listing (with `metadata.missingSince`), is deprecated: `isDeprecated(model)` says so. Automatic selection (`ai.models.select`/`search`, and every call that names no model) skips deprecated models while any other model meets the request. When only deprecated models do, it uses them rather than fail: the result has `deprecated: true` (also on the `SelectedModel` an `onModelSelected` hook receives) and a warning is logged once per model. A call that names a deprecated model still runs on it.

### Models API

```typescript
// List the registered models a live call can use (batch-only models left out)
const models = ai.models.list();

// Get a specific model
const model = ai.models.get('gpt-4o');
if (model) {
  console.log('Context window:', model.contextWindow);
  console.log('Capabilities:', Array.from(model.capabilities).join(', '));
  console.log('Input cost:', model.pricing.text?.input, 'per 1M tokens');
}

// Search with selection criteria
const results = ai.models.search({
  required: ['chat', 'structured'],
  weights: { cost: 0.6, speed: 0.4 },
  providers: { allow: ['openai', 'openrouter'] },
  contextWindow: { min: 100000 },
});
console.log('Best match:', results[0]?.model.id);

// Refresh model list from all sources
await ai.models.refresh();
```

## Tools, Prompts & Agents

Use `ai.tool()`, `ai.prompt()`, and `ai.agent()` to create components that are automatically wired to the AI instance (executor, streamer, and context are injected automatically).

### Tool

```typescript
import { a } from '@aeye/core';

const searchKnowledge = ai.tool({
  name: 'searchKnowledge',
  description: 'Search the knowledge base for relevant information',
  instructions: 'Use this to find information relevant to the query: "{{query}}"',
  schema: a.object({
    query: a.string().describe('Search query'),
    limit: a.int().min(1).max(20).optional().describe('Max results (default: 5)'),
  }),
  call: async ({ query, limit = 5 }, _refs, ctx) => {
    // ctx is the full AI context including your custom fields
    return { results: await vectorSearch(query, limit) };
  },
});
```

### Prompt

```typescript
const knowledgeAssistant = ai.prompt({
  name: 'knowledgeAssistant',
  description: 'Answers questions using the knowledge base',
  content: `You are a helpful assistant. Use searchKnowledge to find information, then answer the question.

Question: {{question}}`,
  input: (input: { question: string }) => ({ question: input.question }),
  tools: [searchKnowledge],
  schema: a.object({
    answer: a.string(),
    sources: a.array(a.string()),
  }),
});

// Get structured result
const result = await knowledgeAssistant.get('result', { question: 'How does X work?' });
console.log(result?.answer);

// Stream text
for await (const text of knowledgeAssistant.get('streamContent', { question: 'How does X work?' })) {
  process.stdout.write(text);
}
```

A prompt can `review` its valid output, for example with another prompt, and send feedback for another round (up to `reviewRetries`):

```typescript
const checked = ai.prompt({
  name: 'checked',
  description: 'Answers, then checks the answer cites a source',
  content: 'Answer with a source: {{question}}',
  input: (input: { question: string }) => input,
  schema: a.object({ answer: a.string(), sources: a.array(a.string()) }),
  review: ({ sources }) => sources.length ? { pass: true } : { feedback: 'Cite at least one source.' },
});
```

When a provider rejects a schema, the prompt steps down its schema fallbacks (non-strict, then JSON mode, then text) instead of failing. The chat API sends a `'json'` or `'prompt'` schema as JSON mode or prompt text, and picks a model with the `json` capability rather than `structured` for it. Set the steps AI-wide through the default context:

```typescript
import { SCHEMA_FALLBACKS, type SchemaFallback } from '@aeye/core';

const ai = AI.with<{ schemaFallbacks?: readonly SchemaFallback[] }>()
  .providers({ openai })
  .create({ defaultContext: { schemaFallbacks: SCHEMA_FALLBACKS.filter(step => step.name !== 'json') } });
```

Run without a conversation, a prompt stays the system message and adds a user turn (`userTurn` on the prompt or context, default `'Begin.'`), since providers need one.

The prompt's callbacks (`validate`, `review`, `onToolIntercept`, and the rest) receive the full AI context.

Tool errors and thrown prompt errors carry `kind: 'model' | 'tool'`, telling a model's mistake from a tool's own failure; see the core README.

### Agent

```typescript
const chatAgent = ai.agent({
  name: 'chatAgent',
  description: 'Chat with the user and analyze the response quality',
  refs: [searchKnowledge, knowledgeAssistant] as const,
  call: async (
    input: { userId: string; question: string },
    [search, assistant],
    ctx
  ) => {
    // Step 1: Search for relevant context
    const { results } = await search.run({ query: input.question }, ctx);

    // Step 2: Generate answer with knowledge context
    const answer = await assistant.get(
      'result',
      { question: input.question },
      { ...ctx, messages: [] }
    );

    return {
      userId: input.userId,
      question: input.question,
      answer: answer?.answer,
      sources: answer?.sources ?? [],
      contextUsed: results.length,
    };
  },
});

const result = await chatAgent.run({ userId: 'user1', question: 'What is aeye?' });
console.log(result.answer);
```

## Advanced Features

### Custom Context & Metadata

```typescript
interface AppContext {
  userId: string;
  user?: User;
  db?: Database;
}

interface AppMetadata {
  feature: 'chat' | 'analysis';
  priority?: 'low' | 'normal' | 'high';
}

const ai = AI.with<AppContext, AppMetadata>()
  .providers({ openai, openrouter })
  .create({
    providedContext: async (ctx) => {
      const user = await db.users.findById(ctx.userId!);
      return { user, db };
    },
    defaultMetadata: {
      priority: 'normal',
    },
  });

// At call time only userId is required
const response = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Hello' }] },
  { userId: '123', metadata: { feature: 'chat' } }
);
```

### Lifecycle Hooks

```typescript
const ai = AI.with<AppContext>()
  .providers({ openai })
  .create({ /* ... */ })
  .withHooks({
    beforeModelSelection: async (ctx, request, metadata) => {
      // Adjust weights based on context (return modified metadata)
      if (ctx.user?.tier === 'free') {
        return { ...metadata, weights: { cost: 1.0 } };
      }
      return metadata;
    },

    onModelSelected: async (ctx, request, selected) => {
      console.log(`Selected: ${selected.model.id} (score: ${selected.score.toFixed(3)})`);
      // Return a modified selected model to override, or undefined to accept
    },

    beforeRequest: async (ctx, request, selected, estimatedUsage, estimatedCost) => {
      // Throw to cancel the request
      if (ctx.user && estimatedCost > ctx.user.budgetRemaining) {
        throw new Error('Insufficient budget');
      }
      console.log(
        `[${ctx.userId}] ${selected.model.id} — ` +
        `~${estimatedUsage.text?.input ?? 0} input tokens, ~$${estimatedCost.toFixed(5)}`
      );
    },

    afterBatch: async (ctx, job, usage, cost) => {
      // A completed batch, reported once with its total usage and cost
      console.log(`[${ctx.userId}] batch ${job.id}: $${cost.toFixed(5)}`);
    },

    afterRequest: async (ctx, request, response, responseComplete, selected, usage, cost) => {
      // Record actual usage
      if (ctx.user) {
        ctx.user.budgetRemaining -= cost;
        ctx.user.totalSpent += cost;
        await ctx.user.save();
      }
      console.log(
        `[${ctx.userId}] ${usage.text?.input ?? 0} in / ${usage.text?.output ?? 0} out, ` +
        `cost: $${cost.toFixed(5)}`
      );
    },

    onError: (errorType, message, error, ctx) => {
      console.error(`[AI ${errorType}] ${message}`, { error, userId: ctx?.userId });
    },
  });
```

### Model Selection

```typescript
// Cost-optimized
await ai.chat.get(
  { messages },
  { metadata: { weights: { cost: 0.9, speed: 0.05, accuracy: 0.05 } } }
);

// Quality-optimized with large context
await ai.chat.get(
  { messages },
  {
    metadata: {
      weights: { cost: 0.1, speed: 0.4, accuracy: 0.5 },
      contextWindow: { min: 128000 },
    }
  }
);

// Provider-specific
await ai.chat.get(
  { messages },
  { metadata: { providers: { allow: ['openai'], deny: ['replicate'] } } }
);

// Explicit model override
await ai.chat.get(
  { messages },
  { metadata: { model: 'openai/gpt-4o' } }
);
```

### Zero Data Retention

Set `zdr: true` in the metadata (per call, or in `defaultMetadata`; once set, a call can't unset it) to use only models the provider can call keeping nothing:

```typescript
await ai.chat.get({ messages }, { metadata: { zdr: true } });
```

Selection then skips models that can't (`ModelInfo.privacy`, the `zdr` capability), a named model that can't is refused with `ZDRError` before anything is sent, batches are refused, and the provider sends what holds it on its API (OpenRouter `provider.zdr` and `data_collection: 'deny'`, OpenAI `store: false`). A provider configured to require it (`privacy.requireZDR`, or OpenRouter's `defaultParams.providers.zdr`) turns it on for every call. OpenAI, Anthropic, Bedrock and Vertex keep no data only for an account with that arrangement (`privacy.zdrAccount: true` in their config); the Gemini API and Replicate offer none; Ollama keeps nothing.

### Cost Tracking & Estimates

`response.usage` counts tokens per modality and `usage.cost` is the cost in dollars (the provider's reported cost where it gives one, else priced from `ModelInfo.pricing`, per 1M tokens). `usage.text.input` is only the prompt tokens neither read from nor written to the prompt cache; the prompt is `input + cached + cacheWrite (+ cacheWriteLong)`, each priced at its own rate.

`beforeRequest` gets an estimate made before the call: chat counts the messages, tool definitions and response schema, prices the part of the prompt the last request with the same `cacheKey` sent as a cache read, and assumes `CHAT_OUTPUT_ESTIMATE` (1024) output tokens, or `maxTokens` when lower; decisions add `DECISION_PROMPT_OVERHEAD`; rerank prices the query with every document plus the per-request price per `RERANK_DOCUMENTS_PER_SEARCH` documents. An estimate that comes to $0 on a model that isn't free (or that lists no prices) is raised to `fallbackEstimate` (config, default $0.01), so a budget check still holds.

### Named Weight Profiles

```typescript
const ai = AI.with()
  .providers({ openai, openrouter })
  .create({
    weightProfiles: {
      costPriority:  { cost: 0.9, speed: 0.1 },
      balanced:      { cost: 0.4, speed: 0.3, accuracy: 0.3 },
      performance:   { cost: 0.1, speed: 0.4, accuracy: 0.5 },
    },
  });

await ai.chat.get(
  { messages },
  { metadata: { weightProfile: 'balanced' } }
);
```

### Model Sources

```typescript
import { OpenRouterModelSource } from '@aeye/openrouter';

const source = new OpenRouterModelSource({ apiKey: process.env.OPENROUTER_API_KEY });

const ai = AI.with()
  .providers({ openai, openrouter })
  .create({
    modelSources: [source],
  });

// Fetch and register all models from sources
await ai.models.refresh();
```

### Model Overrides

```typescript
const ai = AI.with()
  .providers({ openai })
  .create({
    modelOverrides: [
      {
        modelPattern: /gpt-4/,
        overrides: {
          pricing: { text: { input: 30, output: 60 } },
        },
      },
    ],
  });
```

### Strict Mode

Tool and Prompt schemas can ride the LLM's grammar-constrained strict mode for guaranteed type-safe output. Mechanics — descriptors, dialects, schema rewriting — live in [`@aeye/core`](../core/README.md#schemas-strict-mode-and-requests). What `@aeye/ai` adds: model selection respects the `strict` flag (selection filters to strict-capable models when `strict: true`, scores them higher when `strict: <number>`).

Which models have strict mode, and the exact dialect and limits of each, is data on the model: the `'toolsStrict'` / `'structured'` capabilities and `ModelInfo.schema`, which `@aeye/models` fills for every model it ships. Register its catalog and selection knows which models truly support strict:

```typescript
import { models } from '@aeye/models';

const ai = AI.with()
  .providers({ openai })
  .create({ models });
```

Change one model's rules with `modelOverrides`; `schema`, `providerOptions`, `pricing` and `metadata` merge deeply, so you change one field and keep the rest:

```typescript
modelOverrides: [
  { provider: 'anthropic', modelId: 'claude-opus-4-8', overrides: { schema: { limits: { requestProperties: 50 } } } },
  { modelPattern: /gpt-4/, overrides: { tier: 'flagship' } },
],
```

The chat API sends each model only the optional settings its `supportedParameters` lists (`supportedRequest`): sampling, penalties, logit bias, seed, stop sequences, log probabilities, reasoning, verbosity and service tier are left out for a model that doesn't take them. (`strictSupport` from `@aeye/models` is now an empty, deprecated array.)

### Custom Providers

Extend an existing provider or implement the `Provider<TConfig>` interface from `@aeye/ai`:

```typescript
import { OpenAIProvider, OpenAIConfig } from '@aeye/openai';
import OpenAI from 'openai';

class MyProvider extends OpenAIProvider {
  readonly name = 'my-provider';

  protected createClient(config: OpenAIConfig) {
    return new OpenAI({
      apiKey: config.apiKey,
      baseURL: 'https://my-api.example.com/v1',
    });
  }
}
```

### Extending AI Instances

Share providers and configuration between multiple AI instances:

```typescript
const baseAI = AI.with<BaseContext>()
  .providers({ openai, openrouter })
  .create({ /* base config */ });

// Extend with additional context for a specific feature
interface ChatFeatureContext extends BaseContext {
  chatId: string;
  chatHistory: Message[];
}

const chatAI = baseAI.extend<ChatFeatureContext>({
  defaultContext: { chatHistory: [] },
});

const response = await chatAI.chat.get(
  { messages: [{ role: 'user', content: 'Hello' }] },
  { chatId: 'chat-123', chatHistory: [] }
);
```

## Examples

### Complete Application

```typescript
import { AI } from '@aeye/ai';
import { OpenAIProvider } from '@aeye/openai';
import { OpenRouterProvider } from '@aeye/openrouter';
import { a } from '@aeye/core';

interface User {
  id: string;
  budgetRemaining: number;
  totalSpent: number;
  save: () => Promise<void>;
}

interface AppContext {
  userId: string;
  user?: User;
}

const openai = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! });
const openrouter = new OpenRouterProvider({ apiKey: process.env.OPENROUTER_API_KEY! });

export const ai = AI.with<AppContext>()
  .providers({ openai, openrouter })
  .create({
    providedContext: async (ctx) => ({
      user: await getUser(ctx.userId!),
    }),
    defaultWeights: { cost: 0.5, speed: 0.3, accuracy: 0.2 },
  })
  .withHooks({
    beforeRequest: async (ctx, _request, selected, estimatedUsage, estimatedCost) => {
      if (ctx.user && estimatedCost > ctx.user.budgetRemaining) {
        throw new Error(
          `Estimated cost $${estimatedCost.toFixed(4)} exceeds budget ` +
          `$${ctx.user.budgetRemaining.toFixed(4)}`
        );
      }
    },
    afterRequest: async (ctx, _request, _response, _complete, _selected, usage, cost) => {
      if (ctx.user) {
        ctx.user.budgetRemaining -= cost;
        ctx.user.totalSpent += cost;
        await ctx.user.save();
      }
    },
    onError: (errorType, message, error, ctx) => {
      console.error(`[AI ${errorType}] ${message}`, { userId: ctx?.userId, error });
    },
  });

// Define a tool
const webSearch = ai.tool({
  name: 'webSearch',
  description: 'Search the web for recent information',
  schema: a.object({ query: a.string() }),
  call: async ({ query }) => {
    // Integrate with a search API
    return { results: [`Result for: ${query}`] };
  },
});

// Define a research prompt
const researcher = ai.prompt({
  name: 'researcher',
  description: 'Researches a topic and provides a structured summary',
  content: `You are a research assistant. Research the following topic and provide a clear summary.

Topic: {{topic}}`,
  input: (input: { topic: string }) => ({ topic: input.topic }),
  tools: [webSearch],
  schema: a.object({
    summary: a.string(),
    keyFindings: a.array(a.string()),
    sources: a.array(a.string()),
  }),
});

// Use the prompt
async function researchTopic(userId: string, topic: string) {
  const result = await researcher.get('result', { topic }, { userId });
  return result;
}

const findings = await researchTopic('user123', 'TypeScript 5.0 features');
console.log(findings?.summary);
console.log(findings?.keyFindings);
```

## License

GPL-3.0 © [ClickerMonkey](https://github.com/ClickerMonkey)

## Links

- [Root README](../../README.md)
- [@aeye/core README](../core/README.md)
- [GitHub Repository](https://github.com/ClickerMonkey/aeye)
- [Issue Tracker](https://github.com/ClickerMonkey/aeye/issues)
