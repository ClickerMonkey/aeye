/**
 * OpenRouter rerank and System One decisions.
 */

import { AI, type AIContextAny } from '@aeye/ai';
import { OpenRouterProvider } from '../openrouter.js';

const mockPost = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ post: mockPost, baseURL: 'https://openrouter.ai/api/v1' })));

const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };
const provider = new OpenRouterProvider({ apiKey: 'k' });

beforeEach(() => jest.clearAllMocks());

describe('rerank', () => {
  it('orders documents by relevance score', async () => {
    mockPost.mockResolvedValue({ model: 'rerank-v3.5', results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }], usage: { search_units: 1, cost: 0.001 } });

    const response = await provider.rerank!({ query: 'capital', documents: ['Berlin', 'Paris'], topN: 2 }, ctx);

    expect(mockPost).toHaveBeenCalledWith('/rerank', expect.objectContaining({ body: { model: 'cohere/rerank-v3.5', query: 'capital', documents: ['Berlin', 'Paris'], top_n: 2 } }));
    expect(response.results).toEqual([{ index: 1, score: 0.9 }, { index: 0, score: 0.1 }]);
    expect(response.usage).toEqual({ cost: 0.001 });
  });
});

describe('decide', () => {
  it('asks System One questions at the alpha endpoint', async () => {
    mockPost.mockResolvedValue({
      model: 'typesafe/jev-1.14-20261014',
      answers: {
        billing: { type: 'noul', noul: 0.95 },
        team: { type: 'choice', choice: 'payments', probabilities: { payments: 0.9, web: 0.1 }, confidence: 0.85 },
        urgency: { type: 'score', score: 1.9, legend: { 0: 'Later', 1: 'Soon', 2: 'Now' }, probabilities: { 2: 0.9, 0: 0, 1: 0.1 }, confidence: 0.8 },
      },
      usage: { input_tokens: 421, output_tokens: 70, cost: 0.00002 },
    });

    const response = await provider.decide!({
      input: 'Charged twice.',
      questions: {
        billing: { type: 'predicate', instructions: 'Billing problem?' },
        team: { type: 'choice', instructions: 'Which team?', choices: { payments: 'Charges', web: 'Bugs' } },
        urgency: { type: 'score', instructions: 'How urgent?', levels: ['Later', 'Soon', 'Now'] },
      },
    }, ctx);

    const [url, { body }] = mockPost.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/alpha/decisions');
    expect(body).toEqual({
      model: 'typesafe/jev-1.14',
      state: 'Charged twice.',
      questions: {
        billing: { type: 'noul', instructions: 'Billing problem?' },
        team: { type: 'choice', instructions: 'Which team?', criteria: { payments: 'Charges', web: 'Bugs' } },
        urgency: { type: 'score', instructions: 'How urgent?', criteria: ['Later', 'Soon', 'Now'] },
      },
    });
    expect(response.answers).toEqual({
      billing: { type: 'predicate', probability: 0.95 },
      team: { type: 'choice', choice: 'payments', probabilities: { payments: 0.9, web: 0.1 }, confidence: 0.85 },
      urgency: { type: 'score', score: 1.9, probabilities: [0, 0.1, 0.9], confidence: 0.8 },
    });
    expect(response.usage).toEqual({ text: { input: 421, output: 70 }, cost: 0.00002 });
  });

  it('sends images as parts of the state, after a text or a conversation, never as `images`', async () => {
    mockPost.mockResolvedValue({ model: 'm', answers: {}, usage: { input_tokens: 1, output_tokens: 0 } });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const part = { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } };
    const jpeg = 'data:image/jpeg;base64,/9j/';

    await provider.decide!({ input: 'Two pictures.', images: [png, jpeg], questions: {} }, ctx);
    await provider.decide!({ input: [{ role: 'user', content: 'Look.' }], images: [png], questions: {} }, ctx);

    const [text, chat] = mockPost.mock.calls.map(([, { body }]) => body);
    expect(text.state).toEqual(['Two pictures.', part, { type: 'image_url', image_url: { url: jpeg } }]);
    expect(chat.state).toEqual([expect.objectContaining({ role: 'user' }), part]);
    expect(text).not.toHaveProperty('images');
  });
});

