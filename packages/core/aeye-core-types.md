# @aeye/core — Type model & utilities

The shared, provider-agnostic type model (`src/types.ts`) plus helper functions (`src/common.ts`) and Node resource helpers (`src/to.ts`). All re-exported from `@aeye/core`.

## Component interface

Every primitive implements `Component`:

```typescript
interface Component<TContext = {}, TMetadata = {}, TName extends string = string,
  TInput extends object = {}, TOutput = string,
  TRefs extends Tuple<ComponentCompatible<TContext, TMetadata>> = []> {
  kind: string;                 // 'prompt' | 'tool' | 'agent' (or custom)
  name: TName;
  description: string;
  refs: TRefs;
  run(...[input, ctx]: OptionalParams<[TInput, Context<...>]>): TOutput;
  applicable(...[ctx]): Promise<boolean>;
  metadata(): TMetadata;
  metadata(input?, ctx?): TMetadata | Promise<TMetadata>;
}
```

Useful generic helpers exported alongside it: `AnyComponent`, `ComponentCompatible<C,M>`, `ComponentTuple`, and extractors `ComponentContext<C>`, `ComponentMetadata<C>`, `ComponentInput<C>`, `ComponentOutput<C>`, `ComponentRefs<C>`, `ComponentsAll<C>` (transitive refs), `Names<T>`. Type plumbing: `Tuple<T>` (`[] | [T, ...T[]]`), `Simplify`, `Extend`, `Plus`, `RequiredKeys`, `OptionalParams` (makes trailing params optional when they have no required keys — why `run()`/`get()` can be called with no args).

## Context

`Context<TContext, TMetadata>` = your `TContext` intersected with core execution fields:

```typescript
type Context<TContext, TMetadata> = TContext & {
  messages?: Message[];
  execute?: Executor<TContext, TMetadata>;
  stream?: Streamer<TContext, TMetadata>;
  signal?: AbortSignal;
  estimateUsage?: (message: Message) => Usage | undefined;
  maxOutputTokens?: number;     // reserve tokens for the model's output
  contextWindow?: number;       // override window size for trimming
  outputRetries?: number;       // default 2
  forgetRetries?: number;       // context-trim retries, default 1
  userTurn?: string;            // user message a prompt adds with no conversation; default DEFAULT_USER_TURN ('Begin.')
  resolveTool?(name, ctx, info): ToolResolution | undefined | Promise<…>; // dynamic tool calling for every prompt; a prompt's own wins
  toolRetries?: number;         // default 2
  errorFormat?: ErrorFormatInput;              // how bad args/outputs are told to the model; default 'full'
  schemaFallbacks?: readonly SchemaFallback[]; // steps when a provider rejects a schema; default SCHEMA_FALLBACKS
  instance?: Instance<any>;     // current execution instance
  runner?: Runner;              // override how components execute (see withEvents)
  toolCallId?: string;          // set by the prompt loop before a tool's call()
};
```

`Executor` / `Streamer` are the functions you must supply to actually run a prompt:

```typescript
type Executor<TContext, TMetadata> =
  (request: Request, context, metadata?, signal?: AbortSignal) => Promise<Response>;

type Streamer<TContext, TMetadata> =
  (request: Request, context, metadata?, signal?: AbortSignal) => AsyncGenerator<Chunk, Response>;
```

## Messages & content

