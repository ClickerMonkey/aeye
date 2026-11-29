/**
 * Turns the live matrix results (live/*.json) into the tables of the
 * measured-support doc: everything after the hand-written findings, which
 * stay as they are (the doc's text up to `<!-- tables -->`).
 *
 *   npx tsx scripts/live-report.ts [doc.md]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const live = path.join(here, '..', 'live');
const read = (name: string) => { const file = path.join(live, `${name}.json`); return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined; };

const MARK = '<!-- tables: written by `npm run live:report -w @aeye/openai`; edit above this line -->';
const short = (id: string) => id.replace(/^gpt-/, '').replace(/-transcribe/, '-tr');

type Row = { ok?: boolean; accepted?: boolean; status?: number; tools?: number; finish?: string; tier?: string; reasoning?: number };
const cell = (r: Row | undefined, note = '') => !r ? '' : (r.ok ?? r.accepted) ? `✓${note}` : `✗${r.status ? ` ${r.status}` : ''}`;

function table(models: string[], rows: string[], get: (model: string, row: string) => string): string {
  const head = `| | ${models.map(short).join(' | ')} |\n|---|${models.map(() => '---').join('|')}|`;
  return [head, ...rows.map(row => `| ${row} | ${models.map(m => get(m, row)).join(' | ')} |`)].join('\n');
}

/** Distinct rejection messages by row, with the models that gave each. */
function errors(results: Array<{ ok?: boolean; accepted?: boolean; error?: string; model: string }>, key: (r: any) => string): string {
  const byKey = new Map<string, Map<string, string[]>>();
  for (const r of results) {
    if ((r.ok ?? r.accepted) || !r.error) continue;
    const k = key(r);
    const messages = byKey.get(k) ?? new Map<string, string[]>();
    const message = r.error.replace(/'(gpt|o\d|chat|text|whisper|tts)[\w.-]*'/g, "'<model>'").replace(/\b(gpt-[\w.-]+|o3(-pro)?|chat-latest)\b/g, '<model>').replace(/\d{4,}/g, 'N');
    messages.set(message, [...messages.get(message) ?? [], short(r.model)]);
    byKey.set(k, messages);
  }
  return [...byKey].map(([k, messages]) => `- **${k}**: ${[...messages].map(([m, models]) => `"${m}" (${models.join(', ')})`).join('; ')}`).join('\n');
}

