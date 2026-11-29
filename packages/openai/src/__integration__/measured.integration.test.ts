/**
 * Live checks of what the measured model data makes the provider do: each
 * request asks for something the model refuses, and must still succeed
 * because the data leaves it out or routes it (docs/plans/openai-measured-2026-11.md).
 * Skipped unless OPENAI_LIVE=1 and OPENAI_API_KEY are set; a few cents a run.
 */

import type { Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import { openaiModels } from '../../../models/src/models/openai.js';
import { OpenAIProvider } from '../openai.js';
import { getAPIKey, skipIfNoAPIKey } from './setup.js';

const describeLive = skipIfNoAPIKey();
const info = (id: string) => openaiModels.find(m => m.id === id)!;
const record = () => ({ name: 'record', description: 'Records a word.', parameters: a.object({ word: a.string() }).bind() });

describeLive('OpenAI measured behaviour (live)', () => {
  let provider: OpenAIProvider;
  const sent: { chat?: any; responses?: any } = {};
  beforeAll(() => {
    const keep = (api: 'chat' | 'responses') => ({ beforeRequest: (_: unknown, params: unknown) => { sent[api] = params; } });
    provider = new OpenAIProvider({ apiKey: getAPIKey(), hooks: { chat: keep('chat'), responses: keep('responses') } as never });
  });
  beforeEach(() => { sent.chat = sent.responses = undefined; });

  it('drops sampling on a model that reasons by default (gpt-5.6-luna), keeps it with reasoning off', async () => {
    const ask: Request = { messages: [{ role: 'user', content: 'Say OK.' }], temperature: 0.3, topP: 0.9, seed: 1, maxTokens: 200 };
    const reasoning = await provider.createExecutor()(ask, {}, { model: info('gpt-5.6-luna') });
    expect(reasoning.finishReason).toBeDefined();
    expect(sent.chat.temperature).toBeUndefined();
    const off = await provider.createExecutor()({ ...ask, reason: { effort: 'none' } }, {}, { model: info('gpt-5.6-luna') });
    expect(off.content).toBeTruthy();
    expect(sent.chat.temperature).toBe(0.3);
  }, 60_000);

  it('sends tools on a model whose Chat Completions refuse tools while reasoning (gpt-6.2-sol) to Responses', async () => {
    const response = await provider.createExecutor()({ messages: [{ role: 'user', content: 'Record the word "kiwi" with the tool.' }], tools: [record()], toolChoice: 'required', maxTokens: 2000 }, {}, { model: info('gpt-6.2-sol') });
    expect(sent.responses).toBeDefined();
    expect(response.toolCalls?.[0]?.name).toBe('record');
  }, 120_000);

  it('routes an effort only Responses takes (max on gpt-5.6-luna) there', async () => {
    const response = await provider.createExecutor()({ messages: [{ role: 'user', content: 'Say OK.' }], reason: { effort: 'max' }, maxTokens: 300 }, {}, { model: info('gpt-5.6-luna') });
    expect(sent.responses?.reasoning?.effort).toBe('max');
    expect(response.finishReason).toBeDefined();
  }, 120_000);

  it('leaves out what o3 refuses: parallel_tool_calls, flex where taken, cache breakpoints', async () => {
    const response = await provider.createExecutor()({
      messages: [{ role: 'user', content: [{ type: 'text', content: 'Record the word "fig" with the tool.', cacheBreakpoint: true }] }],
      tools: [record()], toolsOneAtATime: true, maxTokens: 2000,
    }, {}, { model: info('o3') });
    expect(sent.chat.parallel_tool_calls).toBeUndefined();
    expect(sent.chat.messages[0].content[0].prompt_cache_breakpoint).toBeUndefined();
    expect(response.toolCalls?.length).toBeGreaterThan(0);
  }, 120_000);

  it('drops dimensions for text-embedding-ada-002', async () => {
    const response = await provider.embed!({ texts: ['hello'], dimensions: 256, model: info('text-embedding-ada-002') }, {}, undefined);
    expect(response.embeddings[0].embedding.length).toBe(1536);
  }, 30_000);

  it('streams a whisper-1 transcription by transcribing whole', async () => {
    const speech = await provider.speech!({ text: 'The quick brown fox.', responseFormat: 'mp3', model: 'tts-1' }, {}, undefined);
    const audio = Buffer.from(await new globalThis.Response(speech.audio as never).arrayBuffer());
    let text = '';
    for await (const chunk of provider.transcribeStream!({ audio, model: info('whisper-1') }, {}, undefined)) text += chunk.delta ?? '';
    expect(text).toMatch(/fox/i);
  }, 60_000);
});
