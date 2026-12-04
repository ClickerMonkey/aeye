/**
 * Batch-only models (`ModelInfo.batchOnly`): never chosen or allowed for a
 * live call, run by `ai.batch` as the model they batch (`batchOf`).
 */

import { models as catalog } from '@aeye/models';
import { AI } from '../ai.js';
import { BatchOnlyError } from '../apis/batch.js';
import type { AIContextAny, BatchJob, ModelInfo, Request, Usage } from '../types.js';
import { createMockModels, createMockProvider } from './mocks/provider.mock.js';

const ask = (content: string): Request => ({ messages: [{ role: 'user', content }] });

/** Batch variants, cheaper than anything live, so selection would pick them if it could. */
const variants: ModelInfo[] = [
  {
    id: 'mock-chat-efficient:batch',
    provider: 'mock',
    name: 'Mock Chat Efficient (batch)',
    capabilities: new Set(['chat']),
    tier: 'efficient',
    pricing: { text: { input: 0.01, output: 0.02 } },
    contextWindow: 32000,
    maxOutputTokens: 4096,
    batchOnly: true,
    batchOf: 'mock-chat-efficient',
  },
  {
    id: 'mock-embed-1:batch',
    provider: 'mock',
    name: 'Mock Embedding Model (batch)',
    capabilities: new Set(['embedding']),
    tier: 'efficient',
    pricing: { text: { input: 0.01, output: 0 } },
    contextWindow: 8192,
    batchOnly: true,
    batchOf: 'mock-embed-1',
  },
  {
    id: 'mock-gone:batch',
    provider: 'mock',
    name: 'Mock Gone (batch)',
    capabilities: new Set(['chat']),
    tier: 'efficient',
    pricing: { text: { input: 0.01, output: 0.02 } },
    contextWindow: 32000,
    batchOnly: true,
    batchOf: 'mock-gone',
  },
];

async function setup() {
  const submitted: { requests: Request[]; ctx: AIContextAny }[] = [];
  const provider = {
    ...createMockProvider({ name: 'mock', models: [...createMockModels('mock'), ...variants] }),
    submitBatch: async (requests: Request[], ctx: AIContextAny): Promise<BatchJob> => {
      submitted.push({ requests, ctx });
      const model = ctx.metadata?.model as ModelInfo;
      return { id: 'b1', provider: 'mock', model: model.id, status: 'validating' };
    },
    getBatch: async (job: BatchJob): Promise<BatchJob> => job,
  };
  const ai = AI.with().providers({ mock: provider }).create({});
  await ai.models.refresh();
  return { ai, submitted };
}

