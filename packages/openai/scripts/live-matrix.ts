/**
 * Live support matrix for the OpenAI API: what every model the Models API
 * lists accepts, measured with real requests. Needs OPENAI_API_KEY.
 *
 *   npx tsx scripts/live-matrix.ts params    # chat request parameters on Chat Completions and Responses, raw SDK
 *   npx tsx scripts/live-matrix.ts media     # embeddings, speech, transcription, image parameters, raw SDK
 *   npx tsx scripts/live-matrix.ts dialect   # JSON Schema keywords as strict tools / strict output / tools, raw SDK
 *   npx tsx scripts/live-matrix.ts limits    # strict schema size limits by binary search, raw SDK
 *   npx tsx scripts/live-matrix.ts schemas   # @aeye/schema cases end to end through the provider, decoded
 *   npx tsx scripts/live-matrix.ts features  # every operation end to end through the provider
 *   npx tsx scripts/live-matrix.ts all
 *
 * Options: --models a,b (default: every chat model listed that @aeye/models
 * has, dated snapshots included with --snapshots), --concurrency N (default 8),
 * --budget D (stop at D dollars this run, default 12).
 *
 * Requests are packed to keep the count down: parameters that should be
 * independent go in one request, and a rejected request drops the parameter
 * the error names (`error.param`), or is split in two when it names none, so
 * every parameter gets its own verdict for one paid call. A 400 costs
 * nothing. Results go to live/<part>.json with the dollars spent (from usage,
 * at list prices); `scripts/live-report.ts` turns them into the doc.
 */

import OpenAI from 'openai';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelInfo } from '@aeye/ai';
import type { Usage } from '@aeye/core';
import { openaiModels } from '../../models/src/models/openai';
import { openaiModelOptions } from '../src/models';
import { dataURL, pdf, png, wav } from './fixtures';

const here = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(here, '..', 'live');

const args = process.argv.slice(2);
const part = args.find(arg => !arg.startsWith('--')) ?? 'all';
export const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
export const CONCURRENCY = Number(option('concurrency') ?? 8);
const BUDGET = Number(option('budget') ?? 12);

export const client = new OpenAI({ maxRetries: 6, timeout: 600_000 });

/** Dollars spent this run, from usage at list prices. */
export const spend = { total: 0, calls: 0 };

export const infoOf = (id: string): ModelInfo | undefined => openaiModels.find(m => m.id === id);

/** Guard against a runaway run. */
export function budgetLeft(): void {
  if (spend.total >= BUDGET) throw new Error(`Budget of $${BUDGET} reached ($${spend.total.toFixed(4)})`);
}

/** Price multiplier of a service tier (flex is half price, priority about double). */
const TIER_SCALE: Record<string, number> = { flex: 0.5, priority: 2, fast: 2 };

/** Dollars for token counts at the model's list prices. */
export function tokenCost(id: string, counts: { input?: number; cached?: number; output?: number; audioInput?: number; audioOutput?: number }, tier?: string | null): number {
  const p = infoOf(id)?.pricing ?? {};
  const text = p.text ?? { input: 5, output: 30 };
  const input = (counts.input ?? 0) - (counts.cached ?? 0) - (counts.audioInput ?? 0);
  const output = (counts.output ?? 0) - (counts.audioOutput ?? 0);
  const dollars = (
    input * (text.input ?? 5) + (counts.cached ?? 0) * (text.cached ?? (text.input ?? 5) / 10) + output * (text.output ?? 30) +
    (counts.audioInput ?? 0) * (p.audio?.input ?? 40) + (counts.audioOutput ?? 0) * (p.audio?.output ?? 80)
  ) / 1e6;
  return dollars * (TIER_SCALE[tier ?? ''] ?? 1);
}

/** Dollars for a @aeye `Usage` (what the provider returns). */
export function usageCost(id: string, usage: Usage | undefined): number {
  if (!usage) return 0;
  const t = usage.text ?? {};
  return tokenCost(id, {
    input: (t.input ?? 0) + (t.cached ?? 0) + (t.cacheWrite ?? 0) + (usage.audio?.input ?? 0),
    cached: t.cached,
    output: (t.output ?? 0) + (usage.reasoning?.output ?? 0) + (usage.audio?.output ?? 0),
    audioInput: usage.audio?.input, audioOutput: usage.audio?.output,
  });
}

