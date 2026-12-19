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
