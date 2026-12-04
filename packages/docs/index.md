---
layout: home
hero:
  name: '@aeye'
  text: Multi-Provider AI for TypeScript
  tagline: Intelligent model selection, type-safe context management, and comprehensive provider support.
  actions:
    - theme: brand
      text: Get Started
      link: /getting-started/installation
    - theme: alt
      text: View on GitHub
      link: https://github.com/ClickerMonkey/aeye
features:
  - icon: "\U0001F3AF"
    title: Multi-Provider
    details: Single interface for OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama, Replicate, AWS Bedrock, and custom OpenAI-compatible providers.
  - icon: "\U0001F916"
    title: Intelligent Model Selection
    details: Automatic model selection based on capabilities, cost, speed, and quality with weighted scoring.
  - icon: "\U0001F6E1\uFE0F"
    title: Type-Safe
    details: Strongly-typed context and metadata with full compiler validation. @aeye/schema (`a`) schemas for tool inputs and structured outputs, rendered in each model's own strict dialect.
  - icon: "\U0001F9E9"
    title: Composable Components
    details: Build sophisticated AI workflows with Tools, Prompts, and Agents that compose together naturally.
  - icon: "\U0001F4B0"
    title: Cost Tracking
    details: Built-in token usage and cost calculation with budget enforcement hooks, including provider batches at half price.
  - icon: "\u2705"
    title: Output That Holds Up
    details: Prompts validate and review their output, step down schema fallbacks when a provider rejects a schema, and tell a model's mistakes from a tool's own failures.
  - icon: "\U0001F30A"
    title: Full Streaming
    details: Streaming for chat, images, speech, and transcription, with a rich event system for real-time UI updates.
---

## Quick Example

```typescript
import { AI } from '@aeye/ai';
import { OpenAIProvider } from '@aeye/openai';
import { a } from '@aeye/core';

const openai = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! });
const ai = AI.with().providers({ openai }).create();

// Define a tool
const getWeather = ai.tool({
  name: 'getWeather',
  description: 'Get weather for a city',
  schema: a.object({ city: a.string() }),
  call: async ({ city }) => ({ temp: 72, condition: 'sunny' }),
});

// Create a prompt that uses the tool
const advisor = ai.prompt({
  name: 'advisor',
  description: 'Travel advisor',
  content: 'Check the weather in {{city}} and suggest what to wear.',
  input: (input: { city: string }) => input,
  tools: [getWeather],
  schema: a.object({ suggestion: a.string() }),
});

const result = await advisor.get('result', { city: 'Paris' });
console.log(result?.suggestion);
```

## Languages for Models

Two packages give a model something safer than free-form code to write: JSON that is validated against your own types before it runs.

- [**gin**](/gin/): a typed program language. The model writes expressions against your type registry.
- [**query**](/query/): a relational query language. The model writes queries against your data model; they run in memory or convert to SQL.

## Packages

| Package | Description |
|---------|-------------|
| [`@aeye/core`](/reference/core/types) | Core primitives: Tool, Prompt, Agent, and shared types |
| [`@aeye/schema`](/guides/schemas) | The schema builder (`a`): typed schemas rendered per model, request-wide budgets, errors for the model |
| [`@aeye/ai`](/reference/ai/ai-class) | Main AI library with model selection, APIs (chat, images, speech, transcription, embeddings, reranking, decisions, batches), and hooks |
| [`@aeye/openai`](/providers/openai) | OpenAI provider (chat, images, speech, transcription, embeddings, decisions, batches) |
| [`@aeye/anthropic`](/providers/anthropic) | Anthropic provider (Claude Messages API: chat, tools, thinking, caching, server tools, batches, files) |
| [`@aeye/openrouter`](/providers/openrouter) | OpenRouter multi-provider gateway (plus reranking, decisions, batches) |
| [`@aeye/ollama`](/providers/ollama) | Ollama provider (chat, embeddings, System One decisions) |
| [`@aeye/replicate`](/providers/replicate) | Replicate open-source model provider |
| [`@aeye/aws`](/providers/aws) | AWS Bedrock provider (Converse API) |
| [`@aeye/google`](/providers/google) | Google Gemini provider (Gemini API and Vertex AI) |
| [`@aeye/query`](/query/) | LLM-friendly relational query language, runtime and SQL converter |
| [`@aeye/gin`](/gin/) | JSON-based programming language and type system for LLM-authored programs |
| [`@aeye/models`](/reference/packages/models) | Auto-generated model registry with pricing and capabilities |
| [`@aeye/resources`](/reference/packages/resources) | Document loading, conversion, parsing, sectioning and slicing for context |
| [`@aeye/context`](/reference/packages/context) | CLI that copies the agent-oriented `aeye-*.md` docs of installed packages into your repo |
