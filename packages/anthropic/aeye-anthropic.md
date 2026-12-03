# @aeye/anthropic

One-line purpose: Anthropic provider for the `@aeye/ai` framework — Claude through the Messages API via the official `@anthropic-ai/sdk`: chat and streaming, tool use (parallel calls, tool choice, strict tools), structured output, image and PDF/text document input, thinking (adaptive with effort, or a token budget), prompt caching, server tools (web search, web fetch, code execution, MCP servers), message batches, token counting, the Files API and the Models API.

## When to use

- You want Claude models directly from Anthropic (not through Bedrock or OpenRouter).
- You want each Claude model sent only the parameters it takes: the provider reads, from each model's `ModelInfo`, which thinking modes, efforts, sampling parameters, forced tool choices and request fields it accepts. `@aeye/models` carries that data (scraped from Anthropic's docs and Models API, with what the live matrix measured merged in; see `docs/plans/anthropic-measured-2026-11.md`). The provider keeps no model table of its own.

## Install / import

```bash
npm install @aeye/anthropic @aeye/ai @aeye/core
```

```typescript
import {
  AnthropicProvider,
  type AnthropicConfig,
  type AnthropicModelOptions, // ModelInfo.providerOptions.anthropic: what one model takes
  ANTHROPIC_MODEL_DEFAULTS,   // what a model with no data is assumed to take (nothing unproven)
  ProviderError, ProviderAuthError, RateLimitError, ProviderQuotaError, ContextWindowError,
} from '@aeye/anthropic';
```

Requires Node >= 22. The model data is `anthropicModels` in `@aeye/models`.

## Register with an `@aeye/ai` instance

```typescript
import { AI } from '@aeye/ai';
import { AnthropicProvider } from '@aeye/anthropic';

import { anthropicModels } from '@aeye/models';

const anthropic = new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY });
const ai = AI.with().providers({ anthropic }).create({ models: anthropicModels });

const response = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Hello!' }] },
  { metadata: { model: 'claude-sonnet-5-5' } },
);
```

Everything model-specific is data on the model's `ModelInfo`: `supportedParameters` (the general parameters, which `ai.chat` and the provider both drop when unlisted), `reasoningEfforts`, `maxOutputTokens`, `schema` (the strict-schema dialect and the model's measured grammar limits) and `providerOptions.anthropic` (`AnthropicModelOptions`: `thinking` kind and `thinkingOff`, `sampling`, `forcedToolChoice`, `midConversationSystem`, `prefill`, `inferenceGeo`, `dynamicWebTools`, `fastMode`, extra `pricing`, `aliases`). The AI layer hands the provider the selected model's `ModelInfo`; called directly with a bare id, the provider looks it up in `config.models` (by id or alias), and a model found nowhere gets `ANTHROPIC_MODEL_DEFAULTS` (no sampling, forced tool choice, mid-conversation system messages, prefill, `inference_geo` or fast mode; thinking only when asked; schemas in the `anthropic` dialect, not strict).

`listModels()` reads the Models API and builds each entry from what it reports (limits, efforts, thinking types, input types, strict-schema support), with `config.models` data over it; the AI registry merges `@aeye/models` over provider listings the same way. To change what one model is sent, override its data (`modelOverrides` on the AI config, deep-merged):

```typescript
const ai = AI.with().providers({ anthropic }).create({
  models: anthropicModels,
  modelOverrides: [{ provider: 'anthropic', modelId: 'claude-opus-4-8', overrides: {
    providerOptions: { anthropic: { forcedToolChoice: false } },   // narrow tools instead of tool_choice: any
    schema: { limits: { requestProperties: 60 } },                 // a tighter grammar budget
  } }],
});
```

## Configuration (`AnthropicConfig`)

