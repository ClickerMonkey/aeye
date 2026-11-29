/**
 * What the OpenAI live matrix measured, as per-model patches for
 * `overrides/openai.ts` (see scripts/measured.ts).
 *
 * Reads `packages/openai/live/params.json` (chat parameters on Chat
 * Completions and Responses, `npm run live:matrix -w @aeye/openai -- params`),
 * `media.json` (embeddings, speech, transcription, images) and `limits.json`
 * (the largest strict schemas accepted, by binary search). Only what a probe
 * answered is written: an accepted probe turns a setting on, a 400 (or 403)
 * that blames the setting turns it off, and a 429 or 5xx says nothing.
 *
 * - sampling (`temperature`, `top_p`, the penalties, `logprobs`): taken
 *   alone, or only with `reasoning_effort: none` → `supportedParameters`,
 *   and refused once the model reasons → `providerOptions.openai.reasoningOffOnly`;
 * - `logit_bias`, `stop`, `seed`, `verbosity`, `service_tier` →
 *   `supportedParameters`, and the tiers taken → `serviceTiers`;
 * - efforts taken on Responses → `reasoningEfforts`; fewer on Chat
 *   Completions → `chatEfforts`; the effort Responses reports for a request
 *   that asks none → `defaultEffort`;
 * - function tools refused on Chat Completions while reasoning →
 *   `chatToolsWhileReasoning: false`; `parallel_tool_calls` refused →
 *   `parallelToolCalls: false`;
 * - `prompt_cache_breakpoint`, `reasoning.mode`, `reasoning.context`,
 *   `reasoning.summary` → `cacheBreakpoints`, `reasoningModes`,
 *   `reasoningContexts`, `reasoningSummaries`;
 * - Chat Completions 404 → `responsesOnly`; Responses refusing the model →
 *   `chatOnly`;
 * - image, PDF, audio in and out, tools, strict tools, structured output,
 *   JSON mode → the `vision`, `files`, `hearing`, `audio`, `tools`,
 *   `toolsStrict`, `structured`, `json` capabilities;
 * - the completion-token limit an over-limit request names → `maxOutputTokens`;
 * - media: embedding dimensions, transcription prompt, formats and streaming,
 *   transparent backgrounds and input fidelity → `supportedParameters` and
 *   `providerOptions.openai`;
 * - strict schema limits → `schema.tools.limits` / `schema.output.limits`.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ModelCapability, ModelParameter } from '@aeye/ai';
import type { ReasoningEffort, ServiceTier } from '@aeye/core';
import type { ModelPatch } from '../../overrides/types.js';
import type { Measurement } from '../measured.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIVE = path.join(__dirname, '../../../openai/live');

interface Probe { model: string; api: 'chat' | 'responses'; probe: string; ok: boolean; status?: number; param?: string; error?: string; effort?: string; tier?: string }
interface Media { model: string; kind: string; probe: string; ok: boolean; status?: number; error?: string; detail?: string }
interface Limit { model: string; mode: string; shape: string; max: number; above?: boolean; error?: string }

const EFFORTS: ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

async function readJSON<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8')) as T;
  } catch {
    return undefined;
  }
}

/** A probe's verdict: true taken, false refused (400/403/404), undefined unknown (missing, 429, 5xx). */
type Verdict = boolean | undefined;
const verdict = (p: { ok: boolean; status?: number } | undefined): Verdict =>
  !p ? undefined : p.ok ? true : p.status !== undefined && [400, 403, 404, 422].includes(p.status) ? false : undefined;

/** Accepted on any, refused when every known answer refuses. */
const any = (...vs: Verdict[]): Verdict => vs.includes(true) ? true : vs.includes(false) ? false : undefined;

/** The chat sampling settings: probe part name and the parameter it measures. */
const SAMPLING: Array<[string, ModelParameter]> = [
  ['temperature=0.5', 'temperature'],
  ['top_p=0.9', 'topP'],
  ['frequency_penalty', 'frequencyPenalty'],
  ['presence_penalty', 'presencePenalty'],
  ['logprobs+top_logprobs', 'logProbabilities'],
  ['logit_bias', 'logitBias'],
  ['seed', 'seed'],
  ['stop', 'stop'],
];
/** Their Responses spelling, where Responses has them. */
const RESPONSES_SAMPLING: Partial<Record<ModelParameter, string>> = { temperature: 'temperature=0.5', topP: 'top_p=0.9', logProbabilities: 'top_logprobs' };

const TIERS: Array<[string, ServiceTier]> = [['auto', 'auto'], ['default', 'default'], ['flex', 'flex'], ['fast', 'fast'], ['scale', 'scale']];

