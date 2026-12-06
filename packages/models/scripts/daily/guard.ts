/**
 * `npm run models:guard`: whether a daily refresh is safe to push. It compares
 * each `scraped/<provider>.json` in the working tree with the one at a git
 * revision (HEAD by default) and refuses when:
 *
 * - a file outside the data files changed (`scraped/`, `src/models/`), or
 * - a source suddenly stopped listing more than its share of its models
 *   (`MODELS_DROP_LIMIT`, 15% by default, and more than `MODELS_DROP_MIN`, 3),
 *   which points to a broken scrape rather than real removals.
 *
 * It writes a Markdown summary to `--report=<file>` either way (the commit
 * message on success, the issue body on refusal) and exits 1 on refusal.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ModelInfo } from '@aeye/ai';
import { fromJSON, isMissing } from '../scraped.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE = path.join(__dirname, '../..');

/** The paths (from the repo root) a daily refresh may change. */
export const DATA_PATHS = ['packages/models/scraped/', 'packages/models/src/models/'];

/** One source's change between two snapshots. */
export interface SourceChange {
  readonly provider: string;
  /** Models it listed before (not already missing). */
  readonly before: number;
  /** Models it lists now. */
  readonly now: number;
  readonly added: string[];
  /** Models it listed before and no longer does (now kept as deprecated). */
  readonly dropped: string[];
  /** Models it lists again after they were missing. */
  readonly back: string[];
}

/** What changed in one source. */
export function sourceChange(provider: string, before: readonly ModelInfo[], after: readonly ModelInfo[]): SourceChange {
  const listedBefore = new Set(before.filter(m => !isMissing(m)).map(m => m.id));
  const missingBefore = new Set(before.filter(isMissing).map(m => m.id));
  const listedNow = new Set(after.filter(m => !isMissing(m)).map(m => m.id));
  return {
    provider, before: listedBefore.size, now: listedNow.size,
    added: [...listedNow].filter(id => !listedBefore.has(id) && !missingBefore.has(id)).sort(),
    dropped: [...listedBefore].filter(id => !listedNow.has(id)).sort(),
    back: [...listedNow].filter(id => missingBefore.has(id)).sort(),
  };
}

/** Why a source's change looks like a broken scrape, or undefined when it looks real. */
export function dropProblem(change: SourceChange, limit = 0.15, min = 3): string | undefined {
  if (change.before > 0 && change.now === 0) return `${change.provider} lists no models at all (it listed ${change.before})`;
  if (change.dropped.length > min && change.dropped.length > change.before * limit) {
    return `${change.provider} stopped listing ${change.dropped.length} of its ${change.before} models at once (over ${Math.round(limit * 100)}%)`;
  }
  return undefined;
}

/** Changed paths outside the data files. */
export function strayPaths(changed: readonly string[], allowed: readonly string[] = DATA_PATHS): string[] {
  return changed.filter(file => !allowed.some(prefix => file.startsWith(prefix)));
}

const list = (ids: readonly string[], limit = 30) => ids.length ? `${ids.slice(0, limit).map(id => `\`${id}\``).join(', ')}${ids.length > limit ? `, … (${ids.length - limit} more)` : ''}` : '';

/** A Markdown summary of the changes. */
export function summary(changes: readonly SourceChange[], problems: readonly string[]): string {
  const lines: string[] = [];
  for (const c of changes) {
    if (!c.added.length && !c.dropped.length && !c.back.length) continue;
    lines.push(`- **${c.provider}** (${c.now} listed): +${c.added.length} new, ${c.dropped.length} no longer listed (kept, deprecated), ${c.back.length} back`);
    if (c.added.length) lines.push(`  - new: ${list(c.added)}`);
    if (c.dropped.length) lines.push(`  - deprecated: ${list(c.dropped)}`);
    if (c.back.length) lines.push(`  - back: ${list(c.back)}`);
  }
  if (!lines.length) lines.push('- No models added or removed; prices, limits and other details may have changed.');
  if (problems.length) lines.unshift('Refused:', ...problems.map(p => `- ${p}`), '', 'Changes the scrape would have made:');
  return lines.join('\n') + '\n';
}

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: PACKAGE, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
}

// CLI
if (process.argv[1]?.endsWith('guard.ts')) {
  const args = process.argv.slice(2);
  const arg = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const rev = arg('rev') ?? 'HEAD';
  const report = arg('report');
  const limit = Number(process.env.MODELS_DROP_LIMIT ?? 0.15);
  const min = Number(process.env.MODELS_DROP_MIN ?? 3);

  const problems: string[] = [];
  const root = git(['rev-parse', '--show-toplevel']).trim();
  // Content changes only (a line-ending difference alone isn't one), and new files
  const changed = [
    ...git(['diff', '--name-only', rev]).split('\n'),
    ...git(['ls-files', '--others', '--exclude-standard', '--full-name', root]).split('\n'),
  ].map(line => line.trim()).filter(Boolean);
  const stray = strayPaths(changed);
  if (stray.length) problems.push(`files outside the data files changed: ${stray.join(', ')}`);

  const changes: SourceChange[] = [];
  for (const file of (await fs.readdir(path.join(PACKAGE, 'scraped'))).filter(f => f.endsWith('.json')).sort()) {
    const provider = file.replace(/\.json$/, '');
    const rel = path.relative(root, path.join(PACKAGE, 'scraped', file)).replace(/\\/g, '/');
    let before: ModelInfo[] = [];
    try {
      before = fromJSON(JSON.parse(git(['show', `${rev}:${rel}`])));
    } catch {
      before = [];
    }
    const after = fromJSON(JSON.parse(await fs.readFile(path.join(PACKAGE, 'scraped', file), 'utf-8')));
    const change = sourceChange(provider, before, after);
    changes.push(change);
    const problem = dropProblem(change, limit, min);
    if (problem) problems.push(problem);
  }

  const text = summary(changes, problems);
  if (report) await fs.writeFile(report, text, 'utf-8');
  console.log(text);
  if (problems.length) {
    console.error('✗ Refused: the refresh is not pushed');
    process.exitCode = 1;
  } else {
    console.log('✓ Safe to push');
  }
}
