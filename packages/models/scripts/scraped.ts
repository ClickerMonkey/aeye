/**
 * The scraped snapshots (`scraped/<provider>.json`): exactly what a scraper
 * read from a provider's docs and APIs, before any override. Committed, so
 * `npm run models:merge` regenerates `src/models/*.ts` from a clean
 * checkout without scraping.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ModelInfo } from '@aeye/ai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Where the snapshots live. */
export const SCRAPED_DIR = path.join(__dirname, '../scraped');

/** Fields stored as sets on `ModelInfo`, arrays in JSON. */
const SET_FIELDS = ['capabilities', 'supportedParameters'] as const;

/** A snapshot's path. */
export function scrapedPath(provider: string): string {
  return path.join(SCRAPED_DIR, `${provider}.json`);
}

/** Models as stable JSON: sets as sorted arrays, models by id, no `undefined`/`null`. */
export function toJSON(models: readonly ModelInfo[]): string {
  const sorted = [...models].sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(sorted, (_key, value) => {
    if (value instanceof Set) return [...value];
    if (value === null || (typeof value === 'number' && !Number.isFinite(value))) return undefined;
    return value;
  }, 1) + '\n';
}

/** Today as YYYY-MM-DD (UTC), or `MODELS_TODAY` when set (tests, backfills). */
export function today(): string {
  return process.env.MODELS_TODAY ?? new Date().toISOString().slice(0, 10);
}

/** Whether a model was carried over from an earlier scrape because its provider no longer lists it. */
export function isMissing(model: ModelInfo): boolean {
  return typeof model.metadata?.missingSince === 'string';
}

/**
 * A scrape with the models an earlier snapshot had and this one lacks carried
 * over, marked deprecated: `metadata.lifecycle: 'deprecated'` and
 * `metadata.missingSince`, the day the provider first stopped listing it
 * (kept from the earlier snapshot when it was already missing). A model is
 * never dropped, so installed apps and saved choices that name it keep
 * working. A model the provider lists again comes back as scraped, unmarked.
 */
export function carryMissing(previous: readonly ModelInfo[], scraped: readonly ModelInfo[], day = today()): ModelInfo[] {
  const listed = new Set(scraped.map(m => m.id));
  const carried = previous
    .filter(m => !listed.has(m.id))
    .map(m => isMissing(m) ? m : { ...m, metadata: { ...m.metadata, lifecycle: 'deprecated', missingSince: day } });
  return [...scraped, ...carried];
}

/**
 * Write a provider's snapshot. Models the previous snapshot had that this
 * scrape lacks are kept, marked deprecated (`carryMissing`); pass
 * `{ carry: false }` to write exactly what was given.
 */
export async function writeScraped(provider: string, models: readonly ModelInfo[], opts: { carry?: boolean } = {}): Promise<void> {
  await fs.mkdir(SCRAPED_DIR, { recursive: true });
  const out = opts.carry === false ? models : carryMissing(await readScraped(provider) ?? [], models);
  const missing = out.length - models.length;
  await fs.writeFile(scrapedPath(provider), toJSON(out), 'utf-8');
  console.log(`✓ Wrote scraped/${provider}.json (${models.length} models${missing ? `, ${missing} no longer listed, kept as deprecated` : ''}); run npm run models:merge to regenerate src/models/${provider}.ts`);
}

/** JSON models back as `ModelInfo` (sets restored). */
export function fromJSON(models: unknown[]): ModelInfo[] {
  return models.map(raw => {
    const model = { ...(raw as Record<string, unknown>) };
    for (const field of SET_FIELDS) {
      if (Array.isArray(model[field])) model[field] = new Set(model[field] as unknown[]);
    }
    return model as unknown as ModelInfo;
  });
}

/** Read a provider's snapshot, or undefined when there is none. */
export async function readScraped(provider: string): Promise<ModelInfo[] | undefined> {
  try {
    return fromJSON(JSON.parse(await fs.readFile(scrapedPath(provider), 'utf-8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
