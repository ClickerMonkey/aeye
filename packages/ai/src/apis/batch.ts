/**
 * Batch API
 *
 * Runs many chat requests as one batch at the provider: typically half the
 * price of running them one by one, with results within about a day.
 *
 * @example
 * ```typescript
 * const job = await ai.batch.submit(reviews.map(review => ({
 *   messages: [{ role: 'user', content: `Classify: ${review}` }],
 * })), {});
 *
 * const done = await ai.batch.wait(job, {});
 * for (const result of done.results ?? []) {
 *   console.log(result.response?.content ?? result.error);
 * }
 * ```
 */

import { ZDRError, zdrRequested } from '../privacy.js';
import { accumulateUsage } from '@aeye/core';
import type { AI } from '../ai.js';
import type {
  AIBaseTypes,
  AIContext,
  AIContextAny,
  AIContextRequired,
  BatchJob,
  BatchStatus,
  ModelInfo,
  Request,
  Usage,
} from '../types.js';

/**
 * Statuses a batch never leaves.
 */
const FINAL: ReadonlySet<BatchStatus> = new Set<BatchStatus>(['completed', 'failed', 'expired', 'cancelled']);

/**
 * Batch price as a share of the regular price, for providers that don't
 * report a batch's cost and models with no batch variant listed
 * (`ModelInfo.batchOnly`): OpenAI and OpenRouter bill batches at about half
 * price.
 */
const BATCH_PRICE = 0.5;

/**
 * A live call (anything but `ai.batch`) named a model that runs only in
 * batches (`ModelInfo.batchOnly`). Nothing was sent.
 */
export class BatchOnlyError extends Error {
  override readonly name = 'BatchOnlyError';

  constructor(
    // The provider of the model
    public readonly provider: string,
    // The model asked for
    public readonly model: string,
    // The model it batches (`ModelInfo.batchOf`), which a live call can name instead
    public readonly batchOf?: string,
  ) {
    super(`${model} on ${provider} runs only in batches (ai.batch)${batchOf ? `; name ${batchOf} for a live call` : ''}`);
  }
}

/**
 * Refuse a model that runs only in batches, for a live call.
 *
 * @param model The model the call would go to
 * @throws {BatchOnlyError} When the model is `batchOnly`
 */
export function assertLiveModel(model: Pick<ModelInfo, 'id' | 'provider' | 'batchOnly' | 'batchOf'>): void {
  if (model.batchOnly) {
    throw new BatchOnlyError(model.provider, model.id, model.batchOf);
  }
}

/**
 * Options for waiting on a batch.
 */
export interface BatchWaitOptions {
  // Milliseconds between checks. Default 30 seconds.
  interval?: number;
  // Stops waiting when aborted
  signal?: AbortSignal;
}

/**
 * BatchAPI submits chat requests as provider batches and collects their results.
 *
 * @template T - AIBaseTypes container with all type information
 */
export class BatchAPI<T extends AIBaseTypes> {
  // Completed batches already reported to the afterBatch hook
  private readonly reported = new Set<string>();

  constructor(private ai: AI<T>) {}

  /**
   * Submit chat requests to run as one batch on one model. The model is
   * selected for the first request, so pin one with `metadata.model` when
   * the requests differ in what they need. The onModelSelected hook runs
   * once, and beforeRequest runs for each request (so budget checks can
   * stop the batch) with the batch price estimate.
   *
   * Selection picks regular models, as for chat. A batch-only model
   * (`ModelInfo.batchOnly`, such as OpenRouter's `:batch` variants) may be
   * named: the batch is sent as the model it batches (`batchOf`), which is
   * the id a provider's batch endpoint takes, and priced at its prices.
   *
   * @param requests - The chat requests, whose results come back in this order.
   * @param ctx - The context.
   */
  async submit(requests: Request[], ctx: AIContextRequired<T>): Promise<BatchJob> {
    const [first] = requests;
    if (!first) {
      throw new Error('A batch needs at least one request');
    }

    const { hooks } = this.ai;
    const fullCtx = await this.ai.buildContext(ctx);
    const found = await this.ai.chat.getModelFor(first, fullCtx, false);
    const selected = found && ((await hooks.onModelSelected?.(fullCtx, first, found)) || found);
    if (!selected?.provider.submitBatch) {
      throw new Error(`No model found that can run a batch${selected ? `: ${selected.model.provider} does not offer batches` : ''}`);
    }
    // A batch's requests and results wait at the provider until collected: never under zero data retention
    if (zdrRequested(this.ai.config.defaultMetadata as { zdr?: boolean } | undefined, fullCtx.metadata as { zdr?: boolean } | undefined)
      || selected.provider.requiresZDR?.(selected.provider.config) === true) {
      throw new ZDRError(selected.model.provider, selected.model.id, 'a batch keeps its requests and results at the provider until they are collected');
    }
    // A batch-only model is sent as the model it batches, the id a provider's batch takes
    const model = this.batchTarget(selected.model);
    requests = requests.map(request => this.ai.chat.withMaxTokens(request, model));
    for (const request of requests) {
      const usage = this.ai.estimateRequestUsage(request);
      await hooks.beforeRequest?.(fullCtx, request, { ...selected, model }, usage, this.ai.guardEstimate(model, this.batchCost(model, usage), 'batch'));
    }

    // The provider reads the selected model from the context, as for chat
    const providerCtx: AIContextAny = { ...fullCtx, metadata: { ...fullCtx.metadata, model } };
    return selected.provider.submitBatch(requests, providerCtx, selected.providerConfig);
  }

