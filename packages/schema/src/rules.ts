/**
 * Schema rules: what a model's schemas are written in, as plain data on the
 * model (`ModelInfo.schema` in `@aeye/ai`, filled by `@aeye/models`).
 *
 * A model's `schema` may name a base rule set (`'anthropic'`, `'openai'`, …,
 * see {@link registerSchemaBase}) and overrides it field by field, or say
 * everything itself with no base. For tool arguments and for structured
 * output separately it gives:
 *
 * - `strict`: whether that kind is sent strict (grammar-enforced);
 * - `dialect` / `loose`: the registered profile (`getProfile` id) its strict
 *   and its non-strict schemas extend. The profile's `family` (which the
 *   provider's wire code keys on), `id` and `strict` come from it and are
 *   never data;
 * - `rules` / `limits` / `constraints` / `formats`: every other field of the
 *   strict profile, overridden one by one;
 * - `looseRules`: the same four groups for the non-strict profile.
 *
 * Plus `delivery` of non-strict output and request-wide `limits`. Every
 * option, with what each value means:
 *
 * ```ts
 * schema: {
 *   base: 'openai',                      // optional: a registered base to override
 *   tools: {
 *     strict: true,                      // unset: the 'toolsStrict' capability ('structured' for output)
 *     dialect: 'openai-strict',          // the strict profile this extends (family, id, strict come from it)
 *     loose: 'openai',                   // the non-strict profile this extends
 *     rules: {                           // shape of a strict schema (unset fields: the dialect's)
 *       optional: 'null',                // 'omit' (left out) | 'null' (required, written null)
 *       closedObjects: true,             // additionalProperties: false on every object
 *       records: 'pairs',                // 'open' (additionalProperties: V) | 'pairs' ([{key, value}])
 *       tuples: 'object',                // 'prefixItems' | 'object' ({"0": A}) | 'array' (items: anyOf)
 *       unions: 'anyOf',                 // 'anyOf' | 'tagged' (one nullable field per option)
 *       nulls: 'anyOf',                  // 'type-array' | 'anyOf' | 'nullable' (OpenAPI)
 *       allOf: false,                    // allOf accepted (else intersections are merged)
 *       conditionals: false,             // not / if-then-else accepted (else said in words)
 *       patternProperties: false,        // patternProperties accepted
 *       defs: true,                      // $defs/$ref (else named types are inlined)
 *       refSiblings: false,              // keywords beside a $ref (else it is wrapped in anyOf)
 *       recursion: true,                 // true | 'guarded' (only through optional/empty) | false
 *       any: 'json-text',                // 'empty' ({}) | 'flat' (anyOf of JSON types) | 'json-text'
 *       examples: 'description',         // 'keyword' | 'description' | 'none'
 *       propertyOrdering: false,         // emit propertyOrdering (Gemini responseSchema)
 *       rootObject: true,                // a non-object root is wrapped as { input }
 *       alwaysStrictOutput: false,       // output is always compiled: an unfitting one goes as prompt text
 *       jsonInstruction: 'Return JSON.', // appended after a schema sent as prompt text
 *       audience: 'model',               // 'model' | 'people' (forPeople() fields kept)
 *     },
 *     limits: {                          // of ONE schema; numbers
 *       properties: 5000, objectProperties: 100, objectOptionals: 50, optionals: 100, unions: 50,
 *       depth: 10,                       // deeper nesting is written as JSON text
 *       enumSize: 40,                    // a larger enum is widened to a string that lists its values
 *       enumValues: 1000, stringChars: 120000, largeEnumValues: 250, largeEnumChars: 15000,
 *     },
 *     constraints: { length: true, range: true, items: 'all', pattern: 'basic' },  // items: 'all' | 'min-0-1' | 'none'; pattern: 'full' | 'basic' | 'none'
 *     formats: ['date', 'date-time', 'uuid'],                                    // or 'all'
 *     looseRules: { rules: { rootObject: true }, limits: { enumSize: 90 }, constraints: { pattern: 'none' }, formats: 'all' },
 *   },
 *   output: { … the same … },
 *   delivery: 'structured',              // non-strict output: 'structured' (schema without strict) | 'prompt'
 *   limits: {                            // across the whole request (every STRICT schema summed)
 *     tools: 128, strictTools: 20,
 *     requestProperties: 66, requestOptionals: 24, requestUnions: 16, requestDepth: 10,
 *     requestStringChars: 120000, requestEnumValues: 1000, requestLargeEnumValues: 250, requestLargeEnumChars: 15000,
 *     requestObjectProperties: 38, requestObjectOptionals: 13,
 *   },
 * }
 * ```
 *
 * e.g. Claude Opus 4.8, the anthropic dialect with its own measured grammar
 * limits: `{ base: 'anthropic', limits: { requestProperties: 66 }, tools: { limits: { objectProperties: 38 } } }`.
 *
 * `profileFor(model)` builds the `Profile`s from this data alone; nothing is
 * chosen by matching the model's id. Everything here is JSON: it is
 * generated into `@aeye/models`, merged with measured overrides, and may be
 * overridden again by an app, one field at a time. An unknown key or value
 * is an error when the rules are resolved: a model's rules must say exactly
 * what it reads.
 */

