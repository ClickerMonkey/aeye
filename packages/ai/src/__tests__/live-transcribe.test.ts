/**
 * Live transcription (`ai.transcribe.live`) and its PCM helpers: the three tiers (live audio in, a whole clip whose
 * text streams, a whole clip), the seconds heard, the hooks, and resampling.
 */

import { AI } from '../ai.js';
import { Pcm16Resampler, pcm16Seconds, pcm16Wav, resamplePcm16, transcriptionStreaming } from '../pcm.js';
import type { ModelInfo, ModelParameter, Provider, TranscriptionChunk, TranscriptionRequest } from '../types.js';

/** PCM16 of the given samples. */
function pcm(samples: number[]): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((s, i) => view.setInt16(i * 2, s, true));
  return bytes;
}

/** The samples of PCM16 bytes. */
function samples(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: bytes.byteLength / 2 }, (_, i) => view.getInt16(i * 2, true));
}

async function* chunksOf(...parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const part of parts) yield part;
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

function model(id: string, params: ModelParameter[]): ModelInfo {
  return {
    id, provider: 'fake', name: id, capabilities: new Set(['hearing']), tier: 'efficient', contextWindow: 0,
    supportedParameters: new Set(params), pricing: { audio: { perSecond: 0.01 } },
  };
}

const MODELS = [model('live', ['transcribeLive']), model('texty', ['transcribeStream']), model('plain', [])];

/** A provider that records what it was asked. */
function fakeProvider() {
  const seen: { live: Uint8Array[]; clips: TranscriptionRequest[]; streamed: number; plain: number } = { live: [], clips: [], streamed: 0, plain: 0 };
  const provider: Provider = {
    name: 'fake',
    config: {},
    listModels: async () => MODELS,
    checkHealth: async () => true,
    async *transcribeLive(request) {
      for await (const chunk of request.audio.chunks) {
        seen.live.push(chunk);
        yield { delta: `${chunk.byteLength} ` };
      }
      yield { text: 'heard live', usage: { audio: { input: 10 } } };
    },
    async *transcribeStream(request) {
      seen.streamed++;
      seen.clips.push(request);
      yield { delta: 'streamed ' };
      yield { delta: 'text' };
      yield { text: 'streamed text', usage: { audio: { seconds: 3 } } };
    },
    async transcribe(request) {
      seen.plain++;
      seen.clips.push(request);
      return { text: 'one piece', model: 'plain', segments: [{ id: '0', start: 0, end: 1, text: 'one piece' }] };
    },
  };
  return { provider, seen };
}

function makeAI(provider: Provider, afterRequest?: jest.Mock) {
  const ai = AI.with().providers({ fake: provider }).create({ models: MODELS });
  return afterRequest ? ai.withHooks({ afterRequest }) : ai;
}

describe('pcm helpers', () => {
  it('counts seconds of PCM16', () => {
    expect(pcm16Seconds(48000, 24000)).toBe(1);
    expect(pcm16Seconds(100, 0)).toBe(0);
  });

  it('writes a WAV header around PCM16, dropping an odd byte', () => {
    const wav = pcm16Wav(new Uint8Array([1, 2, 3, 4, 5]), 16000);
    const view = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe('RIFF');
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(40, true)).toBe(4);
    expect(wav.byteLength).toBe(48);
  });

  it('passes the same rate through and refuses rates that are not positive', async () => {
    const part = pcm([1, 2, 3]);
    expect(await collect(resamplePcm16(chunksOf(part), 24000, 24000))).toEqual([part]);
    expect(new Pcm16Resampler(24000, 24000).push(part)).toEqual(part);
    expect(() => new Pcm16Resampler(0, 24000)).toThrow('positive');
  });

  it('downsamples by interpolation across chunks and split samples', async () => {
    const all = pcm([0, 100, 200, 300, 400, 500, 600, 700]);
    // split mid-sample: byte 3 belongs to the second sample
    const out = await collect(resamplePcm16(chunksOf(all.subarray(0, 3), all.subarray(3, 9), all.subarray(9)), 16000, 8000));
    expect(out.flatMap((part) => samples(part))).toEqual([0, 200, 400, 600]);
  });

  it('upsamples by interpolation', () => {
    const resampler = new Pcm16Resampler(8000, 16000);
    expect(samples(resampler.push(pcm([0, 100, 200])))).toEqual([0, 50, 100, 150]);
    expect(samples(resampler.push(pcm([300])))).toEqual([200, 250]);
    expect(samples(resampler.push(new Uint8Array(0)))).toEqual([]);
  });

  it('tells how a model streams its transcription', () => {
    expect(transcriptionStreaming(model('a', ['transcribeLive', 'transcribeStream']))).toBe('live');
    expect(transcriptionStreaming(model('b', ['transcribeStream']))).toBe('text');
    expect(transcriptionStreaming(model('c', []))).toBe('none');
    expect(transcriptionStreaming({})).toBe('none');
  });
});

