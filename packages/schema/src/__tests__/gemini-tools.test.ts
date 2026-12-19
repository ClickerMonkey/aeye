/**
 * Gemini tool schemas: Gemini compiles every function declaration into a
 * grammar and refuses a loop of `$ref`s through required fields ("ref loops
 * … a ref loop of required fields") and a large recursive grammar ("Limits
 * exceeded while trying to flatten schema", "too many states for serving").
 * The `google` base therefore writes tools with no recursion and at most 3
 * levels; deeper values are JSON text. And where several union options are
 * JSON text (all `{"json": "…"}` on the wire), a value written in the wrong
 * one is repaired.
 */
import { describe, expect, it } from 'vitest';
import { a, GOOGLE_NON_STRICT, GOOGLE_STRICT, profileFor, type JsonSchema, type Profile } from '../index';

/**
 * A gin-`TypeDef`-like grammar: a union of named shapes that refer back to
 * the union. `Type_not` is first reached through an OPTIONAL field
 * (`Type_named.not`), then again from the union itself, where it is required.
 */
const TypeDef = a.define({
  TypeDef: a.union([a.ref('Type_named'), a.ref('Type_not'), a.ref('Type_list')]),
  Type_named: a.object({ name: a.literal('named'), id: a.string(), not: a.ref('Type_not').optional() }),
  Type_not: a.object({ name: a.literal('not'), options: a.object({ excluded: a.ref('TypeDef') }) }),
  Type_list: a.object({ name: a.literal('list'), generic: a.object({ V: a.ref('TypeDef') }).optional() }),
}).result('TypeDef');

/** The `$ref`s reachable from a schema through REQUIRED links only (not optional, nullable or array items). */
function requiredRefs(j: JsonSchema | undefined, out: Set<string>): Set<string> {
  if (!j || typeof j !== 'object') return out;
  if (j.nullable === true || (Array.isArray(j.type) && j.type.includes('null'))) return out;
  if (typeof j.$ref === 'string') out.add(j.$ref.replace('#/$defs/', ''));
  const anyOf = j.anyOf as JsonSchema[] | undefined;
  if (Array.isArray(anyOf) && !anyOf.some((o) => o.type === 'null')) for (const o of anyOf) requiredRefs(o, out);
  const props = j.properties as Record<string, JsonSchema> | undefined;
  const required = new Set((j.required as string[] | undefined) ?? []);
  if (props) for (const [k, p] of Object.entries(props)) if (required.has(k)) requiredRefs(p, out);
  return out;
}

/** A loop of `$defs` joined by required links only, as names, or undefined. */
function requiredLoop(js: JsonSchema): string[] | undefined {
  const defs = (js.$defs ?? {}) as Record<string, JsonSchema>;
  const edges = new Map(Object.entries(defs).map(([k, d]) => [k, requiredRefs(d, new Set())]));
  const state = new Map<string, 'open' | 'done'>();
  const path: string[] = [];
  const visit = (n: string): string[] | undefined => {
    if (state.get(n) === 'open') return [...path.slice(path.indexOf(n)), n];
    if (state.get(n) === 'done') return undefined;
    state.set(n, 'open');
    path.push(n);
    for (const m of edges.get(n) ?? []) {
      const loop = visit(m);
      if (loop) return loop;
    }
    path.pop();
    state.set(n, 'done');
    return undefined;
  };
  for (const n of [...requiredRefs(js, new Set()), ...edges.keys()]) {
    const loop = visit(n);
    if (loop) return loop;
  }
  return undefined;
}

describe('guarded recursion: every loop passes through a skippable link', () => {
  it.each([['strict', GOOGLE_STRICT], ['loose', GOOGLE_NON_STRICT]] as [string, Profile][])(
    '%s: a definition first compiled behind an optional field is not reused to close a required loop',
    (_, profile) => {
      const r = TypeDef.render(profile);
      expect(requiredLoop(r.jsonSchema)).toBeUndefined();
      // Recursion is still kept where it is guarded: Type_named.not is a $ref.
      expect(JSON.stringify(r.jsonSchema)).toContain('"$ref"');
      // The broken link is JSON text of the type, decoded and validated.
      const value = { name: 'not', options: { excluded: { name: 'named', id: 'x' } } } as const;
      const res = r.parse(JSON.parse(JSON.stringify(r.encode(value))));
      expect(res.ok && res.value).toEqual(value);
    },
  );
});

const gemini = (capabilities: string[]) =>
  profileFor({ id: 'google/gemini-3.8-flash', provider: 'openrouter', schema: { base: 'google' }, capabilities } as any);

