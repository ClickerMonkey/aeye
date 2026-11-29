/**
 * @aeye/schema cases end to end through the provider, simple to crazy: each
 * case rendered for the model by its profile (`prepareRequest`), sent as a
 * strict tool, a non-strict tool and structured output, and the model's
 * answer decoded and validated through the same plan.
 *
 * Packed to keep requests down: a request carries many tools (the model is
 * asked to call each once, in parallel), and structured output carries a few
 * cases as properties of one object.
 */

import { anthropicModels } from '../../models/src/models/anthropic';
import type { ModelInfo, Request } from '@aeye/ai';
import { extractJSONObject, type ToolDefinition } from '@aeye/core';
import { a } from '@aeye/schema';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicProvider } from '../src/anthropic';
import fs from 'node:fs';
import path from 'node:path';
import { CONCURRENCY, describeError, OUT, pool, save, spend } from './live-matrix';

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
  { name: 'recursive', schema: a.object({}), bundle: Node as unknown as SchemaCase['bundle'] },
  { name: 'refs reused', schema: a.object({}), bundle: Addresses as unknown as SchemaCase['bundle'] },
  { name: 'deep nesting (8)', schema: deep(8) },
  { name: 'long descriptions', schema: a.object({ note: a.string().describe('A note. '.repeat(250)), count: a.int().describe('How many, counting carefully. '.repeat(60)) }) },
  { name: 'constraints', schema: a.object({ code: a.string().min(3).max(8).pattern(/^[A-Z]+$/), email: a.string().format('email'), age: a.int().min(0).max(130), picks: a.array(a.string()).min(2).max(4) }) },
  { name: 'defaults', schema: a.object({ color: a.string().default('blue'), size: a.int().default(3) }) },
  { name: 'array of unions', schema: a.array(a.union([a.string(), a.object({ n: a.int() })])) },
  { name: 'empty object', schema: a.object({}) },
  { name: 'any and unknown', schema: a.object({ meta: a.json(), extra: a.unknown() }) },
  { name: 'intersection', schema: a.intersection([a.object({ id: a.string() }), a.object({ score: a.number() })]) },
  { name: '60 properties', schema: many(60), alone: true },
  { name: '30 optional properties', schema: many(30, true), alone: true },
  { name: 'deep nesting (20)', schema: deep(20), alone: true },
];

/** A case as an object, for tools (an input must be an object). */
const asObject = (c: SchemaCase) => (c.schema as { kind?: string }).kind === 'object' ? c.schema : a.object({ value: c.schema });

interface Outcome {
  model: string; mode: string; case: string; finish?: string;
  accepted: boolean; error?: string;
  strict?: boolean; delivered?: string;
  called?: boolean; decoded?: boolean; issue?: string;
}

/** Tools for cases, named after them. */
function toolsFor(cases: SchemaCase[], strict: boolean | number): ToolDefinition[] {
  return cases.map((c, i) => ({
    name: `case_${i}_${c.name.replace(/\W+/g, '_').slice(0, 30)}`,
    description: `Example tool for the "${c.name}" case: call it with realistic example arguments.`,
    parameters: c.bundle ? c.bundle.bind() : (asObject(c) as unknown as { bind(): ToolDefinition['parameters'] }).bind(),
    strict,
  }));
}

async function runToolPack(provider: AnthropicProvider, info: ModelInfo, cases: SchemaCase[], strict: boolean, out: Outcome[]) {
  const mode = strict ? 'strict tool' : 'tool';
  const tools = toolsFor(cases, strict ? true : false);
  let sentParams: Anthropic.Messages.MessageCreateParams | undefined;
  const request: Request = {
    messages: [{ role: 'user', content: `Call every one of the ${tools.length} tools exactly once, all in parallel in this one turn, each with realistic example arguments that fit its schema. Don't write any text.` }],
    tools,
    maxTokens: 8000,
  };
  try {
    const response = await provider.createExecutor({ hooks: { chat: { beforeRequest: (_, params) => { sentParams = params; } } } })(request, {}, { model: info });
    track(response.usage?.cost);
    const calls = response.toolCalls ?? [];
    tools.forEach((tool, i) => {
      const sent = sentParams?.tools?.find(t => (t as { name: string }).name === tool.name) as { strict?: boolean } | undefined;
      const call = calls.find(c => c.name === tool.name);
      const decoded = call ? tool.plan!.decodeCall(call.name, call.arguments) : undefined;
      out.push({
        model: info.id, mode, case: cases[i].name, accepted: true, strict: !!sent?.strict,
        called: !!call, decoded: decoded?.ok, issue: decoded && !decoded.ok ? JSON.stringify((decoded as { error?: unknown }).error ?? decoded).slice(0, 300) : undefined,
      });
    });
  } catch (e) {
    for (const c of cases) out.push({ model: info.id, mode, case: c.name, accepted: false, error: describeError(e).error });
  }
}

