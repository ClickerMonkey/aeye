/**
 * Mapping between @aeye chat shapes and the Gemini API's `generateContent`.
 *
 * Output parts are mapped one candidate (or stream chunk) at a time into core
 * `Chunk`s, so a complete response is its chunks folded together and a
 * stream reuses the same mapping.
 */

import { clampReasoningEffort } from '@aeye/ai';
import {
  type AudioFormat,
  type Chunk,
  type Citation,
  type FinishReason,
  type HostedTool,
  type HostedToolType,
  type Reason,
  type Reasoning,
  type ReasoningDetail,
  type ReasoningEffort,
  type ServiceTier,
  type ToolCall,
  type Usage,
} from '@aeye/core';
import type {
  Candidate,
  GenerateContentResponse,
  GenerateContentResponseUsageMetadata,
  GroundingMetadata,
  ModalityTokenCount,
  Part,
  ThinkingConfig,
  Tool,
} from '@google/genai';
import type { GoogleModelOptions } from './models.js';
import { GoogleError } from './types.js';

/**
 * The provider name, which marks the reasoning (thought signatures) Gemini
 * produces so other providers don't replay it.
 */
export const GOOGLE_PROVIDER = 'google';

/**
 * The `ReasoningDetail.format` thought summaries and signatures round-trip
 * through.
 */
export const GEMINI_REASONING_FORMAT = 'google-gemini-v1';

/**
 * The signature Gemini accepts on a function call it didn't produce (history
 * from another model, or one whose signature was lost), per
 * /docs/thought-signatures "FAQs".
 */
export const SKIP_SIGNATURE = 'skip_thought_signature_validator';

// ============================================================================
// MIME types
// ============================================================================

/**
 * MIME types by format name or file extension.
 */
const MIME_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  mp3: 'audio/mp3', mpeg: 'audio/mpeg', wav: 'audio/wav', aiff: 'audio/aiff', aac: 'audio/aac', ogg: 'audio/ogg',
  flac: 'audio/flac', m4a: 'audio/m4a', opus: 'audio/opus', weba: 'audio/webm', pcm: 'audio/l16', l16: 'audio/l16',
  mp4: 'video/mp4', mov: 'video/mov', avi: 'video/avi', webm: 'video/webm', wmv: 'video/wmv', flv: 'video/x-flv',
  mpg: 'video/mpeg', '3gp': 'video/3gpp', mkv: 'video/x-matroska',
  pdf: 'application/pdf', txt: 'text/plain', text: 'text/plain', md: 'text/markdown', markdown: 'text/markdown',
  html: 'text/html', htm: 'text/html', csv: 'text/csv', xml: 'text/xml', json: 'application/json', rtf: 'text/rtf',
  js: 'text/javascript', ts: 'text/plain', py: 'text/x-python', css: 'text/css',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
};

/**
 * The MIME type a format name, extension, or MIME type names.
 */
export function mimeTypeOf(format: string | undefined): string | undefined {
  if (!format) return undefined;
  const name = format.toLowerCase().replace(/^\./, '');
  return name.includes('/') ? name : MIME_TYPES[name];
}

/**
 * The extension of a file name, path or URL, if any.
 */
export function extensionOf(path: string | undefined): string | undefined {
  return path ? /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(path)?.[1]?.toLowerCase() : undefined;
}

/**
 * The first MIME type a list of candidates names, ignoring the generic
 * octet-stream the API refuses.
 */
export function pickMimeType(...candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    const mime = mimeTypeOf(candidate);
    if (mime && mime !== 'application/octet-stream') return mime;
  }
  return undefined;
}

/**
 * Whether a URL is one the Gemini API reads itself: a Files API file, a
 * Cloud Storage object, or a YouTube video.
 */
export function isFileUri(uri: string): boolean {
  return /^gs:\/\//.test(uri)
    || /generativelanguage\.googleapis\.com\/.*files\//.test(uri)
    || /^https?:\/\/(www\.)?(youtube\.com\/watch|youtu\.be\/)/.test(uri);
}