describe('batch-only models', () => {
  describe('selection', () => {
    it('never selects one, though it is the cheapest', async () => {
      const { ai } = await setup();

      expect(ai.models.select({ required: ['chat'], weights: { cost: 1 } })?.model.id).toBe('mock-chat-efficient');
      expect(ai.models.select({ required: ['embedding'], weights: { cost: 1 } })?.model.id).toBe('mock-embed-1');
      expect(ai.models.search({}).some(scored => scored.model.batchOnly)).toBe(false);
      expect(ai.registry.providedModels().some(model => model.batchOnly)).toBe(false);
    });

    it('never selects one by id', async () => {
      const { ai } = await setup();

      expect(ai.models.select({ model: 'mock-chat-efficient:batch' })).toBeUndefined();
    });

    it('leaves them out of model lists unless asked', async () => {
      const { ai } = await setup();

      expect(ai.models.list().some(model => model.batchOnly)).toBe(false);
      expect(ai.models.list(true).some(model => model.batchOnly)).toBe(false);
      expect(ai.models.list(true, true).filter(model => model.batchOnly).map(model => model.id).sort())
        .toEqual(['mock-chat-efficient:batch', 'mock-embed-1:batch', 'mock-gone:batch']);
      expect(ai.models.get('mock-chat-efficient:batch')?.batchOf).toBe('mock-chat-efficient');
    });

    it('picks live models when the whole real catalog is registered', async () => {
      const openrouter = createMockProvider({ name: 'openrouter', models: [] });
      const ai = AI.with().providers({ openrouter }).create({ models: catalog });
      const batchOnly = catalog.filter(model => model.batchOnly);

      expect(batchOnly.length).toBeGreaterThan(0);
      for (const required of [['chat'], ['chat', 'tools'], ['embedding'], ['vision']] as const) {
        for (const weights of [{ cost: 1 }, { speed: 1 }, { accuracy: 1 }]) {
          expect(ai.models.select({ required: [...required], weights })?.model.batchOnly).toBeFalsy();
        }
        expect(ai.models.search({ required: [...required] }).some(scored => scored.model.batchOnly)).toBe(false);
      }
    });
  });

  describe('live calls', () => {
    it('refuses chat naming one', async () => {
      const { ai } = await setup();

      await expect(ai.chat.get(ask('Hi'), { metadata: { model: 'mock-chat-efficient:batch' } })).rejects.toThrow(BatchOnlyError);
      await expect(ai.chat.get(ask('Hi'), { metadata: { model: 'mock-chat-efficient:batch' } }))
        .rejects.toThrow('mock-chat-efficient:batch on mock runs only in batches (ai.batch); name mock-chat-efficient for a live call');
    });

    it('refuses a stream naming one', async () => {
      const { ai } = await setup();

      const drain = async () => {
        for await (const _ of ai.chat.stream(ask('Hi'), { metadata: { model: 'mock-chat-efficient:batch' } })) {
          // nothing
        }
      };
      await expect(drain()).rejects.toThrow(BatchOnlyError);
    });

    it('refuses embeddings naming one, and a request that names one itself', async () => {
      const { ai } = await setup();

      await expect(ai.embed.get({ texts: ['Hi'] }, { metadata: { model: 'mock-embed-1:batch' } })).rejects.toThrow(BatchOnlyError);
      await expect(ai.embed.get({ texts: ['Hi'], model: variants[1] })).rejects.toThrow(BatchOnlyError);
    });

    it('refuses one an onModelSelected hook swaps in', async () => {
      const { ai } = await setup();
      ai.withHooks({ onModelSelected: (ctx, request, selected) => ({ ...selected, model: variants[0] }) });

      await expect(ai.chat.get(ask('Hi'))).rejects.toThrow(BatchOnlyError);
    });

    it('still serves the model it batches', async () => {
      const { ai } = await setup();

      const response = await ai.chat.get(ask('Hi'), { metadata: { model: 'mock-chat-efficient' } });
      expect(response.content).toBe('Mock response from mock');
    });
  });

  describe('ai.batch', () => {
    const estimates = (ai: Awaited<ReturnType<typeof setup>>['ai']) => {
      const costs: number[] = [];
      const models: string[] = [];
      ai.withHooks({ beforeRequest: (ctx, request, selected, usage, cost) => { costs.push(cost); models.push(selected.model.id); } });
      return { costs, models };
    };

    it('selects a live model, priced at its batch variant', async () => {
      const { ai, submitted } = await setup();
      const { costs } = estimates(ai);

      await ai.batch.submit([ask('Hi')], { metadata: { required: ['chat'], weights: { cost: 1 } } });

      const sent = submitted[0].ctx.metadata?.model as ModelInfo;
      expect(sent.id).toBe('mock-chat-efficient');
      const usage: Usage = ai.estimateRequestUsage(ask('Hi'));
      expect(costs[0]).toBeCloseTo(ai.calculateCost(variants[0] as never, usage));
    });

    it('runs a batch naming one as the model it batches', async () => {
      const { ai, submitted } = await setup();
      const { models } = estimates(ai);

      const job = await ai.batch.submit([ask('Hi')], { metadata: { model: 'mock-chat-efficient:batch' } });

      expect((submitted[0].ctx.metadata?.model as ModelInfo).id).toBe('mock-chat-efficient');
      expect(models).toEqual(['mock-chat-efficient']);
      expect(job.model).toBe('mock-chat-efficient');
    });

    it('sends a batch-only model whose base is not registered under the base id', async () => {
      const { ai, submitted } = await setup();
      const { costs } = estimates(ai);

      await ai.batch.submit([ask('Hi')], { metadata: { model: 'mock-gone:batch' } });

      const sent = submitted[0].ctx.metadata?.model as ModelInfo;
      expect(sent.id).toBe('mock-gone');
      expect(sent.batchOnly).toBeUndefined();
      const usage: Usage = ai.estimateRequestUsage(ask('Hi'));
      expect(costs[0]).toBeCloseTo(ai.calculateCost(variants[2] as never, usage));
    });

    it('prices a model with no batch variant at half its price', async () => {
      const { ai } = await setup();
      const { costs } = estimates(ai);

      await ai.batch.submit([ask('Hi')], { metadata: { model: 'mock-chat-flagship' } });

      const flagship = ai.models.get('mock-chat-flagship')!;
      expect(costs[0]).toBeCloseTo(ai.calculateCost(flagship as never, ai.estimateRequestUsage(ask('Hi'))) * 0.5);
    });
  });
});
