/**
 * The daily workflow's gate: whether this run refreshes the catalog. GitHub's
 * cron is UTC and New York moves between UTC-5 and UTC-4, so the workflow is
 * scheduled at both 04:00 and 05:00 UTC and each run asks whether the feed was
 * already published for today's New York date (its manifest's `generatedAt` on
 * the `models-data` release). The first run of the day refreshes; the other
 * stops. Either slot works, so a late or failed first run is made up by the
 * second. A run that finds the last feed older than yesterday says which days
 * were missed (the workflow opens an issue for it).
 *
 *   node --experimental-strip-types scripts/daily/gate.ts <owner/repo> [event]
 *
 * It writes `run=true|false` and `missed=<days>` to `$GITHUB_OUTPUT` when set.
 * No imports, so it runs under Node's type stripping before `npm ci`.
 */

/** A moment's date in New York (YYYY-MM-DD). */
export function newYorkDate(at: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

/** Days between two YYYY-MM-DD dates (`b` minus `a`). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** The gate's answer. */
export interface GateDecision {
  readonly run: boolean;
  /** Why, in words (the run's log). */
  readonly reason: string;
  /** Days with no feed published before this run (0 when none were missed). */
  readonly missed: number;
}

/**
 * Whether to refresh at `now`, given when the feed was last published
 * (undefined: never, or it couldn't be read). A manual run always refreshes.
 */
export function decide(now: number, publishedAt: string | undefined, event = 'schedule'): GateDecision {
  const today = newYorkDate(now);
  const last = publishedAt === undefined || Number.isNaN(Date.parse(publishedAt)) ? undefined : newYorkDate(Date.parse(publishedAt));
  const missed = last === undefined ? 0 : Math.max(0, daysBetween(last, today) - 1);
  if (event !== 'schedule') return { run: true, reason: `a ${event} run always refreshes`, missed };
  if (last === undefined) return { run: true, reason: 'no published feed was found', missed: 0 };
  if (last >= today) return { run: false, reason: `the feed was already published for ${today} (New York); this run stops`, missed: 0 };
  return { run: true, reason: `the last feed is from ${last}; ${today} (New York) has none yet`, missed };
}

// CLI
if (process.argv[1]?.endsWith('gate.ts')) {
  const [repo, event = 'schedule'] = process.argv.slice(2);
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error('usage: gate.ts <owner/repo> [event]');
    process.exit(2);
  }
  let publishedAt: string | undefined;
  try {
    const response = await fetch(`https://github.com/${repo}/releases/download/models-data/models-v1.manifest.json`, { signal: AbortSignal.timeout(30_000) });
    if (response.ok) {
      const manifest = await response.json() as { generatedAt?: unknown };
      if (typeof manifest.generatedAt === 'string') publishedAt = manifest.generatedAt;
    } else if (response.status !== 404) {
      console.log(`The manifest answered ${response.status}; refreshing to be safe.`);
    }
  } catch (error) {
    console.log(`The manifest couldn't be read (${error instanceof Error ? error.message : String(error)}); refreshing to be safe.`);
  }
  const decision = decide(Date.now(), publishedAt, event);
  console.log(`${decision.run ? 'Refresh' : 'Skip'}: ${decision.reason}.${decision.missed ? ` ${decision.missed} day(s) before today had no feed.` : ''}`);
  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    const fs = await import('node:fs');
    fs.appendFileSync(out, `run=${decision.run}\nmissed=${decision.missed}\nlast=${publishedAt ?? ''}\n`, 'utf-8');
  }
}
