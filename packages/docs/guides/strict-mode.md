# Strict Mode

Strict mode is the LLM provider feature that grammar-constrains tool inputs and structured output to your JSON Schema — the model can't return malformed arguments or off-schema fields. Each provider's strict mode (OpenAI, Anthropic, Google, xAI) is its own JSON Schema dialect with its own limits. `@aeye` writes one [`@aeye/schema`](./schemas.md) (`a`) schema per tool or prompt and renders it for whichever model the request goes to, so the same schema works everywhere.

## The `strict` flag

`Tool.strict` and `Prompt.strict` are `boolean | number`:

| Value | Meaning |
|---|---|
| `true` | The strongest preference. Selection filters out models without strict support. In the request it is fitted first, but if the provider's limits still run out it goes non-strict (still validated) and the plan records why — requests never error. |
| `false` | Not strict: the family's loose rendering, no `strict: true` on the wire. (Claude has no non-strict structured output, so a `strict: false` output goes as prompt text.) |
| `number > 0` (default `1`) | **Prefer** strict, accept fallback. Higher numbers are fitted first when the request can't give every schema what it asks for. |
| omitted | Treated as `1`. |

```typescript
import { a, Tool } from '@aeye/core';

new Tool({
  name: 'lookup',
  description: 'Look up a record by id',
  schema: a.object({ id: a.string() }),
  // strict omitted → priority 1 (best-effort)
  call: async (args) => fetch(`/api/${args.id}`).then(r => r.json()),
});

new Tool({
  name: 'critical-action',
  description: 'Must be grammar-constrained',
  schema: a.object({ /* ... */ }),
  strict: true,  // filters selection, fitted first
  call: async (args) => { /* ... */ },
});

new Tool({
  name: 'optional-tool',
  description: 'Very much wanted strict',
  schema: a.object({ /* ... */ }),
  strict: 100,  // very high preference — wins the budget
  call: async (args) => { /* ... */ },
});

new Tool({
  name: 'experimental',
  description: 'Never strict; extra keys allowed',
  schema: a.object({ /* ... */ }).rest(a.unknown()),
  strict: false,
  call: async (args) => { /* ... */ },
});
```

A schema that isn't sent strict is still decoded and validated by the same schema; only the model isn't constrained. The default of `1` means callers get strict where the chosen model supports it and lenient elsewhere, without changing anything.

## How `strict: <number>` differs from `strict: true`

`true` participates in **selection**: a request with `strict: true` on any tool only runs against a strict-tool-capable model. If you've configured a mix of strict-capable and non-strict-capable providers and selection picks the wrong one, `strict: true` is the corrective lever.

`<number>` participates in **scoring** but never filters. Selection prefers strict-capable models but accepts any. When the request is planned, the chosen model determines the wire format:

- Model supports strict → emitted strict, with the number used as priority when the request's limits are tight.
- Model doesn't support strict → emitted in its family's loose rendering, silently.

## One request, planned as a whole

Providers limit the **request**, not just each schema. Anthropic takes 20 strict tools, 24 optional parameters and 16 union-typed parameters per request (and each Claude model has measured property limits); OpenAI takes 128 tools and bounds each schema's size (5,000 properties, 10 levels of nesting, 120,000 characters, 1,000 enum values). So one schema's rendering depends on the others.

Each provider plans the request for its model (`prepareRequest(request, model, { speaks })` in `@aeye/core`): every tool schema and the output schema are fitted together. Items are fitted in priority order (`true` first, then higher numbers), and each takes the first rendering that fits its own limits **and** what is left of the request's:

1. the model's profile for its kind, as is;
2. absent optionals written as `null` (on Anthropic this trades optional parameters for union types);
3. large enums widened to a string listing the values (still enforced on decode);
4. deep nesting written as JSON text;
5. not strict: the family's loose profile — or, for an output on Claude, prompt-text delivery.

```typescript
// 25 tools all wanting strict, against an Anthropic model:
const tools = Array.from({ length: 25 }, (_, i) => new Tool({
  name: `tool-${i}`,
  description: `Tool ${i}`,
  schema: a.object({ /* ... */ }),
  strict: i < 5 ? 100 : 1,   // first 5 high-priority, rest default
  call: async () => {/*...*/},
}));

// Wire result:
// - Tools 0-4 (priority 100): fitted first, sent strict.
// - Then priority-1 tools fill the remaining strict slots (20 in all).
// - The rest go non-strict, each with its reason recorded.
// - The API call succeeds; the non-strict tools' answers are still validated.
```

