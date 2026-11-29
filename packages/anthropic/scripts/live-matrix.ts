/**
 * Live support matrix for the Anthropic API: what every model the Models API
 * lists accepts, measured with real requests. Needs ANTHROPIC_API_KEY.
 *
 *   npx tsx scripts/live-matrix.ts params    # request parameters, raw SDK
 *   npx tsx scripts/live-matrix.ts dialect   # JSON Schema keywords as strict tools / structured output, raw SDK
 *   npx tsx scripts/live-matrix.ts schemas   # @aeye/schema cases end to end through the provider, decoded
 *   npx tsx scripts/live-matrix.ts features  # streaming, vision, PDF, caching, citations, server tools, files, batches...
 *   npx tsx scripts/live-matrix.ts all
 *
 * Options: --models a,b (default: every model listed), --concurrency N (default 6).
 * Results go to live/<part>.json, with the dollars spent (from usage, at list
 * prices); `scripts/live-report.ts` turns them into the measured-support doc.
 */

import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeCost } from '../src/convert';
import { findModel } from '../src/models';
import { anthropicModels } from '../../models/src/models/anthropic';
import { runFeatures } from './live-features';
import { runSchemas } from './live-schemas';
import { DIALECT_CASES, type DialectCase, type DialectMode } from './live-dialect';

const here = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(here, '..', 'live');

const args = process.argv.slice(2);
const part = args.find(arg => !arg.startsWith('--')) ?? 'all';
const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
export const CONCURRENCY = Number(option('concurrency') ?? 6);

export const client = new Anthropic({ maxRetries: 6 });
export const legacyClient = new Anthropic({ maxRetries: 6, defaultHeaders: { 'anthropic-version': '2023-06-01' } });

/** Dollars spent this run, from usage at list prices. */
export const spend = { total: 0, calls: 0 };

export function charge(model: string, usage: Anthropic.Messages.Usage | undefined, batch = false): number {
  const cost = claudeCost(usage, findModel(anthropicModels, model) ?? findModel(anthropicModels, 'claude-opus-5-5'), batch) ?? 0;
  spend.total += cost;
  spend.calls++;
  return cost;
}

/** Run with at most `n` at once. */
export async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }));
  return results;
}

/** An API error's status and message, short. */
export function describeError(e: unknown): { status?: number; error: string } {
  const err = e as { status?: number; error?: { error?: { message?: string } }; message?: string };
  const message = err.error?.error?.message ?? err.message ?? String(e);
  return { status: err.status, error: message.replace(/\s+/g, ' ').slice(0, 400) };
}

export function save(name: string, data: unknown): void {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(data, null, 1) + '\n');
}

/** The models to measure. */
export async function models(): Promise<Anthropic.Models.ModelInfo[]> {
  const listed: Anthropic.Models.ModelInfo[] = [];
  for await (const model of client.models.list({ limit: 1000 })) listed.push(model);
  const only = option('models')?.split(',');
  return only ? listed.filter(model => only.includes(model.id)) : listed;
}

// ============================================================================
// Parameters
// ============================================================================

type Body = Record<string, unknown>;

interface Probe {
  name: string;
  body: Body;
  legacy?: boolean;
  headers?: Record<string, string>;
  /** Checks sent together, split up only when the request is rejected */
  parts?: { name: string; body: Body }[];
}

const say = (text: string) => [{ role: 'user', content: text }];
const tool = { name: 'record', description: 'Records a word.', input_schema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'], additionalProperties: false } };
const tool2 = { name: 'note', description: 'Notes a number.', input_schema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], additionalProperties: false } };
const useTools = say('Record the word "apple" and note the number 7, both at once, using the tools.');

