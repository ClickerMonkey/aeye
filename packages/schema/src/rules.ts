/**
 * Schema rules: what a model's schemas are written in, as plain data on the
 * model (`ModelInfo.schema` in `@aeye/ai`, filled by `@aeye/models`).
 *
 * A model's `schema` names a base rule set (`'anthropic'`, `'openai'`, …,
 * see {@link registerSchemaBase}) and overrides it field by field: the
 * dialect of tool arguments and of structured output, whether each is sent
 * strict, how output is delivered, and the exact limits measured for that
 * model. `profileFor(model)` builds the `Profile`s from this data alone;
 * nothing is chosen by matching the model's id.
 *
 * ```ts
 * // Claude Opus 4.8: the anthropic dialect, with its own measured grammar limits
 * schema: { base: 'anthropic', limits: { requestProperties: 66 }, tools: { limits: { objectProperties: 38 } } }
 * ```
 *
 * Everything here is JSON: it is generated into `@aeye/models`, merged with
 * measured overrides, and may be overridden again by an app.
 */

import { getProfile, LENIENT, type ConstraintSupport, type Profile, type RequestLimits, type SchemaLimits } from './profile';

// ============================================================================
// Shape
// ============================================================================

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
}

/** The rules of one kind of schema: tool arguments, or structured output. */
export interface ModelSchemaSide {
  /**
   * Whether this kind is sent strict (grammar-enforced). Unset: tools are
   * strict when the model has the `'toolsStrict'` capability, output when it
   * has `'structured'`.
   */
  readonly strict?: boolean;
  /** The profile (`getProfile` id) a strict schema is written with, e.g. `'anthropic-strict'`. */
  readonly dialect?: string;
  /** The profile a non-strict schema is written with, e.g. `'anthropic'`. */
  readonly loose?: string;
  /** Limits of one schema of this kind. */
  readonly limits?: ModelSchemaLimits;
  /** Constraint keywords the model enforces (the rest are said in words, and always validated). */
  readonly constraints?: Partial<ConstraintSupport>;
  /** String formats the model accepts, or `'all'`. */
  readonly formats?: readonly string[] | 'all';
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
// Bases
// ============================================================================

const BASES = new Map<string, ModelSchema>();

/**
 * Register a named base rule set, which a model's `schema.base` may name.
 * A base may itself have a `base`. Re-registering a name replaces it.
 */
export function registerSchemaBase(name: string, schema: ModelSchema): void {
  BASES.set(name, Object.freeze({ ...schema }));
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
 * The built-in bases, one per dialect family (see `profile.ts` for what each
 * dialect accepts and where the numbers come from):
 *
 * - `lenient`: the code shape, nothing strict (also the default of a model with no rules).
 * - `openai`: OpenAI Structured Outputs; `openai-finetuned`: as `openai`, without the keywords fine-tunes reject.
 * - `anthropic`: Claude strict tools and `output_config.format`, the output with its own profile.
 * - `google`: Gemini's JSON Schema fields; `google-openapi`: Gemini's OpenAPI `Schema`.
 * - `xai`: Grok, whose tools are always strict.
 * - `ollama`: llama.cpp grammars through Ollama's `format`.
 */
registerSchemaBase('lenient', both('lenient', 'lenient'));
registerSchemaBase('openai', both('openai-strict', 'openai'));
registerSchemaBase('openai-finetuned', { base: 'openai', ...both('openai-finetuned-strict', 'openai') });
registerSchemaBase('anthropic', { tools: { dialect: 'anthropic-strict', loose: 'anthropic' }, output: { dialect: 'anthropic-strict-output', loose: 'anthropic' } });
registerSchemaBase('google', both('google-strict', 'google'));
registerSchemaBase('google-openapi', both('google-openapi', 'google'));
registerSchemaBase('xai', { tools: { strict: true, dialect: 'xai-strict', loose: 'xai' }, output: { dialect: 'xai-strict', loose: 'xai' } });
registerSchemaBase('ollama', both('ollama', 'ollama'));

// ============================================================================
// Merging
// ============================================================================

function mergeSide(a: ModelSchemaSide | undefined, b: ModelSchemaSide | undefined): ModelSchemaSide | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    ...a,
    ...b,
    ...(a.limits || b.limits ? { limits: { ...a.limits, ...b.limits } } : {}),
    ...(a.constraints || b.constraints ? { constraints: { ...a.constraints, ...b.constraints } } : {}),
  };
}

