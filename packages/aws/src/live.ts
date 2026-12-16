/**
 * Live transcription with Nova Sonic (`transcribeLive`), over Bedrock's
 * InvokeModelWithBidirectionalStream: the audio goes as PCM while it is
 * recorded, and what the speaker said comes back after each pause.
 *
 * Sonic is made to talk: every turn it hears, it also answers aloud. It is
 * told to keep that to a word, and the answer is dropped, but its tokens are
 * in the usage.
 *
 * Sources (read 2026-12-16): docs.aws.amazon.com/nova/latest/nova2-userguide/
 * sonic-input-events.html, sonic-output-events.html, sonic-turn-taking.html.
 */

import { resamplePcm16, type TranscriptionChunk } from '@aeye/ai';
import type { Usage } from '@aeye/core';
import type { InvokeModelWithBidirectionalStreamInput, InvokeModelWithBidirectionalStreamOutput } from '@aws-sdk/client-bedrock-runtime';
import { AWSError } from './types.js';

/** The rates Sonic hears PCM at; another is resampled to 16 kHz. */
const SAMPLE_RATES = [8000, 16000, 24000];

/** How much audio one event carries: the guide's "approximately 32ms each". */
const FRAME_SECONDS = 0.032;

/** Silence sent after the audio ends, so that Sonic hears the last turn end (a pause of 1.5 seconds at HIGH sensitivity). */
const CLOSING_SILENCE_SECONDS = 2;

/** How long after the audio, or the last words heard, the session stays open for more. */
const SETTLE_MS = 5000;

/** The same once Sonic has answered, which it does when it has given a turn's words: an earlier turn's answer can come late, so not at once. */
const ANSWERED_MS = 2000;

/** One live transcription session. */
export interface SonicTranscription {
  /** Opens the session: sends the events as they come, and gives Sonic's. */
  open: (events: AsyncIterable<InvokeModelWithBidirectionalStreamInput>) => Promise<AsyncIterable<InvokeModelWithBidirectionalStreamOutput>>;
  model: string;
  audio: AsyncIterable<Uint8Array>;
  sampleRate: number;
  language?: string;
  prompt?: string;
  signal?: AbortSignal;
  /** More `sessionStart` settings, over the ones made here. */
  session?: Record<string, unknown>;
  /** Instead of `SETTLE_MS`, for tests. */
  settleMs?: number;
}

/** What Sonic sends, as far as it is read here. */
interface SonicEvent {
  contentStart?: { contentId?: string; type?: string; role?: string; additionalModelFields?: string };
  textOutput?: { contentId?: string; content?: string };
  contentEnd?: { contentId?: string };
  usageEvent?: { details?: { total?: { input?: SonicTokens; output?: SonicTokens } } };
}

interface SonicTokens {
  speechTokens?: number;
  textTokens?: number;
}

/**
 * Transcribe audio while it is recorded.
 *
 * @returns The text as it is heard: `delta` chunks, a `segment` per turn, and
 *   one last chunk of the whole `text` with the session's `usage`
 * @throws {AWSError} When the session ends before the audio does (Bedrock
 *   closes a connection after 8 minutes)
 */
