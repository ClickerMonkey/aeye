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

/** Write a provider's snapshot. */
export async function writeScraped(provider: string, models: readonly ModelInfo[]): Promise<void> {
  await fs.mkdir(SCRAPED_DIR, { recursive: true });
  await fs.writeFile(scrapedPath(provider), toJSON(models), 'utf-8');
  console.log(`✓ Wrote scraped/${provider}.json (${models.length} models); run npm run models:merge to regenerate src/models/${provider}.ts`);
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
