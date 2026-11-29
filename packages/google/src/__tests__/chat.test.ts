/**
 * Chat through the Google provider over a fake HTTP layer: the request the
 * SDK sends, and the response the provider makes of the reply.
 */

import { AI } from '@aeye/ai';
import { a } from '@aeye/schema';
import type { Request } from '@aeye/core';
import { GEMINI_REASONING_FORMAT, SKIP_SIGNATURE } from '../convert.js';
import { content, ctx, FakeFetch, info, provider } from './fake.js';

const hello: Request = { messages: [{ role: 'user', content: 'Hello' }] };

describe('parameters per model through the ai layer', () => {
  it('sends only the sampling settings each model takes (measured 2026-11-29)', async () => {
    const fake = new FakeFetch();
    fake.fallback = content([{ text: 'ok' }]);
    const google = provider(fake);
    const ai = AI.with().providers({ google }).create({ models: [info('gemini-3.8-flash'), info('gemini-3.1-flash-lite'), info('gemini-2.5-flash')] });
    const request: Request = { messages: [{ role: 'user', content: 'hi' }], temperature: 0.5, topP: 0.9, seed: 1, frequencyPenalty: 0.2, presencePenalty: 0.1 };
    await ai.chat.get(request, { metadata: { model: 'gemini-3.8-flash' } } as any);
    await ai.chat.get(request, { metadata: { model: 'gemini-3.1-flash-lite' } } as any);
    await ai.chat.get(request, { metadata: { model: 'gemini-2.5-flash' } } as any);
    expect(fake.body(0).generationConfig).toEqual({ seed: 1 });
    expect(fake.body(1).generationConfig).toEqual({ temperature: 0.5, topP: 0.9, seed: 1 });
    expect(fake.body(2).generationConfig).toEqual({ temperature: 0.5, topP: 0.9, seed: 1, frequencyPenalty: 0.2, presencePenalty: 0.1 });
  });
});

describe('chat requests', () => {
  it('sends contents, the system instruction and generation settings to generateContent', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'Hi there' }]));
    const response = await provider(fake).createExecutor()({
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi!' },
        { role: 'user', content: 'Again' },
      ],
      temperature: 0.3,
      topP: 0.8,
      maxTokens: 100,
      stop: ['END'],
      seed: 42,
      extra: { topK: 20 },
    }, ctx, { model: info('gemini-3.1-flash-lite') });

    const sent = fake.sent[0];
    expect(sent.url).toContain('/models/gemini-3.1-flash-lite:generateContent');
    expect(sent.headers['x-goog-api-key']).toBe('test-key');
    expect(sent.body.systemInstruction).toEqual({ parts: [{ text: 'Be brief.' }] });
    expect(sent.body.contents).toEqual([
      { role: 'user', parts: [{ text: 'Hello' }] },
      { role: 'model', parts: [{ text: 'Hi!' }] },
      { role: 'user', parts: [{ text: 'Again' }] },
    ]);
    expect(sent.body.generationConfig).toMatchObject({ temperature: 0.3, topP: 0.8, topK: 20, maxOutputTokens: 100, stopSequences: ['END'], seed: 42 });
    expect(response).toMatchObject({ content: 'Hi there', finishReason: 'stop', usage: { text: { input: 10, output: 5 } } });
  });

  it('accepts an id with the models/ prefix', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }]));
    await provider(fake).createExecutor()(hello, ctx, { model: 'models/gemini-3.8-flash' });
    expect(fake.sent[0].url).toContain('/models/gemini-3.8-flash:generateContent');
  });

  it('uses GEMINI_API_KEY when no key is configured', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }]));
    const previous = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'env-key';
    try {
      await provider(fake, { apiKey: undefined }).createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' });
    } finally {
      process.env.GEMINI_API_KEY = previous;
    }
    expect(fake.sent[0].headers['x-goog-api-key']).toBe('env-key');
  });

  it('applies configured safety settings and request extras', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }]));
    const safetySettings = [{ category: 'HARM_CATEGORY_HARASSMENT' as any, threshold: 'BLOCK_ONLY_HIGH' as any }];
    await provider(fake, { safetySettings }).createExecutor()({ ...hello, extra: { mediaResolution: 'MEDIA_RESOLUTION_LOW' } }, ctx, { model: 'gemini-3.8-flash' });
    expect(fake.body().safetySettings).toEqual(safetySettings);
    expect(fake.body().generationConfig.mediaResolution).toBe('MEDIA_RESOLUTION_LOW');
  });

  it('maps service tiers', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }], {}, { promptTokenCount: 1, candidatesTokenCount: 1, serviceTier: 'flex' }));
    const response = await provider(fake).createExecutor()({ ...hello, serviceTier: 'flex' }, ctx, { model: 'gemini-3.8-flash' });
    expect(fake.body().serviceTier).toBe('flex');
    expect(response.serviceTier).toBe('flex');
  });

  it('sends json mode as a JSON MIME type', async () => {
    const fake = new FakeFetch().reply(content([{ text: '{"a":1}' }]));
    await provider(fake).createExecutor()({ ...hello, responseFormat: 'json' }, ctx, { model: 'gemini-3.8-flash' });
    expect(fake.body().generationConfig.responseMimeType).toBe('application/json');
    expect(fake.body().generationConfig.responseJsonSchema).toBeUndefined();
  });
});

