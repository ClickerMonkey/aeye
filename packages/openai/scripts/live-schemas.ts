/**
 * @aeye/schema cases end to end through the provider, simple to crazy: each
 * case rendered for the model by its rules (`prepareRequest`), sent as a
 * strict tool, a non-strict tool and structured output, and the model's
 * answer decoded and validated through the same plan.
 *
 * Packed to keep requests down: a request carries many tools (the model is
 * asked to call each once, in parallel), and structured output carries a few
 * cases as properties of one object. `<model>@responses` runs the same on
 * the Responses API.
 */

import type { ModelInfo, Request } from '@aeye/ai';
import { extractJSONObject, type ToolDefinition } from '@aeye/core';
import { a } from '@aeye/schema';
import { OpenAIProvider } from '../src/openai';
import { charge, CONCURRENCY, describeError, infoOf, option, pool, saveMerged, usageCost } from './live-matrix';

type Schema = Parameters<typeof a.object>[0][string];

interface SchemaCase {
  name: string;
  schema: Schema;
  /** Sent alone: its size or a limit would skew a packed request */
  alone?: boolean;
  /** A module with named types (refs), bound as it is rather than nested */
  bundle?: { bind(): ToolDefinition['parameters'] };
}

const deep = (n: number): Schema => n === 0 ? a.string() : a.object({ level: a.int(), next: deep(n - 1) });
const many = (n: number, optional = false) => a.object(Object.fromEntries(Array.from({ length: n }, (_, i) => [`field_${i}`, optional ? a.string().optional() : a.string()])));

const Node = a.define({ Node: a.object({ name: a.string(), children: a.array(a.ref('Node')) }) }).result(a.ref('Node'));
const Addresses = a.define({ Address: a.object({ street: a.string(), city: a.string() }) }).result(a.object({ home: a.ref('Address'), work: a.ref('Address').optional() }));
const Expr = a.define({
  Expr: a.discriminatedUnion('op', [
    a.object({ op: a.literal('num'), value: a.number() }),
    a.object({ op: a.literal('add'), left: a.ref('Expr'), right: a.ref('Expr') }),
    a.object({ op: a.literal('neg'), arg: a.ref('Expr') }),
  ]),
}).result(a.object({ expr: a.ref('Expr') }));

export const SCHEMA_CASES: SchemaCase[] = [
  { name: 'primitives', schema: a.object({ s: a.string(), n: a.number(), i: a.int(), b: a.boolean() }) },
  { name: 'enum', schema: a.enum(['red', 'green', 'blue']) },
  { name: 'literals', schema: a.object({ kind: a.literal('fixed'), version: a.literal(2), on: a.literal(true) }) },
  { name: 'nullable and optional', schema: a.object({ x: a.string().nullable(), y: a.string().optional(), z: a.int().nullable().optional() }) },
  { name: 'union', schema: a.union([a.string(), a.number()]) },
  { name: 'discriminated union', schema: a.discriminatedUnion('kind', [a.object({ kind: a.literal('circle'), radius: a.number() }), a.object({ kind: a.literal('square'), side: a.number() })]) },
  { name: 'nested objects', schema: a.object({ user: a.object({ name: a.string(), address: a.object({ city: a.string(), zip: a.string() }) }) }) },
  { name: 'arrays', schema: a.object({ tags: a.array(a.string()), matrix: a.array(a.array(a.int())) }) },
  { name: 'tuple', schema: a.tuple([a.string(), a.int(), a.boolean()]) },
  { name: 'record', schema: a.record(a.int()) },
  { name: 'enum-keyed record', schema: a.record(a.enum(['a', 'b']), a.string()) },
  { name: 'record of objects', schema: a.record(a.object({ qty: a.int(), note: a.string().optional() })) },
  { name: 'recursive', schema: a.object({}), bundle: Node as unknown as SchemaCase['bundle'] },
  { name: 'refs reused', schema: a.object({}), bundle: Addresses as unknown as SchemaCase['bundle'] },
  { name: 'recursive expression union', schema: a.object({}), bundle: Expr as unknown as SchemaCase['bundle'] },
  { name: 'deep nesting (8)', schema: deep(8) },
  { name: 'long descriptions', schema: a.object({ note: a.string().describe('A note. '.repeat(250)), count: a.int().describe('How many, counting carefully. '.repeat(60)) }) },
  { name: 'constraints', schema: a.object({ code: a.string().min(3).max(8).pattern(/^[A-Z]+$/), email: a.string().format('email'), age: a.int().min(0).max(130), picks: a.array(a.string()).min(2).max(4) }) },
  { name: 'formats', schema: a.object({ when: a.string().format('date-time'), day: a.string().format('date'), id: a.string().format('uuid'), host: a.string().format('hostname'), ip: a.string().format('ipv4') }) },
  { name: 'defaults', schema: a.object({ color: a.string().default('blue'), size: a.int().default(3) }) },
  { name: 'array of unions', schema: a.array(a.union([a.string(), a.object({ n: a.int() })])) },
  { name: 'tuple of objects', schema: a.tuple([a.object({ x: a.number() }), a.object({ label: a.string(), tags: a.array(a.string()) })]) },
  { name: 'nullable union of objects', schema: a.object({ pick: a.union([a.object({ a: a.string() }), a.object({ b: a.int() })]).nullable() }) },
  { name: 'empty object', schema: a.object({}) },
  { name: 'any and unknown', schema: a.object({ meta: a.json(), extra: a.unknown() }) },
  { name: 'intersection', schema: a.intersection([a.object({ id: a.string() }), a.object({ score: a.number() })]) },
  { name: 'enum of 300', schema: a.object({ code: a.enum(Array.from({ length: 300 }, (_, i) => `code_${i}`) as [string, ...string[]]) }) },
  { name: '200 properties', schema: many(200), alone: true },
  { name: '60 optional properties', schema: many(60, true), alone: true },
  { name: 'deep nesting (12)', schema: deep(12), alone: true },
];

