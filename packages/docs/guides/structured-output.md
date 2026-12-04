# Structured Output

@aeye can enforce that AI responses conform to an [`@aeye/schema`](/guides/schemas) (`a`) schema, giving you type-safe structured data instead of free-form text.

::: tip
For classification, routing, and scoring (picking from a known set of answers), [Decisions](/guides/decisions) are about 10x faster and cheaper than structured output, and return probabilities.
:::

## Basic Usage

```typescript
import { a } from '@aeye/core';

const analyzer = ai.prompt({
  name: 'analyzer',
  description: 'Analyze text sentiment',
  content: 'Analyze the sentiment of: {{text}}',
  input: (input: { text: string }) => ({ text: input.text }),
  schema: a.object({
    sentiment: a.enum(['positive', 'negative', 'neutral']),
    confidence: a.number().min(0).max(1),
    keywords: a.array(a.string()),
  }),
});

const result = await analyzer.get('result', {
  text: 'This product is amazing!',
});

// result is fully typed:
// { sentiment: 'positive', confidence: 0.95, keywords: ['amazing'] }
```

## How It Works

1. The provider plans the request for the chosen model: the schema is rendered as JSON Schema in that model's dialect, fitted together with the request's tool schemas
2. Sent as `responseFormat` to the AI model (or as prompt text, when the plan says so)
3. The model generates JSON conforming to the schema
4. @aeye decodes and validates the response through the same rendering, back into your code's shape (records are records, an optional left out is absent)
5. If validation fails, the prompt retries with an error message that echoes the model's JSON with a marker under each mistake

`schema: a.string()` (with checks such as `.min(5)`) means the answer is the model's text, checked against it; no response format is sent.

## Strict Mode

`Prompt.strict` is `boolean | number` (default: `1`):

| Value | Meaning |
|---|---|
| `true` | Hard requirement — selection filters to strict-capable models. |
| `false` | Force lenient. Standard JSON Schema, no `strict` flag on the wire. |
| `number > 0` (default `1`) | Best-effort preference. Strict on models that support it, lenient fallback elsewhere. |

```typescript
const prompt = ai.prompt({
  schema: a.object({ /* ... */ }),
  // strict omitted → priority 1 (best-effort, default)
});

const strictPrompt = ai.prompt({
  schema: a.object({ /* ... */ }),
  strict: true,  // require a strict-capable model
});
```

A schema the model can't express, or one a provider rejects, falls back on its own; see [Schema Delivery and Fallbacks](#schema-delivery-and-fallbacks).

`@aeye` reconciles each provider's strict-mode dialect (OpenAI / Anthropic / Google / xAI) so the same schema works everywhere — see the [Strict Mode guide](./strict-mode.md) for format families, per-request budgets, where each model's dialect and limits come from (`ModelInfo.schema`), and how to register a custom dialect.

## Schema Delivery and Fallbacks

`schemaDelivery` decides how the schema reaches the model:

| Value | Delivery |
|---|---|
| `'auto'` (default) | Structured output when the model's dialect can express the schema, otherwise the schema as prompt text |
| `'structured'` | Always structured output |
| `'json'` | JSON mode, with the schema in the prompt |
| `'prompt'` | Plain text, with the schema in the prompt |

Which way an output goes is decided when the request is planned for the model (`prepareRequest`; see [Strict Mode](./strict-mode.md)). The output goes as prompt text when the model has no structured output (no `'json'` capability), when the provider takes no non-strict structured output (Bedrock), and on Claude, which compiles every structured output, when it doesn't fit the strict limits or asked for `strict: false`. Inside a schema, what a dialect can't spell (recursion or "any JSON value" on Anthropic strict) is written as JSON text and decoded back, so it doesn't force the whole output out of structured mode.

The prompt's parsing and validation run the same way under every delivery. Providers map them to their own API: OpenAI and OpenRouter send `json_schema` (strict or not) or `json_object`; Bedrock Converse and Replicate have neither, so they always get the schema as prompt text.

When a provider rejects a schema, it throws a `SchemaRejectedError` naming the output or the tool, and the prompt steps down its `schemaFallbacks` and sends the request again. The default, `SCHEMA_FALLBACKS`, goes:

1. `non-strict` — the rejected schema (output or tool) drops `strict`. A required `strict: true` is kept.
2. `json` — the output moves to JSON mode with its schema in the prompt.
3. `text` — the output moves to plain text with its schema in the prompt.

Each step is taken at most once per schema; the error is thrown when none applies. A step stays on the request for the rest of the run, so later iterations (after tool calls, retries, or a `dynamic` re-resolve) start there instead of failing first. Fallbacks don't use `outputRetries`, and `runtimeSchemaFallback: false` turns them off.