import { getProfile, LENIENT, type ConstraintSupport, type Profile, type RequestLimits, type SchemaLimits } from './profile';

// ============================================================================
// Shape
// ============================================================================

/** The `Profile` fields a model's rules may set in `rules` (every JSON-expressible shape field). */
export type ModelSchemaRuleKey =
  | 'optional' | 'closedObjects' | 'records' | 'tuples' | 'unions' | 'nulls' | 'allOf' | 'conditionals'
  | 'patternProperties' | 'defs' | 'refSiblings' | 'recursion' | 'any' | 'examples' | 'propertyOrdering'
  | 'rootObject' | 'alwaysStrictOutput' | 'jsonInstruction' | 'audience';

/**
 * The shape of one dialect, field by field: each is the `Profile` field of
 * the same name (see `profile.ts` for what each value renders). Unset: the
 * extended profile's.
 */
export type ModelSchemaRules = { readonly [K in ModelSchemaRuleKey]?: Profile[K] };

/**
 * The `Profile` fields that are never data: `id`, `family` and `strict` come
 * from the extended profile; `loose` and `output` are the other sides of
 * the rules; the rest are set through `limits`, `constraints` and `formats`.
 */
type NotRuleKey = 'id' | 'family' | 'strict' | 'loose' | 'output' | 'limits' | 'request' | 'constraints' | 'formats' | 'maxEnumValues' | 'maxDepth';
// A new `Profile` field must be placed: in `rules`, or in `NotRuleKey` with a reason.
type Unplaced = Exclude<keyof Profile, ModelSchemaRuleKey | NotRuleKey>;
const _everyProfileFieldPlaced: [Unplaced] extends [never] ? true : Unplaced = true;
void _everyProfileFieldPlaced;

/** Limits of ONE schema (a tool's arguments, or the output), mapped onto `Profile`. */
export interface ModelSchemaLimits {
  /** Object properties summed over every level (`limits.maxProperties`). */
  readonly properties?: number;
  /** Properties of any one object (`limits.maxObjectProperties`; Anthropic "Schema is too complex"). */
  readonly objectProperties?: number;
  /** Optional properties of any one object (`limits.maxObjectOptional`). */
  readonly objectOptionals?: number;
  /** Optional properties summed (`limits.maxOptional`). */
  readonly optionals?: number;
  /** Properties with a union type, summed (`limits.maxUnions`). */
  readonly unions?: number;
  /** Levels of nesting; deeper is written as JSON text (`maxDepth` and `limits.maxDepth`). */
  readonly depth?: number;
  /** Values of one enum; a larger enum is widened to a string that lists them (`maxEnumValues`). */
  readonly enumSize?: number;
  /** Enum values summed over every enum (`limits.maxEnumValues`). */
  readonly enumValues?: number;
  /** Characters of names, enum and const values (`limits.maxStringChars`). */
  readonly stringChars?: number;
  /** An enum over this many values is a large enum... (`limits.largeEnumValues`) */
  readonly largeEnumValues?: number;
  /** ...whose values may total this many characters (`limits.maxLargeEnumChars`). */
  readonly largeEnumChars?: number;
}

