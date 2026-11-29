/**
 * Raw JSON Schema cases, each keyword or shape alone, sent as a strict tool,
 * as strict structured output (`response_format` json_schema strict) and as
 * a non-strict tool, packed: many tools in one request, or many cases as
 * the properties of one output object. A rejection names the tool or the
 * property it blames, which is dropped and the rest resent (or the pack is
 * split when it names none). Requests generate one token.
 *
 * The cases are the Anthropic matrix's (packages/anthropic/scripts/live-dialect.ts)
 * plus OpenAI's documented limits and the keywords its guide lists.
 */

import OpenAI from 'openai';
import { DIALECT_CASES as SHARED, type DialectCase } from '../../anthropic/scripts/live-dialect';
import { budgetLeft, charge, client, CONCURRENCY, describeError, load, option, pool, saveMerged, tokenCost } from './live-matrix';

export type Mode = 'strict tool' | 'output' | 'tool' | 'responses strict tool' | 'responses output' | 'responses tool';

const obj = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false, ...extra,
});
const str = { type: 'string' };
const deep = (depth: number): Record<string, unknown> => depth === 0 ? str : obj({ next: deep(depth - 1) });
const enumOf = (n: number, width = 1) => ({ type: 'string', enum: Array.from({ length: n }, (_, i) => `v${String(i).padStart(width, '0')}`) });

