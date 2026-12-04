# TranscribeAPI

Speech-to-text API.

## Methods

### `get(request, ctx?)`

```typescript
const response = await ai.transcribe.get({
  audio: fs.readFileSync('recording.mp3'),
  language: 'en',
});
console.log(response.text);
```

### `stream(request, ctx?)`

```typescript
for await (const chunk of ai.transcribe.stream({ audio })) {
  console.log(chunk.delta ?? chunk.text);
}
```

### `live.stream(request, ctx?)` / `live.get(request, ctx?)`

Transcription of audio while it is spoken (`LiveTranscriptionRequest`): PCM chunks in, text out as it is heard. See
[Live Transcription](../../guides/transcription.md#live-transcription).

```typescript
interface LiveTranscriptionRequest {
  audio: { chunks: AsyncIterable<Uint8Array>; sampleRate: number }; // 16-bit LE mono PCM
  language?: string;
  prompt?: string;
}
```

## Request: `TranscriptionRequest`

```typescript
interface TranscriptionRequest {
  audio: Resource;
  language?: string;
  prompt?: string;
  temperature?: number;
  responseFormat?: 'json' | 'text' | 'srt' | 'vtt' | 'verbose_json' | 'diarized_json';
  timestampGranularities?: Array<'word' | 'segment'>;
  knownSpeakers?: Array<{ name: string; audio: Resource }>; // reference clips, for diarization
}
```

## Response: `TranscriptionResponse`

```typescript
interface TranscriptionResponse {
  text: string;
  segments?: Array<{
    id: string;
    start: number;    // seconds
    end: number;
    text: string;
    speaker?: string; // when diarized
  }>;
  usage?: Usage;
}
```