/** Limits across a whole request: every tool and the output together (`Profile.request`). */
export interface ModelRequestLimits {
  /** Tools in one request (`request.maxTools`). */
  readonly tools?: number;
  /** Tools sent strict (`request.maxStrictTools`). */
  readonly strictTools?: number;
  /** Properties over every strict schema (`request.totals.maxProperties`; Anthropic "The compiled grammar is too large"). */
  readonly requestProperties?: number;
  /** Optional properties over every strict schema (`request.totals.maxOptional`). */
  readonly requestOptionals?: number;
  /** Union-typed properties over every strict schema (`request.totals.maxUnions`). */
  readonly requestUnions?: number;
  /** Deepest nesting of any strict schema (`request.totals.maxDepth`). */
  readonly requestDepth?: number;
  /** Characters of names, enum and const values over every strict schema (`request.totals.maxStringChars`). */
  readonly requestStringChars?: number;
  /** Enum values over every strict schema (`request.totals.maxEnumValues`). */
  readonly requestEnumValues?: number;
  /** An enum over this many values is a large enum... (`request.totals.largeEnumValues`) */
  readonly requestLargeEnumValues?: number;
  /** ...whose values may total this many characters, in any strict schema (`request.totals.maxLargeEnumChars`). */
  readonly requestLargeEnumChars?: number;
  /** Properties of any one object of any strict schema (`request.totals.maxObjectProperties`). */
  readonly requestObjectProperties?: number;
  /** Optional properties of any one object of any strict schema (`request.totals.maxObjectOptional`). */
  readonly requestObjectOptionals?: number;
}

/** What one dialect (the strict or the loose one of a side) is overridden with. */
export interface ModelSchemaDialect {
  /** Shape fields of the profile. */
  readonly rules?: ModelSchemaRules;
  /** Limits of one schema. */
  readonly limits?: ModelSchemaLimits;
  /** Constraint keywords the model enforces (the rest are said in words, and always validated). */
  readonly constraints?: Partial<ConstraintSupport>;
  /** String formats the model accepts, or `'all'`. */
  readonly formats?: readonly string[] | 'all';
}

/** The rules of one kind of schema: tool arguments, or structured output. Its own fields are the strict dialect's. */
export interface ModelSchemaSide extends ModelSchemaDialect {
  /**
   * Whether this kind is sent strict (grammar-enforced). Unset: tools are
   * strict when the model has the `'toolsStrict'` capability, output when it
   * has `'structured'`.
   */
  readonly strict?: boolean;
  /**
   * The profile (`getProfile` id) a strict schema extends, e.g.
   * `'anthropic-strict'`. A profile that isn't strict means this kind is
   * never strict (then `rules`, `limits`, `constraints` and `formats` must
   * be unset: say them in `looseRules`).
   */
  readonly dialect?: string;
  /** The profile a non-strict schema extends, e.g. `'anthropic'`. */
  readonly loose?: string;
  /** The non-strict dialect's overrides. */
  readonly looseRules?: ModelSchemaDialect;
}

/** Everything about the schemas a model reads: plain, serializable data. */
export interface ModelSchema {
  /** A base rule set by name ({@link registerSchemaBase}); this object overrides it field by field. */
  readonly base?: string;
  /** Tool arguments. */
  readonly tools?: ModelSchemaSide;
  /** Structured output. */
  readonly output?: ModelSchemaSide;
  /**
   * How output that isn't strict is delivered: `'structured'` (the API takes
   * a schema without strict) or `'prompt'` (the schema goes as prompt text).
   * Unset: `'prompt'` when the strict output dialect is always compiled, or
   * the model has no `'json'` capability; else `'structured'`.
   */
  readonly delivery?: 'structured' | 'prompt';
  /** Limits across the whole request. */
  readonly limits?: ModelRequestLimits;
}