async function runOutputPack(provider: AnthropicProvider, info: ModelInfo, cases: SchemaCase[], out: Outcome[]) {
  const shape = Object.fromEntries(cases.map((c, i) => [`case_${i}`, c.schema]));
  const schema = cases.length === 1 ? cases[0].schema : a.object(shape);
  const responseFormat = { type: cases.length === 1 && cases[0].bundle ? cases[0].bundle.bind() : (schema as unknown as { bind(): ToolDefinition['parameters'] }).bind(), strict: true as const, plan: undefined as ToolDefinition['plan'] };
  let sentParams: Anthropic.Messages.MessageCreateParams | undefined;
  const request: Request = {
    messages: [{ role: 'user', content: 'Give a realistic example value that fits the required output.' }],
    responseFormat,
    maxTokens: 8000,
  };
  try {
    const response = await provider.createExecutor({ hooks: { chat: { beforeRequest: (_, params) => { sentParams = params; } } } })(request, {}, { model: info });
    track(response.usage?.cost);
    // As the prompt reads an answer: the JSON out of any fences or text around it
    const parsed = responseFormat.plan?.output?.parseText(extractJSONObject(response.content));
    const delivered = sentParams?.output_config?.format ? 'structured' : 'prompt';
    for (const c of cases) {
      out.push({ model: info.id, mode: 'output', case: c.name, accepted: true, delivered, decoded: parsed?.ok, issue: parsed && !parsed.ok ? `${response.finishReason}: ${JSON.stringify((parsed as { error?: unknown }).error ?? parsed).slice(0, 200)} | content: ${response.content.slice(0, 120)}` : undefined });
    }
  } catch (e) {
    for (const c of cases) out.push({ model: info.id, mode: 'output', case: c.name, accepted: false, error: describeError(e).error });
  }
}

/** Counts a provider call toward the spend. */
function track(cost: number | undefined) {
  spend.total += cost ?? 0;
  spend.calls++;
}

const chunk = <T>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

export async function runSchemas(models: string[]): Promise<void> {
  const provider = new AnthropicProvider({ models: anthropicModels, retry: { maxRetries: 6 } });
  const listed = await provider.listModels();
  const infos = models.map(id => listed.find(m => m.id === id)!).filter(Boolean);
  const packed = SCHEMA_CASES.filter(c => !c.alone);
  const alone = SCHEMA_CASES.filter(c => c.alone);
  const outputPacked = packed.filter(c => !c.bundle);
  const outputAlone = packed.filter(c => c.bundle);
  const out: Outcome[] = [];
  const before = spend.calls;
  const jobs = infos.flatMap(info => [
    ...chunk(packed, 11).flatMap(cases => [() => runToolPack(provider, info, cases, true, out), () => runToolPack(provider, info, cases, false, out)]),
    ...alone.flatMap(c => [() => runToolPack(provider, info, [c], true, out), () => runOutputPack(provider, info, [c], out)]),
    ...chunk(outputPacked, 4).map(cases => () => runOutputPack(provider, info, cases, out)),
    ...outputAlone.map(c => () => runOutputPack(provider, info, [c], out)),
  ]);
  await pool(jobs, CONCURRENCY, job => job());
  // A run on some models replaces their results and keeps the others'
  const file = path.join(OUT, 'schemas.json');
  const prior = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as { models: string[]; results: Outcome[] } : { models: [], results: [] };
  const ids = infos.map(m => m.id);
  const measured = [...prior.models.filter(id => !ids.includes(id)), ...ids];
  save('schemas', { measured: new Date().toISOString(), models: measured, cases: SCHEMA_CASES.map(c => c.name), results: [...prior.results.filter(r => !ids.includes(r.model)), ...out] });
  console.log(`schemas: ${out.length} outcomes, ${out.filter(o => o.accepted).length} accepted, ${out.filter(o => o.decoded).length} decoded (${spend.calls - before} metered calls)`);
}
