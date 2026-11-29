/**
 * Every operation end to end through the provider (`OpenAIProvider`), with
 * each model's `ModelInfo` from @aeye/models: chat on both APIs with several
 * features per request, the "everything" request on every chat model (the
 * model data must leave out whatever the model refuses), hosted tools,
 * caching, batches, decisions, and the media operations.
 *
 *   npx tsx scripts/live-matrix.ts features [--only wire|chat|media|extras]
 */

import type { ModelInfo, Request, Response } from '@aeye/ai';
import { extractJSONObject, type Chunk, type ToolDefinition } from '@aeye/core';
import { a } from '@aeye/schema';
import { OpenAIProvider } from '../src/openai';
import { charge, CONCURRENCY, describeError, infoOf, listed, option, pool, save, load, tokenCost, usageCost } from './live-matrix';
import { pdf, png } from './fixtures';

interface Check { model: string; feature: string; ok: boolean; detail?: unknown; error?: string }

const checks: Check[] = [];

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

/** A provider that keeps the params it last sent, per API, in . */
function provider(extra: Record<string, unknown> = {}) {
  const sent: { chat?: any; responses?: any } = {};
  const keep = (api: 'chat' | 'responses') => ({ beforeRequest: (_: unknown, params: unknown) => { sent[api] = params; } });
  const p = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY!, retry: { maxRetries: 4 }, hooks: { chat: keep('chat'), responses: keep('responses') } as never, ...extra });
  return Object.assign(p, { sent });
}

const paid = (info: ModelInfo, response: { usage?: Response['usage'] }) => charge(usageCost(info.id, response.usage));

const recordColor = (strict = true): ToolDefinition => ({ name: 'record_color', description: 'Records the main color of the image.', parameters: a.object({ color: a.enum(['red', 'green', 'blue', 'other']), confidence: a.number() }).bind(), strict });
const record = (): ToolDefinition => ({ name: 'record', description: 'Records a word.', parameters: a.object({ word: a.string() }).bind() });
const note = (): ToolDefinition => ({ name: 'note', description: 'Notes a number.', parameters: a.object({ n: a.int() }).bind() });

// ---------------------------------------------------------------------------
// Every chat model: the request with every optional setting must go through
// ---------------------------------------------------------------------------

const everything: Partial<Request> = {
  temperature: 0.5, topP: 0.9, frequencyPenalty: 0.1, presencePenalty: 0.1, logitBias: { '1734': -1 },
  logProbabilities: true, seed: 7, stop: ['zzzz'], verbosity: 'low', serviceTier: 'auto',
  cacheKey: 'aeye-live', userKey: 'aeye-live', maxTokens: 16,
};

async function runWire(ids: string[]) {
  const jobs = ids.flatMap(id => {
    const info = infoOf(id)!;
    const go = async (feature: string, request: Request, expect?: (r: Response) => void) => check(id, feature, async () => {
      const p = provider();
      const response = await p.createExecutor()(request, {}, { model: info });
      paid(info, response);
      expect?.(response);
      return { api: p.sent.responses ? 'responses' : 'chat', finish: response.finishReason, tier: response.serviceTier };
    });
    const hi: Request['messages'] = [{ role: 'user', content: 'Reply with OK.' }];
    // Audio models take a request only with audio in or out
    const audio: Partial<Request> = info.capabilities.has('audio') ? { modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'wav' }, maxTokens: 300 } : {};
    return [
      () => go('wire: every optional setting', { messages: hi, ...everything, ...audio }),
      () => go('wire: every optional setting + reason low', { messages: hi, ...everything, ...audio, reason: { effort: 'low' } }),
      () => go('wire: every optional setting + reason none', { messages: hi, ...everything, ...audio, reason: { effort: 'none' } }),
      () => go('wire: tools + reason high + summary (Responses)', { messages: [{ role: 'user', content: 'Record the word "kiwi" with the tool.' }], ...everything, maxTokens: 600, ...audio, tools: [record()], reason: { effort: 'high', summary: 'auto' } }),
      () => go('wire: strict output + strict tool + cache breakpoint', {
        messages: [{ role: 'user', content: [{ type: 'text', content: 'Say whether the sky is blue.', cacheBreakpoint: true }] }],
        ...everything, maxTokens: 600, ...audio, tools: [record()], toolChoice: 'none',
        responseFormat: { type: a.object({ blue: a.boolean() }).bind(), strict: true },
      }),
    ];
  });
  await pool(jobs, CONCURRENCY, job => job());
}

