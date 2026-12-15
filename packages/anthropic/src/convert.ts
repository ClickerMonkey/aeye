/**
 * Mapping between @aeye chat shapes and the Anthropic Messages API.
 *
 * Output content blocks map one at a time into core `Chunk`s, so a complete
 * response is its blocks' chunks folded together (`getResponseFromChunks`),
 * and a stream reuses the same mapping as its blocks complete.
 */

import { clampReasoningEffort, type ModelInfo } from '@aeye/ai';
import {
  type Chunk,
  type Citation,
  describeTool,
  type FinishReason,
  forcesTool,
  type HostedTool,
  type Message,
  type MessageContent,
  type Reason,
  type Reasoning,
  type ReasoningEffort,
  replaysTo,
  type Request,
  sentOutput,
  sentTools,
  type ServiceTier,
  toBase64,
  toText,
  type ToolCall,
  type Usage,
} from '@aeye/core';
import type Anthropic from '@anthropic-ai/sdk';
import type { AnthropicExtraPricing, ClaudeModelTraits } from './models.js';
import { ProviderError } from './types.js';

type ContentBlockParam = Anthropic.Messages.ContentBlockParam;
type TextBlockParam = Anthropic.Messages.TextBlockParam;
type ImageBlockParam = Anthropic.Messages.ImageBlockParam;
type DocumentBlockParam = Anthropic.Messages.DocumentBlockParam;
type MessageParam = Anthropic.Messages.MessageParam;
type ToolUnion = Anthropic.Messages.ToolUnion;
type ToolChoice = Anthropic.Messages.ToolChoice;
type CacheControl = Anthropic.Messages.CacheControlEphemeral;
type ThinkingConfig = Anthropic.Messages.ThinkingConfigParam;
type ContentBlock = Anthropic.Messages.ContentBlock;
type WireUsage = Anthropic.Messages.Usage;

/**
 * The provider name, which marks the reasoning this provider produces so
 * other providers don't replay it.
 */
export const ANTHROPIC_PROVIDER = 'anthropic';

/**
 * The `ReasoningDetail.format` of thinking blocks from the Messages API,
 * which round-trip back to it in later turns.
 */
export const ANTHROPIC_REASONING_FORMAT = 'anthropic-messages-v1';

/**
 * The most `cache_control` breakpoints one request takes.
 */
export const MAX_CACHE_BREAKPOINTS = 4;

/**
 * An uploaded file (Files API) referenced by its id.
 */
const FILE_ID = /^file_[A-Za-z0-9_-]{8,}$/;

/**
 * Image types the Messages API accepts.
 */
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
type ImageType = typeof IMAGE_TYPES[number];

/**
 * Document types sent as plain text documents.
 */
const TEXT_TYPES = /^(text\/|application\/(json|xml|x-yaml|yaml|csv|javascript|x-ndjson|ld\+json))/;

/**
 * File extensions and short format names to MIME types.
 */
const EXTENSIONS: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', txt: 'text/plain', text: 'text/plain', md: 'text/markdown', markdown: 'text/markdown',
  csv: 'text/csv', html: 'text/html', htm: 'text/html', xml: 'application/xml', json: 'application/json',
  yaml: 'application/yaml', yml: 'application/yaml', js: 'text/javascript', ts: 'text/plain', py: 'text/plain',
};

// ============================================================================
// Request content
// ============================================================================

/**
 * The MIME type a format name or MIME type stands for.
 */
function mimeOf(format: string | undefined): string | undefined {
  if (!format) return undefined;
  const lower = format.toLowerCase();
  return lower.includes('/') ? (lower === 'image/jpg' ? 'image/jpeg' : lower) : EXTENSIONS[lower.replace(/^\./, '')];
}

/**
 * The extension of a file name or URL path, if any.
 */
function extension(path: string | undefined): string | undefined {
  return path ? /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(path)?.[1]?.toLowerCase() : undefined;
}

/**
 * The type the leading bytes of a file give away.
 */
function sniff(bytes: Buffer): string | undefined {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return undefined;
}

/**
 * Where a part's media is: an http(s) URL to pass on, an uploaded file, or
 * the bytes as base64 with their type.
 */
type Media =
  | { kind: 'url'; url: string; mime?: string }
  | { kind: 'file'; id: string }
  | { kind: 'data'; data: string; mime?: string };

/**
 * A part's media, its type taken from (in order) the part's format, the
 * data URL, the name or URL's extension, and the bytes themselves.
 */
