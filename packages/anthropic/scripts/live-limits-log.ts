/**
 * Turns the lines `live-limits.ts` prints (`<model> <mode> <shape> {json}`)
 * into a live/<name>.json results file, for a run stopped before it saved.
 *
 *   npx tsx scripts/live-limits-log.ts <log> <name>
 */
import fs from 'node:fs';
import { save } from './live-matrix';

const [log, name = 'limits'] = process.argv.slice(2);
const results = fs.readFileSync(log, 'utf8').split('\n').flatMap(line => {
  const match = /^(claude-\S+) (strict tool|output) (.+?) (\{.*\})\s*$/.exec(line);
  return match ? [{ model: match[1], mode: match[2], shape: match[3], ...JSON.parse(match[4]) }] : [];
});
save(name, { measured: fs.statSync(log).mtime.toISOString(), results });
console.log(`${results.length} results`);
