/**
 * The Google provider's other operations over a fake HTTP layer: images,
 * speech, transcription, embeddings, decisions, batches, token counting,
 * caching and model listing.
 */

import { a } from '@aeye/schema';
import { isWav, pcmToWav } from '../media.js';
import { defaultGoogleModel, googleOptions } from '../models.js';
import { content, ctx, FakeFetch, info, provider } from './fake.js';

async function bytes(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
  return Buffer.concat(chunks);
}

describe('image generation', () => {
  it('asks a Gemini image model for images in the nearest aspect ratio and size, once per image', async () => {
    const image = (data: string) => content([{ inlineData: { mimeType: 'image/png', data } }], {}, { promptTokenCount: 8, candidatesTokenCount: 1120, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1120 }] });
    const fake = new FakeFetch().reply(image('one'), image('two'));
    const result = await provider(fake).generateImage!({ prompt: 'A lighthouse', n: 2, size: '1920x1080', seed: 3 }, ctx);
    expect(fake.sent).toHaveLength(2);
    expect(fake.body(0)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'A lighthouse' }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '2K' }, seed: 3 },
    });
    expect(fake.sent[0].url).toContain('gemini-nano-banana-2.1:generateContent');
    expect(result.images.map(i => i.b64_json)).toEqual(['one', 'two']);
    expect(result.usage).toMatchObject({ image: { tokens: 2240 }, text: { input: 16 } });
  });

  it('edits with the image, references and a described mask before the prompt', async () => {
    const fake = new FakeFetch().reply(content([{ inlineData: { mimeType: 'image/png', data: 'edited' } }]));
    const result = await provider(fake).editImage!({ prompt: 'Make it night', image: 'data:image/png;base64,SRC', references: ['data:image/jpeg;base64,REF'], mask: 'data:image/png;base64,MASK' }, ctx);
    const parts = fake.body().contents[0].parts;
    expect(parts[0]).toEqual({ inlineData: { data: 'SRC', mimeType: 'image/png' } });
    expect(parts[1]).toEqual({ inlineData: { data: 'REF', mimeType: 'image/jpeg' } });
    expect(parts[2].text).toMatch(/mask/);
    expect(parts[3]).toEqual({ inlineData: { data: 'MASK', mimeType: 'image/png' } });
    expect(parts[4]).toEqual({ text: 'Make it night' });
    expect(result.images[0].b64_json).toBe('edited');
  });

  it('streams draft images as progress, then the image', async () => {
    const fake = new FakeFetch().reply({ sse: [
      { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'draft' }, thought: true }] } }] },
      { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'final' } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1120 } },
    ] });
    const chunks = [];
    for await (const chunk of provider(fake).generateImageStream!({ prompt: 'x' }, ctx, undefined)) chunks.push(chunk);
    expect(chunks.map(c => [c.done, c.image?.b64_json])).toEqual([[false, 'draft'], [true, 'final']]);
  });

  it('reports an image the model refused', async () => {
    const fake = new FakeFetch().reply(content([], { finishReason: 'IMAGE_SAFETY' }));
    await expect(provider(fake).generateImage!({ prompt: 'x' }, ctx)).rejects.toMatchObject({ name: 'GoogleSafetyError' });
  });

  it('sends Imagen to Vertex AI only', async () => {
    const fake = new FakeFetch();
    // Imagen is no longer listed on the Gemini API: its data says what it is
    const imagen = { ...defaultGoogleModel('imagen-4.0-generate-001'), providerOptions: { google: { kind: 'imagen' as const } } };
    await expect(provider(fake, { modelInfo: [imagen] }).generateImage!({ prompt: 'x', model: 'imagen-4.0-generate-001' }, ctx)).rejects.toThrow(/Vertex AI only/);
    expect(fake.sent).toHaveLength(0);
  });
});

