/**
 * The Ollama catalog: reading Ollama's library (saved pages of gpt-oss), building the catalog from a snapshot
 * (abilities per size, `latest`, the suggested size, prefixes from the embedding data), that the committed data is
 * what the committed snapshot gives, and checking names typed by hand.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { CATALOG_LISTINGS } from '../../catalog/models';
import { buildCatalog, catalogModel, diff, orderSnapshot, refresh, render, type Snapshot } from '../../scripts/catalog';
import { contextTokens, decodeHtml, manifestSize, parseConfig, parseModelPage, parseTagsPage, scrapeModel, type ScrapedModel } from '../../scripts/library';
import { checkName, estimateMemory, findByDigest, findInCatalog, OLLAMA_CATALOG, splitName } from '../catalog';
import { OLLAMA_EMBEDDING_MODELS } from '../embedding';

const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures', name), 'utf-8');

describe('reading the library', () => {
  it('reads a model page: summary, abilities and featured sizes', () => {
    const page = parseModelPage(fixture('gpt-oss.html'));
    expect(page.summary).toBe('OpenAI’s open-weight models designed for powerful reasoning, agentic tasks, and versatile developer use cases.');
    expect(page.capabilities).toEqual(['tools', 'thinking']);
    expect(page.sizes).toEqual(['20b', '120b']);
  });

  it('reads a tags page: digests, contexts, inputs, cloud tags', () => {
    const rows = parseTagsPage('gpt-oss', fixture('gpt-oss-tags.html'));
    expect(rows.map((r) => r.tag)).toEqual(['latest', '20b', '120b', '20b-cloud', '120b-cloud']);
    expect(rows[0]).toEqual({ tag: 'latest', digest: 'f38aa0c53da5', contextLength: 131_072, inputs: ['Text'], cloud: false });
    expect(rows[1]!.digest).toBe(rows[0]!.digest);
    expect(rows.filter((r) => r.cloud).map((r) => r.tag)).toEqual(['20b-cloud', '120b-cloud']);
  });

  it('reads contexts, entities, manifests and configs', () => {
    expect([contextTokens('40K'), contextTokens('1M'), contextTokens('2048'), contextTokens('-')]).toEqual([40_960, 1_048_576, 2048, undefined]);
    expect(decodeHtml('Google&#39;s  &amp; co')).toBe("Google's & co");
    expect(manifestSize({ layers: [{ size: 10 }, { size: 5 }, {}] })).toBe(15);
    expect(parseConfig({ model_family: 'gemma3', model_type: '307.58M', file_type: 'BF16' })).toEqual({ family: 'gemma3', parameters: '307.58M', quantization: 'BF16' });
  });

  it('scrapes a model through fetch: pages, then the registry per size', async () => {
    const urls: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      const body = url.endsWith('/library/gpt-oss') ? fixture('gpt-oss.html')
        : url.endsWith('/library/gpt-oss/tags') ? fixture('gpt-oss-tags.html')
          : url.includes('/manifests/') ? JSON.stringify({ config: { digest: 'sha256:c' }, layers: [{ size: 13_000_000_000 }, { size: 100 }] })
            : JSON.stringify({ model_family: 'gptoss', model_type: '20.9B', file_type: 'MXFP4' });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    const model = await scrapeModel(fetcher, 'gpt-oss', ['20b']);
    expect(model.latestDigest).toBe('f38aa0c53da5');
    expect(model.tags['20b']).toEqual({ digest: 'f38aa0c53da5', contextLength: 131_072, inputs: ['Text'], size: 13_000_000_100, family: 'gptoss', parameters: '20.9B', quantization: 'MXFP4' });
    expect(urls).toContain('https://registry.ollama.ai/v2/library/gpt-oss/manifests/20b');
    await expect(scrapeModel(fetcher, 'gpt-oss', ['20b-cloud'])).rejects.toThrow(/not a local tag/);
  });

  it('keeps a model\'s old facts when it can\'t be read, and says so', async () => {
    const old: ScrapedModel = { summary: 's', capabilities: [], sizes: [], tags: { latest: { digest: 'aaaaaaaaaaaa', contextLength: 512, inputs: ['Text'], size: 1, family: 'f', parameters: '1M', quantization: 'F16' } } };
    const failing = (async () => new Response('', { status: 503, statusText: 'Unavailable' })) as typeof fetch;
    const { snapshot, failed } = await refresh([{ name: 'm', kind: 'embedding', description: 'd' }], { m: old }, failing, 1);
    expect(snapshot['m']).toEqual(old);
    expect(failed).toEqual(['m: https://ollama.com/library/m: 503 Unavailable']);
  });
});

describe('building the catalog', () => {
  const tag = (digest: string, size: number, inputs = ['Text']) => ({ digest, contextLength: 32_768, inputs, size, family: 'gemma3', parameters: '1B', quantization: 'Q4_K_M' });
  const scraped: ScrapedModel = {
    summary: 'Gemma', capabilities: ['vision'], sizes: ['1b', '4b'], latestDigest: 'bbbbbbbbbbbb',
    tags: { '4b': tag('bbbbbbbbbbbb', 3_000_000_000, ['Text', 'Image']), '1b': tag('aaaaaaaaaaaa', 800_000_000) },
  };

  it('gives each size its own abilities, smallest first, and suggests latest\'s size', () => {
    const model = catalogModel({ name: 'gemma3', kind: 'vision', description: 'd' }, scraped)!;
    expect(model.tags.map((t) => [t.name, t.abilities])).toEqual([['gemma3:1b', ['chat']], ['gemma3:4b', ['chat', 'vision']]]);
    expect(model.abilities).toEqual(['chat', 'vision']);
    expect([model.latest, model.recommended, model.url]).toEqual(['4b', '4b', 'https://ollama.com/library/gemma3']);
    expect(model.tags[1]!.memory).toBe(estimateMemory(3_000_000_000));
  });

  it('takes the list\'s suggestion and leaves out sizes never read', () => {
    const model = catalogModel({ name: 'gemma3', kind: 'vision', description: 'd', tags: ['1b', '4b', '27b'], recommended: '1b' }, scraped)!;
    expect(model.tags.map((t) => t.tag)).toEqual(['1b', '4b']);
    expect(model.recommended).toBe('1b');
    expect(catalogModel({ name: 'gemma3', kind: 'vision', description: 'd', tags: ['27b'] }, scraped)).toBeUndefined();
  });

  it('gives embedding models their prefixes and no chat', () => {
    const embed: ScrapedModel = { summary: 'e', capabilities: ['embedding'], sizes: [], tags: { latest: tag('cccccccccccc', 274_000_000) } };
    const model = catalogModel({ name: 'nomic-embed-text', kind: 'embedding', description: 'd' }, embed)!;
    expect(model.abilities).toEqual(['embedding']);
    expect(model.prefixes).toEqual(OLLAMA_EMBEDDING_MODELS['nomic-embed-text']!.prefixes);
  });

  it('is deterministic: the committed data is what the committed snapshot gives', () => {
    const snapshot = JSON.parse(readFileSync(join(__dirname, '../../catalog/scraped.json'), 'utf-8')) as Snapshot;
    expect(orderSnapshot(CATALOG_LISTINGS, snapshot)).toEqual(snapshot);
    const source = render(buildCatalog(CATALOG_LISTINGS, snapshot));
    expect(readFileSync(join(__dirname, '../catalog-data.ts'), 'utf-8').replace(/\r\n/g, '\n')).toBe(source);
    expect(render(buildCatalog(CATALOG_LISTINGS, snapshot))).toBe(source);
  });

  it('says what changed', () => {
    const before = buildCatalog([{ name: 'gemma3', kind: 'vision', description: 'd' }], { gemma3: scraped });
    const after = buildCatalog([{ name: 'gemma3', kind: 'vision', description: 'd' }], { gemma3: { ...scraped, tags: { '4b': { ...scraped.tags['4b']!, size: 3_100_000_000 } } } });
    expect(diff(before, after)).toEqual(['~ gemma3:4b: 3000000000 → 3100000000 bytes', '- gemma3:1b']);
  });
});

describe('the committed catalog', () => {
  it('lists every model on the list, each with sizes and a suggested one', () => {
    expect(OLLAMA_CATALOG.map((m) => m.name)).toEqual(CATALOG_LISTINGS.map((l) => l.name));
    for (const model of OLLAMA_CATALOG) {
      expect(model.tags.length).toBeGreaterThan(0);
      expect(model.tags.some((t) => t.tag === model.recommended)).toBe(true);
      for (const t of model.tags) {
        expect(t.size).toBeGreaterThan(0);
        expect(t.memory).toBeGreaterThan(t.size);
        expect(t.contextLength).toBeGreaterThan(0);
        expect(t.digest).toMatch(/^[0-9a-f]{12}$/);
      }
    }
  });

  it('has the embedding models local search and the hub use, with their prefixes', () => {
    for (const name of ['embeddinggemma', 'nomic-embed-text', 'mxbai-embed-large', 'bge-m3', 'qwen3-embedding']) {
      const model = OLLAMA_CATALOG.find((m) => m.name === name)!;
      expect(model.abilities).toEqual(['embedding']);
      expect(model.prefixes).toEqual(OLLAMA_EMBEDDING_MODELS[name]?.prefixes);
    }
  });
});

describe('finding and checking names', () => {
  it('splits names and finds them, latest included', () => {
    expect(splitName('library/qwen3:8b')).toEqual({ name: 'qwen3', tag: '8b' });
    expect(splitName('embeddinggemma')).toEqual({ name: 'embeddinggemma', tag: 'latest' });
    expect(findInCatalog('embeddinggemma')?.tag?.tag).toBe('300m');
    expect(findInCatalog('qwen3:8b')?.tag?.name).toBe('qwen3:8b');
    expect(findInCatalog('qwen3:235b')).toEqual({ model: OLLAMA_CATALOG.find((m) => m.name === 'qwen3'), tag: undefined });
    expect(findInCatalog('my-model')).toBeUndefined();
  });

  it('finds an installed model by its digest', () => {
    const qwen = OLLAMA_CATALOG.find((m) => m.name === 'qwen3')!.tags.find((t) => t.tag === '8b')!;
    expect(findByDigest(`sha256:${qwen.digest}0123456789`)?.tag?.name).toBe('qwen3:8b');
    expect(findByDigest('abc')).toBeUndefined();
  });

  it('knows, fixes or doesn\'t know a typed name', () => {
    expect(checkName('qwen3:8b').status).toBe('known');
    expect(checkName('qwen3:235b').status).toBe('known');
    expect(checkName('embeddinggemma-300m')).toMatchObject({ status: 'fixed', suggestion: 'embeddinggemma' });
    expect(checkName('EmbeddingGemma')).toMatchObject({ status: 'fixed', suggestion: 'embeddinggemma' });
    expect(checkName('Qwen3:8B')).toMatchObject({ status: 'fixed', suggestion: 'qwen3:8b' });
    expect(checkName('qwen3-8b')).toMatchObject({ status: 'fixed', suggestion: 'qwen3:8b' });
    expect(checkName('qwen 3')).toMatchObject({ status: 'fixed', suggestion: 'qwen3' });
    expect(checkName('qwen3.8:27b').status).toBe('known');
    expect(checkName('nomic embed text')).toMatchObject({ status: 'fixed', suggestion: 'nomic-embed-text' });
    expect(checkName('hf.co/org/repo:Q4_K_M').status).toBe('unknown');
    expect(checkName('').status).toBe('unknown');
  });

  it('estimates memory from the download, rounded up to a tenth of a gigabyte', () => {
    expect(estimateMemory(621_867_104)).toBe(1_300_000_000);
    expect(estimateMemory(5_225_000_000)).toBe(6_800_000_000);
  });
});
