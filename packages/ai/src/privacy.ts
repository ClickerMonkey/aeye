/**
 * Zero data retention (ZDR): calls that leave nothing behind at the provider
 * once they are answered (no stored prompts or outputs, no abuse-monitoring
 * logs, no training).
 *
 * A call requires ZDR when its metadata says `zdr: true` (per call, or in the
 * AI's `defaultMetadata`) or when its provider's config does
 * (`Provider.requiresZDR`). Then:
 *
 * - selection only picks models whose provider can call them with ZDR
 *   (`Provider.zdrRefusal` says nothing against them);
 * - a model named outright that can't be called with ZDR is refused with a
 *   `ZDRError` before anything is sent;
 * - the provider sends what holds ZDR on its API (OpenRouter
 *   `provider.zdr: true` and `data_collection: 'deny'`, OpenAI `store: false`)
 *   and refuses what can't keep it (batches, file uploads, …).
 *
 * A provider that doesn't implement `zdrRefusal` is never called when ZDR is
 * required. How each provider holds ZDR, with sources:
 * docs/plans/zdr-2026-11-30.md.
 */

import type { ModelInfo, ModelPrivacy, ZDRMeans } from './types.js';

/**
 * A call that required zero data retention and could not have it. Nothing
 * was sent.
 */
export class ZDRError extends Error {
  override readonly name = 'ZDRError';

  constructor(
    // The provider that would have served the call
    public readonly provider: string,
    // The model asked for
    public readonly model: string,
    // Why it can't be called with zero data retention
    public readonly reason: string,
  ) {
    super(`Zero data retention is required, so ${model} on ${provider} was not called: ${reason}`);
  }
}

/**
 * How a provider holds zero data retention, for `zdrRefusal`.
 */
export interface ZDRPolicy {
  // The provider's name, for messages
  provider: string;
  /**
   * How the provider keeps nothing, for a model whose data doesn't say
   * (`ModelPrivacy.zdrBy`), or `false` when it never does (with `never`
   * saying why).
   */
  by: ZDRMeans | false;
  // Why the provider never keeps nothing (`by: false`)
  never?: string;
  // The account has a ZDR arrangement with the provider (needed for `by: 'account'`)
  account?: boolean;
}

/**
 * Why a model can't be called with zero data retention, or undefined when it
 * can. Reads the model's data (`ModelInfo.privacy`) over the provider's
 * policy:
 *
 * - a provider that never keeps nothing refuses every model;
 * - a model whose data says `zdr: false` is refused;
 * - `account`: only when the account has a ZDR arrangement (`account`);
 * - `request` and `host`: always (the request asks for it, or the host keeps
 *   nothing). A model with no data is allowed: the request still asks
 *   (OpenRouter refuses it when no ZDR endpoint serves it).
 *
 * @param model The model, or just its id when nothing more is known
 * @param policy How the provider holds ZDR
 */
export function zdrRefusal(model: Pick<ModelInfo, 'id'> & { privacy?: ModelPrivacy }, policy: ZDRPolicy): string | undefined {
  const { provider } = policy;
  if (policy.by === false) {
    return policy.never ?? `${provider} offers no zero data retention`;
  }
  const privacy = model.privacy;
  if (privacy?.zdr === false) {
    return privacy.reason ?? `${provider} serves ${model.id} only with data retention`;
  }
  const by = privacy?.zdrBy ?? policy.by;
  if (by === 'account' && !policy.account) {
    return `${provider} keeps no data only for an account with a zero-data-retention arrangement; set the provider's \`privacy.zdrAccount\` when this account has one`;
  }
  return undefined;
}

/**
 * Whether a call's metadata asks for zero data retention.
 *
 * @param metadatas The call's metadata, from wherever it may come (context, call, defaults)
 */
export function zdrRequested(...metadatas: Array<{ zdr?: boolean } | undefined>): boolean {
  return metadatas.some(metadata => metadata?.zdr === true);
}

/**
 * Refuse a call that requires zero data retention when its model can't keep
 * it.
 *
 * @param provider The provider's name
 * @param model The model
 * @param refusal Why it can't, from `zdrRefusal` (undefined when it can)
 * @throws {ZDRError} When there is a refusal
 */
export function assertZDR(provider: string, model: string, refusal: string | undefined): void {
  if (refusal !== undefined) {
    throw new ZDRError(provider, model, refusal);
  }
}

/**
 * Refuse something a provider can't do with zero data retention (a batch, a
 * stored file, a hosted container) when the call requires it.
 *
 * @param zdr Whether the call requires zero data retention
 * @param provider The provider's name
 * @param model The model
 * @param what What would keep data, and where
 * @throws {ZDRError} When the call requires zero data retention
 */
export function refuseUnderZDR(zdr: boolean, provider: string, model: string, what: string): void {
  if (zdr) {
    throw new ZDRError(provider, model, what);
  }
}

/**
 * Refuse hosted tools that keep data when the call requires zero data
 * retention.
 *
 * @param zdr Whether the call requires zero data retention
 * @param provider The provider's name
 * @param model The model
 * @param tools The call's hosted tools
 * @param kept The hosted tool types that keep data on this provider, with why
 * @throws {ZDRError} When the call requires zero data retention and uses one
 */
export function refuseHostedToolsUnderZDR(
  zdr: boolean,
  provider: string,
  model: string,
  tools: ReadonlyArray<{ type: string }> | undefined,
  kept: Readonly<Record<string, string>>,
): void {
  const tool = zdr ? tools?.find(tool => kept[tool.type] !== undefined) : undefined;
  if (tool) {
    throw new ZDRError(provider, model, `the ${tool.type} hosted tool ${kept[tool.type]}`);
  }
}