// ---------------------------------------------------------------------------
// Chat features on a few models
// ---------------------------------------------------------------------------

const CHAT_MODELS = ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-5-mini', 'gpt-5.4-nano', 'gpt-5.6-luna', 'gpt-6-luna'];

async function runChat(ids: string[]) {
  await Promise.all(ids.map(async id => {
    const info = infoOf(id)!;
    const reasoning = info.capabilities.has('reasoning');

    await check(id, 'stream: vision + strict tool, then the tool result', async () => {
      const request: Request = {
        messages: [{ role: 'user', content: [{ type: 'image', content: png(64, 64, [220, 20, 20]) }, { type: 'text', content: 'What is the main color of this image? Record it with the tool.' }] }],
        tools: [recordColor()], toolChoice: 'required', maxTokens: 2000,
      };
      const first = await drain(provider().createStreamer()(request, {}, { model: info }) as AsyncGenerator<Chunk, Response>);
      paid(info, first.response);
      const call = first.response.toolCalls?.[0];
      assert(call?.name === 'record_color', `no tool call: ${first.response.finishReason}`);
      const args = request.tools![0].plan!.decodeCall(call.name, call.arguments);
      assert(args.ok && (args as { value: { color: string } }).value.color === 'red', `decoded ${JSON.stringify(args)}`);
      const second = await provider().createExecutor()({
        messages: [...request.messages, { role: 'assistant', content: first.response.content, toolCalls: first.response.toolCalls, reasoning: first.response.reasoning }, { role: 'tool', toolCallId: call.id, content: 'Recorded.' }],
        tools: [recordColor()], maxTokens: 2000,
      }, {}, { model: info });
      paid(info, second);
      assert(second.finishReason === 'stop' && second.content, `second turn ${second.finishReason}`);
      return { chunks: first.chunks.length, args: call.arguments, answer: second.content.slice(0, 60) };
    });

    if (reasoning) {
      await check(id, 'Responses stream: reasoning summary + tool, then the result with reasoning replayed (encrypted)', async () => {
        const request: Request = { messages: [{ role: 'user', content: 'Work out 17*23, then record the result as a word with the tool.' }], tools: [record()], reason: { effort: 'low', summary: 'auto' }, maxTokens: 4000 };
        const p = provider();
        const first = await drain(p.createStreamer()(request, {}, { model: info }) as AsyncGenerator<Chunk, Response>);
        paid(info, first.response);
        assert(p.sent.responses, 'did not go to Responses');
        const call = first.response.toolCalls?.[0];
        assert(call, `no tool call: ${first.response.finishReason}`);
        const encrypted = first.response.reasoning?.details?.some(d => d.data);
        const second = await provider().createExecutor()({
          ...request,
          messages: [...request.messages, { role: 'assistant', content: first.response.content, toolCalls: first.response.toolCalls, reasoning: first.response.reasoning }, { role: 'tool', toolCallId: call.id, content: 'Recorded.' }],
        }, {}, { model: info });
        paid(info, second);
        assert(second.finishReason === 'stop', `second turn ${second.finishReason}`);
        return { summary: first.response.reasoning?.content?.slice(0, 60), encrypted, reasoningTokens: first.response.usage?.reasoning?.output };
      });
    }

    await check(id, 'PDF file + strict structured output', async () => {
      const responseFormat = { type: a.object({ word: a.string(), pages: a.int() }).bind(), strict: true as const };
      const request: Request = { messages: [{ role: 'user', content: [{ type: 'file', content: pdf('The secret word is PELICAN.'), format: 'application/pdf', name: 'secret.pdf' }, { type: 'text', content: 'What is the secret word, and how many pages?' }] }], responseFormat, maxTokens: 2000 };
      const p = provider();
      const response = await p.createExecutor()(request, {}, { model: info });
      paid(info, response);
      const parsed = (responseFormat as { plan?: ToolDefinition['plan'] }).plan?.output?.parseText(extractJSONObject(response.content));
      assert(/pelican/i.test(response.content), `answer ${response.content.slice(0, 80)}`);
      return { content: response.content.slice(0, 80), decoded: parsed?.ok, strict: p.sent.chat?.response_format?.json_schema?.strict ?? p.sent.responses?.text?.format?.strict };
    });

    await check(id, 'parallel tool calls, then one at a time', async () => {
      const ask: Request = { messages: [{ role: 'user', content: 'Record the word "apple" and note the number 7, both at once, using the tools.' }], tools: [record(), note()], maxTokens: 2000 };
      const both = await provider().createExecutor()(ask, {}, { model: info });
      paid(info, both);
      const one = await provider().createExecutor()({ ...ask, tools: [record(), note()], toolsOneAtATime: true }, {}, { model: info });
      paid(info, one);
      assert((both.toolCalls?.length ?? 0) >= 2, `parallel gave ${both.toolCalls?.length}`);
      assert(one.toolCalls?.length === 1, `one at a time gave ${one.toolCalls?.length}`);
      return { parallel: both.toolCalls?.length, oneAtATime: one.toolCalls?.length };
    });

    await check(id, 'moderated chat + logprobs + seed + flex tier where taken', async () => {
      const p = provider();
      const response = await p.createExecutor()({ messages: [{ role: 'user', content: 'Say hello.' }], moderate: true, logProbabilities: true, seed: 3, serviceTier: 'flex', maxTokens: 300 }, {}, { model: info });
      paid(info, response);
      return { moderation: !!response.moderation, tier: response.serviceTier, sentTier: (p.sent.chat ?? p.sent.responses)?.service_tier };
    });

    await check(id, 'abort a stream mid-way', async () => {
      const controller = new AbortController();
      let got = 0;
      try {
        const stream = provider().createStreamer()({ messages: [{ role: 'user', content: 'Count from 1 to 300, one number per line.' }], maxTokens: 3000 }, {}, { model: info }, controller.signal);
        for await (const chunk of stream) {
          if (chunk.content) got++;
          if (got >= 3) controller.abort();
        }
      } catch (e) {
        return { aborted: true, error: describeError(e).error.slice(0, 60), chunks: got };
      }
      charge(tokenCost(id, { input: 30, output: 50 }));
      throw new Error('stream ran to the end');
    });
  }));
}