/** A schema with its base chain merged in: every field the model reads. */
export interface ResolvedModelSchema {
  /** The base chain, outermost first. */
  readonly bases: readonly string[];
  readonly tools: ModelSchemaSide & { readonly dialect: string; readonly loose: string };
  readonly output: ModelSchemaSide & { readonly dialect: string; readonly loose: string };
  readonly delivery?: 'structured' | 'prompt';
  readonly limits?: ModelRequestLimits;
}

// ============================================================================
// Validation
// ============================================================================

/** How one field is checked: a primitive type, or the values allowed. */
type Check = 'boolean' | 'string' | 'number' | 'formats' | readonly (string | boolean)[];

const RULE_CHECKS: { readonly [K in ModelSchemaRuleKey]-?: 'boolean' | 'string' | readonly NonNullable<Profile[K]>[] } = {
  optional: ['omit', 'null'],
  closedObjects: 'boolean',
  records: ['open', 'pairs'],
  tuples: ['prefixItems', 'object', 'array'],
  unions: ['anyOf', 'tagged'],
  nulls: ['type-array', 'anyOf', 'nullable'],
  allOf: 'boolean',
  conditionals: 'boolean',
  patternProperties: 'boolean',
  defs: 'boolean',
  refSiblings: 'boolean',
  recursion: [true, false, 'guarded'],
  any: ['empty', 'flat', 'json-text'],
  examples: ['keyword', 'description', 'none'],
  propertyOrdering: 'boolean',
  rootObject: 'boolean',
  alwaysStrictOutput: 'boolean',
  jsonInstruction: 'string',
  audience: ['model', 'people'],
};

/** Each schema limit and the `SchemaLimits` field it sets. */
const LIMIT_FIELDS: { readonly [K in keyof ModelSchemaLimits]-?: keyof SchemaLimits | null } = {
  properties: 'maxProperties',
  objectProperties: 'maxObjectProperties',
  objectOptionals: 'maxObjectOptional',
  optionals: 'maxOptional',
  unions: 'maxUnions',
  depth: 'maxDepth',
  enumSize: null, // `Profile.maxEnumValues`
  enumValues: 'maxEnumValues',
  stringChars: 'maxStringChars',
  largeEnumValues: 'largeEnumValues',
  largeEnumChars: 'maxLargeEnumChars',
};

/** Each request limit and the `RequestLimits` field (or `totals` field) it sets. */
const REQUEST_FIELDS: { readonly [K in keyof ModelRequestLimits]-?: readonly ['request', keyof RequestLimits] | readonly ['totals', keyof SchemaLimits] } = {
  tools: ['request', 'maxTools'],
  strictTools: ['request', 'maxStrictTools'],
  requestProperties: ['totals', 'maxProperties'],
  requestOptionals: ['totals', 'maxOptional'],
  requestUnions: ['totals', 'maxUnions'],
  requestDepth: ['totals', 'maxDepth'],
  requestStringChars: ['totals', 'maxStringChars'],
  requestEnumValues: ['totals', 'maxEnumValues'],
  requestLargeEnumValues: ['totals', 'largeEnumValues'],
  requestLargeEnumChars: ['totals', 'maxLargeEnumChars'],
  requestObjectProperties: ['totals', 'maxObjectProperties'],
  requestObjectOptionals: ['totals', 'maxObjectOptional'],
};

const CONSTRAINT_CHECKS: { readonly [K in keyof ConstraintSupport]-?: Check } = {
  length: 'boolean',
  range: 'boolean',
  items: ['all', 'min-0-1', 'none'],
  pattern: ['full', 'basic', 'none'],
};

