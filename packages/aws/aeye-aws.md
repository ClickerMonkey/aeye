# @aeye/aws

One-line purpose: AWS Bedrock provider for `@aeye/ai` — chat (Claude, Llama, Mistral, Cohere, etc.) through the unified **Converse API**, plus Stability AI image generation and text and image embeddings (Titan, Titan Multimodal, Nova Multimodal, Cohere Embed), using AWS SDK v3 credential discovery.

## When to use

- You want Bedrock-hosted foundation models behind the `@aeye/ai` interface.
- You need AWS-native auth (IAM roles, SSO, env credentials) rather than a single API key.
- You want one request/response shape across model families (the Converse API handles this).

## Install / import

```bash
npm install @aeye/aws
```

The AWS SDK v3 clients (`@aws-sdk/client-bedrock`, `@aws-sdk/client-bedrock-runtime`) ship as dependencies — no separate peer install.

```typescript
import {
  AWSBedrockProvider,
  type AWSBedrockConfig,
  // errors
  AWSError,
  AWSAuthError,
  AWSRateLimitError,
  AWSQuotaError,
  AWSContextWindowError,
  // model family typing
  type BedrockModelFamily,
  type ModelFamilyConfig,
} from '@aeye/aws';
```

The provider's registry name is `aws-bedrock`.

## Register with an `@aeye/ai` instance

```typescript
import { AI } from '@aeye/ai';
import { AWSBedrockProvider } from '@aeye/aws';

const aws = new AWSBedrockProvider({
  region: 'us-east-1', // optional; falls back to AWS_REGION env, then 'us-east-1'
});

const ai = AI.with()
  .providers({ aws })
  .create({ /* ... */ });

// Chat with Claude on Bedrock (model id selected via metadata)
const response = await ai.chat.get(
  { messages: [{ role: 'user', content: 'Hello' }] },
  { metadata: { model: 'anthropic.claude-3-5-sonnet-20241022-v2:0' } }
);
```

Direct (no facade):

```typescript
const executor = aws.createExecutor();
await executor(
  { messages: [{ role: 'user', content: 'Hi' }] },
  {},
  { model: 'anthropic.claude-3-sonnet-20240229-v1:0' }
);
```

## Authentication / credentials

The provider builds AWS SDK clients and relies on the **default AWS credential chain**. Explicit credentials are only applied when both `accessKeyId` **and** `secretAccessKey` are present in config; otherwise the SDK resolves credentials automatically:

1. Explicit `config.credentials` (requires both access key + secret key).
2. Environment variables `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (+ optional `AWS_SESSION_TOKEN`).
3. Shared credentials file `~/.aws/credentials`.
4. IAM roles (EC2 / ECS / Lambda).
5. SSO (`aws sso login`).

Region resolution: `config.region` → `process.env.AWS_REGION` → `'us-east-1'`.

```typescript
// Explicit (temporary) credentials
const aws = new AWSBedrockProvider({
  region: 'us-west-2',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
    sessionToken: process.env.AWS_SESSION_TOKEN, // optional
  },
});
```

### Bedrock API key

A Bedrock API key (short- or long-term) replaces the key pair: set `apiKey` and the clients send it as
`Authorization: Bearer <key>` (the SDK's `httpBearerAuth` scheme) instead of signing. It wins over `credentials`.

```typescript
const aws = new AWSBedrockProvider({ region: 'us-east-1', apiKey: process.env.AWS_BEARER_TOKEN_BEDROCK! });
```

## Configuration (`AWSBedrockConfig`)

| Field | Type | Notes |
|-------|------|-------|
| `region` | `string` | AWS region; defaults to `AWS_REGION` then `us-east-1` |
| `credentials` | `{ accessKeyId?, secretAccessKey?, sessionToken? }` | Only used when access key + secret are both set |
| `apiKey` | `string` | Bedrock API key, sent as a bearer token; wins over `credentials` |
| `requestHandler` | `BedrockClientConfig['requestHandler']` | HTTP handler for both clients (a proxy, or a fake in tests) |
| `modelPrefix` | `string` | Inference profile prefix prepended to every model id (`'us.'`, `'eu.'`, `'apac.'`, `'global.'`); without one, profile-only models use the region's profile automatically |
| `latency` | `'standard' | 'optimized'` | Converse `performanceConfig.latency`, for models that offer latency-optimized inference |
| `guardrail` | `GuardrailStreamConfiguration` | Guardrail on every chat request (`guardrailIdentifier`, `guardrailVersion`, `trace`; `streamProcessingMode` applies to streams) |
| `modelFamilies` | `Record<string, ModelFamilyConfig>` | Per-family enable/disable and model-id mapping |
| `defaultModels` | `{ chat?, imageGenerate?, embedding? }` | Fallback model per capability |
| `hooks` | `AWSBedrockHooks` | `chat` / `imageGenerate` / `embed` with `beforeRequest` / `afterRequest` |
| `privacy` | `ProviderPrivacy` | Zero data retention: `requireZDR` (every call requires it), `zdrAccount` (the account's or project's data retention mode in this Region is `none`) |

Hooks receive the AWS SDK command object (e.g. `ConverseCommand`, `InvokeModelCommand`), so you can inspect/log the exact request.

## Cross-region inference

```typescript
const aws = new AWSBedrockProvider({ region: 'us-east-1', modelPrefix: 'us.' });
// model 'anthropic.claude-...' is sent as 'us.anthropic.claude-...'
```

Without a prefix, a model the registry marks `metadata.inRegion: false` is called by its inference profile for the client region's geography (`us.`, `eu.`, `apac.`), most local first (`jp.`/`au.`/`in.` before `apac.`), or `global.`. When Bedrock answers "on-demand throughput isn't supported" for a plain id, the request is retried by profile and that model is called by profile from then on.

The registry's `inRegion` holds for the region it was gathered in. After `listModels()` or `discoverModels()`, calls send what the client region's listings say (ListFoundationModels + ListInferenceProfiles), with no retry:

- `listModels()`: the models the region can call by base id (profile-only ones included, provisioned-only ones left out), `metadata.inRegion` (on demand) and `metadata.inferenceIds` (its profiles there). Without `bedrock:ListInferenceProfiles`, the foundation model listing alone.
- `discoverModels({ registry?, signal? })` → `{ models, aliases }`: each model by **the id to send** (base id on demand, else the region's geography profile, else global), matched with `registry` (e.g. `awsModels`) by id or by id without a variant suffix (`:128k`); `metadata` has `modelId`, `onDemand`, `profiles`, `registryId`. `aliases` maps base and registry ids to the id sent.

## Supported capabilities

| Capability | Implementation | Models |
|-----------|----------------|--------|
| Chat (+ streaming) | `ConverseCommand` / `ConverseStreamCommand` | Anthropic Claude, Amazon Nova, gpt-oss, open-weight models (DeepSeek, Qwen, ...), Meta Llama, Mistral, Cohere, etc. |
| Tools / function calling | Converse `toolConfig` (`auto` / `any` / `tool`; `{ allowed }` sends only the allowed tools; strict tools set `strict: true`) | Claude and other tool-capable families |
| Content | `image`, `document` (pdf, csv, doc(x), xls(x), html, txt, md), `video`, `audio` blocks; `s3://` URIs go as S3 locations, other URLs are downloaded | Per model |
| Reasoning | Claude 4.6+ adaptive `thinking` + `outputConfig.effort`; earlier Claude `budget_tokens`; Nova 2 `reasoningConfig`; others `reasoning_effort`. Returned as `bedrock-converse-v1` details marked `provider: 'aws-bedrock'` and replayed (signed/redacted only) on later turns | Claude 3.7+, Nova 2, gpt-oss, ... |
| Structured output | `outputConfig.textFormat` JSON schema when the schema fits Anthropic's strict subset; otherwise the schema goes in the prompt | Claude 4.5+ |
| Prompt caching | `cacheBreakpoint` → `cachePoint`; usage `cached` / `cacheWrite`. Left out for models whose registry pricing has no cache reads | Claude, Nova |
| Other request fields | `serviceTier` (`fast` → `priority`, `scale` → `reserved`), `metadata` → `requestMetadata`, `extra` → `additionalModelRequestFields` | All Converse models |
| Image generation | `InvokeModelCommand` | Stability AI (SDXL / SD3) |
| Transcription (+ streaming) | A Converse chat call with the audio and a fixed instruction, plus `language` and `prompt`; plain text only (no segments); reports to the `chat` hooks; a cut-off transcript throws | Models with `hearing` + `transcribeStream`: Mistral Voxtral |
| Live transcription (`transcribeLive`) | `InvokeModelWithBidirectionalStream`: PCM in while recorded (resampled to 16 kHz unless 8/16/24), the speaker's words out after each pause; Sonic's own answers are dropped but billed; 8 minutes at most; no API key auth; `extra.session` merges over `sessionStart` | Models with `hearing` + `transcribeLive`: Amazon Nova Sonic |
| Embeddings | `InvokeModelCommand`, one call per input (Cohere: per 96 texts, per image) | Titan Text; images on Titan Multimodal, Nova Multimodal, Cohere Embed v3/v4 (`imageEmbedding` + `crossModalEmbedding`) |

