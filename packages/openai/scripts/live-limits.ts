/**
 * Finds the strict-schema size limits the live API enforces, as a strict
 * tool and as strict structured output, by binary search (one schema per
 * request, one generated token): the documented "up to 5000 object
 * properties total, with up to 10 levels of nesting", 120,000 characters of
 * names and values, 1,000 enum values, and 15,000 characters for an enum
 * over 250 values; then whether the property limit is per schema or per
 * request (several strict tools, and tools beside an output).
 *
 *   npx tsx scripts/live-matrix.ts limits [--models a,b]
 */

import OpenAI from 'openai';
import { budgetLeft, charge, describeError, load, option, save, tokenCost } from './live-matrix';

// Few retries: a model that answers big schemas with a 500 (gpt-6-luna) would otherwise stall the search
const client = new OpenAI({ maxRetries: 1, timeout: 180_000 });

const DEFAULT_MODELS = ['gpt-4o-mini', 'gpt-5.4-nano', 'gpt-6-luna'];

type Schema = Record<string, unknown>;
const str = { type: 'string' };
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const props = (n: number, value: (i: number) => unknown = () => str, name = (i: number) => `p${i}`) => object(Object.fromEntries(Array.from({ length: n }, (_, i) => [name(i), value(i)])));
const enumOf = (n: number, width: number) => ({ type: 'string', enum: Array.from({ length: n }, (_, i) => `${i}`.padStart(width, 'v')) });
const deep = (n: number): Schema => n === 0 ? str : object({ next: deep(n - 1) });

/** Each shape: the schema for n, and the range searched. */
const SHAPES: Record<string, { make: (n: number) => Schema; lo: number; hi: number }> = {
  'properties (flat, required strings)': { make: n => props(n), lo: 1, hi: 8000 },
  'properties (100 objects of n strings)': { make: n => props(100, () => props(n)), lo: 1, hi: 80 },
  'nesting depth (objects)': { make: n => deep(n), lo: 1, hi: 40 },
  'nesting depth (arrays of objects)': { make: n => { let s: Schema = str; for (let i = 0; i < n; i++) s = object({ a: { type: 'array', items: s } }); return s; }, lo: 1, hi: 40 },
  'one enum of n values': { make: n => props(1, () => enumOf(n, 4)), lo: 1, hi: 4000 },
  'enum values over n properties of 10': { make: n => props(n, () => enumOf(10, 3)), lo: 1, hi: 400 },
  'chars of a 251-value enum (n per value)': { make: n => props(1, () => enumOf(251, n)), lo: 1, hi: 200 },
  'chars of a 250-value enum (n per value)': { make: n => props(1, () => enumOf(250, n)), lo: 1, hi: 600 },
  'chars of property names (n names of 100 chars)': { make: n => props(n, () => str, i => `p${i}`.padEnd(100, 'x')), lo: 1, hi: 3000 },
  'union properties (anyOf string|integer)': { make: n => props(n, () => ({ anyOf: [str, { type: 'integer' }] })), lo: 1, hi: 6000 },
};

type Mode = 'strict tool' | 'output';

async function accepted(model: string, mode: Mode, schemas: Schema[], output?: Schema): Promise<true | string> {
  budgetLeft();
  const tools = mode === 'strict tool' ? schemas : [];
  const format = mode === 'output' ? schemas[0] : output;
  // Chat Completions takes function tools from the newer models only with reasoning off
  // (as the params run measured: effort=none taken on Chat Completions)
  const off = tools.length && load<{ results: Array<{ model: string; probe: string; api: string; ok: boolean }> }>('params')?.results.some(r => r.model === model && r.api === 'chat' && r.probe === 'effort=none' && r.ok) ? { reasoning_effort: 'none' } : {};
  const body = {
    model, max_completion_tokens: 1, ...off, messages: [{ role: 'user', content: 'Reply with OK.' }],
    ...(tools.length ? { tools: tools.map((parameters, i) => ({ type: 'function', function: { name: `t${i}`, description: 'A tool.', parameters, strict: true } })) } : {}),
    ...(format ? { response_format: { type: 'json_schema', json_schema: { name: 'response', schema: format, strict: true } } } : {}),
  };
  try {
    const completion = await client.chat.completions.create(body as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);
    charge(tokenCost(model, { input: completion.usage?.prompt_tokens, output: completion.usage?.completion_tokens }));
    return true;
  } catch (e) {
    if ((e as Error).message?.startsWith('Budget')) throw e;
    const { status, error } = describeError(e);
    // The one generated token ran out on reasoning: the schema itself was taken
    if (status === 400 && /Could not finish the message because max_tokens/.test(error)) return true;
    // A 429 or 5xx says nothing about the schema: the SDK already retried
    return `${status ?? ''} ${error}`.trim();
  }
}

/** The largest n accepted in [lo, hi], with the error just above it. */
async function largest(test: (n: number) => Promise<true | string>, lo: number, hi: number) {
  let good = lo - 1;
  let error: string | undefined;
  const top = await test(hi);
  if (top === true) return { max: hi, above: true };
  error = top;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const result = await test(mid);
    if (result === true) { good = mid; lo = mid + 1; } else { error = result; hi = mid - 1; }
  }
  return { max: good, error };
}

export interface LimitResult { model: string; mode: string; shape: string; max: number; above?: boolean; error?: string }

export async function runLimits(): Promise<void> {
  const models = option('models')?.split(',') ?? DEFAULT_MODELS;
  const only = option('shapes')?.split('|');
  const prior = load<{ results: LimitResult[] }>('limits')?.results ?? [];
  // A run replaces only what it measures again
  const remeasured = (r: LimitResult) => models.includes(r.model) && (!only || only.includes(r.shape) || (only.includes('tools') && r.shape === 'strict tools (1 property each)'));
  const results: LimitResult[] = prior.filter(r => !remeasured(r));
  await Promise.all(models.map(async model => {
    for (const mode of ['strict tool', 'output'] as const) {
      for (const [shape, { make, lo, hi }] of Object.entries(SHAPES)) {
        if (only && !only.includes(shape)) continue;
        const found = await largest(n => accepted(model, mode, [make(n)]), lo, hi);
        results.push({ model, mode, shape, ...found });
        console.log(model, mode, shape, JSON.stringify(found));
      }
    }
    if (!only || only.includes('tools')) {
      // How many tools one request takes (documented: 128), strict and not
      const one = props(1);
      const strict = await largest(n => accepted(model, 'strict tool', Array.from({ length: n }, () => one)), 1, 2048);
      results.push({ model, mode: 'request', shape: 'strict tools (1 property each)', ...strict });
      console.log(model, 'request tools', JSON.stringify(strict));
    }
    if (!only) {
      // Per schema or per request: strict tools of 1,000 properties each, alone and beside a 3,000-property output
      const thousand = props(1000);
      const tools = await largest(n => accepted(model, 'strict tool', Array.from({ length: n }, () => thousand)), 1, 12);
      results.push({ model, mode: 'request', shape: 'strict tools of 1000 properties', ...tools });
      const beside = await largest(n => accepted(model, 'strict tool', Array.from({ length: n }, () => thousand), props(3000)), 1, 12);
      results.push({ model, mode: 'request', shape: 'strict tools of 1000 properties beside a 3000-property output', ...beside });
      console.log(model, 'request', JSON.stringify({ tools, beside }));
    }
    // Saved as each model finishes, so a stopped run keeps what it measured
    save('limits', { measured: new Date().toISOString(), results });
  }));
  save('limits', { measured: new Date().toISOString(), results });
}
