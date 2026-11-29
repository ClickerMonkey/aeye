/**
 * The model data decides what reaches a model: for every Replicate chat
 * model in @aeye/models with known `supportedParameters`, the request a
 * transformer turns into the model's input carries only the optional
 * settings the model takes.
 */

import { AI, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { replicateModels } from '@aeye/models';
import { ReplicateProvider } from '../replicate.js';

const mockRun = jest.fn();
jest.mock('replicate', () => jest.fn().mockImplementation(() => ({ run: mockRun })));

const everything: Request = {
  messages: [{ role: 'user', content: 'Hi' }],
  temperature: 0.5, topP: 0.9, frequencyPenalty: 0.1, presencePenalty: 0.1, seed: 7, stop: ['END'],
  logProbabilities: true, logitBias: { '1': -1 }, reason: { effort: 'high' }, verbosity: 'low', serviceTier: 'flex',
};

const OPTIONAL = ['temperature', 'topP', 'frequencyPenalty', 'presencePenalty', 'seed', 'stop', 'logProbabilities', 'logitBias', 'reason', 'verbosity', 'serviceTier'] as const;

/** The request a transformer is handed for a model. */
async function handed(model: ModelInfo): Promise<Request> {
  let seen: Request | undefined;
  mockRun.mockReset().mockResolvedValue('ok');
  const provider = new ReplicateProvider({
    apiKey: 'k',
    transformers: {
      [model.id]: {
        chat: {
          convertRequest: async (request: Request) => { seen = request; return {}; },
          parseResponse: async () => ({ content: 'ok', finishReason: 'stop' }) as any,
        },
      },
    } as any,
  });
  const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: { model } };
  await provider.createExecutor()(everything, ctx, { model });
  return seen!;
}

const chat = replicateModels.filter(m => m.capabilities.has('chat') && m.supportedParameters?.size);
const cases: ModelInfo[] = [
  ...chat,
  // Hand-made: the data alone decides
  { id: 'me/custom', provider: 'replicate', name: 'custom', tier: 'efficient', pricing: {}, contextWindow: 1, capabilities: new Set(['chat']), supportedParameters: new Set(['maxTokens', 'temperature']) },
];

describe.each(cases.map(m => [m.id, m] as const))('%s', (_, model) => {
  it('is handed only the settings its supportedParameters list', async () => {
    const request = await handed(model);
    for (const param of OPTIONAL) {
      expect([param, request[param] !== undefined]).toEqual([param, model.supportedParameters!.has(param)]);
    }
  });
});