/** Every parameter probe for a model. */
function probes(model: Anthropic.Models.ModelInfo): Probe[] {
  const max = model.max_tokens ?? 64000;
  const base = { max_tokens: 32, messages: say('Reply with OK.') };
  const p = (name: string, body: Body, more: Partial<Probe> = {}): Probe => ({ name, body: { ...base, ...body }, ...more });
  return [
    p('baseline', {}),
    p('temperature=1', { temperature: 1 }),
    p('temperature=0.5', { temperature: 0.5 }),
    p('top_p=0.9', { top_p: 0.9 }),
    p('top_k=5', { top_k: 5 }),
    p('v2023 baseline', {}, { legacy: true }),
    p('v2023 temperature=0.5', { temperature: 0.5 }, { legacy: true }),
    p('v2023 temperature=1', { temperature: 1 }, { legacy: true }),
    p('v2023 top_p=0.9', { top_p: 0.9 }, { legacy: true }),
    p('v2023 top_k=5', { top_k: 5 }, { legacy: true }),
    p('v2023 temperature+top_p', { temperature: 0.5, top_p: 0.9 }, { legacy: true }),
    p('v2023 temperature+adaptive thinking', { temperature: 0.5, thinking: { type: 'adaptive' }, max_tokens: 2000 }, { legacy: true }),
    p('v2023 top_p=0.95+adaptive thinking', { top_p: 0.95, thinking: { type: 'adaptive' }, max_tokens: 2000 }, { legacy: true }),
    p('stop_sequences', { messages: say('Count from 1 to 6, separated by commas.'), stop_sequences: ['4'], max_tokens: 400 }),
    p('max_tokens=model max', { max_tokens: max }),
    p('max_tokens=model max+1', { max_tokens: max + 1 }),
    p('thinking adaptive', { thinking: { type: 'adaptive' }, max_tokens: 2000, messages: say('What is 17*23? Think first.') }),
    p('thinking adaptive summarized', { thinking: { type: 'adaptive', display: 'summarized' }, max_tokens: 2000, messages: say('What is 17*23? Think first.') }),
    p('thinking adaptive omitted', { thinking: { type: 'adaptive', display: 'omitted' }, max_tokens: 2000, messages: say('What is 17*23? Think first.') }),
    p('thinking enabled budget=1024', { thinking: { type: 'enabled', budget_tokens: 1024 }, max_tokens: 2000, messages: say('What is 17*23?') }),
    p('thinking disabled', { thinking: { type: 'disabled' } }),
    p('thinking between_tools', { thinking: { type: 'between_tools' } }),
    p('no thinking field (does it think?)', { max_tokens: 2000, messages: say('What is 17*23? Think first.') }),
    ...(['low', 'medium', 'high', 'xhigh', 'max'] as const).map(effort => p(`effort=${effort}`, { output_config: { effort }, max_tokens: 200 })),
    p('thinking disabled+effort=xhigh', { thinking: { type: 'disabled' }, output_config: { effort: 'xhigh' } }),
    p('thinking disabled+effort=high', { thinking: { type: 'disabled' }, output_config: { effort: 'high' } }),
    p('tool_choice auto', { tools: [tool, tool2], tool_choice: { type: 'auto' }, messages: useTools, max_tokens: 1500 }),
    p('tool_choice any', { tools: [tool, tool2], tool_choice: { type: 'any' }, messages: useTools, max_tokens: 1500 }),
    p('tool_choice tool', { tools: [tool, tool2], tool_choice: { type: 'tool', name: 'record' }, messages: useTools, max_tokens: 1500 }),
    p('tool_choice none', { tools: [tool, tool2], tool_choice: { type: 'none' }, messages: useTools, max_tokens: 200 }),
    p('parallel tools (default)', { tools: [tool, tool2], messages: useTools, max_tokens: 1500 }),
    p('disable_parallel_tool_use', { tools: [tool, tool2], tool_choice: { type: 'auto', disable_parallel_tool_use: true }, messages: useTools, max_tokens: 1500 }),
    p('strict tool', { tools: [{ ...tool, strict: true }], messages: say('Record the word "pear" with the tool.'), max_tokens: 1500 }),
    p('thinking enabled+tool_choice any', { tools: [tool], tool_choice: { type: 'any' }, thinking: { type: 'enabled', budget_tokens: 1024 }, messages: useTools, max_tokens: 2000 }),
    p('output_config.format', { output_config: { format: { type: 'json_schema', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } } }, max_tokens: 1000 }),
    // Parameters every model should take, in one request (split up only if it is rejected)
    { name: 'stacked', body: base, parts: [
      { name: 'system blocks + cache_control 1h', body: { system: [{ type: 'text', text: 'You are terse.' }, { type: 'text', text: 'Answer in English.', cache_control: { type: 'ephemeral', ttl: '1h' } }] } },
      { name: 'top-level cache_control', body: { cache_control: { type: 'ephemeral' } } },
      { name: 'metadata.user_id', body: { metadata: { user_id: 'aeye-live-matrix' } } },
      { name: 'service_tier auto', body: { service_tier: 'auto' } },
      { name: 'inference_geo us', body: { inference_geo: 'us' } },
    ] },
    p('service_tier standard_only', { service_tier: 'standard_only' }),
    p('speed fast', { speed: 'fast' }),
    p('speed fast (beta header)', { speed: 'fast' }, { headers: { 'anthropic-beta': 'fast-mode-2026-02-01' } }),
    p('mid-conversation system message', { messages: [...say('Hello.'), { role: 'system', content: 'Reply with exactly: YES' }] }),
    p('assistant prefill', { messages: [...say('Say a fruit.'), { role: 'assistant', content: 'The fruit is' }] }),
  ];
}

