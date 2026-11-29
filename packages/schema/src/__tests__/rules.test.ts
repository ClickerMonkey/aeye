/**
 * Schema rules as data: a model's `schema` says everything about how its
 * schemas are written (both dialects of both sides), merged field by field,
 * validated, and memoized by what it applied.
 */
import { describe, expect, it } from 'vitest';
import {
  a, ANTHROPIC_STRICT, LENIENT, mergeModelSchema, profileFor, resolveModelSchema, rulesFor, validateModelSchema, XAI_STRICT,
  type ModelLike, type ModelSchema, type Profile,
} from '../index';

const Thing = a.define({ Point: a.object({ x: a.number() }) }).result(a.object({
  id: a.string().format('uuid'),
  day: a.string().format('date'),
  name: a.string().min(2).pattern(/^[a-z]+$/),
  n: a.int().min(1),
  list: a.array(a.string()).min(2),
  kind: a.enum(['a', 'b', 'c']),
  note: a.string().optional(),
  maybe: a.string().nullable(),
  tags: a.record(a.number()),
  at: a.tuple([a.number(), a.number()]),
  shape: a.union([a.object({ r: a.number() }), a.object({ w: a.number() })]),
  any: a.json(),
  p: a.ref('Point'),
  ex: a.string().example('hello'),
  deep: a.object({ b: a.object({ c: a.object({ d: a.object({ e: a.string() }) }) }) }),
})).bind();

const Tree = a.define({ Node: a.object({ v: a.number(), next: a.ref('Node').optional(), must: a.ref('Node') }) }).result('Node');

const json = (p: Profile) => Thing.render(p).jsonSchema as any;

/** A model with no base: every rule of both dialects, inline. */
const custom: ModelSchema = {
  tools: {
    dialect: 'xai-strict',
    loose: 'lenient',
    rules: {
      optional: 'null', closedObjects: false, records: 'pairs', tuples: 'object', unions: 'tagged', nulls: 'anyOf',
      defs: false, any: 'json-text', examples: 'keyword', propertyOrdering: true, jsonInstruction: 'Only JSON.',
    },
    constraints: { length: false, range: false, items: 'none', pattern: 'none' },
    formats: ['uuid'],
    limits: { enumSize: 2, depth: 3, objectProperties: 50, properties: 400 },
    looseRules: {
      rules: { recursion: 'guarded', rootObject: true, examples: 'description', closedObjects: true, any: 'json-text', nulls: 'nullable', optional: 'null' },
      constraints: { pattern: 'none', range: false },
      formats: ['date'],
      limits: { enumSize: 2, properties: 300 },
    },
  },
  limits: { tools: 7, strictTools: 3, requestProperties: 40, requestDepth: 5, requestObjectOptionals: 9 },
};

const model = (schema: ModelSchema, caps: string[] = ['toolsStrict', 'structured', 'json']): ModelLike => ({ id: 'acme-1', provider: 'acme', capabilities: caps, schema });