describe('thinking', () => {
  it('sends a level, clamped to the levels the model takes, and asks for summaries', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'Thinking about it', thought: true }, { text: 'Answer' }], {}, { promptTokenCount: 5, candidatesTokenCount: 3, thoughtsTokenCount: 40 }));
    const response = await provider(fake).createExecutor()({ ...hello, reason: { effort: 'max' } }, ctx, { model: info('gemini-3.8-flash') });
    expect(fake.body().generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true });
    expect(response.content).toBe('Answer');
    expect(response.reasoning?.content).toBe('Thinking about it');
    expect(response.usage).toMatchObject({ text: { input: 5, output: 3 }, reasoning: { output: 40 } });
  });

  it('sends xhigh to the models that have it, and the lowest level for none', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'a' }]), content([{ text: 'b' }]));
    const executor = provider(fake).createExecutor();
    await executor({ ...hello, reason: { effort: 'xhigh' } }, ctx, { model: info('gemini-4-hydrogen') });
    await executor({ ...hello, reason: { effort: 'none', exclude: true } }, ctx, { model: info('gemini-3.5-flash-lite') });
    expect(fake.body(0).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'XHIGH', includeThoughts: true });
    expect(fake.body(1).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });
  });

  it('sends budgets to Gemini 2.5, within the model range', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'a' }]), content([{ text: 'b' }]), content([{ text: 'c' }]));
    const executor = provider(fake).createExecutor();
    await executor({ ...hello, reason: { maxTokens: 50000 } }, ctx, { model: info('gemini-2.5-flash') });
    await executor({ ...hello, reason: { effort: 'none' } }, ctx, { model: info('gemini-2.5-pro') });
    await executor({ ...hello, reason: { effort: 'none' } }, ctx, { model: info('gemini-2.5-flash-lite') });
    expect(fake.body(0).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 24576, includeThoughts: true });
    expect(fake.body(1).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 128, includeThoughts: true });
    expect(fake.body(2).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it('leaves thinking to the model without reason', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'a' }]));
    await provider(fake).createExecutor()(hello, ctx, { model: info('gemini-3.8-flash') });
    expect(fake.body().generationConfig?.thinkingConfig).toBeUndefined();
  });
});

