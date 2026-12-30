# @aeye/ai

> Multi-provider AI library: a single typed instance that selects models, runs chat/image/speech/transcribe/embed/rerank/decide requests and provider batches, tracks cost, and binds tools/prompts/agents — built on `@aeye/core`.

## When to use it

Use `@aeye/ai` as the main entry point of an aeye application. You create one `AI` instance, register one or more provider packages (`@aeye/openai`, `@aeye/aws`, `@aeye/openrouter`, `@aeye/replicate`, or a custom `Provider`), and then call typed APIs. The instance handles automatic model selection by capability/cost/speed, per-call context + metadata injection, lifecycle hooks (budgets, logging), and cost estimation.

- Use `@aeye/ai` for: provider-agnostic chat/embeddings/images/speech, model selection, cost tracking, and AI-bound `tool`/`prompt`/`agent` components.
- Use `@aeye/core` directly for: the underlying `Tool`/`Prompt`/`Agent` classes, `Request`/`Response`/`Chunk`/`Message` types, and strict-mode descriptors (`@aeye/ai` re-exports the request/response types you need).

## Installation & import

```bash
npm install @aeye/ai @aeye/core
npm install @aeye/openai openai      # or @aeye/aws, @aeye/openrouter, @aeye/replicate
npm install @aeye/models             # optional: curated model table + strict overrides
```

There is **one** export path. Everything is imported from the package root — there are no subpath exports.

```typescript
import {
  AI, ModelRegistry, getProviderCapabilities, resolveStrictFormat,
  isModelInfo, detectTier,
  // types:
  type Provider, type ModelInfo, type ModelOverride, type ModelSource,
  type ModelHandler, type AIConfig, type AIHooks, type ModelCapability,
} from '@aeye/ai';
```

## Core concepts

- **AI instance** (`AI<T>`): central object. Holds `config`, `registry`, the API surfaces, `providers`, `components`, and `hooks`.
- **Providers**: objects implementing the `Provider<TConfig>` interface. Each implements only the methods for the capabilities it supports (`createExecutor`/`createStreamer` for chat, `embed`, `speech`, `transcribe`, `generateImage`, etc.). Capabilities are auto-detected from which methods exist.
- **Context** (`TContext`): your app data threaded through every call. Resolved by merging `defaultContext` → `providedContext(ctx)` → per-call required context → `{ ai }`. Fields satisfied by defaults/provided are not required at call time.
- **Metadata** (`TMetadata` + `AIBaseMetadata`): controls model selection (`model`, `required`/`optional` capabilities, `requiredParameters`, `providers.allow/deny`, `pricing`/`contextWindow`/`outputTokens`/`metrics` constraints, `weights`, `weightProfile`, `tier`) plus your custom fields. Merged like context.
- **Registry** (`ModelRegistry`): stores `ModelInfo` records keyed by both `id` and `provider/id`, applies overrides, scores and selects models.
- **APIs**: `chat`, `image.{generate,edit,analyze}`, `speech`, `transcribe`, `embed`, `rerank`, `decide`, `batch`, `models`. Each request API has `get()` (await) and `stream()` (async iterable); **`embed`, `rerank` and `decide` have only `get()`**, and `batch` has `submit()`, `get()` and `wait()`. Selection/hooks/cost logic is shared via `BaseAPI`.
- **Components**: `ai.tool()`, `ai.prompt()`, `ai.agent()` wrap the `@aeye/core` classes and auto-inject the executor/streamer/context.

## Creating an instance

`AI.with<TContext, TMetadata>().providers(providers).create(config)` — a 3-step fluent builder that infers the full type container `T`. Both generics default to `{}`.

```typescript
import { AI } from '@aeye/ai';
import { OpenAIProvider } from '@aeye/openai';

interface AppContext { userId: string; user?: User }

const openai = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! });

const ai = AI.with<AppContext>()
  .providers({ openai })            // keys become provider identifiers ('openai')
  .create({
    providedContext: async (ctx) => ({ user: await getUser(ctx.userId!) }),
    defaultWeights: { cost: 0.5, speed: 0.3, accuracy: 0.2 },
  });
```

Constructing `new AI(config)` directly is also valid but loses inference; prefer the builder.

### Key `AIConfig` fields