// ============================================================================
// Thinking
// ============================================================================

/**
 * Thinking budgets for budget models (Gemini 2.5), by effort.
 */
const EFFORT_BUDGETS: Record<ReasoningEffort, number> = {
  none: 0,
  minimal: 512,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 24576,
  max: 32768,
};

/**
 * The level a thinking budget is nearest to, for level models asked for a
 * budget (Gemini 4 maps a lone budget the same way, with a warning).
 */
function budgetLevel(tokens: number): ReasoningEffort {
  return tokens <= 0 ? 'none' : tokens <= 1024 ? 'minimal' : tokens <= 4096 ? 'low' : tokens <= 12288 ? 'medium' : tokens <= 32768 ? 'high' : 'xhigh';
}

/**
 * `Request.reason` as a `thinkingConfig` for the model:
 *
 * - Level models (Gemini 3 and later) take `thinkingLevel`, the effort
 *   clamped to the levels the model accepts; a budget alone picks the
 *   nearest level. `none` goes to the lowest level, since Gemini 3 and 4
 *   can't turn thinking off.
 * - Budget models (Gemini 2.5) take `thinkingBudget`: `maxTokens`, else the
 *   effort's budget, within the model's range; `none` is 0 where allowed.
 * - Thought summaries are asked for (`includeThoughts`) unless `exclude`.
 *
 * Without `reason` nothing is sent and the model thinks by its default.
 *
 * @param thinking - How the model thinks (`providerOptions.google.thinking`; none: it doesn't)
 * @param reason - The reasoning asked for
 * @param accepted - The efforts the model accepts, when known
 * @param maxTokens - The output limit, which a budget stays under
 */
export function toThinkingConfig(thinking: GoogleModelOptions['thinking'], reason: Reason | undefined, accepted: ReasoningEffort[] | undefined, maxTokens?: number): ThinkingConfig | undefined {
  if (!reason) return undefined;
  const style = thinking?.style ?? 'none';
  if (style === 'none') return undefined;
  const includeThoughts = reason.exclude ? undefined : true;

  if (style === 'level') {
    const asked = reason.effort ?? (reason.maxTokens !== undefined ? budgetLevel(reason.maxTokens) : undefined);
    if (!asked) return includeThoughts ? { includeThoughts } : undefined;
    const levels = (accepted ?? ['low', 'medium', 'high']).filter(e => e !== 'none');
    // Thinking can't be turned off, so `none` is the lowest level there is
    const effort = asked === 'none' ? levels[0] : clampReasoningEffort(asked, levels);
    return { thinkingLevel: (effort ?? 'high').toUpperCase() as ThinkingConfig['thinkingLevel'], includeThoughts };
  }

  // A budget model whose range isn't known: Gemini's documented common range, never turned off
  const range = thinking?.budget ?? { min: 1, max: 24576, off: false };
  const off = reason.effort === 'none' || reason.maxTokens === 0;
  let budget = off ? (range.off ? 0 : range.min) : reason.maxTokens ?? EFFORT_BUDGETS[reason.effort ?? 'medium'];
  if (budget > 0) {
    budget = Math.max(range.min, Math.min(range.max, budget, maxTokens ? maxTokens - 1 : Infinity));
  }
  return { thinkingBudget: budget, includeThoughts: budget === 0 ? undefined : includeThoughts };
}

// ============================================================================
// Hosted tools
// ============================================================================

/**
 * A provider-run tool as a Gemini tool.
 *
 * - web_search: Grounding with Google Search (`blockedDomains` as
 *   `excludeDomains`, on Vertex AI only; Google Search can't limit itself to domains)
 * - web_fetch: URL context
 * - file_search: File Search over File Search stores (`vectorStoreIds` are
 *   store names, `fileSearchStores/...`)
 * - code_interpreter: code execution
 * - mcp: a remote MCP server over streamable HTTP
 * - image_generation: not a Gemini tool; use an image model instead
 */
