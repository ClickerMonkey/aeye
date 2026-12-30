/**
 * `npm run models:merge`: regenerate `src/models/<provider>.ts` from
 * `scraped/<provider>.json` with `overrides/<provider>.ts` merged in (and
 * blanks filled from `scraped/openrouter.json`, see fill.ts, and each image
 * model's mask handling, see masks.ts), and
 * print what changed against the files it replaces: models added and
 * removed, and per model the capabilities, parameters, schema rules and
 * provider options that changed. Stale overrides (for models the scrape no
 * longer has) and rules that match nothing are listed as warnings.
 *
 *   npm run models:merge                 # every provider with a snapshot
 *   npm run models:merge -- anthropic    # some
 *   npm run models:merge -- --check      # exit 1 if any generated file would change (CI)
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { ModelInfo } from '@aeye/ai';
import { generateMainIndexTS, generateModelsIndexTS, generateModelTS } from './codegen.js';
import { fillFromOpenRouter } from './fill.js';
import { fillImageMasks, maskedTransformers } from './masks.js';
import { mergeOverrides, type MergeReport } from './merge.js';
import { readScraped, toJSON } from './scraped.js';
import type { ProviderOverrides } from '../overrides/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, '../src');

/** Every catalog: the provider, its export, and its overrides file. */
export const CATALOGS = [
  { provider: 'openai', exportName: 'openaiModels' },
  { provider: 'openrouter', exportName: 'openrouterModels' },
  { provider: 'replicate', exportName: 'replicateModels' },
  { provider: 'aws', exportName: 'awsModels' },
  { provider: 'anthropic', exportName: 'anthropicModels' },
  { provider: 'google', exportName: 'googleModels' },
] as const;

export type CatalogName = typeof CATALOGS[number]['provider'];

/** A provider's overrides (an empty set when it has no file). */
export async function loadOverrides(provider: string): Promise<ProviderOverrides> {
  const file = path.join(__dirname, `../overrides/${provider}.ts`);
  try {
    await fs.access(file);
  } catch {
    return { provider };
  }
  const mod = await import(pathToFileURL(file).href) as { overrides?: ProviderOverrides; default?: ProviderOverrides };
  const overrides = mod.overrides ?? mod.default;
  if (!overrides) throw new Error(`overrides/${provider}.ts exports no \`overrides\``);
  return overrides;
}

