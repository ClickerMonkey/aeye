# @aeye/aws - AWS Bedrock Provider

AWS Bedrock integration for the [@aeye](https://github.com/ClickerMonkey/aeye) framework, providing seamless access to Claude, Llama, Mistral, Cohere, Stability AI, and Amazon Titan models.

## Features

- 🤖 **Multi-Model Support** - Access to all AWS Bedrock foundation models
- 🔐 **Automatic Authentication** - Uses AWS SDK credential chain for seamless authentication
- 🌊 **Streaming** - Full streaming support for real-time responses
- 🧠 **Reasoning** - Claude adaptive and budgeted thinking, Nova and gpt-oss reasoning, with reasoning blocks replayed across turns
- 📐 **Structured Output** - Converse JSON-schema output and strict tools
- 💾 **Prompt Caching** - Cache points from `cacheBreakpoint`, with cache read/write usage
- 📄 **Documents, Images, Video** - Bytes or S3 locations
- 🎨 **Image Generation** - Stability AI models for image creation
- 📊 **Embeddings** - Titan Text, Titan Multimodal, Nova Multimodal and Cohere Embed; texts and images (`inputs`)
- 🔧 **Type-Safe** - Full TypeScript support with type inference
- ⚡ **Regional Flexibility** - Deploy across any AWS region with Bedrock

## Supported Models

### Chat Models
- **Anthropic Claude** - Claude 3.x through 5.x
- **Amazon Nova** - Nova and Nova 2
- **OpenAI** - gpt-oss
- **Open-weight models** - DeepSeek, Qwen, Kimi, MiniMax, and more
- **Meta Llama** - Llama 2, Llama 3, Llama 3.1, Llama 3.2
- **Mistral AI** - Mistral 7B, Mixtral 8x7B, Mistral Large
- **Cohere** - Command, Command Light, Command R, Command R+
- **AI21 Labs** - Jurassic-2 models

### Image Models
- **Stability AI** - Stable Diffusion XL, Stable Diffusion 3

### Embedding Models
- **Amazon Titan** - Titan Text Embeddings v1 and v2

## Installation

```bash
npm install @aeye/aws @aeye/ai @aeye/core
```

## Prerequisites

### AWS Credentials

The provider uses the AWS SDK v3 credential chain to automatically discover credentials:

1. **Environment variables** - `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`
2. **Shared credentials file** - `~/.aws/credentials`
3. **IAM roles** - When running on EC2, ECS, Lambda, etc.

### AWS Bedrock Access

Ensure you have:
1. Access to AWS Bedrock in your target region
2. Permissions to invoke foundation models
3. Model access enabled in the AWS Bedrock console

## Quick Start

### Basic Chat Completion

```typescript
import { AI } from '@aeye/ai';
import { AWSBedrockProvider } from '@aeye/aws';

// Create provider (credentials picked up automatically)
const aws = new AWSBedrockProvider({
  region: 'us-east-1',
});

// Create AI instance
const ai = AI.with()
  .providers({ aws })
  .create();

// Chat with Claude
const response = await ai.chat.get({
  messages: [
    { role: 'user', content: 'What is AWS Bedrock?' }
  ],
}, {
  metadata: { model: 'anthropic.claude-3-sonnet-20240229-v1:0' },
});

console.log(response.content);
```

### Streaming Responses

```typescript
// Stream responses in real-time
for await (const chunk of ai.chat.stream({
  messages: [
    { role: 'user', content: 'Write a poem about AI' }
  ],
}, {
  metadata: { model: 'anthropic.claude-3-haiku-20240307-v1:0' },
})) {
  if (chunk.content) {
    process.stdout.write(chunk.content);
  }
}
```

### Image Generation

```typescript
import { AWSBedrockProvider } from '@aeye/aws';

const aws = new AWSBedrockProvider({
  region: 'us-east-1',
  defaultModels: {
    imageGenerate: 'stability.stable-diffusion-xl-v1',
  },
});

const ai = AI.with()
  .providers({ aws })
  .create();

const result = await ai.image.generate.get({
  prompt: 'A serene mountain landscape at sunset',
  size: '1024x1024',
});

console.log('Image URL:', result.images[0].url);
```

### Transcription

> New in 0.17.0, written from AWS's docs and not yet tried on a real account: please report what you find.

Bedrock has no transcription API, so `ai.transcribe` asks a chat model that hears audio (Mistral's Voxtral) for the words, through Converse:

```typescript
const ai = AI.with()
  .providers({ aws: new AWSBedrockProvider({ region: 'us-east-1', privacy: { requireZDR: true, zdrAccount: true } }) })
  .create({ models: awsModels });

const { text, usage } = await ai.transcribe.get({
  audio: fs.readFileSync('memo.mp3'),
  model: 'mistral.voxtral-mini-3b-2507', // or leave it out to have one picked
  language: 'en',                        // optional
  prompt: 'Names: Ann, Voxtral',         // optional context
});
```

`ai.transcribe.stream` streams the text as it is written. For speech while it is spoken, `ai.transcribe.live` sends the audio to Amazon's Nova Sonic as it is recorded, and its words come after each pause:

```typescript
for await (const chunk of ai.transcribe.live.stream({ audio: { chunks: microphone, sampleRate: 16000 } })) {
  if (chunk.delta) process.stdout.write(chunk.delta);
}
```

- **Which model**: the data in `@aeye/models` decides. A model with `hearing` transcribes; `transcribeLive` says it hears live audio and `transcribeStream` that it takes recordings. Name Voxtral for `live` and it gets the whole clip once the speaker stops.
- **Nova Sonic** is made to talk, so it also answers each turn. It is told to say only "ok" and the answer is dropped, but its tokens are in the usage. The last chunk comes 2 to 5 seconds after the audio ends, once no more words do. Bedrock closes a connection after 8 minutes, which is an error here, and takes no API key for it: use access keys or a role.

For a recording, the answer is plain text: Converse gives no timing, so there are no segments, and `responseFormat` changes nothing. Zero data retention is checked as for chat. A transcript cut off at the model's output limit is an error, never a partial answer: send long recordings in pieces. The calls report to the `chat` hooks, and `defaultModels.transcription` sets a default.

### Text Embeddings

```typescript
const aws = new AWSBedrockProvider({
  region: 'us-east-1',
  defaultModels: {
    embedding: 'amazon.titan-embed-text-v1',
  },
});

const ai = AI.with()
  .providers({ aws })
  .create();

const embeddings = await ai.embed.get({
  texts: ['AWS Bedrock is a fully managed service'],
  task: 'document', // applies the model's task prefixes (ModelInfo.embedding.prefixes), if it has any
}, {
  metadata: { model: 'amazon.titan-embed-text-v1' },
});

console.log('Embedding dimensions:', embeddings.embeddings[0].embedding.length);
```

## Configuration

### Provider Configuration

```typescript
import { AWSBedrockProvider, type AWSBedrockConfig } from '@aeye/aws';

const config: AWSBedrockConfig = {
  // AWS region (defaults to AWS_REGION env var or 'us-east-1')
  region: 'us-west-2',
  
  // Optional: Explicit credentials (if not using default chain)
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
    sessionToken: process.env.AWS_SESSION_TOKEN, // Optional
  },

  // Optional: Bedrock API key (sent as a bearer token; wins over credentials)
  // apiKey: process.env.AWS_BEARER_TOKEN_BEDROCK,

  // Optional: zero data retention (the account's data retention mode in this Region is `none`)
  privacy: { zdrAccount: true },
  
  // Optional: Inference profile prefix. Without one, models served only
  // through inference profiles use the region's geography (or global) profile
  modelPrefix: 'us.',

  // Optional: Latency-optimized inference, where the model offers it
  latency: 'optimized',

  // Optional: Guardrail applied to every chat request
  guardrail: { guardrailIdentifier: 'gr-abc123', guardrailVersion: '1' },

  // Optional: Default models for different capabilities
  defaultModels: {
    chat: 'anthropic.claude-3-sonnet-20240229-v1:0',
    imageGenerate: 'stability.stable-diffusion-xl-v1',
    embedding: 'amazon.titan-embed-text-v2:0',
  },
};

const provider = new AWSBedrockProvider(config);
```

### Using with Multiple Providers

```typescript
import { AI } from '@aeye/ai';
import { AWSBedrockProvider } from '@aeye/aws';
import { OpenAIProvider } from '@aeye/openai';

const aws = new AWSBedrockProvider({ region: 'us-east-1' });
const openai = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! });

const ai = AI.with()
  .providers({ aws, openai })
  .create({
    // Automatic model selection across all providers
    defaultMetadata: {
      required: ['chat', 'streaming'],
      weights: {
        cost: 0.5,
        speed: 0.3,
        accuracy: 0.2,
      },
    },
  });

// AI instance will automatically select the best model across AWS and OpenAI
const response = await ai.chat.get({
  messages: [
    { role: 'user', content: 'Hello!' }
  ],
});
```

## Model IDs

### Anthropic Claude Models

```typescript
// Claude 3.5
'anthropic.claude-3-5-sonnet-20240620-v1:0'
'anthropic.claude-3-5-sonnet-20241022-v2:0'

// Claude 3
'anthropic.claude-3-opus-20240229-v1:0'
'anthropic.claude-3-sonnet-20240229-v1:0'
'anthropic.claude-3-haiku-20240307-v1:0'

// Claude 2.x
'anthropic.claude-v2:1'
'anthropic.claude-v2'
'anthropic.claude-instant-v1'
```

### Meta Llama Models

```typescript
'meta.llama3-2-1b-instruct-v1:0'
'meta.llama3-2-3b-instruct-v1:0'
'meta.llama3-2-11b-instruct-v1:0'
'meta.llama3-2-90b-instruct-v1:0'
'meta.llama3-1-8b-instruct-v1:0'
'meta.llama3-1-70b-instruct-v1:0'
'meta.llama3-1-405b-instruct-v1:0'
'meta.llama3-8b-instruct-v1:0'
'meta.llama3-70b-instruct-v1:0'
'meta.llama2-13b-chat-v1'
'meta.llama2-70b-chat-v1'
```

### Mistral AI Models

```typescript
'mistral.mistral-7b-instruct-v0:2'
'mistral.mixtral-8x7b-instruct-v0:1'
'mistral.mistral-large-2402-v1:0'
'mistral.mistral-large-2407-v1:0'
```

### Cohere Models

```typescript
'cohere.command-text-v14'
'cohere.command-light-text-v14'
'cohere.command-r-v1:0'
'cohere.command-r-plus-v1:0'
```

### Stability AI Models

```typescript
'stability.stable-diffusion-xl-v1'
'stability.sd3-large-v1:0'
```

### Amazon Titan Models

```typescript
// Embeddings
'amazon.titan-embed-text-v1'
'amazon.titan-embed-text-v2:0'

// Image Generation
'amazon.titan-image-generator-v1'
'amazon.titan-image-generator-v2:0'
```

## Advanced Features

### Vision with Claude 3

```typescript
const response = await ai.chat.get({
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', content: 'What do you see in this image?' },
        { type: 'image', content: 'https://example.com/image.jpg' },
      ],
    },
  ],
}, {
  metadata: { model: 'anthropic.claude-3-sonnet-20240229-v1:0' },
});
```

### Documents, Video, and S3

```typescript
const response = await ai.chat.get({
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', content: 'Summarize the report and the clip.' },
        { type: 'file', content: 's3://my-bucket/q3-report.pdf', name: 'Q3 report.pdf' },
        { type: 'video', content: 's3://my-bucket/clip.mp4' },
      ],
    },
  ],
}, {
  metadata: { model: 'amazon.nova-pro-v1:0' },
});
```

`s3://` URIs are sent as S3 locations; other content is sent as bytes. The
format comes from `format`, the MIME type, or the file extension.

### Reasoning

```typescript
const response = await ai.chat.get({
  messages: [
    { role: 'user', content: 'Prove that there are infinitely many primes.' },
  ],
  reason: { effort: 'high' },
}, {
  metadata: { model: 'anthropic.claude-opus-4-7' },
});

console.log(response.reasoning?.content);
```

Claude 4.6+ thinks adaptively (`thinking.type: 'adaptive'` with
`outputConfig.effort`), earlier Claude takes a thinking budget, Nova 2 takes
`reasoningConfig`, and gpt-oss takes `reasoning_effort`. Reasoning blocks keep
their signatures and redacted content, and are sent back with the assistant
message on later turns, as Claude requires while it uses tools. Reasoning is
marked `provider: 'aws-bedrock'`, so OpenAI and OpenRouter don't replay it.

- Efforts are clamped to what the model accepts (Claude 4.6 gets `high` for `xhigh`).
- Claude can't think on a turn that forces a tool, so that turn is sent with
  thinking disabled.
- Claude that always thinks (Opus 5.5, Sonnet 5.5, Fable) rejects both thinking
  disabled and a forced tool choice: it is never sent `disabled`, and a forced
  turn offers it only the forced tools with an automatic choice.

### Structured Output

On Claude 4.5 and later, a tool or response schema goes strict (`strict: true`,
or `outputConfig.textFormat`) when it fits Anthropic's strict subset and
limits. Recursive schemas, open values and tuples, and requests past 24
optional or 16 union-typed parameters go non-strict instead, and a response
schema then goes in the prompt.

### Prompt Caching

```typescript
const response = await ai.chat.get({
  messages: [
    { role: 'system', content: [{ type: 'text', content: longInstructions, cacheBreakpoint: true }] },
    { role: 'user', content: 'First question' },
  ],
}, {
  metadata: { model: 'anthropic.claude-sonnet-4-5-20250929-v1:0' },
});

console.log(response.usage?.text?.cached, response.usage?.text?.cacheWrite);
```

Models without prompt caching (gpt-oss, Llama, DeepSeek, Nemotron, ...) reject
cache points, so they're left out for models whose registry pricing has no
cache reads.

### Custom Request Parameters

```typescript
const response = await ai.chat.get({
  messages: [
    { role: 'user', content: 'Hello!' }
  ],
  temperature: 0.7,
  maxTokens: 2048,
  topP: 0.9,
  stop: ['Human:', 'Assistant:'],
  serviceTier: 'flex',            // Converse serviceTier (fast → priority)
  metadata: { team: 'search' },   // Converse requestMetadata
  extra: { top_k: 50 },           // additionalModelRequestFields
}, {
  metadata: { model: 'anthropic.claude-3-haiku-20240307-v1:0' },
});
```

Bedrock refuses a request that sets something its model doesn't take (Claude 5.x and `temperature`,
GPT-5.4 and later and `stop`). Such settings are left out: by the model's `supportedParameters` in
`@aeye/models`, and for a model called without that data, by asking again without `temperature`, `topP`,
stop sequences or the service tier when Bedrock's error says the model doesn't support it.

### Multi-Region Setup

```typescript
// Primary region
const awsEast = new AWSBedrockProvider({
  region: 'us-east-1',
});

// Fallback region
const awsWest = new AWSBedrockProvider({
  region: 'us-west-2',
});

const ai = AI.with()
  .providers({ awsEast, awsWest })
  .create();
```

### Inference Profiles

Without a `modelPrefix`, a model the registry marks as served only through
inference profiles is called by the profile for the region's geography, most
local first (`jp.` then `apac.` in Tokyo; `au.` in Sydney and Melbourne;
`in.` in Mumbai and Hyderabad; `us.`, `eu.` ...), or its `global.` profile.
When Bedrock answers that a model's "on-demand throughput isn't supported" in
this region, the request is sent again by profile, and that model is called by
profile from then on.

The registry's `inRegion` holds for the region it was gathered in. Once
`listModels()` or `discoverModels()` has run, calls send what the client
region's own listings say instead, with no retry.

### Discovering the models a region can call

`discoverModels` reads ListFoundationModels and ListInferenceProfiles
(system-defined, active) for the client region and returns each model the
account can call there by **the id to send** (the base id on demand, else the
region's own geography profile, else global), cross-referenced with a registry
by id, or by id without a variant suffix such as `:128k`. Use it to fill a
model picker or validate settings.

```typescript
import { awsModels } from '@aeye/models';

const { models, aliases } = await aws.discoverModels({ registry: awsModels });
models.map(m => m.id);                  // ['us.amazon.nova-micro-v1:0', 'amazon.titan-text-express-v1', ...]
models[0].metadata;                      // { modelId, onDemand, profiles, registryId, inRegion: true, inferenceIds }
aliases.get('amazon.nova-micro-v1:0');   // 'us.amazon.nova-micro-v1:0'
```

It needs `bedrock:ListFoundationModels` and `bedrock:ListInferenceProfiles`.
`listModels()` lists the same models by their base ids (so the registry merges
them), with `metadata.inRegion` and `metadata.inferenceIds` as the region says,
and models served there only through a profile included; without permission to
list profiles it returns the foundation model listing alone.

## Error Handling

```typescript
import {
  AWSError,
  AWSAuthError,
  AWSRateLimitError,
  AWSQuotaError,
  AWSContextWindowError,
} from '@aeye/aws';

try {
  const response = await ai.chat.get({
    messages: [
      { role: 'user', content: 'Hello!' }
    ],
  });
} catch (error) {
  if (error instanceof AWSAuthError) {
    console.error('Authentication failed. Check your AWS credentials.');
  } else if (error instanceof AWSRateLimitError) {
    console.error('Rate limit exceeded. Retry after:', error.retryAfter);
  } else if (error instanceof AWSQuotaError) {
    console.error('AWS quota exceeded. Request quota increase.');
  } else if (error instanceof AWSContextWindowError) {
    console.error('Input too long for model context window.');
  } else if (error instanceof AWSError) {
    console.error('AWS Bedrock error:', error.message);
  }
}
```

`AccessDeniedException` (including a model the account can't use) throws
`AWSAuthError`; `ServiceUnavailableException` throws `AWSRateLimitError`; Claude's
"prompt is too long" and Nova's "Input Tokens Exceeded" throw `AWSContextWindowError`.

## Health Check

```typescript
const isHealthy = await aws.checkHealth();
console.log('AWS Bedrock is accessible:', isHealthy);
```

## List Available Models

The models the client region can call, by base id (see
[Discovering the models a region can call](#discovering-the-models-a-region-can-call)):

```typescript
const models = await aws.listModels();
console.log('Available models:', models.map(m => m.id));

// Filter by capability
const chatModels = models.filter(m => m.capabilities.has('chat'));
const imageModels = models.filter(m => m.capabilities.has('image'));
const embeddingModels = models.filter(m => m.capabilities.has('embedding'));
```

## Best Practices

1. **Use IAM Roles** - When running on AWS infrastructure (EC2, ECS, Lambda), use IAM roles instead of hardcoded credentials
2. **Region Selection** - Choose regions close to your users for lower latency
3. **Model Selection** - Use smaller models (Haiku, 7B) for faster, cheaper responses when appropriate
4. **Streaming** - Enable streaming for better user experience with long responses
5. **Error Handling** - Implement proper error handling and retry logic for production use
6. **Cost Management** - Monitor usage through AWS Cost Explorer and set up billing alerts

## Environment Variables

```bash
# AWS credentials (if not using IAM roles)
AWS_ACCESS_KEY_ID=your_access_key
AWS_SECRET_ACCESS_KEY=your_secret_key
AWS_SESSION_TOKEN=your_session_token  # Optional

# AWS region
AWS_REGION=us-east-1
```

## Links

- [AWS Bedrock Documentation](https://docs.aws.amazon.com/bedrock/)
- [Model IDs Reference](https://docs.aws.amazon.com/bedrock/latest/userguide/model-ids.html)
- [@aeye Framework](https://github.com/ClickerMonkey/aeye)
- [AWS SDK for JavaScript](https://docs.aws.amazon.com/sdk-for-javascript/v3/)

## License

GPL-3.0 - See [LICENSE](../../LICENSE) file for details.

## Contributing

Issues and pull requests are welcome! See the [main repository](https://github.com/ClickerMonkey/aeye) for contribution guidelines.

## Zero data retention

Bedrock keeps nothing when the account's (or project's) data retention mode in the Region is `none`. Say so with `privacy: { zdrAccount: true }`; without it, a call that requires zero data retention (`metadata.zdr`, `privacy.requireZDR`) is refused with `ZDRError`. Claude Fable and Mythos need retention for review and are refused. Keep model invocation logging off.

`zdrStatus()` asks Bedrock whether it holds: model invocation logging that delivers any data (CloudWatch or S3) means no; the account's data retention mode `none` means yes, any other mode no, and `inherit` or an unreadable mode falls back to `privacy.zdrAccount`. It needs `bedrock:GetModelInvocationLoggingConfiguration` and `bedrock:GetAccountDataRetention`.

```typescript
const status = await aws.zdrStatus(); // { held, logging: 'on' | 'off' | 'unknown', retentionMode?, reason? }
const provider = new AWSBedrockProvider({ region, privacy: { requireZDR: true, zdrAccount: status.held } });
```