async function toMedia(part: MessageContent): Promise<Media> {
  const content = part.content;
  const uri = content instanceof URL ? content.href : typeof content === 'string' ? content : undefined;
  if (uri && FILE_ID.test(uri)) {
    return { kind: 'file', id: uri };
  }
  if (uri && /^https?:\/\//i.test(uri)) {
    return { kind: 'url', url: uri, mime: mimeOf(part.format) ?? mimeOf(extension(part.name)) ?? mimeOf(extension(uri)) };
  }
  const [, wireMime, data = ''] = /^data:([^;,]*)(?:;[^,]*)?,(.*)$/s.exec(await toBase64(content, mimeOf(part.format))) ?? [];
  const named = mimeOf(part.format) ?? (wireMime && wireMime !== 'application/octet-stream' ? wireMime : undefined) ?? mimeOf(extension(part.name)) ?? mimeOf(extension(uri));
  return { kind: 'data', data, mime: named ?? sniff(Buffer.from(data.slice(0, 32), 'base64')) };
}

/**
 * A note standing in for content the API can't take.
 */
function note(part: MessageContent, who: string, why: string): TextBlockParam {
  return { type: 'text', text: `${part.type[0].toUpperCase()}${part.type.slice(1)} content sent by ${who} ${why}.` };
}

/**
 * One message part as a content block, or a note in its place.
 */
async function toPartBlock(part: MessageContent, who: string): Promise<TextBlockParam | ImageBlockParam | DocumentBlockParam | undefined> {
  if (part.type === 'text') {
    const text = await toText(part.content).catch(() => `Text content sent by ${who} could not be read.`);
    return text ? { type: 'text', text } : undefined;
  }
  if (part.type === 'audio' || part.type === 'video') {
    return note(part, who, 'was left out: Claude does not take ' + part.type);
  }
  const media = await toMedia(part).catch(() => undefined);
  if (!media) {
    return note(part, who, 'could not be read');
  }
  if (part.type === 'image') {
    if (media.kind === 'file') return { type: 'image', source: { type: 'file', file_id: media.id } };
    if (media.kind === 'url') return { type: 'image', source: { type: 'url', url: media.url } };
    const mime = media.mime as ImageType | undefined;
    return mime && IMAGE_TYPES.includes(mime)
      ? { type: 'image', source: { type: 'base64', media_type: mime, data: media.data } }
      : note(part, who, `was left out: ${media.mime ?? 'its type'} is not an image type Claude takes (JPEG, PNG, GIF, WebP)`);
  }
  // A file: a PDF, or text, or an uploaded file
  const title = part.name ? { title: part.name } : {};
  if (media.kind === 'file') {
    return { type: 'document', source: { type: 'file', file_id: media.id }, ...title };
  }
  if (media.kind === 'url') {
    if (!media.mime || media.mime === 'application/pdf') {
      return { type: 'document', source: { type: 'url', url: media.url }, ...title };
    }
    if (TEXT_TYPES.test(media.mime)) {
      const text = await toText(media.url).catch(() => undefined);
      return text === undefined ? note(part, who, 'could not be read') : { type: 'document', source: { type: 'text', media_type: 'text/plain', data: text }, ...title };
    }
    return note(part, who, `was left out: ${media.mime} documents aren't supported (PDF and plain text are)`);
  }
  if (media.mime === 'application/pdf') {
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: media.data }, ...title };
  }
  if (!media.mime || TEXT_TYPES.test(media.mime)) {
    return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: Buffer.from(media.data, 'base64').toString('utf8') }, ...title };
  }
  if (media.mime.startsWith('image/')) {
    return toPartBlock({ ...part, type: 'image' }, who);
  }
  return note(part, who, `was left out: ${media.mime} documents aren't supported (PDF and plain text are)`);
}

/**
 * Message content as content blocks, each part marked as a cache
 * breakpoint carrying `cache_control`.
 */
export async function toContentBlocks(content: string | MessageContent[], who: string, cache: CacheControl): Promise<Array<TextBlockParam | ImageBlockParam | DocumentBlockParam>> {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  const blocks = await Promise.all(content.map(async part => {
    const block = await toPartBlock(part, who);
    return block && part.cacheBreakpoint ? { ...block, cache_control: cache } : block;
  }));
  return blocks.filter((block): block is NonNullable<typeof block> => !!block);
}

/**
 * Reasoning from an earlier Messages API response as thinking blocks, which
 * Claude needs back unmodified, signature and all, while it uses tools.
 * Unsigned text can't be verified, so it isn't replayed.
 */
export function toThinkingBlocks(reasoning: Reasoning | undefined): ContentBlockParam[] {
  if (!replaysTo(reasoning, ANTHROPIC_PROVIDER)) {
    return [];
  }
  return (reasoning.details ?? []).flatMap((detail): ContentBlockParam[] =>
    detail.format !== ANTHROPIC_REASONING_FORMAT ? []
    : detail.data ? [{ type: 'redacted_thinking', data: detail.data }]
    : detail.signature ? [{ type: 'thinking', thinking: detail.text ?? '', signature: detail.signature }]
    : []
  );
}