```typescript
type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

interface Message {
  role: MessageRole;
  content: string | MessageContent[];
  tokens?: number;          // used for automatic context trimming
  name?: string;
  toolCallId?: string;      // role: 'tool' — links result to a ToolCall
  failure?: ErrorKind;      // role: 'tool' — set on a failed result: 'model' | 'tool'
  toolCalls?: ToolCall[];   // role: 'assistant' — model wants to call tools
  refusal?: string;
  reasoning?: Reasoning;    // `reasoning.provider` names who produced it (replayed only to that provider)
  cache?: Record<string, any>;
}

interface MessageContent {           // type: 'text' | 'image' | 'file' | 'audio' | 'video'
  type: MessageContentType;
  content: Resource;                 // string | URL | Blob | Uint8Array | stream | ...
  format?: string;                   // 'png', 'mp3', 'pdf', ...
  name?: string;                     // file name shown to the model
  detail?: ContentDetail;            // 'auto' | 'low' | 'high' | 'original'
  cacheBreakpoint?: boolean;         // end of a reusable prefix the provider should cache
}

interface ToolCall {
  id: string; name: string;
  arguments: string;                 // JSON string
  invalid?: string;                  // set by a relaying provider that already found the args wrong
}
interface ToolDefinition {
  name: string; description?: string;
  parameters: Bound<unknown>;        // the bound `a` schema; rendered by the provider's plan
  strict?: boolean | number;
  errorFormat?: ErrorFormatInput;    // how bad args are told to the model
  plan?: RenderedRequest;            // pinned by prepareRequest; the prompt decodes through it
  format?: ToolTextFormat;           // free text ({ type: 'text' }) or grammar-constrained text instead of JSON
  defer?: boolean;                   // loaded only when the model searches for it
  async?: boolean;                   // the model keeps working while the tool runs
}
```

## Request & Response

```typescript
interface Request extends BaseRequest {   // BaseRequest: { model?: ModelInput; extra?: ... }
  name?: string;
  messages: Message[];
  temperature?: number;           // 0.0–2.0
  maxTokens?: number;
  topP?: number;                  // 0.0–1.0
  frequencyPenalty?: number;      // -2.0–2.0
  presencePenalty?: number;       // -2.0–2.0
  stop?: string | string[];
  logProbabilities?: boolean;
  logitBias?: Record<string, number>;
  tools?: ToolDefinition[];
  toolsOneAtATime?: boolean;
  toolChoice?: ToolChoice;        // 'auto' | 'none' | 'required' | { tool: string } | { allowed: string[]; required? }
  responseFormat?: ResponseFormat;// 'text' | 'json' | { type: Bound, strict, schemaDelivery?, errorFormat?, plan? }
  errorFormat?: ErrorFormatInput; // for every schema in the request (a tool's/prompt's own wins)
  plan?: RenderedRequest;         // set by prepareRequest
  templates?: RequestTemplates;   // text re-rendered for the plan once the model is known
  reason?: Reason;                // { effort?: ReasoningEffort; maxTokens?; mode?: 'pro'; context?; summary?; exclude? }
  cacheKey?: string;
  userKey?: string;
  seed?: number;
  verbosity?: Verbosity;          // 'low' | 'medium' | 'high'
  serviceTier?: ServiceTier;      // 'auto' | 'default' | 'flex' | 'fast' | 'scale'
  metadata?: Record<string, string>; // tags the provider stores with the request
  modalities?: OutputModality[];  // 'text' | 'image' | 'audio'
  audio?: AudioOutput;            // voice and format when modalities includes audio
  hostedTools?: HostedTool[];     // tools the provider runs itself (web search, ...)
  moderate?: boolean;             // run the provider's moderation
}

interface Response extends BaseResponse {  // BaseResponse: { usage?, model, extra? }
  content: string;
  toolCalls?: ToolCall[];
  finishReason: FinishReason;     // 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'refusal'
  lengthReason?: LengthReason;    // which limit a 'length' finish hit: 'output' | 'context', when the provider says
  refusal?: string;
  reasoning?: Reasoning;
  citations?: Citation[];
  images?: GeneratedImage[];
  audio?: GeneratedAudio;
  moderation?: Moderation;
  serviceTier?: ServiceTier;
}

interface Chunk extends BaseChunk {        // streaming delta
  content?: string;
  toolCallNamed?: ToolCall;       // name fully received
  toolCallArguments?: ToolCall;   // args streaming
  toolCall?: ToolCall;            // fully received
  finishReason?: FinishReason;
  refusal?: string;
  reasoning?: Reasoning;
  citations?: Citation[];
  images?: GeneratedImage[];
  audio?: GeneratedAudio;         // partial; join with accumulateAudio
  moderation?: Moderation;
  serviceTier?: ServiceTier;
}
```