| Field | Purpose |
|-------|---------|
| `providers` | Required. `Record<string, Provider>`. |
| `defaultContext` / `providedContext` | Static + async-resolved context. |
| `defaultMetadata` / `providedMetadata` | Static + async-resolved metadata. |
| `models` | `ModelInfo[]` registered up front (e.g. from `@aeye/models`). |
| `modelOverrides` | `ModelOverride[]` patched onto matching models (by `provider`/`modelId`/`modelPattern`). |
| `modelHandlers` | Per-model custom implementations (`ModelHandler`). |
| `modelSources` | External `ModelSource[]` fetched on `models.refresh()`. |
| `defaultWeights` / `weightProfiles` | Default and named scoring weights. |
| `defaultCostPerMillionTokens` | Fallback price for unknown models (default `5.0`). |
| `fallbackEstimate` | Dollars a call is estimated at when its model isn't free (or lists no prices) but the estimate came to $0, so a budget can still refuse it (default `DEFAULT_FALLBACK_ESTIMATE`, `0.01`). |
| `maxOutputTokens` | Always send an output token limit, so a provider's small default doesn't cut answers short: `true` for the model's `maxOutputTokens`, or a number (the model's limit when lower). Lowered to fit beside the prompt; a request's own `maxTokens` wins. Default off. |
| `tokens` | Token-estimation divisors per content type. |

Hooks are not a config field: attach them with `ai.withHooks(...)`. Callbacks in the config (e.g. `providedContext`) are typed from `TContext`/`TMetadata`.

## Using the request APIs

All request APIs follow `api.get(request, ctx?)` / `api.stream(request, ctx?)`. The second arg is the **required context** (only the fields not satisfied by defaults/provided), and may carry `metadata` and `signal`.

```typescript
// Chat (await)
const res = await ai.chat.get(
  { messages: [{ role: 'user', content: 'What is TypeScript?' }], temperature: 0.7, maxTokens: 512 },
  { userId: 'u1' }
);
console.log(res.content, res.usage?.cost, res.finishReason);

// Chat (stream)
for await (const chunk of ai.chat.stream({ messages: [{ role: 'user', content: 'Count to 5' }] }, { userId: 'u1' })) {
  if (chunk.content) process.stdout.write(chunk.content);
}
```

Vision/audio capabilities are auto-required from message content (an `image` part adds `'vision'`, an `audio` part adds `'hearing'`); `reason`, `responseFormat`, and `tools` add the matching capabilities/parameters during selection.

```typescript
// Embeddings (get only)
const e = await ai.embed.get({ texts: ['hello', 'world'], dimensions: 1536 });
// Images too, on models with 'imageEmbedding' ('crossModalEmbedding': one space with text)
const m = await ai.embed.get({ inputs: ['a bike', { image: 'https://example.com/bike.jpg' }] }, { metadata: { required: ['crossModalEmbedding'] } });
e.embeddings.forEach(({ embedding, index }) => console.log(index, embedding.length));

// Images
await ai.image.generate.get({ prompt: 'a cat astronaut', n: 1, size: '1024x1024', quality: 'high' });
await ai.image.edit.get({ prompt: 'add a sunset', image: buf, mask: maskBuf, size: '1024x1024' });
await ai.image.analyze.get({ prompt: 'describe this', images: ['https://...jpg'] }); // routes through a vision chat model

// Speech / Transcription
const speech = await ai.speech.get({ text: 'Hello there', voice: 'alloy', speed: 1.0 });
const transcript = await ai.transcribe.get({ audio: audioBuf, language: 'en' });
// Live: 16-bit mono PCM chunks in as they are recorded, text out as it is heard (`transcribeLive` models hear it
// live; others get the whole clip as WAV at the end). transcriptionStreaming(model) says which: live | text | none.
for await (const c of ai.transcribe.live.stream({ audio: { chunks: pcm, sampleRate: 24000 } })) process.stdout.write(c.delta ?? '');

// Rerank (OpenRouter) / Decisions (OpenAI, OpenRouter, Ollama). A decision model may cap a call
// (ModelInfo.maxQuestions / maxRequestBytes): an over-cap call throws DecisionLimitError, never split.
// `images` on a decision request needs a `vision` decision model.
const { results } = await ai.rerank.get({ query: 'capital of France', documents, topN: 1 });
const { answers } = await ai.decide.get({ input: text, questions: { spam: { type: 'predicate', instructions: 'Is this spam?' } } });

// Batches (OpenAI, OpenRouter): about half price, results within a day
const job = await ai.batch.submit([{ messages }, { messages: other }], {});
const done = await ai.batch.wait(job, {}); // done.results in request order
```