describe('hooks', () => {
  it('runs the rerank and decide hooks around the calls', async () => {
    const calls: string[] = [];
    const hooked = new OpenRouterProvider({
      apiKey: 'k',
      hooks: {
        rerank: { beforeRequest: (request, params) => { calls.push(`rerank ${params.model}`); }, afterRequest: (request, params, response) => { calls.push(`reranked ${response.results.length}`); } },
        decide: { beforeRequest: (request, params) => { calls.push(`decide ${'state' in params ? 'system-one' : 'openai'}`); } },
      },
    });
    mockPost.mockResolvedValueOnce({ model: 'rerank-v3.5', results: [{ index: 0, relevance_score: 0.5 }] });
    mockPost.mockResolvedValueOnce({ model: 'jev', answers: {}, usage: { input_tokens: 1, output_tokens: 0 } });

    await hooked.rerank!({ query: 'q', documents: ['d'] }, ctx);
    await hooked.decide!({ input: 'x', questions: {} }, ctx);

    expect(calls).toEqual(['rerank cohere/rerank-v3.5', 'reranked 1', 'decide system-one']);
  });
});

describe('embed', () => {
  // The mocked OpenAI client gains the embeddings endpoint
  const create = jest.fn();

  async function embed(inputs: Parameters<NonNullable<typeof provider.embed>>[0]['inputs']) {
    create.mockResolvedValue({ data: (inputs ?? []).map((_, index) => ({ embedding: [index], index })), usage: { prompt_tokens: 9, total_tokens: 9 } });
    const OpenAI = jest.requireMock('openai') as jest.Mock;
    OpenAI.mockImplementation(() => ({ post: mockPost, baseURL: 'https://openrouter.ai/api/v1', embeddings: { create } }));
    const fresh = new OpenRouterProvider({ apiKey: 'k' });
    const response = await fresh.embed!({ inputs }, { ...ctx, metadata: { model: 'nvidia/llama-nemotron-embed-vl-1b-v2' } });
    return { response, params: create.mock.calls[0][0] };
  }

  it('sends plain texts when there are no images', async () => {
    const { params } = await embed(['a', 'b']);
    expect(params.input).toEqual(['a', 'b']);
  });

  it('sends every input in the multimodal form when one is an image, and counts images', async () => {
    const { params, response } = await embed(['a red bike', { image: 'https://example.com/bike.png' }, { image: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' }]);
    expect(params).toMatchObject({ model: 'nvidia/llama-nemotron-embed-vl-1b-v2' });
    expect(params.input).toEqual([
      { content: [{ type: 'text', text: 'a red bike' }] },
      { content: [{ type: 'image_url', image_url: { url: 'https://example.com/bike.png' } }] },
      { content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } }] },
    ]);
    expect(response.embeddings).toHaveLength(3);
    expect(response.usage).toEqual({ embeddings: { count: 3, tokens: 9, images: 2 } });
  });
});

describe('cost with BYOK', () => {
  // With the user's own key, OpenRouter's `cost` is its fee (often 0) and the provider bills the upstream cost
  const byok = { cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 0.0007 } };

  it('adds the upstream cost to a decision', async () => {
    mockPost.mockResolvedValue({ model: 'jev', answers: {}, usage: { input_tokens: 327, output_tokens: 51, ...byok } });
    const response = await provider.decide!({ input: 'x', questions: { q: { type: 'predicate', instructions: 'q?' } } }, ctx);
    expect(response.usage).toEqual({ text: { input: 327, output: 51 }, cost: 0.0007 });
  });

  it('adds the upstream cost to a rerank', async () => {
    mockPost.mockResolvedValue({ model: 'rerank-v3.5', results: [{ index: 0, relevance_score: 0.5 }], usage: { search_units: 1, ...byok } });
    const response = await provider.rerank!({ query: 'q', documents: ['a'] }, ctx);
    expect(response.usage).toEqual({ cost: 0.0007 });
  });

  it('reads the cost of embeddings, upstream included', async () => {
    const create = jest.fn().mockResolvedValue({ data: [{ embedding: [1], index: 0 }], usage: { prompt_tokens: 5, total_tokens: 5, cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 1e-7 } } });
    const OpenAI = jest.requireMock('openai') as jest.Mock;
    OpenAI.mockImplementation(() => ({ post: mockPost, baseURL: 'https://openrouter.ai/api/v1', embeddings: { create } }));
    const fresh = new OpenRouterProvider({ apiKey: 'k' });
    const response = await fresh.embed!({ inputs: ['hello'] }, { ...ctx, metadata: { model: 'openai/text-embedding-3-small' } });
    expect(response.usage).toEqual({ embeddings: { count: 1, tokens: 5 }, cost: 1e-7 });
  });
});
