/**
 * Reading Ollama's library for the catalog (`src/catalog.ts`): a model's page (`ollama.com/library/<name>`: its
 * summary, abilities and featured sizes), its tags page (`/library/<name>/tags`: every tag's size, context, inputs and
 * digest) and, per chosen tag, the registry's manifest (the download's exact size) and config (family, parameters,
 * quantization). The parsers are pure, so tests feed them saved pages; `scrapeModel` fetches through a given `fetch`.
 */

/** What a model's library page says. */
export interface ModelPage {
  /** Ollama's summary (the page's description). */
  readonly summary: string;
  /** Its ability badges as the page words them: `tools`, `thinking`, `vision`, `embedding`, `cloud`, … */
  readonly capabilities: readonly string[];
  /** The sizes the page features (`0.6b`, `8b`); empty for a model with one size. */
  readonly sizes: readonly string[];
}

/** One row of a model's tags page. */
export interface TagRow {
  readonly tag: string;
  /** The first 12 hex digits of its manifest's digest. */
  readonly digest: string;
  /** Its context length in tokens (the page's `40K` is 40 × 1024). */
  readonly contextLength: number;
  /** What it reads (`Text`, `Image`, `Audio`). */
  readonly inputs: readonly string[];
  /** It runs on Ollama's cloud, not this machine (no download). */
  readonly cloud: boolean;
}

/** What the registry says about one tag. */
export interface RegistryTag {
  /** Bytes to download: every layer. */
  readonly size: number;
  readonly family: string;
  readonly parameters: string;
  readonly quantization: string;
}

/** One tag of the snapshot: the tags page's row and the registry's facts. */
export type ScrapedTag = Omit<TagRow, 'tag' | 'cloud'> & RegistryTag;

/** One model of the snapshot (`catalog/scraped.json`). */
export interface ScrapedModel extends ModelPage {
  /** The digest `latest` has, to tell which size it is. */
  readonly latestDigest?: string;
  readonly tags: Readonly<Record<string, ScrapedTag>>;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Text with its HTML entities decoded and its spaces collapsed. */
export function decodeHtml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/\s+/g, ' ')
    .trim();
}

/** A context as the library writes it (`40K`, `1M`, `2048`) in tokens. */
export function contextTokens(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*([KM]?)$/i.exec(text.trim());
  if (match === null) { return undefined; }
  const scale = match[2]!.toUpperCase() === 'M' ? 1024 * 1024 : match[2]!.toUpperCase() === 'K' ? 1024 : 1;
  return Math.round(Number(match[1]) * scale);
}