describe('function calling', () => {
  const weather = { name: 'get_weather', description: 'Weather in a city', parameters: a.object({ city: a.string() }).bind() };
  const time = { name: 'get_time', description: 'Time in a city', parameters: a.object({ city: a.string() }).bind() };

  it('sends declarations in the JSON Schema dialect and returns parallel calls with their signature', async () => {
    const fake = new FakeFetch().reply(content([
      { functionCall: { id: 'c1', name: 'get_weather', args: { city: 'Paris' } }, thoughtSignature: 'sig-1' },
      { functionCall: { id: 'c2', name: 'get_time', args: { city: 'Tokyo' } } },
    ]));
    const response = await provider(fake).createExecutor()({ ...hello, tools: [weather, time], toolChoice: 'auto' }, ctx, { model: info('gemini-3.8-flash') });

    const declarations = fake.body().tools[0].functionDeclarations;
    expect(declarations.map((d: any) => d.name)).toEqual(['get_weather', 'get_time']);
    expect(declarations[0].parametersJsonSchema).toMatchObject({ type: 'object', properties: { city: { type: 'string' } }, required: ['city'] });
    // Strict tools are constrained with VALIDATED
    expect(fake.body().toolConfig).toEqual({ functionCallingConfig: { mode: 'VALIDATED' } });
    expect(response.finishReason).toBe('tool_calls');
    expect(response.toolCalls).toEqual([
      { id: 'c1', name: 'get_weather', arguments: '{"city":"Paris"}' },
      { id: 'c2', name: 'get_time', arguments: '{"city":"Tokyo"}' },
    ]);
    expect(response.reasoning).toMatchObject({ provider: 'google', details: [{ id: 'fc:c1', type: 'reasoning.encrypted', format: GEMINI_REASONING_FORMAT, data: 'sig-1' }] });
  });

  it('gives ids to calls that come without one', async () => {
    const fake = new FakeFetch().reply(content([{ functionCall: { name: 'get_weather', args: { city: 'Rome' } } }]));
    const response = await provider(fake).createExecutor()({ ...hello, tools: [weather] }, ctx, { model: info('gemini-3.8-flash') });
    expect(response.toolCalls?.[0].id).toMatch(/^call_/);
  });

  it('replays calls with their signatures and answers them in one turn', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'Rainy, 21:05' }]));
    await provider(fake).createExecutor()({
      messages: [
        { role: 'user', content: 'Weather and time?' },
        {
          role: 'assistant', content: '',
          toolCalls: [{ id: 'c1', name: 'get_weather', arguments: '{"city":"Paris"}' }, { id: 'c2', name: 'get_time', arguments: '{"city":"Tokyo"}' }],
          reasoning: { provider: 'google', details: [{ id: 'fc:c1', type: 'reasoning.encrypted', format: GEMINI_REASONING_FORMAT, data: 'sig-1' }] },
        },
        { role: 'tool', toolCallId: 'c1', content: '{"sky":"rain"}' },
        { role: 'tool', toolCallId: 'c2', content: '21:05' },
      ],
      tools: [weather, time],
    }, ctx, { model: info('gemini-3.8-flash') });

    expect(fake.body().contents).toEqual([
      { role: 'user', parts: [{ text: 'Weather and time?' }] },
      { role: 'model', parts: [
        { functionCall: { id: 'c1', name: 'get_weather', args: { city: 'Paris' } }, thoughtSignature: 'sig-1' },
        { functionCall: { id: 'c2', name: 'get_time', args: { city: 'Tokyo' } } },
      ] },
      { role: 'user', parts: [
        { functionResponse: { id: 'c1', name: 'get_weather', response: { sky: 'rain' } } },
        { functionResponse: { id: 'c2', name: 'get_time', response: { output: '21:05' } } },
      ] },
    ]);
  });

  it('signs calls from another provider with the validator skip on Gemini 3, not on 2.5', async () => {
    const turn: Request = {
      messages: [
        { role: 'user', content: 'Weather?' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'x1', name: 'get_weather', arguments: '{"city":"Oslo"}' }], reasoning: { provider: 'openai', details: [{ type: 'reasoning.encrypted', format: 'openai-responses-v1', data: 'opaque' }] } },
        { role: 'tool', toolCallId: 'x1', content: 'snow', failure: 'tool' },
      ],
      tools: [weather],
    };
    const fake = new FakeFetch().reply(content([{ text: 'a' }]), content([{ text: 'b' }]));
    const executor = provider(fake).createExecutor();
    await executor(turn, ctx, { model: info('gemini-3.8-flash') });
    await executor(turn, ctx, { model: info('gemini-2.5-flash') });
    expect(fake.body(0).contents[1].parts[0].thoughtSignature).toBe(SKIP_SIGNATURE);
    expect(fake.body(0).contents[2].parts[0].functionResponse.response).toEqual({ error: 'snow' });
    expect(fake.body(1).contents[1].parts[0].thoughtSignature).toBeUndefined();
  });

  it('maps tool choices to calling modes', async () => {
    const fake = new FakeFetch();
    fake.fallback = content([{ text: 'ok' }]);
    const executor = provider(fake).createExecutor();
    const lenient = { ...weather, strict: false };
    const model = { model: info('gemini-3.8-flash') };
    await executor({ ...hello, tools: [lenient], toolChoice: 'auto' }, ctx, model);
    await executor({ ...hello, tools: [lenient], toolChoice: 'required' }, ctx, model);
    await executor({ ...hello, tools: [lenient], toolChoice: 'none' }, ctx, model);
    await executor({ ...hello, tools: [lenient], toolChoice: { tool: 'get_weather' } }, ctx, model);
    await executor({ ...hello, tools: [lenient, { ...time, strict: false }], toolChoice: { allowed: ['get_time'] } }, ctx, model);
    await executor({ ...hello, tools: [lenient, { ...time, strict: false }], toolChoice: { allowed: ['get_time'], required: true } }, ctx, model);
    expect(fake.sent.map(s => s.body.toolConfig?.functionCallingConfig)).toEqual([
      { mode: 'AUTO' },
      { mode: 'ANY' },
      { mode: 'NONE' },
      { mode: 'ANY', allowedFunctionNames: ['get_weather'] },
      { mode: 'VALIDATED', allowedFunctionNames: ['get_time'] },
      { mode: 'ANY', allowedFunctionNames: ['get_time'] },
    ]);
  });

  it('puts images from tool results inside the function response on Gemini 3', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'a cat' }]));
    await provider(fake).createExecutor()({
      messages: [
        { role: 'user', content: 'Screenshot?' },
        { role: 'assistant', content: '', toolCalls: [{ id: 's1', name: 'shot', arguments: '{}' }] },
        { role: 'tool', toolCallId: 's1', content: [{ type: 'text', content: 'done' }, { type: 'image', content: 'data:image/png;base64,AAAA' }] },
      ],
      tools: [{ name: 'shot', parameters: a.object({}).bind() }],
    }, ctx, { model: info('gemini-3.8-flash') });
    expect(fake.body().contents[2].parts).toEqual([
      { functionResponse: { id: 's1', name: 'shot', response: { output: 'done' }, parts: [{ inlineData: { data: 'AAAA', mimeType: 'image/png' } }] } },
    ]);
  });
});

