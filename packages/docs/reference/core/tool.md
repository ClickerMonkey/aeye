# @aeye/core — Tool

The `Tool` class represents a function that AI models can call.

## Constructor

```typescript
new Tool<TContext, TMetadata, TName, TParams, TOutput, TRefs>(input: ToolInput)
```

`TParams` is the schema's code-shape type: with `a.codec` it can be a built class instance. It types `call`, `validate`, and `metadataFn`.

### `ToolInput`

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `name` | `string` | Yes | Unique tool name |
| `description` | `string` | Yes | Description shown to AI model |
| `schema` | `a` schema, or a bundle whose dynamic step takes `ctx` | Yes | Argument schema ([`@aeye/schema`](/guides/schemas)); `TParams` is inferred from it |
| `call` | `(input, refs, ctx) => output` | Yes | Implementation function |
| `instructions` | `string` | No | Handlebars template for usage guidance |
| `instructionsFn` | `(ctx, encode) => string` | No | Dynamic instructions; `encode(value)` writes arguments in the model's shape |
| `input` | `(ctx, encode) => object` | No | Template variables for instructions |
| `strict` | `boolean \| number` | No | Strict tool inputs: `true` requires, `false` disables, a number is a preference priority (default: `1`) |
| `refs` | `Component[]` | No | Referenced components |
| `validate` | `(input, ctx) => void` | No | Post-parse validation |
| `errorFormat` | `ErrorFormatInput` | No | How bad arguments are told to the model: `'summary' \| 'list' \| 'markers' \| 'full'` (default) or options |
| `schemaDelivery` | `SchemaDelivery` | No | `'auto'` (default), `'structured'` or `'prompt'` |
| `maxArgsLength` | `number` | No | Reject raw arguments longer than this before parsing |
| `parallelClaims` | `string[] \| (input, ctx) => string[] \| undefined` | No | What a call operates on; conflicting parallel calls run one after another |
| `applicable` | `(ctx) => boolean` | No | Availability check |
| `metadata` | `object` | No | Static metadata |
| `metadataFn` | `(input, ctx) => object` | No | Dynamic metadata |
| `descriptionFn` | `(ctx) => string` | No | Dynamic description |
| `format` | `ToolTextFormat` | No | Take the input as free text (`{ type: 'text' }`) or text matching a grammar (`{ type: 'grammar', syntax: 'lark' \| 'regex', definition }`). The text arrives as `input`; use `TEXT_TOOL_SCHEMA` as the schema. |
| `defer` | `boolean` | No | Load the tool only when the model searches for it (OpenAI tool search) |
| `async` | `boolean` | No | The model keeps working while the tool runs (OpenAI Responses) |

## Properties

| Property | Type | Description |
|----------|------|-------------|
| `kind` | `'tool'` | Component kind |
| `name` | `TName` | Tool name |
| `description` | `string` | Tool description |
| `refs` | `TRefs` | Referenced components |
| `input` | `ToolInput` | Full configuration |

## Methods

### `run(input, ctx?)`

Execute the tool directly.

```typescript
const result = await tool.run({ city: 'Paris' }, ctx);
```

### `applicable(ctx?)`

Check if the tool is available in the given context.

```typescript
const available = await tool.applicable(ctx);
```

### `parse(ctx, args, plan?, onRepairAttempt?, { errorFormat }?)`

Decode and validate raw arguments through the request's plan (a lenient plan when none is given), returning the code-shape value. Bad arguments throw a `ToolInputError` whose message is written for the model.

```typescript
const parsed = await tool.parse(ctx, '{"city": "Paris"}');
```

### `encoder(ctx, plan?)`

A value-only encoder of the tool's arguments in the plan's wire shape (the code shape without a plan): `(await tool.encoder(ctx))({ city: 'Paris' })`.

### `compile(ctx)`

Compile instructions and schema for AI model consumption.

```typescript
const [instructions, definition] = (await tool.compile(ctx))!;
// instructions: rendered template string
// definition: { name, description, parameters (the bound schema), strict, errorFormat, format, defer, async }
```

Returns `undefined` if `applicable()` returns `false`.

### `metadata(input?, ctx?)`

Get tool metadata (static or dynamic).

## Helpers

### `TEXT_TOOL_SCHEMA`

The schema of a free-text tool, `a.object({ input: a.string() })`. A tool with `format` set receives its text as `input`:

```typescript
import { TEXT_TOOL_SCHEMA } from '@aeye/core';

const runShell = ai.tool({
  name: 'runShell',
  description: 'Run a shell command',
  schema: TEXT_TOOL_SCHEMA,
  format: { type: 'text' },
  call: async ({ input }) => exec(input),
});
```

### `describeTool(definition)`

A `ToolDefinition`'s description for providers that send a free-text tool as an ordinary one-field function: for a `{ type: 'grammar' }` format, the grammar its input must match is appended, since the function can't carry it. Any other tool's description comes back unchanged.

```typescript
describeTool({ name: 'calc', description: 'Evaluate', parameters: TEXT_TOOL_SCHEMA.bind(),
  format: { type: 'grammar', syntax: 'regex', definition: '[0-9+*/() -]+' } });
// 'Evaluate\n\nThe input must match this regex grammar:\n[0-9+*/() -]+'
```

### `forcesTool(choice)`

Whether a `ToolChoice` makes the model call a tool: `'required'`, `{ tool }`, or `{ allowed, required: true }`.

```typescript
forcesTool({ allowed: ['a'], required: true }); // true
forcesTool({ allowed: ['a'] });                 // false
```

### `withAllowedTools(request)`

The request with only its allowed tools, for providers that can't limit which tools a model calls while sending them all. A `{ allowed, required }` choice becomes `'required'` or `'auto'`; any other choice returns the request unchanged. The OpenRouter and AWS Bedrock providers use it.

```typescript
const narrowed = withAllowedTools({ messages, tools, toolChoice: { allowed: ['search'] } });
// narrowed.tools holds only `search`; narrowed.toolChoice is 'auto'
```

## Special Error Classes

### `ToolInterrupt`

Interrupt tool execution to surface a message (e.g., for user confirmation):

```typescript
import { ToolInterrupt } from '@aeye/core';

throw new ToolInterrupt('Are you sure you want to delete this?');
```

### `PromptSuspend`

Suspend the entire prompt at this tool call point:

```typescript
import { PromptSuspend } from '@aeye/core';

throw new PromptSuspend('Waiting for user input');
```