export function toHostedTool(tool: HostedTool, vertex = false): Tool {
  switch (tool.type) {
    case 'web_search':
      if (tool.allowedDomains?.length) {
        throw new GoogleError('Google Search grounding can only exclude domains, not limit itself to them');
      }
      if (tool.blockedDomains?.length && !vertex) {
        throw new GoogleError('Google Search grounding excludes domains on Vertex AI only');
      }
      return { googleSearch: tool.blockedDomains?.length ? { excludeDomains: tool.blockedDomains } : {} };
    case 'web_fetch':
      return { urlContext: {} };
    case 'file_search':
      return { fileSearch: { fileSearchStoreNames: tool.vectorStoreIds.map(id => id.startsWith('fileSearchStores/') ? id : `fileSearchStores/${id}`), topK: tool.maxResults } };
    case 'code_interpreter':
      return { codeExecution: {} } as Tool;
    case 'mcp':
      if (tool.allowedTools?.length) {
        throw new GoogleError('Gemini MCP servers can\'t be limited to some of their tools');
      }
      return { mcpServers: [{ name: tool.label, streamableHttpTransport: { url: tool.url, headers: tool.headers } as any }] };
    case 'image_generation':
      throw new GoogleError('Gemini has no image generation tool; ask an image model (e.g. gemini-nano-banana-2.1) with modalities ["image"]');
  }
}

// ============================================================================
// Response
// ============================================================================

/**
 * Finish reasons that mean a safety system stepped in.
 */
const FILTERED = new Set([
  'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT',
  'IMAGE_RECITATION', 'LANGUAGE', 'ESCALATION', 'PUP_LIMITED_DISABLED', 'MODEL_ARMOR',
]);

/**
 * A Gemini finish reason as a @aeye finish reason. `CONTINUATION` (a long
 * decode stopped at the per-request cap) counts as `length`; malformed calls
 * and other failures end like a normal stop, with `finishMessage` kept as
 * the refusal when it explains a filter.
 *
 * @param reason - The candidate's finish reason
 * @param calledTools - Whether the candidate called tools
 */
export function toFinishReason(reason: string | undefined, calledTools: boolean): FinishReason {
  if (calledTools && (!reason || reason === 'STOP')) return 'tool_calls';
  if (!reason) return 'stop';
  if (reason === 'MAX_TOKENS' || reason === 'CONTINUATION') return 'length';
  if (FILTERED.has(reason)) return 'content_filter';
  return calledTools ? 'tool_calls' : 'stop';
}

/**
 * The count of one modality in a token count breakdown.
 */
function modality(details: ModalityTokenCount[] | undefined, name: string): number {
  return (details ?? []).filter(d => d.modality === name).reduce((sum, d) => sum + (d.tokenCount ?? 0), 0);
}

/**
 * Gemini usage as @aeye usage, each token counted once:
 *
 * - input: prompt tokens by modality (text, video and documents as text,
 *   images, audio), plus the prompt tokens of server-side tool use; tokens
 *   read from the cache come out of the text input
 * - output: candidate tokens by modality (text, images, audio), with thought
 *   tokens as reasoning output
 */
export function toUsage(usage: GenerateContentResponseUsageMetadata | undefined): Usage | undefined {
  if (!usage) return undefined;
  const nonZero = (n: number) => (n > 0 ? n : undefined);
  const prompt = usage.promptTokensDetails;
  const imageIn = modality(prompt, 'IMAGE');
  const audioIn = modality(prompt, 'AUDIO');
  const promptTotal = usage.promptTokenCount ?? 0;
  const cached = usage.cachedContentTokenCount ?? 0;
  const cachedAudio = modality(usage.cacheTokensDetails, 'AUDIO');
  const cachedImage = modality(usage.cacheTokensDetails, 'IMAGE');
  const textIn = promptTotal - imageIn - audioIn + (usage.toolUsePromptTokenCount ?? 0) - (cached - cachedAudio - cachedImage);

  const candidates = usage.candidatesTokensDetails;
  const imageOut = modality(candidates, 'IMAGE');
  const audioOut = modality(candidates, 'AUDIO');
  const textOut = (usage.candidatesTokenCount ?? 0) - imageOut - audioOut;

  const result: Usage = {};
  if (textIn > 0 || textOut > 0 || cached > 0) {
    result.text = { input: nonZero(textIn), output: nonZero(textOut), cached: nonZero(cached) };
  }
  if (imageIn - cachedImage > 0 || imageOut > 0) {
    result.image = { input: nonZero(imageIn - cachedImage), tokens: nonZero(imageOut) };
  }
  if (audioIn - cachedAudio > 0 || audioOut > 0) {
    result.audio = { input: nonZero(audioIn - cachedAudio), output: nonZero(audioOut) };
  }
  if (usage.thoughtsTokenCount) {
    result.reasoning = { output: usage.thoughtsTokenCount };
  }
  return result;
}

