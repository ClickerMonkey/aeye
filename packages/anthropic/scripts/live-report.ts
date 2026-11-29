/**
 * Turns the live matrix results (live/*.json) into the measured-support doc.
 *
 *   npx tsx scripts/live-report.ts [out.md]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const live = path.join(here, '..', 'live');
const read = (name: string) => { const file = path.join(live, `${name}.json`); return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined; };

const short = (id: string) => id.replace(/^claude-/, '').replace(/-\d{8}$/, '');
const cell = (r: { ok?: boolean; accepted?: boolean; status?: number; stop?: string; thinking?: number[]; tools?: number } | undefined, note = '') =>
  !r ? '' : (r.ok ?? r.accepted) ? `✓${note}` : `✗${r.status ? ` ${r.status}` : ''}`;

function table(models: string[], rows: string[], get: (model: string, row: string) => string): string {
  const head = `| | ${models.map(short).join(' | ')} |\n|---|${models.map(() => '---').join('|')}|`;
  return [head, ...rows.map(row => `| ${row} | ${models.map(m => get(m, row)).join(' | ')} |`)].join('\n');
}

/** Distinct rejection messages by probe. */
function errors(results: Array<{ ok?: boolean; accepted?: boolean; error?: string; model: string }>, key: (r: any) => string): string {
  const byKey = new Map<string, Map<string, string[]>>();
  for (const r of results) {
    if ((r.ok ?? r.accepted) || !r.error) continue;
    const k = key(r);
    const messages = byKey.get(k) ?? new Map<string, string[]>();
    const message = r.error.replace(/'claude-[a-z0-9-]+'/g, "'<model>'").replace(/claude-[a-z0-9-]+/g, '<model>').replace(/\d{4,}/g, 'N');
    messages.set(message, [...messages.get(message) ?? [], short(r.model)]);
    byKey.set(k, messages);
  }
  return [...byKey].map(([k, messages]) => `- **${k}**: ${[...messages].map(([m, models]) => `"${m}" (${models.join(', ')})`).join('; ')}`).join('\n');
}

const parts: string[] = [];
const params = read('params');
if (params) {
  const rows = [...new Set<string>(params.results.map((r: { probe: string }) => r.probe))];
  const find = (m: string, p: string) => params.results.find((r: { model: string; probe: string }) => r.model === m && r.probe === p);
  parts.push(`## Parameters (measured ${params.measured.slice(0, 10)})\n\n✓ accepted, ✗ rejected (status). For accepted thinking probes, \`think\` means the response had a thinking block; for stop sequences, \`stop\` means it stopped on one; for tool probes the number of tool calls.\n\n` +
    table(params.models, rows, (m, p) => {
      const r = find(m, p);
      const note = !r?.ok ? '' : r.thinking ? ' think' : r.stop === 'stop_sequence' ? ' stop' : r.tools ? ` ${r.tools}` : '';
      return cell(r, note);
    }) + `\n\n### Rejections\n\n${errors(params.results, r => r.probe)}`);
}
const dialect = read('dialect');
if (dialect) {
  const rows = [...new Set<string>(dialect.results.map((r: { case: string }) => r.case))];
  for (const mode of ['strict tool', 'output', 'tool']) {
    const results = dialect.results.filter((r: { mode: string }) => r.mode === mode);
    if (!results.length) continue;
    const find = (m: string, c: string) => results.find((r: { model: string; case: string }) => r.model === m && r.case === c);
    parts.push(`## JSON Schema as ${mode === 'output' ? 'structured output (output_config.format)' : mode} (measured ${dialect.measured.slice(0, 10)})\n\n` +
      table(dialect.models, rows.filter(c => results.some((r: { case: string }) => r.case === c)), (m, c) => cell(find(m, c))) +
      `\n\n### Rejections\n\n${errors(results, r => r.case)}`);
  }
}
const schemas = read('schemas');
if (schemas) {
  for (const mode of ['strict tool', 'tool', 'output']) {
    const results = schemas.results.filter((r: { mode: string }) => r.mode === mode);
    if (!results.length) continue;
    const find = (m: string, c: string) => results.find((r: { model: string; case: string }) => r.model === m && r.case === c);
    parts.push(`## @aeye/schema cases as ${mode} (measured ${schemas.measured.slice(0, 10)})\n\n` +
      '✓ decoded and valid; `s` sent strict (tools) or as structured output (output), `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.\n\n' +
      table(schemas.models, schemas.cases, (m, c) => {
        const r = find(m, c);
        if (!r) return '';
        if (!r.accepted) return '✗ 400';
        if (r.called === false) return '–';
        const how = mode === 'output' ? (r.delivered === 'structured' ? ' s' : ' p') : r.strict ? ' s' : '';
        return r.decoded ? `✓${how}` : `✗${how} decode`;
      }) + `\n\n### Problems\n\n${results.filter((r: { accepted: boolean; decoded?: boolean; called?: boolean }) => !r.accepted || (r.called !== false && r.decoded === false)).map((r: any) => `- ${short(r.model)} / ${r.case}: ${r.error ?? r.issue}`).join('\n') || 'None.'}`);
  }
}
const features = read('features');
if (features) {
  parts.push(`## Features (measured ${features.measured.slice(0, 10)})\n\n| Model | Feature | Result |\n|---|---|---|\n` +
    features.results.map((r: { model: string; feature: string; ok: boolean; error?: string }) => `| ${short(r.model)} | ${r.feature} | ${r.ok ? '✓' : `✗ ${r.error}`} |`).join('\n'));
}
const spend = read('spend');
if (spend) {
  parts.push(`## Spend\n\n${spend.runs.map((r: { at: string; part: string; calls: number; dollars: number }) => `- ${r.at.slice(0, 16)} ${r.part}: ${r.calls} metered calls, $${r.dollars}`).join('\n')}\n\nTotal: **$${spend.total}** (from usage, at list prices).`);
}

const out = process.argv[2];
const text = parts.join('\n\n');
if (out) fs.writeFileSync(out, text + '\n');
else console.log(text);
