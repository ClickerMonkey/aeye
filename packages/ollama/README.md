# @aeye/ollama

Ollama provider for the @aeye (AI TypeScript) framework: local (or cloud) Ollama models for chat, embeddings, and System One decisions.

## Features

- **Chat and embeddings** through Ollama's OpenAI-compatible `/v1`, with system messages sent as `system` (Ollama's templates drop OpenAI's `developer` role)
- **Decisions** through `/v1/systemone` (Ollama v0.35+): predicates, choices, and scores, with images and `keep_alive`
- **Honest model list** from `/api/tags` and `/api/show`: what each model does (`completion`, `tools`, `thinking`, `vision`, `embedding`, `decision`) and the context window it is really served with
- **Embedding data**: embedding models list their vector size (`<architecture>.embedding_length`) and the task prefixes their model card gives (`OLLAMA_EMBEDDING_MODELS`: EmbeddingGemma, nomic-embed-text, mxbai-embed-large, snowflake-arctic-embed2, qwen3-embedding) as `ModelInfo.embedding`; a request with `task: 'document' | 'query'` gets the prefix put before each text
- **Model catalog**: `OLLAMA_CATALOG`, a curated list of models in Ollama's library to offer people choosing one to pull (chat, coding, pictures, search), each with its sizes, download size, about how much memory it needs, context length and abilities, refreshed daily from Ollama's library and registry (see [The model catalog](#the-model-catalog))
- **Decision limits**: decision models carry `maxQuestions` (64) and `maxRequestBytes` (64 KiB); larger calls are refused, never split
- **Extends OpenAI**: built on `@aeye/openai`'s `OpenAIProvider`

## Installation

```bash
npm install @aeye/ollama @aeye/openai @aeye/ai @aeye/core openai
```

Requires Node >= 22 and the `openai` SDK v7.

## Quick Start

```typescript
import { AI } from '@aeye/ai';
import { OllamaProvider } from '@aeye/ollama';

const ollama = new OllamaProvider({ keepAlive: '10m' });
const ai = AI.with().providers({ ollama }).create();

const response = await ai.chat.get({ messages: [{ role: 'user', content: 'Hello!' }] }, { metadata: { model: 'qwen2.5:3b' } });

const { answers } = await ai.decide.get({
  input: 'The printer is on fire.',
  questions: { urgent: { type: 'predicate', instructions: 'Is this urgent?' } },
}, { metadata: { model: 'nimble' } });
```

## Configuration

| Option | Meaning |
|--------|---------|
| `baseURL` | Ollama's root, not `/v1` (default `http://127.0.0.1:11434`) |
| `apiKey` | A key, for Ollama's cloud |
| `contextWindow` | The window the server serves models with no `num_ctx` at (as `OLLAMA_CONTEXT_LENGTH` sets) |
| `maxContextWindow` | The most window assumed when `contextWindow` is unset |
| `keepAlive` | How long a decision model stays loaded (`'5m'`, seconds, `0` unloads, below 0 keeps) |
| `decisionModels` | Decision models, for servers whose `/api/show` lists no capabilities |
| `embeddingModels` | Task prefixes by library name (no tag), over `OLLAMA_EMBEDDING_MODELS` |
| `fetch` | The `fetch` every call goes through |

See the [Ollama provider docs](https://github.com/ClickerMonkey/aeye/tree/main/packages/docs/providers/ollama.md) and the [decisions guide](https://github.com/ClickerMonkey/aeye/tree/main/packages/docs/guides/decisions.md).

## The model catalog

```ts
import { OLLAMA_CATALOG, checkName, findByDigest } from '@aeye/ollama/catalog'; // no dependencies: fine in a browser bundle

for (const model of OLLAMA_CATALOG) {
  // qwen3 (chat): A dependable text assistant… sizes 0.6b … 32b, suggested 8b
  console.log(model.name, model.kind, model.description, model.tags.map((t) => [t.name, t.size, t.memory, t.contextLength, t.abilities]));
}
checkName('embeddinggemma-300m'); // { status: 'fixed', suggestion: 'embeddinggemma' }
findByDigest(installed.digest);   // the catalog size an installed model is, whatever it was pulled as
```

Each model has its library name, what it is mainly for (`kind`: `chat`, `coder`, `vision`, `embedding`), a plain
`description` and Ollama's own `summary`, its family, the size to suggest (`recommended`), which size `latest` is, and
for embedding models their task `prefixes` (from `OLLAMA_EMBEDDING_MODELS`). Each size (`tags`) has the name to pull
(`qwen3:8b`), its parameters and quantization, the download in bytes (every layer of its registry manifest), `memory`
(an estimate: `OLLAMA_MEMORY_ESTIMATE`, the download × 1.2 + 0.5 GB, for a short context), its context length, its
abilities (`chat`, `embedding`, `vision`, `tools`, `reasoning`) and its digest.

Where it comes from:

```
catalog/models.ts       the maintained list: names, kind, a plain line, the sizes to list (edit this)
        │  npm run catalog:refresh   ollama.com/library/<name>, /tags, registry.ollama.ai manifests and configs
        ▼
catalog/scraped.json    what was read (committed)
        │  npm run catalog:generate
        ▼
src/catalog-data.ts     the generated catalog (committed; don't edit; catalog:check fails when it is stale)
```

The daily model update (`.github/workflows/daily-scrape-models.yml`) runs `catalog:refresh` and pushes the two data
files with the rest of the refresh. A model that can't be read keeps what it had and the run opens an issue. To list a
new model, add it to `catalog/models.ts` and run `npm run catalog:refresh -w @aeye/ollama`.

## License

GPL-3.0

## Zero data retention

Ollama keeps nothing (a local server, or Ollama's cloud, which processes prompts transiently): calls that require zero data retention (`metadata.zdr`) go as they are.
