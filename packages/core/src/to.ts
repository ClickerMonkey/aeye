
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import url from 'url';
import { Resource } from './types.js';


function hasUrl(x: any): x is { url(): string } {
  return x && typeof x.url === 'function';
}
function hasBlob(x: any): x is { blob(): Promise<Blob> | Blob } {
  return x && typeof x.blob === 'function';
}
function hasRead(x: any): x is { read(): Promise<ReadableStream> | ReadableStream } {
  return x && typeof x.read === 'function';
}
function isAsyncIterable(x: any): x is AsyncIterable<Uint8Array> {
  return x && typeof x[Symbol.asyncIterator] === 'function';
}

/** MIME types by the file extension (or bare format name, such as `png` or `mp3`) they're spelled with. */
const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', mp3: 'audio/mpeg', mpeg: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'audio/webm', aac: 'audio/aac',
  txt: 'text/plain', json: 'application/json', csv: 'text/csv', md: 'text/markdown', html: 'text/html',
};

/** The usual file extension of a MIME type. */
const EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac',
  'audio/mp4': 'm4a', 'video/mp4': 'mp4', 'audio/webm': 'webm', 'video/webm': 'webm', 'audio/aac': 'aac',
  'text/plain': 'txt', 'application/json': 'json', 'text/csv': 'csv', 'text/markdown': 'md', 'text/html': 'html',
};

/**
 * A MIME type as given: a full type passes through, a bare format or
 * extension (`png`, `.mp3`) becomes its type, anything else is undefined.
 */
export function normalizeMimeType(type: string | undefined): string | undefined {
  if (!type) return undefined;
  if (type.includes('/')) return type;
  return MIME_BY_EXTENSION[type.replace(/^\./, '').toLowerCase()];
}

/**
 * The MIME type of some bytes from their signature, for the formats models
 * take (images, PDF, audio, video), or undefined. Data with no known type
 * would otherwise go as `application/octet-stream`, which APIs refuse
 * ("Invalid MIME type. Only image types are supported").
 */
export function sniffMimeType(bytes: Uint8Array): string | undefined {
  const at = (offset: number, ...values: number[]) => values.every((v, i) => bytes[offset + i] === v);
  const ascii = (offset: number, text: string) => at(offset, ...[...text].map(c => c.charCodeAt(0)));
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(0, 'GIF8')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) return 'audio/wav';
  if (ascii(0, '%PDF')) return 'application/pdf';
  if (ascii(0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0)) return 'audio/mpeg';
  if (ascii(0, 'OggS')) return 'audio/ogg';
  if (ascii(0, 'fLaC')) return 'audio/flac';
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return 'audio/webm';
  if (ascii(4, 'ftyp')) return ascii(8, 'M4A') ? 'audio/mp4' : 'video/mp4';
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'audio/aac';
  return undefined;
}

/** The usual file extension of a MIME type, if known. */
export function mimeExtension(type: string | undefined): string | undefined {
  return type ? EXTENSION_BY_MIME[type.split(';')[0].trim().toLowerCase()] : undefined;
}

/**
 * Determines the ideal format of a given resource.
 * 
 * @param resource 
 * @returns 
 */
export function getResourceFormat(resource: Resource): 'url' | 'base64' | 'stream' {
  if (typeof resource === 'string') {
    if (resource.startsWith('data:')) {
      return 'base64';
    } else if (resource.startsWith('http://') || resource.startsWith('https://')) {
      return 'url';
    } else {
      return 'base64';
    }
  }
  if (hasUrl(resource) || resource instanceof URL) {
    return 'url';
  }
  return 'stream';
}

/**
 * Converts the input resource to a URL string.
 * 
 * For input string:
 * - If input is already a URL or string, it is returned as-is.
 * - If input is a data URL (e.g. base64), it is returned as-is.
 * - Otherwise it is base64-encoded and returned as a data URL.
 * 
 * For URL:
 * - It is returned with toString().
 * 
 * For Uint8Array/File/ReadStream/ReadableStream:
 * - It is base64-encoded and returned as a data URL.
 * 
 * @param input - The resource to convert.
 * @param mimeType - Optional MIME type for the data URL if one cannot be determined.
 * @param fallback - Optional fallback string to return if input type is invalid.
 * @returns http(s) URL or data URL string
 */
