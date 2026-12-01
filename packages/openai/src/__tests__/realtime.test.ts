/**
 * Live transcription over the Realtime API (`transcribeLive`, `realtime.ts`), against a fake WebSocket that answers as
 * OpenAI's transcription sessions do (events measured live 2026-11-30).
 */

import type { ModelInfo } from '@aeye/ai';
import { OpenAIProvider } from '../openai.js';
import { realtimeTranscribe, realtimeURL, type RealtimeConnect, type RealtimeSocket } from '../realtime.js';

/** A fake socket: records what was sent; `server` answers each client event. */
class FakeSocket implements RealtimeSocket {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  sent: Array<Record<string, any>> = [];
  closed: string | undefined;

  constructor(readonly url: string, readonly headers: Record<string, string>, readonly server: (event: Record<string, any>, socket: FakeSocket) => void) {
    setTimeout(() => this.onopen?.({}), 0);
  }

  send(data: string): void {
    const event = JSON.parse(data);
    this.sent.push(event);
    this.server(event, this);
  }

  emit(event: Record<string, unknown>): void {
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(event) }), 0);
  }

  close(_code?: number, reason?: string): void {
    this.closed = reason;
  }
}

/** A server that transcribes each commit as "heard N" (N: the commit's number), streaming it in two deltas. */
function committingServer(usage: Record<string, unknown> = { type: 'duration', seconds: 2 }) {
  let commits = 0;
  return (event: Record<string, any>, socket: FakeSocket) => {
    if (event.type !== 'input_audio_buffer.commit') return;
    const id = `item_${++commits}`;
    socket.emit({ type: 'input_audio_buffer.committed', item_id: id });
    socket.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: 'heard ' });
    socket.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: String(commits) });
    socket.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: ` heard ${commits} `, usage });
  };
}

function connectTo(server: (event: Record<string, any>, socket: FakeSocket) => void) {
  const sockets: FakeSocket[] = [];
  const connect: RealtimeConnect = (url, headers) => {
    const socket = new FakeSocket(url, headers, server);
    sockets.push(socket);
    return socket;
  };
  return { connect, sockets };
}

