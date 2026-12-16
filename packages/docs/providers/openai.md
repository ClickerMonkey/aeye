# OpenAI Provider

The OpenAI provider supports the full range of OpenAI's API capabilities, through both Chat Completions and the Responses API.

## Installation

```bash
npm install @aeye/openai openai
```

Requires Node >= 22 (the `openai` SDK v7 needs it).

## Configuration

```typescript
import { OpenAIProvider } from '@aeye/openai';

const openai = new OpenAIProvider({
  apiKey: process.env.OPENAI_API_KEY!,
  baseURL: 'https://api.openai.com/v1',  // optional, default
  organization: 'org-xxx',                // optional
  project: 'proj-xxx',                    // optional
  store: true,                            // optional, allow storage (default false)
  api: 'auto',                            // optional: 'auto' | 'chat' | 'responses'
  privacy: { zdrAccount: true },          // optional: the org has OpenAI's zero-data-retention arrangement
  retry: {
    maxRetries: 3,
    initialDelay: 1000,
    maxDelay: 30000,
    backoffMultiplier: 2,
    jitter: true,
    retryableStatuses: [429, 500, 502, 503, 504],
    timeout: 60000,
  },
  defaultModels: {
    chat: 'gpt-5.4-mini',
    imageGenerate: 'gpt-image-2',          // default
    imageEdit: 'gpt-image-2',              // default
    imageAnalyze: 'gpt-5.4-mini',          // default
    transcription: 'gpt-transcribe',       // default
    speech: 'gpt-4o-mini-tts',             // default
    embedding: 'text-embedding-3-small',   // default
    decision: 'gpt-6-luna',                // default
  },
  hooks: {
    chat: {
      beforeRequest: (request, params, ctx, metadata) => {},
      afterRequest: (request, params, response, ctx, metadata) => {},
      onError: (request, params, error, ctx, metadata) => {},
    },
  },
});
```

