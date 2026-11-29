/**
 * From a model to its profiles. Everything comes from data on the model:
 * its `schema` rules (`@aeye/ai` `ModelInfo.schema`, generated into
 * `@aeye/models`) and its capabilities (`'toolsStrict'`, `'structured'`,
 * `'json'`). Nothing is chosen by matching the model's id or provider name,
 * so a call site never picks a profile by hand and a model's own measured
 * limits reach the planner.
 */
import { familyProfile, type Profile, type ProfileFamily } from './profile';
import { planRequest, type RenderedRequest, type RequestItem, type RequestOptions } from './request';
import { getSchemaBase, resolveModelSchema, rulesFamily, sideProfiles, type ModelSchema, type ResolvedModelSchema } from './rules';

/**
 * A model, structurally — `@aeye/ai`'s `ModelInfo` (and `@aeye/models`'
 * entries) fit as they are.
 */
export interface ModelLike {
  readonly id: string;
  readonly provider: string;
  /** The model's schema rules (see `rules.ts`). Unset: `strictFormat`, else the provider's defaults, else `lenient`. */
  readonly schema?: ModelSchema;
  /**
   * Shorthand for `schema: { base: strictFormat }` (a base name), read only
   * when `schema` is unset; `'none'` is `lenient`.
   */
  readonly strictFormat?: string;
  /** `'toolsStrict'` → strict tools; `'structured'` → strict structured output; `'json'` → non-strict structured output. */
  readonly capabilities?: ReadonlySet<string> | readonly string[];
}

/** How `profileFor` reads a model. */
export interface ProfileForOptions {
  /** The families a provider can send; a model of another family gets `lenient` rules. */
  readonly speaks?: ReadonlySet<string>;
  /** The rules of a model that has none (`schema` and `strictFormat` unset): the provider's declared default. */
  readonly defaults?: ModelSchema;
  /** `false` when the provider's API has no structured output without strict (Bedrock Converse): non-strict output goes as prompt text. */
  readonly nonStrictOutput?: boolean;
}

/** The rules a model's schemas follow: its own, else its `strictFormat`, else the defaults, else `lenient`. */
export function modelSchemaOf(model: ModelLike, defaults?: ModelSchema): ModelSchema {
  if (model.schema) return model.schema;
  const format = model.strictFormat;
  if (format === 'none') return { base: 'lenient' };
  if (format) {
    if (getSchemaBase(format)) return { base: format };
    // A family registered with `registerProfile` but no base: its own strict and loose profiles
    const strictProfile = familyProfile(format, true);
    const strict = strictProfile.id;
    const loose = strictProfile.loose?.id ?? familyProfile(format, false).id;
    return { tools: { dialect: strict, loose }, output: { dialect: strict, loose } };
  }
  return defaults ?? { base: 'lenient' };
}

/** A model's rules with their base chain merged in; `lenient` when the provider doesn't speak their family. */
export function rulesFor(model: ModelLike, opts: ProfileForOptions = {}): ResolvedModelSchema {
  const rules = resolveModelSchema(modelSchemaOf(model, opts.defaults));
  return opts.speaks && !opts.speaks.has(rulesFamily(rules)) ? resolveModelSchema({ base: 'lenient' }) : rules;
}

/** The family a model's schemas are written for, from its rules. */
export function familyOf(model: ModelLike, opts: ProfileForOptions = {}): ProfileFamily {
  return rulesFamily(rulesFor(model, opts));
}

function has(caps: ModelLike['capabilities'], cap: string): boolean {
  if (!caps) return false;
  return Array.isArray(caps) ? caps.includes(cap) : (caps as ReadonlySet<string>).has(cap);
}

/**
 * What one model reads: the profile for its tool arguments, the profile for
 * its structured output, and how output is delivered. Start a request with
 * `request(items)`.
 */
export class ModelProfile {
  constructor(
    readonly tool: Profile,
    readonly output: Profile = tool,
    /** `'prompt'` when the model has no structured output: the schema goes as prompt text. */
    readonly outputDelivery: 'structured' | 'prompt' = 'structured',
  ) {}

  /**
   * Render every schema of one request together, so the request as a whole
   * fits this model's limits (see `planRequest`). Each entry records what
   * its schema was rendered with; parse and encode through the entry.
   */
  request<const I extends readonly RequestItem[]>(items: I, opts?: RequestOptions): RenderedRequest<I> {
    return planRequest(this, items, opts);
  }

  /** Both kinds through one profile. */
  static of(profile: Profile): ModelProfile {
    return new ModelProfile(profile, profile);
  }
}

/**
 * The profiles for a model, from its data alone:
 *
 * - the rules are `model.schema` (a named base overridden field by field),
 *   else `strictFormat`, else `opts.defaults` (the provider's), else `lenient`;
 * - tools are strict when the rules say so (`tools.strict`), else when the
 *   model has `'toolsStrict'`; output when `output.strict`, else `'structured'`;
 * - each side is written with its rules' strict or loose dialect, with the
 *   model's own limits (per schema and per request) applied;
 * - output that isn't strict is delivered as the rules say (`delivery`),
 *   else as prompt text when the strict output is always compiled, the
 *   provider has no non-strict output, or the model has no `'json'`;
 * - `speaks` limits the families a provider can send (others are `lenient`).
 */
export function profileFor(model: ModelLike, opts: ProfileForOptions = {}): ModelProfile {
  const rules = rulesFor(model, opts);
  const tools = sideProfiles(rules, 'tools');
  const output = sideProfiles(rules, 'output');
  const toolsStrict = rules.tools.strict ?? has(model.capabilities, 'toolsStrict');
  const outputStrict = rules.output.strict ?? has(model.capabilities, 'structured');
  const delivery = outputStrict ? 'structured'
    : rules.delivery ?? (opts.nonStrictOutput === false || output.strict.alwaysStrictOutput || !has(model.capabilities, 'json') ? 'prompt' : 'structured');
  return new ModelProfile(toolsStrict ? tools.strict : tools.loose, outputStrict ? output.strict : output.loose, delivery);
}
