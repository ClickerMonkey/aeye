# @aeye/openai

One-line purpose: OpenAI provider for the `@aeye/ai` framework — chat (Chat Completions or the Responses API), vision, reasoning, tools, hosted tools, structured output, audio output, image generation/edit, transcription, speech, and embeddings via the official `openai` SDK. Also the base class for any OpenAI-compatible provider.

## When to use

- You want to call OpenAI (GPT-5.x, GPT-6, GPT-4.1, gpt-audio, GPT Image, gpt-transcribe, TTS, text-embedding-3-*) through `@aeye/ai`.
- You need a base class to build an OpenAI-compatible provider (Azure OpenAI, OpenRouter, local OpenAI-shaped endpoints). `@aeye/openrouter` is built this way.

## Install / import

```bash
npm install @aeye/openai openai
```

```typescript
import {
  OpenAIProvider,
  type OpenAIConfig,
  type OpenAIHooks,
  // error classes (from @aeye/openai)
  ProviderError,
  ProviderAuthError,
  RateLimitError,
  ProviderRateLimitError,
  ProviderQuotaError,
  ContextWindowError,
  // per-model options and live transcription
  type OpenAIModelOptions,
  OPENAI_MODEL_DEFAULTS,
  OPENAI_SCHEMA_DEFAULTS,
  type RealtimeConnect,
} from '@aeye/openai';
```

`@aeye/ai` and `@aeye/core` are runtime dependencies (they ship as `dependencies`), as is the `openai` SDK (v7). Tool and output schemas are `a` schemas from `@aeye/schema` (a dependency of `@aeye/core`). Requires Node >= 22.

## Register with an `@aeye/ai` instance

A provider is registered by passing it into `AI.with().providers({...})`. The key you give it is the provider's local name in the registry.

```typescript
import { AI } from '@aeye/ai';
import { OpenAIProvider } from '@aeye/openai';

const openai = new OpenAIProvider({
  apiKey: process.env.OPENAI_API_KEY!,
});

const ai = AI.with()
  .providers({ openai })
  .create({ /* AI config: modelSources, hooks, defaultContext, ... */ });

// Chat
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'Hello!' }],
});
console.log(response.content);

// Explicit model selection is done via metadata, not the provider
const r2 = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Hi' }] },
  { metadata: { model: 'openai/gpt-5.4-mini' } }
);
```

You can also use the provider directly without the `AI` facade:

```typescript
const executor = openai.createExecutor();
const res = await executor(
  { messages: [{ role: 'user', content: 'Hello!' }] },
  {},                 // AIContext
  { model: 'gpt-5.4-mini' } // AIMetadata
);
```

## Authentication / credentials

- `apiKey` is **required** on `OpenAIConfig` (typed `string`). Conventionally supply `process.env.OPENAI_API_KEY`.
- `organization` and `project` map to the OpenAI SDK's `organization` / `project` options.
- `baseURL` lets you point at an OpenAI-compatible endpoint (e.g. Azure). There is no special env var handling in this package — credentials come from the config object you pass.
- **A ChatGPT plan instead of a key**: `ChatGPTProvider` (name `chatgpt`) takes a `session` (`ChatGPTSession`, or a function of the call's context that returns one for an app several people use) and `models: openaiModels` from `@aeye/models`. Sign in with `signInWithChatGPT` (a program on the user's computer) or `startChatGPTSignIn` + `finishChatGPTSignIn` (a server); check `hasPlanUsage(credentials)`; store the credentials on every `onChange`. Chat only, through the Responses API: it leaves out `maxTokens`, `temperature` and other settings the plan refuses, `web_search` is the only hosted tool, and there is no zero data retention. Errors: `ChatGPTPlanError` (`limitReached`), `ChatGPTAuthError` (`signInNeeded`). For open-source and locally hosted apps; others need OpenAI's approval.

## Configuration (`OpenAIConfig`)