### Reasoning

`reason: { effort }` is clamped to the model's `reasoningEfforts` with `clampReasoningEffort(effort, accepted)`: nearest accepted, lower on a tie, and `none` only when asked for or alone accepted (`low` on `[none, high, xhigh]` sends `high`). Keep `message.reasoning` when sending a conversation back: `Reasoning.provider` names who produced it, and a provider replays only its own or unnamed reasoning (`replaysTo` in core).

Request/response shapes are exported types: `Request`/`Response`/`Chunk`/`Message` (re-exported from core), plus `EmbeddingRequest`/`EmbeddingResponse`, `ImageGenerationRequest`/`ImageEditRequest`/`ImageGenerationResponse`/`ImageGenerationChunk`, `ImageAnalyzeRequest`, `SpeechRequest`/`SpeechResponse`, `TranscriptionRequest`/`TranscriptionResponse`/`TranscriptionChunk`, `LiveTranscriptionRequest`/`LiveAudio`/`TranscriptionStreaming`. PCM helpers: `Pcm16Resampler`, `resamplePcm16`, `pcm16Wav`, `pcm16Seconds`, `transcriptionStreaming`.

## Model selection & the Models API

**Zero data retention:** `metadata.zdr: true` (per call or in `defaultMetadata`; once set a call can't unset it), or a provider whose config requires it (`Provider.requiresZDR`: `privacy.requireZDR`, OpenRouter's `defaultParams.providers.zdr`), makes selection pick only models the provider can call keeping nothing (`Provider.zdrRefusal`, reading `ModelInfo.privacy`), refuses a named model that can't with `ZDRError` (nothing sent; also after `onModelSelected`), refuses batches, and hands the provider `ctx.metadata.zdr = true` so it sends what holds it (OpenRouter `provider.zdr` + `data_collection: 'deny'`, OpenAI `store: false`). OpenAI, Anthropic, Bedrock and Vertex keep no data only for an account with the arrangement (`privacy.zdrAccount: true` in their config); the Gemini API and Replicate offer none; Ollama keeps nothing. A provider without `zdrRefusal` is never called under ZDR. Helpers: `zdrRefusal`, `zdrRequested`, `assertZDR`, `refuseUnderZDR`, `refuseHostedToolsUnderZDR` (docs/plans/zdr-2026-11-30.md).

**Batch-only models:** `ModelInfo.batchOnly: true` marks a model that runs only in provider batches (OpenRouter's `:batch` variants); `ModelInfo.batchOf` is the id of the model it batches. Selection never picks one (not by id either: `registry.selectModel` returns undefined), `ai.models.list()` and `registry.providedModels()` leave them out unless asked (`list(providedOnly, true)`, `providedModels(true)`), and every live call (`BaseAPI.get`/`stream`: chat, image, speech, transcribe, embed, rerank, decide) refuses one with `BatchOnlyError` (`assertLiveModel`), also after `onModelSelected`. `ai.batch.submit` may name one and sends the batch as `batchOf` (the id a provider's batch endpoint takes); a batch is priced at the model's batch variant's prices (`registry.getBatchVariant`) when one is registered, else at half the regular price.