const numbers = <T extends object>(o: T): { [K in keyof T]: Check } =>
  Object.fromEntries(Object.keys(o).map(k => [k, 'number'])) as { [K in keyof T]: Check };

type Spec = { readonly [key: string]: Check | Spec };

const DIALECT_SPEC: Spec = {
  rules: RULE_CHECKS as Spec,
  limits: numbers(LIMIT_FIELDS),
  constraints: CONSTRAINT_CHECKS,
  formats: 'formats',
};

const SIDE_SPEC: Spec = { strict: 'boolean', dialect: 'string', loose: 'string', ...DIALECT_SPEC, looseRules: DIALECT_SPEC };

const SCHEMA_SPEC: Spec = {
  base: 'string',
  tools: SIDE_SPEC,
  output: SIDE_SPEC,
  delivery: ['structured', 'prompt'],
  limits: numbers(REQUEST_FIELDS),
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const show = (v: unknown) => JSON.stringify(v) ?? String(v);

function checkValue(v: unknown, check: Check | Spec, path: string, where: string): void {
  const fail = (want: string) => { throw new Error(`Schema rules${where}: ${path} is ${show(v)}, expected ${want}`); };
  if (Array.isArray(check)) {
    if (!check.includes(v as string | boolean)) fail(check.map(show).join(' | '));
  } else if (check === 'boolean' || check === 'string') {
    if (typeof v !== check) fail(`a ${check}`);
  } else if (check === 'number') {
    if (typeof v !== 'number' || !(v >= 0)) fail('a number of 0 or more');
  } else if (check === 'formats') {
    if (v !== 'all' && !(Array.isArray(v) && v.every(f => typeof f === 'string'))) fail(`"all" or a list of format names`);
  } else {
    checkObject(v, check as Spec, path, where);
  }
}

function checkObject(o: unknown, spec: Spec, path: string, where: string): void {
  if (!isObject(o)) throw new Error(`Schema rules${where}: ${path || 'the rules'} is ${show(o)}, expected an object`);
  for (const [key, value] of Object.entries(o)) {
    const at = path ? `${path}.${key}` : key;
    const check = spec[key];
    if (!check) throw new Error(`Schema rules${where}: unknown key "${at}" (known: ${Object.keys(spec).join(', ')})`);
    if (value !== undefined) checkValue(value, check, at, where);
  }
}

const VALID = new WeakSet<object>();

/**
 * Throws when a `ModelSchema` has a key or value the rules don't read
 * (an unknown key, a misspelt enum value, a wrong type), naming the path.
 * `where` says whose rules they are in the message.
 */
export function validateModelSchema(schema: ModelSchema, where?: string): void {
  if (isObject(schema) && VALID.has(schema)) return;
  checkObject(schema, SCHEMA_SPEC, '', where ? ` of ${where}` : '');
  VALID.add(schema);
}

// ============================================================================
// Bases
// ============================================================================

const BASES = new Map<string, ModelSchema>();

/**
 * Register a named base rule set, which a model's `schema.base` may name.
 * A base may itself have a `base`. Re-registering a name replaces it.
 * Its rules are checked as {@link validateModelSchema} does.
 */
export function registerSchemaBase(name: string, schema: ModelSchema): void {
  validateModelSchema(schema, `base "${name}"`);
  const frozen = Object.freeze({ ...schema });
  VALID.add(frozen);
  BASES.set(name, frozen);
}

/** A registered base by name. */
export function getSchemaBase(name: string): ModelSchema | undefined {
  return BASES.get(name);
}

/** The names of every registered base. */
export function schemaBases(): string[] {
  return [...BASES.keys()];
}

const both = (dialect: string, loose: string): Pick<ModelSchema, 'tools' | 'output'> => ({ tools: { dialect, loose }, output: { dialect, loose } });

/**
 * Gemini compiles every function declaration into a grammar, strict
 * (`VALIDATED`) or not, and a large recursive one is refused: a recursive
 * grammar of ~30 type shapes (gin's `TypeDef`) answered 502 "Limits exceeded
 * while trying to flatten schema" or 400 "too many states for serving", strict
 * and loose, also in the OpenAPI dialect. With no recursion and 3 levels of
 * nesting it is accepted; 4 or more are refused (measured on OpenRouter,
 * 2026-12-18). So tool arguments never recurse and nest at most 3 levels;
 * anything deeper (and every back-edge) is JSON text of the type, decoded
 * and validated as usual.
 */
const GEMINI_TOOL_GRAMMAR = { rules: { recursion: false }, limits: { depth: 3 } } as const satisfies ModelSchemaDialect;

/**
 * The built-in bases, one per dialect family (see `profile.ts` for what each
 * dialect accepts and where the numbers come from):
 *
 * - `lenient`: the code shape, nothing strict (also the default of a model with no rules).
 * - `openai`: OpenAI Structured Outputs; `openai-finetuned`: as `openai`, without the keywords fine-tunes reject.
 * - `anthropic`: Claude strict tools and `output_config.format`, the output with its own profile.
 * - `google`: Gemini's JSON Schema fields; `google-openapi`: Gemini's OpenAPI `Schema`. Their tools
 *   don't recurse and nest at most 3 levels (`GEMINI_TOOL_GRAMMAR`).
 * - `xai`: Grok, whose tools are always strict.
 * - `ollama`: llama.cpp grammars through Ollama's `format`.
 */
registerSchemaBase('lenient', both('lenient', 'lenient'));
registerSchemaBase('openai', both('openai-strict', 'openai'));
registerSchemaBase('openai-finetuned', { base: 'openai', ...both('openai-finetuned-strict', 'openai') });
registerSchemaBase('anthropic', { tools: { dialect: 'anthropic-strict', loose: 'anthropic' }, output: { dialect: 'anthropic-strict-output', loose: 'anthropic' } });
registerSchemaBase('google', { tools: { dialect: 'google-strict', loose: 'google', ...GEMINI_TOOL_GRAMMAR, looseRules: GEMINI_TOOL_GRAMMAR }, output: { dialect: 'google-strict', loose: 'google' } });
registerSchemaBase('google-openapi', { tools: { dialect: 'google-openapi', loose: 'google', ...GEMINI_TOOL_GRAMMAR, looseRules: GEMINI_TOOL_GRAMMAR }, output: { dialect: 'google-openapi', loose: 'google' } });
registerSchemaBase('xai', { tools: { strict: true, dialect: 'xai-strict', loose: 'xai' }, output: { dialect: 'xai-strict', loose: 'xai' } });
registerSchemaBase('ollama', both('ollama', 'ollama'));

// ============================================================================
// Merging
// ============================================================================

/** Two objects as one, `b` winning field by field; `undefined` when both are. */
function shallow<T extends object>(a: T | undefined, b: T | undefined): T | undefined {
  return a || b ? { ...a, ...b } as T : undefined;
}

function mergeDialect<T extends ModelSchemaDialect>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a) return b;
  if (!b) return a;
  const rules = shallow(a.rules, b.rules);
  const limits = shallow(a.limits, b.limits);
  const constraints = shallow(a.constraints, b.constraints);
  return {
    ...a,
    ...b,
    ...(rules ? { rules } : {}),
    ...(limits ? { limits } : {}),
    ...(constraints ? { constraints } : {}),
  };
}