describe('hosted tools', () => {
  it('maps search, URL context, code execution, file search and MCP', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }], {
      groundingMetadata: {
        webSearchQueries: ['q1', 'q2'],
        groundingChunks: [{ web: { uri: 'https://a.example', title: 'A' } }, { web: { uri: 'https://b.example', title: 'B' } }],
        groundingSupports: [{ segment: { startIndex: 0, endIndex: 2 }, groundingChunkIndices: [0] }],
      },
    }));
    const response = await provider(fake).createExecutor()({
      ...hello,
      hostedTools: [
        { type: 'web_search' },
        { type: 'web_fetch' },
        { type: 'code_interpreter' },
        { type: 'file_search', vectorStoreIds: ['store-1'], maxResults: 3 },
        { type: 'mcp', label: 'docs', url: 'https://mcp.example/mcp', headers: { authorization: 'Bearer x' } },
      ],
    }, ctx, { model: info('gemini-3.8-flash') });
    expect(fake.body().tools).toEqual([
      { googleSearch: {} },
      { urlContext: {} },
      { codeExecution: {} },
      { fileSearch: { fileSearchStoreNames: ['fileSearchStores/store-1'], topK: 3 } },
      { mcpServers: [{ name: 'docs', streamableHttpTransport: { url: 'https://mcp.example/mcp', headers: { authorization: 'Bearer x' } } }] },
    ]);
    expect(response.citations).toEqual([
      { url: 'https://a.example', title: 'A', start: 0, end: 2 },
      { url: 'https://b.example', title: 'B' },
    ]);
    expect(response.usage?.tools).toEqual({ web_search: 2 });
  });

  it('circulates server-side tool parts when combined with functions on Gemini 3', async () => {
    const fake = new FakeFetch().reply(content([
      { toolCall: { id: 't1', toolType: 'GOOGLE_SEARCH_WEB', args: { query: 'x' } } },
      { toolResponse: { id: 't1', toolType: 'GOOGLE_SEARCH_WEB', response: { results: [] } } },
      { functionCall: { id: 'f1', name: 'get_weather', args: { city: 'Utqiagvik' } }, thoughtSignature: 'sig' },
    ]), content([{ text: 'cold' }]));
    const google = provider(fake);
    const tools = [{ name: 'get_weather', parameters: a.object({ city: a.string() }).bind() }];
    const first = await google.createExecutor()({ ...hello, tools, hostedTools: [{ type: 'web_search' }] }, ctx, { model: info('gemini-4-hydrogen') });
    expect(fake.body(0).toolConfig.includeServerSideToolInvocations).toBe(true);
    await google.createExecutor()({
      messages: [
        { role: 'user', content: 'Weather in the northernmost US city?' },
        { role: 'assistant', content: first.content, toolCalls: first.toolCalls, reasoning: first.reasoning },
        { role: 'tool', toolCallId: 'f1', content: '-10C' },
      ],
      tools,
      hostedTools: [{ type: 'web_search' }],
    }, ctx, { model: info('gemini-4-hydrogen') });
    expect(fake.body(1).contents[1].parts).toEqual([
      { toolCall: { id: 't1', toolType: 'GOOGLE_SEARCH_WEB', args: { query: 'x' } } },
      { toolResponse: { id: 't1', toolType: 'GOOGLE_SEARCH_WEB', response: { results: [] } } },
      { functionCall: { id: 'f1', name: 'get_weather', args: { city: 'Utqiagvik' } }, thoughtSignature: 'sig' },
    ]);
  });

  it('refuses tools Gemini has no form of', async () => {
    const fake = new FakeFetch();
    await expect(provider(fake).createExecutor()({ ...hello, hostedTools: [{ type: 'image_generation' }] }, ctx, { model: 'gemini-3.8-flash' })).rejects.toThrow(/image model/);
    await expect(provider(fake).createExecutor()({ ...hello, hostedTools: [{ type: 'web_search', allowedDomains: ['a.example'] }] }, ctx, { model: 'gemini-3.8-flash' })).rejects.toThrow(/exclude/);
    await expect(provider(fake).createExecutor()({ ...hello, hostedTools: [{ type: 'web_search', blockedDomains: ['b.example'] }] }, ctx, { model: 'gemini-3.8-flash' })).rejects.toThrow(/Vertex AI only/);
  });
});

