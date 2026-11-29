/**
 * Media endpoints' parameters per model, raw SDK: embeddings, speech,
 * transcription, image generation and editing. Packed like the chat
 * parameters (a rejection drops the parameter the error names).
 */

import OpenAI, { toFile } from 'openai';
import { budgetLeft, charge, client, CONCURRENCY, describeError, infoOf, listed, pool, saveMerged } from './live-matrix';
import { png } from './fixtures';

type Body = Record<string, unknown>;
type Kind = 'embed' | 'speech' | 'transcribe' | 'image' | 'edit';

export interface MediaResult {
  model: string; kind: Kind; probe: string; ok: boolean;
  status?: number; param?: string; error?: string;
  detail?: string; packed?: number; cost?: number;
}

interface Part { name: string; body: Body }

const blamed = (param: string | undefined) => param?.split(/[.[]/)[0];

/** The speech the transcription probes transcribe, made once. */
let speechSample: Buffer | undefined;
async function sample(): Promise<Buffer> {
  if (!speechSample) {
    const audio = await client.audio.speech.create({ model: 'tts-1', voice: 'alloy', input: 'The quick brown fox jumps over the lazy dog.', response_format: 'mp3' });
    speechSample = Buffer.from(await audio.arrayBuffer());
    charge(15 * 44 / 1e6);
  }
  return speechSample;
}

/** Dollars of an image response from its usage at the model's prices. */
function imageCost(model: string, usage: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { image_tokens?: number; text_tokens?: number } } | undefined): number {
  const p = infoOf(model)?.pricing ?? {};
  if (!usage) return 0.04;
  return ((usage.input_tokens_details?.text_tokens ?? 0) * (p.text?.input ?? 5) + (usage.input_tokens_details?.image_tokens ?? 0) * (p.image?.input ?? 10) + (usage.output_tokens ?? 0) * (p.image?.tokens ?? 40)) / 1e6;
}

async function call(kind: Kind, model: string, body: Body): Promise<{ detail?: string; cost: number }> {
  budgetLeft();
  const params = { model, ...body } as never;
  switch (kind) {
    case 'embed': {
      const result = await client.embeddings.create(params as OpenAI.EmbeddingCreateParams);
      const first = result.data[0]?.embedding as unknown;
      const dims = typeof first === 'string' ? `base64 ${first.length} chars` : `${(first as number[]).length} dims`;
      return { detail: `${result.data.length} × ${dims}`, cost: (result.usage?.prompt_tokens ?? 0) * (infoOf(model)?.pricing.embeddings?.cost ?? 0.13) / 1e6 };
    }
    case 'speech': {
      const result = await client.audio.speech.create(params as OpenAI.Audio.SpeechCreateParams);
      const bytes = Buffer.from(await result.arrayBuffer());
      return { detail: `${bytes.length} bytes ${result.headers.get('content-type')}`, cost: 30 * String((body as { input: string }).input).length / 1e6 + 0.0002 };
    }
    case 'transcribe': {
      const file = await toFile(await sample(), 'fox.mp3', { type: 'audio/mpeg' });
      const result = await client.audio.transcriptions.create({ ...(params as object), file } as OpenAI.Audio.TranscriptionCreateParams);
      if (result && typeof result === 'object' && Symbol.asyncIterator in result) {
        let text = '';
        let events = 0;
        for await (const event of result as AsyncIterable<{ type: string; delta?: string; text?: string }>) {
          events++;
          if (event.type === 'transcript.text.done') text = event.text ?? text;
        }
        return { detail: `stream ${events} events: ${text.slice(0, 50)}`, cost: 0.0005 };
      }
      const text = typeof result === 'string' ? result : (result as { text: string }).text;
      const segments = typeof result === 'object' && 'segments' in result ? ` ${(result as { segments?: unknown[] }).segments?.length ?? 0} segments` : '';
      const words = typeof result === 'object' && 'words' in result ? ` ${(result as { words?: unknown[] }).words?.length ?? 0} words` : '';
      return { detail: `${typeof result === 'string' ? 'string' : 'json'}${segments}${words}: ${String(text).replace(/\s+/g, ' ').slice(0, 50)}`, cost: 0.0005 };
    }
    case 'image': {
      const result = await client.images.generate(params as OpenAI.Images.ImageGenerateParams);
      if (Symbol.asyncIterator in (result as object)) {
        let partials = 0, done = 0, cost = 0;
        for await (const event of result as unknown as AsyncIterable<{ type: string; usage?: never }>) {
          if (event.type.endsWith('partial_image')) partials++;
          if (event.type.endsWith('completed')) { done++; cost += imageCost(model, event.usage); }
        }
        return { detail: `stream: ${partials} partials, ${done} done`, cost };
      }
      const image = result as OpenAI.ImagesResponse;
      return { detail: `${image.data?.length} image(s) ${image.size ?? ''} ${image.quality ?? ''} ${image.output_format ?? ''} ${image.background ?? ''}`.trim(), cost: imageCost(model, image.usage) };
    }
    case 'edit': {
      const image = await toFile(png(64, 64, [220, 20, 20]), 'red.png', { type: 'image/png' });
      const result = await client.images.edit({ ...(params as object), image } as OpenAI.Images.ImageEditParamsNonStreaming);
      return { detail: `${result.data?.length} image(s) ${result.size ?? ''} ${result.quality ?? ''}`.trim(), cost: imageCost(model, result.usage) };
    }
  }
}