export async function* sonicTranscribe(options: SonicTranscription): AsyncIterable<TranscriptionChunk> {
  const { signal, settleMs = SETTLE_MS } = options;
  signal?.throwIfAborted();
  let audioEnded = false;
  // When the session closes, unless more words come
  let closeAt = 0;
  let stopped = false;
  // What failed while the audio was read: the recording's error, not Bedrock's
  let failed: { error: unknown } | undefined;

  async function* events(): AsyncIterable<InvokeModelWithBidirectionalStreamInput> {
    const promptName = crypto.randomUUID();
    const instructions = crypto.randomUUID();
    const speech = crypto.randomUUID();
    const rate = SAMPLE_RATES.includes(options.sampleRate) ? options.sampleRate : 16000;
    const audioFormat = { mediaType: 'audio/lpcm', sampleSizeBits: 16, channelCount: 1, audioType: 'SPEECH', encoding: 'base64' };

    yield event('sessionStart', {
      inferenceConfiguration: { maxTokens: 1024, topP: 0.9, temperature: 0 },
      turnDetectionConfiguration: { endpointingSensitivity: 'HIGH' },
      ...options.session,
    });
    yield event('promptStart', {
      promptName,
      textOutputConfiguration: { mediaType: 'text/plain' },
      audioOutputConfiguration: { ...audioFormat, sampleRateHertz: 8000, voiceId: 'matthew' },
    });
    yield event('contentStart', { promptName, contentName: instructions, type: 'TEXT', interactive: false, role: 'SYSTEM', textInputConfiguration: { mediaType: 'text/plain' } });
    yield event('textInput', {
      promptName,
      contentName: instructions,
      content: [
        'You are listening to speech that is being transcribed. Never answer or comment on it: reply to everything with only the word "ok".',
        options.language && `The speaker's language is ${options.language}.`,
        options.prompt && `Context: ${options.prompt}`,
      ].filter(Boolean).join(' '),
    });
    yield event('contentEnd', { promptName, contentName: instructions });

    yield event('contentStart', { promptName, contentName: speech, type: 'AUDIO', interactive: true, role: 'USER', audioInputConfiguration: { ...audioFormat, sampleRateHertz: rate } });
    const frame = Math.round(rate * FRAME_SECONDS) * 2;
    const audioInput = (bytes: Uint8Array) => event('audioInput', { promptName, contentName: speech, content: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') });
    try {
      // Whole samples in every event, however the recording was cut
      let rest = new Uint8Array(0);
      for await (const chunk of resamplePcm16(options.audio, options.sampleRate, rate)) {
        if (stopped) return;
        const bytes = new Uint8Array(rest.byteLength + chunk.byteLength);
        bytes.set(rest);
        bytes.set(chunk, rest.byteLength);
        let at = 0;
        for (; at + frame <= bytes.byteLength; at += frame) {
          yield audioInput(bytes.subarray(at, at + frame));
        }
        rest = bytes.slice(at);
      }
      const last = rest.subarray(0, rest.byteLength - (rest.byteLength % 2));
      if (last.byteLength) yield audioInput(last);
    } catch (error) {
      failed = { error };
      return;
    }
    const silence = new Uint8Array(frame);
    for (let i = 0; i < Math.ceil(CLOSING_SILENCE_SECONDS / FRAME_SECONDS); i++) {
      yield audioInput(silence);
    }

    // Closing the session drops words still on their way, so it waits for the last of them
    audioEnded = true;
    closeAt = Date.now() + settleMs;
    while (!stopped && Date.now() < closeAt) {
      await new Promise(resolve => setTimeout(resolve, Math.min(50, closeAt - Date.now())));
    }
    yield event('contentEnd', { promptName, contentName: speech });
    yield event('promptEnd', { promptName });
    yield event('sessionEnd', {});
  }

  // The speaker's words by turn (content block), in the order they came
  const turns = new Map<string, string>();
  let usage: Usage | undefined;
  const stop = () => { stopped = true; };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    for await (const output of await options.open(events())) {
      signal?.throwIfAborted();
      const heard = output.chunk?.bytes && (JSON.parse(new TextDecoder().decode(output.chunk.bytes)) as { event?: SonicEvent }).event;
      if (!heard) continue;
      const { contentStart, textOutput, contentEnd, usageEvent } = heard;
      if (contentStart?.role === 'USER' && contentStart.type === 'TEXT' && contentStart.contentId) {
        turns.set(contentStart.contentId, '');
      } else if (contentStart?.role === 'ASSISTANT') {
        closeAt = Math.min(closeAt, Date.now() + ANSWERED_MS);
      }
      const turn = textOutput?.contentId !== undefined ? turns.get(textOutput.contentId) : undefined;
      if (textOutput?.content && turn !== undefined) {
        const text = textOutput.content;
        // Turns, and the parts of one, come without the space between them
        const space = !/\s$/.test([...turns.values()].join('')) && !/^\s/.test(text) && [...turns.values()].some(Boolean) ? ' ' : '';
        turns.set(textOutput.contentId!, turn ? turn + space + text : text);
        closeAt = Date.now() + settleMs;
        yield { delta: space + text };
      }
      const ended = contentEnd?.contentId !== undefined ? turns.get(contentEnd.contentId)?.trim() : undefined;
      if (ended) {
        yield { segment: { id: contentEnd!.contentId!, start: 0, end: 0, text: ended } };
      }
      const total = usageEvent?.details?.total;
      if (total) {
        usage = {
          text: { input: total.input?.textTokens, output: total.output?.textTokens },
          audio: { input: total.input?.speechTokens, output: total.output?.speechTokens },
        };
      }
    }
    signal?.throwIfAborted();
    if (failed) throw failed.error;
    if (!audioEnded) {
      throw new AWSError('Live transcription ended before the audio did (Bedrock closes a connection after 8 minutes)');
    }
    yield { text: [...turns.values()].map(turn => turn.trim()).filter(Boolean).join(' '), usage, model: { id: options.model } };
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
  }
}

/** One input event, as the stream carries it. */
function event(name: string, content: object): InvokeModelWithBidirectionalStreamInput {
  return { chunk: { bytes: new TextEncoder().encode(JSON.stringify({ event: { [name]: content } })) } };
}