/** The patch the parameter probes give one model. */
function fromParams(probes: Map<string, Probe>): ModelPatch {
  const get = (api: 'chat' | 'responses', name: string) => probes.get(`${api}|${api === 'responses' ? `responses ${name}` : name}`);
  const chat = (name: string) => verdict(get('chat', name));
  const resp = (name: string) => verdict(get('responses', name));
  const openai: Record<string, unknown> = {};
  const add: ModelParameter[] = [];
  const remove: ModelParameter[] = [];
  const addCaps: ModelCapability[] = [];
  const removeCaps: ModelCapability[] = [];
  const set = (list: { add: ModelParameter[]; remove: ModelParameter[] }, param: ModelParameter, v: Verdict) => { if (v === true) list.add.push(param); else if (v === false) list.remove.push(param); };
  const params = { add, remove };
  const cap = (capability: ModelCapability, v: Verdict) => { if (v === true) addCaps.push(capability); else if (v === false) removeCaps.push(capability); };

  const chatServed = chat('baseline');
  const responsesServed = resp('baseline');
  // A model Chat Completions answers 404 for, but Responses serves
  if (chatServed === false && get('chat', 'baseline')?.status === 404 && responsesServed) openai.responsesOnly = true;
  else if (chatServed) openai.responsesOnly = false;
  if (responsesServed === false && chatServed) openai.chatOnly = true;
  const viaChat = chatServed === true;

  // Efforts: Responses takes the fuller set; Chat Completions sometimes fewer
  const efforts = (api: 'chat' | 'responses') => EFFORTS.filter(e => verdict(get(api, `effort=${e}`)) === true);
  const measuredEfforts = (api: 'chat' | 'responses') => EFFORTS.some(e => verdict(get(api, `effort=${e}`)) !== undefined);
  const responsesEfforts = measuredEfforts('responses') ? efforts('responses') : undefined;
  const chatEfforts = viaChat && measuredEfforts('chat') ? efforts('chat') : undefined;
  const allEfforts = [...new Set([...(responsesEfforts ?? []), ...(chatEfforts ?? [])])].sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
  const reasons = allEfforts.length > 0;
  const patch: ModelPatch = {};
  if (responsesEfforts !== undefined || chatEfforts !== undefined) {
    patch.reasoningEfforts = reasons ? allEfforts : undefined;
    set(params, 'reason', reasons);
    cap('reasoning', reasons);
  }
  if (chatEfforts && reasons && chatEfforts.length < allEfforts.length) openai.chatEfforts = chatEfforts;
  if (responsesEfforts && responsesServed && reasons && responsesEfforts.length < allEfforts.length) openai.responsesEfforts = responsesEfforts;
  const defaultEffort = get('responses', 'baseline')?.effort;
  if (reasons && defaultEffort && (EFFORTS as string[]).includes(defaultEffort)) openai.defaultEffort = defaultEffort;

  // Sampling: alone, with reasoning off, and while reasoning
  const offOnly: ModelParameter[] = [];
  const lowTaken = viaChat ? chat('effort=low') : resp('effort=low');
  for (const [name, param] of SAMPLING) {
    const responsesName = RESPONSES_SAMPLING[param];
    const alone = viaChat ? chat(`sampling: ${name}`) : responsesName ? resp(`sampling: ${responsesName}`) : false;
    const off = viaChat ? chat(`sampling+effort=none: ${name}`) : responsesName ? resp(`sampling+effort=none: ${responsesName}`) : undefined;
    const reasoning = viaChat ? chat(`sampling+effort=low: ${name}`) : responsesName ? resp(`sampling+effort=low: ${responsesName}`) : undefined;
    const taken = any(alone, off);
    set(params, param, taken);
    if (taken && reasons && lowTaken && reasoning === false) offOnly.push(param);
  }
  if (reasons) openai.reasoningOffOnly = offOnly;

  set(params, 'verbosity', viaChat ? chat('misc: verbosity=low') : resp('misc: verbosity=low'));

  // Service tiers: those taken (fast was priority's name; both are sent as asked)
  const tierVerdicts = TIERS.map(([wire, tier]) => [tier, viaChat ? chat(`service_tier=${wire}`) : wire === 'auto' || wire === 'default' || wire === 'scale' ? responsesServed && (wire === 'scale' ? undefined : true) : resp(`service_tier=${wire}`)] as const);
  if (tierVerdicts.some(([, v]) => v !== undefined)) {
    const tiers = tierVerdicts.filter(([, v]) => v === true).map(([tier]) => tier);
    openai.serviceTiers = tiers;
    set(params, 'serviceTier', tiers.length > 0);
  }

  // Tools on Chat Completions
  const toolsChat = chat('tools+effort=low');
  if (viaChat && reasons && toolsChat !== undefined && lowTaken) {
    openai.chatToolsWhileReasoning = toolsChat || !/Function tools with reasoning_effort/.test(get('chat', 'tools+effort=low')?.error ?? '');
  }
  const parallel = get('chat', 'parallel_tool_calls=false');
  if (viaChat && parallel && !parallel.ok && parallel.param === 'parallel_tool_calls') openai.parallelToolCalls = false;
  else if (viaChat && parallel?.ok) openai.parallelToolCalls = true;

  const breakpoint = viaChat ? chat('prompt_cache_breakpoint explicit') : resp('prompt_cache_breakpoint explicit');
  if (breakpoint !== undefined) openai.cacheBreakpoints = breakpoint;

  // Reasoning options and tools on Responses
  if (responsesServed) {
    const search = resp('tool_search (deferred tools)');
    if (search !== undefined) openai.toolSearch = search;
    const custom = resp('custom tool (regex grammar)');
    if (custom !== undefined) openai.customTools = custom;
    // Taken on Chat Completions, refused on Responses (chat-latest's verbosity)
    if (viaChat) {
      const refuses: ModelParameter[] = [];
      if (chat('misc: verbosity=low') && resp('misc: verbosity=low') === false) refuses.push('verbosity');
      for (const [name, param] of [['temperature=0.5', 'temperature'], ['top_p=0.9', 'topP']] as const) {
        if (any(chat(`sampling: ${name}`), chat(`sampling+effort=none: ${name}`)) && any(resp(`sampling: ${name}`), resp(`sampling+effort=none: ${name}`)) === false) refuses.push(param);
      }
      openai.responsesRefuses = refuses;
    }
    const mode = resp('reasoning.mode=pro');
    if (mode !== undefined) openai.reasoningModes = mode ? ['pro'] : [];
    const context = resp('reasoning.context=all_turns');
    const contextRejection = get('responses', 'reasoning.context=all_turns')?.error ?? '';
    if (context !== undefined) openai.reasoningContexts = context ? ['auto', 'current_turn', 'all_turns'] : /Supported values/.test(contextRejection) ? ['auto', 'current_turn'] : [];
    const summaries = (['auto', 'concise', 'detailed'] as const).filter(s => resp(`summary=${s}`) === true);
    if ((['auto', 'concise', 'detailed'] as const).some(s => resp(`summary=${s}`) !== undefined)) openai.reasoningSummaries = reasons ? summaries : [];
  }

  // Capabilities
  cap('vision', any(chat('image input'), resp('image input')));
  if (viaChat) {
    cap('files', chat('pdf input'));
    cap('hearing', chat('audio input'));
    cap('audio', chat('audio output'));
    cap('json', chat('json_object'));
  }
  cap('tools', any(chat('tools (parallel default)'), chat('tools+effort=none'), chat('parallel_tool_calls=false'), resp('strict tool'), resp('parallel_tool_calls=false')));
  cap('toolsStrict', any(chat('strict tool'), resp('strict tool')));
  cap('structured', any(chat('json_schema strict'), resp('json_schema strict')));

  // The completion-token limit the API names
  const over = get('chat', 'max_completion_tokens=model max+1');
  const limit = /supports at most (\d+) completion tokens/.exec(over?.error ?? '')?.[1];
  if (limit) patch.maxOutputTokens = Number(limit);

  if (add.length || remove.length) patch.supportedParameters = { ...(add.length ? { add: [...new Set(add)] } : {}), ...(remove.length ? { remove: [...new Set(remove)] } : {}) };
  if (addCaps.length || removeCaps.length) patch.capabilities = { ...(addCaps.length ? { add: addCaps } : {}), ...(removeCaps.length ? { remove: removeCaps } : {}) };
  if (Object.keys(openai).length) patch.providerOptions = { openai };
  return patch;
}

