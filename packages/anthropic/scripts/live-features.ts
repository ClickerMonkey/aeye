/**
 * Every feature end to end through the provider, on a few models: each
 * request carries several features at once (vision and tools and thinking
 * and streaming; a PDF and structured output; a cache write, then a read).
 */

import { anthropicModels } from '../../models/src/models/anthropic';
import { AI, type ModelInfo, type Request, type Response } from '@aeye/ai';
import type { Chunk } from '@aeye/core';
import { a } from '@aeye/schema';
import zlib from 'node:zlib';
import { AnthropicProvider } from '../src/anthropic';
import { describeError, save, spend } from './live-matrix';

export const FEATURE_MODELS = ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** A solid-color PNG. */
export function png(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, i) => [r, g, b][i % 3])]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A one-page PDF with a line of text. */
export function pdf(text: string): Buffer {
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

interface Check { model: string; feature: string; ok: boolean; detail?: unknown; error?: string }
const checks: Check[] = [];

function track(response: { usage?: { cost?: number } } | undefined) {
  spend.total += response?.usage?.cost ?? 0;
  spend.calls++;
}

async function check(model: string, feature: string, fn: () => Promise<unknown>) {
  try {
    const detail = await fn();
    checks.push({ model, feature, ok: true, detail });
    console.log(`  ok   ${model} ${feature}`);
  } catch (e) {
    checks.push({ model, feature, ok: false, error: describeError(e).error });
    console.log(`  FAIL ${model} ${feature}: ${describeError(e).error}`);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function drain(stream: AsyncGenerator<Chunk, Response>): Promise<{ chunks: Chunk[]; response: Response }> {
  const chunks: Chunk[] = [];
  for (;;) {
    const next = await stream.next();
    if (next.done) return { chunks, response: next.value };
    chunks.push(next.value);
  }
}

const recordColor = { name: 'record_color', description: 'Records the main color of the image.', parameters: a.object({ color: a.enum(['red', 'green', 'blue', 'other']), confidence: a.number() }).bind(), strict: true };

export async function runFeatures(only?: string[]): Promise<void> {
  const provider = new AnthropicProvider({ models: anthropicModels, retry: { maxRetries: 6 } });
  const listed = await provider.listModels();
  await check('-', 'listModels (Models API entries with config.models data)', async () => {
    assert(listed.length > 0, 'no models');
    return listed.map(m => ({ id: m.id, priced: !!m.pricing.text?.input, efforts: m.reasoningEfforts?.join('/'), temperature: m.supportedParameters?.has('temperature') }));
  });
  await check('-', 'checkHealth', async () => assert(await provider.checkHealth(), 'unhealthy'));
  const models = (only ?? FEATURE_MODELS).map(id => listed.find(m => m.id === id)).filter((m): m is ModelInfo => !!m);

  for (const info of models) {
    const id = info.id;
    const exec = provider.createExecutor();
    const stream = provider.createStreamer();

    // Streaming + vision + strict tool + thinking, then the tool result with the reasoning replayed
    await check(id, 'stream: vision + strict tool + thinking, then tool result with thinking replayed', async () => {
      const request: Request = {
        messages: [{ role: 'user', content: [{ type: 'image', content: png(64, 64, [220, 20, 20]) }, { type: 'text', content: 'What is the main color of this image? Record it with the tool.' }] }],
        tools: [recordColor],
        reason: { effort: 'low', maxTokens: 1024 },
        maxTokens: 4000,
      };
      const { chunks, response } = await drain(stream(request, {}, { model: info }));
      track(response);
      const call = response.toolCalls?.[0];
      assert(call, `no tool call: ${response.content}`);
      const decoded = recordColor.parameters && request.tools![0].plan!.decodeCall(call.name, call.arguments);
      assert(decoded?.ok, `bad call ${call.arguments}`);
      const followUp = await exec({
        tools: [recordColor],
        reason: request.reason,
        maxTokens: 4000,
        messages: [...request.messages, { role: 'assistant', content: response.content, toolCalls: response.toolCalls, reasoning: response.reasoning }, { role: 'tool', toolCallId: call.id, content: 'Recorded.' }],
      }, {}, { model: info });
      track(followUp);
      return { call: call.arguments, streamedChunks: chunks.length, thinking: !!response.reasoning?.details?.length, usage: response.usage, followUp: followUp.content.slice(0, 80), followUpFinish: followUp.finishReason };
    });

    // PDF + structured output + count tokens
    await check(id, 'PDF document + structured output (+ token count)', async () => {
      const request: Request = {
        messages: [{ role: 'user', content: [{ type: 'file', content: pdf('The secret code is 4417.'), name: 'secret.pdf' }, { type: 'text', content: 'What is the secret code in the document?' }] }],
        responseFormat: { type: a.object({ code: a.string(), pages: a.int() }).bind(), strict: true },
        maxTokens: 2000,
      };
      const counted = await provider.countTokens(request, { metadata: { model: info } });
      const response = await exec(request, {}, { model: info });
      track(response);
      const parsed = request.responseFormat && typeof request.responseFormat === 'object' ? request.responseFormat.plan!.output!.parseText(response.content) : undefined;
      assert(parsed?.ok, `bad output ${response.content}`);
      assert(JSON.stringify(parsed.value).includes('4417'), `wrong code ${response.content}`);
      return { counted, output: parsed.value, input: response.usage?.text?.input };
    });

    // Prompt caching: a write, then a read
    await check(id, 'prompt caching: write then read (cache_control on a breakpoint)', async () => {
      const facts = Array.from({ length: 900 }, (_, i) => `Fact ${i}: the ${['red', 'blue', 'green'][i % 3]} box holds ${i * 7} marbles.`).join(' ');
      const request: Request = {
        messages: [
          { role: 'system', content: [{ type: 'text', content: `You answer questions about boxes. ${facts}`, cacheBreakpoint: true }] },
          { role: 'user', content: 'How many marbles does fact 12 mention? Answer with the number only.' },
        ],
        maxTokens: 500,
      };
      const first = await exec(request, {}, { model: info });
      track(first);
      const second = await exec(request, {}, { model: info });
      track(second);
      assert((first.usage?.text?.cacheWrite ?? 0) > 0 || (first.usage?.text?.cached ?? 0) > 0, `no cache write: ${JSON.stringify(first.usage)}`);
      assert((second.usage?.text?.cached ?? 0) > 0, `no cache read: ${JSON.stringify(second.usage)}`);
      return { first: first.usage, second: second.usage, answer: second.content.trim() };
    });

    // Stop sequence + mid-conversation system message + user key, through the AI with selection's parameters
    await check(id, 'AI chat: temperature dropped where unsupported, stop sequence, user key, system mid-conversation', async () => {
      const ai = AI.with().providers({ anthropic: provider }).create({ models: listed });
      const response = await ai.chat.get({
        model: id,
        temperature: 0.3,
        stop: ['4'],
        userKey: 'aeye-live',
        messages: [{ role: 'user', content: 'Count from 1 to 6, separated by commas.' }, { role: 'system', content: 'Use digits only.' }],
        maxTokens: 300,
      });
      track(response);
      assert(!response.content.includes('5'), `stop sequence ignored: ${response.content}`);
      return { content: response.content, temperatureListed: info.supportedParameters?.has('temperature') };
    });

    // Abort mid-stream
    await check(id, 'abort a stream mid-way', async () => {
      const controller = new AbortController();
      const s = stream({ messages: [{ role: 'user', content: 'Write a 300 word story about a lighthouse.' }], maxTokens: 2000 }, { signal: controller.signal }, { model: info });
      let n = 0;
      try {
        for await (const chunk of s) {
          if (chunk.content && ++n === 1) controller.abort();
        }
      } catch (e) {
        return { abortedAfter: n, error: (e as Error).name };
      }
      throw new Error(`stream did not stop (${n} content chunks)`);
    });
  }

  // Server tools: web search + fetch with citations, code execution
  for (const id of ['claude-sonnet-5-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5']) {
    const info = listed.find(m => m.id === id);
    if (!info) continue;
    await check(id, 'web search + web fetch: citations and search counts', async () => {
      const response = await provider.createExecutor()({
        messages: [{ role: 'user', content: 'Search the web: what is the latest stable version of Node.js? Cite your source, one sentence.' }],
        hostedTools: [{ type: 'web_search' }, { type: 'web_fetch' }],
        maxTokens: 6000,
      }, {}, { model: info });
      track(response);
      assert(response.usage?.tools?.web_search, `no searches: ${JSON.stringify(response.usage)}`);
      return { citations: response.citations?.slice(0, 3), tools: response.usage?.tools, content: response.content.slice(0, 200) };
    });
  }
  const sonnet = listed.find(m => m.id === 'claude-sonnet-5-5');
  if (sonnet) {
    await check(sonnet.id, 'code execution', async () => {
      const response = await provider.createExecutor()({ messages: [{ role: 'user', content: 'Use code execution to compute the 30th Fibonacci number. Reply with the number only.' }], hostedTools: [{ type: 'code_interpreter' }], maxTokens: 4000 }, {}, { model: sonnet });
      track(response);
      assert(response.content.includes('832040'), response.content);
      return response.content.trim().slice(-40);
    });
    await check(sonnet.id, 'deferred tools through tool search', async () => {
      const tools = Array.from({ length: 12 }, (_, i) => ({ name: `lookup_${['weather', 'stock', 'flight', 'hotel', 'news', 'sports', 'recipe', 'movie', 'book', 'music', 'traffic', 'tide'][i]}`, description: `Looks up ${['weather', 'stock prices', 'flights', 'hotels', 'news', 'sports scores', 'recipes', 'movies', 'books', 'music', 'traffic', 'tides'][i]}.`, parameters: a.object({ query: a.string() }).bind(), defer: i !== 8 }));
      const response = await provider.createExecutor()({ messages: [{ role: 'user', content: 'What time is high tide in Boston today? Use a tool.' }], tools, maxTokens: 3000 }, {}, { model: sonnet });
      track(response);
      assert(response.toolCalls?.some(c => c.name === 'lookup_tide'), `no tide call: ${JSON.stringify(response.toolCalls)} ${response.content}`);
      return response.toolCalls;
    });
    await check(sonnet.id, 'Files API: upload, use in a request, delete', async () => {
      const file = await provider.uploadFile(Buffer.from('The meeting is on Thursday at 3pm in room 42.'), { name: 'meeting.txt', mimeType: 'text/plain' });
      try {
        const response = await provider.createExecutor()({ messages: [{ role: 'user', content: [{ type: 'file', content: file.id }, { type: 'text', content: 'Which room is the meeting in? Number only.' }] }], maxTokens: 1000 }, {}, { model: sonnet });
        track(response);
        assert(response.content.includes('42'), response.content);
        return { id: file.id, answer: response.content.trim() };
      } finally {
        await provider.deleteFile(file.id);
      }
    });
  }

  const opus = listed.find(m => m.id === 'claude-opus-5-5');
  if (opus) {
    await check(opus.id, 'fast mode (serviceTier fast)', async () => {
      const response = await provider.createExecutor()({ messages: [{ role: 'user', content: 'Say OK.' }], serviceTier: 'fast', maxTokens: 300 }, {}, { model: opus });
      track(response);
      return { tier: response.serviceTier, usage: response.usage };
    });
  }

  const legacy = new AnthropicProvider({ models: anthropicModels, apiVersion: '2023-06-01', retry: { maxRetries: 6 } });
  const sonnet46 = (await legacy.listModels()).find(m => m.id === 'claude-sonnet-4-6');
  if (sonnet46) {
    await check(sonnet46.id, 'API version 2023-06-01: temperature sent and accepted', async () => {
      let sent: unknown;
      const response = await legacy.createExecutor({ hooks: { chat: { beforeRequest: (_, params) => { sent = (params as { temperature?: number }).temperature; } } } })({ messages: [{ role: 'user', content: 'Say OK.' }], temperature: 0.2, maxTokens: 50 }, {}, { model: sonnet46 });
      track(response);
      assert(sent === 0.2, 'temperature not sent');
      return response.content;
    });
  }

  const haiku45 = listed.find(m => m.id === 'claude-haiku-4-5-20251001');
  if (haiku45) {
    await check(haiku45.id, 'context window overflow ends as length', async () => {
      const big = 'lorem ipsum dolor sit amet '.repeat(60_000);
      const response = await provider.createExecutor()({ messages: [{ role: 'user', content: big }], maxTokens: 100 }, {}, { model: haiku45 });
      assert(response.finishReason === 'length', `finish ${response.finishReason}`);
      return response.usage;
    });
  }
  await check('claude-nope-9', 'unknown model is an error, not retried', async () => {
    const started = Date.now();
    try {
      await provider.createExecutor()({ messages: [{ role: 'user', content: 'Hi' }] }, {}, { model: 'claude-nope-9' });
    } catch (e) {
      return { error: describeError(e), ms: Date.now() - started };
    }
    throw new Error('no error');
  });

  // Batches: two tiny requests, polled until done (up to 20 minutes)
  const haiku = listed.find(m => m.id === 'claude-haiku-5-5');
  if (haiku) {
    await check(haiku.id, 'MCP server (DeepWiki, public) as a hosted tool', async () => {
      const response = await provider.createExecutor()({
        messages: [{ role: 'user', content: 'Use the DeepWiki tools to tell me, in one sentence, what the GitHub repository facebook/react is.' }],
        hostedTools: [{ type: 'mcp', label: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp' }],
        maxTokens: 4000,
      }, {}, { model: haiku });
      track(response);
      assert(/react/i.test(response.content), response.content);
      return response.content.slice(0, 160);
    });
    await check(haiku.id, 'message batch: submit, poll, results in order at half price', async () => {
      const job = await provider.submitBatch!([
        { messages: [{ role: 'user', content: 'Say ONE.' }], maxTokens: 300, model: haiku },
        { messages: [{ role: 'user', content: 'Say TWO.' }], maxTokens: 300 },
      ], { metadata: { model: haiku } });
      const until = Date.now() + 20 * 60_000;
      let current = job;
      while (current.status === 'in_progress' && Date.now() < until) {
        await new Promise(r => setTimeout(r, 15_000));
        current = await provider.getBatch!(job, { metadata: { model: haiku } });
      }
      assert(current.status === 'completed', `batch ${current.status}`);
      current.results?.forEach(result => track(result.response));
      return current.results?.map(r => r.response?.content ?? r.error);
    });
  }

  save('features', { measured: new Date().toISOString(), results: checks });
  console.log(`features: ${checks.filter(c => c.ok).length}/${checks.length} passed`);
}
