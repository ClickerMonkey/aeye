/**
 * Media helpers: image sizes as Gemini aspect ratios and resolutions, WAV
 * containers for the PCM audio Gemini speaks, and transcription timings.
 */

import type { ImageOutputOptions } from '@aeye/ai';
import type { TranscriptionSegment } from '@aeye/ai';
import { bareModelId } from './models';

/**
 * Aspect ratios Gemini image models take (/api-reference/generate-content
 * `imageConfig.aspectRatio`). The 1:4, 4:1, 1:8 and 8:1 ratios are Nano
 * Banana 2 and 2.1 only.
 */
const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const WIDE_RATIOS = ['1:4', '4:1', '1:8', '8:1'];

/**
 * Models that take the extra-wide ratios and the 512 size.
 */
const NANO_BANANA_2 = /gemini-3\.1-flash-image|nano-banana-2/;

/**
 * Whether a model takes `imageSize` (Gemini 3 image models; Nano Banana 1
 * only takes an aspect ratio).
 */
function takesImageSize(modelId: string): boolean {
  return !/gemini-2/.test(bareModelId(modelId));
}

/**
 * The aspect ratio closest to a WIDTHxHEIGHT size.
 */
export function nearestAspectRatio(size: string, modelId: string): string | undefined {
  const [width, height] = size.split('x').map(Number);
  if (!width || !height) return undefined;
  const ratios = NANO_BANANA_2.test(bareModelId(modelId)) ? [...ASPECT_RATIOS, ...WIDE_RATIOS] : ASPECT_RATIOS;
  const value = (r: string) => {
    const [w, h] = r.split(':').map(Number);
    return w / h;
  };
  const wanted = width / height;
  return ratios.reduce((best, r) => Math.abs(Math.log(value(r) / wanted)) < Math.abs(Math.log(value(best) / wanted)) ? r : best);
}

/**
 * The `imageSize` for a request: from the larger side of its size (512, 1K,
 * 2K, 4K), else from its quality (high 2K, xhigh and max 4K), else the
 * model's default (1K). 512 is Nano Banana 2 only.
 */
export function imageSize(request: Pick<ImageOutputOptions, 'size' | 'quality'>, modelId: string): string | undefined {
  if (!takesImageSize(modelId)) return undefined;
  const [width, height] = (request.size ?? '').split('x').map(Number);
  const side = Math.max(width || 0, height || 0);
  if (side) {
    if (side <= 512 && NANO_BANANA_2.test(bareModelId(modelId)) && !/nano-banana-2\.1/.test(modelId)) return '512';
    if (side <= 1400) return '1K';
    if (side <= 2800) return '2K';
    return '4K';
  }
  switch (request.quality) {
    case 'high': return '2K';
    case 'xhigh':
    case 'max': return '4K';
    default: return undefined;
  }
}

/**
 * The pixel size an aspect ratio and image size produce, roughly (for
 * usage reporting when the API doesn't say).
 */
export function pixelSize(aspectRatio: string | undefined, size: string | undefined): { width: number; height: number } {
  const side = size === '4K' ? 4096 : size === '2K' ? 2048 : size === '512' ? 512 : 1024;
  const [w, h] = (aspectRatio ?? '1:1').split(':').map(Number);
  const scale = side / Math.sqrt(w * h);
  return { width: Math.round(w * scale / 16) * 16, height: Math.round(h * scale / 16) * 16 };
}

// ============================================================================
// Audio
// ============================================================================

/**
 * The sample rate a PCM MIME type names (`audio/L16;codec=pcm;rate=24000`),
 * 24 kHz by default as Gemini speaks.
 */
export function sampleRate(mimeType: string | undefined): number {
  const rate = /rate=(\d+)/i.exec(mimeType ?? '')?.[1];
  return rate ? parseInt(rate, 10) : 24000;
}

/**
 * Whether bytes are a RIFF WAV file.
 */
export function isWav(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WAVE';
}

/**
 * 16-bit mono PCM in a WAV container.
 */
export function pcmToWav(pcm: Uint8Array, rate = 24000, channels = 1, bits = 16): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = rate * channels * bits / 8;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * bits / 8, 32);
  header.writeUInt16LE(bits, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, Buffer.from(pcm)]);
}

/**
 * The PCM samples of a WAV file (its `data` chunk).
 */
export function wavToPcm(wav: Uint8Array): Buffer {
  const buffer = Buffer.from(wav);
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'data') return buffer.subarray(offset + 8, Math.min(buffer.length, offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  return buffer.subarray(44);
}

/**
 * A readable stream of bytes.
 */
export function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

// ============================================================================
// Transcription
// ============================================================================

/**
 * Seconds from a protobuf duration such as `"1.500s"`.
 */
export function seconds(duration: string | undefined): number {
  return duration ? parseFloat(duration) || 0 : 0;
}

/**
 * A time as SRT (`00:00:01,500`) or WebVTT (`00:00:01.500`) writes it.
 */
function timestamp(value: number, separator: ',' | '.'): string {
  const ms = Math.round(value * 1000);
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`;
}

/**
 * Segments as SRT or WebVTT captions.
 */
export function captions(segments: TranscriptionSegment[], format: 'srt' | 'vtt'): string {
  const separator = format === 'srt' ? ',' : '.';
  const cues = segments.map((segment, i) => {
    const time = `${timestamp(segment.start, separator)} --> ${timestamp(segment.end, separator)}`;
    const text = segment.speaker ? `${segment.speaker}: ${segment.text}` : segment.text;
    return format === 'srt' ? `${i + 1}\n${time}\n${text}` : `${time}\n${text}`;
  });
  return format === 'srt' ? `${cues.join('\n\n')}\n` : `WEBVTT\n\n${cues.join('\n\n')}\n`;
}