/** The models a generated file holds now (empty when there is none). */
async function currentModels(provider: string, exportName: string): Promise<ModelInfo[]> {
  const file = path.join(SRC, `models/${provider}.ts`);
  try {
    await fs.access(file);
  } catch {
    return [];
  }
  const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}`) as Record<string, ModelInfo[]>;
  return mod[exportName] ?? [];
}

/** One model's fields as comparable JSON. */
function fields(model: ModelInfo): Record<string, string> {
  const json = JSON.parse(toJSON([model]))[0] as Record<string, unknown>;
  // An empty set isn't written to the generated file (it means "unknown", as no set does)
  for (const key of SET_DIFF_FIELDS) if (Array.isArray(json[key]) && !(json[key] as unknown[]).length) delete json[key];
  return Object.fromEntries(Object.entries(json).map(([k, v]) => [k, JSON.stringify(v)]));
}

/** Changes between two lists of a provider's models. */
export interface CatalogDiff {
  readonly provider: string;
  readonly added: string[];
  readonly removed: string[];
  /** Per model, the fields that changed (`capabilities +x -y` and so on). */
  readonly changed: Array<{ id: string; changes: string[] }>;
}

const SET_DIFF_FIELDS = new Set(['capabilities', 'supportedParameters']);

/** What changed from `before` to `after`. */
export function diffCatalog(provider: string, before: readonly ModelInfo[], after: readonly ModelInfo[]): CatalogDiff {
  const old = new Map(before.map(m => [m.id, m]));
  const now = new Map(after.map(m => [m.id, m]));
  const added = [...now.keys()].filter(id => !old.has(id)).sort();
  const removed = [...old.keys()].filter(id => !now.has(id)).sort();
  const changed: CatalogDiff['changed'] = [];
  for (const [id, model] of now) {
    const prev = old.get(id);
    if (!prev) continue;
    const a = fields(prev);
    const b = fields(model);
    const changes: string[] = [];
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (a[key] === b[key]) continue;
      if (SET_DIFF_FIELDS.has(key)) {
        const x = new Set<string>(a[key] ? JSON.parse(a[key]) : []);
        const y = new Set<string>(b[key] ? JSON.parse(b[key]) : []);
        const plus = [...y].filter(v => !x.has(v));
        const minus = [...x].filter(v => !y.has(v));
        changes.push(`${key}${plus.map(v => ` +${v}`).join('')}${minus.map(v => ` -${v}`).join('')}`);
      } else {
        changes.push(key);
      }
    }
    if (changes.length) changed.push({ id, changes });
  }
  return { provider, added, removed, changed };
}

/** A diff as lines for the console. */
export function formatDiff(diff: CatalogDiff, report?: MergeReport, limit = 25): string[] {
  const lines = [`${diff.provider}: +${diff.added.length} added, -${diff.removed.length} removed, ${diff.changed.length} changed`];
  if (diff.added.length) lines.push(`  added: ${diff.added.slice(0, limit).join(', ')}${diff.added.length > limit ? ', …' : ''}`);
  if (diff.removed.length) lines.push(`  removed: ${diff.removed.slice(0, limit).join(', ')}${diff.removed.length > limit ? ', …' : ''}`);
  for (const { id, changes } of diff.changed.slice(0, limit)) lines.push(`  ~ ${id}: ${changes.join('; ')}`);
  if (diff.changed.length > limit) lines.push(`  … and ${diff.changed.length - limit} more changed`);
  for (const id of report?.stale ?? []) lines.push(`  ⚠ stale override: ${id} is no longer scraped; remove it from overrides/${diff.provider}.ts`);
  for (const rule of report?.unusedRules ?? []) lines.push(`  ⚠ rule matches no model: ${rule}`);
  return lines;
}

/** Merge and write some catalogs; returns the diffs. */
export async function generate(names?: readonly string[], opts: { check?: boolean; quiet?: boolean } = {}): Promise<Array<{ diff: CatalogDiff; report: MergeReport }>> {
  const results: Array<{ diff: CatalogDiff; report: MergeReport }> = [];
  const openrouter = await readScraped('openrouter') ?? [];
  // OpenRouter's catalog with its overrides: the embedding sizes its descriptions don't state are there
  const sized = mergeOverrides(openrouter, await loadOverrides('openrouter')).models;
  const masked = await maskedTransformers(path.join(SRC, 'transformers/replicate'));
  for (const { provider, exportName } of CATALOGS) {
    if (names?.length && !names.includes(provider)) continue;
    const scraped = await readScraped(provider);
    if (!scraped) {
      if (!opts.quiet) console.log(`- ${provider}: no scraped/${provider}.json; run npm run models:refresh -- ${provider}`);
      continue;
    }
    const overrides = await loadOverrides(provider);
    const { models: merged, report } = mergeOverrides(scraped, overrides);
    const models = fillImageMasks(provider, fillFromOpenRouter(provider, merged, openrouter, sized), masked);
    models.sort((a, b) => a.id.localeCompare(b.id));
    const before = await currentModels(provider, exportName);
    const diff = diffCatalog(provider, before, models);
    results.push({ diff, report });
    if (!opts.quiet) for (const line of formatDiff(diff, report)) console.log(line);
    if (!opts.check) {
      await fs.writeFile(path.join(SRC, `models/${provider}.ts`), generateModelTS(models, exportName), 'utf-8');
    }
  }
  if (!opts.check) {
    await fs.writeFile(path.join(SRC, 'models/index.ts'), generateModelsIndexTS(), 'utf-8');
    await fs.writeFile(path.join(SRC, 'index.ts'), generateMainIndexTS(), 'utf-8');
  }
  return results;
}

// CLI
if (process.argv[1]?.endsWith('generate.ts')) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const names = args.filter(a => !a.startsWith('--'));
  generate(names, { check }).then(results => {
    const changed = results.some(r => r.diff.added.length || r.diff.removed.length || r.diff.changed.length);
    if (check && changed) {
      console.error('\n✗ src/models is out of date with scraped/ + overrides/: run npm run models:merge');
      process.exitCode = 1;
    } else if (!check) {
      console.log('\n✓ src/models regenerated');
    }
  }).catch(error => {
    console.error('✗ models:merge failed:', error);
    process.exit(1);
  });
}
