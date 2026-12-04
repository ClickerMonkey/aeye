/**
 * Which ids a Bedrock region serves a model by: the base id on demand, or an
 * inference profile (`us.`, `eu.`, `apac.`, `jp.`, `au.`, `global.` ...).
 * What the region says (ListFoundationModels + ListInferenceProfiles) wins
 * over the registry's `inRegion` / `inferenceIds`, which hold only for the
 * region the model data was gathered in.
 */

import type { FoundationModelSummary, InferenceProfileSummary } from '@aws-sdk/client-bedrock';

/**
 * Narrow geographies some regions have profiles for, ahead of their broad one.
 */
const NARROW_GEOGRAPHIES: Record<string, string> = {
  'ap-northeast-1': 'jp',
  'ap-northeast-3': 'jp',
  'ap-southeast-2': 'au',
  'ap-southeast-4': 'au',
  'ap-south-1': 'in',
  'ap-south-2': 'in',
};

/**
 * The inference profile geographies a region calls through, most local
 * first, without `global`: `ap-northeast-1` → `['jp', 'apac']`,
 * `us-east-2` → `['us']`, `us-gov-west-1` → `['us-gov']`.
 */
export function regionGeographies(region: string): string[] {
  if (region.startsWith('us-gov')) return ['us-gov'];
  if (region.startsWith('ap-')) {
    const narrow = NARROW_GEOGRAPHIES[region];
    return narrow ? [narrow, 'apac'] : ['apac'];
  }
  return [region.split('-')[0]];
}

/**
 * The profile to call a model by in a region: the region's own geographies,
 * most local first, then global.
 *
 * - `regionListed`: the profiles are what the region's ListInferenceProfiles
 *   returned, all callable there, so another one that isn't global is taken
 *   before global, and the first one when nothing else matches.
 * - Otherwise they're the registry's (`inferenceIds`, every geography), and
 *   with no local or global one the base id is returned. Without any, the
 *   region's broad geography is guessed.
 */
export function pickProfile(id: string, region: string, profiles: readonly string[], regionListed = false): string {
  const geographies = regionGeographies(region);
  if (!profiles.length) {
    return regionListed ? id : `${geographies[geographies.length - 1]}.${id}`;
  }
  const local = geographies.map(g => `${g}.${id}`).find(p => profiles.includes(p));
  const global = profiles.find(p => p === `global.${id}`);
  if (!regionListed) {
    return local ?? global ?? id;
  }
  return local
    ?? profiles.find(p => !p.startsWith('global.'))
    ?? global
    ?? profiles[0];
}

/**
 * The model id in a foundation model ARN
 * (`arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-...`).
 */
export function modelIdFromArn(arn: string | undefined): string | undefined {
  const at = arn?.indexOf('foundation-model/') ?? -1;
  return at >= 0 ? arn!.slice(at + 'foundation-model/'.length) : undefined;
}

/**
 * A listed id without the context-length suffix Bedrock adds to its
 * provisioned variants: `meta.llama3-1-8b-instruct-v1:0:128k` →
 * `meta.llama3-1-8b-instruct-v1:0`.
 */
export function withoutVariantSuffix(id: string): string {
  return id.replace(/^(.+:\d+):[^:]+$/, '$1');
}

/**
 * How a region serves one model.
 */
export interface BedrockRegionEntry {
  /** The model's own (base) id. */
  modelId: string;
  /** The id to send in this region. */
  sendId: string;
  /** Callable by its base id (on-demand throughput). */
  onDemand: boolean;
  /** The system-defined, active inference profiles that serve it here. */
  profiles: string[];
  /** The ListFoundationModels entry, when the region lists the model. */
  summary?: FoundationModelSummary;
}

/**
 * The models a region can call, from its foundation model listing and its
 * system-defined inference profiles. A model listed only for provisioned
 * throughput, with no profile, is left out (nothing can call it on demand).
 */
export function regionEntries(region: string, summaries: readonly FoundationModelSummary[], profiles: readonly InferenceProfileSummary[]): BedrockRegionEntry[] {
  const byModel = new Map<string, string[]>();
  for (const profile of profiles) {
    if (profile.status && profile.status !== 'ACTIVE') continue;
    if (profile.type && profile.type !== 'SYSTEM_DEFINED') continue;
    const profileId = profile.inferenceProfileId;
    if (!profileId) continue;
    const models = new Set((profile.models ?? []).map(m => modelIdFromArn(m.modelArn)).filter((m): m is string => !!m));
    for (const model of models) {
      const list = byModel.get(model) ?? [];
      if (!list.includes(profileId)) list.push(profileId);
      byModel.set(model, list);
    }
  }

  const entries = new Map<string, BedrockRegionEntry>();
  for (const summary of summaries) {
    const modelId = summary.modelId;
    if (!modelId) continue;
    // A listing without inference types says nothing against on demand
    const types = summary.inferenceTypesSupported;
    const onDemand = !types || types.includes('ON_DEMAND');
    const modelProfiles = byModel.get(modelId) ?? [];
    if (!onDemand && !modelProfiles.length) continue;
    entries.set(modelId, { modelId, onDemand, profiles: modelProfiles, summary, sendId: onDemand ? modelId : pickProfile(modelId, region, modelProfiles, true) });
  }
  for (const [modelId, modelProfiles] of byModel) {
    if (!entries.has(modelId)) {
      entries.set(modelId, { modelId, onDemand: false, profiles: modelProfiles, sendId: pickProfile(modelId, region, modelProfiles, true) });
    }
  }
  return [...entries.values()];
}