  /**
   * The model a batch is sent with: a batch-only model's `batchOf` (the
   * registered model, or the batch-only model under that id when the base
   * isn't registered), any other model itself.
   *
   * @param model The selected model
   */
  private batchTarget<M extends ModelInfo>(model: M): M {
    if (!model.batchOnly || !model.batchOf) {
      return model;
    }
    const base = this.ai.registry.getModel(`${model.provider}/${model.batchOf}`);
    if (base && base.provider === model.provider) {
      return base as unknown as M;
    }
    const { batchOnly: _batchOnly, batchOf: _batchOf, ...rest } = model;
    return { ...rest, id: model.batchOf, name: model.batchOf } as M;
  }

  /**
   * What a batch's usage costs on a model: at the prices of the model's
   * batch variant (`ModelInfo.batchOnly`, `batchOf` this model) when the
   * provider lists one (or the model is one), else at the batch share of
   * its regular prices.
   *
   * @param model The model the batch runs on
   * @param usage The batch's usage
   */
  private batchCost(model: ModelInfo, usage: Usage): number {
    const variant = model.batchOnly ? model : this.ai.registry.getBatchVariant(model);
    return variant
      ? this.ai.calculateCost(variant as Parameters<AI<T>['calculateCost']>[0], usage)
      : this.ai.calculateCost(model as Parameters<AI<T>['calculateCost']>[0], usage) * BATCH_PRICE;
  }

  /**
   * The batch as it stands now, with results once it completes. The first
   * time this sees a batch completed, it reports the batch's usage and cost
   * to the afterBatch hook.
   *
   * @param job - A batch from `submit`.
   * @param ctx - The context.
   */
  async get(job: BatchJob, ctx: AIContextRequired<T>): Promise<BatchJob> {
    const provider = this.ai.registry.getProvider(job.provider);
    if (!provider?.getBatch) {
      throw new Error(`Provider "${job.provider}" does not offer batches`);
    }
    const fullCtx = await this.ai.buildContext(ctx);
    const current = await provider.getBatch(job, fullCtx);
    const key = `${current.provider}:${current.id}`;
    if (current.status === 'completed' && current.results && !this.reported.has(key)) {
      this.reported.add(key);
      await this.report(current, fullCtx);
    }
    return current;
  }

  /**
   * Report a completed batch to the afterBatch hook: the usage of its
   * results, and the cost the provider reported or else the batch price of
   * that usage.
   */
  private async report(job: BatchJob, ctx: AIContext<T>): Promise<void> {
    const usage: Usage = {};
    for (const result of job.results ?? []) {
      accumulateUsage(usage, result.response?.usage);
    }
    const registered = this.ai.registry.getModel(`${job.provider}/${job.model}`) ?? this.ai.registry.getModel(job.model);
    const model = registered ?? this.ai.registry.getBatchVariant({ id: job.model, provider: job.provider });
    const cost = job.cost ?? usage.cost ?? (model ? this.batchCost(model, usage) : 0);
    await this.ai.hooks.afterBatch?.(ctx, job, usage, cost);
  }

  /**
   * Check the batch until it finishes, then return it with its results.
   * A running batch is first checked after one interval: a batch just
   * submitted can take a moment to become visible at the provider.
   *
   * @param job - A batch from `submit`.
   * @param ctx - The context.
   * @param options - How often to check, and when to stop.
   */
  async wait(job: BatchJob, ctx: AIContextRequired<T>, options: BatchWaitOptions = {}): Promise<BatchJob> {
    const { interval = 30_000, signal } = options;
    let current = FINAL.has(job.status) ? await this.get(job, ctx) : job;
    while (!FINAL.has(current.status)) {
      await new Promise((resolve) => setTimeout(resolve, interval));
      signal?.throwIfAborted();
      current = await this.get(current, ctx);
    }
    return current;
  }
}
