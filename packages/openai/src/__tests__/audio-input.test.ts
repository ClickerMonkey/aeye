/**
 * Audio in chat messages goes by its own format, or not at all.
 */

import { AI, type AIContextAny, type MessageContent } from '@aeye/ai';
import { audioFormatName } from '../convert.js';
import { OpenAIProvider } from '../openai.js';

const mockCreate = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } })));

const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };

class AnyAudio extends OpenAIProvider {
  protected override audioInputFormats: ReadonlySet<string> | undefined = undefined;
}

async function sent(provider: OpenAIProvider, part: Partial<MessageContent> & Pick<MessageContent, 'content'>) {
  mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  await provider.createExecutor()({ messages: [{ role: 'user', content: [{ type: 'audio', ...part }] }] }, ctx, { model: 'gpt-audio' });
  return mockCreate.mock.calls.at(-1)![0].messages[0].content[0];
}

it('reads a format from any of its names', () => {
  const names = ['audio/wav', 'WAV', 'audio/x-wav', 'audio/mpeg', '.mp3', 'audio/ogg; codecs=opus', 'opus', 'audio/x-m4a', 'audio/mp4', 'audio/webm', 'audio/x-flac', 'aif', 'pcm'];
  expect(names.map(name => audioFormatName(name))).toEqual(['wav', 'wav', 'wav', 'mp3', 'mp3', 'ogg', 'ogg', 'm4a', 'm4a', 'webm', 'flac', 'aiff', 'pcm16']);
  expect(audioFormatName(undefined, 'application/octet-stream', 'mp3')).toBe('mp3');
  expect(audioFormatName('application/octet-stream')).toBeUndefined();
});

it('sends OpenAI the WAV and MP3 it takes, and a note for the rest', async () => {
  const openai = new OpenAIProvider({ apiKey: 'test' });
  expect(await sent(openai, { content: 'data:audio/wav;base64,eA==' })).toEqual({ type: 'input_audio', input_audio: { data: 'eA==', format: 'wav' } });
  expect(await sent(openai, { content: Buffer.from('ID3\x03') })).toMatchObject({ input_audio: { format: 'mp3' } });
  expect(await sent(openai, { content: Buffer.from('x'), format: 'mp3' })).toMatchObject({ input_audio: { format: 'mp3' } });

  expect(await sent(openai, { content: Buffer.from('OggS\0') })).toEqual({ type: 'text', text: 'Audio content sent by user was left out: openai doesn\'t take ogg audio.' });
  expect(await sent(openai, { content: Buffer.from('x'), format: 'flac' })).toMatchObject({ type: 'text', text: expect.stringContaining('flac') });
  expect(await sent(openai, { content: Buffer.from('x') })).toMatchObject({ type: 'text', text: expect.stringContaining('not known') });
});

it('sends an API that takes any format the real one', async () => {
  const any = new AnyAudio({ apiKey: 'test' });
  expect(await sent(any, { content: Buffer.from('OggS\0') })).toMatchObject({ input_audio: { format: 'ogg' } });
  expect(await sent(any, { content: Buffer.from('x'), format: 'flac' })).toMatchObject({ input_audio: { format: 'flac' } });
  expect(await sent(any, { content: new File([Buffer.from('x')], 'a', { type: 'audio/webm;codecs=opus' }) })).toEqual({ type: 'input_audio', input_audio: { data: 'eA==', format: 'webm' } });
});