describe('media input', () => {
  it('sends bytes inline, known URLs by reference, and detail as per-part resolution', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }]));
    await provider(fake).createExecutor()({
      messages: [{ role: 'user', content: [
        { type: 'text', content: 'Look' },
        { type: 'image', content: Buffer.from('png-bytes'), format: 'png', detail: 'high' },
        { type: 'file', content: 'https://example.com/report.pdf' },
        { type: 'video', content: 'https://www.youtube.com/watch?v=abc' },
        { type: 'audio', content: 'data:audio/wav;base64,UklGRg==' },
        { type: 'file', content: 'https://generativelanguage.googleapis.com/v1beta/files/f1', format: 'application/pdf' },
      ] }],
    }, ctx, { model: 'gemini-3.8-flash' });
    expect(fake.body().contents[0].parts).toEqual([
      { text: 'Look' },
      { inlineData: { data: Buffer.from('png-bytes').toString('base64'), mimeType: 'image/png' }, mediaResolution: { level: 'MEDIA_RESOLUTION_HIGH' } },
      { fileData: { fileUri: 'https://example.com/report.pdf', mimeType: 'application/pdf' } },
      { fileData: { fileUri: 'https://www.youtube.com/watch?v=abc' } },
      { inlineData: { data: 'UklGRg==', mimeType: 'audio/wav' } },
      { fileData: { fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/f1', mimeType: 'application/pdf' } },
    ]);
  });

  it('uploads parts over the threshold through the Files API', async () => {
    const fake = new FakeFetch().reply(
      { json: {}, headers: { 'x-goog-upload-url': 'https://upload.example/session' } },
      { json: { file: { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'video/mp4', state: 'ACTIVE' } }, headers: { 'x-goog-upload-status': 'final' } },
      content([{ text: 'a video' }]),
    );
    await provider(fake, { uploadThreshold: 4 }).createExecutor()({
      messages: [{ role: 'user', content: [{ type: 'video', content: Buffer.from('0123456789'), format: 'mp4' }] }],
    }, ctx, { model: 'gemini-3.8-flash' });
    expect(fake.sent[0].url).toContain('/upload/');
    expect(fake.body().contents[0].parts[0]).toEqual({ fileData: { fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'video/mp4' } });
  });

  it('asks image and audio models for those modalities', async () => {
    const fake = new FakeFetch().reply(
      content([{ text: 'Here' }, { inlineData: { mimeType: 'image/png', data: 'iVBOR' } }], {}, { promptTokenCount: 4, candidatesTokenCount: 1300, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1290 }, { modality: 'TEXT', tokenCount: 10 }] }),
      content([{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: 'AAAA' } }]),
    );
    const executor = provider(fake).createExecutor();
    const image = await executor({ ...hello, modalities: ['text', 'image'] }, ctx, { model: info('gemini-nano-banana-2.1') });
    const audio = await executor({ ...hello, modalities: ['audio'], audio: { voice: 'Puck' } }, ctx, { model: info('gemini-3.1-flash-tts-preview') });
    expect(fake.body(0).generationConfig.responseModalities).toEqual(['TEXT', 'IMAGE']);
    expect(image.images).toEqual([{ b64_json: 'iVBOR', url: 'data:image/png;base64,iVBOR' }]);
    expect(image.usage).toMatchObject({ text: { output: 10 }, image: { tokens: 1290 } });
    expect(fake.body(1).generationConfig).toMatchObject({ responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } });
    expect(audio.audio).toEqual({ data: 'AAAA', format: 'pcm' });
  });
});