describe('speech', () => {
  it('speaks with Gemini 3.8 TTS: style as speech metadata, WAV passed through', async () => {
    const wav = pcmToWav(Buffer.from([1, 0, 2, 0]));
    const fake = new FakeFetch().reply(content([{ inlineData: { mimeType: 'audio/wav', data: wav.toString('base64') } }]));
    const result = await provider(fake).speech!({ text: 'Hello', voice: 'Puck', instructions: 'cheerful', speed: 1.5 }, ctx);
    expect(fake.sent[0].url).toContain('gemini-3.8-flash-lite-tts:generateContent');
    expect(fake.body()).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Hello', speechMetadata: { style: 'cheerful, speaking quickly (1.5x)' } }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: 'Puck' } } },
    });
    expect(result.responseFormat).toBe('wav');
    expect(await bytes(result.audio)).toEqual(wav);
  });

  it('wraps older models\' PCM in WAV, or gives raw PCM when asked', async () => {
    const pcm = Buffer.from([5, 0, 6, 0]);
    const reply = () => content([{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }]);
    const fake = new FakeFetch().reply(reply(), reply());
    const google = provider(fake);
    const wav = await google.speech!({ text: 'Hi', model: 'gemini-3.1-flash-tts-preview', instructions: 'calm' }, ctx);
    const raw = await google.speech!({ text: 'Hi', model: 'gemini-3.1-flash-tts-preview', responseFormat: 'pcm' }, ctx);
    expect(fake.body(0).contents[0].parts[0]).toEqual({ text: 'Say in this style (calm): Hi' });
    expect(fake.body(0).generationConfig.speechConfig).toEqual({ voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } });
    const wavBytes = await bytes(wav.audio);
    expect(isWav(wavBytes)).toBe(true);
    expect(wavBytes.subarray(44)).toEqual(pcm);
    expect(raw.responseFormat).toBe('pcm');
    expect(await bytes(raw.audio)).toEqual(pcm);
  });
});

describe('transcription', () => {
  const audio = 'data:audio/mp3;base64,AAAA';

  it('configures Gemini Transcribe and reads timed, labeled segments', async () => {
    const fake = new FakeFetch().reply(content([
      { audioTranscription: { text: 'Hello there', speakerLabel: 'spk_1', words: [{ word: 'Hello', startOffset: '0.100s', endOffset: '0.400s' }, { word: 'there', startOffset: '0.500s', endOffset: '0.800s' }] } },
      { audioTranscription: { text: 'Hi', speakerLabel: 'spk_2', words: [{ word: 'Hi', startOffset: '1s', endOffset: '1.200s' }] } },
    ]));
    const result = await provider(fake).transcribe!({ audio, language: 'en-US', responseFormat: 'diarized_json' }, ctx);
    expect(fake.body().generationConfig.audioTranscriptionConfig).toEqual({ languageCodes: ['en-US'], diarization: true, wordTimestamp: true });
    expect(result.text).toBe('Hello there Hi');
    expect(result.segments).toEqual([
      { id: '0', start: 0.1, end: 0.8, text: 'Hello there', speaker: 'spk_1' },
      { id: '1', start: 1, end: 1.2, text: 'Hi', speaker: 'spk_2' },
    ]);
  });

  it('sends the prompt as custom vocabulary and builds captions', async () => {
    const fake = new FakeFetch().reply(
      content([{ audioTranscription: { text: 'Kubernetes on BigQuery' } }]),
      content([{ audioTranscription: { text: 'Hi', words: [{ word: 'Hi', startOffset: '0s', endOffset: '1.5s' }] } }]),
    );
    const google = provider(fake);
    await google.transcribe!({ audio, prompt: 'Kubernetes, BigQuery' }, ctx);
    const srt = await google.transcribe!({ audio, responseFormat: 'srt' }, ctx);
    expect(fake.body(0).generationConfig.audioTranscriptionConfig).toEqual({ customVocabulary: ['Kubernetes', 'BigQuery'] });
    expect(srt.text).toBe('1\n00:00:00,000 --> 00:00:01,500\nHi\n');
  });

  it('asks a chat model to transcribe', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'hello world' }]));
    const result = await provider(fake).transcribe!({ audio, model: 'gemini-3.8-flash', language: 'en' }, ctx);
    expect(fake.body().contents[0].parts[1].text).toMatch(/Transcribe/);
    expect(result.text).toBe('hello world');
  });

  it('streams text', async () => {
    const fake = new FakeFetch().reply({ sse: [
      { candidates: [{ content: { parts: [{ audioTranscription: { text: 'Hello' } }] } }] },
      { candidates: [{ content: { parts: [{ audioTranscription: { text: ' world' } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 3, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 50 }] } },
    ] });
    const chunks = [];
    for await (const chunk of provider(fake).transcribeStream!({ audio }, ctx)) chunks.push(chunk);
    expect(chunks.map(c => c.delta).filter(Boolean).join('')).toBe('Hello world');
    expect(chunks.at(-1)).toMatchObject({ text: 'Hello world', usage: { audio: { input: 50 } } });
  });
});

