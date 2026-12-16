/**
 * Raw audio for live transcription (`LiveAudio`): 16-bit little-endian PCM, one channel. Resampling for a provider
 * that hears another rate, the WAV file a whole clip goes as, and how long a clip is.
 */

import type { ModelInfo, TranscriptionStreaming } from './types.js';

/** Bytes per sample of 16-bit PCM. */
const SAMPLE_BYTES = 2;

/**
 * How many seconds of audio some bytes of 16-bit mono PCM hold.
 *
 * @param bytes The bytes of PCM
 * @param sampleRate Samples per second
 */
export function pcm16Seconds(bytes: number, sampleRate: number): number {
  return sampleRate > 0 ? bytes / SAMPLE_BYTES / sampleRate : 0;
}

/**
 * Resamples a stream of 16-bit mono PCM chunks from one rate to another, by linear interpolation. Chunks may split a
 * sample anywhere: the odd byte waits for the next chunk. Same rates pass through unchanged.
 */
export class Pcm16Resampler {
  // Source samples per output sample
  readonly #step: number;
  // Where the next output sample falls, in source samples after `#last`
  #position = 0;
  // The last source sample of the previous chunk (interpolation reaches back to it)
  #last: number | undefined;
  // An odd byte held over from the previous chunk
  #odd: number | undefined;

  constructor(readonly from: number, readonly to: number) {
    if (!(from > 0) || !(to > 0)) {
      throw new Error(`Sample rates must be positive (from ${from} to ${to})`);
    }
    this.#step = from / to;
  }

  /**
   * Resample one chunk.
   *
   * @param chunk PCM bytes at `from`
   * @returns PCM bytes at `to` (possibly empty)
   */
  push(chunk: Uint8Array): Uint8Array {
    const bytes = this.#whole(chunk);
    if (this.from === this.to) {
      return bytes;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = bytes.byteLength / SAMPLE_BYTES;
    // source samples, with the previous chunk's last one at index 0 when there is one
    const offset = this.#last === undefined ? 0 : 1;
    const sample = (i: number): number => (i < offset ? this.#last ?? 0 : view.getInt16((i - offset) * SAMPLE_BYTES, true));
    const total = count + offset;
    const out: number[] = [];
    while (this.#position + 1 < total) {
      const index = Math.floor(this.#position);
      const fraction = this.#position - index;
      const value = sample(index) * (1 - fraction) + sample(index + 1) * fraction;
      out.push(Math.max(-32768, Math.min(32767, Math.round(value))));
      this.#position += this.#step;
    }
    if (total > 0) {
      this.#last = sample(total - 1);
      // positions are kept relative to the last sample, which is index 0 of the next chunk
      this.#position -= total - 1;
    }
    const result = new Uint8Array(out.length * SAMPLE_BYTES);
    const writer = new DataView(result.buffer);
    out.forEach((value, i) => writer.setInt16(i * SAMPLE_BYTES, value, true));
    return result;
  }

  /** The chunk with any held-over odd byte before it and its own odd byte held back. */
  #whole(chunk: Uint8Array): Uint8Array {
    let bytes = chunk;
    if (this.#odd !== undefined) {
      bytes = new Uint8Array(chunk.byteLength + 1);
      bytes[0] = this.#odd;
      bytes.set(chunk, 1);
      this.#odd = undefined;
    }
    if (bytes.byteLength % SAMPLE_BYTES !== 0) {
      this.#odd = bytes[bytes.byteLength - 1];
      bytes = bytes.subarray(0, bytes.byteLength - 1);
    }
    return bytes;
  }
}

/**
 * A stream of 16-bit mono PCM chunks at another rate (the same chunks when the rates match).
 *
 * @param chunks PCM chunks at `from`
 * @param from Their sample rate
 * @param to The rate wanted
 */
export async function* resamplePcm16(chunks: AsyncIterable<Uint8Array>, from: number, to: number): AsyncIterable<Uint8Array> {
  if (from === to) {
    yield* chunks;
    return;
  }
  const resampler = new Pcm16Resampler(from, to);
  for await (const chunk of chunks) {
    const out = resampler.push(chunk);
    if (out.byteLength > 0) {
      yield out;
    }
  }
}

/**
 * A WAV file of 16-bit mono PCM (how a whole live clip goes to a model that only hears files).
 *
 * @param pcm The PCM bytes
 * @param sampleRate Their sample rate
 */
export function pcm16Wav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const length = pcm.byteLength - (pcm.byteLength % SAMPLE_BYTES);
  const wav = new Uint8Array(44 + length);
  const view = new DataView(wav.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * SAMPLE_BYTES, true);
  view.setUint16(32, SAMPLE_BYTES, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, length, true);
  wav.set(pcm.subarray(0, length), 44);
  return wav;
}

/**
 * How a transcription model's text comes back, from its `supportedParameters`: `live` (audio streams in and text out,
 * `transcribeLive`), `text` (a whole clip's text streams out, `transcribeStream`), or `none`.
 *
 * @param model The model
 */
export function transcriptionStreaming(model: Pick<ModelInfo, 'supportedParameters'>): TranscriptionStreaming {
  const params = model.supportedParameters;
  if (params?.has('transcribeLive')) {
    return 'live';
  }
  return params?.has('transcribeStream') ? 'text' : 'none';
}

/**
 * Whether a transcription model hears only live audio (`transcribeLive` without `transcribeStream`), so a recording
 * can't go to it. A model that takes both lists both.
 *
 * @param model The model
 */
export function hearsOnlyLive(model: Pick<ModelInfo, 'supportedParameters'>): boolean {
  return model.supportedParameters?.has('transcribeLive') === true && !model.supportedParameters.has('transcribeStream');
}