More tools than the provider takes (OpenAI's 128): the highest-priority ones stay tools and the rest go behind **one dispatcher tool**, `run_tool({ tool, args })`. The prompt decodes a dispatcher call back to the original tool, so your tools never see it.

Nothing is thrown by default. Every compromise is on the plan: `request.plan.degradations` (readable lines) and each entry's `adjustments` and `reasons`. Planning yourself, `profileFor(model).request(items, { failOnDegrade: true })` (or `plan.assertNoDegradation()`) throws a `RequestLimitError` instead.

Tools and the structured output each keep their own dialect: tools are strict with the model's `'toolsStrict'` capability (or `schema.tools.strict`), the output with `'structured'` (or `schema.output.strict`). Only the request-wide totals are shared.

## What each dialect is sent

The same schema renders differently per dialect (the full table is in `@aeye/schema`'s `aeye-schema.md`):

| Profile | Records | Optional | Any / recursion | Notes |
|---|---|---|---|---|
| OpenAI strict | `[{ key, value }]` pairs | `null` | "any" as JSON text; recursion yes | root object; size limits above; 128 tools |
| Anthropic strict | pairs | omitted | both as JSON text | no constraints but `minItems` 0/1; 10 formats; request budgets; output always strict |
| Google (Gemini) | open object | omitted | `{}`; tools: no recursion, 3 levels (deeper is JSON text); output: recursion only through optional values | no string length or pattern; enum cap 40 |
| xAI strict | open object | omitted | flat `anyOf`; no recursion (JSON text) | tools always strict |
| Ollama / lenient | open object | omitted | `{}`; recursion yes | the code shape |

Whatever the dialect made the model write, your `call` and the prompt's result get the **code shape**: records are records, an optional left out is absent, JSON text is parsed.

```typescript
const schema = a.object({ name: a.string(), tags: a.record(a.string()), note: a.string().optional() });
// OpenAI strict sees  { name, tags: [{ key, value }], note: string | null }
// Gemini sees         { name, tags: { [k]: string }, note?: string }
// call() always gets  { name: string; tags: Record<string, string>; note?: string }
```

## Where a model's dialect comes from

Every model's schema rules are data on the model, `ModelInfo.schema`, and `@aeye/models` fills
them for every model it ships (from `packages/models/overrides/<provider>.ts`, which replaced the old
`strictSupport` pattern table):

```typescript
import { models } from '@aeye/models';

const ai = AI.with()
  .providers({ openai, anthropic, google })
  .create({ models });
```

With it:

- OpenAI's models get the OpenAI dialect (`schema: { base: 'openai' }`); the ones that have strict
  mode (gpt-4o, gpt-4.1, gpt-5 and later, `chat-latest`, the o-series, `gpt-realtime`) also have
  the `'toolsStrict'` capability, so legacy ones stay non-strict.
- Claude 4.5 and later, direct and on Bedrock, get the Anthropic dialect with each model's own
  measured grammar limits (Opus 4.8: 66 properties per request and 38 per tool object; Haiku,
  Opus and Sonnet 5.5 and Fable 5.2: 64 and 38; the 4.5 to 4.7 models 54 and 35; unmeasured models
  keep the conservative 54 and 34). Sonnet 4 / Opus 4 / 4.1 have no strict mode.
- OpenRouter `openai/*`, `anthropic/` Claude 4.5+, `google/gemini-2+` and `x-ai/grok-4+` get their
  upstream dialects, for tool schemas as well as `response_format`; `openai/gpt-oss-*` and
  `google/gemma-*` get `lenient`: they're open-weight models served by third-party hosts (Groq,
  Cerebras, DeepInfra, …) whose `json_schema` support is their own.

A model with no `schema` uses its `strictFormat` (a base name, `'none'` = lenient), else the default
its provider declares (`anthropic`, `google`, `openai`, `ollama`; `lenient` for OpenRouter and
Bedrock), else `lenient`. Nothing is inferred from a model's id or provider name any more.

To change a model's rules, override them (deep-merged, so you change one field and keep the rest):

```typescript
modelOverrides: [
  // A tighter request budget for one Claude model
  { provider: 'anthropic', modelId: 'claude-opus-4-8', overrides: { schema: { limits: { requestProperties: 50 } } } },
  // A custom model that speaks OpenAI's strict dialect
  { provider: 'my-provider', modelId: 'flagship', overrides: { schema: { base: 'openai' }, capabilities: new Set(['chat', 'tools', 'toolsStrict']) } },
],
```

`schema` fields: `base`; `tools` and `output`, each with `strict` (else the `'toolsStrict'` /
`'structured'` capability), `dialect` and `loose` (profile ids), `limits` (`properties`,
`objectProperties`, `objectOptionals`, `optionals`, `unions`, `depth`, `enumSize`, `enumValues`,
`stringChars`, `largeEnumValues`, `largeEnumChars`), `constraints` and `formats`; `delivery` of
non-strict output (`'structured'` or `'prompt'`); and request-wide `limits` (`tools`,
`strictTools`, `requestProperties`, `requestOptionals`, `requestUnions`).

`strictFormat: '<family>'` still works as a shorthand for `schema: { base: '<family>' }`; setting it
also adds the `'toolsStrict'` capability, and `'none'` removes it.

## Validation roundtrip

The plan is pinned on the request's tool definitions and response format, and the prompt decodes every answer through that same plan (`plan.decodeCall`, `plan.output.parse`), so what was sent, how the answer is decoded and what an error says can't drift apart. You don't have to do anything for this to work. To decode yourself, plan with `profileFor(model).request([...])` and use the entry's `parse` / `parseText` (see [Schemas](./schemas.md)).

## When to override

| Situation | What to do |
|---|---|
| You want every tool strict, no fallback. | `strict: true` on each tool, add a strict-capable model to your config, and check `plan.degradations` (or plan with `failOnDegrade`). |
| You have many tools and Anthropic is in the mix. | Default `strict: 1` plus `strict: <higher>` on the most important ones. The planner gives them the strict slots first. |
| You want NO strict on a tool. | `strict: false`. |
| A model in your config supports strict but its data doesn't say so. | Override it: `{ provider, modelId, overrides: { schema: { base: 'openai' }, capabilities: new Set([..., 'toolsStrict']) } }`, or `strictFormat: 'openai'`. |
| A model's data marks it strict-capable but it's actually broken. | Override with `strictFormat: 'none'` to clear the capability. |
| You need a dialect that isn't built in. | `registerProfile(profile)` from `@aeye/schema`; a model's `schema` can also say its whole dialect inline. |

## Related

- [Schemas guide](./schemas.md) — the `a` builder, dynamic types, decoding, errors for the model.
- [Tool Calling guide](./tool-calling.md) — strict applies to tool input schemas.
- [Structured Output guide](./structured-output.md) — strict applies to response schemas too.
- [Models concept](../concepts/models.md) — `ModelInfo.schema` and capabilities.