describe('the google base: tools with no recursion, 3 levels deep', () => {
  it('strict and loose tools; structured output keeps its own rules', () => {
    for (const p of [gemini(['tools', 'toolsStrict', 'structured']).tool, gemini(['tools']).tool]) {
      expect([p.recursion, p.maxDepth, p.limits?.maxDepth]).toEqual([false, 3, 3]);
    }
    expect(gemini(['tools', 'toolsStrict']).tool.strict).toBe(true);
    const out = gemini(['structured']).output;
    expect([out.id, out.recursion]).toEqual(['google-strict', 'guarded']);
  });

  it('a recursive grammar has no $ref loop at all, fits 3 levels in a request, and round-trips', () => {
    const req = gemini(['tools', 'toolsStrict']).request([{ kind: 'tool', name: 'make_type', schema: TypeDef }]);
    const e = req.get('make_type');
    expect(e.strict).toBe(true);
    const js = e.rendered.jsonSchema;
    const defs = (js.$defs ?? {}) as Record<string, JsonSchema>;
    // No def refers back to itself through any link
    const all = (j: unknown, out: Set<string>): Set<string> => {
      if (j && typeof j === 'object') for (const [k, v] of Object.entries(j)) k === '$ref' ? out.add(String(v).replace('#/$defs/', '')) : all(v, out);
      return out;
    };
    const reach = (n: string, seen = new Set<string>()): Set<string> => {
      for (const m of all(defs[n], new Set())) if (!seen.has(m)) { seen.add(m); reach(m, seen); }
      return seen;
    };
    for (const n of Object.keys(defs)) expect(reach(n).has(n)).toBe(false);
    expect(e.rendered.measure.depth).toBeLessThanOrEqual(3);

    const value = { name: 'list', generic: { V: { name: 'not', options: { excluded: { name: 'list', generic: { V: { name: 'named', id: 'deep' } } } } } } } as const;
    const wire = JSON.parse(JSON.stringify(e.encode(value)));
    expect(JSON.stringify(wire)).toContain('\\"named\\"'); // the deep part went as JSON text
    const res = e.parse(wire);
    expect(res.ok && res.value).toEqual(value);
  });

  it('deeper than 3 levels is JSON text, loose too', () => {
    const Deep = a.object({ a: a.object({ b: a.object({ c: a.object({ d: a.string() }) }) }) });
    const r = Deep.render(gemini(['tools']).tool);
    const c = ((r.jsonSchema.properties as any).a.properties.b.properties.c) as JsonSchema;
    expect(c.type).toBe('string');
    const res = r.parse({ a: { b: { c: '{"d":"x"}' } } });
    expect(res.ok && res.value).toEqual({ a: { b: { c: { d: 'x' } } } });
  });
});

describe('a union of several JSON-text options: a value in the wrong one is repaired', () => {
  // At depth 3 both object options are JSON text, each wrapped as {"json": "…"}; the number stays.
  const Pick = a.object({ x: a.object({ y: a.object({
    u: a.union([a.number(), a.object({ kind: a.literal('a'), n: a.number() }), a.object({ kind: a.literal('b'), s: a.string() })]),
  }) }) });
  const r = Pick.render(gemini(['tools']).tool);
  const at = (u: unknown) => ({ x: { y: { u } } });

  it('renders the options as wrapped JSON text', () => {
    const anyOf = (r.jsonSchema.properties as any).x.properties.y.properties.u.anyOf as JsonSchema[];
    expect(anyOf.filter((o) => (o.properties as any)?.json).length).toBe(2);
  });

  it('either wrapped option takes the other one\'s type', () => {
    for (const text of ['{"kind":"a","n":1}', '{"kind":"b","s":"hi"}']) {
      const res = r.parse(at({ json: text }));
      expect(res.ok && res.value).toEqual(at(JSON.parse(text)));
    }
  });

  it('a wrapper holding a plain option\'s value, and a wrapped option\'s value written directly', () => {
    const num = r.parse(at({ json: '5' }));
    expect(num.ok && num.value).toEqual(at(5));
    expect(num.stats.repaired).toBeGreaterThan(0);
    const direct = r.parse(at({ kind: 'b', s: 'hi' }));
    expect(direct.ok && direct.value).toEqual(at({ kind: 'b', s: 'hi' }));
  });

  it('a value no option takes still fails', () => {
    expect(r.parse(at({ json: '{"kind":"c"}' })).ok).toBe(false);
    expect(r.parse(at({ json: 'not json' })).ok).toBe(false);
    expect(r.parse(at({ kind: 'a', n: 'one' })).ok).toBe(false);
  });
});