function mergeSide(a: ModelSchemaSide | undefined, b: ModelSchemaSide | undefined): ModelSchemaSide | undefined {
  const side = mergeDialect(a, b);
  if (!a || !b) return side;
  const looseRules = mergeDialect(a.looseRules, b.looseRules);
  return { ...side, ...(looseRules ? { looseRules } : {}) };
}

/**
 * Two schemas as one: `over` wins field by field (sides, their `rules`,
 * `limits`, `constraints` and `looseRules`, and the request limits merge;
 * `formats` and the rest replace). `over.base`, when set, replaces `base`.
 */
export function mergeModelSchema(base: ModelSchema | undefined, over: ModelSchema | undefined): ModelSchema | undefined {
  if (!base) return over;
  if (!over) return base;
  const tools = mergeSide(base.tools, over.tools);
  const output = mergeSide(base.output, over.output);
  const limits = shallow(base.limits, over.limits);
  return {
    ...base,
    ...over,
    ...(tools ? { tools } : {}),
    ...(output ? { output } : {}),
    ...(limits ? { limits } : {}),
  };
}

/**
 * A schema with its base chain merged in. An unknown base name, key or
 * value throws: a model's rules must say exactly what it reads.
 */
export function resolveModelSchema(schema: ModelSchema | undefined): ResolvedModelSchema {
  const bases: string[] = [];
  let merged: ModelSchema = {};
  let current: ModelSchema | undefined = schema ?? { base: 'lenient' };
  validateModelSchema(current);
  const layers: ModelSchema[] = [];
  while (current) {
    layers.unshift(current);
    const name: string | undefined = current.base;
    if (!name) break;
    if (bases.includes(name)) throw new Error(`Schema base "${name}" includes itself`);
    bases.push(name);
    const next = BASES.get(name);
    if (!next) throw new Error(`Unknown schema base "${name}" (registered: ${[...BASES.keys()].join(', ')})`);
    current = next;
  }
  for (const layer of layers) merged = mergeModelSchema(merged, layer)!;
  const side = (s: ModelSchemaSide | undefined) => {
    const dialect = s?.dialect ?? s?.loose ?? 'lenient';
    return { ...s, dialect, loose: s?.loose ?? dialect };
  };
  return {
    bases,
    tools: side(merged.tools),
    output: side(merged.output),
    ...(merged.delivery ? { delivery: merged.delivery } : {}),
    ...(merged.limits ? { limits: merged.limits } : {}),
  };
}

