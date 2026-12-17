/**
 * `npm run models:guard`: whether a daily refresh is safe to push. It compares
 * each `scraped/<provider>.json` in the working tree with the one at a git
 * revision (HEAD by default):
 *
 * - a file outside the data files changed (`scraped/`, `src/models/`, the Ollama catalog's data): the
 *   whole refresh is refused (exit 1);
 * - a source suddenly stopped listing more than its share of its models
 *   (`MODELS_DROP_LIMIT`, 15% by default, and more than `MODELS_DROP_MIN`, 3),
 *   which points to a broken scrape rather than real removals: that source
 *   alone is held back (its `scraped/` and `src/models/` files are put back as
 *   they were at the revision) and the others go on. Its name goes to
 *   `--held=<file>` so the workflow opens an issue.
 *
 * A source whose models are still listed but suddenly lost capabilities, prices or other data, past the same limits, is held
 * back too: its docs pages couldn't be read, or changed shape.
 *
 * A drop someone reviewed and found real is accepted by naming its source in
 * `MODELS_ACCEPT_DROP` (comma-separated; the workflow's `accept_drop` input):
 * its models are then kept as deprecated like any other removal.
 *
 * It writes a Markdown summary to `--report=<file>` either way (the commit
 * message, and the issue body when something was held back or refused).
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ModelInfo } from '@aeye/ai';
import { hasPrice } from '../fill.js';
import { fromJSON, isMissing } from '../scraped.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE = path.join(__dirname, '../..');

/**
 * The paths (from the repo root) a daily refresh may change: the catalog's data, and the Ollama catalog's snapshot and
 * generated file (`npm run catalog:refresh -w @aeye/ollama`; its list and code are not data).
 */
export const DATA_PATHS = ['packages/models/scraped/', 'packages/models/src/models/', 'packages/ollama/catalog/scraped.json', 'packages/ollama/src/catalog-data.ts'];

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
  /** Models it still lists, but with a capability, or all their prices, parameters, efforts or embedding sizes, gone. */
  readonly reduced: string[];
}

/**
 * Whether a model lost a capability, or everything of a kind it had: its prices (an empty `text: {}` is no price),
 * parameters (it would then be sent ones it refuses), reasoning efforts, or embedding sizes.
 */
function lostData(before: ModelInfo, after: ModelInfo): boolean {
  return [...before.capabilities].some(capability => !after.capabilities.has(capability))
    || (hasPrice(before.pricing) && !hasPrice(after.pricing))
    || (!!before.supportedParameters?.size && !after.supportedParameters?.size)
    || (!!before.reasoningEfforts?.length && !after.reasoningEfforts?.length)
    || (!!before.embedding?.dimensions && !after.embedding?.dimensions);
}

/** What changed in one source. */
export function sourceChange(provider: string, before: readonly ModelInfo[], after: readonly ModelInfo[]): SourceChange {
  const listedBefore = new Set(before.filter(m => !isMissing(m)).map(m => m.id));
  const missingBefore = new Set(before.filter(isMissing).map(m => m.id));
  const listedNow = new Set(after.filter(m => !isMissing(m)).map(m => m.id));
  const was = new Map(before.filter(m => !isMissing(m)).map(m => [m.id, m]));
  return {
    provider, before: listedBefore.size, now: listedNow.size,
    added: [...listedNow].filter(id => !listedBefore.has(id) && !missingBefore.has(id)).sort(),
    dropped: [...listedBefore].filter(id => !listedNow.has(id)).sort(),
    back: [...listedNow].filter(id => missingBefore.has(id)).sort(),
    reduced: after.filter(m => !isMissing(m) && was.has(m.id) && lostData(was.get(m.id)!, m)).map(m => m.id).sort(),
  };
}

/** Why a source's change looks like a broken scrape, or undefined when it looks real. */
export function dropProblem(change: SourceChange, limit = 0.15, min = 3): string | undefined {
  if (change.before > 0 && change.now === 0) return `${change.provider} lists no models at all (it listed ${change.before})`;
  if (change.dropped.length > min && change.dropped.length > change.before * limit) {
    return `${change.provider} stopped listing ${change.dropped.length} of its ${change.before} models at once (over ${Math.round(limit * 100)}%)`;
  }
  if (change.reduced.length > min && change.reduced.length > change.before * limit) {
    return `${change.provider} lost capabilities, prices or other data on ${change.reduced.length} of its ${change.before} models at once (over ${Math.round(limit * 100)}%)`;
  }
  return undefined;
}

/** What happens to each source with a suspicious drop: held back, or accepted because someone reviewed it. */
export interface SourcePlan {
  readonly held: { provider: string; problem: string }[];
  readonly accepted: { provider: string; problem: string }[];
}

