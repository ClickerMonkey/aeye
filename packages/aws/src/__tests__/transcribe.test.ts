/**
 * Transcription on Bedrock: a chat call to a model that hears, with the
 * runtime client mocked.
 */

import { AI, type AIContextAny, type TranscriptionChunk, type TranscriptionRequest } from '@aeye/ai';
import { BedrockRuntimeClient, ConverseCommand, ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { AWSBedrockProvider } from '../aws.js';
import { awsModels } from '../../../models/src/models/aws.js';

const VOXTRAL = 'mistral.voxtral-mini-3b-2507';
const config = { region: 'us-east-1', credentials: { accessKeyId: 'a', secretAccessKey: 'b' } };
const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };
const WAV = Buffer.from('RIFF\0\0\0\0WAVEfmt ');
const data = (id: string) => awsModels.find(m => m.id === id)!;
/** This many 100ms chunks of 16 kHz PCM. */
async function* pcm(chunks: number) { for (let i = 0; i < chunks; i++) yield new Uint8Array(3200).fill(i + 1); }
const usage = { inputTokens: 375, outputTokens: 4, totalTokens: 379 };

/** Answer every call with this text, and keep what was sent. */
function answering(text: string, stopReason = 'end_turn') {
  return jest.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation((async (command: object) => command instanceof ConverseStreamCommand
    ? {
        stream: (async function* () {
          for (const word of text.split(/(?<= )/)) yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: word } } };
          yield { messageStop: { stopReason } };
          yield { metadata: { usage } };
        })(),
      }
    : { output: { message: { role: 'assistant', content: [{ text }] } }, stopReason, usage }) as never);
}
const sentBy = (send: jest.SpyInstance) => (send.mock.calls[0][0] as ConverseCommand).input;

afterEach(() => jest.restoreAllMocks());

describe('transcribe', () => {
  const provider = new AWSBedrockProvider(config);

  it('asks a model that hears for the words, and says what it used', async () => {
    const send = answering(' Hello there. ');
    const heard = await provider.transcribe!({ audio: WAV, model: VOXTRAL, language: 'en', prompt: 'Names: Ann' }, ctx);

    expect(heard).toMatchObject({ text: 'Hello there.', model: VOXTRAL, usage: { text: { input: 375, output: 4 } } });
    const sent = sentBy(send);
    expect(sent.modelId).toBe(VOXTRAL);
    expect(sent.system).toBeUndefined();
    expect(sent.inferenceConfig?.temperature).toBe(0);
    expect(sent.messages).toEqual([{ role: 'user', content: [
      { audio: { format: 'wav', source: { bytes: WAV } } },
      { text: 'Transcribe the speech in this audio verbatim. Reply with only the transcript. The language is en. Context: Names: Ann' },
    ] }]);
  });

  it('names the format by what the recording is', async () => {
    const recordings: Array<[TranscriptionRequest['audio'], string]> = [
      [Buffer.from('ID3\x03'), 'mp3'],
      [Buffer.from('OggS\0'), 'ogg'],
      [new File([Buffer.from('x')], 'memo', { type: 'audio/webm;codecs=opus' }), 'webm'],
      [new File([Buffer.from('x')], 'memo.m4a', { type: 'audio/x-m4a' }), 'm4a'],
      [new File([Buffer.from('x')], 'memo.flac'), 'flac'],
      ['data:audio/mpeg;base64,eA==', 'mp3'],
    ];
    for (const [audio, format] of recordings) {
      const send = answering('Hi');
      await provider.transcribe!({ audio, model: VOXTRAL }, ctx);
      const block = sentBy(send).messages![0].content![0].audio!;
      expect(block.format).toBe(format);
      expect(block.source!.bytes!.length).toBeGreaterThan(0);
      send.mockRestore();
    }
    const send = answering('Hi');
    await provider.transcribe!({ audio: 's3://bucket/memo.wav', model: VOXTRAL }, ctx);
    expect(sentBy(send).messages![0].content![0]).toEqual({ audio: { format: 'wav', source: { s3Location: { uri: 's3://bucket/memo.wav' } } } });
  });

  it('refuses, before sending, what can\'t be transcribed', async () => {
    const send = answering('Hi');
    await expect(provider.transcribe!({ audio: Buffer.from('what'), model: VOXTRAL }, ctx)).rejects.toThrow('format');
    await expect(provider.transcribe!({ audio: WAV }, ctx)).rejects.toThrow('Model is required');
    await expect(provider.transcribe!({ audio: WAV, model: data('amazon.nova-micro-v1:0') }, ctx)).rejects.toThrow('can\'t transcribe');
    await expect(provider.transcribe!({ audio: WAV, model: data('amazon.nova-2-sonic-v1:0') }, ctx)).rejects.toThrow('only live audio');
    await expect((async () => { for await (const _ of provider.transcribeLive!({ audio: { chunks: pcm(1), sampleRate: 16000 }, model: data(VOXTRAL) }, ctx)); })()).rejects.toThrow('only whole recordings');
    expect(send).not.toHaveBeenCalled();
  });

  it('never passes off part of a transcript as all of it', async () => {
    answering('Hello th', 'max_tokens');
    await expect(provider.transcribe!({ audio: WAV, model: VOXTRAL }, ctx)).rejects.toThrow('cut off');
    await expect((async () => { for await (const _ of provider.transcribeStream!({ audio: WAV, model: VOXTRAL }, ctx)); })()).rejects.toThrow('cut off');
  });

  it('calls again by inference profile with the recording still whole', async () => {
    const bodies: Uint8Array[] = [];
    jest.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation((async (command: ConverseCommand) => {
      bodies.push(command.input.messages![0].content![0].audio!.source!.bytes!);
      if (bodies.length === 1) throw new Error('Invocation of model ID x with on-demand throughput isn’t supported.');
      return { output: { message: { role: 'assistant', content: [{ text: 'Hi' }] } }, stopReason: 'end_turn', usage };
    }) as never);
    async function* recording() { yield WAV.subarray(0, 6); yield WAV.subarray(6); }
    const { text } = await new AWSBedrockProvider(config).transcribe!({ audio: recording() as never, model: VOXTRAL }, ctx);
    expect(text).toBe('Hi');
    expect(bodies.map(body => Buffer.from(body).equals(WAV))).toEqual([true, true]);
  });
});