export async function toURL(
  input: Resource,
  mimeType?: string, 
  fallback?: string
): Promise<string> {
  if (input instanceof URL) {
    return input.toString();
  }
  if (typeof input === 'string' && (input.startsWith('data:') || input.startsWith('http://') || input.startsWith('https://'))) {
    return input;
  }
  if (hasUrl(input)) {
    return input.url();
  }

  return toBase64(input, mimeType, fallback);
}

/**
 * Converts the input resource to a Base64 data URL string.
 * This will represent the content of the resouce as a data URL.
 * 
 * @param input - The resource to convert.
 * @param mimeType - Optional MIME type for the data URL if one cannot be determined.
 * @param fallback - Optional fallback string to return if input type is invalid.
 * @returns - A promise that resolves to a Base64 data URL string.
 */
export async function toBase64(
  input: Resource, 
  mimeType?: string, 
  fallback?: string
): Promise<string> {
  if (typeof input === 'string') {
    if (input.startsWith('data:')) {
      return input;
    }[]
    if (input.startsWith('http://') || input.startsWith('https://')) {
      input = new URL(input);
    } else if (input.startsWith('file://')) {
      const filePath = url.fileURLToPath(input);
      input = fs.createReadStream(filePath);
    } else {
      return `data:${mimeType || 'text/plain'};base64,${Buffer.from(input).toString('base64')}`;
    }
  }

  if (hasUrl(input)) {
    input = new URL(input.url());
  }
  if (input instanceof URL) {
    input = await (await fetch(input)).blob();
  }

  if (typeof input !== 'object') {
    if (fallback !== undefined) {
      return fallback;
    }

    throw new Error('Invalid input type');
  }

  if (hasBlob(input)) {
    input = await input.blob();
  }
  if (hasRead(input)) {
    input = await input.read();
  }
  if ('type' in input && typeof input.type === 'string' && input.type.length > 0) {
    mimeType = input.type;
  }
  if ('mimeType' in input && typeof input.mimeType === 'string' && input.mimeType.length > 0) {
    mimeType = input.mimeType;
  }
  if (input instanceof Blob) {
    input = await input.arrayBuffer();
  }
  if (input instanceof DataView) {
    input = Buffer.from(input.buffer);
  }
  if (input instanceof ArrayBuffer) {
    input = Buffer.from(input);
  }
  if (isAsyncIterable(input)) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of input) {
      chunks.push(chunk);
    }
    input = Buffer.concat(chunks);
  }
  
  const buffer = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input)
  const base64 = buffer.toString('base64');
  // A given format name (`png`) is spelled as its type; unknown bytes are told by their signature
  const type = normalizeMimeType(mimeType) ?? sniffMimeType(buffer) ?? 'application/octet-stream';

  return `data:${type};base64,${base64}`;
}

/**
 * Converts the input resource to a text string. It assumes it points to resource
 * that is text or points to a text file.
 * 
 * @param input - The resource to convert.
 * @param fallback - Optional fallback string to return if conversion fails.
 * @returns - A promise that resolves to a text string.
 */
export async function toText(
  input: Resource,
  fallback: string = 'Unable to convert resource to text'
): Promise<string> {
  if (typeof input === 'string') {
    if (input.startsWith('data:')) {
      const commaIndex = input.indexOf(',');
      if (commaIndex >= 0) {
        const base64Part = input.substring(commaIndex + 1);
        const buffer = Buffer.from(base64Part, 'base64');
        return buffer.toString('utf-8');
      }
    }
    return input;
  }
  const stream = await toStream(input);
  if (!stream) {
    return fallback;
  }
  const decoded = new TextDecoder();
  let text = '';
  for await (const chunk of stream) {
    text += decoded.decode(chunk);
  }
  return text;
}

/**
 * Converts the input resource to an AsyncIterable stream of Uint8Array chunks.
 * 
 * @param input - The resource to convert.
 * @returns A promise that resolves to an AsyncIterable of Uint8Array chunks, or null if conversion fails.
 */
