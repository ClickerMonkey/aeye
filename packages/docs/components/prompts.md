# Prompts

Prompts are the heart of @aeye's AI interaction. They manage the full lifecycle of an AI call: template rendering, tool execution, output parsing, retries, and context management.

::: tip Two ways to create components
Most examples use `ai.prompt()`, which binds the prompt to an AI instance (auto-injects executor, context types, etc.):

```typescript
const myPrompt = ai.prompt({ /* ... */ });
```

You can also create standalone prompts directly from `@aeye/core`:

```typescript
import { Prompt } from '@aeye/core';
const myPrompt = new Prompt({ /* ... */ });
```

Standalone prompts require you to provide an executor/streamer via context. See [AI Instance](/concepts/ai-instance) for `ai` setup.
:::

## Creating a Prompt

```typescript
import { a } from '@aeye/core';

const summarizer = ai.prompt({
  name: 'summarizer',
  description: 'Summarizes text',
  content: 'Summarize the following text in {{style}} style:\n\n{{text}}',
  input: (input: { text: string; style: string }) => input,
  schema: a.object({
    summary: a.string(),
    keyPoints: a.array(a.string()),
    wordCount: a.number(),
  }),
});
```

## Prompt Configuration

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `name` | `string` | required | Unique identifier |
| `description` | `string` | required | What the prompt does |
| `content` | `string` | required | Handlebars template for the system message |
| `userTurn` | `string` | context's, then `'Begin.'` | The user message added when there's no conversation |
| `input` | `(input, ctx, encode) => object` | — | Template variables |
| `schema` | `a` schema, or a bundle whose dynamic step takes `(ctx, input)` | — | Output schema ([`@aeye/schema`](/guides/schemas)); without one the output is the model's text |
| `errorFormat` | `'summary' \| 'list' \| 'markers' \| 'full'` or options | `'full'` | How an answer that doesn't fit the schema is told to the model |
| `strict` | `boolean \| number` | `1` | Strict output schema: `true` requires, `false` disables, a number is a preference priority |
| `schemaDelivery` | `'auto' \| 'structured' \| 'json' \| 'prompt'` | `'auto'` | How the schema reaches the model ([details](../guides/structured-output.md#schema-delivery-and-fallbacks)) |
| `schemaFallbacks` | `SchemaFallback[]` | `SCHEMA_FALLBACKS` | Steps taken when a provider rejects a schema |
| `config` | `Partial<Request>` or `(input, ctx) => Partial<Request> \| false` | — | Request overrides |
| `tools` | `Tool[]` | — | Available tools |
| `toolIterations` | `number` | `3` | Max rounds of tool calls |
| `toolExecution` | `string` | `'immediate'` | Tool execution mode |
| `toolRetries` | `number` | `2` | Retries for tool errors |
| `toolsOnly` | `boolean` | `false` | Only generate tool calls |
| `toolsMax` | `number` | — | Max successful tool calls |
| `outputRetries` | `number` | `2` | Retries for output parsing |
| `forgetRetries` | `number` | `1` | Retries with context trimming |
| `retool` | `(input, ctx) => (name \| Tool)[] \| false` | — | Dynamic tool selection; `false` means the prompt doesn't apply |
| `reconfig` | `(stats, ctx) => PromptReconfig` | — | Runtime reconfiguration |
| `dynamic` | `boolean` | `false` | Re-resolve prompt each iteration |
| `excludeMessages` | `boolean` | `false` | Exclude context messages |
| `validate` | `(output, ctx) => void` | — | Custom output validation |
| `validationErrorMaxLength` | `number` | `4096` | Longest error message fed back to the model |
| `onToolResult` | `(event) => unknown` | — | Transform a tool's result before the model sees it |
| `onToolIntercept` | `(tool, args, ctx, call) => unknown \| false` | — | Observe, veto or mock a tool call before it runs |
| `resolveTool` | `(name, ctx, info) => Tool \| { tool, keep } \| undefined` | context's | Find a tool the model called that the request doesn't have ([dynamic tool calling](#resolvetool-—-dynamic-tool-calling)) |
| `toolsComplete` | `boolean` | `true` | Answer every tool call (with a marker) even when the run was aborted or interrupted |
| `review` | `(output, { input, request, ctx, attempt }) => PromptReview` | — | Review the valid output; feedback sends the model round again |
| `reviewRetries` | `number` | `1` | Rounds the model gets to answer review feedback |
| `applicable` | `(ctx) => boolean` | — | Availability check |
| `metadata` / `metadataFn` | — | — | Static/dynamic metadata |

## Configuration In Depth

### `content` — Handlebars Template

The system message sent to the AI model, ahead of the conversation in `ctx.messages`. With no conversation (or `excludeMessages`), a short user turn follows it, because Anthropic, Bedrock and some OpenRouter hosts reject a request without one; the content stays the system message, keeping its authority over user and tool text. Set that turn with `userTurn` on the prompt or the context (default `'Begin.'`, exported as `DEFAULT_USER_TURN`). Uses Handlebars for variable interpolation:

```typescript
const prompt = ai.prompt({
  name: 'translator',
  description: 'Translates text',
  content: `You are a professional translator.
Translate the following text from {{sourceLang}} to {{targetLang}}.
Maintain the original tone and style.

Text: {{text}}`,
  input: (input: { text: string; sourceLang: string; targetLang: string }) => input,
});
```

When tools are attached, a `{{tools}}` section is automatically appended with compiled tool instructions. You can also place `{{tools}}` explicitly in your template to control where it appears.

### `input` — Template Variables

Maps your typed input to the Handlebars template variables. It gets `(input, ctx, encode)`; `encode(value)` writes a value of the output schema the way the chosen model writes it (see [Values in instructions](/guides/schemas#values-in-instructions)):

```typescript
// Simple passthrough
const prompt = ai.prompt({
  content: 'Summarize: {{text}}',
  input: (input: { text: string }) => input,
});

// Transform input before templating
const prompt = ai.prompt({
  content: 'Analyze this {{language}} code:\n```{{language}}\n{{code}}\n```',
  input: (input: { filePath: string; fileContent: string }) => ({
    language: input.filePath.split('.').pop() ?? 'text',
    code: input.fileContent,
  }),
});

// Context-aware input
const prompt = ai.prompt({
  content: 'Hello {{userName}}, help with: {{request}}',
  input: (input: { request: string }, ctx) => ({
    userName: ctx.user?.name ?? 'there',
    request: input.request,
  }),
});
```

### `schema` — Structured Output

Enforces that the AI returns data matching an [`@aeye/schema`](/guides/schemas) (`a`) schema. The result is always in your code's shape, whatever wire shape the model's dialect made it write:

```typescript
// Static schema
const prompt = ai.prompt({
  name: 'classifier',
  content: 'Classify this support ticket: {{ticket}}',
  input: (input: { ticket: string }) => input,
  schema: a.object({
    category: a.enum(['billing', 'technical', 'account', 'other']),
    priority: a.enum(['low', 'medium', 'high', 'critical']),
    summary: a.string(),
    suggestedAction: a.string(),
  }),
});

const result = await prompt.get('result', { ticket: 'I was double charged' });
// result: { category: 'billing', priority: 'high', summary: '...', suggestedAction: '...' }
```

A schema is one static instance, built once at module scope. A part that depends on the context or the input is a named type supplied by a **dynamic step**, which gets `(ctx, input)` and is bound per run (cached by `key`):

```typescript
// Dynamic schema based on context: the entity types come from the ctx
const Extraction = a
  .declare<{ EntityType: string }>()
  .dynamic((ctx: { entityTypes: string[] }) => ({ EntityType: a.enum(ctx.entityTypes) }), {
    key: (ctx) => ctx.entityTypes.join(),
  })
  .result(a.object({
    summary: a.string(),
    entities: a.array(a.object({ name: a.string(), type: a.ref('EntityType') })),
  }));

const prompt = ai.prompt({
  name: 'extractor',
  content: 'Extract data from: {{text}}',
  input: (input: { text: string }) => input,
  schema: Extraction,
});
```

A prompt that doesn't apply in some contexts uses `applicable`, never the schema. `schema: a.string()` (with checks such as `.min(5)`) means the answer is the model's text, checked against it; no response format is sent.

### `strict` — Schema Strictness

Controls whether the output schema goes out in the model's strict dialect: `true` requires a strict-capable model, `false` forces lenient, and a number (default `1`) prefers strict where the model supports it. A schema too large for the strict limits is sent non-strict; on Anthropic, which compiles every structured output, such a schema goes as prompt text under the default `schemaDelivery: 'auto'`. See the [Strict Mode guide](/guides/strict-mode):

```typescript
// Require strict structured output
const prompt = ai.prompt({
  schema: a.object({ name: a.string(), age: a.number() }),
  strict: true,
});

// Never strict — the model isn't constrained; the answer is still checked by the schema
const prompt = ai.prompt({
  schema: a.object({
    name: a.string(),
    nickname: a.string().optional(),
  }),
  strict: false,
});
```

### `config` — Request Overrides

Override AI request parameters:

```typescript
// Static config
const prompt = ai.prompt({
  name: 'creative',
  content: 'Write a creative story about {{topic}}',
  input: (input: { topic: string }) => input,
  config: {
    temperature: 0.9,
    maxTokens: 2000,
    topP: 0.95,
  },
});

// Dynamic config based on input or context
const prompt = ai.prompt({
  name: 'adaptive',
  content: 'Answer: {{question}}',
  input: (input: { question: string }) => input,
  config: (input, ctx) => ({
    temperature: ctx.creative ? 0.8 : 0.2,
    maxTokens: ctx.verbose ? 4000 : 500,
  }),
});
```

### `tools` — Available Tools

Attach tools the AI can call during this prompt:

```typescript
const search = ai.tool({ name: 'search', /* ... */ });
const calculate = ai.tool({ name: 'calculate', /* ... */ });
const writeFile = ai.tool({ name: 'writeFile', /* ... */ });

const assistant = ai.prompt({
  name: 'assistant',
  content: 'Help the user with their request.',
  tools: [search, calculate, writeFile],
  toolIterations: 10, // allow up to 10 rounds of tool calls
});
```

### `toolsOnly` — Tool-Only Mode

When `true`, the prompt only generates tool calls, never text. Useful for extraction pipelines:

```typescript
const entityExtractor = ai.tool({
  name: 'recordEntity',
  description: 'Record an extracted entity',
  schema: a.object({
    name: a.string(),
    type: a.enum(['person', 'place', 'org', 'date']),
  }),
  call: async (entity) => entity,
});

const extractionPrompt = ai.prompt({
  name: 'extract',
  content: 'Extract all entities from this text:\n\n{{text}}',
  input: (input: { text: string }) => input,
  tools: [entityExtractor],
  toolsOnly: true,
});

const entities = await extractionPrompt.get('tools', { text: 'John met Sarah in Paris on Monday.' });
// [{ tool: 'recordEntity', result: { name: 'John', type: 'person' } }, ...]
```

### `toolsMax` — Limit Total Tool Calls

Cap the number of successful tool calls before the prompt wraps up:

```typescript
const prompt = ai.prompt({
  name: 'researcher',
  content: 'Research this topic using the search tool.',
  tools: [searchTool],
  toolsMax: 3, // stop calling tools after 3 successful searches
});
```

### `toolExecution` — Execution Mode

```typescript
// 'immediate' (default): each tool call executes as soon as its arguments are parsed
const prompt = ai.prompt({ tools, toolExecution: 'immediate' });

// 'sequential': tool calls execute one at a time, in order
const prompt = ai.prompt({ tools, toolExecution: 'sequential' });

// 'parallel': all tool calls in a batch are collected, then executed concurrently
const prompt = ai.prompt({ tools, toolExecution: 'parallel' });
```

Under `parallel` and `immediate`, calls whose tools' `parallelClaims` conflict run one after another, in model order, while the rest stay concurrent. See [Parallel Claims](/guides/tool-calling#parallel-claims).

### `retool` — Dynamic Tool Filtering

Change which tools are available each iteration. `retool` gets `(input, ctx)` and returns tool names (from `tools`) and/or tool objects (dynamic tools); `false` means the prompt can't run in this context:

```typescript
const prompt = ai.prompt({
  name: 'phased',
  content: 'Complete the user task step by step.',
  tools: [planTool, searchTool, writeTool, reviewTool, submitTool],
  retool: (input, ctx) => {
    const messageCount = ctx.messages?.length ?? 0;
    if (messageCount < 3) return ['plan', 'search']; // planning phase
    if (messageCount < 8) return ['search', 'write', 'review']; // execution
    return ['review', 'submit']; // wrap up
  },
});
```

### `resolveTool` — Dynamic Tool Calling

Models sometimes call a tool the request doesn't have: one named in the prompt's text, one from an earlier conversation, or a catalog too large to send. `resolveTool` gets the name and can return the tool, and the call runs as if it had been declared:

```typescript
const prompt = ai.prompt({
  name: 'assistant',
  content: 'Help the user. More tools you can call: {{catalog}}',
  tools: [searchTool],
  resolveTool: async (name, ctx) => toolRegistry.get(name), // a Tool, { tool, keep }, or undefined
});
```

- The call is parsed, validated and run on the same path as a declared tool's, with the same events, `onToolIntercept`, `onToolResult`, claims, interrupts and suspends. A streamed call isn't stopped at an unknown name until the resolver has said it doesn't know it.
- The model never saw the tool's schema, so a call with bad arguments is answered with the error and the tool's arguments as TypeScript.
- `keep` (default `true`) adds the tool to the run's later requests, so the model sees its schema. Changing the tools makes a provider's prompt cache miss once; return `{ tool, keep: false }` to leave the request alone (the tool still answers later calls).
- Set it on the context instead (`ctx.resolveTool`, or AI-wide in `defaultContext`) to cover every prompt; a prompt's own wins.
- Returning `undefined`, or throwing, keeps the usual "Tool not found" answer. Each name is looked up once per run, and each lookup emits a `toolResolve` event.

### `reconfig` — Runtime Reconfiguration

Adjust iteration limits and retry counts mid-execution based on stats:

```typescript
const prompt = ai.prompt({
  name: 'resilient',
  content: 'Process the data.',
  tools: [processTool],
  reconfig: (stats, ctx) => {
    // Too many tool errors — stop trying
    if (stats.toolCallErrors > 3) {
      return { maxIterations: 0 };
    }
    // Work is going well — give more room
    if (stats.toolSuccesses > 0 && stats.toolCallErrors === 0) {
      return { maxIterations: 10 };
    }
    // Switch to a simpler model config on retry
    if (stats.iteration > 5) {
      return {
        config: { temperature: 0.1 }, // more deterministic
        outputRetries: 1,
      };
    }
    return {};
  },
});
```

### `dynamic` — Re-resolve Each Iteration

When `true`, the prompt's content, schema, config, and tools are re-resolved on every iteration. Useful when these depend on state that changes during execution:

```typescript
const prompt = ai.prompt({
  name: 'live',
  content: 'Current items: {{items}}\n\nHelp manage the list.',
  input: (input, ctx) => ({
    items: ctx.db.getItems().join(', '), // re-read from DB each iteration
  }),
  tools: [addItem, removeItem],
  dynamic: true, // re-resolve content each iteration
});
```

### `excludeMessages` — Standalone Prompts

When `true`, context messages (conversation history) are not included. Useful for standalone operations like translation or summarization:

```typescript
const translator = ai.prompt({
  name: 'translate',
  content: 'Translate to {{lang}}:\n\n{{text}}',
  input: (input: { text: string; lang: string }) => input,
  schema: a.object({ translation: a.string() }),
  excludeMessages: true, // ignore conversation history
});
```

### `validate` — Custom Output Validation

Run additional validation after schema parsing succeeds. It gets the decoded output and the context (a rule that needs the input belongs in `review`; a rule about the value alone can also be a `.refine` on the schema):

```typescript
const prompt = ai.prompt({
  name: 'quiz',
  content: 'Generate a quiz with exactly 5 questions about {{topic}}.',
  input: (input: { topic: string }) => input,
  schema: a.object({
    questions: a.array(a.object({
      question: a.string(),
      answer: a.string(),
    })),
  }),
  validate: (output) => {
    if (output.questions.length !== 5) {
      throw new Error(
        `Expected 5 questions but got ${output.questions.length}`
      );
    }
  },
});
```

If `validate` throws, the error is sent back to the model and it retries (up to `outputRetries` times).

### `review` — Reviewing the Output

After the output is parsed and validated, and before it's returned, `review` can judge it, for example with a reviewer prompt. It gets the output and `{ input, request, ctx, attempt }`, where `request.messages` ends with the answer under review and `attempt` counts from 1. It returns `{ pass: true }`, or `{ feedback }` to add the feedback as a user message and have the model answer again:

```typescript
const reviewer = ai.prompt({
  name: 'reviewer',
  content: 'Does this summary leave out anything from the text?\n\nText: {{text}}\n\nSummary: {{summary}}',
  input: (input: { text: string; summary: string }) => input,
  schema: a.object({ pass: a.boolean(), feedback: a.string() }),
});

const summarize = ai.prompt({
  name: 'summarize',
  content: 'Summarize: {{text}}',
  input: (input: { text: string }) => input,
  schema: a.object({ summary: a.string() }),
  reviewRetries: 2,
  review: async ({ summary }, { input, ctx }) => {
    const verdict = await reviewer.get('result', { text: input.text, summary }, ctx);
    return verdict?.pass ? { pass: true } : { feedback: verdict?.feedback ?? 'Try again.' };
  },
});
```

The model answers feedback up to `reviewRetries` times (default 1), with tools if it has them. Feedback after that throws a `PromptError` whose `cause` is a `ReviewRejectedError` carrying the last `output` and `feedback`, so the caller can still use an output that passed validation. Streams emit `reviewStart`, then `reviewPass` or `reviewFeedback`.

### `applicable` — Conditional Availability

Control when the prompt can be used:

```typescript
const adminPrompt = ai.prompt({
  name: 'adminDashboard',
  content: 'Generate admin report for {{period}}.',
  input: (input: { period: string }) => input,
  applicable: (ctx) => ctx.user?.role === 'admin',
});

// false when the prompt doesn't apply (running it then yields nothing)
const available = await adminPrompt.applicable(ctx);
```

### `metadata` / `metadataFn` — Model Selection Hints

Provide metadata that influences model selection:

```typescript
// Static — always use a flagship model
const prompt = ai.prompt({
  name: 'criticalAnalysis',
  content: 'Analyze this contract for legal risks: {{text}}',
  input: (input: { text: string }) => input,
  metadata: {
    required: ['chat'],
    tier: 'flagship',
    weights: { accuracy: 0.9, cost: 0.1 },
  },
});

// Dynamic — adjust based on input
const prompt = ai.prompt({
  name: 'flexiblePrompt',
  content: '{{task}}',
  input: (input: { task: string; urgent: boolean }) => input,
  metadataFn: (input, ctx) => ({
    weights: input.urgent
      ? { speed: 0.8, accuracy: 0.2 }
      : { cost: 0.6, accuracy: 0.4 },
  }),
});
```

### `outputRetries` / `toolRetries` / `forgetRetries`

Fine-tune retry behavior:

```typescript
const prompt = ai.prompt({
  name: 'reliable',
  content: 'Parse this data: {{data}}',
  input: (input: { data: string }) => input,
  schema: a.object({ /* ... */ }),

  outputRetries: 3,  // retry up to 3 times if output doesn't match schema
  toolRetries: 2,    // retry up to 2 times if a tool call fails to parse
  forgetRetries: 1,  // trim context and retry once if context window exceeded
  reviewRetries: 1,  // answer review feedback once
});

// Total iteration budget: 3 + 1 + toolIterations(3) + 2 + 1 + 1 = 11
```

Tool errors and invalid output are model mistakes or tool failures; see [Model Mistakes vs Tool Failures](../guides/error-handling.md#model-mistakes-vs-tool-failures).

## Running Prompts

### `get()` — Convenient Output Modes

```typescript
// Get parsed structured output
const result = await summarizer.get('result', { text, style: 'brief' });

// Get tool outputs
const tools = await prompt.get('tools', input);

// Stream all events
const stream = await prompt.get('stream', input);
for await (const event of stream) { /* ... */ }

// Stream only tool events
const toolStream = await prompt.get('streamTools', input);

// Stream only text content
const textStream = await prompt.get('streamContent', input);
for await (const text of textStream) {
  process.stdout.write(text);
}
```

### `run()` — Full Event Stream

```typescript
for await (const event of summarizer.run(input, ctx)) {
  switch (event.type) {
    case 'textPartial':
      process.stdout.write(event.content);
      break;
    case 'toolStart':
      console.log(`Calling tool: ${event.tool.name}`);
      break;
    case 'toolOutput':
      console.log(`Tool result:`, event.result);
      break;
    case 'complete':
      console.log('Final output:', event.output);
      break;
  }
}
```

## Prompt Events

| Event | Description |
|-------|-------------|
| `request` | AI request about to be made |
| `textPartial` | Partial text chunk received |
| `text` | Complete text for this iteration |
| `textComplete` | All accumulated text content |
| `textReset` | Text reset due to error/retry; `error` holds an invalid output's `OutputValidationError` |
| `schemaFallback` | A rejected schema stepped down a [schema fallback](../guides/structured-output.md#schema-delivery-and-fallbacks) |
| `reviewStart` | The output went to `review` |
| `reviewPass` | The review passed the output |
| `reviewFeedback` | The review sent feedback; the model answers again |
| `refusal` | Model refused to respond |
| `reason` | Reasoning trace (for reasoning models) |
| `reasonPartial` | Partial reasoning chunk |
| `citations` | Sources the model cited |
| `images` | Images produced alongside the text |
| `audioPartial` | Partial audio output |
| `moderation` | Moderation verdicts (when `moderate` is set) |
| `toolParseName` | Tool name parsed from response |
| `toolParseArguments` | Tool arguments being parsed |
| `toolArgRepairAttempt` | A field sent as a JSON string was parsed back (`fields`, `success`) |
| `toolResolve` | A `resolveTool` lookup: `status` is `resolved` (`tool`, `keep`), `missing` or `failed` (`error`) |
| `toolStart` | Tool execution starting |
| `toolOutput` | Tool completed successfully |
| `toolInterrupt` | Tool was interrupted |
| `toolSuspend` | Tool suspended the prompt |
| `toolError` | Tool call failed; `failure.kind` is `model` for a bad call, `tool` for the tool's own error |
| `message` | Message added to conversation |
| `complete` | Final parsed output |
| `suspend` | Prompt suspended |
| `requestUsage` | Token usage for this request |
| `responseTokens` | Output token count |
| `usage` | Final accumulated usage |

## Tool Execution Modes

Control how multiple tool calls are executed:

```typescript
const prompt = ai.prompt({
  tools: [tool1, tool2, tool3],
  toolExecution: 'immediate', // default: execute as soon as parsed
  // 'sequential' — execute one at a time in order
  // 'parallel' — wait for all to parse, then execute concurrently
  // 'immediate' — execute each as soon as it's parsed
});
```

## Iteration Limits

The prompt's main loop has a budget computed from:

```
maxIterations = outputRetries + forgetRetries + toolIterations + toolRetries + reviewRetries + 1
```

With defaults: `2 + 1 + 3 + 2 + 1 + 1 = 10`

If the model needs more tool call rounds, increase `toolIterations`:

```typescript
const prompt = ai.prompt({
  toolIterations: 20, // allow up to 20 rounds of tool calls
});
```

## Dynamic Reconfiguration

Adjust the prompt's behavior based on execution stats:

```typescript
const prompt = ai.prompt({
  name: 'adaptive',
  content: '...',
  tools: [myTool],
  reconfig: (stats, ctx) => {
    // stats: { iteration, maxIterations, toolParseErrors, toolCallErrors, toolSuccesses, ... }

    if (stats.toolCallErrors > 2) {
      return { maxIterations: 0 }; // stop immediately
    }

    if (stats.toolSuccesses > 5) {
      return { maxIterations: 2 }; // wrap up soon
    }

    return {}; // continue as normal
  },
});
```

## Dynamic Tool Selection (Retool)

Filter or replace available tools each iteration:

```typescript
const prompt = ai.prompt({
  tools: [tool1, tool2, tool3, tool4, tool5],
  retool: (input, ctx) => {
    // Return the tools to offer (names or tool objects); false means the prompt doesn't apply
    if ((ctx.messages?.length ?? 0) > 10) {
      return [tool1.name, tool2.name]; // simplify for long conversations
    }
    return [tool1, tool2, tool3, tool4, tool5].map(t => t.name); // keep all tools
  },
});
```

## Context Message Trimming

When a request exceeds the model's context window, @aeye automatically trims older messages:

- Messages are removed from the beginning (oldest first)
- System messages are preserved
- The `forgetRetries` setting controls how many times trimming is attempted

Configure context window info via metadata:

```typescript
const prompt = ai.prompt({
  config: {
    maxTokens: 4000, // max output tokens
  },
  forgetRetries: 2, // try trimming twice before giving up
});
```