/** A case as an object, for tools (an input must be an object). */
const asObject = (c: SchemaCase) => (c.schema as { kind?: string }).kind === 'object' ? c.schema : a.object({ value: c.schema });

interface Outcome {
  model: string; mode: string; case: string;
  accepted: boolean; error?: string;
  strict?: boolean; delivered?: string;
  called?: boolean; decoded?: boolean; issue?: string;
}

function toolsFor(cases: SchemaCase[], strict: boolean): ToolDefinition[] {
  return cases.map((c, i) => ({
    name: `case_${i}_${c.name.replace(/\W+/g, '_').slice(0, 30)}`,
    description: `Example tool for the "${c.name}" case: call it with realistic example arguments.`,
    parameters: c.bundle ? c.bundle.bind() : (asObject(c) as unknown as { bind(): ToolDefinition['parameters'] }).bind(),
    strict,
  }));
}

/** The provider with hooks that keep the last params sent. */
function providerFor(api: 'chat' | 'responses', sent: { params?: any }) {
  const keep = { beforeRequest: (_: unknown, params: unknown) => { sent.params = params; } };
  return new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY!, api: api === 'responses' ? 'responses' : 'auto', retry: { maxRetries: 6 }, hooks: { chat: keep, responses: keep } as never });
}

/** A tool as it went out: Chat Completions nests it under `function`. */
const sentTool = (params: any, name: string): { strict?: boolean } | undefined =>
  (params?.tools ?? []).map((t: any) => t.function ?? t).find((t: any) => t.name === name);

async function runToolPack(label: string, info: ModelInfo, api: 'chat' | 'responses', cases: SchemaCase[], strict: boolean, out: Outcome[]) {
  const mode = strict ? 'strict tool' : 'tool';
  const tools = toolsFor(cases, strict);
  const sent: { params?: any } = {};
  const request: Request = {
    messages: [{ role: 'user', content: `Call every one of the ${tools.length} tools exactly once, all in parallel in this one turn, each with realistic example arguments that fit its schema. Don't write any text.` }],
    tools,
    maxTokens: 12000,
  };
  try {
    const response = await providerFor(api, sent).createExecutor()(request, {}, { model: info });
    charge(usageCost(info.id, response.usage));
    const calls = response.toolCalls ?? [];
    tools.forEach((tool, i) => {
      const call = calls.find(c => c.name === tool.name);
      const decoded = call ? tool.plan!.decodeCall(call.name, call.arguments) : undefined;
      out.push({
        model: label, mode, case: cases[i].name, accepted: true, strict: !!sentTool(sent.params, tool.name)?.strict,
        called: !!call, decoded: decoded?.ok, issue: decoded && !decoded.ok ? JSON.stringify((decoded as { error?: unknown }).error ?? decoded).slice(0, 300) : undefined,
      });
    });
  } catch (e) {
    for (const c of cases) out.push({ model: label, mode, case: c.name, accepted: false, error: describeError(e).error });
  }
}