| Field | Type | Notes |
|-------|------|-------|
| `apiKey` | `string` (required) | OpenAI API key |
| `baseURL` | `string` | Custom/compatible endpoint |
| `organization` | `string` | Org ID |
| `project` | `string` | Project ID |
| `store` | `boolean` | Allow OpenAI to store call contents. Defaults to `false`; a call that requires zero data retention is never stored |
| `privacy` | `ProviderPrivacy` | `requireZDR` (every call requires zero data retention), `zdrAccount` (the org/project has OpenAI's ZDR arrangement; without it a ZDR call is refused with `ZDRError` before sending) |
| `api` | `'auto' \| 'chat' \| 'responses'` | Which API chat uses. `auto` (default) picks Responses for Responses-only models (`providerOptions.openai.responsesOnly` on the model's data; a model without data is not Responses-only), `hostedTools`, a tool with `format`/`defer`/`async`, `reason.mode`/`summary`/`context`, or tools with a reasoning `effort` other than `none` |
| `retry` | `RetryConfig` | Per-provider retry (maxRetries, initialDelay, retryableStatuses, etc.) |
| `retryEvents` | `RetryEvents` | Retry lifecycle callbacks (e.g. `onRetry`) |
| `hooks` | `OpenAIHooks` | Per-operation `beforeRequest` / `afterRequest` / `onError` |
| `connectWebSocket` | `RealtimeConnect` | Opens the WebSocket of a live transcription session (`transcribeLive`); Node's built-in `WebSocket` by default |
| `defaultModels` | object | Fallback model per capability: `chat`, `imageGenerate`, `imageEdit`, `imageAnalyze`, `transcription`, `speech`, `embedding`, `decision`, `rerank`. Built-in defaults (the protected `defaults` property, overridable by subclasses): `gpt-image-2` (generate, edit), `gpt-5.4-mini` (image analysis), `gpt-transcribe`, `gpt-4o-mini-tts`, `text-embedding-3-small`, `gpt-6-luna` (decision); no chat or rerank default |

Retry config can also be overridden per request via `request.extra.retry` / `request.extra.retryEvents`.

### Hooks

`OpenAIHooks` has a block per operation in `OpenAIOperations`: `chat`, `responses`, `imageGenerate`, `imageEdit`, `transcribe`, `speech`, `embed`, `rerank` (used by subclasses such as OpenRouter), `decide`. Image analysis runs as chat and reports through the `chat` (or `responses`) hooks. Each block may define `beforeRequest(request, params, ctx, metadata)`, `afterRequest(request, params, response, ctx, metadata)`, and `onError(request, params, error, ctx, metadata)`. The `params` argument is the raw OpenAI SDK params, so you can inspect/mutate the exact wire payload.

## Supported capabilities

| Capability | API surface | Models |
|-----------|-------------|--------|
| Chat (+ streaming) | `ai.chat.get` / `ai.chat.stream` | GPT-5.x, GPT-6, GPT-4.1, o3 |
| Vision / files | `ai.chat` with `image` / `file` content (`detail`, `name`) | GPT-5.x, GPT-6, GPT-4.1 |
| Reasoning | `ai.chat` with `request.reason` — `effort` (`none`..`max`, clamped to the model's `reasoningEfforts`) → `reasoning_effort`; `summary`/`mode`/`context` use Responses | GPT-5.x, GPT-6, o3 |
| Tools / function calling | `ai.chat` with `tools` | GPT-5.x, GPT-6, GPT-4.1 |
| Hosted tools | `ai.chat` with `hostedTools` (Responses): `web_search` (allowedDomains only), `file_search`, `code_interpreter`, `image_generation`, `mcp`; `web_fetch` rejected | Responses models |
| Structured output | `ai.chat` with a schema `responseFormat` | GPT-5.x, GPT-6, GPT-4.1 (strict json_schema) |
| Audio output | `ai.chat` with `modalities: ['text', 'audio']` + `audio: { voice, format }` | `gpt-audio-1.5` |
| Image generation (+ stream) | `ai.image.generate` | GPT Image (`gpt-image-2`) |
| Image edit (+ stream) | `ai.image.edit` (`image` + `references`, `mask`, `inputFidelity`) | GPT Image (`gpt-image-2`) |
| Transcription (+ stream) | `ai.transcribe` (incl. `diarized_json` + `knownSpeakers`) | `gpt-transcribe`, `gpt-4o-transcribe-diarize`, `whisper-1` |
| Live transcription | `ai.transcribe.live` (Realtime API transcription session over WebSocket: 24 kHz PCM16 in, deltas out; `providerOptions.openai.liveTurns` says whether the server hears pauses or the client commits; `request.extra.session` adds session fields) | `gpt-live-transcribe`, `gpt-realtime-whisper`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, `whisper-1` |
| Speech / TTS | `ai.speech` (any voice, incl. custom voice ids) | `gpt-4o-mini-tts`, `tts-1`, `tts-1-hd` |
| Embeddings | `ai.embed` (`task: 'query' \| 'document'` applies the model's `embedding.prefixes`; OpenAI has no task type) | `text-embedding-3-small` / `-large` |
| Decisions | `ai.decide` (`/v1/decisions`) | `gpt-6-luna` |
| Batches | `ai.batch` (JSONL upload, 24h window) | Chat and Responses models |

Other request fields passed through: `seed`, `verbosity`, `serviceTier`, `metadata` (Chat Completions sends it only when `store` is on), `moderate` (inline `omni-moderation-latest`), `cacheBreakpoint` on content. Responses carry `citations`, `images`, `audio`, `moderation`, `serviceTier`; `usage` counts cache writes, audio, reasoning, and hosted tool calls once each; `usage.text.input` excludes cache reads (`cached`) and writes (`cacheWrite`), and 12-hour cache writes are `cacheWriteLong` (priced apart from 30-minute writes).

Through Responses, reasoning comes back encrypted (`include: reasoning.encrypted_content`, unless `store` is on) as `openai-responses-v1` reasoning details and is replayed from the assistant message's `reasoning` on later turns — only when that reasoning's `provider` is this provider's `name` or unset, so reasoning from OpenRouter or Bedrock is never sent to OpenAI.

Other wire details: `toolsOneAtATime` sends `parallel_tool_calls: false`, and Chat Completions otherwise omits the parameter (o3 rejects it); an assistant turn of only tool calls is sent with no content, not an empty text part.

### Strict / structured output

The provider only emits OpenAI-shaped strict schemas (`supportedStrictFamilies = {'openai'}`). The dialect is the model's data: its `schema` rules (`ModelInfo.schema`, which `@aeye/models` fills), else `OPENAI_SCHEMA_DEFAULTS` (`{ base: 'openai' }`), the provider's declared default; nothing is read from the model id. Strict mode for a tool or structured output engages only when the model declares the `toolsStrict` / `structured` capability (or its rules say `strict`); otherwise it silently falls back to the dialect's non-strict profile. A fine-tune `listModels` reports (owned by your account) gets `schema: { base: 'openai-finetuned' }` from the API's `owned_by`. A shared `SchemaBudget` is used so tools and the response format cooperate on per-request limits. A non-strict `json_schema` response format is sent to the Responses API with an explicit `strict: false`, because Responses treats an unflagged one as strict.

### Where per-model behaviour lives

Everything the provider decides per model is read from `ModelInfo`, never from the id:

- `supportedParameters`: an optional setting the model doesn't list (`temperature`, `topP`, penalties, `logitBias`, `logProbabilities`, `seed`, `stop`, `reason`, `verbosity`, `serviceTier`) is never sent, also when the provider is called directly (`supportedRequest` from `@aeye/ai`);
- `providerOptions.openai` (`OpenAIModelOptions`, mostly measured live): `responsesOnly` / `chatOnly`, `reasoningOffOnly` (sampling settings sent only while the model doesn't reason), `defaultEffort`, `chatEfforts` / `responsesEfforts`, `responsesRefuses`, `chatToolsWhileReasoning` (false: tool requests that reason go to Responses), `parallelToolCalls`, `serviceTiers`, `toolSearch`, `customTools`, `cacheBreakpoints`, `reasoningModes` / `reasoningContexts` / `reasoningSummaries`, `dimensions` (embeddings), `transcriptionFormats` / `transcriptionChunking`, `liveTurns` (`'vad'` or `'client'`), `transparentBackground` / `inputFidelity` / `partialImages` (images). Without data: `OPENAI_MODEL_DEFAULTS` (`{ responsesOnly: false }`), and a setting left unknown is sent as asked;
- `schema`: the schema rules (above);
- `reasoningEfforts`: efforts are clamped to them.

Override any of it per model with the AI config's `modelOverrides` (`providerOptions` and `schema` merge field by field).

That default is correct for api.openai.com, which speaks exactly one dialect. **A subclass that fronts other providers' models must widen it** — `supportedStrictFamilies` is the gate on the whole family resolution, so leaving it at `{'openai'}` sends every other family's tool schemas out as LENIENT no matter what the model declares. `OpenRouterProvider` sets `{'openai', 'anthropic', 'google', 'xai'}` for this reason; `AWSProvider` sets `{'openai', 'anthropic', 'google'}`.

## Usage examples

```typescript
// Vision
await ai.chat.get({
  messages: [{
    role: 'user',
    content: [
      { type: 'text', content: 'Describe this image' },
      { type: 'image', content: 'https://example.com/cat.png' },
    ],
  }],
});

// Tools (`a` schemas from @aeye/schema, bound for the call)
import { a } from '@aeye/schema';
await ai.chat.get({
  messages: [{ role: 'user', content: 'Weather in SF?' }],
  tools: [{
    name: 'get_weather',
    description: 'Get current weather',
    parameters: a.object({ location: a.string() }).bind(),
  }],
  toolChoice: 'auto',
});

// Image generation
await ai.image.generate.get({ prompt: 'A sunset over mountains', size: '1024x1024' });

// Embeddings
await ai.embed.get({ texts: ['Hello world'] });
```

## Extending for OpenAI-compatible providers

`OpenAIProvider<TConfig>` is designed for subclassing. Override:

- `createClient(config)` — point at a different `baseURL` / set custom headers.
- `convertModel(model)` — enrich `ModelInfo`.
- `listModels(config)` — custom model discovery.
- `augmentChatRequest` / `augmentChatMessage` / `augmentChatContent` / `augmentChatChunk` / `augmentChatResponse` — inject provider-specific params and parse extra response fields.
- `chatHeaders(params)` — extra HTTP headers per Chat Completions request (none by default).
- `send` / `finish` — run a custom operation through the provider's hooks and retries.
- `augmentImageGenerateRequest`, `augmentImageEditRequest`, `augmentTranscriptionRequest`, `augmentSpeechRequest`, `augmentEmbeddingRequest`, `augmentEmbeddingResponse` (read an endpoint's extra embedding fields, e.g. a reported cost).
- `supportedStrictFamilies` — widen accepted strict descriptor families.
- `usesResponses(request, modelId, config, model?)` — decide when chat goes to the Responses API.
- `defaults` — the built-in default model id per operation.

```typescript
class AzureProvider extends OpenAIProvider {
  readonly name = 'azure';
  protected createClient(config: OpenAIConfig) {
    return new OpenAI({ apiKey: config.apiKey, baseURL: 'https://my.openai.azure.com/v1' });
  }
}
```

## Gotchas

- `apiKey` is required by the type; this package does not auto-read `OPENAI_API_KEY` for you (you pass it in).
- Model is required at request time — supply it via `request.model`, `ctx.metadata.model`, request metadata, or `defaultModels`. Missing model throws `ProviderError`.
- `store` defaults to `false`; set it explicitly if you rely on OpenAI storing calls.
- Context-window overflow is not thrown on the chat path — the executor/streamer returns a `Response` with `finishReason: 'length'` instead.
- Streaming chat always sends `stream_options.include_usage: true` so usage arrives in trailing chunks.
- Retry types (`RetryConfig`, `RetryEvents`) are accepted structurally via `OpenAIConfig` but are not re-exported from the package entry point.
- Zero data retention: with `privacy.zdrAccount`, a call that requires it (`metadata.zdr` or `privacy.requireZDR`) goes with `store: false` (reasoning carried encrypted), and file search, code interpreter, MCP tools and batches are refused; without it the call is refused with `ZDRError`.