async function probe(kind: Kind, model: string, name: string, body: Body): Promise<MediaResult> {
  try {
    const { detail, cost } = await call(kind, model, body);
    return { model, kind, probe: name, ok: true, detail, cost: charge(cost) };
  } catch (e) {
    if ((e as Error).message?.startsWith('Budget')) throw e;
    return { model, kind, probe: name, ok: false, ...describeError(e) };
  }
}

/** Parts together; a rejection drops the part the error names, or splits the rest. */
async function packed(kind: Kind, model: string, name: string, base: Body, parts: Part[]): Promise<MediaResult[]> {
  const out: MediaResult[] = [];
  let remaining = parts;
  while (remaining.length) {
    const result = await probe(kind, model, name, Object.assign({}, base, ...remaining.map(p => p.body)));
    if (result.ok) return [...out, ...remaining.map(p => ({ ...result, probe: `${name}: ${p.name}`, packed: remaining.length }))];
    const key = blamed(result.param);
    const culprit = remaining.find(p => Object.keys(p.body).includes(key ?? '\0')) ?? remaining.find(p => Object.keys(p.body).some(k => result.error?.includes(`'${k}'`)));
    if (culprit) {
      out.push({ ...result, probe: `${name}: ${culprit.name}` });
      remaining = remaining.filter(p => p !== culprit);
      continue;
    }
    if (remaining.length === 1) return [...out, { ...result, probe: `${name}: ${remaining[0].name}` }];
    const half = Math.ceil(remaining.length / 2);
    return [...out, ...await packed(kind, model, name, base, remaining.slice(0, half)), ...await packed(kind, model, name, base, remaining.slice(half))];
  }
  return out;
}

type Job = () => Promise<MediaResult | MediaResult[]>;

function embedJobs(model: string): Job[] {
  const base = { input: 'hello world' };
  return [
    () => probe('embed', model, 'baseline', base),
    () => packed('embed', model, 'options', base, [
      { name: 'dimensions=256', body: { dimensions: 256 } },
      { name: 'encoding_format=base64', body: { encoding_format: 'base64' } },
      { name: 'user', body: { user: 'aeye-live-matrix' } },
    ]),
    () => probe('embed', model, 'input array of 3', { input: ['a', 'b', 'c'] }),
  ];
}

