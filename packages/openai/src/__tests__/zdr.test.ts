/**
 * OpenAI zero data retention: an organization arrangement (`privacy.zdrAccount`),
 * never stored calls, and refusals for what keeps data.
 */

import { AI, ZDRError, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { OpenAIProvider } from '../openai.js';

const mockCreate = jest.fn();
const mockResponses = jest.fn();
const mockEmbed = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({
  chat: { completions: { create: mockCreate } },
  responses: { create: mockResponses },
  embeddings: { create: mockEmbed },
})));

const zdr: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: { zdr: true } };
const hi: Request = { messages: [{ role: 'user', content: 'Hi' }] };
const last = (mock: jest.Mock) => mock.mock.calls[mock.mock.calls.length - 1][0];
const info = (id: string, privacy: ModelInfo['privacy']): ModelInfo => ({ id, provider: 'openai', name: id, capabilities: new Set(['chat']), tier: 'efficient', pricing: {}, contextWindow: 1000, privacy });

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  mockResponses.mockResolvedValue({ id: 'r', output: [], output_text: 'ok', status: 'completed' });
  mockEmbed.mockResolvedValue({ data: [{ embedding: [0.1], index: 0 }], usage: { prompt_tokens: 1 } });
});

describe('OpenAI zero data retention', () => {
  it('refuses without the account arrangement, before sending', async () => {
    const provider = new OpenAIProvider({ apiKey: 'k' });
    await expect(provider.createExecutor()(hi, zdr, { model: 'gpt-5.4-mini' })).rejects.toThrow(/zdrAccount/);
    await expect(provider.embed!({ inputs: ['a'] }, zdr)).rejects.toBeInstanceOf(ZDRError);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockEmbed).not.toHaveBeenCalled();
  });

  it('never stores a ZDR call, even when the config stores calls', async () => {
    const provider = new OpenAIProvider({ apiKey: 'k', store: true, privacy: { zdrAccount: true } });
    await provider.createExecutor()(hi, zdr, { model: 'gpt-5.4-mini' });
    expect(last(mockCreate).store).toBe(false);

    await provider.createExecutor()(hi, { ...zdr, metadata: {} }, { model: 'gpt-5.4-mini' });
    expect(last(mockCreate).store).toBe(true);
  });

  it('sends Responses calls unstored, with reasoning carried encrypted', async () => {
    const provider = new OpenAIProvider({ apiKey: 'k', store: true, privacy: { zdrAccount: true }, api: 'responses' });
    await provider.createExecutor()(hi, zdr, { model: 'gpt-5.4-mini' });
    expect(last(mockResponses)).toMatchObject({ store: false, include: ['reasoning.encrypted_content'] });
  });

  it('requires it for every call with privacy.requireZDR', async () => {
    const provider = new OpenAIProvider({ apiKey: 'k', store: true, privacy: { requireZDR: true, zdrAccount: true } });
    expect(provider.requiresZDR()).toBe(true);
    await provider.createExecutor()(hi, { ...zdr, metadata: {} }, { model: 'gpt-5.4-mini' });
    expect(last(mockCreate).store).toBe(false);
  });

  it('refuses models OpenAI doesn\'t serve with ZDR, stateful hosted tools and batches', async () => {
    const provider = new OpenAIProvider({ apiKey: 'k', privacy: { zdrAccount: true } });
    const image = info('chatgpt-image-latest', { zdr: false, reason: 'not eligible' });
    expect(provider.zdrRefusal(image)).toBe('not eligible');
    expect(provider.zdrRefusal(info('gpt-5.4-mini', { zdr: true, zdrBy: 'account' }))).toBeUndefined();
    await expect(provider.createExecutor()(hi, { ...zdr, metadata: { zdr: true, model: image } }, { model: image })).rejects.toThrow(/not eligible/);

    await expect(provider.createExecutor()({ ...hi, hostedTools: [{ type: 'code_interpreter' }] }, zdr, { model: 'gpt-5.4-mini' })).rejects.toThrow(/code_interpreter/);
    await expect(provider.submitBatch!([{ ...hi, model: 'gpt-5.4-mini' }], zdr)).rejects.toBeInstanceOf(ZDRError);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockResponses).not.toHaveBeenCalled();
  });
});