async function* audio(...sizes: number[]): AsyncIterable<Uint8Array> {
  for (const size of sizes) yield new Uint8Array(size);
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

const base = { provider: 'openai', url: 'wss://x/realtime', headers: {}, model: 'gpt-live-transcribe', sampleRate: 24000 };

describe('realtimeURL', () => {
  it('turns the REST base into the transcription session URL', () => {
    expect(realtimeURL(undefined)).toBe('wss://api.openai.com/v1/realtime?intent=transcription');
    expect(realtimeURL('http://localhost:9/v1/')).toBe('ws://localhost:9/v1/realtime?intent=transcription');
  });
});

describe('realtimeTranscribe', () => {
  it('configures the session, streams the audio and commits it when the client ends the turn', async () => {
    const { connect, sockets } = connectTo(committingServer());
    const chunks = await collect(realtimeTranscribe({ ...base, audio: audio(4, 6), language: 'en', prompt: 'Saturday', turns: 'client', connect }));
    const sent = sockets[0].sent;
    expect(sent[0]).toEqual({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: { model: 'gpt-live-transcribe', language: 'en', prompt: 'Saturday' }, turn_detection: null } },
      },
    });
    expect(sent.slice(1).map((e) => e.type)).toEqual(['input_audio_buffer.append', 'input_audio_buffer.append', 'input_audio_buffer.commit']);
    expect(Buffer.from(sent[1].audio, 'base64').byteLength).toBe(4);
    expect(chunks.filter((c) => c.delta).map((c) => c.delta)).toEqual(['heard ', '1']);
    expect(chunks.find((c) => c.segment)?.segment).toEqual({ id: 'item_1', start: 0, end: 0, text: 'heard 1' });
    expect(chunks.find((c) => c.usage)?.usage).toEqual({ audio: { seconds: 2 } });
    expect(chunks.at(-1)).toEqual({ text: 'heard 1', model: { id: 'gpt-live-transcribe' } });
    expect(sockets[0].closed).toBe('done');
  });

  it('asks for server VAD, resamples, and joins every stretch of speech in commit order', async () => {
    const server = committingServer({ type: 'tokens', input_tokens: 5, output_tokens: 3, input_token_details: { audio_tokens: 5 } });
    let appended = 0;
    const { connect, sockets } = connectTo((event, socket) => {
      // the server hears a pause after the first append and commits by itself
      if (event.type === 'input_audio_buffer.append' && ++appended === 1) server({ type: 'input_audio_buffer.commit' }, socket);
      server(event, socket);
    });
    const slow = (async function* () {
      yield new Uint8Array(16);
      await new Promise((resolve) => setTimeout(resolve, 20));
      yield new Uint8Array(16);
    })();
    const chunks = await collect(realtimeTranscribe({ ...base, sampleRate: 16000, audio: slow, turns: 'vad', connect }));
    expect(sockets[0].sent[0].session.audio.input.turn_detection).toEqual({ type: 'server_vad', silence_duration_ms: 500 });
    // 8 samples at 16 kHz are 12 at 24 kHz (less the last, which waits for a next sample)
    expect(Buffer.from(sockets[0].sent[1].audio, 'base64').byteLength).toBeGreaterThan(16);
    expect(chunks.at(-1)?.text).toBe('heard 1 heard 2');
    expect(chunks.filter((c) => c.usage)).toHaveLength(2);
  });

  it('ends without a commit when the server already committed everything', async () => {
    const { connect, sockets } = connectTo((event, socket) => {
      if (event.type === 'input_audio_buffer.append') committingServer()({ type: 'input_audio_buffer.commit' }, socket);
    });
    const stream = (async function* () {
      yield new Uint8Array(4);
      await new Promise((resolve) => setTimeout(resolve, 20));
    })();
    const chunks = await collect(realtimeTranscribe({ ...base, audio: stream, turns: 'vad', connect }));
    expect(sockets[0].sent.map((e) => e.type)).not.toContain('input_audio_buffer.commit');
    expect(chunks.at(-1)?.text).toBe('heard 1');
  });

  it('ends at once with no audio, and shrugs off an empty commit', async () => {
    const { connect } = connectTo(() => undefined);
    expect(await collect(realtimeTranscribe({ ...base, audio: audio(), turns: 'client', connect }))).toEqual([{ text: '', model: { id: 'gpt-live-transcribe' } }]);
    const empty = connectTo((event, socket) => {
      if (event.type === 'input_audio_buffer.commit') socket.emit({ type: 'error', error: { code: 'input_audio_buffer_commit_empty', message: 'empty' } });
    });
    expect((await collect(realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect: empty.connect }))).at(-1)?.text).toBe('');
  });

  it('fails on an error event, a failed transcription, an early close or a failed connection', async () => {
    const erroring = connectTo((event, socket) => {
      if (event.type === 'session.update') socket.emit({ type: 'error', error: { message: 'bad model' } });
    });
    await expect(collect(realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect: erroring.connect }))).rejects.toThrow('bad model');

    const failing = connectTo((event, socket) => {
      if (event.type === 'input_audio_buffer.commit') {
        socket.emit({ type: 'input_audio_buffer.committed', item_id: 'a' });
        socket.emit({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'a', error: { message: 'no speech' } });
      }
    });
    await expect(collect(realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect: failing.connect }))).rejects.toThrow('no speech');

    const closing = connectTo((event, socket) => {
      if (event.type === 'input_audio_buffer.commit') setTimeout(() => socket.onclose?.({ code: 1011, reason: 'boom' }), 0);
    });
    await expect(collect(realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect: closing.connect }))).rejects.toThrow('ended early (1011: boom)');

    const refused: RealtimeConnect = () => {
      const socket = new FakeSocket('', {}, () => undefined);
      socket.onopen = null;
      setTimeout(() => socket.onerror?.({ message: 'refused' }), 0);
      // the fake opens on a timer: make it never open
      Object.defineProperty(socket, 'onopen', { set: () => undefined, get: () => null });
      return socket;
    };
    await expect(collect(realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect: refused }))).rejects.toThrow('connection failed: refused');
  });

  it('stops when aborted, before or while it runs', async () => {
    const before = new AbortController();
    before.abort();
    const { connect } = connectTo(() => undefined);
    await expect(collect(realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect, signal: before.signal }))).rejects.toThrow('aborted');

    const during = new AbortController();
    const hanging = connectTo(() => undefined);
    const run = collect(realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect: hanging.connect, signal: during.signal }));
    setTimeout(() => during.abort(), 20);
    await expect(run).rejects.toThrow('aborted');
    expect(hanging.sockets[0].closed).toBe('failed');
  });

  it('ignores messages it cannot read and closes when its reader stops early', async () => {
    const { connect, sockets } = connectTo((event, socket) => {
      if (event.type === 'input_audio_buffer.append') {
        setTimeout(() => socket.onmessage?.({ data: 'not json' }), 0);
        socket.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: 'hi' });
      }
    });
    for await (const chunk of realtimeTranscribe({ ...base, audio: audio(2), turns: 'client', connect })) {
      expect(chunk.delta).toBe('hi');
      break;
    }
    expect(sockets[0].closed).toBe('stopped');
  });
});

describe('OpenAIProvider.transcribeLive', () => {
  it('opens the session with the account headers and the model data says how turns end', async () => {
    const { connect, sockets } = connectTo(committingServer());
    const provider = new OpenAIProvider({ apiKey: 'sk-test', organization: 'org', project: 'proj', baseURL: 'https://example.test/v1', connectWebSocket: connect });
    const model: ModelInfo = {
      id: 'gpt-live-transcribe', provider: 'openai', name: 'GPT Live Transcribe', capabilities: new Set(['hearing']), tier: 'flagship', contextWindow: 0,
      pricing: {}, supportedParameters: new Set(['transcribeLive']), providerOptions: { openai: { liveTurns: 'client' } },
    };
    const chunks = await collect(provider.transcribeLive!({ audio: { chunks: audio(4), sampleRate: 24000 }, extra: { session: { include: ['logprobs'] } } }, { metadata: { model } } as any));
    expect(sockets[0].url).toBe('wss://example.test/v1/realtime?intent=transcription');
    expect(sockets[0].headers).toEqual({ Authorization: 'Bearer sk-test', 'OpenAI-Organization': 'org', 'OpenAI-Project': 'proj' });
    expect(sockets[0].sent[0].session.audio.input.turn_detection).toBeNull();
    expect(sockets[0].sent[0].session.include).toEqual(['logprobs']);
    expect(chunks.at(-1)?.text).toBe('heard 1');
  });

  it('refuses a call that requires zero data retention without the account arrangement', async () => {
    const { connect, sockets } = connectTo(committingServer());
    const provider = new OpenAIProvider({ apiKey: 'sk-test', connectWebSocket: connect, privacy: { requireZDR: true } });
    await expect(collect(provider.transcribeLive!({ model: 'gpt-4o-transcribe', audio: { chunks: audio(4), sampleRate: 24000 } }, {} as any))).rejects.toThrow('Zero data retention');
    expect(sockets).toHaveLength(0);
  });
});