function speechJobs(model: string): Job[] {
  const base = { voice: 'alloy', input: 'Hi.', response_format: 'mp3' };
  return [
    () => probe('speech', model, 'baseline', base),
    () => packed('speech', model, 'options', base, [
      { name: 'instructions', body: { instructions: 'Speak cheerfully.' } },
      { name: 'speed=1.2', body: { speed: 1.2 } },
    ]),
    ...['opus', 'aac', 'flac', 'wav', 'pcm'].map(format => () => probe('speech', model, `response_format=${format}`, { ...base, response_format: format })),
    ...['marin', 'cedar', 'ballad'].map(voice => () => probe('speech', model, `voice=${voice}`, { ...base, voice })),
    () => probe('speech', model, 'stream_format=sse', { ...base, stream_format: 'sse' }),
  ];
}

function transcribeJobs(model: string): Job[] {
  const base = { response_format: 'json' };
  return [
    () => probe('transcribe', model, 'baseline', base),
    () => packed('transcribe', model, 'options', base, [
      { name: 'language', body: { language: 'en' } },
      { name: 'prompt', body: { prompt: 'A pangram.' } },
      { name: 'temperature', body: { temperature: 0 } },
      { name: 'include logprobs', body: { include: ['logprobs'] } },
      { name: 'chunking_strategy', body: { chunking_strategy: 'auto' } },
    ]),
    ...['text', 'srt', 'vtt', 'verbose_json', 'diarized_json'].map(format => () => probe('transcribe', model, `response_format=${format}`, { response_format: format, ...(format === 'diarized_json' ? { chunking_strategy: 'auto' } : {}) })),
    () => probe('transcribe', model, 'timestamp_granularities word+segment', { response_format: 'verbose_json', timestamp_granularities: ['word', 'segment'] }),
    () => probe('transcribe', model, 'stream', { ...base, stream: true }),
  ];
}

function imageJobs(model: string): Job[] {
  const base = { prompt: 'A flat red square on a white background.', size: '1024x1024', quality: 'low' };
  return [
    () => probe('image', model, 'baseline (1024x1024 low)', base),
    () => packed('image', model, 'options', base, [
      { name: 'background=transparent', body: { background: 'transparent' } },
      { name: 'output_format=webp', body: { output_format: 'webp' } },
      { name: 'output_compression=50', body: { output_compression: 50 } },
      { name: 'moderation=low', body: { moderation: 'low' } },
      { name: 'user', body: { user: 'aeye-live-matrix' } },
    ]),
    () => probe('image', model, 'size=512x512', { ...base, size: '512x512' }),
    () => probe('image', model, 'size=1536x1024', { ...base, size: '1536x1024' }),
    () => probe('image', model, 'quality=auto size=auto', { ...base, quality: 'auto', size: 'auto' }),
    () => probe('image', model, 'stream partial_images=1', { ...base, stream: true, partial_images: 1 }),
    () => packed('edit', model, 'edit', { prompt: 'Make the square blue.', size: '1024x1024', quality: 'low' }, [
      { name: 'input_fidelity=high', body: { input_fidelity: 'high' } },
    ]),
  ];
}

export async function runMedia(): Promise<void> {
  const groups = await Promise.all([listed('embedding'), listed('audio'), listed('hearing'), listed('image')]);
  const [embed, speech, hearing, image] = groups;
  console.log(`media models: ${groups.flat().join(', ')}`);
  const jobs: Job[] = [
    ...embed.flatMap(embedJobs),
    ...speech.filter(id => !infoOf(id)?.capabilities.has('chat')).flatMap(speechJobs),
    ...hearing.filter(id => !infoOf(id)?.capabilities.has('chat')).flatMap(transcribeJobs),
    ...image.flatMap(imageJobs),
  ];
  const results = (await pool(jobs, Math.min(CONCURRENCY, 6), job => job())).flat();
  // gpt-audio models are 'audio' and 'hearing' chat models: their audio is measured with chat
  const ids = [...new Set(results.map(r => r.model))];
  saveMerged('media', ids, results);
  console.log(`media: ${results.length} probes, ${results.filter(r => r.ok).length} accepted`);
}
