/**
 * Transcribe API
 *
 * Provides speech-to-text functionality.
 */

import { accumulateUsage, ModelInput } from '@aeye/core';
import { hearsOnlyLive, pcm16Seconds, pcm16Wav, transcriptionStreaming } from '../pcm.js';
import type { AI } from '../ai.js';
import type {
  AIBaseTypes,
  AIContext,
  LiveTranscriptionRequest,
  ModelCapability,
  ModelHandlerFor,
  ModelInfo,
  ModelParameter,
  SelectedModelFor,
  TranscriptionChunk,
  TranscriptionRequest,
  TranscriptionResponse,
  TranscriptionSegment,
  Usage
} from '../types.js';
import { BaseAPI } from './base.js';

export class TranscribeAPI<T extends AIBaseTypes> extends BaseAPI<
  T,
  TranscriptionRequest,
  TranscriptionResponse,
  TranscriptionChunk
> {
  /** Transcription of audio while it is spoken: PCM chunks in, text out as it is heard (`LiveTranscribeAPI`). */
  public readonly live: LiveTranscribeAPI<T>;

  constructor(ai: AI<T>) {
    super(ai);
    this.live = new LiveTranscribeAPI(ai);
  }

  // ============================================================================
  // REQUIRED ABSTRACT METHOD IMPLEMENTATIONS
  // ============================================================================

  protected getRequiredCapabilities(provided: ModelCapability[], request: TranscriptionRequest, forStreaming: boolean): ModelCapability[] {
    return ['hearing', ...provided];
  }

  protected getRequiredParameters(provided: ModelParameter[], request: TranscriptionRequest, forStreaming: boolean): ModelParameter[] {
    const params = new Set<ModelParameter>();

    if (request.prompt !== undefined) {
      params.add('transcribePrompt');
    }
    if (forStreaming) {
      params.add('transcribeStream');
    }

    return Array.from(params);
  }

  /** A recording never goes to a model that hears only live audio. */
  protected override canSelect(model: ModelInfo): boolean {
    return !hearsOnlyLive(model);
  }

  protected getNoModelFoundError(): string {
    return 'No compatible model found for transcription';
  }

  protected getErrorType(): string {
    return 'transcription-failed';
  }

  protected getErrorMessage(): string {
    return 'Transcription failed';
  }

  protected async executeRequest(
    request: TranscriptionRequest,
    selected: SelectedModelFor<T>,
    ctx: AIContext<T>
  ): Promise<TranscriptionResponse> {
    return await selected.provider.transcribe!(
      request,
      ctx,
      selected.providerConfig
    );
  }

  // ============================================================================
  // OPTIONAL OVERRIDES
  // ============================================================================

  protected estimateRequestUsage(): Usage {
    // Default estimate for audio transcription
    // Assume 1 minute of audio ~ 200 tokens of output
    const estimatedMinutes = 1;
    const estimatedTokens = estimatedMinutes * 200;
    
    return {
      audio: {
        seconds: estimatedMinutes * 60,
        input: 1000 // Rough estimate for audio input tokens
      },
      text: {
        output: estimatedTokens
      }
    };
  }

  protected async *executeStreamRequest(
    request: TranscriptionRequest,
    selected: SelectedModelFor<T>,
    ctx: AIContext<T>
  ): AsyncIterable<TranscriptionChunk> {
    if (!selected.provider.transcribeStream) {
      throw new Error(`Provider ${selected.model.provider} does not support streaming transcription`);
    }

    return yield* selected.provider.transcribeStream(
      request,
      ctx,
      selected.providerConfig
    );
  }

  protected responseToChunks(response: TranscriptionResponse): TranscriptionChunk[] {
    return [{
      text: response.text,
      model: response.model,
      usage: response.usage,
    }];
  }

  protected chunksToResponse(chunks: TranscriptionChunk[], givenModel: SelectedModelFor<T>): TranscriptionResponse {
    let text = '';
    let model: ModelInput = givenModel.model;
    let usage: Usage | undefined;

    for (const chunk of chunks) {
      if (chunk.model) {
        model = chunk.model;
      }
      if (chunk.usage) {
        usage = chunk.usage;
      }
      if (chunk.delta) {
        text += chunk.delta;
      }
      if (chunk.text) {
        text = chunk.text;
      }
    }

    return { text, model, usage };
  }

  protected getHandlerGetMethod(
    handler?: ModelHandlerFor<T>
  ): ((request: TranscriptionRequest, ctx: AIContext<T>) => Promise<TranscriptionResponse>) | undefined {
    return handler?.transcribe?.get;
  }

  protected getHandlerStreamMethod(
    handler?: ModelHandlerFor<T>
  ): ((request: TranscriptionRequest, ctx: AIContext<T>) => AsyncIterable<TranscriptionChunk>) | undefined {
    return handler?.transcribe?.stream;
  }

  protected hasProviderExecutor(selected: SelectedModelFor<T>): boolean {
    return !!selected.provider.transcribe;
  }

  protected hasProviderStreamer(selected: SelectedModelFor<T>): boolean {
    return !!selected.provider.transcribeStream;
  }
}

