# Anthropic Provider

The Anthropic provider runs Claude through the Messages API with the official `@anthropic-ai/sdk`: chat and streaming, tool use, structured output, image and PDF input, thinking, prompt caching, server tools (web search, web fetch, code execution, MCP), message batches, token counting, the Files API and the Models API.

## Installation

```bash
npm install @aeye/anthropic
```

## Configuration

```typescript
import { AnthropicProvider } from '@aeye/anthropic';

const anthropic = new AnthropicProvider({
  apiKey: process.env.ANTHROPIC_API_KEY, // optional: the SDK's credential chain applies without it
  cache: { automatic: true, ttl: '5m' }, // optional prompt caching
  retry: { maxRetries: 4 },              // retries 429, 529 and 5xx, honoring retry-after
});
```

| Option | Description |
|---|---|
| `apiKey` / `authToken` | Credential (else `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or an `ant auth login` profile) |
| `baseURL` | Anthropic-compatible endpoint |
| `apiVersion` | `'2026-10-21'` (default) or `'2023-06-01'` (keeps `temperature`/`top_p` on Claude 4.6 and earlier) |
| `betas` | Beta headers for every request |
| `inferenceGeo` | Where inference runs (Claude 4.6+) |
| `maxTokens` | Default `max_tokens` (16,000; 64,000 when streaming; capped at the model's limit) |
| `cache` | `automatic` caching and the `ttl` of cached prefixes |
| `maxContinuations` | How often a paused turn is continued (default 5) |
| `hooks` | `chat`, `countTokens`, `batch` before/after/error hooks |
| `models` | `ModelInfo[]` a bare model id is looked up in (e.g. `anthropicModels`) when the provider is called directly |
| `defaultModels` | `chat`, `imageAnalyze` (default `claude-sonnet-5-5`) |
| `privacy` | Zero data retention: `requireZDR` (every call requires it), `zdrAccount` (the organization has Anthropic's ZDR agreement) |

## Usage

```typescript
import { AI } from '@aeye/ai';
import { AnthropicProvider } from '@aeye/anthropic';
import { anthropicModels } from '@aeye/models';

const ai = AI.with()
  .providers({ anthropic: new AnthropicProvider() })
  .create({ models: anthropicModels });

const response = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Explain prompt caching in two sentences.' }], reason: { effort: 'low' } },
  { metadata: { model: 'claude-sonnet-5-5' } },
);
```

Everything model-specific is data on each model's `ModelInfo`, and `@aeye/models` ships it as `anthropicModels`: prices, limits, `supportedParameters`, `reasoningEfforts`, `schema` (the strict dialect with the model's own measured grammar limits) and `providerOptions.anthropic` (thinking kind, sampling, forced tool choice, mid-conversation system messages, prefill, `inference_geo`, fast mode, extra prices, aliases). The provider keeps no model table: a model given without data (a bare id not in `config.models`) gets `ANTHROPIC_MODEL_DEFAULTS`, which sends nothing that isn't known to be taken. `listModels()` reads the Models API (limits, efforts, thinking types, input types); the registry merges `@aeye/models` over it.

Change what one model is sent by overriding its data:

```typescript
const ai = AI.with()
  .providers({ anthropic: new AnthropicProvider() })
  .create({
    models: anthropicModels,
    modelOverrides: [{
      provider: 'anthropic',
      modelId: 'claude-opus-4-8',
      overrides: {
        providerOptions: { anthropic: { forcedToolChoice: false } },   // narrow tools instead of tool_choice: any
        schema: { limits: { requestProperties: 60 } },                 // stay under a tighter grammar budget
      },
    }],
  });
```

## Only what each model takes

Claude models differ in what a request may carry, and the API answers anything else with a 400. The provider sends each model only what its data says it accepts, measured live against every model the Models API lists and recorded in `@aeye/models` ([measured support](https://github.com/ClickerMonkey/aeye/blob/main/docs/plans/anthropic-measured-2026-11.md)):

- **Thinking**: adaptive with `effort` on Claude 4.6+, a `budget_tokens` on 4.5. `effort: 'none'` turns thinking off where allowed (`disabled`, or `between_tools` on Sonnet 5.5) and is the lowest effort on models that always think (Opus 5.5, Fable). Efforts are clamped to each model's levels.
- **Sampling**: API version `2026-10-21` rejects `temperature`, `top_p` and `top_k` on every model, so they are never sent (and `supportedParameters` doesn't list them, so `ai.chat` drops them). On `2023-06-01`, Claude 4.6 and earlier take one of `temperature` and `top_p`.
- **Forced tool use**: Opus 5.5, Sonnet 5.5 and Fable/Mythos 5.1+ reject `tool_choice` `any`/`tool`; they are sent only the tools they must pick from.
- **Mid-conversation system messages** go inline only where taken (Opus 4.8+, Sonnet 5+, Haiku 5.5, Fable); elsewhere they join the system prompt.
- **Prefill**: a conversation ending with the assistant gets a "Continue." turn on models that reject prefill (4.6+).
- **Fast mode** (`serviceTier: 'fast'`) only on models that have it, with the beta header where it is a research preview.

## Features

| Feature | How |
|---|---|
| Tools | Strict tools (within 20 a request, 24 optional and 16 union parameters, and the model's measured property total: 64 on the 5.x models, 66 on Opus 4.8, 54 on 4.5–4.7; planned by `@aeye/schema`), parallel calls, `toolChoice`, `toolsOneAtATime`, deferred tools through tool search |
| Structured output | `output_config.format` for a schema the plan renders strict; otherwise the schema goes in the prompt |
| Images and documents | JPEG/PNG/GIF/WebP and PDF by bytes, URL or Files API id; plain-text documents |
| Prompt caching | `cacheBreakpoint` on content, or `cache.automatic`; reads and writes in usage and cost |
| Hosted tools | `web_search`, `web_fetch` (with citations), `code_interpreter`, `mcp` servers |
| Usage and cost | Input, cache reads/writes, output and thinking tokens, web searches; cost priced per model (1-hour writes, long prompts, fast mode, batches) |
| Batches | `ai.batch` through Message Batches, half price |
| Token counting | `anthropic.countTokens(request, ctx)` |
| Files | `uploadFile`, `listFiles`, `deleteFile` |
| Errors | Retries on 408/409/429/5xx/529 with `retry-after`; typed errors after; a too-long prompt ends as `length` |

Claude has no embeddings, image generation, speech or transcription; the provider offers none of them.

## Zero data retention

Anthropic grants zero data retention per organization, by agreement; there is no request parameter. Say the organization has it with `privacy: { zdrAccount: true }`; a call that requires ZDR (`metadata.zdr`, or `privacy.requireZDR`) is then sent as it is, and code execution, the MCP connector, batches and file uploads are refused. Covered Models (Fable, Mythos) need 30-day retention and are refused. Without the flag, ZDR calls are refused with `ZDRError`.
