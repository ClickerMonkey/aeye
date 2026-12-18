# @aeye/core — Prompt

`Prompt` (`src/prompt.ts`) generates an AI response from a Handlebars-templated message, optionally calls tools in a loop, and decodes structured output through an `@aeye/schema` schema with automatic re-prompting.

```typescript
class Prompt<TContext = {}, TMetadata = {}, TName extends string = string,
  TInput extends object = {}, TOutput extends object | string = string,
  TTools extends Tuple<ToolCompatible<TContext, TMetadata>> = []>
  implements Component<...>
```

`TOutput` is the schema's code-shape type: with `a.codec` **any** value (a built AST/class instance, a number, an array, …); it types `validate` and the output.

A `Prompt` only does real work when the context supplies `execute` and/or `stream` (see [types doc](./aeye-core-types.md)). Without them, get/run yields nothing.

## `PromptInput` (constructor config)

| Field | Type | Notes |
|------|------|-------|
| `name` | `string` | Unique identifier. |
| `description` | `string` | Informational. |
| `content` | `string` | Handlebars template, sent as the system message. `{{tools}}` is auto-appended (wrapped in `<tools>`) when tools exist and you didn't include it. |
| `userTurn?` | `string` | User message added after the system message when there's no conversation (Anthropic, Bedrock and some OpenRouter hosts require one). Defaults to `ctx.userTurn`, then `DEFAULT_USER_TURN` (`'Begin.'`). |
| `input?` | `Fn<Record<string,any>, [TInput?, ctx, encode]>` | Maps raw input → template variables. `encode(value)` writes an output value the way the model writes it. |
| `schema?` | `a` schema or bundle (`Bindable<TOutput, [ctx, input]>`) | Output schema; a bundle's dynamic step takes `(ctx, input)`. Omitted → text; `a.string()` → the text, checked against it. Use `applicable` for "not here". |
| `errorFormat?` | `ErrorFormatInput` | How an answer that doesn't fit is told to the model. Wins over `ctx.errorFormat`. |
| `strict?` | `boolean \| number` | Strict-mode policy, default `1`. See [schema doc](./aeye-core-schema.md). |
| `schemaDelivery?` | `'auto' \| 'structured' \| 'json' \| 'prompt'` | How the output schema reaches the model. Default `'auto'`: structured output when the model's dialect can express it, else the schema as prompt text. |
| `schemaFallbacks?` | `readonly SchemaFallback[]` | Steps taken, in order, when a provider rejects a schema (`SchemaRejectedError`); each emits `schemaFallback`. Defaults to `ctx.schemaFallbacks`, then `SCHEMA_FALLBACKS` (output strict → non-strict → JSON mode → text; tools strict → non-strict). |
| `runtimeSchemaFallback?` | `boolean` | Default `true`. Under `'auto'`, an empty/unparseable answer or a failed request retries once with the schema as prompt text (uses one `outputRetries`). `false` disables this and the `schemaFallbacks` steps. |
| `config?` | `Fn<Partial<Request> \| false, [TInput?, ctx]>` | Per-request overrides (temperature, model, toolChoice, …). `false` ⇒ prompt not compatible. |
| `reconfig?` | `(stats: PromptReconfigInput, ctx) => PromptReconfig` | Adapt config after each iteration based on runtime stats. |
| `tools?` | `TTools` | Tools the model may call. |
| `toolExecution?` | `'sequential' \| 'parallel' \| 'immediate'` | Default `immediate`. Under `parallel`/`immediate`, calls whose tools' `parallelClaims` conflict run one after another in model order (see [tools](./aeye-core-tools.md)). |
| `toolRetries?` | `number` | Retry failed tool calls. Default 2. |
| `toolIterations?` | `number` | Max tool-calling loop iterations. Default 3. |
| `toolsMax?` | `number` | Stop sending tools after this many successes. |
| `toolsOnly?` | `boolean` | Only call tools, don't generate text. |
| `toolsComplete?` | `boolean` | Auto-synthesize tool results for unpaired `tool_calls` (abort/interrupt). Default `true`. |
| `outputRetries?` | `number` | Retries to get valid structured output. Defaults to ctx (2). |
| `forgetRetries?` | `number` | Context-trimming retries. Defaults to ctx (1). |
| `continueRetries?` | `number` | Times a text answer cut off at the output token limit is continued and joined. Defaults to ctx (0: the cut-off text is the output). |
| `validationErrorMaxLength?` | `number` | Truncate validation errors fed back to the model. Default 4096. |
| `retool?` | `Fn<RetoolResult, [TInput?, ctx]>` | Dynamically select tools (by name or object), or `false` if incompatible. |
| `dynamic?` | `boolean` | Re-resolve input/content/config/schema/tools each iteration; `undefined` ends the loop. |
| `excludeMessages?` | `boolean` | Don't include `ctx.messages` when rendering. |
| `onToolResult?` | `(event: ToolResultEvent<TContext, TMetadata, TTools>) => unknown \| Promise<unknown>` | Intercept each tool's **success** result before the model sees it; the return value is what's presented (serialized like any tool result). Model-facing only. See [Tool result transformer](#tool-result-transformer). |
| `onToolIntercept?` | `(tool, args, ctx, call: ToolCall) => unknown \| false` | Runs before each valid tool call: return a value to use it as the result without running the tool, `undefined`/`false` to run it. A throw goes the same way as a throw from the tool (`ToolInterrupt`, `PromptSuspend`, or a tool error). |
| `resolveTool?` | `(name, ctx, info: ToolResolveInfo) => ToolResolution \| undefined` (or a promise) | Dynamic tool calling: finds a tool the model called that the request doesn't have. Return the `Tool` (or `{ tool, keep }`) and the call runs like a declared one; `undefined` or a throw keeps "Tool not found". `keep` (default `true`) adds the tool to the run's later requests. One lookup per name per run; each emits `toolResolve`. Defaults to `ctx.resolveTool` (the prompt's own wins). See [Dynamic tool calling](#dynamic-tool-calling). |
| `metadata?` / `metadataFn?` | `TMetadata` / fn | Execution metadata (model, requirements). |
| `validate?` | `(output, ctx) => void \| Promise<void>` | Post-parse hook; throw to re-prompt. |
| `review?` | `(output, context: PromptReviewContext) => PromptReview` | Review the valid output: `{ pass: true }`, or `{ feedback }` to add it as a user message and have the model answer again. Emits `reviewStart`, then `reviewPass` / `reviewFeedback`. |
| `reviewRetries?` | `number` | Rounds the model gets to answer review feedback. Default 1; after that the prompt throws a `PromptError` caused by a `ReviewRejectedError`. |
| `applicable?` | `(ctx) => boolean \| Promise<boolean>` | When false the prompt doesn't run (`get` returns `undefined`) and isn't offered. |
| `types?` | `{ input?, output?, context?, metadata? }` | Declare the generic types explicitly (values are ignored). |

`PromptReconfigInput` stats include: `iteration`, `maxIterations`, `toolParseErrors`, `toolCallErrors`, `tools` (names), `toolSuccesses`, and remaining `toolRetries` / `outputRetries` / `forgetRetries`. `PromptReconfig` lets you return `{ config?, maxIterations?, toolRetries?, outputRetries?, forgetRetries? }`.

Four semantics of that hook are load-bearing and are not visible in the types:

- **`PromptReconfig.maxIterations` is RELATIVE, not absolute.** The loop assigns `maxIterations = iterations + value`, so returning `N` means "this round plus `N - 1` more". Return `budget - stats.iteration` to set an absolute ceiling. Returning `0` **breaks out immediately** — and with no result parsed yet the run then throws its own generic `failed without a specified error`, so `0` is not a graceful stop.
- **`PromptReconfigInput.maxIterations` is the ceiling as it stood BEFORE this call** — whatever the previous round set. A decision that must track a ceiling you are raising in the same call has to use your own value, not this field.
- **The error/success counters are cumulative for the run**, not per round: `toolSuccesses` / `toolParseErrors` / `toolCallErrors` only ever grow, so "did THIS round make progress?" is a delta you keep yourself. `toolRetries` / `outputRetries` / `forgetRetries` are the opposite — they are the *remaining* allowances and count down.
- **`reconfig` runs at the END of an iteration**, after tool dispatch and output parsing and before the `dynamic` re-resolve — so anything it changes takes effect on the NEXT model call.

## Methods

```typescript
get(mode?: PromptGetType, input?: TInput, ctx?: Context): PromptGet<mode, TOutput, TTools>
run(input?: TInput, ctx?: Context): AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined>
applicable(ctx?: Context): Promise<boolean>
metadata(input?, ctx?): TMetadata | Promise<TMetadata>
```

### `get()` modes

| Mode (default `'result'`) | Returns |
|------|---------|
| `'result'` | `Promise<TOutput \| undefined>` — final structured output |
| `'tools'` | `Promise<PromptToolOutput<TTools>[] \| undefined>` — `{ tool, result }[]` |
| `'stream'` | `AsyncGenerator<PromptEvent, TOutput \| undefined>` — all events |
| `'streamTools'` | `AsyncGenerator<PromptToolOutput, TOutput \| undefined>` |
| `'streamContent'` | `AsyncGenerator<string, TOutput \| undefined>` — text deltas only |

`run()` is equivalent to `get('stream', …)`.

```typescript
// Structured result
const r = await prompt.get('result', { text: 'hi' }, { execute, messages: [] });

// Stream text deltas
for await (const chunk of prompt.get('streamContent', { text: 'hi' }, { stream, messages: [] })) {
  process.stdout.write(chunk);
}

// Stream all events
for await (const e of prompt.get('stream', { text: 'hi' }, { stream, messages: [] })) {
  if (e.type === 'textPartial') process.stdout.write(e.content);
  else if (e.type === 'toolStart') console.log('tool:', e.tool.name);
  else if (e.type === 'toolOutput') console.log('result:', e.result);
  else if (e.type === 'complete') console.log('output:', e.output);
}
```

## `PromptEvent` union

Every event carries `request: Request`. Types:

- `request` (`+ iterations`), `textPartial`, `text`, `textComplete`, `textReset` (`+ reason?`, `error?: OutputValidationError` when the output was invalid and the model is asked again)
- `textTruncated` (`+ content`, `continuing`): the reply hit the output token limit; `content` is the text so far
- `refusal`, `reason` / `reasonPartial` (reasoning trace)
- `citations`, `images`, `audioPartial`, `moderation` (what the response carries besides text)
- `toolParseName`, `toolParseArguments` (`+ args`), `toolArgRepairAttempt` (`+ toolCallId, fields, success`)
- `toolResolve` (`+ status: 'resolved' | 'missing' | 'failed'`, `name`, `called`, `via?`, `toolCallId`; `tool` and `keep` when resolved, `error` when failed): a `resolveTool` lookup, one per distinct name per run
- tool lifecycle: `toolStart`, `toolOutput` (`+ result` raw, `+ toModel` presented value), `toolInterrupt`, `toolSuspend`, `toolError` (`+ error, rawArgs?`) — each carries `tool`, `toolCallId` (the model's call id, also on its `role: 'tool'` reply) and `args`. `onToolIntercept(tool, args, ctx, call)` gets the `ToolCall` too. A valid call left unrun because a sibling in the batch was invalid (an unknown tool) is answered `[not run: …; call it again]`
- `message` (`+ message`), `suspend`, `complete` (`+ output`)
- `schemaFallback` (`+ fallback` step name, `error: SchemaRejectedError`)
- `reviewStart`, `reviewPass` (`+ output, attempt`), `reviewFeedback` (`+ output, feedback, attempt`)
- `requestUsage`, `responseTokens`, `usage` (`+ usage`)

## Prompt with tools

```typescript
const advisor = new Prompt({
  name: 'travelAdvisor',
  description: 'Plans a trip',
  content: 'Plan a trip to {{destination}}. Use getWeather to check conditions.',
  input: (i: { destination: string }) => ({ destination: i.destination }),
  tools: [getWeather],                 // see aeye-core-tools.md
  toolExecution: 'parallel',
  toolIterations: 3,
  schema: a.object({
    recommendations: a.array(a.string()),
    packingList: a.array(a.string()),
  }),
});

const advice = await advisor.get('result', { destination: 'Paris' }, { execute, messages: [] });
```

## Tool result transformer

`onToolResult` intercepts each tool's **successful** result *before* it's handed to the model and returns what the model sees instead. It's fully type-safe: `event` is a discriminated union over the prompt's tools, so **narrowing on `event.tool` types both `event.result` and `event.args`** for that tool. The default (unmatched) branch is the catch-all.

```typescript
const prompt = new Prompt({
  name: 'searcher',
  description: 'Searches and answers',
  content: 'Answer using search.',
  tools: [searchTool, mathTool],       // searchTool → { hits, ids }, mathTool → number
  onToolResult: (event) => {
    if (event.tool === 'search') {
      // event.result is the search result; event.args is { query }
      return `Found ${event.result.hits} hits for "${event.args.query}"`;
    }
    // catch-all: here event is the `math` member (event.result: number)
    return event.result;              // pass-through
  },
});
```

- **The return value is what's presented.** It's serialized exactly like an untransformed result — a `string` is used verbatim, anything else is `JSON.stringify`-d — into the `role: 'tool'` message. To pass through unchanged, `return event.result`.
- **Model-facing only.** `get('tools')`, `streamTools`, and the `toolOutput` event's `result` field always report the RAW result. The presented value is additionally exposed on the `toolOutput` event as `toModel` (equal to `result` when no handler is set).
- **v1 = success results only.** Errored / suspended / interrupted / synthetic (`toolsComplete`) tool slots BYPASS the handler and keep their existing content. (A future v2 could add a `status: 'success' | 'error'` discriminant so handlers can transform errors too.)
- **A handler that throws** is treated as a tool error for that slot — the model sees the error content — so the `tool_call` ↔ `role: 'tool'` pairing guarantee still holds. The raw result stays available on `get('tools')`/`streamTools`.
- `async` handlers are awaited.

Compile-time safety: referencing a non-existent tool name, or accessing a field not on the narrowed tool's `result`/`args`, fails to compile.

## Dynamic tool calling

`resolveTool` finds a tool the model called that the request doesn't have, so the call runs instead of being answered "Tool not found". Set it on the prompt, or on the context (`ctx.resolveTool`, e.g. AI-wide in `defaultContext`) for every prompt; the prompt's own wins. It gets the tool's name (mapped back through the request's plan where it knows the written name), the prompt's context and `info` (`called`: the name as written; `via`: the dispatcher for a call through one; `call`; `request`; `signal`).

```typescript
const prompt = new Prompt({
  name: 'assistant',
  description: 'Answers with tools',
  content: 'Help the user. Other tools: {{catalog}}',
  tools: [searchTool],
  resolveTool: async (name, ctx) => registry.load(name), // a Tool, { tool, keep }, or undefined
});
```

- **Runs like a declared tool.** Its call is parsed, repaired, validated and run on the same path: claims, `onToolIntercept`, `onToolResult`, tool events, `ToolInterrupt`, `PromptSuspend`. Its definition is `tool.definition(ctx)`; its `applicable` isn't asked and its `instructions` don't join the system prompt.
- **Not stopped early.** A streamed call to an unknown name is stopped at the name; with `resolveTool` the name is looked up first, and only a name it can't resolve is stopped.
- **The model never saw its schema**, so when its arguments don't fit, the error shows the tool's description and arguments as TypeScript (the whole message within `validationErrorMaxLength`).
- **`keep`** (default `true`): the tool joins the tools sent from the next request of the run (and stays after a `dynamic` re-resolve), so the model sees its schema from then on. Adding a tool changes the request, so a provider's prompt cache misses once; `{ tool, keep: false }` keeps the request as it was, and the tool still answers later calls of the name.
- **`undefined` or a throw** is the old behaviour: "Tool not found" (the nearest name, through a dispatcher), and the model retries. A throw never fails the prompt; it is reported on the event.
- **One lookup per distinct name per run**, misses and failures included; calls of a name in one parallel batch share it. Each lookup emits `toolResolve` with `status` `resolved` (`tool`, `keep`), `missing` or `failed` (`error`).
- Tool events of a resolved tool carry a tool outside the prompt's `tools` type: narrow on `tool.name` with a default branch.

## Output token limit

A `length` finish means one of two things, told apart by the provider's `lengthReason` (`'output' | 'context'`), else by usage and whether anything was written. Over the context window, the prompt trims and retries (below). At the output limit (`maxTokens`, or the provider's own default) nothing is trimmed:

- text: `textTruncated` is emitted and the partial text is the output, or it's continued up to `continueRetries` times;
- structured output: the model is asked for a shorter answer (`outputRetries`);
- a tool call with cut-off arguments never runs; the model is told why;
- nothing written (reasoning used the limit): the prompt fails and says so.

A `PromptError` carries what the model had written last as `text`. To stop providers applying a small default of their own, set `maxOutputTokens` on the AI config (`@aeye/ai`).

## Token / context-window management

When the rendered messages plus reserved output tokens exceed the window, the prompt trims older messages and retries (`forgetRetries`). It removes whole groups, oldest first: a message with the `role: 'tool'` replies after it, so tool calls never lose their replies. System messages, the last user message and the most recent group stay; an agent's tool loop after the last user message is trimmed too. `forget` is `protected`, so a subclass can summarize instead of drop. Supply `estimateUsage` for accuracy:

```typescript
await prompt.get('result', { text }, {
  execute, messages: history,
  maxOutputTokens: 2048,
  estimateUsage: (m) => ({ text: { input: Math.ceil(String(m.content).length / 4) } }),
});
```

## Suspend / resume (human-in-the-loop)

A tool can `throw new PromptSuspend(...)` to stop the loop *without* writing a tool result. The caller receives a `suspend` event whose `request.messages` includes the assistant message with the pending tool call. Persist those messages, do the external work (approval, etc.), append the `role: 'tool'` result message, then re-run the prompt with the combined messages as `ctx.messages`. `PromptSuspend` is never auto-paired even with `toolsComplete: true`.

## Gotchas

- Default `get` mode is `'result'`; pass the mode explicitly when streaming.
- Without a `schema` the output is the raw text string; `schema: a.string()` (with checks) also returns the text, validated.
- `config`/`retool` returning `false` marks the prompt incompatible with the context.
- `toolsMax` is a soft cap unless `toolsOneAtATime` (request flag) is set — it stops *offering* tools after the threshold.
- Validation errors (schema / JSON / `validate`) are truncated to `validationErrorMaxLength` before being shown to the model.