// ---------------------------------------------------------------------------
// One-off features
// ---------------------------------------------------------------------------

async function runExtras() {
  const nano = infoOf('gpt-5.4-nano')!;
  const mini = infoOf('gpt-4o-mini')!;
  const exec = () => provider().createExecutor();

  await check('-', 'listModels', async () => {
    const models = await provider().listModels();
    assert(models.length > 50, `${models.length} models`);
    return { count: models.length };
  });
  await check('-', 'checkHealth', async () => assert(await provider().checkHealth(), 'unhealthy'));

  await check('nope-9', 'unknown model is an error, not retried', async () => {
    const started = Date.now();
    try {
      await exec()({ messages: [{ role: 'user', content: 'Hi' }] }, {}, { model: 'nope-9' });
    } catch (e) {
      assert(Date.now() - started < 20_000, 'took too long (retried?)');
      return { error: describeError(e).error.slice(0, 80) };
    }
    throw new Error('no error');
  });

  await check(mini.id, 'context window overflow ends as length', async () => {
    const response = await exec()({ messages: [{ role: 'user', content: 'word '.repeat(140_000) }], maxTokens: 16 }, {}, { model: mini });
    assert(response.finishReason === 'length', `finish ${response.finishReason}`);
    return { input: response.usage?.text?.input };
  });

  await check(nano.id, 'prompt caching: cacheKey + breakpoint, second call reads the cache', async () => {
    const prefix = Array.from({ length: 400 }, (_, i) => `Rule ${i}: always answer politely and briefly.`).join(' ');
    const ask = (q: string): Request => ({ messages: [{ role: 'system', content: [{ type: 'text', content: prefix, cacheBreakpoint: true }] }, { role: 'user', content: q }], cacheKey: 'aeye-live-cache', maxTokens: 16 });
    const first = await exec()(ask('Say A.'), {}, { model: nano });
    paid(nano, first);
    let second = first;
    for (let i = 0; i < 3 && !second.usage?.text?.cached; i++) {
      second = await exec()(ask(`Say B${i}.`), {}, { model: nano });
      paid(nano, second);
    }
    assert(second.usage?.text?.cached, `no cached tokens: ${JSON.stringify(second.usage)}`);
    return { cached: second.usage?.text?.cached, write: first.usage?.text?.cacheWrite };
  });

  await check(nano.id, 'hosted web search: citations and search count', async () => {
    const response = await exec()({ messages: [{ role: 'user', content: 'Search the web: what is the capital of Australia? Cite a source.' }], hostedTools: [{ type: 'web_search' }], maxTokens: 3000 }, {}, { model: nano });
    paid(nano, response);
    charge(0.01);
    assert(response.citations?.length, 'no citations');
    return { citations: response.citations?.length, searches: response.usage?.tools?.web_search };
  });

  await check(nano.id, 'hosted code interpreter', async () => {
    const response = await exec()({ messages: [{ role: 'user', content: 'Use the python tool to compute 2**40 and tell me the result.' }], hostedTools: [{ type: 'code_interpreter' }], maxTokens: 3000 }, {}, { model: nano });
    paid(nano, response);
    charge(0.03);
    assert(/1099511627776/.test(response.content.replace(/[,\s]/g, '')), `answer ${response.content.slice(0, 80)}`);
    return { calls: response.usage?.tools?.code_interpreter };
  });

  await check(nano.id, 'free-text (custom) tool with a regex grammar', async () => {
    const tool: ToolDefinition = { name: 'set_code', description: 'Sets a product code.', parameters: a.object({ input: a.string() }).bind(), format: { type: 'grammar', syntax: 'regex', definition: '^[A-Z]{3}-\\d{3}$' } };
    const response = await exec()({ messages: [{ role: 'user', content: 'Set the product code to ABC-123 with the tool.' }], tools: [tool], toolChoice: 'required', maxTokens: 2000 }, {}, { model: nano });
    paid(nano, response);
    const call = response.toolCalls?.[0];
    assert(call && JSON.parse(call.arguments).input === 'ABC-123', `call ${JSON.stringify(call)}`);
    return { arguments: call.arguments };
  });

  await check(nano.id, 'deferred tools through hosted tool search', async () => {
    const tools: ToolDefinition[] = Array.from({ length: 12 }, (_, i) => ({ name: `lookup_${['weather', 'stock', 'news', 'sports', 'flight', 'hotel', 'recipe', 'movie', 'book', 'music', 'traffic', 'tide'][i]}`, description: `Looks up ${['weather', 'stock', 'news', 'sports', 'flight', 'hotel', 'recipe', 'movie', 'book', 'music', 'traffic', 'tide'][i]} information for a query.`, parameters: a.object({ query: a.string() }).bind(), defer: true }));
    const response = await exec()({ messages: [{ role: 'user', content: 'Look up the tide times for Brighton with the right tool.' }], tools, maxTokens: 3000 }, {}, { model: nano });
    paid(nano, response);
    assert(response.toolCalls?.some(c => c.name === 'lookup_tide'), `calls ${JSON.stringify(response.toolCalls?.map(c => c.name))}`);
    return { calls: response.toolCalls?.map(c => c.name) };
  });

  await check(nano.id, 'serviceTier flex runs on flex', async () => {
    const response = await exec()({ messages: [{ role: 'user', content: 'Say OK.' }], serviceTier: 'flex', maxTokens: 16 }, {}, { model: nano });
    paid(nano, response);
    assert(response.serviceTier === 'flex', `tier ${response.serviceTier}`);
    return { tier: response.serviceTier };
  });

  const audio = infoOf('gpt-audio-mini')!;
  await check(audio.id, 'audio output (wav) and an audio question', async () => {
    const response = await exec()({ messages: [{ role: 'user', content: 'Say the word "hello".' }], modalities: ['text', 'audio'], audio: { voice: 'alloy', format: 'wav' }, maxTokens: 200 }, {}, { model: audio });
    paid(audio, response);
    assert(response.audio?.data, 'no audio');
    const heard = await exec()({ messages: [{ role: 'user', content: [{ type: 'audio', content: Buffer.from(response.audio.data, 'base64'), format: 'wav' }, { type: 'text', content: 'What word is spoken? One word.' }] }], maxTokens: 50 }, {}, { model: audio });
    paid(audio, heard);
    assert(/hello/i.test(heard.content + (heard.audio?.transcript ?? '')), `heard ${heard.content}`);
    return { bytes: response.audio.data.length, transcript: response.audio.transcript, heard: heard.content };
  });

  const luna = infoOf('gpt-6-luna')!;
  await check(luna.id, 'decisions: predicate, choice and score', async () => {
    const response = await provider().decide!({
      input: 'The package arrived two weeks late and the box was crushed, but support refunded me quickly.',
      questions: {
        late: { type: 'predicate', instructions: 'Did the package arrive late?' },
        topic: { type: 'choice', instructions: 'Main topic.', choices: { shipping: 'Delivery and packaging', billing: 'Payments and refunds', product: 'The product itself' } },
        mood: { type: 'score', instructions: 'How satisfied is the writer?', levels: ['angry', 'unhappy', 'neutral', 'happy', 'delighted'] },
      },
    }, {}, undefined);
    charge(usageCost(luna.id, response.usage));
    assert((response.answers.late as { probability: number }).probability > 0.5, JSON.stringify(response.answers.late));
    return response.answers;
  });

  await check(nano.id, 'analyzeImage', async () => {
    const response = await provider().analyzeImage!({ prompt: 'What color is this image? One word.', images: [`data:image/png;base64,${png(64, 64, [20, 20, 220]).toString('base64')}`], model: nano.id, maxTokens: 100 }, {}, undefined);
    paid(nano, response);
    assert(/blue/i.test(response.content), response.content);
    return { content: response.content };
  });

  await check(nano.id, 'batch: submit, poll, results in order', async () => {
    const p = provider();
    const job = await p.submitBatch!([
      { messages: [{ role: 'user', content: 'Reply with the word ONE.' }], maxTokens: 16, model: nano },
      { messages: [{ role: 'user', content: 'Reply with the word TWO.' }], maxTokens: 16, model: nano },
    ], {}, undefined);
    const started = Date.now();
    let current = job;
    while (!current.results && Date.now() - started < 12 * 60_000 && !['failed', 'expired', 'cancelled'].includes(String(current.status))) {
      await new Promise(resolve => setTimeout(resolve, 20_000));
      current = await p.getBatch!({ ...current, model: nano.id }, {}, undefined);
    }
    if (!current.results) {
      await (p as unknown as { createClient(c: unknown): { batches: { cancel(id: string): Promise<unknown> } } }).createClient({ apiKey: process.env.OPENAI_API_KEY }).batches.cancel(job.id).catch(() => undefined);
      throw new Error(`not done after 12 minutes: ${current.status} (cancelled)`);
    }
    const texts = current.results.map(r => r.response?.content ?? r.error);
    charge(0.0001);
    assert(/one/i.test(String(texts[0])) && /two/i.test(String(texts[1])), JSON.stringify(texts));
    return { status: current.status, texts, minutes: ((Date.now() - started) / 60_000).toFixed(1) };
  });
}