describe('embeddings', () => {
  it('embeds each input separately with output dimensionality and a task prefix', async () => {
    const fake = new FakeFetch().reply({ json: { embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }] } });
    const result = await provider(fake).embed!({ inputs: ['first', { image: 'data:image/png;base64,PIX' }], dimensions: 768, extra: { taskType: 'RETRIEVAL_QUERY' } }, ctx);
    expect(fake.sent[0].url).toContain('gemini-embedding-2:batchEmbedContents');
    expect(fake.body().requests).toEqual([
      { model: 'models/gemini-embedding-2', content: { parts: [{ text: 'task: search result | query: first' }] }, outputDimensionality: 768 },
      { model: 'models/gemini-embedding-2', content: { parts: [{ inlineData: { data: 'PIX', mimeType: 'image/png' } }] }, outputDimensionality: 768 },
    ]);
    expect(result).toMatchObject({ embeddings: [{ embedding: [0.1, 0.2], index: 0 }, { embedding: [0.3, 0.4], index: 1 }], usage: { embeddings: { count: 2, images: 1 } } });
  });

  it('sends task types to gemini-embedding-001 and refuses images there', async () => {
    const fake = new FakeFetch().reply({ json: { embeddings: [{ values: [1] }] } });
    const google = provider(fake);
    await google.embed!({ texts: ['doc'], model: 'gemini-embedding-001', extra: { taskType: 'RETRIEVAL_DOCUMENT', title: 'Doc' } }, ctx);
    expect(fake.body().requests[0]).toMatchObject({ taskType: 'RETRIEVAL_DOCUMENT', title: 'Doc', content: { parts: [{ text: 'doc' }] } });
    await expect(google.embed!({ inputs: [{ image: 'data:image/png;base64,A' }], model: 'gemini-embedding-001' }, ctx)).rejects.toMatchObject({ name: 'ImageEmbeddingError' });
  });
});

describe('embedding tasks', () => {
  it("maps a task to gemini-embedding-001's task type", async () => {
    const fake = new FakeFetch().reply({ json: { embeddings: [{ values: [1] }] } }).reply({ json: { embeddings: [{ values: [1] }] } });
    const google = provider(fake);
    await google.embed!({ texts: ['doc'], model: 'gemini-embedding-001', task: 'document' }, ctx);
    expect(fake.body().requests[0]).toMatchObject({ taskType: 'RETRIEVAL_DOCUMENT', content: { parts: [{ text: 'doc' }] } });
    await google.embed!({ texts: ['find'], model: 'gemini-embedding-001', task: 'query' }, ctx);
    expect(fake.body(1).requests[0]).toMatchObject({ taskType: 'RETRIEVAL_QUERY', content: { parts: [{ text: 'find' }] } });
  });

  it('gives Gemini Embedding 2 the documented prefix for a task, never a task type', async () => {
    const fake = new FakeFetch().reply({ json: { embeddings: [{ values: [1] }] } });
    await provider(fake).embed!({ texts: ['doc'], model: 'gemini-embedding-2', task: 'document' }, ctx);
    const sent = fake.body().requests[0];
    expect(sent).toMatchObject({ content: { parts: [{ text: 'title: none | text: doc' }] } });
    expect(sent).not.toHaveProperty('taskType');
  });

  it("puts the model data's prefixes first when it has them", async () => {
    const fake = new FakeFetch().reply({ json: { embeddings: [{ values: [1] }] } });
    const prefixed = info('gemini-embedding-001', { embedding: { dimensions: 3072, prefixes: { query: 'q: ' } } });
    await provider(fake, { modelInfo: [prefixed] }).embed!({ texts: ['find'], model: 'gemini-embedding-001', task: 'query' }, ctx);
    const sent = fake.body().requests[0];
    expect(sent).toMatchObject({ content: { parts: [{ text: 'q: find' }] } });
    expect(sent).not.toHaveProperty('taskType');
  });

  it('reads the sizes from the catalog', () => {
    expect(info('gemini-embedding-001').embedding).toEqual({ dimensions: 3072, dimensionRange: { min: 128, max: 3072, recommended: [768, 1536, 3072] } });
  });
});

