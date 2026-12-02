/**
 * Rerank API
 *
 * Orders documents by relevance to a query, typically the candidates a
 * search or embedding lookup found.
 *
 * @example
 * ```typescript
 * const { results } = await ai.rerank.get({ query: 'capital of France', documents });
 * const best = documents[results[0].index];
 * ```
 */

import type { Usage } from '@aeye/core';
import type {
  AIBaseTypes,
  AIContext,
  ModelCapability,
  ModelHandlerFor,
  RerankRequest,
  RerankResponse,
  SelectedModelFor
} from '../types.js';
import { GetAPI } from './get.js';

/**
 * Documents one rerank "search" covers: Cohere bills a query with up to 100
 * documents as one search (docs.cohere.com/docs/rerank, "How it's billed"),
 * so a per-request price counts once per 100 documents.
 */
export const RERANK_DOCUMENTS_PER_SEARCH = 100;

export class RerankAPI<T extends AIBaseTypes> extends GetAPI<T, RerankRequest, RerankResponse> {
  /** How many searches each estimate covers, for its per-request price. */
  private readonly searches = new WeakMap<Usage, number>();

  protected getRequiredCapabilities(provided: ModelCapability[]): ModelCapability[] {
    return ['rerank', ...provided];
  }

  protected getNoModelFoundError(): string {
    return 'No compatible model found for reranking';
  }

  protected getErrorType(): string {
    return 'rerank-failed';
  }

  protected getErrorMessage(): string {
    return 'Reranking failed';
  }

  protected executeRequest(request: RerankRequest, selected: SelectedModelFor<T>, ctx: AIContext<T>): Promise<RerankResponse> {
    if (!selected.provider.rerank) {
      throw new Error(`Provider ${selected.provider.name} does not support reranking`);
    }
    return selected.provider.rerank(request, ctx, selected.providerConfig);
  }

  /**
   * The tokens a rerank reads: the query with every document, since the
   * model scores each document against the query. Models priced per token
   * (`pricing.text.input`) bill these; models priced per search bill
   * `pricing.perRequest` (see `estimateRequestCost`).
   */
  protected estimateRequestUsage(request: RerankRequest): Usage {
    const tokens = (text: string) => this.ai.estimateRequestUsage({ messages: [{ role: 'user', content: text }] }).text?.input ?? 0;
    const query = tokens(request.query);
    const documents = request.documents.reduce((sum, document) => sum + query + tokens(document), 0);
    const usage: Usage = { text: { input: documents } };
    this.searches.set(usage, Math.max(1, Math.ceil(request.documents.length / RERANK_DOCUMENTS_PER_SEARCH)));
    return usage;
  }

  /** The tokens' price plus the per-request price once per search (`RERANK_DOCUMENTS_PER_SEARCH` documents). */
  protected estimateRequestCost(estimatedUsage: Usage, selected: SelectedModelFor<T>): number {
    const searches = this.searches.get(estimatedUsage) ?? 1;
    return this.ai.calculateCost(selected.model, estimatedUsage) + (searches - 1) * (selected.model.pricing.perRequest ?? 0);
  }

  /**
   * The response's usage, with the estimated tokens when the provider
   * reports neither tokens nor a cost (so a per-token rerank isn't $0).
   */
  protected extractUsage(response: RerankResponse, estimatedUsage: Usage): Usage {
    const usage = response.usage;
    if (!usage) return estimatedUsage;
    if (usage.cost !== undefined || usage.text?.input !== undefined) return usage;
    return { ...usage, text: { ...usage.text, input: estimatedUsage.text?.input } };
  }

  protected getHandlerGetMethod(handler?: ModelHandlerFor<T>): ((request: RerankRequest, ctx: AIContext<T>) => Promise<RerankResponse>) | undefined {
    return handler?.rerank?.get;
  }

  protected hasProviderExecutor(selected: SelectedModelFor<T>): boolean {
    return !!selected.provider.rerank;
  }
}