export async function toStream(input: Resource, fallback?: Readable): Promise<Readable> {
  if (typeof input === 'string') {
    if (input.startsWith('data:')) {
      const commaIndex = input.indexOf(',');
      if (commaIndex >= 0) {
        const base64Part = input.substring(commaIndex + 1);
        const buffer = Buffer.from(base64Part, 'base64');
        return Readable.from([buffer]);
      }
    }
    
    if (input.startsWith('http://') || input.startsWith('https://')) {
      input = new URL(input);
    } else if (input.startsWith('file://')) {
      const filePath = url.fileURLToPath(input);
      input = fs.createReadStream(filePath);
    } else {
      return Readable.from([Buffer.from(input, 'utf-8')]);
    }
  }  
  if (hasUrl(input)) {
    input = new URL(input.url());
  }
  if (input instanceof URL) {
    const response = await fetch(input);
    if (!response.ok) {
      if (fallback) {
        return fallback;
      }
      throw new Error(`Failed to fetch ${input}: ${response.status} ${response.statusText}`);
    }
    if (!response.body) {
      if (fallback) {
        return fallback;
      }
      throw new Error(`No response body from ${input}`);
    }
    return Readable.from(response.body);
  }
  if (hasRead(input)) {
    input = await input.read();
  }
  if (hasBlob(input)) {
    input = await input.blob();
  }
  if (input instanceof Blob) {
    input = input.stream();
  }
  if (input instanceof DataView) {
    input = Buffer.from(input.buffer);
  }
  if (input instanceof ArrayBuffer) {
    input = Buffer.from(input);
  }
  return Readable.from(input);
}

/**
 * Converts the input resource to a ReadableStream.
 * 
 * @param input - The resource to convert.
 * @param fallback - Optional fallback ReadableStream to use if conversion fails.
 * @returns A promise that resolves to a ReadableStream.
 */
export async function toReadableStream(input: Resource, fallback?: ReadableStream): Promise<ReadableStream> {
  return ReadableStream.from(await toStream(input, fallback ? Readable.fromWeb(fallback) : undefined));
}

/**
 * Converts the input resource to a File.
 * 
 * @param input - The resource to convert.
 * @returns A promise that resolves to an AsyncIterable of Uint8Array chunks, or null if conversion fails.
 */
export async function toFile(input: Resource, mimeType?: string, filename?: string): Promise<File> {
  if (typeof input === 'string') {
    if (input.startsWith('data:')) {
      const [type, base64Part] = input.substring(5).split(';base64,', 2);
      mimeType = type || mimeType;
      input = Buffer.from(base64Part, 'base64')
    } else if (input.startsWith('http://') || input.startsWith('https://')) {
      input = new URL(input);
    } else if (input.startsWith('file://')) {
      const filePath = url.fileURLToPath(input);
      input = await fs.openAsBlob(filePath);
      if (!filename) {
        filename = path.basename(filePath);
      }
      if (input.type && !mimeType) {
        mimeType = input.type;
      }
    } else {
      if (!mimeType) {
        mimeType = 'text/plain';
      }
      input = Buffer.from(input, 'utf-8');
    }
  }
  if (input instanceof File) {
    return input;
  }
  if (hasUrl(input)) {
    input = new URL(input.url());
  }
  if (input instanceof URL) {
    if (!filename) {
      filename = path.basename(input.pathname);
    }
    input = await fetch(input);
  }
  if (hasBlob(input)) {
    input = await input.blob();
  }
  if (hasRead(input)) {
    input = await input.read();
  }
  if (input instanceof ArrayBuffer) {
    input = new Blob([input]);
  }
  if (isAsyncIterable(input)) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of input) {
      chunks.push(chunk);
    }
    input = new Blob(chunks);
  }
  // Bytes with no type given are told by their signature, and a nameless
  // file gets the type's extension (OpenAI's audio endpoints read the format
  // from the file name: "Unrecognized file format")
  let type = normalizeMimeType(mimeType) ?? (input instanceof Blob && input.type ? input.type : undefined);
  if (!type) {
    const head = input instanceof Blob
      ? new Uint8Array(await input.slice(0, 16).arrayBuffer())
      : input instanceof Uint8Array ? input.subarray(0, 16) : undefined;
    type = head && sniffMimeType(head);
  }
  const extension = mimeExtension(type);
  const name = filename || (extension ? `file.${extension}` : 'file');
  return new File([input as Blob], name, {
    type: type || 'application/octet-stream',
  });
}
