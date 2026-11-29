/**
 * @jest-environment ./src/__integration__/environment.cjs
 */
/**
 * Google Provider Integration Tests
 *
 * REAL calls to the Gemini API, kept short (small prompts, low output limits,
 * low thinking levels) and packed: each call checks several features.
 * Requires GEMINI_API_KEY (or GOOGLE_API_KEY); skipped without it.
 */

import { AI, type ModelInfo } from '@aeye/ai';
import { a } from '@aeye/schema';
import { googleModels } from '@aeye/models';
import { GoogleProvider } from '../google.js';
import { MODELS, skipIfNoAPIKey } from './setup.js';

const describeIntegration = skipIfNoAPIKey();
jest.setTimeout(180_000);

/** A 64x64 PNG: a red square on white. */
function redSquarePng(): string {
  const zlib = require('zlib') as typeof import('zlib');
  const size = 64;
  const rows: number[] = [];
  for (let y = 0; y < size; y++) {
    rows.push(0);
    for (let x = 0; x < size; x++) {
      const red = x > 16 && x < 48 && y > 16 && y < 48;
      rows.push(255, red ? 0 : 255, red ? 0 : 255);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.from(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

const model = (id: string): ModelInfo => googleModels.find(m => m.id === id) ?? { id, provider: 'google' } as ModelInfo;

describeIntegration('Google Integration', () => {
  let google: GoogleProvider;
  let ai: ReturnType<typeof makeAI>;
  const makeAI = (provider: GoogleProvider) => AI.with().providers({ google: provider }).create({ models: googleModels });

  beforeAll(() => {
    google = new GoogleProvider({ modelInfo: googleModels, retry: { maxRetries: 5, initialDelay: 5000 } });
    ai = makeAI(google);
  });

  it('lists models merged with model info and passes the health check', async () => {
    expect(await google.checkHealth()).toBe(true);
    const models = await google.listModels();
    const flash = models.find(m => m.id === MODELS.flash3);
    expect(flash?.capabilities.has('tools')).toBe(true);
    expect(flash?.pricing.text?.input).toBeGreaterThan(0);
    expect(models.some(m => m.capabilities.has('embedding'))).toBe(true);
  });

  it('chats with a system instruction, an image, a strict schema and thinking in one call', async () => {
    const Answer = a.object({ shape: a.enum(['square', 'circle', 'triangle']), color: a.string(), confidence: a.number().min(0).max(1) });
    const response = await ai.chat.get({
      messages: [
        { role: 'system', content: 'Answer about the image.' },
        { role: 'user', content: [{ type: 'image', content: redSquarePng(), detail: 'low' }, { type: 'text', content: 'What shape and color is in the middle?' }] },
      ],
      responseFormat: { type: Answer.bind(), strict: true },
      reason: { effort: 'low' },
      maxTokens: 1000,
      temperature: 0.2,
    }, { metadata: { model: MODELS.flash } });
    const value = JSON.parse(response.content);
    expect(value.shape).toBe('square');
    expect(value.color.toLowerCase()).toContain('red');
    expect(response.usage?.image?.input).toBeGreaterThan(0);
    expect(response.usage?.cost ?? 0).toBeGreaterThanOrEqual(0);
  });

  it('streams parallel tool calls and answers them with signatures replayed (Gemini 3)', async () => {
    const tools = [
      { name: 'get_weather', description: 'Weather in a city', parameters: a.object({ city: a.string() }).bind() },
      { name: 'get_time', description: 'Local time in a city', parameters: a.object({ city: a.string() }).bind() },
    ];
    const question = { role: 'user' as const, content: 'Use the tools: weather in Paris and the time in Tokyo, in parallel.' };
    const chunks = [];
    for await (const chunk of google.createStreamer()({ messages: [question], tools, toolChoice: 'required', maxTokens: 800, reason: { effort: 'low' } }, {}, { model: model(MODELS.flash3) })) chunks.push(chunk);
    const calls = chunks.flatMap(c => c.toolCall ? [c.toolCall] : []);
    expect(calls.map(c => c.name).sort()).toEqual(['get_time', 'get_weather']);
    const reasoning = chunks.reduce((r: any, c) => c.reasoning ? { ...r, details: [...(r.details ?? []), ...(c.reasoning.details ?? [])], provider: 'google' } : r, {});
    const answer = await google.createExecutor()({
      messages: [
        question,
        { role: 'assistant', content: '', toolCalls: calls, reasoning },
        ...calls.map(c => ({ role: 'tool' as const, toolCallId: c.id, content: c.name === 'get_weather' ? '{"sky":"rain","celsius":12}' : '{"time":"21:05"}' })),
      ],
      tools,
      maxTokens: 400,
    }, {}, { model: model(MODELS.flash3) });
    expect(answer.content).toMatch(/12|rain/i);
    expect(answer.content).toMatch(/21|9:05/);
  });

  it('thinks at a Gemini 4 level and returns thought summaries', async () => {
    const response = await google.createExecutor()({
      messages: [{ role: 'user', content: 'What is 17 * 23? Reply with just the number.' }],
      reason: { effort: 'low' },
      maxTokens: 2000,
    }, {}, { model: model(MODELS.gemini4) });
    expect(response.content).toContain('391');
    expect(response.usage?.reasoning?.output ?? 0).toBeGreaterThan(0);
  });

  it('counts tokens for free and grounds an answer with Google Search', async () => {
    const counted = await google.countTokens({ model: MODELS.flash3, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello there' }], tools: [{ name: 'ping', parameters: a.object({}).bind() }] });
    expect(counted.totalTokens).toBeGreaterThan(3);
    const response = await google.createExecutor()({
      messages: [{ role: 'user', content: 'Search the web: what is the capital of Australia? One word.' }],
      hostedTools: [{ type: 'web_search' }],
      maxTokens: 400,
      reason: { effort: 'low' },
    }, {}, { model: model(MODELS.flash) });
    expect(response.content).toMatch(/Canberra/i);
    expect(response.citations?.length ?? 0).toBeGreaterThan(0);
  });

  it('runs code with code execution', async () => {
    const response = await google.createExecutor()({
      messages: [{ role: 'user', content: 'Use code execution to compute the sum of the first 50 primes. Reply with the number.' }],
      hostedTools: [{ type: 'code_interpreter' }],
      maxTokens: 1500,
      reason: { effort: 'low' },
    }, {}, { model: model(MODELS.flash) });
    expect(response.content).toContain('5117');
    expect(response.usage?.tools?.code_interpreter ?? 0).toBeGreaterThan(0);
  });

  it('embeds text and an image into one space, at a chosen size', async () => {
    const result = await google.embed!({ inputs: ['a red square', { image: redSquarePng() }], dimensions: 768, extra: { taskType: 'SEMANTIC_SIMILARITY' } }, {});
    expect(result.embeddings).toHaveLength(2);
    expect(result.embeddings[0].embedding).toHaveLength(768);
  });

  it('generates an image', async () => {
    const result = await google.generateImage!({ prompt: 'A small flat icon of a blue circle', size: '1024x1024', model: MODELS.image }, {});
    expect(result.images[0].b64_json?.length).toBeGreaterThan(100);
    expect(result.usage?.image?.tokens ?? 0).toBeGreaterThan(0);
  });

  it('speaks, then transcribes what it said', async () => {
    const speech = await google.speech!({ text: 'Hello from Gemini.', voice: 'Kore', instructions: 'calm', model: MODELS.tts }, {});
    expect(speech.responseFormat).toBe('wav');
    const reader = speech.audio.getReader();
    const parts: Uint8Array[] = [];
    for (let r = await reader.read(); !r.done; r = await reader.read()) parts.push(r.value);
    const wav = Buffer.concat(parts);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    const transcript = await google.transcribe!({ audio: wav, model: MODELS.transcribe }, {});
    expect(transcript.text.toLowerCase()).toContain('hello');
  });

  it('decides with calibrated answers', async () => {
    const result = await google.decide!({
      input: 'The blue mug I ordered arrived cracked.',
      questions: {
        damaged: { type: 'predicate', instructions: 'Did the item arrive damaged?' },
        team: { type: 'choice', instructions: 'Which team handles this?', choices: { returns: 'Damaged or wrong items', billing: 'Charges and refunds' } },
      },
    }, {});
    expect(result.answers.damaged).toMatchObject({ type: 'predicate' });
    expect((result.answers.damaged as any).probability).toBeGreaterThan(0.5);
    expect(result.answers.team).toMatchObject({ type: 'choice', choice: 'returns' });
  });

  it('fails a bad request with a classified error and honors abort', async () => {
    await expect(google.createExecutor()({ messages: [{ role: 'user', content: 'hi' }], reason: { effort: 'low' }, extra: { thinkingConfig: { thinkingLevel: 'XHIGH' } } }, {}, { model: model(MODELS.flash) }))
      .rejects.toMatchObject({ status: 400 });
    const controller = new AbortController();
    const pending = google.createExecutor()({ messages: [{ role: 'user', content: 'Write a long poem.' }] }, { signal: controller.signal }, { model: model(MODELS.flash) });
    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
  });
});