There is **no** speech synthesis in this provider.

Strict-schema families supported: `openai`, `anthropic`, `google`. The dialect is the model's data (`ModelInfo.schema`; `@aeye/models` gives Claude `{ base: 'anthropic' }`), else `AWS_SCHEMA_DEFAULTS` (`{ base: 'lenient' }`); strict mode engages only when the model declares `toolsStrict` / `structured`, otherwise it silently degrades to lenient schemas under a shared `SchemaBudget` (which respects Anthropic-style per-request limits). Converse takes no structured output without strict, so the provider plans with `nonStrictOutput: false`: a non-strict output schema goes in the prompt.

### Where per-model behaviour lives

Nothing is read from the model id. `listModels` reports what ListFoundationModels states (modalities, streaming, lifecycle); everything else is `ModelInfo` data, which `@aeye/models` fills from Bedrock's model cards and `overrides/aws.ts`:

- `providerOptions.aws` (`AWSModelOptions`): `reasoning` (`claude-adaptive` | `claude-budget` | `nova` | `effort` | `none`), `thinkingOff` (Claude takes `thinking: disabled`), `forcedToolChoice`, `samplingTogether` (takes `temperature` and `topP` in one request; Claude after Sonnet 4 doesn't and is sent the temperature), and `embedding` (`titan-text` | `titan-multimodal` | `nova-multimodal` | `cohere`). Without data: `AWS_MODEL_DEFAULTS` (reasoning as `reasoning_effort` only when the model lists `reasoningEfforts`, else none; `thinkingOff`, `forcedToolChoice` and `samplingTogether` true; Titan Text embeddings);
- `reasoningEfforts`: efforts are clamped to them (Claude 4.6's list has no `xhigh`);
- `supportedParameters`: settings a model doesn't list are never sent (every chat model in `awsModels` has them: Claude 4.7+/5.x and Kimi K3 take no `temperature`/`topP`, GPT-5.4+ no `stop` either). Without this data, a ValidationException that says the model doesn't support `temperature`, `topP`, stop sequences or the service tier is retried without that setting, and the first three are then left out of the model's later calls (the service tier is tried again each time);
- `schema` and capabilities: as above.

Override per model with the AI config's `modelOverrides`, e.g. `{ modelId: 'my.custom-claude', overrides: { providerOptions: { aws: { reasoning: 'claude-adaptive' } }, schema: { base: 'anthropic' } } }`.

## Usage examples

```typescript
// Streaming chat
for await (const chunk of ai.chat.stream(
  { messages: [{ role: 'user', content: 'Write a haiku' }] },
  { metadata: { model: 'anthropic.claude-3-5-sonnet-20241022-v2:0' } }
)) {
  process.stdout.write(chunk.content ?? '');
}

// Image generation (Stability AI)
const image = await ai.image.generate.get(
  { prompt: 'A mountain landscape', size: '1024x1024' },
  { metadata: { model: 'stability.stable-diffusion-xl-v1' } }
);

// Embeddings (Titan)
const embeddings = await ai.embed.get(
  { texts: ['Hello world'] },
  { metadata: { model: 'amazon.titan-embed-text-v1' } }
);

// Text and image embeddings in one space (Nova Multimodal; extra merges into singleEmbeddingParams)
const mixed = await ai.embed.get(
  { inputs: ['a red bike', { image: pngBytes }], dimensions: 1024 },
  { metadata: { model: 'amazon.nova-2-multimodal-embeddings-v1:0' } }
);
```

## Error types

```typescript
import {
  AWSError,            // base
  AWSAuthError,        // UnrecognizedClientException / InvalidSignatureException / AccessDeniedException / ExpiredTokenException
  AWSRateLimitError,   // ThrottlingException / TooManyRequestsException / ServiceUnavailableException
  AWSQuotaError,       // ServiceQuotaExceededException
  AWSContextWindowError, // "context length", "token limit", "too long" (Claude), "Input Tokens Exceeded" (Nova)
} from '@aeye/aws';
```

## Gotchas

- **Claude thinking and forced tools don't mix.** A turn that forces a tool is sent with thinking disabled. Claude that always thinks (`thinkingOff: false` in its data: Opus 5.5, Sonnet 5.5, Fable) is never sent `disabled`, and a model that rejects a forced tool choice (`forcedToolChoice: false`) is offered only the forced tools with an automatic choice.
- Efforts are clamped to the model's `reasoningEfforts` (Claude 4.6 gets `high` for `xhigh`); Claude thinking clears `temperature`/`topP`, and Nova's `high` effort clears `maxTokens`.
- **Embeddings make one InvokeModel call per input** (Cohere batches up to 96 texts, and one image per call); `embed` hooks run around each call. `extra` merges into every body (Nova: into `singleEmbeddingParams`, e.g. `embeddingPurpose`; Cohere: e.g. `input_type: 'search_query'`, though images always go as `image`). Titan Text refuses images with `ImageEmbeddingError`. Cohere and Nova report no token counts, so usage falls back to the estimate.
- **Embedding `task`** (`'query' | 'document'`) puts the model's prefixes (`ModelInfo.embedding.prefixes`) before each text; how a model embeds comes from `providerOptions.aws.embedding`.
- **Zero data retention**: Bedrock keeps nothing when the account's (or project's) data retention mode in the Region is `none`; say so with `privacy: { zdrAccount: true }`. Without it, a call that requires ZDR (`metadata.zdr`, `privacy.requireZDR`) is refused with `ZDRError`; Claude Fable and Mythos need retention for review and are refused. Keep model invocation logging off (it writes prompts to your S3 or CloudWatch). `zdrStatus()` checks both with Bedrock: `{ held, logging, retentionMode?, reason? }`; logging that delivers data or a mode other than `none` → not held; `inherit` or unreadable → falls back to `privacy.zdrAccount`. Feed `held` to `privacy.zdrAccount`.
- **Model is always required** (no implicit default unless you set `defaultModels`); missing model throws `AWSError`.
- Consecutive same-role messages are merged automatically (Converse requirement); an empty conversation gets a synthetic user message (`Perform the requested operation.`).
- Image generation/embeddings use fixed defaults in the Stability payload (`cfg_scale: 7`, `steps: 30`); only `prompt`, `size`, and `seed` flow through.
- Model access must be enabled in your AWS account/region (some families, e.g. Anthropic, require a use-case submission in the Bedrock console).
