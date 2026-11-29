/**
 * Finds the strict-schema size limits the live API enforces (the documented
 * 20 strict tools, 24 optional and 16 union parameters, and the undocumented
 * grammar size limit), as a strict tool and as structured output, by binary
 * search. Requests generate one token.
 *
 *   npx tsx scripts/live-limits.ts [--models a,b]
 */

import Anthropic from '@anthropic-ai/sdk';
import { charge, client, describeError, save, spend } from './live-matrix';

const args = process.argv.slice(2);
const modelsArg = args[args.indexOf('--models') + 1];
const MODELS = args.includes('--models') ? modelsArg.split(',') : ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5-20251001'];

const str = { type: 'string' };
const object = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const shapes: Record<string, (n: number) => Record<string, unknown>> = {
  'required strings': n => { const p = Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, str])); return object(p, Object.keys(p)); },
  'optional strings': n => object(Object.fromEntries(Array.from({ length: n }, (_, i) => [`o${i}`, str])), []),
  'union properties': n => { const p = Object.fromEntries(Array.from({ length: n }, (_, i) => [`u${i}`, { anyOf: [str, { type: 'integer' }] }])); return object(p, Object.keys(p)); },
  'enum properties (10 values)': n => { const p = Object.fromEntries(Array.from({ length: n }, (_, i) => [`e${i}`, { type: 'string', enum: Array.from({ length: 10 }, (_, j) => `v${j}`) }])); return object(p, Object.keys(p)); },
  'nested objects (3 strings each)': n => { const p = Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, object({ a: str, b: str, c: str }, ['a', 'b', 'c'])])); return object(p, Object.keys(p)); },
  'two objects of n required strings': n => { const inner = () => { const p = Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, str])); return object(p, Object.keys(p)); }; return object({ a: inner(), b: inner() }, ['a', 'b']); },
  'n required + 6 optional strings': n => object({ ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, str])), ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`o${i}`, str])) }, Array.from({ length: n }, (_, i) => `p${i}`)),
  'optional strings in nested objects (2 each)': n => object(Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, object({ a: str, b: str }, [])])), Array.from({ length: n }, (_, i) => `n${i}`)),
};
const only = process.argv.includes('--shapes') ? process.argv[process.argv.indexOf('--shapes') + 1].split('|') : undefined;
for (const name of Object.keys(shapes)) if (only && !only.includes(name)) delete shapes[name];

async function accepted(model: string, mode: 'strict tool' | 'output', schema: Record<string, unknown>): Promise<true | string> {
  const body = {
    model, max_tokens: 1, messages: [{ role: 'user', content: 'Reply with OK.' }],
    ...(mode === 'output' ? { output_config: { format: { type: 'json_schema', schema } } } : { tools: [{ name: 't', description: 'A tool.', input_schema: schema, strict: true }] }),
  };
  try {
    const message = await client.messages.create(body as unknown as Anthropic.Messages.MessageCreateParamsNonStreaming);
    charge(model, message.usage);
    return true;
  } catch (e) {
    return describeError(e).error;
  }
}

/** The largest n accepted in [lo, hi], with the error just above it. */
async function largest(model: string, mode: 'strict tool' | 'output', shape: (n: number) => Record<string, unknown>, lo: number, hi: number) {
  let good = 0;
  let error: string | undefined;
  if ((await accepted(model, mode, shape(hi))) === true) return { max: `>= ${hi}` };
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const result = await accepted(model, mode, shape(mid));
    if (result === true) { good = mid; lo = mid + 1; } else { error = result; hi = mid - 1; }
  }
  return { max: good, error };
}

async function main() {
  const results: Record<string, unknown>[] = [];
  const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'limits';
  for (const model of MODELS) {
    for (const mode of ['strict tool', 'output'] as const) {
      for (const [name, shape] of Object.entries(shapes)) {
        const found = await largest(model, mode, shape, 1, 300);
        results.push({ model, mode, shape: name, ...found });
        console.log(model, mode, name, JSON.stringify(found));
      }
    }
    // Saved as each model finishes, so a stopped run keeps what it measured
    save(out, { measured: new Date().toISOString(), results });
  }
  console.log(`spent $${spend.total.toFixed(4)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