describe('decisions', () => {
  it('asks the Decisions API and maps each answer type', async () => {
    const fake = new FakeFetch().reply({ json: {
      answers: {
        damaged: { type: 'noul', noul: 0.97, confidence: 0.97 },
        team: { type: 'choice', choice: 'billing', probabilities: { billing: 0.9, shipping: 0.1 }, confidence: 0.9 },
        severity: { type: 'score', score: 1.2, probabilities: { 0: 0.1, 1: 0.6, 2: 0.3 }, confidence: 0.6 },
      },
      usage: { total_input_tokens: 120, input_tokens_by_modality: [{ modality: 'text', tokens: 100 }, { modality: 'image', tokens: 20 }], total_output_tokens: 0 },
    } });
    const result = await provider(fake).decide!({
      input: 'My mug arrived cracked and I was charged twice.',
      images: ['data:image/png;base64,MUG'],
      questions: {
        damaged: { type: 'predicate', instructions: 'Did the item arrive damaged?' },
        team: { type: 'choice', instructions: 'Which team?', choices: { billing: 'Payments', shipping: 'Delivery' } },
        severity: { type: 'score', instructions: 'How severe?', levels: ['low', 'medium', 'high'] },
      },
    }, ctx);
    expect(fake.sent[0].url).toMatch(/decisions/);
    expect(fake.body()).toMatchObject({
      model: 'gemini-decision-1',
      input: [{ type: 'text', text: 'My mug arrived cracked and I was charged twice.' }, { type: 'image', data: 'MUG', mime_type: 'image/png' }],
      questions: {
        damaged: { type: 'noul', instructions: 'Did the item arrive damaged?' },
        team: { type: 'choice', criteria: { billing: 'Payments', shipping: 'Delivery' } },
        severity: { type: 'score', criteria: ['low', 'medium', 'high'] },
      },
    });
    expect(result.answers).toEqual({
      damaged: { type: 'predicate', probability: 0.97 },
      team: { type: 'choice', choice: 'billing', probabilities: { billing: 0.9, shipping: 0.1 }, confidence: 0.9 },
      severity: { type: 'score', score: 1.2, probabilities: [0.1, 0.6, 0.3], confidence: 0.6 },
    });
    expect(result.usage).toEqual({ text: { input: 100 }, image: { input: 20 } });
  });

  it('answers every question with a refusal when the input is blocked', async () => {
    const fake = new FakeFetch().reply({ status: 400, error: { code: 'safety' as any, message: 'Request blocked due to safety violations' } });
    const result = await provider(fake).decide!({ input: 'x', questions: { q: { type: 'predicate', instructions: '?' } } }, ctx);
    expect(result.answers).toEqual({ q: { type: 'refusal' } });
  });
});

describe('batches', () => {
  it('submits inlined requests and reads results back', async () => {
    const fake = new FakeFetch().reply(
      { json: { name: 'batches/b1', metadata: { name: 'batches/b1', state: 'BATCH_STATE_PENDING' } } },
      { json: { name: 'batches/b1', metadata: { name: 'batches/b1', state: 'BATCH_STATE_SUCCEEDED', batchStats: { requestCount: '2', successfulRequestCount: '2' }, output: { inlinedResponses: { inlinedResponses: [
        { response: { candidates: [{ content: { parts: [{ text: 'one' }] }, finishReason: 'STOP' }] } },
        { error: { code: 400, message: 'bad request' } },
      ] } } } } },
    );
    const google = provider(fake);
    const job = await google.submitBatch!([{ messages: [{ role: 'user', content: 'a' }] }, { messages: [{ role: 'user', content: 'b' }] }], { ...ctx, metadata: { model: 'gemini-3.8-flash' } });
    expect(fake.sent[0].url).toContain('gemini-3.8-flash:batchGenerateContent');
    expect(fake.body(0).batch.inputConfig.requests.requests).toHaveLength(2);
    expect(job).toMatchObject({ id: 'batches/b1', status: 'validating' });
    const done = await google.getBatch!(job, ctx);
    expect(done.status).toBe('completed');
    expect(done.results?.[0].response?.content).toBe('one');
    expect(done.results?.[1].error).toBe('bad request');
  });
});

