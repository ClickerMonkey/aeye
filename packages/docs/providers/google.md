# Google Gemini Provider

The Google provider calls the Gemini API (and Vertex AI) through the official `@google/genai` SDK: chat with tools, structured output, thinking and multimodal input; Google Search grounding, URL context and code execution; image generation and editing; speech; transcription; embeddings; decisions; batches; token counting and context caching.

## Installation

```bash
npm install @aeye/google
```

## Configuration

```typescript
import { AI } from '@aeye/ai';
import { GoogleProvider } from '@aeye/google';
import { googleModels } from '@aeye/models';
import { HarmBlockThreshold, HarmCategory } from '@google/genai';

const google = new GoogleProvider({
  apiKey: process.env.GEMINI_API_KEY,   // or GOOGLE_API_KEY, read when left out
  modelInfo: googleModels,              // what the provider reads per model; merged into listModels
  safetySettings: [{ category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH }],
  retry: { maxRetries: 3 },
});

const ai = AI.with().providers({ google }).create({ models: googleModels });
```

Vertex AI uses Application Default Credentials:

```typescript
const google = new GoogleProvider({ vertexai: true, project: 'my-project', location: 'global' });
```

## Chat, tools and structured output

```typescript
import { a } from '@aeye/schema';

const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'Weather in Paris?' }],
  tools: [{ name: 'get_weather', description: 'Weather in a city', parameters: a.object({ city: a.string() }).bind() }],
}, { metadata: { model: 'gemini-3.8-flash' } });
```

Schemas are rendered by `@aeye/schema`'s Google profiles for the model: function declarations go as `parametersJsonSchema` and output schemas as `responseJsonSchema`, in Gemini's JSON Schema dialect. Strict tools are enforced with the `VALIDATED` calling mode. Gemini 2.5 can't combine function calling with a response schema, so there the schema goes in the prompt.

## Thinking

`reason.effort` becomes a `thinkingLevel` on Gemini 3 and 4, clamped to the levels each model accepts (Gemini 4 Neon and Hydrogen go up to `xhigh`; Gemini 3.8 Flash and Gemini 4 have no `minimal`). Gemini 2.5 takes `thinkingBudget`, from `reason.maxTokens` or the effort. Thought summaries come back as `response.reasoning`, and thought signatures are replayed on later turns (Gemini 3 requires them on function calls).

## Hosted tools

| `hostedTools` | Gemini |
| --- | --- |
| `web_search` | Grounding with Google Search, with citations |
| `web_fetch` | URL context |
| `code_interpreter` | Code execution |
| `file_search` | File Search stores |
| `mcp` | Remote MCP servers |

## Media

```typescript
// Image generation with a Gemini image model
const images = await ai.image.generate.get({ prompt: 'A lighthouse at dusk', size: '1920x1080' }, { metadata: { model: 'gemini-nano-banana-2.1' } });

// Speech (WAV or PCM)
const speech = await ai.speech.get({ text: 'Hello!', voice: 'Kore', instructions: 'cheerful' }, { metadata: { model: 'gemini-3.8-flash-tts' } });

// Transcription with diarization
const transcript = await ai.transcribe.get({ audio, responseFormat: 'diarized_json' }, { metadata: { model: 'gemini-3.5-transcribe' } });

// Embeddings: text and images in one space; `task` picks the task type or prefix
const vectors = await ai.embed.get({ inputs: ['a red square', { image: png }], dimensions: 768, task: 'document' }, { metadata: { model: 'gemini-embedding-2' } });
```

## Caching and token counting

Gemini caches repeated prompt prefixes implicitly. With `explicitCaching: true` the provider also caches the prefix a `cacheBreakpoint` ends as a `cachedContents` entry and reuses it while it lives (Gemini 2.5 and 3; Gemini 4 caches implicitly only). `google.countTokens(request)` counts a request's prompt for free.

## Parameters per model

Each model's `supportedParameters` (from `@aeye/models`) says what it takes, and neither the ai layer nor the provider sends the rest; what only Google reads (thinking style and levels, explicit caching, image sizes, voices, the Gemini 3 request features) is the model's `providerOptions.google`. Nothing is decided from the model id: the data lives in `@aeye/models` (`scraped/google.json` merged with `overrides/google.ts`), and a model without data gets the conservative `defaultGoogleModel`. Override a model's data per model with `modelOverrides` (`{ providerOptions: { google: { … } } }`). Gemini 3.5 Flash-Lite, 3.6 Flash and later, and Gemini 4 ignore `temperature`, `topP` and `topK`; Gemini 3 models refuse presence and frequency penalties. See the provider's measured support matrix in `packages/google/docs/measured/`.

## Zero data retention

The Gemini API offers no zero data retention (it logs prompts for abuse monitoring), so a call that requires it (`metadata.zdr`, `privacy.requireZDR`) is refused with `ZDRError`. On Vertex AI it is the project's setup (data caching off, an abuse-logging exception): say so with `privacy: { zdrAccount: true }`; grounding, explicit caching and Files API uploads are then refused.
