# Audio Transcription

Convert speech to text using AI models.

## Basic Usage

```typescript
import fs from 'fs';

const audioBuffer = fs.readFileSync('recording.mp3');

const response = await ai.transcribe.get({
  audio: audioBuffer,
  language: 'en',
});

console.log(response.text);
```

## Request Options

```typescript
interface TranscriptionRequest {
  audio: Resource;         // audio file (Buffer, URL, path, etc.)
  language?: string;       // ISO language code
  prompt?: string;         // guide the model's style
  temperature?: number;    // randomness
  responseFormat?: 'json' | 'text' | 'srt' | 'vtt' | 'verbose_json' | 'diarized_json';
  timestampGranularities?: Array<'word' | 'segment'>;
  knownSpeakers?: Array<{ name: string; audio: Resource }>; // reference clips for diarization
}
```

The response has `text` and, when the format provides them, timed `segments` (`{ id, start, end, text, speaker? }`).

## Speaker Diarization

`diarized_json` labels each segment with its speaker. Give `knownSpeakers` short reference clips to name them:

```typescript
const response = await ai.transcribe.get(
  {
    audio: './meeting.mp3',
    responseFormat: 'diarized_json',
    knownSpeakers: [
      { name: 'Alice', audio: './alice.wav' },
      { name: 'Bob', audio: './bob.wav' },
    ],
  },
  { metadata: { model: 'gpt-4o-transcribe-diarize' } }
);

for (const segment of response.segments ?? []) {
  console.log(`${segment.speaker}: ${segment.text}`);
}
```

## Audio Sources

```typescript
// File buffer
{ audio: fs.readFileSync('audio.mp3') }

// URL
{ audio: 'https://example.com/audio.mp3' }

// File path
{ audio: './recording.wav' }
```

## Provider Support

| Provider | Models |
|----------|--------|
| OpenAI | gpt-transcribe (default), gpt-4o-transcribe, gpt-4o-transcribe-diarize, whisper-1; live: gpt-live-transcribe, gpt-realtime-whisper |
| OpenRouter | Transcription models it lists (default `openai/gpt-transcribe`); no streaming |
| AWS Bedrock | mistral.voxtral-mini-3b-2507, mistral.voxtral-small-24b-2507; live: amazon.nova-2-sonic-v1:0, amazon.nova-2-5-sonic. Works with zero data retention |
| Replicate | Whisper (via adapters) |

## Streaming Transcription

```typescript
for await (const chunk of ai.transcribe.stream({
  audio: audioBuffer,
})) {
  console.log(chunk.delta ?? chunk.text);
}
```

## Live Transcription

`ai.transcribe.live` hears audio while it is spoken: give it raw PCM (16-bit little-endian, mono) as an async
iterable of chunks as they are recorded, with their sample rate, and the text streams back.

```typescript
for await (const chunk of ai.transcribe.live.stream(
  { audio: { chunks: microphonePcm(), sampleRate: 24000 }, language: 'en' },
  { metadata: { model: 'gpt-live-transcribe' } },
)) {
  if (chunk.delta) process.stdout.write(chunk.delta);   // text as it is heard
  if (chunk.segment) console.log('\n', chunk.segment.text); // a finished stretch of speech
  if (chunk.text !== undefined) console.log('all:', chunk.text);
}
```

What happens depends on the model (`transcriptionStreaming(model)` tells which, from its `supportedParameters`):

| Tier | Model data | What it does |
|------|------------|--------------|
| `live` | `transcribeLive` | Audio streams in while it is spoken and the text streams back (OpenAI Realtime transcription, Amazon Nova Sonic) |
| `text` | `transcribeStream` | The whole clip goes as WAV when the chunks end; its text streams back |
| `none` | neither | The whole clip goes as WAV when the chunks end; its text comes in one piece |

Either way it is one call to the hooks, and its usage says how many seconds were heard when the provider doesn't
(per-second prices need them). A provider that hears another rate gets the audio resampled (`Pcm16Resampler`,
`resamplePcm16`); `pcm16Wav` and `pcm16Seconds` are exported too. Selection prefers live models, then streaming ones.

Live models (OpenAI, Realtime API transcription sessions, read 2026-11-30):

| Model | Turns | Price |
|-------|-------|-------|
| gpt-live-transcribe | text streams as the audio arrives; the audio is committed when it ends | $0.017/min |
| gpt-realtime-whisper | as gpt-live-transcribe | $0.017/min |
| gpt-4o-transcribe, gpt-4o-mini-transcribe, whisper-1 | the server hears pauses (server VAD); each stretch's text streams after its pause | per token / minute |

Measured live (2026-11-30, a 6.3 s clip sent at real-time pace): gpt-live-transcribe gave its first text 2.6 s in,
while the clip was still playing; gpt-4o-mini-transcribe answered once the clip ended (it had no pause).

Other providers: Gemini's Live API (`gemini-3.5-transcribe-live`) hears live audio too but isn't wired in yet;
OpenRouter's transcription endpoint doesn't stream. Zero data retention holds as for any call: OpenAI's Realtime
API is ZDR-eligible, so a call that requires ZDR goes only with the account's arrangement (`privacy.zdrAccount`).