describe('ai.transcribe.live', () => {
  const audio = () => ({ chunks: chunksOf(pcm([1, 2]), pcm([3, 4, 5, 6])), sampleRate: 4 });

  it('streams audio in and text out with a live model, adding the seconds heard', async () => {
    const { provider, seen } = fakeProvider();
    const after = jest.fn();
    const ai = makeAI(provider, after);
    const chunks: TranscriptionChunk[] = await collect(ai.transcribe.live.stream({ audio: audio() }, { metadata: { model: 'live' } }));
    expect(seen.live.map((c) => c.byteLength)).toEqual([4, 8]);
    expect(chunks.map((c) => c.delta).filter(Boolean)).toEqual(['4 ', '8 ']);
    // 12 bytes at 4 samples a second: 1.5 seconds
    expect(chunks.at(-1)?.usage).toEqual({ audio: { seconds: 1.5 } });
    const [, , response, complete, , usage] = after.mock.calls[0];
    expect(response.text).toBe('heard live');
    expect(complete).toBe(true);
    expect(usage).toEqual({ audio: { input: 10, seconds: 1.5 } });
  });

  it('sends a whole WAV clip to a model whose text streams, keeping its seconds', async () => {
    const { provider, seen } = fakeProvider();
    const ai = makeAI(provider);
    const response = await ai.transcribe.live.get({ audio: audio(), language: 'en', prompt: 'names' }, { metadata: { model: 'texty' } });
    expect(seen.streamed).toBe(1);
    const clip = seen.clips[0];
    expect(clip.language).toBe('en');
    expect(clip.prompt).toBe('names');
    expect(clip.audio).toBeInstanceOf(File);
    expect((clip.audio as File).type).toBe('audio/wav');
    expect((clip.audio as File).size).toBe(44 + 12);
    expect(response.text).toBe('streamed text');
    expect(response.usage).toEqual({ audio: { seconds: 3 } });
  });

  it('sends a whole clip to a model that answers in one piece', async () => {
    const { provider, seen } = fakeProvider();
    const ai = makeAI(provider);
    const chunks = await collect(ai.transcribe.live.stream({ audio: audio() }, { metadata: { model: 'plain' } }));
    expect(seen.plain).toBe(1);
    expect(chunks[0].segment?.text).toBe('one piece');
    const response = await ai.transcribe.live.get({ audio: audio() }, { metadata: { model: 'plain' } });
    expect(response.text).toBe('one piece');
    expect(response.segments).toHaveLength(1);
  });

  it('falls back to what the provider has', async () => {
    const { provider } = fakeProvider();
    // a live model on a provider without live transcription, and a text model on one without plain transcription
    const noLive = makeAI({ ...provider, transcribeLive: undefined });
    expect((await noLive.transcribe.live.get({ audio: audio() }, { metadata: { model: 'live' } })).text).toBe('one piece');
    const streamOnly = makeAI({ ...provider, transcribeLive: undefined, transcribe: undefined });
    expect((await streamOnly.transcribe.live.get({ audio: audio() }, { metadata: { model: 'plain' } })).text).toBe('streamed text');
    const none = makeAI({ ...provider, transcribeLive: undefined, transcribe: undefined, transcribeStream: undefined });
    await expect(none.transcribe.live.get({ audio: audio() }, { metadata: { model: 'plain' } })).rejects.toThrow();
  });

  it('prefers a live model when it chooses', async () => {
    const { provider, seen } = fakeProvider();
    const ai = makeAI(provider);
    await ai.transcribe.live.get({ audio: audio() });
    expect(seen.live).toHaveLength(2);
  });

  it('goes by what a model hears, not by its price', async () => {
    const { provider, seen } = fakeProvider();
    const priced = (which: string, perSecond: number) => MODELS.map(m => m.id === which ? { ...m, pricing: { audio: { perSecond } } } : { ...m, pricing: { audio: { perSecond: 1 } } });
    const among = (models: ModelInfo[]) => AI.with().providers({ fake: { ...provider, listModels: async () => models } }).create({ models });

    // A recording never goes to a model that hears only live audio, however cheap
    await among(priced('live', 0.0001)).transcribe.get({ audio: Buffer.from('clip') });
    expect(seen).toMatchObject({ plain: 1, live: [] });
    await expect(among(MODELS.filter(m => m.id === 'live')).transcribe.get({ audio: Buffer.from('clip') })).rejects.toThrow('No compatible model');

    // Live audio goes to a model that hears it while there is one
    await among(priced('texty', 0.0001)).transcribe.live.get({ audio: audio() });
    expect(seen.live).toHaveLength(2);
    expect((await among(MODELS.filter(m => m.id === 'plain')).transcribe.live.get({ audio: audio() })).text).toBe('one piece');
  });

  it('is reachable from the transcribe API and counts as hearing for the registry', async () => {
    const { provider } = fakeProvider();
    const ai = makeAI({ name: 'fake', config: {}, listModels: provider.listModels, checkHealth: provider.checkHealth, transcribeLive: provider.transcribeLive });
    expect(ai.transcribe.live).toBeDefined();
    expect((await ai.transcribe.live.get({ audio: audio() }, { metadata: { model: 'live' } })).text).toBe('heard live');
  });
});