/** The patch the media probes give one model. */
function fromMedia(probes: Map<string, Media>): ModelPatch | undefined {
  const v = (name: string) => verdict(probes.get(name));
  const kind = [...probes.values()][0]?.kind;
  const add: ModelParameter[] = [];
  const remove: ModelParameter[] = [];
  const openai: Record<string, unknown> = {};
  const set = (param: ModelParameter, value: Verdict) => { if (value === true) add.push(param); else if (value === false) remove.push(param); };
  if (kind === 'embed') {
    const dims = v('options: dimensions=256');
    set('embeddingDimensions', dims);
    // Said again as an option: an emptied parameter set isn't kept in the catalog
    if (dims !== undefined) openai.dimensions = dims;
  }
  if (kind === 'speech') set('speechInstructions', v('options: instructions'));
  if (kind === 'transcribe') {
    set('transcribePrompt', v('options: prompt'));
    // A stream that yields no events isn't a stream (whisper-1 answers the whole text instead)
    const stream = probes.get('stream');
    set('transcribeStream', stream?.ok ? !/^stream 0 events/.test(stream.detail ?? '') : verdict(stream));
    const formats = ['json', 'text', 'srt', 'vtt', 'verbose_json', 'diarized_json'].filter(f => f === 'json' ? v('baseline') : v(`response_format=${f}`));
    openai.transcriptionFormats = formats;
    const chunking = v('options: chunking_strategy');
    if (chunking !== undefined) openai.transcriptionChunking = chunking;
  }
  if (kind === 'image') {
    const transparent = v('options: background=transparent');
    if (transparent !== undefined) openai.transparentBackground = transparent;
    const fidelity = verdict(probes.get('edit: input_fidelity=high'));
    if (fidelity !== undefined) openai.inputFidelity = fidelity;
    const partials = probes.get('stream partial_images=1');
    if (partials?.ok) openai.partialImages = !/^stream: 0 partials/.test(partials.detail ?? '');
  }
  const patch: ModelPatch = {};
  if (add.length || remove.length) patch.supportedParameters = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) };
  if (Object.keys(openai).length) patch.providerOptions = { openai };
  return Object.keys(patch).length ? patch : undefined;
}