describe('responses', () => {
  it('maps blocked prompts and filtered answers', async () => {
    const fake = new FakeFetch().reply(
      { json: { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 3 } } },
      content([{ text: 'partial' }], { finishReason: 'RECITATION' }),
      content([{ text: 'cut' }], { finishReason: 'MAX_TOKENS' }),
    );
    const executor = provider(fake).createExecutor();
    expect(await executor(hello, ctx, { model: 'gemini-3.8-flash' })).toMatchObject({ finishReason: 'content_filter', refusal: 'The prompt was blocked (SAFETY)' });
    expect(await executor(hello, ctx, { model: 'gemini-3.8-flash' })).toMatchObject({ finishReason: 'content_filter', refusal: 'The response was blocked (RECITATION)' });
    expect(await executor(hello, ctx, { model: 'gemini-3.8-flash' })).toMatchObject({ finishReason: 'length', content: 'cut' });
  });

  it('splits usage by modality and counts cache reads once', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }], {}, {
      promptTokenCount: 1000, cachedContentTokenCount: 600, candidatesTokenCount: 20, thoughtsTokenCount: 30, toolUsePromptTokenCount: 50,
      promptTokensDetails: [{ modality: 'TEXT', tokenCount: 700 }, { modality: 'IMAGE', tokenCount: 200 }, { modality: 'AUDIO', tokenCount: 100 }],
      cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 600 }],
    }));
    const response = await provider(fake).createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' });
    expect(response.usage).toEqual({
      text: { input: 150, output: 20, cached: 600 },
      image: { input: 200 },
      audio: { input: 100 },
      reasoning: { output: 30 },
    });
  });

  it('places citations by characters, not bytes', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'Café is open.' }], {
      groundingMetadata: { groundingChunks: [{ web: { uri: 'https://c.example', title: 'C' } }], groundingSupports: [{ segment: { startIndex: 0, endIndex: 5 }, groundingChunkIndices: [0] }] },
    }));
    const response = await provider(fake).createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' });
    expect(response.citations).toEqual([{ url: 'https://c.example', title: 'C', start: 0, end: 4 }]);
  });
});