describe('ai.transcribe', () => {
  const ai = (privacy: object) => AI.with().providers({ aws: new AWSBedrockProvider({ ...config, privacy }) }).create({ models: awsModels });

  it('picks a Bedrock model that transcribes, keeping no data', async () => {
    const send = answering('Hello there.');
    const zdr = ai({ requireZDR: true, zdrAccount: true });
    expect(await zdr.transcribe.get({ audio: WAV, model: VOXTRAL })).toMatchObject({ text: 'Hello there.', usage: { text: { input: 375, output: 4 } } });
    expect(sentBy(send).modelId).toBe(VOXTRAL);

    // With no model named, and a prompt the model must take
    await zdr.transcribe.get({ audio: WAV, prompt: 'Names: Ann' });
    expect((send.mock.calls[1][0] as ConverseCommand).input.modelId).toContain('voxtral');

    const chunks: TranscriptionChunk[] = [];
    for await (const chunk of zdr.transcribe.stream({ audio: WAV })) chunks.push(chunk);
    expect((send.mock.calls[2][0] as ConverseCommand).input.modelId).toContain('voxtral');
    expect(chunks.flatMap(chunk => chunk.delta ?? [])).toEqual(['Hello ', 'there.']);
    expect(chunks.at(-1)).toMatchObject({ text: 'Hello there.', usage: { text: { input: 375, output: 4 } } });
  });

  it('is refused before sending when the account keeps data', async () => {
    const send = answering('Hi');
    await expect(ai({ requireZDR: true }).transcribe.get({ audio: WAV, model: VOXTRAL })).rejects.toThrow(/zdrAccount|zero.data.retention/i);
    await expect(new AWSBedrockProvider({ ...config, privacy: { requireZDR: true } }).transcribe!({ audio: WAV, model: VOXTRAL }, ctx)).rejects.toThrow(/zdrAccount/);
    expect(send).not.toHaveBeenCalled();
  });
});
