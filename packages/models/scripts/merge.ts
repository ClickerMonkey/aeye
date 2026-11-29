/**
 * Merging a provider's scrape with its overrides (see overrides/types.ts).
 */

import type { ModelInfo } from '@aeye/ai';
import { mergeData } from '@aeye/ai';
import type { ModelPatch, PatternRule, ProviderOverrides, SetPatch } from '../overrides/types.js';

/** What a merge did that someone should look at. */
export interface MergeReport {
  /** Exact-id overrides (`models`, `measured`) for models the scrape no longer has. */
  readonly stale: string[];
  /** Rules that matched no model. */
  readonly unusedRules: string[];
}

function patchSet<T>(current: ReadonlySet<T> | undefined, patch: SetPatch<T> | undefined): Set<T> | undefined {
  if (patch === undefined) return current ? new Set(current) : undefined;
  if (Array.isArray(patch)) return new Set(patch as readonly T[]);
  const { add = [], remove = [] } = patch as { add?: readonly T[]; remove?: readonly T[] };
  const out = new Set(current ?? []);
  for (const value of add) out.add(value);
  for (const value of remove) out.delete(value);
  return out;
}

/** A model with a patch applied over it. */
export function applyPatch(model: ModelInfo, patch: ModelPatch): ModelInfo {
  const { capabilities, supportedParameters, ...rest } = patch;
  let out = { ...model } as ModelInfo;
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) continue;
    (out as unknown as Record<string, unknown>)[key] = mergeData((out as unknown as Record<string, unknown>)[key], value);
  }
  if (capabilities !== undefined) out.capabilities = patchSet(out.capabilities, capabilities)!;
  if (supportedParameters !== undefined) out.supportedParameters = patchSet(out.supportedParameters, supportedParameters);
  return out;
}

/** A patch applied UNDER a model: the model's own values win, sets are patched first. */
function applyUnder(model: ModelInfo, patch: ModelPatch): ModelInfo {
  const { capabilities, supportedParameters, ...rest } = patch;
  const base = { ...rest } as Record<string, unknown>;
  const out = { ...model } as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    out[key] = out[key] === undefined ? value : mergeData(value, out[key]);
  }
  const merged = out as unknown as ModelInfo;
  if (capabilities !== undefined) merged.capabilities = patchSet(merged.capabilities, capabilities)!;
  if (supportedParameters !== undefined) merged.supportedParameters = patchSet(merged.supportedParameters, supportedParameters);
  return merged;
}

function matches(rule: PatternRule, id: string): boolean {
  return new RegExp(rule.match).test(id);
}

/**
 * The scraped models with a provider's overrides merged in (in the order
 * overrides/types.ts describes), and what was stale.
 */
export function mergeOverrides(scraped: readonly ModelInfo[], overrides: ProviderOverrides): { models: ModelInfo[]; report: MergeReport } {
  const used = new Set<PatternRule>();
  const excluded = (id: string) => (overrides.exclude ?? []).some(rule => new RegExp(rule.match).test(id));
  const models = scraped.filter(model => !excluded(model.id)).map(model => {
    let out = { ...model, provider: overrides.provider } as ModelInfo;
    // Rules are more specific than defaults: applied under the scrape last-first, so a later rule
    // beats an earlier one and every rule beats the defaults (the scrape beats them all)
    const matched = (overrides.rules ?? []).filter(rule => matches(rule, model.id));
    for (const rule of matched) used.add(rule);
    for (const rule of [...matched].reverse()) {
      if (!rule.over) out = applyUnder(out, rule.set);
    }
    if (overrides.defaults) out = applyUnder(out, overrides.defaults);
    for (const rule of matched) {
      if (rule.over) out = applyPatch(out, rule.set);
    }
    const fix = overrides.models?.[model.id];
    if (fix) out = applyPatch(out, fix);
    const measured = overrides.measured?.[model.id];
    if (measured) out = applyPatch(out, measured);
    return out;
  });
  const ids = new Set(scraped.map(m => m.id));
  const stale = [...new Set([...Object.keys(overrides.models ?? {}), ...Object.keys(overrides.measured ?? {})])].filter(id => !ids.has(id));
  const unusedRules = (overrides.rules ?? []).filter(rule => !used.has(rule)).map(rule => `/${rule.match}/ (${rule.why})`);
  return { models, report: { stale, unusedRules } };
}