/** Stacked parts: all in one request; on a rejection, halves until the culprit is alone. */
async function runParts(model: string, probe: Probe, parts: NonNullable<Probe['parts']>): Promise<Record<string, unknown>[]> {
  const body = Object.assign({}, probe.body, ...parts.map(part => part.body));
  const result = await runProbe(model, { ...probe, name: parts.map(part => part.name).join(' + '), body, parts: undefined });
  if (result.ok || parts.length === 1) {
    return parts.map(part => ({ ...result, probe: part.name, packed: parts.length }));
  }
  const half = Math.ceil(parts.length / 2);
  return [...await runParts(model, probe, parts.slice(0, half)), ...await runParts(model, probe, parts.slice(half))];
}

async function runProbe(model: string, probe: Probe): Promise<Record<string, unknown>> {
  const sdk = probe.legacy ? legacyClient : client;
  try {
    const message = await sdk.messages.create({ model, ...probe.body } as unknown as Anthropic.Messages.MessageCreateParamsNonStreaming, { timeout: 600_000, headers: probe.headers });
    const thinking = message.content.filter(block => block.type === 'thinking') as Anthropic.Messages.ThinkingBlock[];
    const tools = message.content.filter(block => block.type === 'tool_use');
    return {
      model, probe: probe.name, ok: true,
      stop: message.stop_reason,
      thinking: thinking.length ? thinking.map(t => t.thinking.length) : undefined,
      tools: tools.length || undefined,
      text: message.content.filter(b => b.type === 'text').map(b => (b as Anthropic.Messages.TextBlock).text).join('').slice(0, 80) || undefined,
      tier: message.usage.service_tier, speed: message.usage.speed, geo: message.usage.inference_geo,
      cost: charge(model, message.usage),
    };
  } catch (e) {
    return { model, probe: probe.name, ok: false, ...describeError(e) };
  }
}

async function runParams(list: Anthropic.Models.ModelInfo[]) {
  const jobs = list.flatMap(model => probes(model).map(probe => ({ model: model.id, probe })));
  const results = (await pool(jobs, CONCURRENCY, async job => job.probe.parts ? runParts(job.model, job.probe, job.probe.parts) : [await runProbe(job.model, job.probe)])).flat();
  save('params', { measured: new Date().toISOString(), models: list.map(m => m.id), results });
  console.log(`params: ${results.length} probes, ${results.filter(r => r.ok).length} accepted`);
}

// ============================================================================
// Dialect
// ============================================================================

/** Whether a case must go alone: limits, and shapes that live at the schema root. */
function alone(c: DialectCase): boolean {
  return !!c.alone || !!c.tools || /"$(defs|ref)"|"definitions"/.test(JSON.stringify(c.schema)) || c.schema.type !== 'object' || !!c.modes;
}