// ============================================================================
// Profiles from rules
// ============================================================================

/** A profile by id, or an error naming what is registered. */
function profileById(id: string): Profile {
  const p = getProfile(id);
  if (!p) throw new Error(`Unknown schema profile "${id}"`);
  return p;
}

const DERIVED = new Map<string, Profile>();

function definedEntries<T extends object>(o: { [K in keyof T]?: T[K] | undefined }): Partial<T> | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return Object.keys(out).length ? (out as Partial<T>) : undefined;
}

/**
 * A profile with a dialect's overrides and the request limits applied,
 * memoized by what was applied so the same rules give the same instance
 * (and id), which keeps rendering memos stable. A rule equal to the
 * profile's own value is no change. No changes: the profile itself.
 */
export function applySchemaRules(profile: Profile, side: ModelSchemaDialect | undefined, request: ModelRequestLimits | undefined, loose?: Profile): Profile {
  // Built in a fixed key order, so the memo key doesn't depend on how the rules were merged
  const rules: Record<string, unknown> = {};
  for (const key of Object.keys(RULE_CHECKS) as ModelSchemaRuleKey[]) {
    const v = side?.rules?.[key];
    if (v !== undefined && v !== profile[key]) rules[key] = v;
  }
  const l = side?.limits ?? {};
  const limits: Record<string, number> = {};
  for (const [key, field] of Object.entries(LIMIT_FIELDS)) {
    const v = l[key as keyof ModelSchemaLimits];
    if (field && v !== undefined) limits[field] = v;
  }
  const totals: Record<string, number> = {};
  const req: Record<string, number> = {};
  for (const [key, [where, field]] of Object.entries(REQUEST_FIELDS)) {
    const v = request?.[key as keyof ModelRequestLimits];
    if (v !== undefined) (where === 'totals' ? totals : req)[field] = v;
  }
  const constraints = side?.constraints
    ? definedEntries<ConstraintSupport>({ length: side.constraints.length, range: side.constraints.range, items: side.constraints.items, pattern: side.constraints.pattern })
    : undefined;
  const has = (o: object) => Object.keys(o).length > 0;
  const patch = {
    ...(has(rules) ? { rules } : {}),
    ...(has(limits) ? { limits } : {}),
    ...(has(totals) || has(req) ? { request: { ...req, ...(has(totals) ? { totals } : {}) } } : {}),
    ...(l.enumSize !== undefined ? { maxEnumValues: l.enumSize } : {}),
    ...(l.depth !== undefined ? { maxDepth: l.depth } : {}),
    ...(constraints ? { constraints } : {}),
    ...(side?.formats ? { formats: side.formats === 'all' ? 'all' : [...side.formats].sort() } : {}),
  };
  const sameLoose = !loose || loose === profile.loose;
  if (!has(patch) && sameLoose) return profile;
  const key = `${profile.id}${has(patch) ? JSON.stringify(patch) : ''}${sameLoose ? '' : `~${loose!.id}`}`;
  let p = DERIVED.get(key);
  if (!p) {
    const r = patch.request as (RequestLimits & { totals?: SchemaLimits }) | undefined;
    p = Object.freeze({
      ...profile,
      ...patch.rules,
      id: key,
      ...(patch.limits ? { limits: Object.freeze({ ...profile.limits, ...patch.limits }) } : {}),
      ...(r ? {
        request: Object.freeze({
          ...profile.request,
          ...r,
          ...(r.totals ? { totals: Object.freeze({ ...profile.request?.totals, ...r.totals }) } : {}),
        }),
      } : {}),
      ...(patch.maxEnumValues !== undefined ? { maxEnumValues: patch.maxEnumValues } : {}),
      ...(patch.maxDepth !== undefined ? { maxDepth: patch.maxDepth } : {}),
      ...(patch.constraints ? { constraints: Object.freeze({ ...profile.constraints, ...patch.constraints }) } : {}),
      ...(patch.formats ? { formats: patch.formats === 'all' ? 'all' : new Set(patch.formats as string[]) } : {}),
      ...(sameLoose ? {} : { loose }),
    }) as Profile;
    DERIVED.set(key, p);
  }
  return p;
}