/** Adds a call's dollars to the run. */
export function charge(dollars: number): number {
  spend.total += dollars;
  spend.calls++;
  return dollars;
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

/** An API error's status, named parameter and message, short and without secrets. */
export function describeError(e: unknown): { status?: number; param?: string; code?: string; error: string } {
  const err = e as { status?: number; param?: string | null; code?: string | null; error?: { message?: string }; message?: string };
  const message = (err.error?.message ?? err.message ?? String(e))
    .replace(/sk-[A-Za-z0-9_\-*]{6,}/g, 'sk-…')
    .replace(/\s+/g, ' ').slice(0, 400);
  return { status: err.status, param: err.param ?? undefined, code: err.code ?? undefined, error: message };
}

export function save(name: string, data: unknown): void {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(data, null, 1) + '\n');
}

export function load<T>(name: string): T | undefined {
  const file = path.join(OUT, `${name}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as T : undefined;
}

/** A run on some models replaces their results in a part's file and keeps the others'. */
export function saveMerged<R extends { model: string }>(name: string, ids: string[], results: R[], extra: Record<string, unknown> = {}): void {
  const prior = load<{ models: string[]; results: R[] }>(name) ?? { models: [], results: [] };
  const models = [...prior.models.filter(id => !ids.includes(id)), ...ids];
  save(name, { measured: new Date().toISOString(), models, ...extra, results: [...prior.results.filter(r => !ids.includes(r.model)), ...results] });
}

const DATED = /-\d{4}-\d{2}-\d{2}$/;

/** The listed models of some capability that @aeye/models has. */
export async function listed(capability: string): Promise<string[]> {
  const ids: string[] = [];
  for await (const model of client.models.list()) ids.push(model.id);
  const only = option('models')?.split(',');
  return ids.sort()
    .filter(id => only ? only.includes(id) : true)
    .filter(id => infoOf(id)?.capabilities.has(capability as never))
    .filter(id => only || args.includes('--snapshots') || !DATED.test(id));
}

// ============================================================================
// Parameters
// ============================================================================

type Body = Record<string, unknown>;
type Api = 'chat' | 'responses';

interface Part {
  name: string;
  body: Body;
  /** Request keys the part sets (an error naming one of these blames the part); default: the body's keys */
  keys?: string[];
}

interface Probe {
  name: string;
  api: Api;
  body: Body;
  /** Checks sent together, peeled apart only when the request is rejected */
  parts?: Part[];
}

export interface ParamResult {
  model: string; api: Api; probe: string; ok: boolean;
  status?: number; param?: string; error?: string;
  finish?: string; reasoning?: number; effort?: string; tools?: number; text?: string; tier?: string; logprobs?: boolean; audio?: boolean;
  packed?: number; cost?: number;
}

const say = (text: string) => [{ role: 'user', content: text }];
const fnTool = (name: string, description: string, properties: Body, strict?: boolean) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }, ...(strict ? { strict: true } : {}) } });
const tools = [fnTool('record', 'Records a word.', { word: { type: 'string' } }), fnTool('note', 'Notes a number.', { n: { type: 'integer' } })];
const rTools = tools.map(t => ({ type: 'function', ...t.function }));
const useTools = 'Record the word "apple" and note the number 7, both at once, using the tools.';
const okSchema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const TIERS = ['auto', 'default', 'flex', 'priority', 'fast', 'scale'] as const;

const IMAGE = dataURL('image/png', png(32, 32, [220, 20, 20]));
const PDF = dataURL('application/pdf', pdf('The secret word is PELICAN.'));
const WAV = wav(0.5).toString('base64');

/** The chat (Chat Completions) sampling settings, packed. */
const chatSampling = (): Part[] => [
  { name: 'temperature=0.5', body: { temperature: 0.5 } },
  { name: 'top_p=0.9', body: { top_p: 0.9 } },
  { name: 'frequency_penalty', body: { frequency_penalty: 0.1 } },
  { name: 'presence_penalty', body: { presence_penalty: 0.1 } },
  { name: 'logit_bias', body: { logit_bias: { '1734': -1 } } },
  { name: 'logprobs+top_logprobs', body: { logprobs: true, top_logprobs: 2 } },
  { name: 'seed', body: { seed: 7 } },
  { name: 'stop', body: { stop: ['zzzz'] } },
];

/** Every chat probe for a model, on both APIs. */
function probes(info: ModelInfo): Probe[] {
  const max = info.maxOutputTokens ?? 16384;
  // Audio models take a request only with audio in or out, so their probes all ask for audio output
  const audio = info.capabilities.has('audio') ? { modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'wav' } } : {};
  const base = { max_completion_tokens: audio.modalities ? 200 : 16, messages: say('Reply with OK.'), ...audio };
  const c = (name: string, body: Body, parts?: Part[]): Probe => ({ name, api: 'chat', body: { ...base, ...body }, parts });
  const rBase = { max_output_tokens: 16, input: 'Reply with OK.', store: false };
  const r = (name: string, body: Body, parts?: Part[]): Probe => ({ name: `responses ${name}`, api: 'responses', body: { ...rBase, ...body }, parts });
  const responsesOnly = openaiModelOptions(info).responsesOnly;

  const chat: Probe[] = responsesOnly ? [c('baseline', {})] : [
    c('baseline', {}),
    c('max_tokens (legacy)', { max_completion_tokens: undefined, max_tokens: 16 }),
    c('temperature=1', { temperature: 1 }),
    c('sampling', {}, chatSampling()),
    c('sampling+effort=none', { reasoning_effort: 'none' }, chatSampling()),
    c('sampling+effort=low', { reasoning_effort: 'low' }, chatSampling()),
    c('misc', {}, [
      { name: 'verbosity=low', body: { verbosity: 'low' } },
      { name: 'prompt_cache_key', body: { prompt_cache_key: 'aeye-live-matrix' } },
      { name: 'safety_identifier', body: { safety_identifier: 'aeye-live-matrix' } },
      { name: 'store=false', body: { store: false } },
      { name: 'moderation', body: { moderation: { model: 'omni-moderation-latest' } } },
      { name: 'n=1', body: { n: 1 } },
    ]),
    c('verbosity=high', { verbosity: 'high' }),
    c('metadata without store', { metadata: { run: 'aeye' } }),
    ...EFFORTS.map(effort => c(`effort=${effort}`, { reasoning_effort: effort })),
    ...TIERS.map(tier => c(`service_tier=${tier}`, { service_tier: tier })),
    c('developer message', { messages: [{ role: 'developer', content: 'Be terse.' }, ...say('Reply with OK.')] }),
    c('system message', { messages: [{ role: 'system', content: 'Be terse.' }, ...say('Reply with OK.')] }),
    c('user name', { messages: [{ role: 'user', name: 'phil', content: 'Reply with OK.' }] }),
    c('prompt_cache_breakpoint {}', { messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK.', prompt_cache_breakpoint: {} }] }] }),
    c('prompt_cache_breakpoint explicit', { messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK.', prompt_cache_breakpoint: { mode: 'explicit' } }] }] }),
    c('max_completion_tokens=model max', { max_completion_tokens: max }),
    c('max_completion_tokens=model max+1', { max_completion_tokens: max + 1 }),
    c('image input', { messages: [{ role: 'user', content: [{ type: 'text', text: 'What color is this? One word.' }, { type: 'image_url', image_url: { url: IMAGE, detail: 'low' } }] }] }),
    c('pdf input', { messages: [{ role: 'user', content: [{ type: 'text', text: 'What is the secret word? One word.' }, { type: 'file', file: { file_data: PDF, filename: 'secret.pdf' } }] }], max_completion_tokens: 64 }),
    c('audio input', { messages: [{ role: 'user', content: [{ type: 'text', text: 'Describe this sound in two words.' }, { type: 'input_audio', input_audio: { data: WAV, format: 'wav' } }] }] }),
    c('audio output', { modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'wav' }, messages: say('Say OK.'), max_completion_tokens: 200 }),
    c('tools (parallel default)', { tools, messages: say(useTools), max_completion_tokens: 600 }),
    c('parallel_tool_calls=false', { tools, parallel_tool_calls: false, messages: say(useTools), max_completion_tokens: 600 }),
    c('tool_choice required', { tools, tool_choice: 'required', messages: say(useTools), max_completion_tokens: 600 }),
    c('tool_choice named', { tools, tool_choice: { type: 'function', function: { name: 'record' } }, messages: say(useTools), max_completion_tokens: 600 }),
    c('tool_choice allowed_tools', { tools, tool_choice: { type: 'allowed_tools', allowed_tools: { mode: 'required', tools: [{ type: 'function', function: { name: 'note' } }] } }, messages: say(useTools), max_completion_tokens: 600 }),
    c('tool_choice none', { tools, tool_choice: 'none', messages: say(useTools), max_completion_tokens: 32 }),
    c('strict tool', { tools: [fnTool('record', 'Records a word.', { word: { type: 'string' } }, true)], messages: say('Record the word "pear" with the tool.'), max_completion_tokens: 600 }),
    c('tools+effort=low', { tools, reasoning_effort: 'low', messages: say(useTools), max_completion_tokens: 600 }),
    c('tools+effort=none', { tools, reasoning_effort: 'none', messages: say(useTools), max_completion_tokens: 600 }),
    c('json_schema strict', { response_format: { type: 'json_schema', json_schema: { name: 'response', schema: okSchema, strict: true } }, max_completion_tokens: 200 }),
    c('json_schema non-strict', { response_format: { type: 'json_schema', json_schema: { name: 'response', schema: okSchema } }, max_completion_tokens: 200 }),
    c('json_object', { response_format: { type: 'json_object' }, messages: say('Reply with a JSON object {"ok": true}.'), max_completion_tokens: 200 }),
  ];

  const rSampling = (): Part[] => [
    { name: 'temperature=0.5', body: { temperature: 0.5 } },
    { name: 'top_p=0.9', body: { top_p: 0.9 } },
    { name: 'top_logprobs', body: { top_logprobs: 2, include: ['message.output_text.logprobs'] }, keys: ['top_logprobs', 'include'] },
  ];
  const responses: Probe[] = [
    r('baseline', {}),
    r('sampling', {}, rSampling()),
    r('sampling+effort=none', { reasoning: { effort: 'none' } }, rSampling()),
    r('sampling+effort=low', { reasoning: { effort: 'low' } }, rSampling()),
    r('misc', {}, [
      { name: 'verbosity=low', body: { text: { verbosity: 'low' } }, keys: ['text'] },
      { name: 'prompt_cache_key', body: { prompt_cache_key: 'aeye-live-matrix' } },
      { name: 'safety_identifier', body: { safety_identifier: 'aeye-live-matrix' } },
      { name: 'metadata', body: { metadata: { run: 'aeye' } } },
      { name: 'truncation=auto', body: { truncation: 'auto' } },
      { name: 'moderation', body: { moderation: { model: 'omni-moderation-latest' } } },
    ]),
    r('include reasoning.encrypted_content', { include: ['reasoning.encrypted_content'] }),
    ...EFFORTS.map(effort => r(`effort=${effort}`, { reasoning: { effort } })),
    ...(['auto', 'concise', 'detailed'] as const).map(summary => r(`summary=${summary}`, { reasoning: { summary }, input: 'What is 17*23?', max_output_tokens: 400 })),
    r('reasoning.mode=pro', { reasoning: { mode: 'pro' } }),
    r('reasoning.context=all_turns', { reasoning: { context: 'all_turns' } }),
    ...(['flex', 'priority', 'fast'] as const).map(tier => r(`service_tier=${tier}`, { service_tier: tier })),
    r('tools+effort=low', { tools: rTools, reasoning: { effort: 'low' }, input: useTools, max_output_tokens: 600 }),
    r('strict tool', { tools: [{ ...rTools[0], strict: true }], input: 'Record the word "pear" with the tool.', max_output_tokens: 600 }),
    r('parallel_tool_calls=false', { tools: rTools, parallel_tool_calls: false, input: useTools, max_output_tokens: 600 }),
    r('json_schema strict', { text: { format: { type: 'json_schema', name: 'response', schema: okSchema, strict: true } }, max_output_tokens: 200 }),
    r('image input', { input: [{ role: 'user', content: [{ type: 'input_text', text: 'What color is this? One word.' }, { type: 'input_image', image_url: IMAGE, detail: 'low' }] }] }),
    r('prompt_cache_breakpoint explicit', { input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.', prompt_cache_breakpoint: { mode: 'explicit' } }] }] }),
    r('max_output_tokens=model max+1', { max_output_tokens: max + 1 }),
    r('tool_search (deferred tools)', { tools: [{ ...rTools[0], defer_loading: true }, { type: 'tool_search' }], input: 'Record the word "plum" with the record tool.', max_output_tokens: 600 }),
    r('custom tool (regex grammar)', { tools: [{ type: 'custom', name: 'set_code', description: 'Sets a code.', format: { type: 'grammar', syntax: 'regex', definition: '^[A-Z]{3}-\\d{3}$' } }], tool_choice: 'required', input: 'Set the code ABC-123.', max_output_tokens: 600 }),
  ];
  // On the priciest models (pro) every probe only checks acceptance: 16 output tokens
  const pricey = (info.pricing.text?.output ?? 0) > 60;
  return pricey ? [...chat, ...responses].map(p => p.api === 'responses' && p.name !== 'responses max_output_tokens=model max+1' ? { ...p, body: { ...p.body, max_output_tokens: 16 } } : p) : [...chat, ...responses];
}

/** The parameter an error blames, as a top-level request key. */
const blamed = (param: string | undefined) => param?.split(/[.[]/)[0];

/** Stacked parts: all in one request; a rejection drops the part the error names, or splits the rest in two. */
async function runParts(model: string, probe: Probe, parts: Part[]): Promise<ParamResult[]> {
  const out: ParamResult[] = [];
  let remaining = parts;
  while (remaining.length) {
    const body = Object.assign({}, probe.body, ...remaining.map(p => p.body));
    const result = await runProbe(model, { ...probe, body, parts: undefined });
    if (result.ok) {
      return [...out, ...remaining.map(p => ({ ...result, probe: `${probe.name}: ${p.name}`, packed: remaining.length }))];
    }
    const key = blamed(result.param);
    const culprit = remaining.find(p => (p.keys ?? Object.keys(p.body)).includes(key ?? '\0'))
      ?? remaining.find(p => (p.keys ?? Object.keys(p.body)).some(k => result.error?.includes(`'${k}'`)));
    if (culprit) {
      out.push({ ...result, probe: `${probe.name}: ${culprit.name}` });
      remaining = remaining.filter(p => p !== culprit);
      continue;
    }
    if (remaining.length === 1) return [...out, { ...result, probe: `${probe.name}: ${remaining[0].name}` }];
    const half = Math.ceil(remaining.length / 2);
    return [...out, ...await runParts(model, probe, remaining.slice(0, half)), ...await runParts(model, probe, remaining.slice(half))];
  }
  return out;
}

async function runProbe(model: string, probe: Probe): Promise<ParamResult> {
  budgetLeft();
  const body = Object.fromEntries(Object.entries({ model, ...probe.body }).filter(([, v]) => v !== undefined));
  try {
    if (probe.api === 'chat') {
      const completion = await client.chat.completions.create(body as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);
      const choice = completion.choices[0];
      const u = completion.usage;
      return {
        model, api: probe.api, probe: probe.name, ok: true,
        finish: choice?.finish_reason, reasoning: u?.completion_tokens_details?.reasoning_tokens || undefined,
        tools: choice?.message.tool_calls?.length || undefined,
        text: choice?.message.content?.slice(0, 60) || undefined,
        tier: completion.service_tier ?? undefined,
        logprobs: choice?.logprobs ? true : undefined,
        audio: choice?.message.audio ? true : undefined,
        cost: charge(tokenCost(model, { input: u?.prompt_tokens, cached: u?.prompt_tokens_details?.cached_tokens, output: u?.completion_tokens, audioInput: u?.prompt_tokens_details?.audio_tokens, audioOutput: u?.completion_tokens_details?.audio_tokens }, completion.service_tier)),
      };
    }
    const response = await client.responses.create(body as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming);
    const u = response.usage;
    const calls = response.output.filter(item => item.type === 'function_call').length;
    const message = response.output.find(item => item.type === 'message') as OpenAI.Responses.ResponseOutputMessage | undefined;
    const reasoning = response.output.find(item => item.type === 'reasoning') as OpenAI.Responses.ResponseReasoningItem | undefined;
    const content = message?.content[0];
    return {
      model, api: probe.api, probe: probe.name, ok: true,
      finish: response.status === 'incomplete' ? `incomplete:${response.incomplete_details?.reason}` : response.status,
      reasoning: u?.output_tokens_details?.reasoning_tokens || undefined,
      tools: calls || undefined,
      text: (reasoning?.summary?.length ? `[summary] ${reasoning.summary[0].text}` : response.output_text)?.slice(0, 60) || undefined,
      tier: response.service_tier ?? undefined,
      effort: response.reasoning?.effort ?? undefined,
      logprobs: content?.type === 'output_text' && content.logprobs?.length ? true : undefined,
      cost: charge(tokenCost(model, { input: u?.input_tokens, cached: u?.input_tokens_details?.cached_tokens, output: u?.output_tokens }, response.service_tier)),
    };
  } catch (e) {
    if ((e as Error).message?.startsWith('Budget')) throw e;
    const error = describeError(e);
    // A reasoning model that ran out of its tiny token budget: the request itself was taken
    if (error.status === 400 && /Could not finish the message because max_tokens or model output limit was reached/.test(error.error)) {
      return { model, api: probe.api, probe: probe.name, ok: true, finish: 'length (400)' };
    }
    return { model, api: probe.api, probe: probe.name, ok: false, ...error };
  }
}

async function runParams(ids: string[]) {
  // --probes a|b runs only those probes and keeps every other result
  const only = option('probes')?.split('|');
  const jobs = ids.flatMap(id => probes(infoOf(id)!).filter(probe => !only || only.includes(probe.name)).map(probe => ({ model: id, probe })));
  const before = spend.total;
  const results = (await pool(jobs, CONCURRENCY, async job => job.probe.parts ? runParts(job.model, job.probe, job.probe.parts) : [await runProbe(job.model, job.probe)])).flat();
  if (only) {
    const prior = load<{ models: string[]; results: ParamResult[] }>('params') ?? { models: [], results: [] };
    const redone = (r: ParamResult) => ids.includes(r.model) && only.some(p => r.probe === p || r.probe.startsWith(`${p}: `));
    save('params', { measured: new Date().toISOString(), models: [...new Set([...prior.models, ...ids])], results: [...prior.results.filter(r => !redone(r)), ...results] });
  } else {
    saveMerged('params', ids, results);
  }
  console.log(`params: ${results.length} probes on ${ids.length} models, ${results.filter(r => r.ok).length} accepted, $${(spend.total - before).toFixed(4)}`);
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  const started = spend.total;
  const chatModels = await listed('chat');
  console.log(`chat models: ${chatModels.join(', ')}`);
  try {
    if (part === 'params' || part === 'all') await runParams(chatModels);
    if (part === 'media' || part === 'all') await (await import('./live-media')).runMedia();
    if (part === 'dialect' || part === 'all') await (await import('./live-dialect')).runDialect();
    if (part === 'limits' || part === 'all') await (await import('./live-limits')).runLimits();
    if (part === 'schemas' || part === 'all') await (await import('./live-schemas')).runSchemas();
    if (part === 'features' || part === 'all') await (await import('./live-features')).runFeatures();
  } finally {
    const ledger = load<{ runs: Array<{ dollars: number }>; total?: number }>('spend') ?? { runs: [] };
    ledger.runs.push({ at: new Date().toISOString(), part, models: option('models') ?? 'listed', calls: spend.calls, dollars: Number((spend.total - started).toFixed(4)) } as never);
    ledger.total = Number(ledger.runs.reduce((n, run) => n + run.dollars, 0).toFixed(4));
    save('spend', ledger);
    console.log(`spent $${(spend.total - started).toFixed(4)} on ${spend.calls} calls (all runs: $${ledger.total})`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(e => { console.error(describeError(e).error); process.exit(1); });
}