const parts: string[] = [];
const params = read('params');
if (params) {
  for (const api of ['chat', 'responses'] as const) {
    const results = params.results.filter((r: { api: string }) => r.api === api);
    const rows = [...new Set<string>(results.map((r: { probe: string }) => r.probe))];
    const find = (m: string, p: string) => results.find((r: { model: string; probe: string }) => r.model === m && r.probe === p);
    parts.push(`## ${api === 'chat' ? 'Chat Completions' : 'Responses'} parameters (measured ${params.measured.slice(0, 10)})\n\n` +
      '✓ accepted, ✗ rejected (status). Notes on accepted probes: the number of tool calls, `r` reasoning tokens used, `L` it ran out of tokens (a 400 "Could not finish the message" counts as taken), the tier it ran on when not the default.\n\n' +
      table(params.models, rows, (m, p) => {
        const r = find(m, p);
        const note = !r?.ok ? '' : `${r.tools ? ` ${r.tools}` : ''}${r.reasoning ? ' r' : ''}${/length|incomplete/.test(r.finish ?? '') ? ' L' : ''}${r.tier && r.tier !== 'default' ? ` ${r.tier}` : ''}`;
        return cell(r, note);
      }) + `\n\n### Rejections\n\n${errors(results, r => r.probe)}`);
  }
}
const media = read('media');
if (media) {
  for (const kind of ['embed', 'speech', 'transcribe', 'image', 'edit']) {
    const results = media.results.filter((r: { kind: string }) => r.kind === kind);
    if (!results.length) continue;
    const models = [...new Set<string>(results.map((r: { model: string }) => r.model))];
    const rows = [...new Set<string>(results.map((r: { probe: string }) => r.probe))];
    const find = (m: string, p: string) => results.find((r: { model: string; probe: string }) => r.model === m && r.probe === p);
    parts.push(`## Media: ${kind} (measured ${media.measured.slice(0, 10)})\n\n` + table(models, rows, (m, p) => cell(find(m, p))) + `\n\n### Rejections\n\n${errors(results, r => r.probe)}`);
  }
}
const dialect = read('dialect');
if (dialect) {
  const rows = [...new Set<string>(dialect.results.map((r: { case: string }) => r.case))];
  for (const mode of ['strict tool', 'output', 'tool', 'responses strict tool', 'responses output']) {
    const results = dialect.results.filter((r: { mode: string }) => r.mode === mode);
    if (!results.length) continue;
    const models = [...new Set<string>(results.map((r: { model: string }) => r.model))];
    const find = (m: string, c: string) => results.find((r: { model: string; case: string }) => r.model === m && r.case === c);
    parts.push(`## JSON Schema as ${mode === 'output' ? 'strict structured output (response_format json_schema)' : mode} (measured ${dialect.measured.slice(0, 10)})\n\n` +
      table(models, rows.filter(c => results.some((r: { case: string }) => r.case === c)), (m, c) => cell(find(m, c))) +
      `\n\n### Rejections\n\n${errors(results, r => r.case)}`);
  }
}
const limits = read('limits');
if (limits) {
  const models = [...new Set<string>(limits.results.map((r: { model: string }) => r.model))];
  const rows = [...new Set<string>(limits.results.map((r: { mode: string; shape: string }) => `${r.mode}: ${r.shape}`))];
  parts.push(`## Strict schema size limits (measured ${limits.measured.slice(0, 10)}, \`live-matrix.ts limits\`)\n\nThe largest n accepted (binary search, one schema per request; \`≥\` the top of the range searched), and the errors past it.\n\n` +
    table(models, rows, (m, row) => {
      const r = limits.results.find((x: { model: string; mode: string; shape: string }) => x.model === m && `${x.mode}: ${x.shape}` === row);
      return r ? `${r.above ? '≥ ' : ''}${r.max}` : '';
    }) + `\n\n${[...new Set(limits.results.map((r: { error?: string }) => r.error?.replace(/\d{2,}/g, 'N')).filter(Boolean))].map(e => `- "${e}"`).join('\n')}`);
}
const schemas = read('schemas');
if (schemas) {
  for (const mode of ['strict tool', 'tool', 'output']) {
    const results = schemas.results.filter((r: { mode: string }) => r.mode === mode);
    if (!results.length) continue;
    const find = (m: string, c: string) => results.find((r: { model: string; case: string }) => r.model === m && r.case === c);
    parts.push(`## @aeye/schema cases as ${mode} (measured ${schemas.measured.slice(0, 10)})\n\n` +
      '✓ decoded and valid; `s` sent strict (tools) or as strict structured output (output), `n` structured but not strict, `p` the schema went in the prompt; `–` not called; ✗ rejected or failed to decode.\n\n' +
      table(schemas.models, schemas.cases, (m, c) => {
        const r = find(m, c);
        if (!r) return '';
        if (!r.accepted) return '✗ 400';
        if (r.called === false) return '–';
        const how = mode === 'output' ? (r.delivered === 'strict' ? ' s' : r.delivered === 'structured' ? ' n' : ' p') : r.strict ? ' s' : '';
        return r.decoded ? `✓${how}` : `✗${how} decode`;
      }) + `\n\n### Problems\n\n${results.filter((r: { accepted: boolean; decoded?: boolean; called?: boolean }) => !r.accepted || (r.called !== false && r.decoded === false)).map((r: any) => `- ${short(r.model)} / ${r.case}: ${r.error ?? r.issue}`).join('\n') || 'None.'}`);
  }
}
const features = read('features');
if (features) {
  parts.push(`## Features (measured ${features.measured.slice(0, 10)})\n\n| Model | Feature | Result |\n|---|---|---|\n` +
    features.results.map((r: { model: string; feature: string; ok: boolean; error?: string }) => `| ${r.model} | ${r.feature} | ${r.ok ? '✓' : `✗ ${String(r.error).replace(/\|/g, '/')}`} |`).join('\n'));
}
const spend = read('spend');
if (spend) {
  parts.push(`## Spend\n\n${spend.runs.map((r: { at: string; part: string; calls: number; dollars: number }) => `- ${r.at.slice(0, 16)} ${r.part}: ${r.calls} metered calls, $${r.dollars}`).join('\n')}\n\nTotal: **$${spend.total}** (from usage, at list prices; image, speech and transcription estimated).`);
}

const out = process.argv[2];
const tables = parts.join('\n\n');
if (out) {
  const doc = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  const head = doc.includes(MARK) ? doc.slice(0, doc.indexOf(MARK)) : doc ? `${doc.trimEnd()}\n\n` : '';
  fs.writeFileSync(out, `${head}${MARK}\n\n${tables}\n`);
} else {
  console.log(tables);
}
