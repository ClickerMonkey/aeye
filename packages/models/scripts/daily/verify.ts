/**
 * `npm run models:verify`: build and test the packages that read the catalog
 * with the refreshed data, and when that fails, hold back only the sources
 * that cause it. One source's bad data must not keep every other source's
 * models from going out.
 *
 * 1. Everything together. Passes nearly always, and then nothing changes.
 * 2. When it fails: without any of the new data. A failure there is the code's
 *    (or the machine's), not a source's, and the refresh is refused (exit 1).
 * 3. Then each changed source is added back alone, and kept when it passes. One
 *    that fails is put back as it was at HEAD and named in `--held=<file>`
 *    and `--report=<file>`, as the guard does, so the workflow opens an issue.
 */

import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** The files each source writes. */
export function sourceFiles(source: string): string[] {
  return source === 'ollama'
    ? ['packages/ollama/catalog/scraped.json', 'packages/ollama/src/catalog-data.ts']
    : [`packages/models/scraped/${source}.json`, `packages/models/src/models/${source}.ts`];
}

/** Which sources some changed paths belong to. */
export function changedSources(changed: readonly string[]): string[] {
  const of = (file: string) => file.startsWith('packages/ollama/') ? 'ollama' : /^packages\/models\/(?:scraped|src\/models)\/([\w-]+)\.(?:json|ts)$/.exec(file)?.[1];
  return [...new Set(changed.map(of))].filter((s): s is string => !!s && s !== 'index').sort();
}

/** What isolating the failing sources came to. */
export interface Verified {
  readonly kept: string[];
  readonly held: string[];
}

/**
 * The sources whose data passes `check` together, and those held back, or
 * undefined when it fails with none of them. `check` is given the sources to
 * have new data, and leaves exactly that in place.
 */
export async function isolate(sources: readonly string[], check: (sources: readonly string[]) => Promise<boolean>): Promise<Verified | undefined> {
  if (await check(sources)) return { kept: [...sources], held: [] };
  if (!await check([])) return undefined;
  const kept: string[] = [];
  const held: string[] = [];
  for (const source of sources) {
    if (sources.length > 1 && await check([...kept, source])) kept.push(source);
    else held.push(source);
  }
  return { kept, held };
}

// CLI
if (process.argv[1]?.endsWith('verify.ts')) {
  const arg = (name: string) => process.argv.slice(2).find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
  const read = async (file: string | undefined) => file ? await fs.readFile(file, 'utf-8').catch(() => '') : '';

  const sources = changedSources(git('diff', '--name-only', 'HEAD').split('\n').map(line => line.trim()).filter(Boolean));
  const fresh = new Map<string, Buffer>();
  const before = new Map<string, Buffer>();
  for (const file of sources.flatMap(sourceFiles)) {
    fresh.set(file, await fs.readFile(path.join(ROOT, file)));
    before.set(file, execFileSync('git', ['show', `HEAD:${file}`], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 }));
  }
  const apply = async (use: readonly string[]) => {
    for (const source of sources) {
      for (const file of sourceFiles(source)) await fs.writeFile(path.join(ROOT, file), (use.includes(source) ? fresh : before).get(file)!);
    }
  };
  const result = await isolate(sources, async use => {
    await apply(use);
    console.log(`\n### Building and testing with new data from: ${use.join(', ') || 'no source'}`);
    const shell = process.platform === 'win32' ? 'powershell' : 'pwsh';
    const passed = spawnSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'packages/models/scripts/daily/build-test.ps1'], { cwd: ROOT, stdio: 'inherit' }).status === 0;
    console.log(`### ${passed ? 'Passed' : 'FAILED'} with: ${use.join(', ') || 'no source'}`);
    return passed;
  });
  if (!result) {
    await apply(sources);
    console.error('✗ The build or tests fail without any new data too: the code is broken, not a source');
    process.exit(1);
  }
  await apply(result.kept);
  if (result.held.length) {
    const names = result.held.join(', ');
    const report = arg('report');
    const held = arg('held');
    if (held) await fs.writeFile(held, [...(await read(held)).trim().split(',').filter(Boolean), ...result.held].join(','), 'utf-8');
    if (report) await fs.writeFile(report, `${await read(report)}\nHeld back because the build or tests fail with their new data (the others passed and went on): ${names}. See the run's log.\n`, 'utf-8');
  }
  console.log(`✓ Safe to push${result.held.length ? ` the rest; held back: ${result.held.join(', ')}` : ''}`);
}
