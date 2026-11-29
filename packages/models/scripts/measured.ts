/**
 * `npm run models:measured -- <provider>`: turn a provider's live matrix
 * results into exact-id patches and write them into the `measured` block of
 * `overrides/<provider>.ts` (between the `<measured>` markers), then
 * regenerate that provider's models (`models:merge`).
 *
 * Each provider with a live matrix has a reader in `scripts/measured/<provider>.ts`
 * exporting `measure()`, which reads the matrix's committed results (for
 * Anthropic `packages/anthropic/live/*.json`, for Google
 * `packages/google/docs/measured/gemini-*.json`) and says, per model id,
 * only what was measured. A model measured again replaces its entry; models
 * not in the new results keep theirs.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { stringify } from './codegen.js';
import { generate } from './generate.js';
import type { ModelPatch } from '../overrides/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** What a provider's reader returns. */
export interface Measurement {
  /** Where the results came from, e.g. "packages/anthropic/live (2026-11-29)". */
  readonly source: string;
  /** Per model id, what was measured. */
  readonly patches: Record<string, ModelPatch>;
}

const START = '// <measured>';
const END = '// </measured>';

/** Sets in a patch as arrays, so the block is plain data. */
function plain(patch: ModelPatch): unknown {
  return JSON.parse(JSON.stringify(patch, (_k, v) => (v instanceof Set ? [...v] : v)));
}

/**
 * Write patches into the measured block of a provider's overrides file,
 * keeping the entries of models not measured this time.
 *
 * @param provider - The overrides file's provider.
 * @param measurement - The reader's results.
 * @param replace - Drop every previous entry instead of keeping unmeasured ones.
 */
export async function writeMeasured(provider: string, measurement: Measurement, replace = false): Promise<void> {
  const file = path.join(__dirname, `../overrides/${provider}.ts`);
  const text = await fs.readFile(file, 'utf-8');
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start < 0 || end < start) throw new Error(`overrides/${provider}.ts has no ${START} … ${END} block`);
  const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}`) as { overrides: { measured?: Record<string, ModelPatch> } };
  const previous = replace ? {} : mod.overrides.measured ?? {};
  const merged: Record<string, unknown> = {};
  for (const id of [...new Set([...Object.keys(previous), ...Object.keys(measurement.patches)])].sort()) {
    merged[id] = plain(measurement.patches[id] ?? previous[id]);
  }
  const lineStart = text.lastIndexOf('\n', start) + 1;
  const indent = text.slice(lineStart, start);
  // stringify indents nested lines for a model file; here they follow the block's own indent
  const body = (stringify(merged, 2) ?? '{}').replace(/\n {2}/g, '\n').replace(/\n/g, `\n${indent}`);
  const block = `${START} written by \`npm run models:measured -- ${provider}\` from ${measurement.source}; don't edit by hand\n${indent}measured: ${body},\n${indent}`;
  await fs.writeFile(file, text.slice(0, start) + block + text.slice(end), 'utf-8');
  console.log(`✓ overrides/${provider}.ts: measured results for ${Object.keys(measurement.patches).length} models (${measurement.source})`);
}

// CLI
if (process.argv[1]?.endsWith('measured.ts')) {
  const args = process.argv.slice(2);
  const provider = args.find(a => !a.startsWith('--'));
  if (!provider) {
    console.error('usage: npm run models:measured -- <provider> [--replace]');
    process.exit(1);
  }
  (async () => {
    const reader = await import(pathToFileURL(path.join(__dirname, `measured/${provider}.ts`)).href) as { measure: () => Promise<Measurement> };
    await writeMeasured(provider, await reader.measure(), args.includes('--replace'));
    await generate([provider]);
  })().catch(error => {
    console.error('✗ models:measured failed:', error);
    process.exit(1);
  });
}