/** Which sources to hold back, given the ones whose drop was reviewed and accepted. */
export function planSources(changes: readonly SourceChange[], accept: readonly string[] = [], limit = 0.15, min = 3): SourcePlan {
  const plan: SourcePlan = { held: [], accepted: [] };
  for (const change of changes) {
    const problem = dropProblem(change, limit, min);
    if (!problem) continue;
    (accept.includes(change.provider) ? plan.accepted : plan.held).push({ provider: change.provider, problem });
  }
  return plan;
}

/** The sources named in `MODELS_ACCEPT_DROP`; a name that isn't a source is an error (a typo must not pass silently). */
export function acceptedSources(value: string | undefined, sources: readonly string[]): string[] {
  const names = (value ?? '').split(',').map(name => name.trim()).filter(Boolean);
  const unknown = names.filter(name => !sources.includes(name));
  if (unknown.length) throw new Error(`MODELS_ACCEPT_DROP names no source: ${unknown.join(', ')} (sources: ${sources.join(', ')})`);
  return names;
}

/** Changed paths outside the data files. */
export function strayPaths(changed: readonly string[], allowed: readonly string[] = DATA_PATHS): string[] {
  return changed.filter(file => !allowed.some(prefix => file.startsWith(prefix)));
}

const list = (ids: readonly string[], limit = 30) => ids.length ? `${ids.slice(0, limit).map(id => `\`${id}\``).join(', ')}${ids.length > limit ? `, … (${ids.length - limit} more)` : ''}` : '';

/** A Markdown summary of the changes (a held-back source's changes are listed under it, not as made). */
export function summary(changes: readonly SourceChange[], problems: readonly string[], plan: SourcePlan = { held: [], accepted: [] }): string {
  const lines: string[] = [];
  const held = new Set(plan.held.map(h => h.provider));
  for (const c of changes) {
    if (held.has(c.provider)) continue;
    if (!c.added.length && !c.dropped.length && !c.back.length) continue;
    lines.push(`- **${c.provider}** (${c.now} listed): +${c.added.length} new, ${c.dropped.length} no longer listed (kept, deprecated), ${c.back.length} back`);
    if (c.added.length) lines.push(`  - new: ${list(c.added)}`);
    if (c.dropped.length) lines.push(`  - deprecated: ${list(c.dropped)}`);
    if (c.back.length) lines.push(`  - back: ${list(c.back)}`);
  }
  if (!lines.length) lines.push('- No models added or removed; prices, limits and other details may have changed.');
  if (plan.accepted.length) lines.push('', 'Accepted after review (`accept_drop`):', ...plan.accepted.map(a => `- ${a.problem}`));
  if (plan.held.length) {
    lines.push('', 'Held back (kept as they were; the other sources went on):', ...plan.held.map(h => `- ${h.problem}`));
    for (const c of changes.filter(c => held.has(c.provider))) if (c.dropped.length) lines.push(`  - ${c.provider} would have deprecated: ${list(c.dropped)}`);
    for (const c of changes.filter(c => held.has(c.provider))) if (c.reduced.length) lines.push(`  - ${c.provider} models that lost capabilities, prices or other data: ${list(c.reduced)}`);
    lines.push('', 'If the drop is real, run the workflow by hand with `accept_drop` set to the source to take it.');
  }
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
  const heldFile = arg('held');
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
  const files = (await fs.readdir(path.join(PACKAGE, 'scraped'))).filter(f => f.endsWith('.json')).sort();
  const accept = acceptedSources(process.env.MODELS_ACCEPT_DROP, files.map(f => f.replace(/\.json$/, '')));
  for (const file of files) {
    const provider = file.replace(/\.json$/, '');
    const rel = path.relative(root, path.join(PACKAGE, 'scraped', file)).replace(/\\/g, '/');
    let before: ModelInfo[] = [];
    try {
      before = fromJSON(JSON.parse(git(['show', `${rev}:${rel}`])));
    } catch {
      before = [];
    }
    const after = fromJSON(JSON.parse(await fs.readFile(path.join(PACKAGE, 'scraped', file), 'utf-8')));
    changes.push(sourceChange(provider, before, after));
  }

  const plan = planSources(changes, accept, limit, min);
  // a held-back source's snapshot and generated file go back to how they were (the others' stay)
  if (!problems.length) {
    for (const { provider } of plan.held) {
      const paths = [`scraped/${provider}.json`, `src/models/${provider}.ts`].filter(p => {
        try { git(['cat-file', '-e', `${rev}:./${p}`]); return true; } catch { return false; }
      });
      if (paths.length) git(['checkout', rev, '--', ...paths]);
    }
  }
  const text = summary(changes, problems, plan);
  if (report) await fs.writeFile(report, text, 'utf-8');
  if (heldFile) await fs.writeFile(heldFile, plan.held.map(h => h.provider).join(','), 'utf-8');
  console.log(text);
  if (problems.length) {
    console.error('✗ Refused: the refresh is not pushed');
    process.exitCode = 1;
  } else if (plan.held.length) {
    console.log(`✓ Safe to push the rest; held back: ${plan.held.map(h => h.provider).join(', ')}`);
  } else {
    console.log('✓ Safe to push');
  }
}