const dialectSet = (d: ModelSchemaDialect) => (['rules', 'limits', 'constraints', 'formats'] as const).filter(k => d[k] !== undefined);

/** The strict and loose profiles of one side of resolved rules. */
export function sideProfiles(rules: ResolvedModelSchema, kind: 'tools' | 'output'): { strict: Profile; loose: Profile } {
  const side = rules[kind];
  // Strict limits and request totals are the grammar's; a loose schema only keeps the request's tool count
  const tools = rules.limits?.tools;
  const looseBase = profileById(side.loose);
  const loose = applySchemaRules(looseBase, side.looseRules, tools !== undefined ? { tools } : undefined);
  const strictBase = profileById(side.dialect);
  // What a schema that can't be strict falls back to: the side's loose profile, except that a
  // strict dialect with no loose one of its own (xAI) keeps LENIENT unless the loose one was customised
  const customised = !!side.looseRules && applySchemaRules(looseBase, side.looseRules, undefined) !== looseBase;
  const fallback = strictBase.loose || customised ? loose : undefined;
  if (!strictBase.strict) {
    const set = dialectSet(side);
    if (set.length) {
      throw new Error(`Schema rules: ${kind}.${set.join(`, ${kind}.`)} set, but its dialect "${side.dialect}" is not strict, so ${kind} are never strict; say them in ${kind}.looseRules`);
    }
    return { strict: loose, loose };
  }
  return { strict: applySchemaRules(strictBase, side, rules.limits, fallback), loose };
}

/** The family a resolved rule set's tools are written for (`'lenient'` when none). */
export function rulesFamily(rules: ResolvedModelSchema): string {
  return getProfile(rules.tools.dialect)?.family ?? LENIENT.family;
}