/**
 * Character index in `text` of a UTF-8 byte offset: grounding segments
 * count bytes, @aeye citations count characters.
 */
export function charIndex(text: string, byteOffset: number): number {
  let bytes = 0;
  let i = 0;
  for (const char of text) {
    if (bytes >= byteOffset) return i;
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    i += char.length;
  }
  return i;
}

/**
 * Sources the response was grounded on (Google Search, Maps, URL context,
 * File Search), with the span of the answer each supports.
 *
 * @param metadata - The candidate's grounding metadata
 * @param text - The whole answer, to turn byte offsets into characters
 */
export function toCitations(metadata: GroundingMetadata | undefined, text: string): Citation[] | undefined {
  const chunks = metadata?.groundingChunks ?? [];
  const source = (index: number) => {
    const chunk = chunks[index];
    const site = chunk?.web ?? chunk?.maps ?? chunk?.retrievedContext ?? chunk?.image;
    const uri = (site as { uri?: string; sourceUri?: string } | undefined)?.uri ?? (site as { sourceUri?: string } | undefined)?.sourceUri;
    return uri ? { url: uri, title: site?.title ?? chunk?.web?.domain } : undefined;
  };
  const cited: Citation[] = [];
  const used = new Set<number>();
  for (const support of metadata?.groundingSupports ?? []) {
    const segment = support.segment;
    for (const index of support.groundingChunkIndices ?? []) {
      const site = source(index);
      if (!site) continue;
      used.add(index);
      cited.push({
        ...site,
        start: segment?.startIndex !== undefined ? charIndex(text, segment.startIndex) : undefined,
        end: segment?.endIndex !== undefined ? charIndex(text, segment.endIndex) : undefined,
      });
    }
  }
  // Sources no span names are still sources
  chunks.forEach((_, index) => {
    const site = source(index);
    if (site && !used.has(index)) cited.push(site);
  });
  return cited.length ? cited : undefined;
}

/**
 * Hosted tool calls a candidate reports, by type: search queries (Gemini 3
 * bills each one; earlier models one per grounded prompt), URL fetches,
 * code runs, and File Search retrievals.
 */
export function hostedToolUsage(candidate: Candidate | undefined, parts: Part[]): Partial<Record<HostedToolType, number>> | undefined {
  const tools: Partial<Record<HostedToolType, number>> = {};
  const grounding = candidate?.groundingMetadata;
  if (grounding?.webSearchQueries?.length) {
    tools.web_search = grounding.webSearchQueries.length;
  } else if (grounding?.groundingChunks?.some(chunk => chunk.web)) {
    tools.web_search = 1;
  }
  const fetched = candidate?.urlContextMetadata?.urlMetadata?.length;
  if (fetched) tools.web_fetch = fetched;
  const runs = parts.filter(part => part.executableCode).length;
  if (runs) tools.code_interpreter = runs;
  if (grounding?.groundingChunks?.some(chunk => chunk.retrievedContext?.fileSearchStore)) tools.file_search = 1;
  return Object.keys(tools).length ? tools : undefined;
}

/**
 * State carried across the chunks of one response: generated tool call ids,
 * how many signatures and server parts were seen, the text so far (for
 * citations) and the last usage reported.
 */
