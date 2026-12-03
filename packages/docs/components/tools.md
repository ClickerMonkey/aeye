# Tools

Tools are functions that AI models can call. They bridge the gap between natural language and your application's capabilities.

::: tip Two ways to create components
Most examples use `ai.tool()`, which binds the tool to an AI instance (auto-injects executor, context types, etc.):

```typescript
import { AI } from '@aeye/ai';
import { OpenAIProvider } from '@aeye/openai';

const ai = AI.with()
  .providers({ openai: new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! }) })
  .create();

const myTool = ai.tool({ /* ... */ });
```

You can also create standalone tools directly from `@aeye/core` without an AI instance:

```typescript
import { Tool } from '@aeye/core';

const myTool = new Tool({ /* ... */ });
```

Standalone components work the same way but require you to provide an executor/streamer via context when running them. Using `ai.tool()` is recommended for most use cases.
:::

## Creating a Tool

```typescript
import { a } from '@aeye/core';

const getWeather = ai.tool({
  name: 'getWeather',
  description: 'Get current weather for a city',
  schema: a.object({
    city: a.string().describe('City name, e.g. "San Francisco"'),
    units: a.enum(['celsius', 'fahrenheit']).default('celsius'),
  }),
  call: async ({ city, units }) => {
    const data = await fetchWeather(city, units);
    return { temperature: data.temp, condition: data.condition };
  },
});
```

## Tool Configuration

| Property | Type | Description |
|----------|------|-------------|
| `name` | `string` | Unique identifier used by the AI model |
| `description` | `string` | What the tool does (shown to the model) |
| `schema` | `a` schema, or a bundle whose dynamic step takes `ctx` | Argument schema ([`@aeye/schema`](/guides/schemas)); `call`'s input type is inferred from it |
| `call` | `(input, refs, ctx) => output` | The function that runs when the tool is called |
| `instructions` | `string` | Handlebars template with usage guidance |
| `input` | `(ctx, encode) => object` | Template variables for instructions |
| `strict` | `boolean \| number` | Strict tool inputs: `true` requires, `false` disables, a number is a preference priority (default: `1`) |
| `refs` | `Component[]` | Other components this tool can use |
| `validate` | `(input, ctx) => void` | Custom validation after schema parsing |
| `errorFormat` | `'summary' \| 'list' \| 'markers' \| 'full'` or options | How bad arguments are told to the model (default `'full'`) |
| `schemaDelivery` | `'auto' \| 'structured' \| 'prompt'` | How the argument schema reaches the model (default `'auto'`) |
| `maxArgsLength` | `number` | Reject raw arguments longer than this before parsing |
| `applicable` | `(ctx) => boolean` | Context-based availability |
| `metadata` | `object` | Static metadata |
| `metadataFn` | `(input, ctx) => object` | Dynamic metadata |
| `descriptionFn` | `(ctx) => string` | Dynamic description |
| `instructionsFn` | `(ctx, encode) => string` | Dynamic instructions |
| `format` | `ToolTextFormat` | Free-text input, optionally grammar-constrained; use `TEXT_TOOL_SCHEMA` as the schema. Providers without free-text tools send a one-field function with the grammar appended to its description (`describeTool`) |
| `defer` | `boolean` | Load only when the model searches for it (OpenAI tool search) |
| `async` | `boolean` | The model keeps working while the tool runs (OpenAI Responses) |
| `parallelClaims` | `string[]` or `(input, ctx) => string[] \| undefined` | What a call operates on; parallel calls with a shared claim run one after another (`'*'` runs alone) |

See [Tool Calling](/guides/tool-calling#free-text-and-grammar-tools) for free-text, deferred, and async tools, and [Parallel Claims](/guides/tool-calling#parallel-claims) for keeping overlapping calls apart.

## Instructions with Templates

Provide usage guidance to the AI model using Handlebars templates:

```typescript
const searchFiles = ai.tool({
  name: 'searchFiles',
  description: 'Search for files',
  instructions: 'Search for files matching "{{pattern}}" in the {{scope}} directory.',
  input: (ctx) => ({
    pattern: ctx.searchPattern || '*',
    scope: ctx.workingDirectory || 'current',
  }),
  schema: a.object({
    pattern: a.string(),
    directory: a.string().optional(),
  }),
  call: async ({ pattern, directory }) => { /* ... */ },
});
```

Instructions can also show values the way the chosen model writes them: <code v-pre>{{encode value}}</code> writes a value of the tool's arguments in this model's wire shape (records as pairs on OpenAI strict, an absent optional as `null`, …) and <code v-pre>{{schema}}</code> writes the arguments as TypeScript. `input` and `instructionsFn` get an `encode` function that does the same. See [Values in instructions](/guides/schemas#values-in-instructions).

## Dynamic Schema

A schema is one static instance, built once at module scope. The parts that depend on the context are named types supplied by a **dynamic step**, which runs when the tool is bound for a call (cached by `key`):

```typescript
const QueryArgs = a
  .declare<{ Table: string }>()
  .dynamic((ctx: { db: Database }) => ({ Table: a.enum(ctx.db.getTableNames()) }), {
    key: (ctx) => ctx.db.version,
  })
  .result(a.object({
    table: a.ref('Table'),
    limit: a.number().max(100).default(10),
  }));

const queryData = ai.tool({
  name: 'queryData',
  description: 'Query the database',
  schema: QueryArgs,
  call: async ({ table, limit }, _refs, ctx) => {
    return ctx.db.query(`SELECT * FROM ${table} LIMIT ${limit}`);
  },
});
```

To leave a tool out in some contexts, use `applicable` (below), not the schema.

## Applicability

Control when a tool is available:

```typescript
const adminTool = ai.tool({
  name: 'deleteUser',
  description: 'Delete a user account',
  schema: a.object({ userId: a.string() }),
  applicable: (ctx) => ctx.user.role === 'admin',
  call: async ({ userId }) => { /* ... */ },
});
```

When `applicable` returns `false`, the tool is excluded from the prompt's tool list.

## Tool Interrupts

Interrupt tool execution to ask the user for confirmation:

```typescript
import { ToolInterrupt } from '@aeye/core';

const deleteTool = ai.tool({
  name: 'deleteFile',
  description: 'Delete a file',
  schema: a.object({ path: a.string() }),
  call: async ({ path }, _refs, ctx) => {
    if (!ctx.confirmed) {
      throw new ToolInterrupt(`Delete ${path}?`);
    }
    await fs.unlink(path);
    return { deleted: true };
  },
});
```

## Prompt Suspension

Suspend the entire prompt at a tool call point (for multi-turn workflows):

```typescript
import { PromptSuspend } from '@aeye/core';

const askUser = ai.tool({
  name: 'askUser',
  description: 'Ask the user a question and wait for response',
  schema: a.object({ question: a.string() }),
  call: async ({ question }) => {
    throw new PromptSuspend(question);
  },
});
```

## Running Tools Directly

Tools can be executed outside of a prompt:

```typescript
const result = await getWeather.run(
  { city: 'Paris', units: 'celsius' },
  ctx
);
console.log(result.temperature);
```

## Compiling for AI

Tools compile their schema and instructions into the format expected by AI models:

```typescript
const compiled = await myTool.compile(ctx); // undefined when the tool isn't applicable
const [instructions, definition] = compiled!;
// instructions: rendered Handlebars template
// definition: { name, description, parameters (the bound schema), strict, format, defer, async, ... }
```

`parameters` is the bound `a` schema, not JSON Schema: the provider renders it in the chosen model's dialect when it plans the request.

This is handled automatically when tools are attached to a [Prompt](/components/prompts).
