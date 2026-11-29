/**
 * Bytes with no type given are told by their signature: an image Buffer
 * becomes an image data URL (not application/octet-stream, which APIs
 * refuse), and a nameless file gets its type's extension (OpenAI's audio
 * endpoints read the format from the name).
 */

import { mimeExtension, normalizeMimeType, sniffMimeType, toBase64, toFile } from '../to.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(13)]);
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(4)]);
const PDF = Buffer.from('%PDF-1.4\n');

describe('MIME types from bytes', () => {
  it.each([
    ['png', PNG, 'image/png'],
    ['jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 'image/jpeg'],
    ['webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]), 'image/webp'],
    ['mp3 (ID3)', MP3, 'audio/mpeg'],
    ['mp3 (frame)', Buffer.from([0xff, 0xfb, 0x90, 0x00]), 'audio/mpeg'],
    ['wav', WAV, 'audio/wav'],
    ['pdf', PDF, 'application/pdf'],
    ['ogg', Buffer.from('OggS\0\0'), 'audio/ogg'],
    ['flac', Buffer.from('fLaC\0\0'), 'audio/flac'],
  ])('%s', (_, bytes, type) => expect(sniffMimeType(bytes)).toBe(type));

  it('unknown bytes are undefined', () => expect(sniffMimeType(Buffer.from('hello'))).toBeUndefined());
  it('a bare format is its type', () => {
    expect(normalizeMimeType('png')).toBe('image/png');
    expect(normalizeMimeType('.mp3')).toBe('audio/mpeg');
    expect(normalizeMimeType('image/webp')).toBe('image/webp');
    expect(mimeExtension('audio/mpeg')).toBe('mp3');
  });

  it('a Buffer becomes a data URL of its own type', async () => {
    expect(await toBase64(PNG)).toMatch(/^data:image\/png;base64,/);
    expect(await toBase64(PNG, 'png')).toMatch(/^data:image\/png;base64,/);
    expect(await toBase64(Buffer.from('xyz'))).toMatch(/^data:application\/octet-stream;base64,/);
  });

  it('a nameless file gets its type and extension', async () => {
    const mp3 = await toFile(MP3);
    expect([mp3.type, mp3.name]).toEqual(['audio/mpeg', 'file.mp3']);
    const pdf = await toFile(new Blob([PDF]));
    expect([pdf.type, pdf.name]).toEqual(['application/pdf', 'file.pdf']);
    const named = await toFile(WAV, undefined, 'clip.wav');
    expect([named.type, named.name]).toEqual(['audio/wav', 'clip.wav']);
  });
});