| Field | Meaning |
|---|---|
| `apiKey` / `authToken` | Credential. Without either, the SDK's chain applies (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, an `ant auth login` profile). |
| `baseURL` | Anthropic-compatible endpoint. |
| `apiVersion` | `'2026-10-21'` (default, the SDK's) or `'2023-06-01'`. The new version rejects `temperature`, `top_p`, `top_k` on every model; `2023-06-01` still takes them on models whose `sampling` option says so (Claude 4.6 and earlier). |
| `betas` | Beta headers on every Messages request. |
| `defaultHeaders`, `workspaceId` | Extra headers; workspace for multi-workspace credentials. |
| `inferenceGeo` | `inference_geo` (sent only to models whose `inferenceGeo` option says so: Claude 4.6+). |
| `models` | `ModelInfo[]` the provider looks a bare model id up in (e.g. `anthropicModels` from `@aeye/models`). |
| `fetch`, `timeout` | Custom fetch; per-attempt HTTP timeout. |
| `maxTokens` | Default `max_tokens` (else 16,000 non-streaming, 64,000 streaming, capped at the model's limit). |
| `cache` | `{ automatic?: boolean; ttl?: '5m' \| '1h' }`: top-level automatic caching, and the TTL for breakpoints. |
| `maxContinuations` | How often a `pause_turn` (long server tool use) is continued in one call (default 5). |
| `retry`, `retryEvents` | Retries (below) and their events. |
| `hooks` | `chat`, `countTokens`, `batch`: `beforeRequest(request, params, ctx, metadata)`, `afterRequest(...)`, `onError(...)`. |
| `defaultModels` | `chat`, `imageAnalyze` (default `claude-sonnet-5-5`). |
| `privacy` | Zero data retention: `requireZDR` (every call requires it), `zdrAccount` (the organization has Anthropic's ZDR agreement). See [Zero data retention](#zero-data-retention). |

## How requests map

- **Messages**: leading system messages become `system`; later ones go in the conversation as `role: 'system'` where the model takes them (Opus 4.8+, Sonnet 5+, Haiku 5.5, Fable/Mythos) and the API allows them there, else join `system`. Tool results become `tool_result` blocks in one user turn (`failure` → `is_error`). Assistant turns replay their thinking blocks first (signature intact). A conversation that ends with the assistant gets a "Continue." user turn on models that reject prefill (4.6+).
- **Content**: `image` → base64, URL or Files API id (`file_...`); `file` → PDF (base64/URL/file id) or plain-text document; audio and video become a note (Claude doesn't take them). `cacheBreakpoint` → `cache_control` (the last four kept).
- **Tools**: schemas are planned by `@aeye/schema` from the model's `schema` data (base `anthropic`, with the model's own measured limits: 64 properties across a request on the 5.x models, 66 on Opus 4.8, 54 on 4.5–4.7): strict tools within those totals, the rest non-strict. `required` → `any`, `{ tool }` → `tool`, `none` → `none`, `{ allowed }` sends only the allowed tools, `toolsOneAtATime` → `disable_parallel_tool_use`. Models whose `forcedToolChoice` is false (Opus 5.5, Sonnet 5.5, Fable 5.1+) get only the tool(s) to call, with `auto`. `defer: true` tools load through the BM25 tool search tool.
- **Hosted tools**: `web_search` and `web_fetch` (the `_20260318` dynamic-filtering versions on Claude 4.6+, the basic ones before), `code_interpreter` → code execution, `mcp` → `mcp_servers` + `mcp_toolset` (beta `mcp-client-2025-11-20`). `file_search` and `image_generation` throw: Claude has none.
- **Output**: a schema the plan renders strict goes as `output_config.format`; otherwise it goes in the prompt. `'json'` adds a JSON-only instruction (the API has no JSON mode).
- **Reasoning** (`request.reason`): adaptive thinking with `output_config.effort` (clamped to the model's efforts) on Claude 4.6+; a `budget_tokens` budget on 4.5 (from `maxTokens` or the effort, `max_tokens` raised to fit). `effort: 'none'` turns thinking off where the model allows (`disabled`, or `between_tools` on Sonnet 5.5), and is the lowest effort on models that always think. `exclude` → `display: 'omitted'`, else `'summarized'`. A forced tool turn on a budget model goes without thinking.
- **Sampling**: `temperature` / `topP` only on `2023-06-01` and only to models whose `sampling` option says so (never both; with thinking on, no temperature and `top_p` ≥ 0.95). `listModels` lists them in `supportedParameters` only then, so `ai.chat` drops them for other models.
- **Every optional setting** the model's `supportedParameters` doesn't list (penalties, seed, logit bias, log probabilities, verbosity, …) is left out by the provider as well as by `ai.chat` (`supportedRequest`); `src/__tests__/wire.test.ts` checks every model in `@aeye/models`.
- **Other**: `stop` → `stop_sequences`, `userKey` → `metadata.user_id`, `serviceTier`: `auto`/`scale` → `service_tier: auto`, `default` → `standard_only`, `fast` → `speed: 'fast'` on models whose `fastMode` is set (`'beta'` adds the `fast-mode-2026-02-01` header). `extra` is merged into the body (`extra.betas`, `extra.headers`, `extra.retry` configure the call).

## Responses

`content`, `toolCalls`, `reasoning` (`anthropic-messages-v1` details, `provider: 'anthropic'`), `citations` (web sources, with their span in `content`), `refusal` (from `stop_details`), `serviceTier`, and `usage`: `text.input` (uncached), `text.cached` (cache reads), `text.cacheWrite`, `text.output` without thinking, `reasoning.output` (thinking tokens), `tools.web_search` / `web_fetch`, and `cost` priced from the model (1-hour cache writes, Haiku 5.5's long-prompt prices, fast mode and the batch discount included). `pause_turn` is continued; `model_context_window_exceeded` and `max_tokens` are `length`; a prompt over the context window ends as `length` (so prompts can trim) rather than throwing.

## Errors and retries

Retries follow the API: `x-should-retry` decides when present; otherwise connection errors, 408, 409, 429, 5xx and 529 retry, waiting `retry-after-ms` / `retry-after` or backing off exponentially. A spend-limit 429 never retries. After the retries: 401/403 → `ProviderAuthError`, spend limits → `ProviderQuotaError`, 429/529 → `RateLimitError` (with `retryAfter`), a rejected schema → `SchemaRejectedError` (for the prompt's schema fallbacks). Abort signals stop calls, waits between retries and streams.

## Other operations

- `countTokens(request, ctx)` — input tokens as the API counts them (free).
- `uploadFile(resource, { name, mimeType })`, `listFiles()`, `deleteFile(id)` — the Files API; use the id as content.
- `submitBatch(requests)` / `getBatch(job)` — Message Batches at half price.
- `analyzeImage` / `analyzeImageStream` — vision as chat.

Not offered (Claude has no such endpoints): embeddings, image generation and editing, speech, transcription, rerank, decisions.

## Zero data retention

Anthropic grants zero data retention per organization, by agreement; there is no request parameter. Say the organization has it with `privacy: { zdrAccount: true }`; a call that requires ZDR (`metadata.zdr`, or `privacy.requireZDR`) is then sent as it is, and code execution, the MCP connector, batches and file uploads are refused. Covered Models (Fable, Mythos) need 30-day retention and are refused. Without the flag, ZDR calls are refused with `ZDRError`.

## Live validation

`npm run live:matrix -w @aeye/anthropic -- params|dialect|schemas|features|all [--models a,b]` measures every listed model and then runs `live:measured` (`npm run models:measured -w @aeye/models -- anthropic`), which writes the results into the `measured` block of `packages/models/overrides/anthropic.ts` and regenerates `@aeye/models`' Anthropic catalog. `npm run live:report` writes `docs/plans/anthropic-measured-2026-11.md`. `src/__tests__/support-table.test.ts` replays the measured table against the request builder with the `@aeye/models` data.
