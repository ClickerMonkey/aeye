/**
 * Live transcription over OpenAI's Realtime API (`transcribeLive`): a transcription session on
 * `wss://api.openai.com/v1/realtime?intent=transcription`. The audio goes as 24 kHz PCM16 (`input_audio_buffer.append`,
 * resampled from the request's rate) while it is recorded, and the text comes back as it is heard
 * (`conversation.item.input_audio_transcription.delta`, then `.completed` per stretch of speech, with its usage).
 *
 * A stretch of speech ends at a pause the server hears (`server_vad`) or, for models that transcribe as the audio
 * arrives (gpt-live-transcribe, gpt-realtime-whisper), when the audio ends and the client commits it
 * (`OpenAIModelOptions.liveTurns`). The session ends once every committed stretch has its text.
 *
 * Sources (read 2026-11-30): developers.openai.com/api/docs/guides/realtime-transcription,
 * developers.openai.com/api/reference/resources/realtime/client-events and server-events.
 */

import { resamplePcm16, type TranscriptionChunk, type TranscriptionSegment } from '@aeye/ai';
import type { Usage } from '@aeye/core';
import type OpenAI from 'openai';
import { transcriptionUsage } from './convert.js';
import { ProviderError } from './types.js';

/** The rate the Realtime API hears PCM at ("Only a 24kHz sample rate is supported"). */
export const REALTIME_SAMPLE_RATE = 24000;

/** What live transcription needs of a WebSocket (the WHATWG one Node 22 and browsers have). */
export interface RealtimeSocket {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/**
 * Opens a WebSocket to a URL with headers. The default is Node's built-in `WebSocket` (which takes `headers`);
 * tests pass a fake.
 */
export type RealtimeConnect = (url: string, headers: Record<string, string>) => RealtimeSocket;

/** Node's built-in WebSocket, with headers (undici's `WebSocketInit.headers`). */
export const connectWebSocket: RealtimeConnect = (url, headers) => {
  const Socket = (globalThis as { WebSocket?: new (url: string, init?: unknown) => RealtimeSocket }).WebSocket;
  if (!Socket) {
    throw new Error('Live transcription needs a WebSocket (Node 22 or later has one built in)');
  }
  return new Socket(url, { headers });
};

/** One live transcription session's settings. */
export interface RealtimeTranscription {
  // The provider name, for errors
  provider: string;
  // ws(s) URL of the transcription session
  url: string;
  headers: Record<string, string>;
  model: string;
  audio: AsyncIterable<Uint8Array>;
  sampleRate: number;
  language?: string;
  prompt?: string;
  turns: 'vad' | 'client';
  signal?: AbortSignal;
  connect: RealtimeConnect;
  // Extra `session` fields (`request.extra.session`), over the ones made here
  session?: Record<string, unknown>;
}

/**
 * The ws(s) URL of a transcription session from the API's base URL.
 *
 * @param baseURL The REST base URL (default `https://api.openai.com/v1`)
 */
export function realtimeURL(baseURL: string | undefined): string {
  const base = (baseURL ?? 'https://api.openai.com/v1').replace(/\/+$/, '').replace(/^http/, 'ws');
  return `${base}/realtime?intent=transcription`;
}

/** An async queue: pushed items come out of the iterator in order; `end` and `fail` finish it. */
class Queue<T> implements AsyncIterable<T> {
  #items: T[] = [];
  #waiting: (() => void) | undefined;
  #done = false;
  #error: unknown;

  push(item: T): void {
    this.#items.push(item);
    this.#wake();
  }

  end(): void {
    this.#done = true;
    this.#wake();
  }

  fail(error: unknown): void {
    if (!this.#done) {
      this.#error = error;
      this.#done = true;
    }
    this.#wake();
  }