/** One request for some cases in a mode: many tools, or one output schema with a property a case. */
function dialectBody(model: string, cases: DialectCase[], mode: DialectMode): Body {
  const base = { model, max_tokens: 1, messages: say('Reply with OK.') };
  if (mode === 'output') {
    const schema = cases.length === 1 ? cases[0].schema : { type: 'object', properties: Object.fromEntries(cases.map((c, i) => [`c${i}`, c.schema])), required: cases.map((_, i) => `c${i}`), additionalProperties: false };
    return { ...base, output_config: { format: { type: 'json_schema', schema } } };
  }
  const schemas = cases.flatMap(c => c.tools ?? [c.schema]);
  return { ...base, tools: schemas.map((schema, i) => ({ name: `t${i}`, description: 'A tool.', input_schema: schema, ...(mode === 'strict tool' ? { strict: true } : {}) })) };
}

/**
 * Check cases in as few requests as possible: send a group, and when it is
 * rejected split it in two until each rejection is down to one case. The
 * requests generate one token, so they cost their input only.
 */
async function checkCases(model: string, cases: DialectCase[], mode: DialectMode, out: Record<string, unknown>[]): Promise<void> {
  try {
    const message = await client.messages.create(dialectBody(model, cases, mode) as unknown as Anthropic.Messages.MessageCreateParamsNonStreaming);
    const cost = charge(model, message.usage);
    for (const c of cases) out.push({ model, case: c.name, mode, ok: true, packed: cases.length, cost: cost / cases.length });
  } catch (e) {
    if (cases.length === 1) {
      out.push({ model, case: cases[0].name, mode, ok: false, ...describeError(e) });
      return;
    }
    const half = Math.ceil(cases.length / 2);
    await checkCases(model, cases.slice(0, half), mode, out);
    await checkCases(model, cases.slice(half), mode, out);
  }
}

async function runDialect(list: Anthropic.Models.ModelInfo[]) {
  const modes: DialectMode[] = ['strict tool', 'output', 'tool'];
  const groups = list.flatMap(model => modes.flatMap(mode => {
    const cases = DIALECT_CASES.filter(c => !c.modes || c.modes.includes(mode));
    const packable = cases.filter(c => !alone(c));
    const size = mode === 'strict tool' ? 20 : 60;
    const packs: DialectCase[][] = [];
    for (let i = 0; i < packable.length; i += size) packs.push(packable.slice(i, i + size));
    return [...packs, ...cases.filter(alone).map(c => [c])].map(pack => ({ model: model.id, mode, pack }));
  }));
  const out: Record<string, unknown>[] = [];
  const before = spend.calls;
  await pool(groups, CONCURRENCY, group => checkCases(group.model, group.pack, group.mode, out));
  save('dialect', { measured: new Date().toISOString(), models: list.map(m => m.id), cases: DIALECT_CASES.map(c => ({ name: c.name, note: c.note })), results: out });
  console.log(`dialect: ${out.length} checks in ${spend.calls - before} paid requests, ${out.filter(r => r.ok).length} accepted`);
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  const list = await models();
  console.log(`models: ${list.map(m => m.id).join(', ')}`);
  const started = spend.total;
  if (part === 'params' || part === 'all') await runParams(list);
  if (part === 'dialect' || part === 'all') await runDialect(list);
  if (part === 'schemas' || part === 'all') await runSchemas(list.map(m => m.id));
  if (part === 'features' || part === 'all') await runFeatures();
  const ledger = path.join(OUT, 'spend.json');
  const prior = fs.existsSync(ledger) ? JSON.parse(fs.readFileSync(ledger, 'utf8')) : { runs: [] };
  prior.runs.push({ at: new Date().toISOString(), part, models: list.length, calls: spend.calls, dollars: Number((spend.total - started).toFixed(4)) });
  prior.total = Number(prior.runs.reduce((n: number, run: { dollars: number }) => n + run.dollars, 0).toFixed(4));
  save('spend', prior);
  console.log(`spent $${(spend.total - started).toFixed(4)} on ${spend.calls} calls (all runs: $${prior.total})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(e => { console.error(e); process.exit(1); });
}