/** A model's library page: its summary, ability badges and featured sizes. */
export function parseModelPage(html: string): ModelPage {
  const summary = decodeHtml(/<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? '');
  const capabilities = [...html.matchAll(/<span[^>]*\btext-indigo-600\b[^>]*>([^<]+)<\/span>/g)].map((m) => decodeHtml(m[1]!).toLowerCase());
  const sizes = [...html.matchAll(/<span[^>]*\bbg-\[#ddf4ff\][^>]*>([^<]+)<\/span>/g)].map((m) => decodeHtml(m[1]!).toLowerCase());
  return { summary, capabilities: [...new Set(capabilities)], sizes: [...new Set(sizes)] };
}

/** A model's tags page: every tag with its digest, context and inputs (cloud tags marked). */
export function parseTagsPage(name: string, html: string): TagRow[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const anchor = new RegExp(`<a href="/library/${escaped}:([^"]+)" class="group-hover:underline">`, 'g');
  const starts = [...html.matchAll(anchor)];
  const rows: TagRow[] = [];
  starts.forEach((start, i) => {
    const block = html.slice(start.index, starts[i + 1]?.index ?? html.length);
    const cells = [...block.matchAll(/class="col-span-2[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div)>/g)].map((m) => m[1]!);
    const digest = /font-mono[^>]*>([0-9a-f]{12})</.exec(block)?.[1];
    const tag = decodeHtml(start[1]!);
    if (digest === undefined || cells.length < 3) { return; }
    const contextLength = contextTokens(decodeHtml(cells[1]!.replace(/<[^>]*>/g, ''))) ?? 0;
    const inputs = decodeHtml(cells[2]!.replace(/<[^>]*>/g, '')).split(',').map((part) => part.trim()).filter(Boolean);
    // a cloud tag shows a usage bar where a local one shows its size
    const cloud = /cloud/i.test(tag) || !/\d(?:\.\d+)?\s*[KMGT]?B/i.test(cells[0]!.replace(/<[^>]*>/g, ''));
    rows.push({ tag, digest, contextLength, inputs, cloud });
  });
  return rows;
}

/** A manifest's download size: every layer. */
export function manifestSize(manifest: { readonly layers?: ReadonlyArray<{ readonly size?: number }> }): number {
  return (manifest.layers ?? []).reduce((sum, layer) => sum + (layer.size ?? 0), 0);
}

/** The registry's config blob: family, parameters and quantization. */
export function parseConfig(config: { readonly model_family?: string; readonly model_type?: string; readonly file_type?: string }): Omit<RegistryTag, 'size'> {
  return { family: config.model_family ?? '', parameters: config.model_type ?? '', quantization: config.file_type ?? '' };
}

const REGISTRY = 'https://registry.ollama.ai/v2/library';
const LIBRARY = 'https://ollama.com/library';
const MANIFEST_TYPE = 'application/vnd.docker.distribution.manifest.v2+json';

/** Fetch text, failing on any status but 200. */
async function text(fetcher: typeof fetch, url: string, accept?: string): Promise<string> {
  const response = await fetcher(url, { headers: { 'user-agent': 'aeye-catalog', ...(accept === undefined ? {} : { accept }) } });
  if (!response.ok) { throw new Error(`${url}: ${response.status} ${response.statusText}`); }
  return response.text();
}

/** One tag's facts from the registry: its manifest's size, and its config. */
export async function registryTag(fetcher: typeof fetch, name: string, tag: string): Promise<RegistryTag> {
  const manifest = JSON.parse(await text(fetcher, `${REGISTRY}/${name}/manifests/${tag}`, MANIFEST_TYPE)) as { config?: { digest?: string }; layers?: Array<{ size?: number }> };
  const digest = manifest.config?.digest;
  if (digest === undefined) { throw new Error(`${name}:${tag}: its manifest names no config`); }
  const config = JSON.parse(await text(fetcher, `${REGISTRY}/${name}/blobs/${digest}`)) as Parameters<typeof parseConfig>[0];
  return { size: manifestSize(manifest), ...parseConfig(config) };
}

/**
 * Scrape one model: its page, its tags page, and the registry's facts for each of the tags wanted (the featured sizes
 * when none are named, or `latest` for a model with one size). A tag that is cloud-only or not listed is an error.
 */
export async function scrapeModel(fetcher: typeof fetch, name: string, wanted: readonly string[] | undefined): Promise<ScrapedModel> {
  const page = parseModelPage(await text(fetcher, `${LIBRARY}/${name}`));
  const rows = parseTagsPage(name, await text(fetcher, `${LIBRARY}/${name}/tags`));
  if (rows.length === 0) { throw new Error(`${name}: its tags page lists no tags`); }
  const latest = rows.find((row) => row.tag === 'latest');
  const local = rows.filter((row) => !row.cloud);
  const tags = wanted ?? (page.sizes.length > 0 ? page.sizes.filter((size) => local.some((row) => row.tag === size)) : ['latest']);
  if (tags.length === 0) { throw new Error(`${name}: no size runs locally`); }
  const out: Record<string, ScrapedTag> = {};
  for (const tag of tags) {
    const row = local.find((r) => r.tag === tag);
    if (row === undefined) { throw new Error(`${name}:${tag} is not a local tag in the library`); }
    const facts = await registryTag(fetcher, name, tag);
    out[tag] = { digest: row.digest, contextLength: row.contextLength, inputs: row.inputs, ...facts };
  }
  return { ...page, ...(latest === undefined ? {} : { latestDigest: latest.digest }), tags: out };
}
