/**
 * A nullable enum, in every dialect, is written so its enum values are of the type its node declares, and for
 * Anthropic never as an enum beside a type array.
 *
 * Anthropic refused `{ type: ["string", "null"], enum: ["question", "content", null] }` with HTTP 400 "Enum value
 * 'question' does not match declared type '['string', 'null']'". That is what an optional enum became once a request
 * had more than 24 optional fields (Anthropic's strict budget) and the planner wrote that tool's optional fields
 * required-and-null; every such request failed once per tool before the tool was retried non-strict.
 */
import { describe, expect, it } from 'vitest';
import {
  a, ANTHROPIC_NON_STRICT, ANTHROPIC_STRICT, ANTHROPIC_STRICT_OUTPUT, GOOGLE_NON_STRICT, GOOGLE_OPENAPI, GOOGLE_STRICT,
  LENIENT, MINIMAL, ModelProfile, OLLAMA, OPENAI_FINETUNED_STRICT, OPENAI_NON_STRICT, OPENAI_STRICT, PEOPLE, profileFor,
  variant, XAI_NON_STRICT, XAI_STRICT, type JsonSchema, type Profile, type RequestItem,
} from '../index';
import { dialectProblems } from './corpus/_check';

/** An object with `n` optional string fields. */
const optionals = (n: number) => a.object(Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, a.string().optional()])));

/** A small tool with an optional enum among its optional fields. */
const Ask = a.object({
  kind: a.enum(['question', 'content']).optional(),
  level: a.enum(['low', 'high']).nullable(),
  two: a.literal(2).nullable(),
  note: a.string().optional(),
  count: a.int().optional(),
});

const tool = (name: string, schema: RequestItem['schema'], strict: number): RequestItem => ({ kind: 'tool', name, schema, strict });

/** Every node with an `enum`, at its path. */
function enumNodes(json: unknown, path = '#'): { path: string; node: JsonSchema }[] {
  if (typeof json !== 'object' || json === null) return [];
  if (Array.isArray(json)) return json.flatMap((x, i) => enumNodes(x, `${path}/${i}`));
  const node = json as JsonSchema;
  const own = Array.isArray(node.enum) ? [{ path, node }] : [];
  return [...own, ...Object.entries(node).filter(([k]) => k !== 'enum' && k !== 'const' && k !== 'examples' && k !== 'default').flatMap(([k, v]) => enumNodes(v, `${path}/${k}`))];
}

const jsonType = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;

describe('Anthropic: past 24 optional fields, an optional enum is required and nullable as anyOf', () => {
  for (const [label, model] of [
    ['ANTHROPIC_STRICT', ModelProfile.of(ANTHROPIC_STRICT)],
    ['a Claude model (base anthropic)', profileFor({ id: 'claude-x', provider: 'anthropic', schema: { base: 'anthropic' }, capabilities: ['tools', 'toolsStrict', 'structured'] })],
  ] as const) {
    it(label, () => {
      const req = model.request([tool('big', optionals(22), 2), tool('ask', Ask, 1)]);
      expect(req.get('big').adjustments).toEqual([]);
      const ask = req.get('ask');
      expect(ask.strict).toBe(true);
      expect(ask.adjustments).toEqual([{ kind: 'optional-as-null' }]);
      expect(ask.reasons).toEqual(['"ask" with the request so far: 25 optional properties (limit 24)']);
      const json = ask.jsonSchema!;
      const props = json.properties as Record<string, JsonSchema>;
      expect(json.required).toEqual(['kind', 'level', 'two', 'note', 'count']);
      expect(props.two).toEqual({ anyOf: [{ type: 'number', enum: [2] }, { type: 'null' }] });
      const absent = 'Write null to leave it out.';
      expect(props.kind).toEqual({ anyOf: [{ type: 'string', enum: ['question', 'content'] }, { type: 'null' }], description: absent });
      expect(props.level).toEqual({ anyOf: [{ type: 'string', enum: ['low', 'high'] }, { type: 'null' }] });
      expect(props.note).toEqual({ anyOf: [{ type: 'string' }, { type: 'null' }], description: absent });
      expect(props.count).toEqual({ anyOf: [{ type: 'integer' }, { type: 'null' }], description: absent });
      expect(JSON.stringify(json)).not.toContain('"type":[');
      expect(dialectProblems(json, ask.profile)).toEqual([]);
      // anyOf counts once per field against the 16 union-typed parameters, as a type array did.
      expect(ask.measure).toMatchObject({ optional: 0, unions: 5 });
      // Decoding: null means absent; a real enum value comes through.
      const res = ask.parse({ kind: null, level: 'high', two: null, note: null, count: null });
      expect(res.ok && res.value).toEqual({ level: 'high', two: null });
      const res2 = ask.parse({ kind: 'question', level: null, two: 2, note: 'n', count: 1 });
      expect(res2.ok && res2.value).toEqual({ kind: 'question', level: null, two: 2, note: 'n', count: 1 });
    });
  }

  it('the non-strict and output dialects spell nullable as anyOf too', () => {
    for (const p of [ANTHROPIC_NON_STRICT, ANTHROPIC_STRICT_OUTPUT]) {
      const level = (Ask.render(p).jsonSchema.properties as Record<string, JsonSchema>).level;
      expect(level).toEqual({ anyOf: [{ type: 'string', enum: ['low', 'high'] }, { type: 'null' }] });
    }
  });
});

describe('every dialect: enum values are of the declared type', () => {
  const PROFILES: Profile[] = [
    LENIENT, PEOPLE, OPENAI_NON_STRICT, OPENAI_STRICT, OPENAI_FINETUNED_STRICT, ANTHROPIC_NON_STRICT, ANTHROPIC_STRICT,
    ANTHROPIC_STRICT_OUTPUT, GOOGLE_NON_STRICT, GOOGLE_STRICT, GOOGLE_OPENAPI, XAI_STRICT, XAI_NON_STRICT, OLLAMA, MINIMAL,
  ];
  const Nested = a.object({ ask: Ask, list: a.array(a.enum(['x', 'y']).nullable()), deep: a.object({ mode: a.enum(['on', 'off']).optional() }).optional() });

  for (const base of PROFILES) {
    for (const p of [base, variant(base, { optionalAsNull: true })]) {
      it(p.id, () => {
        const json = Nested.render(p).jsonSchema;
        const nodes = enumNodes(json);
        expect(nodes.length).toBeGreaterThan(0);
        for (const { path, node } of nodes) {
          if (node.type === undefined) continue;
          const declared = (Array.isArray(node.type) ? node.type : [node.type]) as string[];
          for (const v of node.enum as unknown[]) {
            const t = jsonType(v);
            expect(declared.includes(t) || (t === 'integer' && declared.includes('number')), `${p.id} ${path}: ${JSON.stringify(v)} vs ${JSON.stringify(node.type)}`).toBe(true);
          }
          if (p.family === 'anthropic') expect(Array.isArray(node.type), `${p.id} ${path}: enum beside a type array`).toBe(false);
        }
        expect(dialectProblems(json, p).filter((x) => x.includes('enum'))).toEqual([]);
      });
    }
  }
});
