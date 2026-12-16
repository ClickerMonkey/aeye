/**
 * Live transcription with Nova Sonic, against a fake session.
 */

import { AI, type TranscriptionChunk } from '@aeye/ai';
import { BedrockRuntimeClient, ConverseStreamCommand, InvokeModelWithBidirectionalStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { AWSBedrockProvider } from '../aws.js';
import { type SonicTranscription, sonicTranscribe } from '../live.js';
import { awsModels } from '../../../models/src/models/aws.js';

const config = { region: 'us-east-1', credentials: { accessKeyId: 'a', secretAccessKey: 'b' } };
type Event = Record<string, any>;
const out = (name: string, content: object) => ({ chunk: { bytes: new TextEncoder().encode(JSON.stringify({ event: { [name]: content } })) } });

/** What Sonic sends for one turn: the speaker's words (in parts), then its own answer. */
const turn = (id: string, ...parts: string[]) => [
  out('contentStart', { contentId: id, type: 'TEXT', role: 'USER', additionalModelFields: '{"generationStage":"FINAL"}' }),
  ...parts.map(content => out('textOutput', { contentId: id, content })),
  out('contentEnd', { contentId: id, type: 'TEXT', stopReason: 'END_TURN' }),
  out('contentStart', { contentId: `${id}-answer`, type: 'TEXT', role: 'ASSISTANT', additionalModelFields: '{"generationStage":"SPECULATIVE"}' }),
  out('textOutput', { contentId: `${id}-answer`, content: 'ok' }),
  out('contentEnd', { contentId: `${id}-answer`, type: 'TEXT', stopReason: 'PARTIAL_TURN' }),
];
const usageOf = (speech: number) => out('usageEvent', { details: { total: { input: { speechTokens: speech, textTokens: 30 }, output: { speechTokens: 9, textTokens: 4 } } } });

/** A session: keeps what it is sent, and answers some of it. Like Bedrock, it ends with `sessionEnd`. */
function session(answer: (event: Event, sent: Event[]) => object[] | undefined, end = (event: Event) => !!event.sessionEnd) {
  const sent: Event[] = [];
  const open: SonicTranscription['open'] = async (events) => (async function* () {
    for await (const { chunk } of events) {
      const { event } = JSON.parse(new TextDecoder().decode(chunk!.bytes)) as { event: Event };
      sent.push(event);
      yield* (answer(event, sent) ?? []) as never[];
      if (end(event)) return;
    }
  })();
  return { sent, open };
}

/** Whether this is the first silence: the speaker has stopped. */
const silent = (event: Event) => !!event.audioInput && Buffer.from(event.audioInput.content, 'base64').every(byte => byte === 0);
async function* pcm(chunks: number, size = 3200) { for (let i = 0; i < chunks; i++) yield new Uint8Array(size).fill(i + 1); }
const all = async (chunks: AsyncIterable<TranscriptionChunk>) => { const got: TranscriptionChunk[] = []; for await (const chunk of chunks) got.push(chunk); return got; };

/** Answers the first silence, once, with these events. */
function atSilence(...events: object[]) {
  let done = false;
  return (event: Event) => !done && silent(event) ? (done = true, events) : undefined;
}

describe('sonicTranscribe', () => {
  const base = { model: 'amazon.nova-2-sonic-v1:0', sampleRate: 16000, settleMs: 20 };

  it('streams the audio in and the speaker\'s words out', async () => {
    let frames = 0;
    const last = atSilence(...turn('b', 'How are you?'), usageOf(120));
    const { sent, open } = session(event => event.audioInput && ++frames === 5 ? [...turn('a', 'Hello', 'there.'), usageOf(50)] : last(event));
    const got = await all(sonicTranscribe({ ...base, open, audio: pcm(3), language: 'en', prompt: 'Names: Ann' }));

    expect(got.flatMap(chunk => chunk.delta ?? [])).toEqual(['Hello', ' there.', ' How are you?']);
    expect(got.flatMap(chunk => chunk.segment?.text ?? [])).toEqual(['Hello there.', 'How are you?']);
    expect(got.at(-1)).toEqual({ text: 'Hello there. How are you?', model: { id: base.model }, usage: { text: { input: 30, output: 4 }, audio: { input: 120, output: 9 } } });

    expect(sent.map(event => Object.keys(event)[0]).filter((name, i, names) => name !== names[i - 1])).toEqual([
      'sessionStart', 'promptStart', 'contentStart', 'textInput', 'contentEnd', 'contentStart', 'audioInput', 'contentEnd', 'promptEnd', 'sessionEnd',
    ]);
    const [instructions, speech] = sent.filter(event => event.contentStart).map(event => event.contentStart);
    expect(instructions).toMatchObject({ type: 'TEXT', role: 'SYSTEM', interactive: false });
    expect(sent.find(event => event.textInput)!.textInput.content).toContain('The speaker\'s language is en. Context: Names: Ann');
    expect(speech).toMatchObject({ type: 'AUDIO', role: 'USER', audioInputConfiguration: { mediaType: 'audio/lpcm', sampleRateHertz: 16000 } });
    // Every byte of the recording, in order, then silence
    const audio = Buffer.concat(sent.filter(event => event.audioInput).map(event => Buffer.from(event.audioInput.content, 'base64')));
    expect(audio.subarray(0, 9600).equals(Buffer.concat([1, 2, 3].map(n => Buffer.alloc(3200, n))))).toBe(true);
    expect(audio.length).toBeGreaterThanOrEqual(9600 + 2 * 32000);
    expect(new Set(sent.filter(event => event.audioInput).map(event => event.audioInput.contentName))).toEqual(new Set([speech.contentName]));
  });

  it('keeps samples whole, and resamples a rate Sonic doesn\'t hear', async () => {
    const odd = session(() => undefined);
    await all(sonicTranscribe({ ...base, open: odd.open, audio: pcm(5, 333) }));
    const bytes = odd.sent.filter(event => event.audioInput && !silent(event)).map(event => Buffer.from(event.audioInput.content, 'base64').length);
    expect(bytes.every(length => length % 2 === 0)).toBe(true);
    expect(bytes.reduce((a, b) => a + b)).toBe(1664);

    const cd = session(() => undefined);
    await all(sonicTranscribe({ ...base, open: cd.open, sampleRate: 44100, audio: pcm(10, 8820) }));
    expect(cd.sent.filter(event => event.contentStart)[1].contentStart.audioInputConfiguration.sampleRateHertz).toBe(16000);
  });

  it('waits for the last words before it closes', async () => {
    // Words that come a while after the audio has ended, then no answer
    const sent: string[] = [];
    const open: SonicTranscription['open'] = async (events) => (async function* () {
      const reading = (async () => { for await (const { chunk } of events) sent.push(Object.keys(JSON.parse(new TextDecoder().decode(chunk!.bytes)).event)[0]); })();
      await new Promise(resolve => setTimeout(resolve, 60));
      expect(sent).not.toContain('sessionEnd');
      yield* turn('a', 'Late words.').slice(0, 3) as never[];
      await reading;
    })();
    const got = await all(sonicTranscribe({ ...base, settleMs: 150, open, audio: pcm(1) }));
    expect(got.at(-1)!.text).toBe('Late words.');
    expect(sent.at(-1)).toBe('sessionEnd');
  });

  it('fails when the session ends first, or the recording does badly', async () => {
    const cut = session(event => event.audioInput && turn('a', 'Hello'), event => !!event.audioInput);
    await expect(all(sonicTranscribe({ ...base, open: cut.open, audio: pcm(3) }))).rejects.toThrow('before the audio did');
    async function* broken() { yield new Uint8Array(3200); throw new Error('microphone unplugged'); }
    await expect(all(sonicTranscribe({ ...base, open: session(() => undefined).open, audio: broken() }))).rejects.toThrow('microphone unplugged');
  });

  it('stops when asked to', async () => {
    const stop = new AbortController();
    const { sent, open } = session(event => { if (event.audioInput) stop.abort(); return event.audioInput ? turn('a', 'Hello') : undefined; });
    async function* endless() { for (;;) { yield new Uint8Array(1024).fill(1); await new Promise(resolve => setImmediate(resolve)); } }
    await expect(all(sonicTranscribe({ ...base, open, audio: endless(), signal: stop.signal }))).rejects.toThrow(/abort/i);
    expect(sent.length).toBeLessThan(20);
  });
});

describe('ai.transcribe.live', () => {
  afterEach(() => jest.restoreAllMocks());
  const SONIC = 'amazon.nova-2-sonic-v1:0';
  const live = { chunks: pcm(2), sampleRate: 16000 };

  /** Bedrock: Sonic's session, and Converse for the models that take recordings. */
  function bedrock() {
    const { sent, open } = session(atSilence(...turn('a', 'Hello there.'), usageOf(1_000_000)));
    const models: string[] = [];
    jest.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation((async (command: InvokeModelWithBidirectionalStreamCommand | ConverseStreamCommand) => {
      models.push(command.input.modelId!);
      if (command instanceof InvokeModelWithBidirectionalStreamCommand) return { body: await open(command.input.body as never) };
      return { stream: (async function* () { yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'A clip.' } } }; yield { messageStop: { stopReason: 'end_turn' } }; })() };
    }) as never);
    return { sent, models };
  }
  const ai = (extra: object = {}, models = awsModels) => AI.with().providers({ aws: new AWSBedrockProvider({ ...config, ...extra }) }).create({ models });

  it('picks Sonic for live audio and Voxtral for a recording, by their data', async () => {
    const { models } = bedrock();
    const used: Array<number | undefined> = [];
    const hub = ai({ privacy: { requireZDR: true, zdrAccount: true } }).withHooks({ afterRequest: (_ctx, _request, _response, _complete, _selected, _usage, cost) => { used.push(cost); } });
    const got = await all(hub.transcribe.live.stream({ audio: live }));
    expect(models.at(-1)).toContain('sonic');
    expect(got.flatMap(chunk => chunk.delta ?? []).join('')).toBe('Hello there.');
    // A million speech tokens in, at the price in the data
    expect(used[0]).toBeGreaterThan(3);
    expect(used[0]).toBeLessThan(3.01);

    await hub.transcribe.stream({ audio: Buffer.from('RIFF\0\0\0\0WAVE') }).next();
    expect(models.at(-1)).toContain('voxtral');
  }, 20_000);

  it('gives the whole text too, and sends Voxtral a clip', async () => {
    bedrock();
    expect((await ai().transcribe.live.get({ audio: { chunks: pcm(2), sampleRate: 16000 }, model: SONIC })).text).toBe('Hello there.');
    expect((await ai().transcribe.live.get({ audio: { chunks: pcm(2), sampleRate: 16000 }, model: 'mistral.voxtral-mini-3b-2507' })).text).toBe('A clip.');
  }, 20_000);

  it('refuses before connecting what can\'t work', async () => {
    const { models } = bedrock();
    const run = (extra: object) => all(new AWSBedrockProvider({ ...config, ...extra }).transcribeLive!({ audio: live, model: SONIC }, {} as never));
    await expect(run({ apiKey: 'key' })).rejects.toThrow('no API key');
    await expect(run({ privacy: { requireZDR: true } })).rejects.toThrow('zdrAccount');
    expect(models).toEqual([]);
  });
});