export class ResponseState {
  /** Text of the answer so far */
  text = '';
  /** Signatures seen, to give each its own detail */
  signatures = 0;
  /** Server-side tool parts seen */
  serverParts = 0;
  /** Calls seen */
  calls = 0;
  /** Latest usage (stream chunks repeat it) */
  usage?: GenerateContentResponseUsageMetadata;
  /** Latest candidate with grounding */
  grounding?: Candidate;
  /** Finish reason, when one came */
  finish?: string;
  /** Why it finished, in words, when the API said */
  finishMessage?: string;
  /** Whether a tool was called */
  calledTools = false;
  /** Blocked prompt, when it was */
  blocked?: string;
  /** Tier the response ran on */
  serviceTier?: ServiceTier;
  /** Hosted tool calls */
  tools?: Partial<Record<HostedToolType, number>>;
  /** Audio encoding of spoken output */
  audioFormat?: AudioFormat;

  constructor(readonly idPrefix = 'call') {}

  /** An id for a call that came without one */
  nextCallId(): string {
    return `${this.idPrefix}_${Date.now().toString(36)}_${(this.calls++).toString(36)}`;
  }
}

/**
 * A reasoning detail holding one thought signature, keyed to where it goes
 * back: a function call (`fc:<call id>`) or the text (`text:<n>`).
 */
function signatureDetail(key: string, signature: string): Reasoning {
  return { provider: GOOGLE_PROVIDER, details: [{ id: key, type: 'reasoning.encrypted', format: GEMINI_REASONING_FORMAT, data: signature }] };
}

/**
 * The audio encoding of an audio MIME type the API returned.
 */
export function audioFormatOf(mimeType: string | undefined): AudioFormat | undefined {
  if (!mimeType) return undefined;
  if (/wav/i.test(mimeType)) return 'wav';
  if (/l16|pcm/i.test(mimeType)) return 'pcm';
  if (/mp3|mpeg/i.test(mimeType)) return 'mp3';
  if (/opus|ogg/i.test(mimeType)) return 'opus';
  if (/aac/i.test(mimeType)) return 'aac';
  if (/flac/i.test(mimeType)) return 'flac';
  return undefined;
}

/**
 * What one response (or stream chunk) contributes, as chunks: text,
 * thought summaries, thought signatures, tool calls (named, argued and
 * finished at once: Gemini sends each call whole), images, audio, and the
 * server-side tool parts kept for replay. Usage, citations and the finish
 * reason come from `endChunk` once the response is complete.
 */
export function responseChunks(response: GenerateContentResponse, state: ResponseState): Chunk[] {
  const chunks: Chunk[] = [];
  if (response.usageMetadata) state.usage = response.usageMetadata;
  if (response.promptFeedback?.blockReason) {
    state.blocked = response.promptFeedback.blockReasonMessage || `The prompt was blocked (${response.promptFeedback.blockReason})`;
  }
  const tier = (response as { usageMetadata?: { serviceTier?: string } }).usageMetadata?.serviceTier;
  if (tier) state.serviceTier = tier === 'priority' ? 'fast' : tier === 'flex' ? 'flex' : 'default';
  const candidate = response.candidates?.[0];
  if (!candidate) return chunks;
  if (candidate.finishReason) state.finish = candidate.finishReason;
  if (candidate.finishMessage) state.finishMessage = candidate.finishMessage;
  if (candidate.groundingMetadata || candidate.urlContextMetadata) state.grounding = candidate;

  const parts = candidate.content?.parts ?? [];
  for (const part of parts) {
    if (part.functionCall) {
      const call: ToolCall = {
        id: part.functionCall.id || state.nextCallId(),
        name: part.functionCall.name ?? '',
        arguments: JSON.stringify(part.functionCall.args ?? {}),
      };
      state.calledTools = true;
      chunks.push({ toolCallNamed: call, toolCallArguments: call, toolCall: call });
      if (part.thoughtSignature) chunks.push({ reasoning: signatureDetail(`fc:${call.id}`, part.thoughtSignature) });
      continue;
    }
    if (part.toolCall || part.toolResponse || part.executableCode || part.codeExecutionResult) {
      // Server-side tool use the model needs back to keep its context
      const index = state.serverParts++;
      chunks.push({ reasoning: { provider: GOOGLE_PROVIDER, details: [{ id: `part:${index}`, type: 'google.part', format: GEMINI_REASONING_FORMAT, index, data: JSON.stringify(part) }] } });
      continue;
    }
    if (part.thought) {
      if (part.text) {
        chunks.push({ reasoning: { content: part.text, provider: GOOGLE_PROVIDER, details: [{ type: 'reasoning.text', format: GEMINI_REASONING_FORMAT, index: 0, text: part.text }] } });
      }
      // Thought images (image models drafting) aren't the answer
    } else if (part.text !== undefined && part.text !== '') {
      state.text += part.text;
      chunks.push({ content: part.text });
    } else if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType ?? '';
      if (mime.startsWith('image/')) {
        chunks.push({ images: [{ b64_json: part.inlineData.data, url: `data:${mime};base64,${part.inlineData.data}` }] });
      } else if (mime.startsWith('audio/')) {
        state.audioFormat = audioFormatOf(mime) ?? state.audioFormat;
        chunks.push({ audio: { data: part.inlineData.data, format: state.audioFormat } });
      }
    } else if (part.fileData?.fileUri && (part.fileData.mimeType ?? '').startsWith('image/')) {
      chunks.push({ images: [{ url: part.fileData.fileUri }] });
    }
    if (part.thoughtSignature) {
      chunks.push({ reasoning: signatureDetail(`text:${state.signatures++}`, part.thoughtSignature) });
    }
  }
  return chunks;
}

