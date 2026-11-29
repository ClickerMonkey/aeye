/**
 * Raw JSON Schema cases for the dialect probes: each keyword or shape alone,
 * sent as a strict tool, as structured output (`output_config.format`) and
 * as a non-strict tool. Cases that test a per-request limit carry their own
 * tool list and are never packed with others.
 */

export type DialectMode = 'strict tool' | 'output' | 'tool';

export interface DialectCase {
  name: string;
  schema: Record<string, unknown>;
  /** Several tools in one request (limit cases) */
  tools?: Record<string, unknown>[];
  /** Modes to try (all by default) */
  modes?: DialectMode[];
  /** Tests a request-wide limit, so it runs alone */
  alone?: boolean;
  note?: string;
}

const obj = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false, ...extra,
});
const str = { type: 'string' };

const optionals = (n: number) => ({ type: 'object', properties: Object.fromEntries(Array.from({ length: n }, (_, i) => [`o${i}`, str])), required: [], additionalProperties: false });
const unions = (n: number) => obj(Object.fromEntries(Array.from({ length: n }, (_, i) => [`u${i}`, { anyOf: [str, { type: 'integer' }] }])));
const deep = (depth: number): Record<string, unknown> => depth === 0 ? str : obj({ next: deep(depth - 1) });

export const DIALECT_CASES: DialectCase[] = [
  { name: 'object, all required', schema: obj({ a: str, b: { type: 'integer' }, c: { type: 'number' }, d: { type: 'boolean' } }) },
  { name: 'optional property', schema: { ...obj({ a: str }), properties: { a: str, b: str }, required: ['a'] } },
  { name: 'additionalProperties omitted', schema: { type: 'object', properties: { a: str }, required: ['a'] } },
  { name: 'additionalProperties: true', schema: obj({ a: str }, { additionalProperties: true }) },
  { name: 'additionalProperties: schema', schema: { type: 'object', properties: {}, additionalProperties: str } },
  { name: 'empty object', schema: obj({}) },
  { name: 'enum strings', schema: obj({ a: { type: 'string', enum: ['x', 'y', 'z'] } }) },
  { name: 'enum mixed primitives', schema: obj({ a: { enum: ['x', 1, true, null] } }) },
  { name: 'enum of objects', schema: obj({ a: { enum: [{ k: 1 }, { k: 2 }] } }) },
  { name: 'enum 500 values', schema: obj({ a: { type: 'string', enum: Array.from({ length: 500 }, (_, i) => `v${i}`) } }) },
  { name: 'const', schema: obj({ a: { const: 'fixed' } }) },
  { name: 'type array nullable', schema: obj({ a: { type: ['string', 'null'] } }) },
  { name: 'anyOf', schema: obj({ a: { anyOf: [str, { type: 'integer' }] } }) },
  { name: 'anyOf of objects (discriminated)', schema: obj({ a: { anyOf: [obj({ kind: { const: 'x' }, x: str }), obj({ kind: { const: 'y' }, y: { type: 'integer' } })] } }) },
  { name: 'oneOf', schema: obj({ a: { oneOf: [str, { type: 'integer' }] } }) },
  { name: 'allOf', schema: obj({ a: { allOf: [obj({ x: str }), obj({ y: str })] } }) },
  { name: 'allOf with $ref', schema: { ...obj({ a: { allOf: [{ $ref: '#/$defs/X' }] } }), $defs: { X: obj({ x: str }) } } },
  { name: '$defs + $ref', schema: { ...obj({ a: { $ref: '#/$defs/X' }, b: { $ref: '#/$defs/X' } }), $defs: { X: obj({ x: str }) } } },
  { name: 'definitions + $ref', schema: { ...obj({ a: { $ref: '#/definitions/X' } }), definitions: { X: obj({ x: str }) } } },
  { name: 'recursion via $defs', schema: { ...obj({ root: { $ref: '#/$defs/Node' } }), $defs: { Node: obj({ v: str, children: { type: 'array', items: { $ref: '#/$defs/Node' } } }) } } },
  { name: 'recursion via #', schema: obj({ v: str, child: { anyOf: [{ $ref: '#' }, { type: 'null' }] } }) },
  { name: 'root $ref', schema: { $ref: '#/$defs/R', $defs: { R: obj({ a: str }) } } },
  { name: 'default', schema: obj({ a: { type: 'string', default: 'x' } }) },
  { name: 'description and title', schema: obj({ a: { type: 'string', description: 'A field.', title: 'A' } }, { description: 'Root.' }) },
  { name: 'description 10k chars', schema: obj({ a: { type: 'string', description: 'word '.repeat(2000) } }) },
  { name: 'examples', schema: obj({ a: { type: 'string', examples: ['x'] } }) },
  { name: 'format email', schema: obj({ a: { type: 'string', format: 'email' } }) },
  { name: 'format date-time/uuid/uri', schema: obj({ a: { type: 'string', format: 'date-time' }, b: { type: 'string', format: 'uuid' }, c: { type: 'string', format: 'uri' } }) },
  { name: 'format regex', schema: obj({ a: { type: 'string', format: 'regex' } }) },
  { name: 'pattern simple', schema: obj({ a: { type: 'string', pattern: '^[a-z]+-\\d{2}$' } }) },
  { name: 'pattern lookahead', schema: obj({ a: { type: 'string', pattern: '^(?=.*\\d).+$' } }) },
  { name: 'pattern backreference', schema: obj({ a: { type: 'string', pattern: '^(a)\\1$' } }) },
  { name: 'pattern \\b', schema: obj({ a: { type: 'string', pattern: '\\bword\\b' } }) },
  { name: 'minLength/maxLength', schema: obj({ a: { type: 'string', minLength: 2, maxLength: 5 } }) },
  { name: 'minimum/maximum', schema: obj({ a: { type: 'integer', minimum: 1, maximum: 9 } }) },
  { name: 'exclusiveMinimum', schema: obj({ a: { type: 'number', exclusiveMinimum: 0 } }) },
  { name: 'multipleOf', schema: obj({ a: { type: 'integer', multipleOf: 5 } }) },
  { name: 'array items', schema: obj({ a: { type: 'array', items: str } }) },
  { name: 'minItems 1', schema: obj({ a: { type: 'array', items: str, minItems: 1 } }) },
  { name: 'minItems 2', schema: obj({ a: { type: 'array', items: str, minItems: 2 } }) },
  { name: 'maxItems', schema: obj({ a: { type: 'array', items: str, maxItems: 3 } }) },
  { name: 'uniqueItems', schema: obj({ a: { type: 'array', items: str, uniqueItems: true } }) },
  { name: 'prefixItems (tuple)', schema: obj({ a: { type: 'array', prefixItems: [str, { type: 'integer' }], items: false } }) },
  { name: 'items array (old tuple)', schema: obj({ a: { type: 'array', items: [str, { type: 'integer' }] } }) },
  { name: 'array of anyOf', schema: obj({ a: { type: 'array', items: { anyOf: [str, obj({ n: { type: 'integer' } })] } } }) },
  { name: 'patternProperties', schema: { type: 'object', patternProperties: { '^x': str }, additionalProperties: false } },
  { name: 'propertyNames', schema: { type: 'object', propertyNames: { pattern: '^x' }, additionalProperties: false } },
  { name: 'not', schema: obj({ a: { not: { type: 'integer' } } }) },
  { name: 'if/then/else', schema: obj({ a: { type: 'string', if: { const: 'x' }, then: { const: 'x' } } }) },
  { name: 'empty schema property {}', schema: obj({ a: {} }) },
  { name: 'typeless property', schema: obj({ a: { description: 'anything' } }) },
  { name: 'nested 10 deep', schema: deep(10) },
  { name: 'nested 30 deep', schema: deep(30) },
  { name: '200 properties', schema: obj(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}`, str]))) },
  { name: 'root type array', schema: { type: 'array', items: str }, modes: ['output'] },
  { name: 'root type string', schema: str, modes: ['output'] },
  { name: 'root anyOf', schema: { anyOf: [obj({ a: str }), obj({ b: str })] } },
  // Limits across the request
  { name: '24 optional properties', schema: optionals(24), alone: true },
  { name: '25 optional properties', schema: optionals(25), alone: true },
  { name: '16 union properties', schema: unions(16), alone: true },
  { name: '17 union properties', schema: unions(17), alone: true },
  { name: '20 strict tools', schema: obj({ a: str }), tools: Array.from({ length: 20 }, () => obj({ a: str })), modes: ['strict tool'], alone: true },
  { name: '21 strict tools', schema: obj({ a: str }), tools: Array.from({ length: 21 }, () => obj({ a: str })), modes: ['strict tool'], alone: true },
  { name: '21 non-strict tools', schema: obj({ a: str }), tools: Array.from({ length: 21 }, () => obj({ a: str })), modes: ['tool'], alone: true },
];