`REASONING_EFFORTS` lists the efforts, cheapest first: `'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'` (`ReasoningEffort`). Models accept different subsets; `@aeye/ai` clamps to what the model takes.

## Usage

`Usage` mirrors model pricing for cost tracking — per-modality token counts (`text`, `audio`, `image`, `reasoning`, `embeddings`), hosted tool calls by type (`tools`), plus an optional `cost` in dollars.

```typescript
interface Usage {
  text?: { input?; output?; cached?; cacheWrite?; cacheWriteLong? };
  audio?: { input?; output?; seconds? };
  image?: { input?; tokens?; output?: { quality; size: { width; height }; count }[] };
  reasoning?: { input?; output?; cached? };
  embeddings?: { count?; tokens?; images? };
  tools?: Partial<Record<HostedToolType, number>>;
  cost?: number;
}
```

Each text token is counted once, in the category it is billed at. The prompt is `input + cached + cacheWrite + cacheWriteLong`, so **`text.input` is only the part neither read from nor written to the prompt cache**: a prompt that is almost all cache reads or writes has a tiny `input`. Providers whose APIs report prompt totals (OpenAI, OpenRouter) split them into these fields. `cacheWriteLong` is a longer-lived cache tier priced apart from `cacheWrite` (OpenAI's 12-hour writes) and is not counted in `cacheWrite`. `output` excludes reasoning tokens (those are `reasoning.output`).

## Instances & Events (lifecycle tracking)

```typescript
type InstanceStatus = 'pending' | 'running' | 'completed' | 'failed' | 'interrupted';

interface Instance<C extends AnyComponent> {
  parent?: Instance<AnyComponent>;
  id: string; component: C; context; input; status: InstanceStatus;
  started?; running?; completed?;       // timestamps (ms)
  error?; output?; children?: Instance<...>[];
}

interface Events<TRoot extends AnyComponent> {
  onStatus?: (node: Instance<...>) => void;
  onChild?: (node, child) => void;
  onPromptEvent?: (instance, event: PromptEvent<...>) => void;
}
```

A `Runner` wraps every component execution. Use `withEvents(events)` to build one:

```typescript
import { withEvents } from '@aeye/core';

const runner = withEvents({
  onStatus: (i) => console.log(`${i.component.name}: ${i.status}`),
  onPromptEvent: (_i, e) => { if (e.type === 'usage') console.log('tokens', e.usage); },
});

await prompt.get('result', { text: 'hi' }, { execute, messages: [], runner });
```

## `common.ts` utilities

- `resolveFn(fn, reprocess?)` — normalizes a `Fn<R, A>` (value | promise | function) into `(...args) => Promise<R>`. The pattern behind every `schema`/`config`/`input`/`*Fn` field.
- Usage helpers: `accumulateUsage(target, add)`, `getInputTokens`, `getOutputTokens`, `getTotalTokens` (`getInputTokens` sums the `input` fields only, not `cached`/`cacheWrite`).
- Reasoning/audio helpers: `accumulateReasoning`, `getReasoningText`, `replaysTo(reasoning, provider)` (whether a provider gets this reasoning back), `accumulateAudio`.
- Conversion helpers: `getModel(input)`, `getResponseFromChunks(chunks, model?)`, `getChunksFromResponse(response)`.
- JSON helpers: `extractJSONObject(text)`, `repairStringEncodedFields(...)` (top-level fields a model sent as JSON strings).
- Async helpers: `isPromise`, `isAsyncGenerator`, `isSettled`, `resolve`, `yieldAll`, `consumeAll`.
- `Fn<R, A>`, `FnResult`, `FnArgs`, `FnResolved`, `Resolved<T>` type helpers.

## `to.ts` resource helpers (Node only — excluded from the browser build)

`getResourceFormat`, `toURL`, `toBase64`, `toText`, `toStream`, `toReadableStream`, `toFile`, plus MIME helpers `normalizeMimeType`, `sniffMimeType(bytes)` (tells untyped bytes by their signature) and `mimeExtension` — convert a `Resource` (string, URL, Blob, Uint8Array, stream, file path, …) to the form a provider needs. Import these only in Node contexts; the browser entry omits them.
