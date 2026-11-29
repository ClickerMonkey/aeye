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

const HEADER = `# Anthropic API: measured support (2026-11)

Every model the Models API listed for the account on 2026-11-29 (Claude 4.5 through Fable 5.2; the Mythos models are verified-organization only and weren't listed), measured with real requests by \`packages/anthropic/scripts/live-matrix.ts\` (rerun it with \`npm run live:matrix -w @aeye/anthropic -- all\`, then \`npm run live:report -w @aeye/anthropic\`). Raw results: \`packages/anthropic/live/*.json\`.

**Where the results live.** The provider keeps no model table: it reads each model's \`ModelInfo\` (\`providerOptions.anthropic\`, \`supportedParameters\`, \`reasoningEfforts\`, \`schema\`). That data is \`@aeye/models\`' Anthropic catalog: \`packages/models/scraped/anthropic.json\` (what the docs and the Models API say) merged with \`packages/models/overrides/anthropic.ts\` (family defaults, hand corrections, and a \`measured\` block that \`npm run models:measured -- anthropic\` writes from these \`live/*.json\` results; \`live:matrix\` runs it at the end). \`packages/anthropic/src/__tests__/support-table.test.ts\` replays the parameter table against the request builder with that data, and \`wire.test.ts\` checks that nothing a model's data rules out is sent.

Sources the measurements were checked against: [Thinking](https://platform.claude.com/docs/en/build-with-claude/thinking) [ANT-TH], [Effort](https://platform.claude.com/docs/en/build-with-claude/effort) [ANT-EF], [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) [ANT-SO], [Strict tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use) [ANT-ST], [Mid-conversation system messages](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages) [ANT-MS], [Fast mode](https://platform.claude.com/docs/en/build-with-claude/fast-mode) [ANT-FM], [API version 2026-10-21](https://platform.claude.com/docs/en/api/migration-2026-10-21) [ANT-V], [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) [ANT-PR], [Errors](https://platform.claude.com/docs/en/api/errors) [ANT-ER].

## What the measurements changed

- **Sampling** [ANT-V, ANT-TH]: on API version \`2026-10-21\` (the SDK's) \`temperature\`, \`top_p\` and \`top_k\` are 400s on every model ("Extra inputs are not permitted"). On \`2023-06-01\` they work on Claude 4.6 and earlier only (Sonnet/Opus 4.6, Opus/Sonnet/Haiku 4.5), one of \`temperature\` and \`top_p\` at a time, and with thinking on only \`temperature: 1\` and \`top_p\` ≥ 0.95. Newer models answer "\`temperature\` is deprecated for this model". \`supportedParameters\` lists them only for those models on \`2023-06-01\`.
- **Thinking** [ANT-TH]: four kinds of model, matching the docs: always on (Opus 5.5, Fable 5, 5.1, 5.2: \`disabled\` and budgets 400), on by default (Opus 5, Sonnet 5, Haiku 5.5 with \`disabled\`; Sonnet 5.5 with \`between_tools\` only), on request (Opus 4.6–4.8, Sonnet 4.6: omitting \`thinking\` doesn't think), and budget (the 4.5 models: adaptive 400s). \`disabled\` with effort above \`high\` 400s on Opus 5 and Haiku 5.5; the provider sends no effort then.
- **Effort** [ANT-EF]: none on Sonnet 4.5 and Haiku 4.5; low–high on Opus 4.5; low–high and max (no xhigh) on the 4.6 models; all five elsewhere. Clamped per model.
- **Forced tool use**: \`any\`/\`tool\` 400 on Opus 5.5, Sonnet 5.5, Fable 5.1 and 5.2 (Fable 5 takes it); with a thinking budget it 400s everywhere. The provider narrows the tools instead, and drops the budget on a forced turn.
- **Mid-conversation system messages** [ANT-MS]: taken by Opus 4.8+, Sonnet 5 (not in the docs' list, but accepted), Sonnet 5.5, Haiku 5.5 and the Fable models; 400 on Opus 4.7, the 4.6 and the 4.5 models.
- **Prefill**: only the 4.5 models take a conversation that ends with the assistant; the provider adds a "Continue." turn elsewhere.
- **inference_geo**: 400 on the 4.5 models; sent only from 4.6 on.
- **Fast mode** [ANT-FM]: Opus 5.5 and Fable 5.2 without a header; Opus 5 and 4.8 need \`fast-mode-2026-02-01\` (and this account has no fast-mode rate limit for them: 429 "0 fast mode input tokens per minute"); Opus 4.6 accepts it with the header but runs at standard speed.
- **\`max_tokens\`** over a model's limit is a 400; the provider caps it.
- **Strict schemas** [ANT-SO, ANT-ST]: every model takes the same dialect (tables below). Beyond the documented limits (20 strict tools, 24 optional and 16 union parameters across the request), two undocumented ones that differ by model: "The compiled grammar is too large" past about 66 properties **across the whole request** on Opus 4.8 and the 5.x models (6 strict tools of 10 properties pass, 7 don't; no strict tool fits beside a 60-property output) and about 56 on Opus 4.7 and the 4.6 and 4.5 models (5 pass, 6 don't), and "Schema is too complex" past 38 properties in one object of a strict tool (35 on those older models), or past 13 optional properties in one object of structured output. Each model's \`schema\` data carries its own measured numbers (\`limits.requestProperties\`: 64 on the 5.x models measured, 66 on Opus 4.8, 54 on Opus 4.7 and the 4.6 and 4.5 models; \`tools.limits.objectProperties\` 38 or 35; \`output.limits.objectOptionals\` 13; from the \`measured\` block of \`packages/models/overrides/anthropic.ts\`), over \`@aeye/schema\`'s \`anthropic\` base, which keeps the smaller numbers with a margin for a model nobody measured (request total 54 properties, 34 per tool object, 12 optional per output object, the output with its own profile \`anthropic-strict-output\`). The planner sends what doesn't fit non-strict (tools) or as prompt text (output) instead of getting a 400.
- **Also accepted, though the docs say otherwise**: \`minLength\`/\`maxLength\` and \`if\`/\`then\`/\`else\` in strict schemas (whether they are enforced wasn't measured, so the profile still states them in words), \`$ref: '#'\` self-recursion (only \`$defs\` cycles are rejected), and non-object roots for structured output. The profile keeps the documented, conservative choices.
`;

const parts: string[] = [HEADER];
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
const limitRuns = ['limits', 'limits-2', 'limits-3', 'limits-4'].map(read).filter(Boolean);
const limits = limitRuns.length ? { measured: limitRuns[0].measured, results: limitRuns.flatMap(run => run.results) } : undefined;
if (limits) {
  const models = [...new Set<string>(limits.results.map((r: { model: string }) => r.model))];
  const rows = [...new Set<string>(limits.results.map((r: { mode: string; shape: string }) => `${r.mode}: ${r.shape}`))];
  parts.push(`## Strict schema size limits (measured ${limits.measured.slice(0, 10)}, \`scripts/live-limits.ts\`)\n\nThe largest n accepted (binary search, one schema per request), and the error past it.\n\n` +
    table(models, rows, (m, row) => {
      const r = limits.results.find((x: { model: string; mode: string; shape: string }) => x.model === m && `${x.mode}: ${x.shape}` === row);
      return r ? String(r.max) : '';
    }) + `\n\n${[...new Set(limits.results.map((r: { error?: string }) => r.error).filter(Boolean))].map(e => `- "${e}"`).join('\n')}`);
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