describe('token counting and caching', () => {
  it('counts the whole request, system instruction and tools included', async () => {
    const fake = new FakeFetch().reply({ json: { totalTokens: 42 } });
    const count = await provider(fake).countTokens({
      messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello' }],
      tools: [{ name: 'ping', parameters: a.object({}).bind() }],
      model: 'gemini-3.8-flash',
    });
    expect(fake.sent[0].url).toContain('gemini-3.8-flash:countTokens');
    expect(fake.body().generateContentRequest).toMatchObject({ model: 'models/gemini-3.8-flash', systemInstruction: { parts: [{ text: 'Be brief.' }] }, tools: [{ functionDeclarations: [{ name: 'ping' }] }] });
    expect(count.totalTokens).toBe(42);
  });

  it('caches the prefix a breakpoint ends once and reuses it', async () => {
    const cache = { json: { name: 'cachedContents/c1', expireTime: new Date(Date.now() + 3600_000).toISOString() } };
    const fake = new FakeFetch().reply(cache, content([{ text: 'one' }], {}, { promptTokenCount: 5000, cachedContentTokenCount: 4900, candidatesTokenCount: 2 }), content([{ text: 'two' }]));
    const google = provider(fake, { explicitCaching: { ttl: '600s' } });
    const request = (question: string) => ({
      messages: [
        { role: 'system' as const, content: 'You know the manual.' },
        { role: 'user' as const, content: [{ type: 'text' as const, content: 'MANUAL '.repeat(10), cacheBreakpoint: true }] },
        { role: 'user' as const, content: question },
      ],
    });
    const first = await google.createExecutor()(request('Page 1?'), ctx, { model: info('gemini-3.8-flash') });
    await google.createExecutor()(request('Page 2?'), ctx, { model: info('gemini-3.8-flash') });
    expect(fake.sent[0].url).toContain('/cachedContents');
    expect(fake.body(0)).toMatchObject({ model: 'models/gemini-3.8-flash', ttl: '600s', systemInstruction: { parts: [{ text: 'You know the manual.' }] } });
    expect(fake.body(1)).toMatchObject({ cachedContent: 'cachedContents/c1', contents: [{ role: 'user', parts: [{ text: 'Page 1?' }] }] });
    expect(fake.body(1).systemInstruction).toBeUndefined();
    expect(fake.body(2)).toMatchObject({ cachedContent: 'cachedContents/c1', contents: [{ role: 'user', parts: [{ text: 'Page 2?' }] }] });
    expect(first.usage?.text).toEqual({ input: 100, output: 2, cached: 4900 });
  });

  it('sends the whole prompt when the API won\'t cache it, and never caches on Gemini 4', async () => {
    const fake = new FakeFetch().reply({ status: 400, error: { code: 400, message: 'Cached content is too small. total_token_count=20, min_total_token_count=1024' } }, content([{ text: 'a' }]), content([{ text: 'b' }]));
    const google = provider(fake, { explicitCaching: true });
    const request = { messages: [{ role: 'user' as const, content: [{ type: 'text' as const, content: 'small', cacheBreakpoint: true }] }, { role: 'user' as const, content: 'q' }] };
    await google.createExecutor()(request, ctx, { model: info('gemini-3.8-flash') });
    await google.createExecutor()(request, ctx, { model: info('gemini-4-hydrogen') });
    expect(fake.body(1).cachedContent).toBeUndefined();
    expect(fake.body(1).contents).toHaveLength(1);
    expect(fake.sent[2].url).toContain('gemini-4-hydrogen:generateContent');
  });
});

describe('models', () => {
  const listing = { json: { models: [
    { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent', 'countTokens', 'createCachedContent'], thinking: true },
    { name: 'models/gemini-embedding-2', inputTokenLimit: 8192, outputTokenLimit: 1, supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.8-live', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/lyria-3.5', supportedGenerationMethods: ['generateContent'] },
  ] } };

  it('lists the models @aeye can call: the API listing with the configured data merged over it', async () => {
    const fake = new FakeFetch().reply(listing);
    const priced = info('gemini-3.8-flash', { pricing: { text: { input: 0.75, output: 3.75 } } });
    const models = await provider(fake, { modelInfo: [priced, info('gemini-embedding-2')] }).listModels();
    // The catalog has no data for lyria (a music model), so it isn't offered
    expect(models.map(m => m.id)).toEqual(['gemini-3.8-flash', 'gemini-embedding-2']);
    const flash = models[0];
    expect(flash.pricing).toEqual({ text: { input: 0.75, output: 3.75 } });
    expect([...flash.supportedParameters!]).not.toContain('temperature');
    expect(flash.reasoningEfforts).toEqual(['low', 'medium', 'high']);
    expect(models[1].capabilities.has('imageEmbedding')).toBe(true);
  });

  it('lists from the API alone, without a catalog: kinds by method, everything else the documented default', async () => {
    const fake = new FakeFetch().reply(listing);
    const models = await provider(fake, { modelInfo: undefined }).listModels();
    expect(models.map(m => m.id)).toEqual(['gemini-3.8-flash', 'gemini-embedding-2', 'lyria-3.5']);
    expect(googleOptions(models[0])).toMatchObject({ kind: 'chat', explicitCaching: true, thinking: { style: 'level' } });
    expect(googleOptions(models[1]).kind).toBe('embedding');
    // lyria doesn't say it thinks: no reasoning
    expect(models[2].capabilities.has('reasoning')).toBe(false);
    expect([...models[0].supportedParameters!]).toEqual(expect.not.arrayContaining(['temperature', 'serviceTier', 'frequencyPenalty']));
  });

  it('checks health', async () => {
    const fake = new FakeFetch().reply({ json: { models: [] } }, { status: 401, error: { code: 401, message: 'no' } });
    const google = provider(fake);
    expect(await google.checkHealth()).toBe(true);
    expect(await google.checkHealth()).toBe(false);
  });
});
