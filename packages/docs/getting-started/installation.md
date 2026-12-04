# Installation

@aeye is a modular library distributed as separate npm packages. Install only what you need.

## Core Packages

Every project needs the core and AI packages:

```bash
npm install @aeye/ai @aeye/core
```

`@aeye/core` depends on [`@aeye/schema`](/guides/schemas), the schema builder (`a`) for tool arguments and structured output, and re-exports `a`, so `import { a } from '@aeye/core'` works without installing it separately.

## Provider Packages

Install one or more provider packages depending on which AI services you want to use:

```bash
# OpenAI (GPT-4, DALL-E, Whisper, TTS, Embeddings)
npm install @aeye/openai openai

# Anthropic (Claude through the Messages API)
npm install @aeye/anthropic

# Google Gemini (Gemini API and Vertex AI)
npm install @aeye/google

# OpenRouter (access hundreds of models from multiple providers)
npm install @aeye/openrouter

# Ollama (local models, embeddings, System One decisions)
npm install @aeye/ollama openai

# Replicate (open-source models)
npm install @aeye/replicate replicate

# AWS Bedrock (Claude, Llama, Mistral, Titan, Stability)
npm install @aeye/aws
```

## Other Packages (Optional)

```bash
# gin: a typed program language for models (see /gin/)
npm install @aeye/gin

# query: a relational query language, runtime and SQL converter (see /query/)
npm install @aeye/query

# Load, convert, parse, section and slice documents (PDF, Word, Excel, HTML, …) into context
npm install @aeye/resources

# Copy the agent-oriented docs (aeye-*.md) of every installed @aeye package into your repo
npx @aeye/context
```

See the [gin](/gin/), [query](/query/), [resources](/reference/packages/resources) and [context](/reference/packages/context) pages.

## Model Registry (Optional)

The `@aeye/models` package provides pre-built model definitions with pricing, capabilities, and metadata for all supported providers:

```bash
npm install @aeye/models
```

This is optional — providers can discover models at runtime via `ai.models.refresh()`.

## Requirements

- **Node.js** 18+ (uses native `fetch`, `crypto.randomUUID`, etc.); the OpenAI, Anthropic, Google, OpenRouter and Ollama providers need Node.js 22+
- **TypeScript** 5.0+ (recommended for full type safety)

Zod is not needed: schemas are built with `a` from `@aeye/schema` (re-exported by `@aeye/core`).

## TypeScript Configuration

@aeye uses modern TypeScript features. Recommended `tsconfig.json` settings:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "esModuleInterop": true
  }
}
```