describe('streaming', () => {
  it('streams text, thoughts and calls, then the finish and usage', async () => {
    const fake = new FakeFetch().reply({ sse: [
      { candidates: [{ content: { role: 'model', parts: [{ text: 'Let me think', thought: true }] } }] },
      { candidates: [{ content: { role: 'model', parts: [{ text: 'Hel' }] } }] },
      { candidates: [{ content: { role: 'model', parts: [{ text: 'lo' }] } }] },
      { candidates: [{ content: { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'ping', args: {} }, thoughtSignature: 's1' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 6, thoughtsTokenCount: 2 } },
    ] });
    const chunks = [];
    const stream = provider(fake).createStreamer()({ ...hello, tools: [{ name: 'ping', parameters: a.object({}).bind() }] }, ctx, { model: info('gemini-3.8-flash') });
    let result = await stream.next();
    while (!result.done) {
      chunks.push(result.value);
      result = await stream.next();
    }
    expect(fake.sent[0].url).toContain(':streamGenerateContent?alt=sse');
    expect(chunks.map(c => c.content).filter(Boolean).join('')).toBe('Hello');
    expect(chunks.find(c => c.toolCall)?.toolCall).toEqual({ id: 'c1', name: 'ping', arguments: '{}' });
    expect(chunks.at(-1)).toMatchObject({ finishReason: 'tool_calls', usage: { text: { input: 4, output: 6 }, reasoning: { output: 2 } } });
    expect(result.value).toMatchObject({ content: 'Hello', finishReason: 'tool_calls', reasoning: { content: 'Let me think' } });
  });
});

describe('errors', () => {
  it('turns a context overflow into a length response', async () => {
    const fake = new FakeFetch().reply({ status: 400, error: { code: 400, status: 'INVALID_ARGUMENT', message: 'The input token count (2000000) exceeds the maximum number of tokens allowed (1048576).' } });
    const response = await provider(fake).createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' });
    expect(response).toMatchObject({ finishReason: 'length', content: '', usage: { text: { input: 1048576 } } });
  });

  it('classifies auth, quota and rate limit errors', async () => {
    const fake = new FakeFetch().reply(
      { status: 400, error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } },
      { status: 402, error: { code: 402, status: 'RESOURCE_EXHAUSTED', message: 'Your prepayment credits are depleted.' } },
      { status: 429, error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '7s' }] } },
    );
    const executor = provider(fake).createExecutor();
    await expect(executor(hello, ctx, { model: 'gemini-3.8-flash' })).rejects.toMatchObject({ name: 'GoogleAuthError' });
    await expect(executor(hello, ctx, { model: 'gemini-3.8-flash' })).rejects.toMatchObject({ name: 'GoogleQuotaError', status: 402 });
    await expect(executor(hello, ctx, { model: 'gemini-3.8-flash' })).rejects.toMatchObject({ name: 'GoogleRateLimitError', retryAfter: 7 });
  });

  it('retries overload and rate limits, then succeeds', async () => {
    const fake = new FakeFetch().reply(
      { status: 503, error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded.' } },
      { status: 429, error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Slow down' } },
      content([{ text: 'finally' }]),
    );
    const retries: number[] = [];
    const google = provider(fake, { retry: { maxRetries: 3, initialDelay: 1, maxDelay: 5 }, retryEvents: { onRetry: (attempt) => retries.push(attempt) } });
    const response = await google.createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' });
    expect(response.content).toBe('finally');
    expect(retries).toEqual([0, 1]);
  });

  it('does not retry a daily quota', async () => {
    const fake = new FakeFetch().reply({ status: 429, error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } });
    const google = provider(fake, { retry: { maxRetries: 3, initialDelay: 1 } });
    await expect(google.createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' })).rejects.toMatchObject({ name: 'GoogleQuotaError' });
    expect(fake.sent).toHaveLength(1);
  });

  it('stops on abort', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'never' }]));
    const controller = new AbortController();
    controller.abort();
    await expect(provider(fake).createExecutor()(hello, { ...ctx, signal: controller.signal }, { model: 'gemini-3.8-flash' })).rejects.toThrow(/abort/i);
  });

  it('runs hooks around calls', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }]), { status: 400, error: { code: 400, message: 'bad' } });
    const before = jest.fn();
    const after = jest.fn();
    const onError = jest.fn();
    const google = provider(fake, { hooks: { chat: { beforeRequest: before, afterRequest: after, onError } } });
    await google.createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' });
    await expect(google.createExecutor()(hello, ctx, { model: 'gemini-3.8-flash' })).rejects.toThrow('bad');
    expect(before).toHaveBeenCalledTimes(2);
    expect(before.mock.calls[0][1]).toMatchObject({ model: 'gemini-3.8-flash' });
    expect(after.mock.calls[0][2]).toMatchObject({ content: 'ok' });
    expect(onError.mock.calls[0][2]).toMatchObject({ name: 'GoogleError', status: 400 });
  });
});