**Deprecated models:** `isDeprecated(model)` is true when `metadata.lifecycle` is `'deprecated'`/`'retired'` or `metadata.missingSince` is set (the daily scrape's `carryMissing`). `registry.searchModels` (so `selectModel` without a model id, `ai.models.search/select`, and `BaseAPI.getModelFor`) scores only non-deprecated applicable models; when none scores, it scores the deprecated ones instead, sets `ScoredModel.deprecated`/`SelectedModel.deprecated`, and `console.warn`s once per model. Selection by id is unaffected.

When `request.model` / `metadata.model` is set, that model is used directly. Otherwise the registry scores **applicable** models (those passing required capabilities, provider allow/deny, and range constraints) using weighted `cost`/`speed`/`accuracy`/`contextWindow` (weights resolve as `metadata.weights` → `metadata.weightProfile` → config `defaultWeights` → `{ cost:0.5, speed:0.3, accuracy:0.2 }`). Optional capabilities/parameters act as preference multipliers, not filters.

```typescript
ai.models.list(providedOnly?, includeBatchOnly?) // all (or only provider-backed) ModelInfo[], batch-only models left out unless asked
ai.models.get('gpt-4o' | 'openai/gpt-4o')     // ModelInfo | undefined
ai.models.search({ required: ['chat','structured'], weights: { cost: 0.6, speed: 0.4 } }) // ScoredModel[]
ai.models.select(criteria)                     // SelectedModel | undefined
await ai.models.refresh()                      // re-fetch from providers + modelSources
```

`ModelCapability` = `'chat' | 'tools' | 'vision' | 'files' | 'videoInput' | 'json' | 'structured' | 'streaming' | 'reasoning' | 'image' | 'audio' | 'hearing' | 'embedding' | 'imageEmbedding' | 'crossModalEmbedding' | 'rerank' | 'decision' | 'zdr' | 'toolsStrict'`; `MODEL_CAPABILITIES` lists them at runtime and `isModelCapability(name)` checks a string against them. `ModelTier` = `'flagship' | 'efficient' | 'legacy' | 'experimental'`.

## Tools, prompts & agents

`ai.tool()`, `ai.prompt()`, `ai.agent()` return enhanced `@aeye/core` `Tool`/`Prompt`/`Agent` instances with the AI executor/streamer/context auto-wired (you don't pass `types`). Every created component is pushed to `ai.components`.

```typescript
import { a } from '@aeye/core';

const searchKnowledge = ai.tool({
  name: 'searchKnowledge',
  description: 'Search the knowledge base',
  schema: a.object({ query: a.string(), limit: a.number().optional() }),
  call: async ({ query, limit = 5 }, _refs, ctx) => ({ results: await search(query, limit) }),
});

const assistant = ai.prompt({
  name: 'assistant',
  description: 'Answers using the knowledge base',
  content: 'Use searchKnowledge then answer.\n\nQuestion: {{question}}',
  input: (i: { question: string }) => ({ question: i.question }),
  tools: [searchKnowledge],
  schema: a.object({ answer: a.string(), sources: a.array(a.string()) }),
});

const result = await assistant.get('result', { question: 'How does X work?' }, { userId: 'u1' });
for await (const t of assistant.get('streamContent', { question: '...' })) process.stdout.write(t);

// Or run any component with context injected:
const out = await ai.run(assistant, { question: '...' }, { userId: 'u1' });
```

Every callback given to `ai.prompt` (`input`, `schema`, `config`, `reconfig`, `retool`, `validate`, `review`, `onToolIntercept`, `resolveTool`, `applicable`, `metadataFn`) receives the full AI context. `resolveTool` (find a tool the model called that the request doesn't have) can also go AI-wide in `defaultContext`; a prompt's own wins. Prompts also take `review` / `reviewRetries` (check valid output, send feedback for another round), `schemaFallbacks` (steps taken when a provider rejects a schema; default `SCHEMA_FALLBACKS`, AI-wide via `defaultContext`), and `userTurn` (the user message added when run without a conversation, default `'Begin.'`). Errors carry `kind: 'model' | 'tool'` (`PromptError`, `ToolInputError`, `ToolExecutionError`, `OutputValidationError`, `ReviewRejectedError`, all from core).

`ai.agent({ name, description, refs, call })` composes other components; `call(input, [..refs], ctx)` receives the resolved refs tuple and the full AI context.

`ai.tool()` and `ai.prompt()` type `call` / `validate` / `review` with the schema's code shape (`TParams` / `TOutput`). To decode into your own value (a built AST, a class instance), wrap the schema in `a.codec(wire, { decode, encode })` — see the [structured-output](../docs/guides/structured-output.md) / [tool-calling](../docs/guides/tool-calling.md) guides.

## Provider & core integration

- **Provider packages** export classes implementing the core `Provider` interface, e.g. `new OpenAIProvider({ apiKey })`, `new OpenRouterProvider({ apiKey })`, `new AWSProvider(...)`, `new ReplicateProvider(...)`. You map them under arbitrary keys in `.providers({ ... })`; the key is the provider identifier used in `metadata.providers.allow/deny`, model IDs (`provider/model`), and `ai.providers`.
- **`@aeye/models`** provides the `models` catalog: pricing, capabilities, `supportedParameters`, and per model its schema rules (`ModelInfo.schema`) and provider options (`ModelInfo.providerOptions`). Register it so selection knows real pricing/capabilities and which models truly support strict tool/output mode (`strictSupport` is now an empty, deprecated array):

  ```typescript
  import { models } from '@aeye/models';
  const ai = AI.with().providers({ openai }).create({ models });
  ```
- **`@aeye/core`** supplies the building blocks `@aeye/ai` re-exports (`Request`, `Response`, `Chunk`, `Message`, `Usage`, `Executor`, `Streamer`, `ToolInput`, `PromptInput`, `AgentInput`, `Component*`). Strict-mode descriptor mechanics live in core; `@aeye/ai` only wires the `strict` flag into selection (`true` → required `toolsStrict`, numeric/omitted → optional preference). Custom dialects are registered with `registerProfile` from `@aeye/schema` (re-exported by core).

### Hooks

Attach with `.withHooks(...)` (returns `this`) or by assigning `ai.hooks`; `create(config)` has no hooks field. Hooks run around every request:

```typescript
ai.withHooks({
  beforeModelSelection: async (ctx, request, metadata) => metadata,         // adjust criteria
  onModelSelected: async (ctx, request, selected) => {/* return to override */},
  beforeRequest: async (ctx, request, selected, estimatedUsage, estimatedCost) => {
    if (ctx.user && estimatedCost > ctx.user.budget) throw new Error('over budget'); // throw to cancel
  },
  afterRequest: async (ctx, request, response, complete, selected, usage, cost) => {/* track */},
  afterBatch: async (ctx, job, usage, cost) => {/* once per completed batch */},
  onError: (type, message, error, ctx, request) => console.error(type, message),
});
```

## Extending instances

`ai.extend<TExtraContext, TExtraMetadata>(config?)` returns a new `AI` sharing providers/config, with merged defaults and additively-merged `models`/`modelOverrides`/`modelHandlers`. Useful for feature-scoped context.

```typescript
const chatAI = ai.extend<{ chatId: string }>({ defaultContext: {} });
```

## Other exports

- `ModelRegistry` — the registry class (`getModel`, `registerModel(s)`, `listModels`, `providedModels`, `searchModels`, `selectModel`, `getProvider`, `getProviderCapabilities`, `getStrictFormat`, `refresh`). Accessible as `ai.registry`.
- `getProviderCapabilities(provider)` → `Set<ModelCapability>` inferred from provider methods.
- `resolveStrictFormat(model)` → strict dialect family or `undefined`, from the model's data only (`schema`, then `strictFormat`); never from its provider name or id.
- `supportedRequest(request, model)` → `{ request, dropped }`: the request without the optional settings (`OPTIONAL_REQUEST_PARAMETERS`) the model's `supportedParameters` doesn't list, and the names dropped; a model with no known parameters gets the request unchanged (used by `forModel` and by every provider on the wire); `providerOptionsOf(model, provider)` → `ModelInfo.providerOptions[provider]`; `applyModelOverride` / `mergeData` → the deep merge `modelOverrides` uses for `schema`, `providerOptions`, `pricing`, `metadata`.
- `clampReasoningEffort(effort, accepted?)` — the accepted reasoning effort nearest the one asked for (unchanged when `accepted` is unknown).
- `isModelInfo(input)` — type guard distinguishing a full `ModelInfo` from a model reference.
- `detectTier(name)`, `detectCapabilitiesFromModality(modality, id)`, `detectZDRFromModeration(isModerated)` — heuristics used as fallbacks during refresh.
- `ai.stats()` → `LibraryStats` (model counts, cumulative requests, average cost/latency).
- Cost estimation: `pricingStatus(model)` (`'paid' | 'free' | 'unknown'`), `DEFAULT_FALLBACK_ESTIMATE`, `CHAT_OUTPUT_ESTIMATE`, `DECISION_PROMPT_OVERHEAD`, `RERANK_DOCUMENTS_PER_SEARCH`, `estimateEmbeddingUsage(inputs)`; decision limits: `checkDecisionLimits`, `DecisionLimitError`.
- Embedding helpers: `embeddingInputs`, `embeddingTexts`, `singleEmbeddingInput`, `isEmbeddingImage`, `embeddingImageURL`, `embeddingImageBase64`, `embeddingTaskPrefix`, `withEmbeddingTask`, `ImageEmbeddingError`.
- `INPUT_CAPABILITIES` / `OUTPUT_CAPABILITIES` — the capability a message content type / output modality requires.

## Cost & usage

`response.usage.cost` is the provider's reported cost when it gives one, else `ai.calculateCost(model, usage)` from `ModelInfo.pricing` (per 1M tokens). `Usage.text.input` excludes cache reads and writes: the prompt is `input + cached + cacheWrite + cacheWriteLong`, each priced at its own rate (`pricing.text.cached` / `cacheWrite` / `cacheWriteLong`, falling back to `cacheWrite`, then `input`). Embeddings with neither tokens nor cost reported are priced from the estimated tokens.

The estimate passed to `beforeRequest` (and used by budgets): chat counts messages, tool definitions and the response schema, is cache-aware per `cacheKey` (the part the last request with that key sent is a cache read; without a key the whole prompt is priced at the higher of input and cache-write), and assumes `CHAT_OUTPUT_ESTIMATE` (1024) output tokens or `maxTokens` when lower; decisions add `DECISION_PROMPT_OVERHEAD` (300) input tokens; rerank prices the query read with every document plus `perRequest` once per `RERANK_DOCUMENTS_PER_SEARCH` (100) documents. A $0 estimate on a model that isn't free is raised to `config.fallbackEstimate` (default $0.01) and reported once per model and kind with `console.warn`.

## Gotchas

- **`embed` has no `stream()`** — only `embed.get()`. A request gives `inputs` or `texts`, never both; providers read it with `embeddingInputs(request)` (or `embeddingTexts(request, model)`, which throws `ImageEmbeddingError` on images). `EmbeddingRequest.task` (`'document' | 'query'`) is applied by the provider: the API's task type where it has one (Gemini), else the model's `ModelInfo.embedding.prefixes` via `withEmbeddingTask(inputs, task, info)` (`embeddingTaskPrefix(info, task)` gives the prefix). `ModelInfo.embedding` (`ModelEmbedding`) also says the native `dimensions` and the `dimensionRange` `dimensions` may ask for; it merges deeply in overrides and in the registry. Image/speech "streaming" may fall back to a single chunk if the provider lacks a true streamer (the base API converts executor↔streamer automatically).
- **Capabilities are per-provider AND per-model.** A required capability must be supported by both the model (`ModelInfo.capabilities`) and the provider (auto-detected from its methods), or the model is filtered out. Missing the right provider method → "No compatible model found".
- **Models registered under two keys** (`id` and `provider/id`); colliding registrations are merged, not replaced. Use `provider/model` IDs to disambiguate across providers.
- **`refresh()` clears and re-fetches** all models. Models passed via `config.models` are preserved because they are also added as an internal `'config'` model source.
- **Pricing is per 1M tokens** (image output pricing is per-image by quality/size; `perRequest` is a flat add-on). `estimate*Usage` is heuristic (char-count divisors), not a real tokenizer — treat estimated cost as approximate. For your own estimates, `estimateTokens(text | chars, model?)` divides by the model's tokenizer family's ratio (`charsPerToken(model)`, `TOKENIZER_CHARS_PER_TOKEN`: GPT 4, Claude 3.8, Llama 3 3.5…; `DEFAULT_CHARS_PER_TOKEN` 4 when unknown); they are also at `@aeye/ai/tokens`, which imports nothing at runtime.
- **`ModelInfo.imageMask`** says how an image edit's `mask` reaches the model: `real` (its own mask input), `described` (in words, with the mask as a picture), `dropped`; unset reads as `dropped`.
- **Selection without registered models fails** — with no `models`/`modelSources`/provider `listModels`, only an explicit `metadata.model` will resolve. Call `models.refresh()` or pass `config.models` first.
- **`strict: true` is a hard filter**; numeric or omitted `strict` is only a scoring preference. Without `@aeye/models` data (or an explicit `schema` / `strictFormat`), a model gets its provider's declared default rules and no `'toolsStrict'` capability.
- **Builder generics carry no runtime data** — `AI.with<Ctx, Meta>()` only types the instance; actual defaults come from `.create(config)`.