  #wake(): void {
    const waiting = this.#waiting;
    this.#waiting = undefined;
    waiting?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    while (true) {
      const item = this.#items.shift();
      if (item !== undefined) {
        yield item;
        continue;
      }
      if (this.#done) {
        if (this.#error !== undefined) {
          throw this.#error;
        }
        return;
      }
      await new Promise<void>((resolve) => { this.#waiting = resolve; });
    }
  }
}

/** A server event, as far as it is read here. */
interface ServerEvent {
  type: string;
  item_id?: string;
  delta?: string;
  transcript?: string;
  usage?: OpenAI.Audio.Transcription.Tokens | OpenAI.Audio.Transcription.Duration;
  error?: { type?: string; code?: string; message?: string };
}

/** The error codes that end nothing: a commit after the server had already committed every byte. */
const HARMLESS = new Set(['input_audio_buffer_commit_empty']);

/**
 * Transcribe audio while it is recorded, over a Realtime transcription session.
 *
 * @returns The text as it is heard: `delta` chunks, a `segment` and `usage` per stretch of speech, and one last chunk
 *   of the whole `text`
 */
export async function* realtimeTranscribe(options: RealtimeTranscription): AsyncIterable<TranscriptionChunk> {
  const { provider, signal } = options;
  if (signal?.aborted) {
    throw new Error('Request aborted');
  }
  const out = new Queue<TranscriptionChunk>();
  const socket = options.connect(options.url, options.headers);
  // stretches of speech by item id, in the order they were committed
  const order: string[] = [];
  const texts = new Map<string, string>();
  const pending = new Set<string>();
  let audioDone = false;
  let closed = false;
  // bytes appended since the last commit the client or the server made
  let uncommitted = 0;
  // the client committed the last audio and the server hasn't said so yet
  let awaitingCommit = false;

  const finishIfDone = () => {
    if (audioDone && !awaitingCommit && pending.size === 0 && !closed) {
      closed = true;
      const text = order.map((id) => texts.get(id) ?? '').filter((part) => part !== '').join(' ');
      out.push({ text, model: { id: options.model } });
      out.end();
      socket.close(1000, 'done');
    }
  };
  const fail = (error: Error) => {
    if (!closed) {
      closed = true;
      out.fail(error);
      socket.close(1000, 'failed');
    }
  };
  const abort = () => fail(new Error('Request aborted'));
  signal?.addEventListener('abort', abort, { once: true });

  const send = (event: Record<string, unknown>) => {
    if (!closed) {
      socket.send(JSON.stringify(event));
    }
  };

  const opened = new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = (event) => {
      const message = (event as { message?: string })?.message;
      const error = new ProviderError(provider, `Live transcription connection failed${message ? `: ${message}` : ''}`);
      reject(error);
      fail(error);
    };
  });
  socket.onclose = (event) => {
    if (!closed) {
      fail(new ProviderError(provider, `Live transcription ended early (${event.code ?? '?'}${event.reason ? `: ${event.reason}` : ''})`));
    }
  };
  socket.onmessage = (message) => {
    let event: ServerEvent;
    try {
      event = JSON.parse(typeof message.data === 'string' ? message.data : String(message.data)) as ServerEvent;
    } catch {
      return;
    }
    switch (event.type) {
      case 'input_audio_buffer.committed':
        if (event.item_id && !texts.has(event.item_id)) {
          order.push(event.item_id);
          texts.set(event.item_id, '');
          pending.add(event.item_id);
        }
        uncommitted = 0;
        awaitingCommit = false;
        finishIfDone();
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (event.delta) {
          out.push({ delta: event.delta });
        }
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        const id = event.item_id ?? '';
        const text = (event.transcript ?? '').trim();
        texts.set(id, text);
        if (!order.includes(id)) {
          order.push(id);
        }
        pending.delete(id);
        const segment: TranscriptionSegment = { id, start: 0, end: 0, text };
        const usage: Usage | undefined = event.usage && transcriptionUsage(event.usage);
        out.push({ segment, ...(usage ? { usage } : {}) });
        finishIfDone();
        break;
      }
      case 'conversation.item.input_audio_transcription.failed':
        fail(new ProviderError(provider, `Live transcription failed: ${event.error?.message ?? 'no reason given'}`));
        break;
      case 'error':
        if (event.error?.code && HARMLESS.has(event.error.code)) {
          awaitingCommit = false;
          finishIfDone();
          break;
        }
        fail(new ProviderError(provider, `Live transcription error: ${event.error?.message ?? event.error?.code ?? 'unknown'}`));
        break;
    }
  };

  // The audio goes as it is recorded; a failure here ends the output too
  const pump = (async () => {
    await opened;
    send({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
            transcription: {
              model: options.model,
              ...(options.language ? { language: options.language } : {}),
              ...(options.prompt ? { prompt: options.prompt } : {}),
            },
            turn_detection: options.turns === 'vad' ? { type: 'server_vad', silence_duration_ms: 500 } : null,
          },
        },
        ...options.session,
      },
    });
    for await (const chunk of resamplePcm16(options.audio, options.sampleRate, REALTIME_SAMPLE_RATE)) {
      if (closed) {
        return;
      }
      if (chunk.byteLength > 0) {
        uncommitted += chunk.byteLength;
        send({ type: 'input_audio_buffer.append', audio: Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('base64') });
      }
    }
    audioDone = true;
    if (uncommitted > 0) {
      awaitingCommit = true;
      send({ type: 'input_audio_buffer.commit' });
    } else {
      finishIfDone();
    }
  })();
  pump.catch((error: unknown) => fail(error instanceof Error ? error : new Error(String(error))));

  try {
    yield* out;
  } finally {
    signal?.removeEventListener('abort', abort);
    if (!closed) {
      closed = true;
      socket.close(1000, 'stopped');
    }
  }
}