describe('a model says every rule inline, with no base', () => {
  const strict = profileFor(model(custom)).tool;
  const loose = profileFor(model(custom, ['tools'])).tool;

  it('family, strictness and the request limits come through', () => {
    expect(strict.family).toBe('xai');
    expect(strict.strict).toBe(true);
    expect(loose.family).toBe('lenient');
    expect(loose.strict).toBe(false);
    expect(strict.loose).toBe(loose);
    expect(strict.request).toEqual({ maxTools: 7, maxStrictTools: 3, totals: { maxProperties: 40, maxDepth: 5, maxObjectOptional: 9 } });
    expect(loose.request).toEqual({ maxTools: 7 });
    expect(strict.limits).toEqual({ maxDepth: 3, maxObjectProperties: 50, maxProperties: 400 });
    expect(loose.limits).toEqual({ maxProperties: 300 });
    expect(strict.jsonInstruction).toBe('Only JSON.');
  });

  it('the strict dialect renders each rule', () => {
    const js = json(strict);
    // optional → null: every field required, the optional one nullable
    expect(js.required).toContain('note');
    expect(js.properties.note).toMatchObject({ anyOf: [{ type: 'string' }, { type: 'null' }] });
    // nulls → anyOf
    expect(js.properties.maybe).toEqual({ anyOf: [{ type: 'string' }, { type: 'null' }] });
    // closedObjects off (xAI closes them)
    expect(js.additionalProperties).toBeUndefined();
    // records → pairs
    expect(js.properties.tags.type).toBe('array');
    expect(js.properties.tags.items.properties).toMatchObject({ key: { type: 'string' }, value: { type: 'number' } });
    // tuples → numeric-key object
    expect(Object.keys(js.properties.at.properties)).toEqual(['0', '1']);
    // unions → tagged
    expect(js.properties.shape.anyOf).toBeUndefined();
    expect(js.properties.shape.type).toBe('object');
    // defs off: inlined
    expect(js.$defs).toBeUndefined();
    expect(js.properties.p).toMatchObject({ type: 'object', properties: { x: { type: 'number' } } });
    // any → JSON text (xAI: flat anyOf)
    expect(js.properties.any.type).toBe('string');
    // examples → keyword (xAI: description)
    expect(js.properties.ex.examples).toEqual(['hello']);
    // propertyOrdering on
    expect(js.propertyOrdering).toEqual(Object.keys(js.properties));
    // enumSize 2: the 3-value enum is widened to a string
    expect(js.properties.kind.enum).toBeUndefined();
    expect(js.properties.kind.type).toBe('string');
    // depth 3: deeper nesting is JSON text
    expect(js.properties.deep.properties.b.properties.c.type).toBe('string');
    // constraints: none, so said in words
    expect(js.properties.name.minLength).toBeUndefined();
    expect(js.properties.name.pattern).toBeUndefined();
    expect(js.properties.n.minimum).toBeUndefined();
    expect(js.properties.list.minItems).toBeUndefined();
    expect(js.properties.name.description).toContain('At least 2 characters.');
    // formats: uuid only
    expect(js.properties.id.format).toBe('uuid');
    expect(js.properties.day.format).toBeUndefined();
  });

  it('the loose dialect renders its own rules', () => {
    const js = json(loose);
    expect(js.required).toContain('note');
    expect(js.properties.maybe).toEqual({ type: 'string', nullable: true });
    expect(js.additionalProperties).toBe(false);
    expect(js.properties.tags.type).toBe('object'); // records stay open (lenient)
    expect(js.properties.at.prefixItems).toHaveLength(2);
    expect(js.properties.shape.anyOf).toHaveLength(2);
    expect(js.$defs).toBeDefined();
    expect(js.properties.any.type).toBe('string');
    expect(js.properties.ex.examples).toBeUndefined();
    expect(js.properties.ex.description).toContain('hello');
    expect(js.properties.kind.enum).toBeUndefined();
    // constraints: lengths kept, pattern and range in words
    expect(js.properties.name.minLength).toBe(2);
    expect(js.properties.name.pattern).toBeUndefined();
    expect(js.properties.n.minimum).toBeUndefined();
    expect(js.properties.list.minItems).toBe(2);
    expect(js.properties.day.format).toBe('date');
    expect(js.properties.id.format).toBeUndefined();
    // rootObject: a non-object root is wrapped
    expect((a.string().render(loose).jsonSchema as any).properties.input).toEqual({ type: 'string' });
    expect((a.string().render(LENIENT).jsonSchema as any).type).toBe('string');
    // recursion guarded: through the optional field a $ref, through the required one JSON text
    const t = Tree.render(loose).jsonSchema as any;
    expect(t.properties.next).toMatchObject({ $ref: '#/$defs/Node', nullable: true });
    expect(t.properties.must.type).toBe('string');
    expect((Tree.render(LENIENT).jsonSchema as any).properties.must).toEqual({ $ref: '#/$defs/Node' });
  });

  it('output has its own side: here unset, so lenient (with the request\'s tool count)', () => {
    const out = profileFor(model(custom)).output;
    expect(out.family).toBe('lenient');
    expect({ ...out, id: 'lenient', request: undefined }).toEqual({ ...LENIENT, request: undefined });
  });

  it('the output side takes its own rules, e.g. always compiled → prompt text when not strict', () => {
    const schema: ModelSchema = { tools: { dialect: 'openai-strict', loose: 'openai' }, output: { dialect: 'openai-strict', loose: 'openai', rules: { alwaysStrictOutput: true, unions: 'tagged' } } };
    const strictOut = profileFor(model(schema)).output;
    expect([strictOut.alwaysStrictOutput, strictOut.unions, profileFor(model(schema)).tool.unions]).toEqual([true, 'tagged', 'anyOf']);
    expect(profileFor(model(schema, ['tools', 'json'])).outputDelivery).toBe('prompt');
    expect(profileFor(model({ ...schema, output: { ...schema.output, rules: {} } }, ['tools', 'json'])).outputDelivery).toBe('structured');
  });

  it('the same rules give the same profiles, whatever order they were written in', () => {
    const reordered: ModelSchema = JSON.parse(JSON.stringify(custom));
    const rules = reordered.tools!.rules!;
    (reordered.tools as any).rules = Object.fromEntries(Object.entries(rules).reverse());
    expect(profileFor(model(reordered)).tool).toBe(strict);
    expect(profileFor(model(reordered, ['tools'])).tool).toBe(loose);
    expect(Thing.render(strict)).toBe(Thing.render(profileFor(model(reordered)).tool));
  });

  it('a strict dialect with no loose one of its own (xAI) falls back to LENIENT unless looseRules customise it', () => {
    expect(profileFor(model({ base: 'xai', limits: { tools: 9 } })).tool.loose).toBeUndefined();
    expect(profileFor(model({ base: 'xai', tools: { looseRules: { rules: { examples: 'none' } } } })).tool.loose?.examples).toBe('none');
  });

  it('a rule equal to the dialect\'s own value is no change', () => {
    expect(profileFor(model({ base: 'xai', tools: { rules: { records: 'open', closedObjects: true } } })).tool).toBe(XAI_STRICT);
    expect(profileFor(model({ base: 'lenient', tools: { looseRules: { rules: { defs: true } } } }), ).tool).toBe(LENIENT);
  });
});

