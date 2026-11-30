/**
 * `$defs` keys: named types may carry any name (gin's qualified `api/HttpHeader`),
 * but every emitted key keeps to `[A-Za-z0-9_.-]`, so a `$ref` never needs a
 * JSON Pointer escape (`~0`/`~1`), which OpenAI's endpoint can't resolve.
 */
import { describe, expect, it } from 'vitest';
import { a, ANTHROPIC_STRICT, defKeysOf, fromJSONSchema, GOOGLE_STRICT, LENIENT, OPENAI_STRICT, type AnySchema } from '../index';

const SAFE = /^[A-Za-z0-9_.-]+$/;

/** Every `$ref` in a schema. */
function refsOf(j: unknown, out: string[] = []): string[] {
  if (Array.isArray(j)) for (const v of j) refsOf(v, out);
  else if (j && typeof j === 'object') {
    for (const [k, v] of Object.entries(j)) {
      if (k === '$ref' && typeof v === 'string') out.push(v);
      else refsOf(v, out);
    }
  }
  return out;
}

const Header = a.object({ name: a.string(), value: a.string() });
// Names that collide once sanitized: `api/Header`, `api~Header`, `api Header` and an already-safe `api_Header`.
const Bundle = a
  .define({
    'api/Header': Header,
    'api~Header': a.object({ tilde: a.int() }),
    'api Header': a.object({ space: a.boolean() }),
    api_Header: a.object({ plain: a.string() }),
    'Größe/€': a.object({ size: a.number() }),
    'tree/Node': a.object({ label: a.string(), kids: a.array(a.ref('tree/Node')) }),
  })
  .result(a.object({
    h: a.ref('api/Header'),
    t: a.ref('api~Header'),
    s: a.ref('api Header'),
    p: a.ref('api_Header'),
    u: a.ref('Größe/€'),
    root: a.ref('tree/Node'),
    again: a.array(a.ref('api/Header')),
  }));

const value = {
  h: { name: 'a', value: 'b' },
  t: { tilde: 1 },
  s: { space: true },
  p: { plain: 'x' },
  u: { size: 2 },
  root: { label: 'r', kids: [{ label: 'k', kids: [] }] },
  again: [{ name: 'c', value: 'd' }],
};

describe('$defs keys', () => {
  it('are pointer-safe, unique and readable; already-safe names keep themselves', () => {
    const keys = defKeysOf(Bundle.bind().env as ReadonlyMap<string, AnySchema>);
    expect(Object.fromEntries(keys)).toEqual({
      api_Header: 'api_Header',
      // sorted: 'api Header' < 'api/Header' < 'api~Header'
      'api Header': 'api_Header_2',
      'api/Header': 'api_Header_3',
      'api~Header': 'api_Header_4',
      'Größe/€': 'Gr__e__',
      'tree/Node': 'tree_Node',
    });
    expect(new Set(keys.values()).size).toBe(keys.size);
  });

  for (const profile of [LENIENT, OPENAI_STRICT, ANTHROPIC_STRICT, GOOGLE_STRICT]) {
    it(`every ref resolves to a safe key, with no pointer escapes (${profile.id})`, () => {
      const r = Bundle.bind().render(profile);
      const js = r.jsonSchema as { $defs?: Record<string, unknown> };
      const defs = js.$defs ?? {};
      for (const k of Object.keys(defs)) expect(k).toMatch(SAFE);
      const refs = refsOf(js);
      if (profile.defs) expect(refs.length).toBeGreaterThan(0);
      for (const ref of refs) {
        expect(ref).not.toMatch(/~[01]/);
        const m = /^#\/\$defs\/(.+)$/.exec(ref);
        expect(m).not.toBeNull();
        expect(defs).toHaveProperty([m![1]!]);
      }
      // decoding is unchanged
      const wire = r.encode(value);
      expect(r.parse(wire)).toMatchObject({ ok: true, value });
    });
  }

  it('are stable across renders and binds', () => {
    const one = JSON.stringify(Bundle.bind().render(OPENAI_STRICT).jsonSchema);
    const two = JSON.stringify(Bundle.bind().render(OPENAI_STRICT).jsonSchema);
    expect(two).toBe(one);
    expect(one).toContain('"#/$defs/api_Header_3"');
  });

  it('round trip: the rendered JSON Schema imports back and parses the same answers', () => {
    const js = Bundle.bind().render(LENIENT).jsonSchema;
    const back = fromJSONSchema(js as Record<string, unknown>).bind();
    const r = back.render(OPENAI_STRICT);
    for (const ref of refsOf(r.jsonSchema)) expect(ref).not.toMatch(/~[01]/);
    expect(back.render(LENIENT).parse(value)).toMatchObject({ ok: true, value });
    expect(back.render(LENIENT).parse({ ...value, t: { tilde: 'x' } }).ok).toBe(false);
    // re-rendering the import gives the same keys: they were already safe
    expect(Object.keys((back.render(LENIENT).jsonSchema as { $defs: object }).$defs).sort())
      .toEqual(Object.keys((js as { $defs: object }).$defs).sort());
  });

  it('imported escaped refs (`~1`) still resolve, and render pointer-safe', () => {
    const back = fromJSONSchema({
      type: 'object',
      properties: { h: { $ref: '#/$defs/api~1Header' } },
      required: ['h'],
      $defs: { 'api/Header': { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
    }).bind();
    const r = back.render(OPENAI_STRICT);
    expect(JSON.stringify(r.jsonSchema)).not.toMatch(/~1/);
    expect(r.parse({ h: { name: 'x' } })).toMatchObject({ ok: true, value: { h: { name: 'x' } } });
  });
});