/**
 * The schema limits one model's binary searches give. A search that topped
 * out (`above`) still proves its top value is taken; one that ended on a
 * server error says nothing and is left out (gpt-6-luna answers large
 * strict tools with intermittent 500s: 5 tools of 1,000 properties failed
 * where 12 beside a 3,000-property output passed). Properties are the
 * fewest any of the three property shapes took.
 */
function fromLimits(limits: Limit[]): ModelPatch['schema'] | undefined {
  const max = (mode: string, shape: string) => limits.find(l => l.mode === mode && l.shape === shape && !/^5\d\d\b/.test(l.error ?? ''))?.max;
  const toolCount = max('request', 'strict tools (1 property each)');
  const side = (mode: string) => {
    const flat = max(mode, 'properties (flat, required strings)');
    const unions = max(mode, 'union properties (anyOf string|integer)');
    const nested = max(mode, 'properties (100 objects of n strings)');
    const counts = [flat, unions, nested === undefined ? undefined : (nested + 1) * 100].filter((n): n is number => n !== undefined);
    const properties = counts.length ? Math.min(...counts) : undefined;
    const depth = max(mode, 'nesting depth (objects)');
    const enumValues = max(mode, 'one enum of n values');
    const largeEnumChars = max(mode, 'chars of a 251-value enum (n per value)');
    const stringChars = max(mode, 'chars of property names (n names of 100 chars)');
    const out: Record<string, number> = {};
    if (properties !== undefined) out.properties = properties;
    if (depth !== undefined) out.depth = depth;
    if (enumValues !== undefined) out.enumValues = enumValues;
    if (largeEnumChars !== undefined) out.largeEnumChars = largeEnumChars * 251;
    if (stringChars !== undefined) out.stringChars = stringChars * 100;
    return Object.keys(out).length ? { limits: out } : undefined;
  };
  const tools = side('strict tool');
  const output = side('output');
  const schema = { ...(tools ? { tools } : {}), ...(output ? { output } : {}), ...(toolCount !== undefined ? { limits: { tools: toolCount } } : {}) };
  return Object.keys(schema).length ? schema : undefined;
}

const byModel = <T extends { model: string }>(items: T[], key: (item: T) => string) => {
  const map = new Map<string, Map<string, T>>();
  for (const item of items) {
    const probes = map.get(item.model) ?? new Map<string, T>();
    probes.set(key(item), item);
    map.set(item.model, probes);
  }
  return map;
};

/** Per model id, what packages/openai/live measured. */
export async function measure(): Promise<Measurement> {
  const params = await readJSON<{ measured: string; results: Probe[] }>(path.join(LIVE, 'params.json'));
  const media = await readJSON<{ measured: string; results: Media[] }>(path.join(LIVE, 'media.json'));
  const limits = await readJSON<{ measured: string; results: Limit[] }>(path.join(LIVE, 'limits.json'));
  const dates = [params, media, limits].flatMap(d => d ? [d.measured.slice(0, 10)] : []);
  const patches: Record<string, ModelPatch> = {};
  for (const [id, probes] of byModel(params?.results ?? [], p => `${p.api}|${p.probe}`)) patches[id] = fromParams(probes);
  for (const [id, probes] of byModel(media?.results ?? [], p => p.probe)) {
    const patch = fromMedia(probes);
    if (patch) patches[id] = { ...patches[id], ...patch };
  }
  for (const id of new Set((limits?.results ?? []).map(l => l.model))) {
    const schema = fromLimits(limits!.results.filter(l => l.model === id));
    if (schema) patches[id] = { ...patches[id], schema };
  }
  const files = ['params.json', 'media.json', 'limits.json'].filter((_, i) => [params, media, limits][i]);
  return { source: `packages/openai/live (${files.join(', ')}; ${[...new Set(dates)].sort().join(', ')})`, patches };
}