async function runOutputPack(label: string, info: ModelInfo, api: 'chat' | 'responses', cases: SchemaCase[], out: Outcome[]) {
  const shape = Object.fromEntries(cases.map((c, i) => [`case_${i}`, c.schema]));
  const schema = cases.length === 1 ? cases[0].schema : a.object(shape);
  const responseFormat = { type: cases.length === 1 && cases[0].bundle ? cases[0].bundle.bind() : (schema as unknown as { bind(): ToolDefinition['parameters'] }).bind(), strict: true as const, plan: undefined as ToolDefinition['plan'] };
  const sent: { params?: any } = {};
  const request: Request = {
    messages: [{ role: 'user', content: 'Give a realistic example value that fits the required output.' }],
    responseFormat,
    maxTokens: 12000,
  };
  try {
    const response = await providerFor(api, sent).createExecutor()(request, {}, { model: info });
    charge(usageCost(info.id, response.usage));
    const parsed = responseFormat.plan?.output?.parseText(extractJSONObject(response.content));
    const format = sent.params?.response_format ?? sent.params?.text?.format;
    const delivered = format?.type === 'json_schema' ? ((format.json_schema?.strict ?? format.strict) ? 'strict' : 'structured') : 'prompt';
    for (const c of cases) {
      out.push({ model: label, mode: 'output', case: c.name, accepted: true, delivered, decoded: parsed?.ok, issue: parsed && !parsed.ok ? `${response.finishReason}: ${JSON.stringify((parsed as { error?: unknown }).error ?? parsed).slice(0, 200)} | content: ${response.content.slice(0, 120)}` : undefined });
    }
  } catch (e) {
    for (const c of cases) out.push({ model: label, mode: 'output', case: c.name, accepted: false, error: describeError(e).error });
  }
}

const chunk = <T>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

const DEFAULT_MODELS = ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-5-nano', 'o3', 'gpt-5.4-nano', 'gpt-5.4-nano@responses', 'gpt-5.6-luna', 'gpt-6-luna', 'gpt-6.2-sol'];

export async function runSchemas(): Promise<void> {
  const labels = option('models')?.split(',') ?? DEFAULT_MODELS;
  const packed = SCHEMA_CASES.filter(c => !c.alone);
  const alone = SCHEMA_CASES.filter(c => c.alone);
  const outputPacked = packed.filter(c => !c.bundle);
  const outputAlone = packed.filter(c => c.bundle);
  const out: Outcome[] = [];
  const jobs = labels.flatMap(label => {
    const [id, apiName] = label.split('@');
    const info = infoOf(id)!;
    const api = apiName === 'responses' ? 'responses' as const : 'chat' as const;
    return [
      ...chunk(packed, 12).flatMap(cases => [() => runToolPack(label, info, api, cases, true, out), () => runToolPack(label, info, api, cases, false, out)]),
      ...alone.flatMap(c => [() => runToolPack(label, info, api, [c], true, out), () => runOutputPack(label, info, api, [c], out)]),
      ...chunk(outputPacked, 5).map(cases => () => runOutputPack(label, info, api, cases, out)),
      ...outputAlone.map(c => () => runOutputPack(label, info, api, [c], out)),
    ];
  });
  await pool(jobs, CONCURRENCY, job => job());
  saveMerged('schemas', labels, out as never, { cases: SCHEMA_CASES.map(c => c.name) });
  console.log(`schemas: ${out.length} outcomes, ${out.filter(o => o.accepted).length} accepted, ${out.filter(o => o.decoded).length} decoded`);
}