describe('merging: base → @aeye/models override → app override, one field at a time', () => {
  const generated: ModelSchema = { base: 'anthropic', tools: { rules: { tuples: 'object' }, limits: { objectProperties: 38 }, looseRules: { rules: { examples: 'none' } } } };
  const app: ModelSchema = { tools: { rules: { nulls: 'anyOf' }, looseRules: { limits: { enumSize: 5 } } } };

  it('each layer changes only what it names', () => {
    const merged = mergeModelSchema(generated, app)!;
    expect(merged.tools).toEqual({
      rules: { tuples: 'object', nulls: 'anyOf' },
      limits: { objectProperties: 38 },
      looseRules: { rules: { examples: 'none' }, limits: { enumSize: 5 } },
    });
    const r = resolveModelSchema(merged);
    expect(r.bases).toEqual(['anthropic']);
    expect(r.tools.dialect).toBe('anthropic-strict');
    const p = profileFor(model(merged));
    expect(p.tool.tuples).toBe('object');
    expect(p.tool.nulls).toBe('anyOf');
    expect(p.tool.records).toBe(ANTHROPIC_STRICT.records);
    expect(p.tool.limits?.maxObjectProperties).toBe(38);
    expect(p.tool.loose?.examples).toBe('none');
    expect(p.tool.loose?.maxEnumValues).toBe(5);
    // The output side is untouched
    expect(p.output.id).toBe('anthropic-strict-output');
  });

  it('a later layer wins on the same field', () => {
    const p = profileFor(model(mergeModelSchema(generated, { tools: { rules: { tuples: 'prefixItems' } } })!));
    expect(p.tool.tuples).toBe('prefixItems');
    expect(p.tool.limits?.maxObjectProperties).toBe(38);
  });
});

describe('rules are checked when resolved', () => {
  it.each([
    [{ tools: { rules: { recurse: true } } }, /unknown key "tools\.rules\.recurse"/],
    [{ tools: { rules: { records: 'pair' } } }, /tools\.rules\.records is "pair", expected "open" \| "pairs"/],
    [{ tools: { rules: { defs: 'no' } } }, /tools\.rules\.defs is "no", expected a boolean/],
    [{ tools: { family: 'openai' } }, /unknown key "tools\.family"/],
    [{ output: { looseRules: { limits: { depht: 3 } } } }, /unknown key "output\.looseRules\.limits\.depht"/],
    [{ tools: { limits: { depth: -1 } } }, /tools\.limits\.depth is -1/],
    [{ tools: { constraints: { items: 'some' } } }, /tools\.constraints\.items/],
    [{ tools: { formats: 'none' } }, /tools\.formats/],
    [{ limits: { requestDepths: 3 } }, /unknown key "limits\.requestDepths"/],
    [{ delivery: 'text' }, /delivery is "text"/],
  ])('%o', (schema, message) => {
    expect(() => validateModelSchema(schema as ModelSchema)).toThrow(message);
    expect(() => profileFor(model(schema as ModelSchema))).toThrow(message);
  });

  it('strict rules on a side that is never strict are an error, not ignored', () => {
    expect(() => profileFor(model({ base: 'lenient', tools: { rules: { optional: 'null' } } }))).toThrow(/tools\.rules set, but its dialect "lenient" is not strict.*tools\.looseRules/);
    expect(profileFor(model({ base: 'lenient', tools: { looseRules: { rules: { optional: 'null' } } } })).tool.optional).toBe('null');
  });

  it('the family is never data', () => {
    expect(rulesFor(model({ tools: { dialect: 'openai-strict', rules: { records: 'open' } } })).tools.dialect).toBe('openai-strict');
    expect(profileFor(model({ tools: { dialect: 'openai-strict', rules: { records: 'open' } } })).tool.family).toBe('openai');
  });
});
