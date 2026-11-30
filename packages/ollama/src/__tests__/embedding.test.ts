/**
 * What an Ollama embedding model gives and how it is asked: its size from
 * the server, its task prefixes from `OLLAMA_EMBEDDING_MODELS`, and the
 * prefix put before each text when a request names its task.
 */

import type { AIContextAny } from '@aeye/ai';
import { AI } from '@aeye/ai';
import { embeddingLengthOf, embeddingOf, libraryName, OLLAMA_EMBEDDING_MODELS } from '../embedding.js';
import { OllamaProvider } from '../ollama.js';
import type { OllamaShow } from '../api.js';

const GEMMA: OllamaShow = { capabilities: ['embedding'], model_info: { 'gemma3.context_length': 2_048, 'gemma3.embedding_length': 768 } };
const MINILM: OllamaShow = { capabilities: ['embedding'], model_info: { 'bert.embedding_length': 384 } };
const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };

function server(): { fetcher: typeof fetch; inputs: unknown[] } {
  const inputs: unknown[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path === '/api/tags') return json({ models: [{ name: 'embeddinggemma:latest', model: 'embeddinggemma:latest' }, { name: 'all-minilm:l6', model: 'all-minilm:l6' }] });
    if (path === '/api/version') return json({ version: '0.12.0' });
    if (path === '/api/show') return json(body.model.startsWith('embeddinggemma') ? GEMMA : MINILM);
    if (path === '/v1/embeddings') {
      inputs.push(body.input);
      return json({ object: 'list', model: body.model, data: body.input.map((_: string, index: number) => ({ object: 'embedding', index, embedding: [index] })), usage: { prompt_tokens: 1, total_tokens: 1 } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetcher, inputs };
}

describe('Ollama embedding data', () => {
  it('names a model as the library does', () => {
    expect(libraryName('embeddinggemma:latest')).toBe('embeddinggemma');
    expect(libraryName('registry.ollama.ai/library/nomic-embed-text:v1.5')).toBe('nomic-embed-text');
    expect(libraryName('someone/embeddinggemma:300m')).toBe('someone/embeddinggemma');
    expect(libraryName('localhost:11434/x')).toBe('localhost:11434/x');
  });

  it('reads the vector size, and the prefixes EmbeddingGemma\'s card gives', () => {
    expect(embeddingLengthOf(GEMMA)).toBe(768);
    expect(embeddingLengthOf({ model_info: { 'x.embedding_length': 0 } })).toBeUndefined();
    expect(embeddingOf('embeddinggemma:300m', GEMMA)).toEqual({ dimensions: 768, prefixes: { document: 'title: none | text: ', query: 'task: search result | query: ' } });
    expect(embeddingOf('all-minilm:l6', MINILM)).toEqual({ dimensions: 384 });
    expect(embeddingOf('mystery', {})).toBeUndefined();
    expect(embeddingOf('mystery', {}, { mystery: { prefixes: { query: 'q: ' } } })).toEqual({ prefixes: { query: 'q: ' } });
    expect(Object.isFrozen(OLLAMA_EMBEDDING_MODELS)).toBe(true);
  });

  it('lists embedding models with their size and prefixes, and applies them by task', async () => {
    const { fetcher, inputs } = server();
    const provider = new OllamaProvider({ fetch: fetcher, embeddingModels: { 'all-minilm': { prefixes: { query: 'q: ' } } } });
    const models = await provider.listModels();
    const gemma = models.find((m) => m.id === 'embeddinggemma:latest')!;
    expect(gemma.embedding).toEqual({ dimensions: 768, prefixes: { document: 'title: none | text: ', query: 'task: search result | query: ' } });
    expect(models.find((m) => m.id === 'all-minilm:l6')!.embedding).toEqual({ dimensions: 384, prefixes: { query: 'q: ' } });

    await provider.embed!({ texts: ['a note'], task: 'document' }, { ...ctx, metadata: { model: gemma } });
    await provider.embed!({ texts: ['plain'] }, { ...ctx, metadata: { model: gemma } });
    expect(inputs).toEqual([['title: none | text: a note'], ['plain']]);
  });
});
