/**
 * Writes the measured support matrix (`docs/measured/gemini-<date>.json`
 * from `npm run matrix`) as Markdown next to it.
 *
 *   npm run matrix:report -- [docs/measured/gemini-2026-11-29.json]
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(__dirname, '../docs/measured');
const file = process.argv[2] ?? path.join(dir, fs.readdirSync(dir).filter(f => /^gemini-.*\.json$/.test(f)).sort().at(-1)!);
const report = JSON.parse(fs.readFileSync(file, 'utf8'));
const models = Object.entries<any>(report.models);
const live = models.filter(([, m]) => m.available === true);
const mark = (v: unknown) => v === 'accepted' ? '✓' : v === undefined ? '' : /^(5\d\d|429) /.test(String(v)) ? '?' : '✗';
const lines: string[] = [];

lines.push(`# Gemini API measured support (${report.date})`, '');
lines.push(`Measured live with \`npm run matrix\` (packages/google/scripts/matrix.ts) on ${report.date}: ${report.calls} calls, about $${report.spend.toFixed(2)} at list prices. ✓ accepted, ✗ refused with 400 (the reason is in the JSON next to this file), ? unanswered (the model was overloaded, 503, or rate limited, 429). "Accepted" doesn't mean honored: the API documents temperature, topP and topK as silently ignored on Gemini 3.6 Flash and newer (https://aistudio.google.com/api-reference/generate-content).`, '');

const unavailable = models.filter(([, m]) => m.available !== true);
if (unavailable.length) {
  lines.push('## Not available to this key', '');
  for (const [id, m] of unavailable) lines.push(`- \`${id}\`: ${m.available ?? m.error}`);
  lines.push('');
}

const table = (title: string, key: string) => {
  const names = [...new Set(live.flatMap(([, m]) => Object.keys(m[key] ?? {})))];
  if (!names.length) return;
  lines.push(`## ${title}`, '');
  lines.push(`| Model | ${names.join(' | ')} |`);
  lines.push(`| --- | ${names.map(() => ':-:').join(' | ')} |`);
  for (const [id, m] of live) {
    if (!m[key]) continue;
    lines.push(`| \`${id}\` | ${names.map(n => mark(m[key][n])).join(' | ')} |`);
  }
  lines.push('');
};
table('Generation parameters', 'params');
table('Thinking', 'thinking');
table('Function calling modes', 'tools');

lines.push('## Explicit caching and token counting', '');
lines.push('| Model | `cachedContents.create` (tiny content) | `countTokens` |', '| --- | --- | --- |');
for (const [id, m] of live) {
  if (m.explicitCaching === undefined) continue;
  const caching = /too small/.test(m.explicitCaching) ? 'supported (refused as too small)' : /not supported|not enabled|unsupported/i.test(m.explicitCaching) ? 'not supported' : m.explicitCaching;
  lines.push(`| \`${id}\` | ${caching} | ${m.countTokens} |`);
}
lines.push('');

const media = models.filter(([, m]) => m.media);
if (media.length) {
  lines.push('## Image, speech and embedding models', '');
  lines.push('One small call each: a 1K image, "Hello there." spoken in Kore, a text (and image) embedding at 256 dimensions.', '');
  lines.push('| Model | Result |', '| --- | --- |');
  for (const [id, m] of media) {
    const { accepted, ...rest } = m.media;
    lines.push(`| \`${id}\` | ${accepted === true ? `✓ ${Object.entries(rest).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')}` : `✗ ${accepted}`} |`);
  }
  lines.push('', 'An image model answering with no image finished with `IMAGE_RECITATION` ("Unable to show the generated image"), which the provider reports as a `GoogleSafetyError` with the API\'s message.', '');
}

const cases = [...new Set(live.flatMap(([, m]) => Object.keys(m.schemas?.json?.output ?? {})))];
if (cases.length) {
  lines.push('## Schemas', '');
  lines.push('Each case rendered by `@aeye/schema` (`GOOGLE_STRICT` for the JSON Schema fields, `GOOGLE_OPENAPI` for the OpenAPI ones), sent as a response schema (all cases as properties of one object) and as function declarations (one per case, all in one call), and the answer decoded with the same rendering. ✓ accepted and decoded, ~ accepted but the answer didn\'t decode, ✗ refused, – not called or not rendered.', '');
  const cell = (o: any) => !o ? '' : o.accepted === true ? (o.decoded ? '✓' : '~') : o.accepted === false ? '✗' : '–';
  for (const mode of ['json', 'openapi']) {
    for (const target of ['output', 'functions']) {
      const label = mode === 'json' ? (target === 'output' ? '`responseJsonSchema`' : '`parametersJsonSchema`') : (target === 'output' ? '`responseSchema`' : '`parameters`');
      lines.push(`### ${label}`, '');
      lines.push(`| Model | ${cases.join(' | ')} |`, `| --- | ${cases.map(() => ':-:').join(' | ')} |`);
      for (const [id, m] of live) {
        const results = m.schemas?.[mode]?.[target];
        if (results) lines.push(`| \`${id}\` | ${cases.map(c => cell(results[c])).join(' | ')} |`);
      }
      lines.push('');
    }
  }
  const issues = live.flatMap(([id, m]) => ['json', 'openapi'].flatMap(mode => ['output', 'functions'].flatMap(target =>
    Object.entries<any>(m.schemas?.[mode]?.[target] ?? {}).filter(([, o]) => o.accepted !== true || !o.decoded).map(([c, o]) => `- \`${id}\` ${mode} ${target} **${c}**: ${o.reason ?? o.issue}`))));
  if (issues.length) {
    lines.push('### Notes', '', ...issues, '');
  }
}

const out = file.replace(/\.json$/, '.md');
fs.writeFileSync(out, lines.join('\n'));
console.log(`Wrote ${out}`);