/**
 * Tool call arguments as a tool input, kept as raw text when they aren't
 * an object.
 */
function toToolInput(args: string): Record<string, unknown> {
  try {
    const value = JSON.parse(args || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : { value };
  } catch {
    return { _raw: args };
  }
}

/**
 * The messages and system prompt of a request.
 */
export interface ConvertedMessages {
  system: TextBlockParam[];
  messages: MessageParam[];
}

/**
 * Convert a request's messages:
 *
 * - system messages before the conversation become the system prompt; ones
 *   inside it go as mid-conversation system messages where the model takes
 *   them and the API allows them there (after a user turn, before an
 *   assistant turn or last), and join the system prompt otherwise;
 * - tool results become `tool_result` blocks in a user turn, a failure
 *   flagged `is_error`;
 * - assistant turns replay their thinking (once per turn), then their text,
 *   then their tool calls;
 * - consecutive turns of one role are merged, as the API expects.
 *
 * @param messages - The request's messages.
 * @param traits - What the model takes.
 * @param cache - The cache control a breakpoint carries.
 */
export async function toMessages(messages: Message[], traits: Pick<ClaudeModelTraits, 'midConversationSystem'>, cache: CacheControl): Promise<ConvertedMessages> {
  const system: TextBlockParam[] = [];
  const out: MessageParam[] = [];
  const replayed = new Set<Reasoning>();
  const push = (role: 'user' | 'assistant', content: ContentBlockParam[]) => {
    if (!content.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content = [...last.content as ContentBlockParam[], ...content];
    } else {
      out.push({ role, content } as MessageParam);
    }
  };
  const textOnly = (blocks: ContentBlockParam[]) => blocks.filter((b): b is TextBlockParam => b.type === 'text');

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    switch (msg.role) {
      case 'system': {
        const blocks = textOnly(await toContentBlocks(msg.content, msg.name || 'system', cache));
        const next = messages.slice(i + 1).find(m => m.role !== 'system');
        const placeable = traits.midConversationSystem && out.length > 0 && out[out.length - 1].role === 'user' && (!next || next.role === 'assistant');
        if (placeable && blocks.length) {
          out.push({ role: 'system', content: blocks });
        } else {
          system.push(...blocks);
        }
        break;
      }
      case 'user':
        push('user', await toContentBlocks(msg.content, msg.name || 'user', cache));
        break;
      case 'tool': {
        const content = await toContentBlocks(msg.content, msg.name || 'tool', cache);
        const cached = content.some(block => block.cache_control);
        const stripped = content.map(({ cache_control, ...block }) => block);
        push('user', [{
          type: 'tool_result',
          tool_use_id: msg.toolCallId ?? '',
          ...(stripped.length ? { content: stripped as Anthropic.Messages.ToolResultBlockParam['content'] } : {}),
          ...(msg.failure ? { is_error: true } : {}),
          ...(cached ? { cache_control: cache } : {}),
        }]);
        break;
      }
      case 'assistant': {
        const reasoning = msg.reasoning && !replayed.has(msg.reasoning) ? msg.reasoning : undefined;
        if (reasoning) replayed.add(reasoning);
        const text = textOnly(await toContentBlocks(msg.content, msg.name || 'assistant', cache)).filter(b => b.text);
        const calls = (msg.toolCalls ?? []).map((tc): ContentBlockParam => ({ type: 'tool_use', id: tc.id, name: tc.name, input: toToolInput(tc.arguments) }));
        push('assistant', [...toThinkingBlocks(reasoning), ...text, ...calls]);
        break;
      }
    }
  }

  if (!out.some(m => m.role === 'user')) {
    out.unshift({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });
  }
  return { system, messages: out };
}

/**
 * Keeps the last `max` cache breakpoints (later ones cover more of the
 * prompt), removing earlier ones: the API takes at most four.
 *
 * @param blocks - Every block that can carry `cache_control`, in prompt order.
 */
export function limitCacheBreakpoints(blocks: Array<{ cache_control?: CacheControl | null }>, max = MAX_CACHE_BREAKPOINTS): void {
  const marked = blocks.filter(block => block.cache_control);
  for (const block of marked.slice(0, Math.max(0, marked.length - max))) {
    delete block.cache_control;
  }
}

/**
 * The blocks of a request that can carry `cache_control`, in prompt order:
 * tools, then the system prompt, then messages.
 */
export function cacheableBlocks(tools: ToolUnion[] | undefined, system: TextBlockParam[], messages: MessageParam[]): Array<{ cache_control?: CacheControl | null }> {
  return [
    ...(tools ?? []) as Array<{ cache_control?: CacheControl | null }>,
    ...system,
    ...messages.flatMap(m => typeof m.content === 'string' ? [] : m.content as Array<{ cache_control?: CacheControl | null }>),
  ];
}

