# @aeye/ollama — API Reference

## `OllamaProvider`

Extends `OpenAIProvider` from `@aeye/openai`. The provider's registry name is `ollama`.

```typescript
import { OllamaProvider } from '@aeye/ollama';

const ollama = new OllamaProvider({ keepAlive: '10m' }); // every option is optional
```

See the [provider guide](../../providers/ollama.md) for behaviour.

### `OllamaConfig`

`OllamaConfig extends OpenAIConfig`. The constructor takes `OllamaOptions`, the same with `apiKey` optional.

| Option | Type | Meaning |
|---|---|---|
| `baseURL` | `string` | Ollama's root, not `/v1` (default `http://127.0.0.1:11434`) |
| `apiKey` | `string` | For Ollama's cloud; a local server takes none |
| `contextWindow` | `number` | The window served for models whose Modelfile sets no `num_ctx` |
| `maxContextWindow` | `number` | The most window assumed when `contextWindow` is unset |
| `keepAlive` | `string \| number` | How long a decision model stays loaded after a decision |
| `decisionModels` | `string[]` | Decision models, for servers whose `/api/show` lists no capabilities |
| `embeddingModels` | `Record<string, { prefixes? }>` | Task prefixes by library name, over `OLLAMA_EMBEDDING_MODELS` |
| `fetch` | `typeof fetch` | The `fetch` every call goes through |

## Exports

| Export | Description |
|---|---|
| `OLLAMA_SCHEMA_DEFAULTS` | Schema rules of an Ollama model (`{ base: 'ollama' }`, never strict) |
| `OLLAMA_SYSTEM_ONE_LIMITS` | `maxQuestions: 64`, `maxRequestBytes: 65536` for decisions |
| `capabilitiesOf(model, show, decisionModels?)` | A model's capabilities from `/api/show` |
| `OLLAMA_EMBEDDING_MODELS`, `embeddingOf`, `embeddingLengthOf`, `libraryName` | Embedding vector sizes and task prefixes |
| `OllamaApi`, `OLLAMA_BASE_URL` | Ollama's native API (`/api/tags`, `/api/show`, `/api/version`) |
| `numCtxOf`, `trainedLengthOf`, `servedDefault`, `unsetWindow`, `servedWindow` | The context window a model is really served with |
| `takesTools`, `reasons` | What a model's template supports |