// ---------------------------------------------------------------------------
// Media through the provider
// ---------------------------------------------------------------------------

async function runMediaFeatures() {
  const p = provider();
  const embedModels = ['text-embedding-3-small', 'text-embedding-3-large', 'text-embedding-ada-002'];
  for (const id of embedModels) {
    const info = infoOf(id)!;
    await check(id, 'embed two texts at 256 dimensions where taken', async () => {
      const response = await p.embed!({ texts: ['hello', 'world'], dimensions: 256, model: info }, {}, undefined);
      charge(0.00001);
      return { count: response.embeddings.length, dims: response.embeddings[0].embedding.length };
    });
  }

  for (const id of ['tts-1', 'gpt-4o-mini-tts']) {
    const info = infoOf(id)!;
    await check(id, 'speech with instructions where taken (wav)', async () => {
      const response = await p.speech!({ text: 'Hello from the live matrix.', instructions: 'Speak slowly.', voice: 'alloy', responseFormat: 'wav', model: info }, {}, undefined);
      const bytes = Buffer.from(await new globalThis.Response(response.audio as never).arrayBuffer());
      charge(0.0005);
      assert(bytes.length > 1000, `${bytes.length} bytes`);
      return { bytes: bytes.length };
    });
  }

  const speech = await p.speech!({ text: 'The quick brown fox jumps over the lazy dog.', voice: 'alloy', responseFormat: 'mp3', model: 'tts-1' }, {}, undefined);
  const audio = Buffer.from(await new globalThis.Response(speech.audio as never).arrayBuffer());
  for (const [id, format] of [['whisper-1', 'verbose_json'], ['gpt-4o-mini-transcribe', 'json'], ['gpt-4o-transcribe-diarize', 'diarized_json'], ['gpt-transcribe', 'json']] as const) {
    const info = infoOf(id)!;
    await check(id, `transcribe (${format}) with a prompt, and stream where taken`, async () => {
      const response = await p.transcribe!({ audio, responseFormat: format, prompt: 'A pangram.', model: info }, {}, undefined);
      charge(0.0005);
      assert(/fox/i.test(response.text), response.text);
      let streamed = '';
      if (info.supportedParameters?.has('transcribeStream')) {
        for await (const chunk of p.transcribeStream!({ audio, model: info }, {}, undefined)) streamed += chunk.delta ?? '';
      }
      return { text: response.text, segments: response.segments?.length, speakers: [...new Set(response.segments?.map(s => s.speaker))].join(','), streamed: streamed.slice(0, 40) || undefined };
    });
  }

  const image = infoOf('gpt-image-1-mini')!;
  await check(image.id, 'generate (low, webp) then stream partials then edit', async () => {
    const generated = await p.generateImage!({ prompt: 'A flat green circle on white.', size: '1024x1024', quality: 'low', outputFormat: 'webp', model: image }, {}, undefined);
    charge(0.006);
    assert(generated.images[0]?.b64_json, 'no image');
    let partials = 0;
    for await (const chunk of p.generateImageStream!({ prompt: 'A flat yellow star on white.', size: '1024x1024', quality: 'low', streamCount: 1, model: image }, {}, undefined)) if (!chunk.done) partials++;
    charge(0.007);
    const edited = await p.editImage!({ prompt: 'Make the square blue.', image: png(256, 256, [220, 20, 20]), quality: 'low', size: '1024x1024', inputFidelity: 'high', model: image }, {}, undefined);
    charge(0.01);
    assert(edited.images[0]?.b64_json, 'no edit');
    return { usage: generated.usage, partials };
  });
}

export async function runFeatures(): Promise<void> {
  const only = option('only')?.split(',');
  const want = (name: string) => !only || only.includes(name);
  if (want('wire')) await runWire(await listed('chat'));
  if (want('chat')) await runChat(CHAT_MODELS);
  if (want('extras')) await runExtras();
  if (want('media')) await runMediaFeatures();
  // A partial run replaces its own checks and keeps the rest
  const prior = load<{ results: Check[] }>('features')?.results ?? [];
  const key = (c: Check) => `${c.model}|${c.feature}`;
  const mine = new Set(checks.map(key));
  save('features', { measured: new Date().toISOString(), results: [...prior.filter(c => !mine.has(key(c))), ...checks] });
  console.log(`features: ${checks.filter(c => c.ok).length}/${checks.length} ok`);
}
