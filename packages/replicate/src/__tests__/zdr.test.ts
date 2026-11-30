/**
 * Replicate keeps every prediction for an hour: no zero data retention.
 */

import { AI, ZDRError, type AIContextAny, type ModelInfo } from '@aeye/ai';
import { ReplicateProvider } from '../replicate.js';

const mockRun = jest.fn();
jest.mock('replicate', () => jest.fn().mockImplementation(() => ({ run: mockRun })));

const zdr: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: { zdr: true } };

describe('Replicate zero data retention', () => {
  it('refuses every model and every ZDR call, before running anything', async () => {
    const provider = new ReplicateProvider({ apiKey: 'k' });
    expect(provider.zdrRefusal({ id: 'x' } as ModelInfo)).toMatch(/for an hour/);
    await expect(provider.embed({ inputs: ['a'], model: 'replicate/all-mpnet-base-v2' }, zdr)).rejects.toBeInstanceOf(ZDRError);
    expect(mockRun).not.toHaveBeenCalled();
    expect(new ReplicateProvider({ apiKey: 'k', privacy: { requireZDR: true } }).requiresZDR()).toBe(true);
  });
});