// ============================================================================
// Tools
// ============================================================================

/**
 * The beta header MCP servers need.
 */
export const MCP_BETA = 'mcp-client-2025-11-20';

/**
 * Tools, the MCP servers they reach, and the beta headers they need.
 */
export interface ConvertedTools {
  tools?: ToolUnion[];
  toolChoice?: ToolChoice;
  mcpServers?: Array<Record<string, unknown>>;
  betas: string[];
  /** Whether the choice forces a tool call */
  forced: boolean;
}

/**
 * A hosted tool as an Anthropic server tool.
 *
 * @param dynamic - The model takes the dynamic-filtering web tools.
 */
function toServerTool(tool: HostedTool, dynamic: boolean, provider: string): ToolUnion | undefined {
  switch (tool.type) {
    case 'web_search': {
      const domains = { allowed_domains: tool.allowedDomains, blocked_domains: tool.blockedDomains };
      return dynamic
        ? { type: 'web_search_20260318', name: 'web_search', ...domains }
        : { type: 'web_search_20250305', name: 'web_search', ...domains } as ToolUnion;
    }
    case 'web_fetch':
      return dynamic
        ? { type: 'web_fetch_20260318', name: 'web_fetch' }
        : { type: 'web_fetch_20250910', name: 'web_fetch' } as ToolUnion;
    case 'code_interpreter':
      return { type: 'code_execution_20260521', name: 'code_execution' } as ToolUnion;
    case 'mcp':
      return undefined;
    default:
      throw new ProviderError(provider, `Claude has no hosted ${tool.type} tool`);
  }
}

/**
 * Convert a request's tools and tool choice:
 *
 * - each tool goes as planned (`sentTools`), strict when the plan rendered
 *   it strict; a free-text tool goes as its one-field function with any
 *   grammar in its description; a deferred tool loads through tool search;
 * - hosted tools become server tools (web search and fetch, code
 *   execution), and MCP servers go in `mcp_servers` with a toolset each;
 * - `required` is `any`, a named tool is `tool`, and `toolsOneAtATime`
 *   disables parallel calls. A model that rejects forced tool use is sent
 *   only the tools it must pick from, with `auto`.
 *
 * @param request - The request, planned, with only its allowed tools.
 * @param traits - What the model takes.
 */