```typescript
import { SCHEMA_FALLBACKS, type SchemaFallback } from '@aeye/core';

// Skip JSON mode
const prompt = ai.prompt({
  schema,
  schemaFallbacks: SCHEMA_FALLBACKS.filter(step => step.name !== 'json'),
});

// Your own step: apply() changes the request and returns true, or returns false when it doesn't apply
const dropTools: SchemaFallback = {
  name: 'drop-tool',
  apply: (request, target) => {
    if (target.kind !== 'tool') return false;
    request.tools = request.tools?.filter(tool => tool.name !== target.name);
    return true;
  },
};

// AI-wide, through the default context
const ai = AI.with<{ schemaFallbacks?: readonly SchemaFallback[] }>()
  .providers({ openai })
  .create({ defaultContext: { schemaFallbacks: [...SCHEMA_FALLBACKS, dropTools] } });
```

Every step emits a `schemaFallback` event with the step's `fallback` name and the `error`.

## Dynamic Schema

A schema is one static instance, built at module scope. The parts that change with the context or the input are named types supplied by a **dynamic step**, which gets `(ctx, input)` and is bound for each run (cached by `key`):

```typescript
const Extraction = a
  .declare<{ EntityType: string }>()
  .dynamic((ctx: { entityTypes: string[] }) => ({ EntityType: a.enum(ctx.entityTypes) }), {
    key: (ctx) => ctx.entityTypes.join(),
  })
  .result(a.object({
    summary: a.string(),
    entities: a.array(a.object({
      name: a.string(),
      type: a.ref('EntityType'),
    })),
    dates: a.array(a.string()),
  }));

const dynamicPrompt = ai.prompt({
  name: 'extract',
  content: 'Extract data from: {{text}}',
  input: (input: { text: string }) => input,
  schema: Extraction,
});
```

A prompt that shouldn't run in some contexts uses `applicable: (ctx) => boolean`; the schema never switches structured output off.

## Output Validation

Add custom validation beyond the schema:

```typescript
const prompt = ai.prompt({
  schema: a.object({
    items: a.array(a.string()),
    count: a.number(),
  }),
  validate: (output, ctx) => {
    if (output.items.length !== output.count) {
      throw new Error(`Count ${output.count} doesn't match ${output.items.length} items`);
    }
  },
});
```

Validation errors trigger a retry with the error message sent to the model.

## Custom Decoding (codecs)

Wrap a schema in `a.codec(wire, { decode, encode })` to turn the model's answer into your own value (a built AST, a class instance, …). `decode`'s result is what the prompt returns and what `validate` / `review` receive, so `TOutput` is the decoded type. Return an `Error` (or a `Rejection` of issues at paths) from `decode` to reject — routed through the same `outputRetries` channel as any schema failure, surfacing your own message.

```typescript
const prompt = ai.prompt({
  schema: a.codec(a.object({ expr: a.string() }), {   // the wire shape still drives what the model writes
    decode: ({ expr }) => {
      const result = compile(expr);                     // your parser → a built AST
      return result.errors ? new Error(result.report) : result.program;
    },
    encode: (program) => ({ expr: print(program) }),
  }),
});
```

## Retry Behavior

When output parsing or validation fails:

1. The error is sent back to the model as a user message, and a `textReset` event carries it as an `OutputValidationError`
2. The model tries again (up to `outputRetries` times, default: 2)
3. If all retries fail, the prompt throws a `PromptError` (`kind: 'model'`) whose `cause` is the last `OutputValidationError`

A [review](../components/prompts.md#review-—-reviewing-the-output) can then check an output that passed.

```typescript
const prompt = ai.prompt({
  schema: a.object({ /* ... */ }),
  outputRetries: 3, // try up to 3 times
});
```

## JSON Response Format

For simple JSON without schema validation, use `responseFormat`:

```typescript
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'List 3 colors as JSON' }],
  responseFormat: 'json',
});

const data = JSON.parse(response.content);
```

## Errors for the model

When an answer doesn't fit, the model is told in its own shape: its JSON echoed back, trimmed, with a marker under each mistake, "did you mean" for misspelt names, and the expected type, within a size cap. `errorFormat` on the prompt sets how much (`'summary'`, `'list'`, `'markers'` or `'full'`, the default, or `{ detail, maxErrors, maxChars, … }`); `ctx.errorFormat` sets it for a whole run.

## Schema Utilities

The schema itself can render and decode without a prompt; see the [Schemas guide](./schemas.md) and [Schema Utilities](/reference/core/schema):

```typescript
import { a, profileFor } from '@aeye/core';

const Report = a.object({ title: a.string(), tags: a.record(a.string()) });

const plan = profileFor(model).request([{ kind: 'output', schema: Report }]);
const output = plan.get('output');
output.jsonSchema;               // the JSON Schema this model is sent
output.parseText(modelAnswer);   // { ok: true, value } | { ok: false, issues, message }
```