const OPENAI_CASES: DialectCase[] = [
  { name: 'nullable via anyOf null', schema: obj({ a: { anyOf: [str, { type: 'null' }] } }) },
  { name: 'format date/time/duration', schema: obj({ a: { type: 'string', format: 'date' }, b: { type: 'string', format: 'time' }, c: { type: 'string', format: 'duration' } }) },
  { name: 'format hostname/ipv4/ipv6', schema: obj({ a: { type: 'string', format: 'hostname' }, b: { type: 'string', format: 'ipv4' }, c: { type: 'string', format: 'ipv6' } }) },
  { name: 'format uri-reference', schema: obj({ a: { type: 'string', format: 'uri-reference' } }) },
  { name: 'minItems/maxItems 2..4', schema: obj({ a: { type: 'array', items: str, minItems: 2, maxItems: 4 } }) },
  { name: 'minProperties/maxProperties', schema: obj({ a: str }, { minProperties: 1, maxProperties: 3 }) },
  { name: 'contains', schema: obj({ a: { type: 'array', items: str, contains: { const: 'x' } } }) },
  { name: 'dependentRequired', schema: { ...obj({ a: str, b: str }), dependentRequired: { a: ['b'] } } },
  { name: 'const object', schema: obj({ a: { const: { k: 1 } } }) },
  { name: '$ref with sibling description', schema: { ...obj({ a: { $ref: '#/$defs/X', description: 'An X.' } }), $defs: { X: obj({ x: str }) } } },
  { name: '$schema and $id keywords', schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://example.com/s', ...obj({ a: str }) } },
  { name: 'nested additionalProperties omitted', schema: obj({ a: { type: 'object', properties: { b: str }, required: ['b'] } }) },
  { name: 'nested 5 deep', schema: deep(5) },
  { name: 'nested 11 deep', schema: deep(11) },
  { name: 'enum 250 values', schema: obj({ a: enumOf(250) }) },
  { name: 'enum 1000 values', schema: obj({ a: enumOf(1000) }), alone: true },
  { name: 'enum 1001 values', schema: obj({ a: enumOf(1001) }), alone: true },
  { name: 'integer enum', schema: obj({ a: { type: 'integer', enum: [1, 2, 3] } }) },
  { name: 'number minimum/maximum', schema: obj({ a: { type: 'number', minimum: 0.5, maximum: 9.5 } }) },
  { name: 'exclusiveMaximum', schema: obj({ a: { type: 'integer', exclusiveMaximum: 10 } }) },
  { name: 'pattern unicode class', schema: obj({ a: { type: 'string', pattern: '^\\p{L}+$' } }) },
  { name: 'pattern anchors + quantifier', schema: obj({ a: { type: 'string', pattern: '^[A-Z]{2,3}-[0-9]{1,4}$' } }) },
  { name: 'anyOf with null and object', schema: obj({ a: { anyOf: [obj({ x: str }), { type: 'null' }] } }) },
  { name: 'array of arrays', schema: obj({ a: { type: 'array', items: { type: 'array', items: { type: 'integer' } } } }) },
  { name: 'boolean schema true', schema: obj({ a: true }) },
  { name: '128 tools', schema: obj({ a: str }), tools: Array.from({ length: 128 }, () => obj({ a: str })), modes: ['strict tool', 'tool'], alone: true },
  { name: '129 tools', schema: obj({ a: str }), tools: Array.from({ length: 129 }, () => obj({ a: str })), modes: ['strict tool', 'tool'], alone: true },
];

/** Shared cases minus those that are only Anthropic's request limits. */
export const DIALECT_CASES: DialectCase[] = [
  ...SHARED.filter(c => !/^(20|21) (strict|non-strict) tools$/.test(c.name)),
  ...OPENAI_CASES,
];

/** Default models: one or two of each family, the cheap ones. */
const DEFAULT_MODELS = ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-5-nano', 'o3', 'gpt-5.4-nano', 'gpt-5.6-luna', 'gpt-6-luna', 'gpt-6.2-sol'];

/** Whether a case must go alone: limits, and shapes that live at the schema root. */
function alone(c: DialectCase): boolean {
  return !!c.alone || !!c.tools || /"\$(defs|ref|schema|id)"|"definitions"|"(min|max)Properties"|"dependentRequired"/.test(JSON.stringify(c.schema)) || c.schema.type !== 'object' || !!c.modes;
}

/** One request for some cases in a mode. */
function body(model: string, cases: DialectCase[], mode: Mode): Record<string, unknown> {
  const responses = mode.startsWith('responses');
  const base = responses ? { model, max_output_tokens: 16, input: 'Reply with OK.', store: false } : { model, max_completion_tokens: 1, messages: [{ role: 'user', content: 'Reply with OK.' }] };
  if (mode === 'output' || mode === 'responses output') {
    const schema = cases.length === 1 ? cases[0].schema : obj(Object.fromEntries(cases.map((c, i) => [`c${i}`, c.schema])));
    return responses
      ? { ...base, text: { format: { type: 'json_schema', name: 'response', schema, strict: true } } }
      : { ...base, response_format: { type: 'json_schema', json_schema: { name: 'response', schema, strict: true } } };
  }
  const strict = mode !== 'tool' && mode !== 'responses tool';
  const schemas = cases.flatMap(c => c.tools ?? [c.schema]);
  return {
    ...base,
    tools: schemas.map((parameters, i) => responses
      ? { type: 'function', name: `t${i}`, description: 'A tool.', parameters, strict }
      : { type: 'function', function: { name: `t${i}`, description: 'A tool.', parameters, ...(strict ? { strict: true } : {}) } }),
  };
}

/** The case an error blames, by tool index or output property. */
function culprit(cases: DialectCase[], error: { param?: string; error: string }): DialectCase | undefined {
  const tool = /tools\[(\d+)\]/.exec(error.param ?? '')?.[1] ?? /function '?t(\d+)'?/.exec(error.error)?.[1] ?? /'t(\d+)'/.exec(error.error)?.[1];
  if (tool !== undefined) {
    let index = Number(tool);
    for (const c of cases) {
      const n = c.tools?.length ?? 1;
      if (index < n) return cases.length > 1 ? c : undefined;
      index -= n;
    }
  }
  const property = /'c(\d+)'/.exec(error.error)?.[1];
  return property !== undefined && cases.length > 1 ? cases[Number(property)] : undefined;
}

export interface DialectResult { model: string; case: string; mode: Mode; ok: boolean; status?: number; param?: string; error?: string; packed?: number; cost?: number }

/** Models whose Chat Completions refuse function tools while reasoning: their tool checks go with reasoning off. */
const reasoningOff = new Set<string>();
/** ...and of those, the ones that can't turn reasoning off: their tool checks go to Responses. */
const viaResponses = new Set<string>();
const effectiveMode = (model: string, mode: Mode): Mode => viaResponses.has(model) && (mode === 'strict tool' || mode === 'tool') ? (mode === 'tool' ? 'responses tool' as Mode : 'responses strict tool') : mode;

async function checkCases(model: string, cases: DialectCase[], mode: Mode, out: DialectResult[]): Promise<void> {
  let remaining = cases;
  while (remaining.length) {
    budgetLeft();
    try {
      const wire = effectiveMode(model, mode);
      const sent = { ...body(model, remaining, wire), ...(reasoningOff.has(model) && (wire === 'strict tool' || wire === 'tool') ? { reasoning_effort: 'none' } : {}) };
      let dollars: number;
      if (wire.startsWith('responses')) {
        const response = await client.responses.create(sent as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming);
        dollars = tokenCost(model, { input: response.usage?.input_tokens, output: response.usage?.output_tokens });
      } else {
        const completion = await client.chat.completions.create(sent as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);
        dollars = tokenCost(model, { input: completion.usage?.prompt_tokens, output: completion.usage?.completion_tokens });
      }
      const cost = charge(dollars);
      for (const c of remaining) out.push({ model, case: c.name, mode, ok: true, packed: remaining.length, cost: cost / remaining.length });
      return;
    } catch (e) {
      if ((e as Error).message?.startsWith('Budget')) throw e;
      const error = describeError(e);
      if (/Function tools with reasoning_effort are not supported/.test(error.error) && !reasoningOff.has(model)) {
        reasoningOff.add(model);
        continue;
      }
      if (reasoningOff.has(model) && /reasoning_effort/.test(error.error) && /'none'/.test(error.error) && !viaResponses.has(model)) {
        viaResponses.add(model);
        continue;
      }
      // The one generated token ran out on reasoning: the schema itself was taken
      if (error.status === 400 && /Could not finish the message because max_tokens/.test(error.error)) {
        for (const c of remaining) out.push({ model, case: c.name, mode, ok: true, packed: remaining.length, cost: 0 });
        return;
      }
      if (remaining.length === 1) {
        out.push({ model, case: remaining[0].name, mode, ok: false, ...error });
        return;
      }
      const blamed = culprit(remaining, error);
      if (blamed) {
        out.push({ model, case: blamed.name, mode, ok: false, ...error });
        remaining = remaining.filter(c => c !== blamed);
        continue;
      }
      const half = Math.ceil(remaining.length / 2);
      await checkCases(model, remaining.slice(0, half), mode, out);
      await checkCases(model, remaining.slice(half), mode, out);
      return;
    }
  }
}

export async function runDialect(): Promise<void> {
  // How each model takes function tools on Chat Completions, as the params run measured
  const params = load<{ results: Array<{ model: string; api: string; probe: string; ok: boolean }> }>('params')?.results ?? [];
  const took = (model: string, probe: string) => params.some(r => r.model === model && r.api === 'chat' && r.probe === probe && r.ok);
  for (const model of new Set(params.map(r => r.model))) {
    if (took(model, 'tools (parallel default)')) continue;
    if (took(model, 'tools+effort=none')) reasoningOff.add(model);
    else viaResponses.add(model);
  }
  const models = option('models')?.split(',') ?? DEFAULT_MODELS;
  const modes: Mode[] = ['strict tool', 'output', 'tool'];
  const groups = [
    ...models.flatMap(model => modes.map(mode => ({ model, mode }))),
    // The Responses API on one model, to compare
    ...(option('models') ? [] : (['responses strict tool', 'responses output'] as Mode[]).map(mode => ({ model: 'gpt-5.4-nano', mode }))),
  ].flatMap(({ model, mode }) => {
    const base = mode.replace('responses ', '') as Mode;
    const cases = DIALECT_CASES.filter(c => !c.modes || c.modes.includes(base as never));
    const packable = cases.filter(c => !alone(c));
    const size = 40;
    const packs: DialectCase[][] = [];
    for (let i = 0; i < packable.length; i += size) packs.push(packable.slice(i, i + size));
    return [...packs, ...cases.filter(alone).map(c => [c])].map(pack => ({ model, mode, pack }));
  });
  const out: DialectResult[] = [];
  await pool(groups, CONCURRENCY, group => checkCases(group.model, group.pack, group.mode, out));
  const ids = [...new Set(groups.map(g => g.model))];
  saveMerged('dialect', ids, out, { cases: DIALECT_CASES.map(c => ({ name: c.name, note: c.note })) });
  console.log(`dialect: ${out.length} checks, ${out.filter(r => r.ok).length} accepted`);
}