/**
 * Two schemas as one: `over` wins field by field (sides, limits and
 * constraints merge; `formats` and the rest replace). `over.base`, when set,
 * replaces `base`.
 */
export function mergeModelSchema(base: ModelSchema | undefined, over: ModelSchema | undefined): ModelSchema | undefined {
  if (!base) return over;
  if (!over) return base;
  const tools = mergeSide(base.tools, over.tools);
  const output = mergeSide(base.output, over.output);
  const limits = base.limits || over.limits ? { ...base.limits, ...over.limits } : undefined;
  return {
    ...base,
    ...over,
    ...(tools ? { tools } : {}),
    ...(output ? { output } : {}),
    ...(limits ? { limits } : {}),
  };
}

/**
 * A schema with its base chain merged in. An unknown base name throws: a
 * model's rules must say exactly what it reads.
 */
export function resolveModelSchema(schema: ModelSchema | undefined): ResolvedModelSchema {
  const bases: string[] = [];
  let merged: ModelSchema = {};
  let current: ModelSchema | undefined = schema ?? { base: 'lenient' };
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
 * A profile with a side's rules and the request limits applied, memoized by
 * what was applied so the same rules give the same instance (and id), which
 * keeps rendering memos stable. No rules: the profile itself.
 */
export function applySchemaRules(profile: Profile, side: ModelSchemaSide | undefined, request: ModelRequestLimits | undefined, loose?: Profile): Profile {
  const l = side?.limits ?? {};
  const limits = definedEntries<SchemaLimits>({
    maxProperties: l.properties,
    maxObjectProperties: l.objectProperties,
    maxObjectOptional: l.objectOptionals,
    maxOptional: l.optionals,
    maxUnions: l.unions,
    maxDepth: l.depth,
    maxEnumValues: l.enumValues,
    maxStringChars: l.stringChars,
    largeEnumValues: l.largeEnumValues,
    maxLargeEnumChars: l.largeEnumChars,
  });
  const totals = definedEntries<SchemaLimits>({
    maxProperties: request?.requestProperties,
    maxOptional: request?.requestOptionals,
    maxUnions: request?.requestUnions,
  });
  const req = definedEntries<RequestLimits>({ maxTools: request?.tools, maxStrictTools: request?.strictTools });
  const patch = {
    ...(limits ? { limits } : {}),
    ...(totals || req ? { request: { ...req, ...(totals ? { totals } : {}) } } : {}),
    ...(l.enumSize !== undefined ? { maxEnumValues: l.enumSize } : {}),
    ...(l.depth !== undefined ? { maxDepth: l.depth } : {}),
    ...(side?.constraints ? { constraints: side.constraints } : {}),
    ...(side?.formats ? { formats: side.formats === 'all' ? 'all' : [...side.formats].sort() } : {}),
  };
  // A strict dialect with no loose one of its own (xAI) keeps falling back to LENIENT
  const sameLoose = !loose || !profile.loose || loose === profile.loose;
  if (!Object.keys(patch).length && sameLoose) return profile;
  const key = `${profile.id}${Object.keys(patch).length ? JSON.stringify(patch) : ''}${sameLoose ? '' : `~${loose!.id}`}`;
  let p = DERIVED.get(key);
  if (!p) {
    p = Object.freeze({
      ...profile,
      id: key,
      ...(patch.limits ? { limits: Object.freeze({ ...profile.limits, ...patch.limits }) } : {}),
      ...(patch.request ? {
        request: Object.freeze({
          ...profile.request,
          ...patch.request,
          ...(patch.request.totals ? { totals: Object.freeze({ ...profile.request?.totals, ...patch.request.totals }) } : {}),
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

/** The strict and loose profiles of one side of resolved rules. */
export function sideProfiles(rules: ResolvedModelSchema, kind: 'tools' | 'output'): { strict: Profile; loose: Profile } {
  const side = rules[kind];
  // Strict limits and keywords are the grammar's; a loose schema only keeps the request's tool count
  const tools = rules.limits?.tools;
  const loose = applySchemaRules(profileById(side.loose), undefined, tools !== undefined ? { tools } : undefined);
  const strictBase = profileById(side.dialect);
  const strict = strictBase.strict ? applySchemaRules(strictBase, side, rules.limits, loose) : loose;
  return { strict, loose };
}

/** The family a resolved rule set's tools are written for (`'lenient'` when none). */
export function rulesFamily(rules: ResolvedModelSchema): string {
  return getProfile(rules.tools.dialect)?.family ?? LENIENT.family;
}