export function toTools(request: Request, traits: Pick<ClaudeModelTraits, 'forcedToolChoice' | 'dynamicWebTools'>, provider: string): ConvertedTools {
  const betas: string[] = [];
  const choice = request.toolChoice;
  const forcedWanted = forcesTool(choice);
  const named = typeof choice === 'object' && 'tool' in choice ? choice.tool : undefined;
  const narrow = forcedWanted && !traits.forcedToolChoice && named;

  const definitions = sentTools(request).filter(tool => !narrow || tool.name === named);
  const deferred = definitions.some(tool => tool.definition?.defer);
  const functions: ToolUnion[] = definitions.map((tool): ToolUnion => ({
    name: tool.name,
    description: tool.definition ? describeTool(tool.definition) : tool.description,
    input_schema: tool.parameters as Anthropic.Messages.Tool.InputSchema,
    ...(tool.strict ? { strict: true } : {}),
    ...(deferred && tool.definition?.defer ? { defer_loading: true } : {}),
  }));
  if (deferred) {
    functions.push({ type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25' } as ToolUnion);
  }

  const hosted = request.hostedTools ?? [];
  const server = hosted.flatMap(tool => {
    const converted = toServerTool(tool, traits.dynamicWebTools, provider);
    return converted ? [converted] : [];
  });
  const mcp = hosted.filter((tool): tool is Extract<HostedTool, { type: 'mcp' }> => tool.type === 'mcp');
  const mcpServers = mcp.map(server => ({
    type: 'url',
    url: server.url,
    name: server.label,
    ...(server.headers?.Authorization ? { authorization_token: server.headers.Authorization.replace(/^Bearer\s+/i, '') } : {}),
  }));
  const toolsets = mcp.map(server => ({
    type: 'mcp_toolset',
    mcp_server_name: server.label,
    ...(server.allowedTools?.length ? {
      default_config: { enabled: false },
      configs: Object.fromEntries(server.allowedTools.map(name => [name, { enabled: true }])),
    } : {}),
  }) as unknown as ToolUnion);
  if (mcp.length) {
    betas.push(MCP_BETA);
  }

  const tools = [...functions, ...server, ...toolsets];
  if (!tools.length) {
    return { betas, forced: false };
  }

  const parallel = request.toolsOneAtATime ? { disable_parallel_tool_use: true } : {};
  const forced = forcedWanted && traits.forcedToolChoice && functions.length > 0;
  const toolChoice: ToolChoice | undefined =
    choice === 'none' ? { type: 'none' }
    : forced && named ? { type: 'tool', name: named, ...parallel }
    : forced ? { type: 'any', ...parallel }
    : request.toolsOneAtATime ? { type: 'auto', ...parallel }
    : undefined;

  return { tools, toolChoice, mcpServers: mcpServers.length ? mcpServers : undefined, betas, forced };
}

// ============================================================================
// Thinking and output
// ============================================================================

/**
 * Thinking budgets by effort, for models that take a budget.
 */
const THINKING_BUDGETS: Record<ReasoningEffort, number> = {
  none: 0,
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 32768,
  max: 65536,
};

/**
 * How a request's reasoning is sent.
 */
export interface ThinkingRequest {
  thinking?: ThinkingConfig;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** `max_tokens`, raised when a thinking budget needs room */
  maxTokens: number;
}

/**
 * Map `Request.reason` for the model:
 *
 * - `always` models (Opus 5.5, Fable, Mythos) can't stop thinking: effort is
 *   the control, and `none` is the lowest effort;
 * - `default` models think unless told not to: `none` sends `disabled` (or
 *   `between_tools` on Claude Sonnet 5.5) at an effort that allows it;
 * - `adaptive` models (Opus 4.6–4.8, Sonnet 4.6) think when asked;
 * - `budget` models (4.5 and earlier) take a `budget_tokens` from
 *   `maxTokens` or the effort, under `max_tokens`, and can't think on a
 *   turn that forces a tool.
 *
 * The thinking shows as a summary unless `exclude` asks to leave it out.
 * Effort is clamped to what the model accepts.
 *
 * @param traits - What the model takes.
 * @param reason - The reasoning asked for.
 * @param efforts - The efforts the model accepts, when known.
 * @param maxTokens - `max_tokens` before reasoning.
 * @param forced - Whether the turn forces a tool call.
 * @param maxOutput - The model's output limit, which a raised `max_tokens` stays under.
 */
export function toThinking(traits: Pick<ClaudeModelTraits, 'thinking' | 'thinkingOff'>, reason: Reason | undefined, efforts: ReasoningEffort[] | undefined, maxTokens: number, forced: boolean, maxOutput?: number): ThinkingRequest {
  if (!reason) {
    return { maxTokens };
  }
  const display = reason.exclude ? 'omitted' : 'summarized';
  const off = reason.effort === 'none';
  const effortOf = (effort: ReasoningEffort | undefined, accepted = efforts) => {
    if (!effort || (!accepted?.length && (effort === 'none' || effort === 'minimal'))) {
      return effort === 'minimal' ? 'low' : undefined;
    }
    const clamped = clampReasoningEffort(effort, accepted?.filter(e => e !== 'none' && e !== 'minimal'));
    return clamped === 'none' || clamped === 'minimal' ? 'low' : clamped;
  };

  switch (traits.thinking) {
    case 'always':
      return { maxTokens, thinking: { type: 'adaptive', display }, effort: effortOf(off ? 'low' : reason.effort) };
    case 'default':
      if (off) {
        return traits.thinkingOff
          ? { maxTokens, thinking: { type: traits.thinkingOff }, effort: undefined }
          : { maxTokens, thinking: { type: 'adaptive', display }, effort: effortOf('low') };
      }
      return { maxTokens, thinking: { type: 'adaptive', display }, effort: effortOf(reason.effort) };
    case 'adaptive':
      return off
        ? { maxTokens, thinking: { type: 'disabled' } }
        : { maxTokens, thinking: { type: 'adaptive', display }, effort: effortOf(reason.effort) };
    case 'budget': {
      const effort = efforts?.length ? effortOf(reason.effort) : undefined;
      if (off || forced) {
        return { maxTokens, effort: off ? undefined : effort };
      }
      const budget = Math.max(1024, reason.maxTokens ?? THINKING_BUDGETS[reason.effort ?? 'medium']);
      const room = budget + Math.max(1024, Math.min(maxTokens, 8192));
      const raised = Math.min(Math.max(maxTokens, room), maxOutput ?? Number.MAX_SAFE_INTEGER);
      const fitted = Math.min(budget, raised - 1);
      return fitted >= 1024
        ? { maxTokens: raised, thinking: { type: 'enabled', budget_tokens: fitted, display }, effort }
        : { maxTokens, effort };
    }
  }
}

/**
 * The structured output a planned request sends, as `output_config.format`.
 * Only a schema the plan rendered strict goes: the API compiles every
 * output schema, so a looser one goes in the prompt instead.
 */
export function toOutputFormat(request: Request): Anthropic.Messages.JSONOutputFormat | undefined {
  const output = sentOutput(request);
  return output?.strict ? { type: 'json_schema', schema: output.schema as Record<string, unknown> } : undefined;
}

/**
 * The instruction that asks for JSON when the request wants JSON without a
 * schema: the API has no JSON mode, and compiles every schema it is sent.
 */
export const JSON_INSTRUCTION = 'Respond with only a single valid JSON value: no markdown fences and no text before or after it.';

/**
 * A request's service tier as the API's: `auto` uses priority capacity when
 * the account has it, `default` keeps to standard capacity. `fast` is a
 * speed (fast mode), not a tier, and `flex` has no equivalent.
 */
export function toWireServiceTier(tier: ServiceTier | undefined): 'auto' | 'standard_only' | undefined {
  return tier === 'auto' || tier === 'scale' ? 'auto' : tier === 'default' ? 'standard_only' : undefined;
}

// ============================================================================
// Response
// ============================================================================

/**
 * Map a stop reason. A refusal is its own reason; running out of context
 * ends the response like running out of tokens.
 */
export function toFinishReason(stopReason: string | null | undefined): FinishReason {
  switch (stopReason) {
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'refusal':
      return 'refusal';
    default:
      return 'stop';
  }
}

/**
 * The tier a response ran on: priority capacity, standard, or fast mode.
 */
export function toServiceTier(usage: Pick<WireUsage, 'service_tier' | 'speed'> | undefined): ServiceTier | undefined {
  if (usage?.speed === 'fast') return 'fast';
  return usage?.service_tier === 'priority' ? 'scale' : usage?.service_tier === 'standard' ? 'default' : undefined;
}

/**
 * Token counts as the API reports them, some only on the final message.
 */
export type UsageCounts = Partial<Pick<WireUsage, 'input_tokens' | 'output_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens' | 'cache_creation' | 'output_tokens_details' | 'server_tool_use' | 'service_tier' | 'speed'>>;

/**
 * Usage from the API's token counts. Input excludes cache reads and writes
 * (the API reports them apart); thinking tokens come out of the output as
 * reasoning; web searches and fetches count as hosted tool calls.
 */
export function toUsage(usage: UsageCounts | undefined): Usage | undefined {
  if (!usage) return undefined;
  const thinking = usage.output_tokens_details?.thinking_tokens ?? 0;
  const nonZero = (n: number | null | undefined) => n ? n : undefined;
  const result: Usage = {
    text: {
      input: usage.input_tokens ?? 0,
      output: Math.max(0, (usage.output_tokens ?? 0) - thinking),
      cached: nonZero(usage.cache_read_input_tokens),
      cacheWrite: nonZero(usage.cache_creation_input_tokens),
    },
  };
  if (thinking) {
    result.reasoning = { output: thinking };
  }
  const searches = usage.server_tool_use?.web_search_requests ?? 0;
  const fetches = usage.server_tool_use?.web_fetch_requests ?? 0;
  if (searches || fetches) {
    result.tools = { ...(searches ? { web_search: searches } : {}), ...(fetches ? { web_fetch: fetches } : {}) };
  }
  return result;
}

/**
 * The dollar cost of a response from the model's prices (overrides
 * included, as the registry applies them), so the cases the generic formula
 * (`ModelInfo.pricing` times `Usage`) can't price come out right: 1-hour
 * cache writes, a long prompt on a model that charges more for one (Claude
 * Haiku 5.5), fast mode, and the batch discount. Undefined when the model's
 * prices aren't known.
 *
 * @param usage - The API's token counts.
 * @param info - The model, with its prices.
 * @param batch - Whether the request ran in a batch (half price).
 */
export function claudeCost(usage: UsageCounts | undefined, info: ModelInfo | undefined, batch = false): number | undefined {
  const text = info?.pricing.text;
  if (!usage || !info || !text?.input || !text.output) return undefined;
  const extra: AnthropicExtraPricing = info.providerOptions?.anthropic?.pricing ?? {};
  const hour = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  const read = usage.cache_read_input_tokens ?? 0;
  const input = usage.input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const long = extra.longContext && input + read + write > extra.longContext.threshold ? extra.longContext : undefined;
  const fast = usage.speed === 'fast' && extra.fast ? extra.fast : undefined;

  const base = long ?? { input: text.input, output: text.output, cached: text.cached ?? text.input * 0.1, cacheWrite: text.cacheWrite ?? text.input * 1.25, cacheWrite1h: extra.cacheWrite1h ?? text.input * 2 };
  // Fast mode scales every input price with the input rate
  const scale = fast ? fast.input / base.input : 1;
  const tokens = (
    input * base.input * scale +
    read * base.cached * scale +
    (write - hour) * base.cacheWrite * scale +
    hour * base.cacheWrite1h * scale +
    output * (fast?.output ?? base.output)
  ) / 1_000_000;
  const tools = info.pricing.tools ?? {};
  const calls = (usage.server_tool_use?.web_search_requests ?? 0) * (tools.web_search ?? 0) + (usage.server_tool_use?.web_fetch_requests ?? 0) * (tools.web_fetch ?? 0);
  return tokens * (batch ? 0.5 : 1) + calls;
}

/**
 * Reasoning from a thinking or redacted thinking block at a content index.
 * Text and its signature share a detail, and redacted thinking keeps its
 * data, so the blocks can be replayed.
 */
export function toReasoning(part: { thinking?: string; signature?: string; data?: string }, index: number): Reasoning {
  return {
    content: part.thinking || undefined,
    provider: ANTHROPIC_PROVIDER,
    details: [{
      type: part.data !== undefined ? 'reasoning.encrypted' : 'reasoning.text',
      format: ANTHROPIC_REASONING_FORMAT,
      index,
      text: part.data !== undefined ? undefined : part.thinking ?? '',
      signature: part.signature,
      data: part.data,
    }],
  };
}

/**
 * Web sources a text block cites, spanning the block's text in the response
 * content. Citations of documents have no URL, so they aren't reported.
 *
 * @param start - Where the block's text starts in the response content.
 */
export function toCitations(citations: Anthropic.Messages.TextCitation[] | null | undefined, start: number, end: number): Citation[] | undefined {
  const web = (citations ?? []).flatMap((c): Citation[] =>
    c.type === 'web_search_result_location' ? [{ url: c.url, title: c.title ?? undefined, start, end }]
    : c.type === 'search_result_location' && /^https?:\/\//.test(c.source) ? [{ url: c.source, title: c.title ?? undefined, start, end }]
    : []
  );
  return web.length ? web : undefined;
}

/**
 * What one output content block contributes to the response. Tools the API
 * runs itself (server tool use and its results) aren't the caller's to run.
 *
 * @param offset - Where the block's text starts in the response content.
 */
export function contentBlockChunk(block: ContentBlock, index: number, offset: number): Chunk {
  switch (block.type) {
    case 'text':
      return { content: block.text, citations: toCitations(block.citations, offset, offset + block.text.length) };
    case 'tool_use':
      return { toolCall: { id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) } };
    case 'thinking':
      return { reasoning: toReasoning({ thinking: block.thinking, signature: block.signature }, index) };
    case 'redacted_thinking':
      return { reasoning: toReasoning({ data: block.data }, index) };
    default:
      return {};
  }
}

/**
 * What a complete message contributes: its blocks, then why it stopped,
 * usage and the tier it ran on.
 *
 * @param offset - How much response content came before this message (a
 *   continued turn).
 */
export function messageChunks(message: Anthropic.Messages.Message, offset = 0, index = 0): Chunk[] {
  const chunks: Chunk[] = [];
  let at = offset;
  message.content.forEach((block, i) => {
    const chunk = contentBlockChunk(block, index + i, at);
    at += chunk.content?.length ?? 0;
    chunks.push(chunk);
  });
  chunks.push(endChunk(message));
  return chunks;
}

/**
 * The end of a message: finish reason, refusal, usage and tier.
 */
export function endChunk(message: Pick<Anthropic.Messages.Message, 'stop_reason' | 'stop_details' | 'usage'>): Chunk {
  const refusal = message.stop_reason === 'refusal'
    ? message.stop_details?.explanation ?? (message.stop_details?.category ? `Declined (${message.stop_details.category})` : 'Declined')
    : undefined;
  return {
    finishReason: toFinishReason(message.stop_reason),
    lengthReason: message.stop_reason === 'max_tokens' ? 'output' : message.stop_reason === 'model_context_window_exceeded' ? 'context' : undefined,
    refusal,
    usage: toUsage(message.usage),
    serviceTier: toServiceTier(message.usage),
  };
}

// ============================================================================
// Streaming
// ============================================================================

/**
 * A content block being streamed: its block as it builds up, with tool
 * input as the JSON text received so far.
 */
interface StreamingBlock {
  block: ContentBlock;
  json: string;
  start: number;
}

/**
 * Turns stream events into chunks, building the message as it goes so a
 * paused turn can be continued.
 */
export class StreamAccumulator {
  /** The message as streamed so far */
  message?: Anthropic.Messages.Message;
  private blocks = new Map<number, StreamingBlock>();
  private usage: UsageCounts = {};

  /**
   * @param offset - Response content from earlier messages of the turn.
   * @param indexBase - Content indexes taken by earlier messages of the turn.
   */
  constructor(private offset = 0, private indexBase = 0) {}

  /** Response content so far, earlier messages included */
  get length(): number {
    return this.offset;
  }

  /** The usage the API reported, for pricing */
  get counts(): UsageCounts {
    return this.usage;
  }

  /**
   * What one stream event contributes.
   */
  event(event: Anthropic.Messages.RawMessageStreamEvent): Chunk | undefined {
    switch (event.type) {
      case 'message_start':
        this.message = { ...event.message, content: [] };
        this.usage = { ...event.message.usage };
        return event.message.model ? { model: event.message.model } : undefined;

      case 'content_block_start': {
        const block = structuredClone(event.content_block) as ContentBlock;
        const streaming: StreamingBlock = { block, json: '', start: this.offset };
        this.blocks.set(event.index, streaming);
        this.message?.content.push(block);
        if (block.type === 'text' && block.text) {
          this.offset += block.text.length;
          return { content: block.text };
        }
        if (block.type === 'tool_use') {
          return { toolCallNamed: { id: block.id, name: block.name, arguments: '' } };
        }
        if (block.type === 'redacted_thinking') {
          return { reasoning: toReasoning({ data: block.data }, this.indexBase + event.index) };
        }
        return undefined;
      }

      case 'content_block_delta': {
        const streaming = this.blocks.get(event.index);
        const block = streaming?.block;
        const delta = event.delta;
        switch (delta.type) {
          case 'text_delta':
            if (block?.type === 'text') block.text += delta.text;
            this.offset += delta.text.length;
            return { content: delta.text };
          case 'input_json_delta':
            if (!streaming) return undefined;
            streaming.json += delta.partial_json;
            return block?.type === 'tool_use'
              ? { toolCallArguments: { id: block.id, name: block.name, arguments: streaming.json } }
              : undefined;
          case 'thinking_delta':
            if (block?.type === 'thinking') block.thinking += delta.thinking;
            return { reasoning: { content: delta.thinking || undefined, provider: ANTHROPIC_PROVIDER, details: [{ type: 'reasoning.text', format: ANTHROPIC_REASONING_FORMAT, index: this.indexBase + event.index, text: delta.thinking }] } };
          case 'signature_delta':
            if (block?.type === 'thinking') block.signature = delta.signature;
            return { reasoning: { provider: ANTHROPIC_PROVIDER, details: [{ type: 'reasoning.text', format: ANTHROPIC_REASONING_FORMAT, index: this.indexBase + event.index, signature: delta.signature }] } };
          case 'citations_delta':
            if (block?.type === 'text') block.citations = [...block.citations ?? [], delta.citation];
            return undefined;
        }
        return undefined;
      }

      case 'content_block_stop': {
        const streaming = this.blocks.get(event.index);
        this.blocks.delete(event.index);
        if (!streaming) return undefined;
        const { block, json, start } = streaming;
        if ((block.type === 'tool_use' || block.type === 'server_tool_use') && json) {
          try {
            block.input = JSON.parse(json);
          } catch {
            block.input = { _raw: json };
          }
        }
        if (block.type === 'tool_use') {
          return { toolCall: { id: block.id, name: block.name, arguments: json || JSON.stringify(block.input ?? {}) } };
        }
        if (block.type === 'text') {
          const citations = toCitations(block.citations, start, this.offset);
          return citations && { citations };
        }
        return undefined;
      }

      case 'message_delta': {
        const usage = event.usage;
        this.usage = {
          ...this.usage,
          output_tokens: usage.output_tokens,
          ...(usage.input_tokens != null ? { input_tokens: usage.input_tokens } : {}),
          ...(usage.cache_creation_input_tokens != null ? { cache_creation_input_tokens: usage.cache_creation_input_tokens } : {}),
          ...(usage.cache_read_input_tokens != null ? { cache_read_input_tokens: usage.cache_read_input_tokens } : {}),
          ...(usage.output_tokens_details ? { output_tokens_details: usage.output_tokens_details } : {}),
          ...(usage.server_tool_use ? { server_tool_use: usage.server_tool_use } : {}),
        };
        if (this.message) {
          this.message.stop_reason = event.delta.stop_reason;
          this.message.stop_sequence = event.delta.stop_sequence;
          this.message.stop_details = (event.delta as { stop_details?: Anthropic.Messages.RefusalStopDetails | null }).stop_details ?? null;
          this.message.usage = { ...this.message.usage, ...this.usage } as WireUsage;
        }
        return undefined;
      }

      case 'message_stop':
        return this.message ? endChunk({ ...this.message, usage: { ...this.message.usage, ...this.usage } as WireUsage }) : undefined;
    }
    return undefined;
  }
}