Hooks exist for `chat`, `responses`, `imageGenerate`, `imageEdit`, `transcribe`, `speech`, `embed`, `rerank` (for OpenAI-compatible subclasses such as OpenRouter), and `decide`. `connectWebSocket` replaces how a live transcription session opens its WebSocket (Node's built-in `WebSocket` by default). Image analysis runs as chat and reports through the chat (or responses) hooks.

### A ChatGPT plan instead of an API key

> New in 0.17.0, written from OpenAI's docs and not yet tried on a real plan: please report what you find.

`ChatGPTProvider` spends the user's ChatGPT Plus or Pro plan, after they sign in with ChatGPT. OpenAI offers this to open-source and locally hosted apps; a paid or remotely hosted app [asks OpenAI first](https://developers.openai.com/siwc/token-sharing-open-source).

```typescript
import { ChatGPTProvider, ChatGPTSession, createChatGPTHostId, signInWithChatGPT } from '@aeye/openai';
import { openaiModels } from '@aeye/models';

const hostId = createChatGPTHostId(); // once for this installation, then kept
const credentials = await signInWithChatGPT({ appName: 'My App', hostId, open: url => console.log(url) });
const session = new ChatGPTSession({ credentials, onChange: saveEncrypted });
const ai = AI.with().providers({ chatgpt: new ChatGPTProvider({ session, models: openaiModels }) }).create();
```

It does chat (tools, structured output, reasoning, images and files in, and the `web_search` hosted tool) and nothing else, and leaves out the settings the plan refuses, such as `maxTokens` and `temperature`. The [package's README](https://github.com/ClickerMonkey/aeye/tree/main/packages/openai#a-chatgpt-plan-instead-of-an-api-key) covers signing in from a server, several people with a plan each, and errors.

### Chat Completions or Responses

With `api: 'auto'` (the default), chat requests use Chat Completions unless they need the Responses API:

- the model is Responses-only (`providerOptions.openai.responsesOnly` in its data, which `@aeye/models` sets from each model's docs page; a model without data isn't),
- the request has `hostedTools`,
- a tool sets `format`, `defer`, or `async` (see [Tool Features](#tool-features)),
- `reason` sets `mode`, `summary`, or `context`, or
- the request has tools and a reasoning `effort` other than `none` (Chat Completions drops reasoning between tool calls, and gpt-5.4 and later reject function tools with reasoning there).

`'chat'` or `'responses'` forces one API. Through Responses, reasoning comes back encrypted (unless `store` is on) and is replayed on later turns, so multi-turn reasoning works without stored responses. Only reasoning OpenAI produced (`reasoning.provider` `'openai'`, or unset) is replayed: reasoning relayed by OpenRouter or made on Bedrock is left out, since OpenAI can't decrypt it.

### Per-model data

The provider reads what each model takes from its `ModelInfo`, never from its id: `supportedParameters` (an optional setting the model doesn't list is never sent, also when the provider is called directly), `providerOptions.openai` (`OpenAIModelOptions`, mostly measured against the live API: `responsesOnly` / `chatOnly`, which settings go only while the model doesn't reason, its default effort and the efforts each API takes, whether Chat Completions takes tools while reasoning, service tiers, cache breakpoints, `liveTurns` for live transcription, image and transcription options; default `OPENAI_MODEL_DEFAULTS`), `schema` (the schema rules; default `OPENAI_SCHEMA_DEFAULTS`, OpenAI's dialect, strict where the model has `toolsStrict` / `structured`) and `reasoningEfforts`. Register `openaiModels` from `@aeye/models` for the data, and change any of it per model with `modelOverrides`.

## Capabilities

| Capability | Models | API Method |
|-----------|--------|------------|
| Chat | GPT-5.x, GPT-6, GPT-4.1 | `ai.chat` |
| Vision | GPT-5.x, GPT-6, GPT-4.1 | `ai.chat` with images, `ai.image.analyze` |
| Reasoning | GPT-5.x, GPT-6, o3 | `ai.chat` with `reason` |
| Tools | GPT-5.x, GPT-6, GPT-4.1 | `ai.chat` with tools |
| Hosted tools | Responses models | `ai.chat` with `hostedTools` |
| Structured Output | GPT-5.x, GPT-6, GPT-4.1 | `ai.chat` with schema |
| Audio output | gpt-audio | `ai.chat` with `modalities: ['text', 'audio']` |
| Image Generation | GPT Image (gpt-image-2) | `ai.image.generate` |
| Image Editing | GPT Image (gpt-image-2) | `ai.image.edit` |
| Speech (TTS) | gpt-4o-mini-tts, tts-1 | `ai.speech` |
| Transcription | gpt-transcribe, gpt-4o-transcribe-diarize | `ai.transcribe` |
| Live transcription | gpt-live-transcribe, gpt-realtime-whisper, gpt-4o(-mini)-transcribe, whisper-1 | `ai.transcribe.live` (Realtime API) |
| Embeddings | text-embedding-3-* | `ai.embed` (`task` applies the model's prefixes; OpenAI has no task type) |
| Decisions | gpt-6-luna | `ai.decide` |
| Batches | Chat and Responses models | `ai.batch` |

## Request Features

Beyond the common chat fields, OpenAI sends:

| Request field | Sent as |
|---|---|
| `reason.effort` (`none`..`max`) | `reasoning_effort`, clamped to the model's accepted efforts when the registry lists them |
| `seed`, `verbosity`, `serviceTier`, `metadata` | `seed`, `verbosity`, `service_tier`, `metadata` (Chat Completions sends `metadata` only when `store` is on) |
| `modalities` + `audio` | audio output (`{ voice, format }`; format defaults to mp3, or PCM when streaming) |
| `moderate: true` | inline moderation with `omni-moderation-latest`; verdicts come back as `response.moderation` |
| `hostedTools` | Responses tools: `web_search` (`allowedDomains`; `blockedDomains` is rejected), `file_search`, `code_interpreter`, `image_generation`, `mcp`. `web_fetch` is rejected. |
| `cacheBreakpoint` on content | a prompt cache breakpoint |
| `toolChoice: { allowed, required? }` | `allowed_tools` (`mode` `required` or `auto`), on both APIs |
| `toolsOneAtATime: true` | `parallel_tool_calls: false`. Otherwise Chat Completions leaves the parameter out (parallel calls are the default, and o3 rejects the parameter); Responses sends it with any tools |
| `responseFormat` (schema) | `json_schema`, with `strict: true` when the schema fits OpenAI's strict dialect. A non-strict schema is marked `strict: false` on Responses, which treats an unflagged schema as strict |
| `detail` / `name` on content | image detail / file name |

Responses carry `citations`, `images`, `audio`, `moderation`, and `serviceTier` when present, and `usage.tools` counts hosted tool calls. `usage.text.input` excludes the prompt's cache reads (`cached`) and writes (`cacheWrite`); writes with the 12-hour lifetime are `cacheWriteLong`, priced at the 12h write price (2.5x input on the gpt-6 models, against 1.25x for 30-minute writes).

An assistant turn of only tool calls is sent with no content rather than an empty text part, which some OpenAI-compatible upstreams reject.

## Tool Features

| Tool option | Sent as |
|---|---|
| `format: { type: 'text' }` | a Responses custom tool; the text comes back as `{ input }` arguments |
| `format: { type: 'grammar', syntax, definition }` | a Responses custom tool constrained by the Lark or regex grammar. On Chat Completions (`api: 'chat'`) it is a one-field function whose description carries the grammar. |
| `defer: true` | `defer_loading` on the tool, plus the hosted `tool_search` tool |
| `async: true` | the Responses `async` flag |

Custom tool calls stream as tool call arguments and replay on later turns as `custom_tool_call` items. See [Tool Calling](/guides/tool-calling#free-text-and-grammar-tools).

## Decisions

`ai.decide` calls `/v1/decisions` (default model `gpt-6-luna`). A conversation `input` is sent as Responses input; choices and levels go as `{ value, description }` and `{ label }` lists, and answers come back keyed by question name. Usage is priced from the model's token pricing. See [Decisions](/guides/decisions).

```typescript
const { answers } = await ai.decide.get({
  input: 'Cancel my subscription right now.',
  questions: { churn: { type: 'predicate', instructions: 'Does the user want to cancel?' } },
});
```

## Zero data retention

OpenAI keeps abuse-monitoring logs up to 30 days unless the organization (or project) has OpenAI's zero-data-retention arrangement; say so with `privacy: { zdrAccount: true }`. A call that requires ZDR (`metadata.zdr`, or `privacy.requireZDR` for every call) then goes with `store: false` (reasoning carried encrypted), and file search, code interpreter, MCP tools and batches are refused. Without the arrangement such a call is refused with `ZDRError` before anything is sent. `ModelInfo.privacy` says which models are eligible (image models other than gpt-image-2, gpt-image-1.5 and gpt-image-1-mini are not).

## Batches

`ai.batch.submit` uploads the requests as a JSONL file (`purpose: 'batch'`) and creates a batch with a 24 hour completion window, billed at about half the normal price. The requests go to `/v1/chat/completions`, or to `/v1/responses` when any of them needs the Responses API. Once the batch completes, `ai.batch.get` reads its output and error files and returns the results in request order. See [Batches](/guides/batch).

## Usage

```typescript
const ai = AI.with()
  .providers({ openai })
  .create();

// Chat
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'Hello' }],
});

// With vision
const described = await ai.chat.get({
  messages: [{
    role: 'user',
    content: [
      { type: 'text', content: 'Describe this image' },
      { type: 'image', content: 'https://example.com/img.png', detail: 'high' },
    ],
  }],
});

// Web search (uses the Responses API)
const answer = await ai.chat.get({
  messages: [{ role: 'user', content: 'What changed in the latest Node release?' }],
  hostedTools: [{ type: 'web_search' }],
});
console.log(answer.citations);

// Image generation
const img = await ai.image.generate.get({
  prompt: 'A sunset over mountains',
  size: '1024x1024',
  quality: 'high',
  outputFormat: 'webp',
  outputCompression: 80,
});
```

## Error Types

```typescript
import {
  ProviderError,
  ProviderAuthError,
  RateLimitError,
  ProviderRateLimitError,
  ProviderQuotaError,
  ContextWindowError,
} from '@aeye/openai';
```

## As Base Class

`OpenAIProvider` can be extended for OpenAI-compatible APIs:

```typescript
class AzureProvider extends OpenAIProvider {
  readonly name = 'azure';
  // customize as needed, e.g. override the protected `defaults` model ids
}
```

Subclasses can add HTTP headers to Chat Completions requests by overriding the protected `chatHeaders(params)`, and run their own operations through the provider hooks with the protected `send` and `finish`; `OpenRouterProvider` uses both.

See [Custom Providers](/guides/custom-providers) for details.
