# @aeye/core — Schema Utilities

Tool arguments and prompt outputs are [`@aeye/schema`](/guides/schemas) (`a`) schemas, which `@aeye/core` re-exports. Core plans every schema of a request together for the model it goes to, and decodes every answer through that same plan. Most apps never call these functions: providers call `prepareRequest` and the prompt decodes. They matter when you write a [custom provider](/guides/custom-providers) or decode outside a prompt. See the [Strict Mode guide](/guides/strict-mode) for the dialects and limits.

```typescript
import { a, prepareRequest, sentTools, sentOutput, profileFor } from '@aeye/core';
```

## `prepareRequest(request, model, opts?)`

The request as a provider sends it to `model` (`ModelInfo` fits, or any `{ id, provider, schema?, strictFormat?, capabilities? }`):

1. **Plans** every tool schema and the output schema together with `profileFor(model, { speaks }).request([...])`: each takes the first rendering that fits its own and the request's limits (as is → optionals as `null` → large enums widened → deep nesting as JSON text → not strict), and past the provider's tool cap the least wanted tools go behind one `run_tool({ tool, args })` dispatcher. Nothing throws; every compromise is recorded.
2. **Pins** the plan on each `ToolDefinition.plan` and the response format's `plan`, so the prompt decodes through the rendering the model was shown.
3. **Renders templates** that show schema values (<code v-pre>{{encode}}</code>, <code v-pre>{{schema}}</code>, an encoder in a function-form instruction) and fills every [deferred value](/guides/schemas#deferred-values) in the messages and tool descriptions.
4. **Delivers an output as prompt text** when the plan says so: the system prompt gets the TypeScript-like shape and the family's JSON instruction.

```typescript
const sent = await prepareRequest(request, model, { speaks: new Set(['openai']) });
sentTools(sent);   // [{ name, description, parameters (JSON Schema), strict, definition, entry }]
sentOutput(sent);  // { schema, strict, entry } | undefined (prompt-text delivery)
sent.plan;         // the RenderedRequest: entries, degradations, dispatcher, …
```

| Option | What |
|---|---|
| `speaks` | Schema families the provider can send (`'openai'`, `'anthropic'`, …); a model of another family gets lenient schemas. Default: all. |
| `defaults` | The schema rules for a model that has none (the provider's declared default). |
| `nonStrictOutput` | `false` when the API takes no structured output without strict: non-strict output goes as prompt text. |
| `dispatcherName` | The dispatcher tool's name (default `run_tool`). |

## Other functions

| Function | What |
|---|---|
| `planRequest(request, model?, opts?)` | Just the plan, pinned (sync). Without a model: lenient (the code shape). |
| `requestPlan(request)` | The pinned plan, or a lenient one made now. |
| `sentTools(request)` / `sentOutput(request)` | What to put on the wire. |
| `fillRequest(request, plan)` | Write every deferred value in the messages and tool descriptions through `plan`. |
| `deferRequest(request, known?)` | For a relaying provider (a gateway): render the request's templates with every value deferred, so they are written where the request is planned. |
| `deliverSchema(request, delivery?)` | Move the output schema into the system prompt (`'json'` or `'prompt'`). |
| `schemaRejection(request, error)` | Classify a provider error as a `SchemaRejectedError` (output or tool), for the prompt's schema fallbacks. |
| `outputInstructions(entry)` | The system text that delivers an output as prompt text. |
| `hasStrictFamily(family)` | Whether a family has a strict dialect (`openai`, `anthropic`, `google`, `xai`, or one registered with `registerProfile`). |
| `mapSchemaArgs(schema, map)` | A schema whose bind arguments are mapped (possibly async) from the caller's: `@aeye/ai` binds a tool's schema with the full AI context. |
| `TEXT_TOOL_SCHEMA` | `a.object({ input: a.string() })`, a free-text tool's schema. |

Re-exported from `@aeye/schema`: `a`, `profileFor`, `ModelProfile`, `LENIENT`, `registerProfile`, `getProfile`, `familyProfile`, `familyOf`, `registerSchemaBase`, `getSchemaBase`, `resolveModelSchema`, `rulesFor`, `applySchemaRules`, `errorFormat`, `mergeErrorFormats`, `formatErrors`, `formatIssues`, `SchemaParseError`, `SchemaDefinitionError`, `RequestLimitError`, and the types `Bound`, `Bindable`, `Bundle`, `Encoder`, `ErrorFormat`, `ErrorFormatInput`, `Issue`, `JsonSchema`, `ModelLike`, `ModelSchema`, `ParseResult`, `Profile`, `ProfileFamily`, `RenderedRequest`, `RequestEntry`. Everything else (the profile constants such as `OPENAI_STRICT`, `deferEncode`, `fromJSONSchema`) is imported from `@aeye/schema`.

## Planning and decoding by hand

```typescript
const Report = a.object({ title: a.string(), tags: a.record(a.string()), note: a.string().optional() });

const plan = profileFor(model).request([{ kind: 'output', schema: Report }]);
const output = plan.get('output');

output.jsonSchema;     // the JSON Schema to send (undefined for prompt delivery)
output.strict;         // send with strict: true
output.promptText;     // the schema as TypeScript-like text plus the JSON instruction
output.encoder(value); // a code-shape value as this model writes it

const res = output.parseText(answer);
if (res.ok) res.value;          // { title, tags: Record<string, string>, note? }
else res.message;               // the model's JSON with a marker under each mistake

plan.degradations;              // what was changed to fit the limits (readable)
```

`ParseResult` is `{ ok: true, value, stats } | { ok: false, issues, message, stats }`; each `Issue` has `path` (where the model wrote it), `codePath` (where your code sees it) and `message`. `parseOrThrow` throws a `SchemaParseError` instead.

## Errors

| Error | When |
|---|---|
| `SchemaParseError` | `parseOrThrow` failed; `issues`, and `message` written for the model |
| `SchemaDefinitionError` | A mistake in the code the types couldn't catch: a missing ref at bind time, an example that doesn't fit its schema |
| `RequestLimitError` | Only when asked: `plan.assertNoDegradation()` or `request(items, { failOnDegrade: true })` |
| `SchemaRejectedError` | A provider rejected a schema (core; drives `schemaFallbacks`) |