/**
 * What a finished response contributes beyond its parts: why it stopped
 * (or that the prompt was blocked), usage, citations, hosted tool use and
 * the tier it ran on.
 */
export function endChunk(state: ResponseState, parts: Part[] = []): Chunk {
  const usage = toUsage(state.usage);
  const tools = hostedToolUsage(state.grounding, parts);
  const merged: Usage | undefined = tools ? { ...usage, tools } : usage;
  if (state.blocked) {
    return { finishReason: 'content_filter', refusal: state.blocked, usage: merged, serviceTier: state.serviceTier };
  }
  const finishReason = toFinishReason(state.finish, state.calledTools);
  return {
    finishReason,
    lengthReason: finishReason === 'length' ? 'output' : undefined,
    refusal: finishReason === 'content_filter' ? `The response was blocked (${state.finish})${state.finishMessage ? `: ${state.finishMessage}` : ''}` : undefined,
    usage: merged,
    citations: toCitations(state.grounding?.groundingMetadata, state.text),
    serviceTier: state.serviceTier,
  };
}

/**
 * Every part of a response's first candidate, for counting hosted tool runs
 * at the end of a stream.
 */
export function candidateParts(response: GenerateContentResponse | undefined): Part[] {
  return response?.candidates?.[0]?.content?.parts ?? [];
}

// ============================================================================
// Replay
// ============================================================================

/**
 * Gemini's thought signatures and server-side tool parts from an earlier
 * turn, ready to put back into its parts: signatures by function call id,
 * the last text signature, and the server parts in order. Reasoning from
 * another provider has none.
 */
export interface ReplayedReasoning {
  calls: Map<string, string>;
  text?: string;
  serverParts: Part[];
}

/**
 * The parts of an earlier turn's reasoning that go back to Gemini.
 */
export function replayReasoning(details: ReasoningDetail[] | undefined): ReplayedReasoning {
  const replay: ReplayedReasoning = { calls: new Map(), serverParts: [] };
  for (const detail of details ?? []) {
    if (detail.format !== GEMINI_REASONING_FORMAT || !detail.data) continue;
    if (detail.type === 'google.part') {
      try {
        replay.serverParts.push(JSON.parse(detail.data));
      } catch {
        // A damaged part is left out
      }
    } else if (detail.id?.startsWith('fc:')) {
      replay.calls.set(detail.id.slice(3), detail.data);
    } else if (detail.id?.startsWith('text:')) {
      replay.text = detail.data;
    }
  }
  return replay;
}