// ============================================================================
// LIVE TRANSCRIPTION
// ============================================================================

/**
 * Transcription of audio while it is spoken (`ai.transcribe.live`): `stream` yields the text as it is heard, `get`
 * waits for all of it.
 *
 * The request's PCM chunks go to the provider as they arrive when the model hears live audio (its
 * `supportedParameters` has `transcribeLive` and its provider implements `transcribeLive`); any other transcription
 * model gets the whole clip as WAV once the chunks end, and its text streams back when it has `transcribeStream`
 * (`transcriptionStreaming` tells the three apart). Either way the call is one request to the hooks (one model
 * selection, one `beforeRequest` and `afterRequest`), and its usage says how many seconds of audio it heard when the
 * provider doesn't.
 */
export class LiveTranscribeAPI<T extends AIBaseTypes> extends BaseAPI<
  T,
  LiveTranscriptionRequest,
  TranscriptionResponse,
  TranscriptionChunk
> {
  constructor(ai: AI<T>) {
    super(ai);
  }

  protected getRequiredCapabilities(provided: ModelCapability[]): ModelCapability[] {
    return ['hearing', ...provided];
  }

  protected getRequiredParameters(provided: ModelParameter[]): ModelParameter[] {
    return [...provided];
  }

  /** Selection picks among the models that hear live audio, and takes one that hears only recordings when there is none. */
  override async getModelFor(...[request, ctx, forStreaming, exclude]: Parameters<BaseAPI<T, LiveTranscriptionRequest, TranscriptionResponse, TranscriptionChunk>['getModelFor']>): Promise<SelectedModelFor<T> | null> {
    const deaf = this.ai.registry.listModels().filter(model => transcriptionStreaming(model) !== 'live').map(model => `${model.provider}/${model.id}`);
    return await super.getModelFor(request, ctx, forStreaming, new Set([...exclude ?? [], ...deaf])) ?? super.getModelFor(request, ctx, forStreaming, exclude);
  }

  // Among those, one that streams its text
  protected getOptionalParameters(provided: ModelParameter[]): ModelParameter[] {
    return [...provided, 'transcribeLive', 'transcribeStream'];
  }

  protected getNoModelFoundError(): string {
    return 'No compatible model found for live transcription';
  }

  protected getErrorType(): string {
    return 'transcription-failed';
  }

  protected getErrorMessage(): string {
    return 'Live transcription failed';
  }

  protected estimateRequestUsage(): Usage {
    // The length isn't known until the speaker stops: a minute, as for a clip
    return { audio: { seconds: 60, input: 1000 }, text: { output: 200 } };
  }

  protected executeRequest(): Promise<TranscriptionResponse> {
    return Promise.reject(new Error('Live transcription streams'));
  }

  protected async *executeStreamRequest(
    request: LiveTranscriptionRequest,
    selected: SelectedModelFor<T>,
    ctx: AIContext<T>
  ): AsyncIterable<TranscriptionChunk> {
    const { provider, model, providerConfig } = selected;
    const { sampleRate } = request.audio;
    let bytes = 0;
    const counted = (async function* () {
      for await (const chunk of request.audio.chunks) {
        bytes += chunk.byteLength;
        yield chunk;
      }
    })();
    let heardSeconds = false;
    const noting = (chunk: TranscriptionChunk): TranscriptionChunk => {
      if (chunk.usage?.audio?.seconds !== undefined) {
        heardSeconds = true;
      }
      return chunk;
    };

    const streaming = transcriptionStreaming(model);
    if (streaming === 'live' && provider.transcribeLive) {
      for await (const chunk of provider.transcribeLive({ ...request, audio: { chunks: counted, sampleRate } }, ctx, providerConfig)) {
        yield noting(chunk);
      }
    } else {
      // The whole clip, as WAV, to a model that hears files
      const parts: Uint8Array[] = [];
      for await (const chunk of counted) {
        parts.push(chunk);
      }
      const pcm = new Uint8Array(bytes);
      let at = 0;
      for (const part of parts) {
        pcm.set(part, at);
        at += part.byteLength;
      }
      const clip: TranscriptionRequest = {
        model: request.model,
        extra: request.extra,
        audio: new File([pcm16Wav(pcm, sampleRate)], 'speech.wav', { type: 'audio/wav' }),
        language: request.language,
        prompt: request.prompt,
      };
      if (streaming === 'text' && provider.transcribeStream) {
        for await (const chunk of provider.transcribeStream(clip, ctx, providerConfig)) {
          yield noting(chunk);
        }
      } else if (provider.transcribe) {
        const response = await provider.transcribe(clip, ctx, providerConfig);
        for (const segment of response.segments ?? []) {
          yield { segment };
        }
        yield noting({ delta: response.text, text: response.text, usage: response.usage, model: response.model });
      } else if (provider.transcribeStream) {
        for await (const chunk of provider.transcribeStream(clip, ctx, providerConfig)) {
          yield noting(chunk);
        }
      } else {
        throw new Error(`Provider ${model.provider} does not support transcription`);
      }
    }

    // The seconds heard, when the provider reported tokens alone (per-second prices need them)
    if (!heardSeconds) {
      yield { usage: { audio: { seconds: pcm16Seconds(bytes, sampleRate) } } };
    }
  }

  protected responseToChunks(response: TranscriptionResponse): TranscriptionChunk[] {
    return [{ text: response.text, model: response.model, usage: response.usage }];
  }

  protected chunksToResponse(chunks: TranscriptionChunk[], givenModel: SelectedModelFor<T>): TranscriptionResponse {
    return transcriptionFromChunks(chunks, givenModel);
  }

  protected getHandlerGetMethod(): undefined {
    return undefined;
  }

  protected getHandlerStreamMethod(): undefined {
    return undefined;
  }

  protected hasProviderExecutor(): boolean {
    return false;
  }

  protected hasProviderStreamer(selected: SelectedModelFor<T>): boolean {
    const { provider } = selected;
    return !!(provider.transcribeLive || provider.transcribeStream || provider.transcribe);
  }
}

/**
 * A transcription response from its streamed chunks: the deltas joined, unless a chunk gave the whole text; the last
 * model and usage.
 */
function transcriptionFromChunks<T extends AIBaseTypes>(chunks: TranscriptionChunk[], givenModel: SelectedModelFor<T>): TranscriptionResponse {
  let text = '';
  let model: ModelInput = givenModel.model;
  let usage: Usage | undefined;
  const segments: TranscriptionSegment[] = [];

  for (const chunk of chunks) {
    if (chunk.model) {
      model = chunk.model;
    }
    if (chunk.usage) {
      usage = usage ? { ...usage } : {};
      accumulateUsage(usage, chunk.usage);
    }
    if (chunk.delta) {
      text += chunk.delta;
    }
    if (chunk.text) {
      text = chunk.text;
    }
    if (chunk.segment) {
      segments.push(chunk.segment);
    }
  }

  return { text, model, usage, ...(segments.length ? { segments } : {}) };
}
