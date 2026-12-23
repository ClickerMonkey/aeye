/**
 * Google Gemini API Model Scraper
 *
 * Writes what Google's own sources say about each Gemini API model to
 * `scraped/google.json`, and nothing else:
 *
 * - the models.list API (ids, names, token limits, generation methods, the
 *   thinking flag, default sampling values), which needs GEMINI_API_KEY (or
 *   GOOGLE_API_KEY);
 * - each model's docs page (/docs/models/<id>.md: input and output types,
 *   capability badges, thinking levels, consumption options, prices);
 * - the pricing page (/docs/pricing.md) for models without their own page,
 *   and the deprecations page for shutdown dates.
 *
 * The kind of a model (`providerOptions.google.kind`) comes from its API
 * methods and its docs badges and data types; its capabilities and
 * parameters from its kind and the docs badges. What neither source says
 * (how a generation thinks, which models ignore sampling, image ratios,
 * voices…) and what was measured live are in `overrides/google.ts`, which
 * `npm run models:merge` merges over this to make `src/models/google.ts`.
 * Prices are those in effect on the day of the scrape; later scheduled
 * prices and the over-200K-token tier go in metadata.
 */

import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ModelCapability, ModelInfo, ModelParameter, ModelPricing } from '@aeye/ai';
import type { ReasoningEffort } from '@aeye/core';
import type { GoogleModelKind, GoogleModelOptions } from '@aeye/google';
import { amount, fetchMarkdown, isoDate, reasoningEfforts, requireMarkdown } from './docs.js';
import { writeScraped } from '../scraped.js';
import { overrides as googleOverrides } from '../../overrides/google.js';
import * as fs from 'fs/promises';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const DOCS = 'https://aistudio.google.com/docs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Models served under another model's name, priced as it: the `aliasOf` the
 * overrides give them (deprecated models the API routes on, aliases and
 * alternate endpoints; /docs/deprecations, /docs/models "Latest").
 */
function aliasOf(id: string): string | undefined {
  return (googleOverrides.models?.[id]?.providerOptions?.google as GoogleModelOptions | undefined)?.aliasOf;
}

/**
 * The kind the overrides give a model that has no docs page of its own (a
 * preview endpoint or alias of a documented model), so its capabilities,
 * parameters and prices are read as that kind's.
 */
function kindHint(id: string): GoogleModelKind | undefined {
  return (googleOverrides.models?.[id]?.providerOptions?.google as GoogleModelOptions | undefined)?.kind;
}

/**
 * A models.list entry.
 */
interface ApiModel {
  name: string;
  displayName?: string;
  description?: string;
  version?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  thinking?: boolean;
  temperature?: number;
  maxTemperature?: number;
  topP?: number;
  topK?: number;
}

/**
 * Every model the API lists.
 */
async function listModels(key: string): Promise<ApiModel[]> {
  const models: ApiModel[] = [];
  let token = '';
  do {
    const response = await fetch(`${API}/models?pageSize=1000${token ? `&pageToken=${token}` : ''}`, { headers: { 'x-goog-api-key': key } });
    if (!response.ok) {
      throw new Error(`models.list failed with ${response.status}`);
    }
    const page = await response.json() as { models?: ApiModel[]; nextPageToken?: string };
    models.push(...page.models ?? []);
    token = page.nextPageToken ?? '';
  } while (token);
  return models;
}

/** The methods a model is called through, which @aeye calls. */
const CALLABLE = ['generateContent', 'embedContent', 'createDecision', 'predict'];

// ============================================================================
// Prices
// ============================================================================

/**
 * One price in a cell, with what it applies to.
 */
interface Price {
  value: number;
  /** Text after the price, up to the next one: modality, unit, dates, tiers */
  note: string;
}

/**
 * The prices in a cell. A cell such as "$0.75 through December 31, 2026.
 * $1.50 starting January 1, 2027." has two.
 */
function prices(cell: string): Price[] {
  return [...cell.matchAll(/\$([\d.,]+)([^$]*)/g)].map(m => ({ value: amount(m[1]) ?? NaN, note: m[2] })).filter(p => Number.isFinite(p.value));
}

/**
 * Whether a price is in effect on a day: not past its "through" date and
 * not before its "starting" date.
 */
function inEffect(price: Price, today: string): boolean {
  const through = /through ([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(price.note)?.[1];
  const starting = /starting ([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(price.note)?.[1];
  return (!through || (isoDate(through) ?? '9999') >= today) && (!starting || (isoDate(starting) ?? '0000') <= today);
}

/**
 * A table's rows as cells of plain text. The docs write tables as HTML
 * (since 2026-12-14), or as `{% table %}` lists with `---` between rows.
 */
function tableCells(table: string): string[][] {
  const rows = /<tr>/.test(table)
    ? [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(row => [...row[1].matchAll(/<t[hd]>([\s\S]*?)<\/t[hd]>/g)].map(cell => cell[1]))
    : table.split(/\n\s*---\s*\n/).map(row => row.split(/\n\s*\* /).map(cell => cell.replace(/^\s*\* /, '')));
  return rows.map(row => row.map(cell => cell.replace(/\{%[^%]*%\}/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim()).filter(Boolean));
}

/**
 * A pricing table's rows: label and paid-tier cell (the last column).
 */
function tableRows(table: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (const [label, ...rest] of tableCells(table).slice(1)) {
    if (label && rest.length) rows.set(label, rest[rest.length - 1]);
  }
  return rows;
}

/**
 * The tabs of a pricing section, by title (Standard, Batch, Flex, Priority),
 * or the one table when it has no tabs.
 */
function pricingTabs(section: string): Map<string, Map<string, string>> {
  const tabs = new Map<string, Map<string, string>>();
  const parts = section.split(/\{% tab title="/).slice(1);
  for (const part of parts) {
    const title = part.slice(0, part.indexOf('"'));
    const table = /\{% table %\}([\s\S]*?)\{% \/table %\}/.exec(part)?.[1];
    // A page with several models prices its own first
    if (table && !tabs.has(title)) tabs.set(title, tableRows(table));
  }
  // HTML tables are titled by the line above them
  for (const [, title, table] of section.matchAll(/(?:^|\n)([^\n]*)\s*<table>([\s\S]*?)<\/table>/g)) {
    const name = /^[A-Z][A-Za-z]+$/.test(title.trim()) ? title.trim() : 'Standard';
    if (!tabs.has(name)) tabs.set(name, tableRows(table));
  }
  if (!tabs.size) {
    const table = /\{% table %\}([\s\S]*?)\{% \/table %\}/.exec(section)?.[1];
    if (table) tabs.set('Standard', tableRows(table));
  }
  return tabs;
}

/**
 * Prices of one tab in a cell, in effect today, base tier (prompts up to
 * 200K) first.
 */
function current(cell: string | undefined, today: string, filter: (p: Price) => boolean = () => true): Price[] {
  return prices(cell ?? '').filter(p => inEffect(p, today)).filter(filter);
}

/**
 * The tokens an image's price is quoted per, when the docs give a price per
 * image (Nano Banana 1: 1290 tokens per 1024px image).
 */
const IMAGE_TOKENS = 1290;

/**
 * Pricing from a pricing section's tabs: per 1M tokens by modality, cache
 * reads, hosted search per call, and the over-200K tier, later prices and
 * other tiers (batch, flex, priority) in `extra`.
 */
export function parsePricing(section: string, kind: string, today: string): { pricing: ModelPricing; extra: Record<string, unknown> } {
  const tabs = pricingTabs(section);
  const standard = tabs.get('Standard') ?? [...tabs.values()][0] ?? new Map<string, string>();
  const pricing: ModelPricing = {};
  const extra: Record<string, unknown> = {};
  const row = (pattern: RegExp, tab = standard) => [...tab].find(([label]) => pattern.test(label))?.[1];
  const base = (p: Price) => !/> ?200k|over 200k/i.test(p.note);
  // Audio's own price, not one shared with text, images and video
  const audio = (p: Price) => /\(audio\)/i.test(p.note) || (/audio/i.test(p.note) && !/text|image|video/i.test(p.note));
  const notAudio = (p: Price) => !audio(p);

  const tokenPrices = (cell: string | undefined) => current(cell, today, p => base(p) && !/per hour|storage|\/min|per (song|image|second|frame|1k|0\.5k)/i.test(p.note));

  if (kind === 'embedding') {
    const text = tokenPrices(row(/^(Text )?[Ii]nput price/))[0];
    const image = current(row(/Image input price/), today);
    const audioIn = current(row(/Audio input price/), today)[0];
    pricing.embeddings = { cost: text?.value };
    const perImage = image.map(p => /per image/.exec(p.note) ? p : undefined).find(Boolean) ?? prices(row(/Image input price/) ?? '').find(p => /per image/.test(p.note));
    const perImageValue = /\(\$([\d.]+) per image\)/.exec(row(/Image input price/) ?? '')?.[1];
    if (perImageValue || perImage) pricing.embeddings.perImage = Number(perImageValue ?? perImage?.value);
    if (audioIn) pricing.audio = { input: audioIn.value };
    return { pricing, extra };
  }

  const input = tokenPrices(row(/^Input price/));
  const output = tokenPrices(row(/^Output price/));
  const cache = current(row(/^Context caching price/), today, p => base(p) && !/storage/i.test(p.note));
  const storage = current(row(/^Context caching price/), today, p => /storage/i.test(p.note))[0];

  const textIn = input.find(notAudio);
  const audioIn = input.find(audio) ?? (input.length === 1 ? input[0] : undefined);
  const textOut = output.find(p => !/\((images?|audio|video)/i.test(p.note));
  const imageOut = output.find(p => /\(images?\)/i.test(p.note));
  const audioOut = output.find(p => /\(audio\)/i.test(p.note));

  if (kind === 'tts') {
    pricing.text = { input: textIn?.value };
    pricing.audio = { output: audioOut?.value ?? textOut?.value };
  } else if (kind === 'transcribe') {
    pricing.audio = { input: audioIn?.value };
    pricing.text = { output: textOut?.value };
  } else if (kind === 'decision') {
    pricing.text = { input: textIn?.value };
    pricing.image = { input: textIn?.value };
    pricing.audio = { input: textIn?.value };
  } else {
    pricing.text = { input: textIn?.value, output: textOut?.value, cached: cache.find(notAudio)?.value };
    if (textIn) pricing.image = { input: textIn.value };
    if (audioIn && audioIn !== textIn) pricing.audio = { input: audioIn.value };
    else if (textIn && kind === 'chat') pricing.audio = { input: textIn.value };
    if (textOut) pricing.reasoning = { output: textOut.value };
    if (imageOut) pricing.image = { ...pricing.image, tokens: imageOut.value };
    const perImage = /\$([\d.]+) per image/.exec(row(/^Output price/) ?? '')?.[1];
    if (!imageOut && perImage && kind === 'image') {
      pricing.image = { ...pricing.image, tokens: Math.round(Number(perImage) / IMAGE_TOKENS * 1e6 * 100) / 100 };
    }
    if (storage) extra.cacheStoragePerHour = storage.value;
  }

  const search = row(/Grounding with Google (Web and Image )?Search/);
  const perThousand = /\$([\d.]+) (?:per|\/) 1,000/.exec(search ?? '')?.[1];
  if (perThousand) pricing.tools = { web_search: Number(perThousand) / 1000 };

  // Prompts over 200K tokens, where priced apart
  const above = (cell: string | undefined) => current(cell, today, p => /> ?200k/i.test(p.note))[0]?.value;
  if (above(row(/^Input price/)) !== undefined) {
    extra.longContextPricing = { above: 200000, input: above(row(/^Input price/)), output: above(row(/^Output price/)), cached: above(row(/^Context caching price/)) };
  }
  // Prices scheduled to change
  const later = prices(row(/^Input price/) ?? '').filter(p => !inEffect(p, today) && /starting/.test(p.note));
  if (later.length) {
    extra.scheduledPricing = {
      from: isoDate(/starting ([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(later[0].note)?.[1] ?? ''),
      input: later[0].value,
      output: prices(row(/^Output price/) ?? '').find(p => !inEffect(p, today) && /starting/.test(p.note))?.value,
    };
  }
  // Other consumption tiers
  for (const [title, tab] of tabs) {
    if (title === 'Standard') continue;
    const tierIn = tokenPrices(row(/^Input price/, tab)).find(notAudio)?.value;
    const tierOut = tokenPrices(row(/^Output price/, tab)).find(p => !/\((images?|audio|video)/i.test(p.note))?.value;
    if (tierIn !== undefined || tierOut !== undefined) {
      extra[`${title.toLowerCase()}Pricing`] = { input: tierIn, output: tierOut };
    }
  }
  return { pricing, extra };
}

// ============================================================================
// Model pages
// ============================================================================

/**
 * What a model page says beyond prices.
 */
interface PageFacts {
  inputs: string[];
  outputs: string[];
  badges: Map<string, { supported: boolean; label?: string; note?: string }>;
  consumption: Map<string, boolean>;
  preview: boolean;
  /** Output sizes: any from `min` to `max`, and the recommended ones. */
  dimensions?: { min: number; max: number; recommended: number[] };
}

/**
 * A model page's properties table and capability badges.
 */
export function parsePage(markdown: string): PageFacts {
  // Each list follows its label on the same line, or (since 2026-12-14) on the lines below it
  const types = /Supported data types[\s\S]*?\*\*Inputs?\*\*([\s\S]*?)\*\*Outputs?\*\*\s*([^\n]*)/.exec(markdown);
  const list = (text: string | undefined) => (text ?? '').toLowerCase().replace(/\n\s*\*\s*$/, '').replace(/\band\b/g, ',').split(/[,/]/).map(s => s.trim()).filter(Boolean);
  const badges = new Map<string, { supported: boolean; label?: string; note?: string }>();
  for (const match of markdown.matchAll(/\[\*\*([^*]+)\*\*\]\([^)]*\)\s*\{% badge (?:label=([^%]*?) )?type="([a-z-]+)" \/%\}([^{]*)/g)) {
    badges.set(match[1].trim(), { supported: match[3] === 'supported', label: match[2]?.trim(), note: match[4].replace(/\s+/g, ' ').trim() || undefined });
  }
  // Without badge tags: `supported`, `not-supported` or `Supported (low, medium, high)` on the line below
  const plain = /\[\*\*([^*]+)\*\*\]\([^)]*\)\s*\n\s*(not[- ]supported|supported)\b(?: \(([^)\n]*)\))?/gi;
  const capabilities = /\nCapabilities\s*\n[\s\S]*?<\/tr>/.exec(markdown)?.[0] ?? '';
  for (const [, name, state, label] of capabilities.matchAll(plain)) {
    badges.set(name.trim(), { supported: /^supported/i.test(state), label: label?.trim() });
  }
  const consumption = new Map<string, boolean>();
  const options = /Consumption options[\s\S]*?(?=\n\s*---|<\/tr>)/.exec(markdown)?.[0] ?? '';
  for (const [, name, state] of options.matchAll(plain)) {
    consumption.set(name.trim(), /^supported/i.test(state));
  }
  for (const match of options.matchAll(/\[\*\*([^*]+)\*\*\]\([^)]*\)\s*\{% badge (?:label=[^%]*? )?type="([a-z-]+)"/g)) {
    consumption.set(match[1].trim(), match[2] === 'supported');
  }
  return {
    inputs: list(types?.[1]),
    outputs: list(types?.[2]),
    badges,
    consumption,
    preview: /^\s*\*\s+Preview:/m.test(markdown) && !/^\s*\*\s+Stable:/m.test(markdown),
    dimensions: parseDimensions(markdown),
  };
}

/**
 * A page's output sizes, from its `Output dimension size` row: `Flexible, supports: 128 - 3072, Recommended: 768,
 * 1536, 3072` (a range and the recommended sizes), or a plain list of sizes.
 */
export function parseDimensions(markdown: string): PageFacts['dimensions'] {
  // The sizes follow the bold label on its line, or on the next one
  const [, inline, below] = /Output dimension[^\n*]*\*\*([^\n]*)(?:\n([^\n]*))?/i.exec(markdown) ?? [];
  const line = /\d/.test(inline ?? '') ? inline : below;
  if (!line) return undefined;
  const numbers = (text: string | undefined) => (text ?? '').replace(/(\d),(\d{3})\b/g, '$1$2').split(/[^\d]+/).filter(Boolean).map(Number).filter(n => n >= 1);
  const range = /(\d[\d,]*)\s*(?:-|–|to)\s*(\d[\d,]*)/.exec(line);
  const recommended = numbers(/Recommended:?\s*([\d,\s]+)/i.exec(line)?.[1]);
  const listed = range ? [] : numbers(line);
  const all = [...(range ? numbers(`${range[1]} ${range[2]}`) : listed), ...recommended];
  if (!all.length) return undefined;
  return { min: Math.min(...all), max: Math.max(...all), recommended: recommended.length ? recommended : listed };
}

/**
 * The model a page is about: the first id in its properties table. The docs
 * redirect a renamed model's page to its new name's (gemini-4-helium to
 * gemini-helium), which doesn't name the old one.
 */
export function pageModel(markdown: string): string | undefined {
  return /\nModel code\s*\n[\s\S]*?`([a-z0-9.-]+)`/.exec(markdown)?.[1];
}

/**
 * The `## Pricing` section of a page.
 */
function pagePricing(markdown: string): string {
  const start = markdown.search(/^## Pricing/m);
  if (start < 0) return '';
  const rest = markdown.slice(start + 1);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * Pricing page sections by the model ids they name.
 */
function pricingSections(markdown: string): Map<string, string> {
  const sections = new Map<string, string>();
  for (const section of markdown.split(/\n## /).slice(1)) {
    for (const match of section.matchAll(/\*\[`([^`]+)`\]/g)) {
      sections.set(match[1], section);
    }
  }
  return sections;
}

/**
 * Shutdown dates on the deprecations page, by model id.
 */
export function shutdownDates(markdown: string): Map<string, string> {
  const dates = new Map<string, string>();
  for (const [, table] of markdown.matchAll(/<table>([\s\S]*?)<\/table>/g)) {
    for (const [model = '', , shutdown = ''] of tableCells(table)) {
      const id = /^`([a-z0-9.-]+)`/.exec(model)?.[1];
      const date = /^[A-Z][a-z]+ \d{1,2}, \d{4}/.exec(shutdown)?.[0];
      if (id && date) dates.set(id, isoDate(date)!);
    }
  }
  for (const match of markdown.matchAll(/\*\s+`([a-z0-9.-]+)`\s*\n\s*\*\s+[^\n]*\n\s*\*\s+([A-Z][a-z]+ \d{1,2}, \d{4})/g)) {
    const date = isoDate(match[2]);
    if (date) dates.set(match[1], date);
  }
  return dates;
}

/**
 * The kind a model is, from its API methods and its docs page: embedding,
 * decision and Imagen models by their methods; image, speech and
 * transcription models by their page's badges and output types; any other
 * `generateContent` model is chat.
 */
function kindOf(methods: readonly string[], facts: PageFacts | undefined): GoogleModelKind {
  if (methods.includes('embedContent')) return 'embedding';
  if (methods.includes('createDecision') || facts?.badges.get('Calibrated decisions')?.supported) return 'decision';
  if (methods.includes('predict')) return 'imagen';
  if (!methods.includes('generateContent')) return 'other';
  if (facts?.badges.get('Audio transcription')?.supported) return 'transcribe';
  if (facts?.badges.get('Image generation')?.supported || facts?.outputs.some(o => o.includes('image'))) return 'image';
  if (facts?.badges.get('Audio generation')?.supported || (facts?.outputs.length && facts.outputs.every(o => o.includes('audio')))) return 'tts';
  return 'chat';
}

/** What each kind of model can do and takes, before its docs page corrects it. */
const KIND_CAPABILITIES: Record<GoogleModelKind, ModelCapability[]> = {
  chat: ['chat', 'streaming', 'vision', 'json', 'tools', 'toolsStrict', 'structured', 'files', 'videoInput', 'hearing'],
  image: ['chat', 'streaming', 'vision', 'image', 'json', 'structured'],
  imagen: ['image'],
  tts: ['audio'],
  transcribe: ['hearing'],
  embedding: ['embedding'],
  decision: ['decision', 'vision', 'hearing', 'videoInput', 'files'],
  other: [],
};

const KIND_PARAMETERS: Record<GoogleModelKind, ModelParameter[]> = {
  chat: ['maxTokens', 'stop', 'seed', 'responseFormat', 'structuredOutput', 'tools', 'toolChoice', 'toolsStrict'],
  image: ['maxTokens', 'stop', 'seed', 'responseFormat', 'structuredOutput', 'imageMultiple'],
  imagen: ['imageMultiple', 'imageFormat'],
  tts: ['speechInstructions'],
  transcribe: ['transcribePrompt', 'transcribeStream'],
  embedding: ['embeddingDimensions'],
  decision: [],
  other: [],
};

/**
 * A models.list entry and its page as model info: what the API and the
 * page say, nothing inferred from the id.
 */
function toInfo(api: ApiModel, facts: PageFacts | undefined): ModelInfo {
  const id = api.name.replace(/^models\//, '');
  const methods = api.supportedGenerationMethods ?? [];
  const kind = (!facts && kindHint(id)) || kindOf(methods, facts);
  const thinks = api.thinking === true && (kind === 'chat' || kind === 'image');
  const capabilities = new Set<ModelCapability>(KIND_CAPABILITIES[kind]);
  const params = new Set<ModelParameter>(KIND_PARAMETERS[kind]);
  if (thinks) {
    capabilities.add('reasoning');
    params.add('reason');
  }
  // A model that doesn't think says so (no efforts, no thinking control), so no default fills it in
  const google: GoogleModelOptions = { kind, explicitCaching: methods.includes('createCachedContent'), ...(thinks ? {} : { thinking: { style: 'none' } }) };
  return {
    id,
    provider: 'google',
    name: api.displayName || id,
    contextWindow: api.inputTokenLimit ?? 0,
    maxOutputTokens: api.outputTokenLimit,
    // The tier is the docs' only when a page says the model is in preview (overrides give the rest)
    tier: undefined as unknown as ModelInfo['tier'],
    tokenizer: 'Gemini',
    capabilities,
    // A model that takes no request parameters (decisions) has none listed
    supportedParameters: params.size ? params : undefined,
    pricing: {},
    ...(kind === 'decision' ? { maxQuestions: 1000 } : {}),
    providerOptions: { google },
    metadata: {
      version: api.version,
      description: api.description,
      methods,
      thinking: api.thinking,
      defaults: { temperature: api.temperature, topP: api.topP, topK: api.topK, maxTemperature: api.maxTemperature },
    },
  };
}

/**
 * Apply a page's facts to model info: modalities, capability badges,
 * thinking levels, consumption options, embedding sizes and preview status.
 */
function applyFacts(info: ModelInfo, facts: PageFacts): void {
  const caps = info.capabilities;
  const params = info.supportedParameters ?? new Set<ModelParameter>();
  const google = info.providerOptions!.google as GoogleModelOptions;
  const set = (on: boolean | undefined, cap: ModelCapability) => {
    if (on === undefined) return;
    if (on) caps.add(cap);
    else caps.delete(cap);
  };
  const kind = google.kind;
  const chatty = kind === 'chat' || kind === 'image';
  if (facts.inputs.length && chatty) {
    set(facts.inputs.some(i => i.includes('image')), 'vision');
    set(facts.inputs.some(i => i.includes('video')), 'videoInput');
    set(facts.inputs.some(i => i.includes('audio')), 'hearing');
    set(facts.inputs.some(i => i.includes('pdf')), 'files');
  }
  if (facts.outputs.length) {
    if (facts.outputs.some(o => o.includes('image'))) caps.add('image');
    if (facts.outputs.some(o => o.includes('audio'))) caps.add('audio');
  }
  if (kind === 'embedding' && facts.inputs.length) {
    const multimodal = facts.inputs.some(i => i.includes('image'));
    if (multimodal) caps.add('imageEmbedding').add('crossModalEmbedding');
    google.embedding = { ...google.embedding, multimodal };
  }
  const badge = (name: string) => facts.badges.get(name);
  if (chatty) {
    const calling = badge('Function calling');
    if (calling && !calling.supported) {
      caps.delete('tools');
      caps.delete('toolsStrict');
      params.delete('tools');
      params.delete('toolChoice');
      params.delete('toolsStrict');
    } else if (calling?.supported) {
      caps.add('tools').add('toolsStrict');
      params.add('tools').add('toolChoice').add('toolsStrict');
    }
    const structured = badge('Structured outputs');
    if (structured) {
      set(structured.supported, 'structured');
      if (structured.supported) params.add('structuredOutput');
      else params.delete('structuredOutput');
    }
    const thinking = badge('Thinking');
    if (thinking) {
      set(thinking.supported, 'reasoning');
      if (!thinking.supported) {
        params.delete('reason');
        delete info.reasoningEfforts;
        google.thinking = { style: 'none' };
      } else {
        params.add('reason');
        const levels = thinking.label ? reasoningEfforts(thinking.label.toLowerCase()) : [];
        if (levels.length) {
          info.reasoningEfforts = levels as ReasoningEffort[];
          // A page that lists levels documents a level model
          google.thinking = { style: 'level' };
        }
      }
    }
    const caching = badge('Context caching');
    if (caching) google.explicitCaching = caching.supported && google.explicitCaching !== false;
    for (const [name, key] of [['Grounding with Google Search', 'googleSearch'], ['Code execution', 'codeExecution'], ['URL context', 'urlContext'], ['File search', 'fileSearch'], ['Grounding with Google Maps', 'googleMaps'], ['Computer use', 'computerUse']] as const) {
      const b = badge(name);
      if (b) info.metadata = { ...info.metadata, [key]: b.supported };
    }
  }
  const flex = facts.consumption.get('Flex inference');
  const priority = facts.consumption.get('Priority inference');
  if (flex !== undefined || priority !== undefined) {
    if ((flex || priority) && kind === 'chat') params.add('serviceTier');
    else params.delete('serviceTier');
  }
  if (facts.consumption.has('Batch API')) info.metadata = { ...info.metadata, batch: facts.consumption.get('Batch API') };
  if (facts.preview) info.tier = 'experimental';
  if (kind === 'embedding' && facts.dimensions) {
    // Gemini returns its largest size when no outputDimensionality is asked for
    const { min, max, recommended } = facts.dimensions;
    info.embedding = { ...info.embedding, dimensions: max, ...(min < max ? { dimensionRange: { min, max, ...(recommended.length ? { recommended } : {}) } } : {}) };
  }
  info.supportedParameters = params.size ? params : undefined;
}

/**
 * Main scraper function.
 *
 * @param outputDir - Where the raw API listing goes (data/, not committed)
 * @param options - The API key (default GEMINI_API_KEY / GOOGLE_API_KEY), concurrency, and the day prices apply on
 */
export async function scrapeGoogle(
  outputDir: string,
  options: { apiKey?: string; concurrency?: number; today?: string } = {}
): Promise<void> {
  const { concurrency = 6, today = new Date().toISOString().slice(0, 10) } = options;
  const key = options.apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!key) {
    throw new Error('GEMINI_API_KEY (or GOOGLE_API_KEY) is required to list Gemini API models');
  }
  console.log('\n=== Google Gemini API Scraper ===\n');

  const [listed, pricingPage, deprecations] = await Promise.all([
    listModels(key),
    requireMarkdown(`${DOCS}/pricing.md`),
    requireMarkdown(`${DOCS}/deprecations.md`),
  ]);
  const usable = listed.filter(m => (m.supportedGenerationMethods ?? []).some(method => CALLABLE.includes(method)));
  console.log(`✓ ${listed.length} models listed, ${usable.length} served on endpoints @aeye calls`);
  const sections = pricingSections(pricingPage);
  const retirements = shutdownDates(deprecations);

  const models: ModelInfo[] = [];
  const missing: string[] = [];
  for (let i = 0; i < usable.length; i += concurrency) {
    await Promise.all(usable.slice(i, i + concurrency).map(async api => {
      const id = api.name.replace(/^models\//, '');
      const page = await fetchMarkdown(`${DOCS}/models/${id}.md`);
      // A page that exists has the model's id in its properties table
      const named = !!page?.includes(`\`${id}\``);
      // One without it was redirected to the page of the model this one is now served as
      const renamed = page && !named ? pageModel(page) : undefined;
      const target = usable.some(m => m.name === `models/${renamed}`) ? renamed : undefined;
      const own = named || target ? page : undefined;
      const facts = own ? parsePage(own) : undefined;
      const info = toInfo(api, facts);
      if (facts) applyFacts(info, facts);
      if (target) (info.providerOptions!.google as GoogleModelOptions).aliasOf = target;
      const kind = (info.providerOptions!.google as GoogleModelOptions).kind!;
      const section = (own && pagePricing(own)) || sections.get(id) || sections.get(id.replace(/-preview.*$/, '')) || '';
      if (section) {
        const { pricing, extra } = parsePricing(section, kind, today);
        info.pricing = pricing;
        if (Object.keys(extra).length) info.metadata = { ...info.metadata, ...extra };
      } else {
        missing.push(id);
      }
      const retires = retirements.get(id);
      if (retires) info.retiresAt = retires;
      info.metadata = { ...info.metadata, docs: own ? `${DOCS}/models/${target ?? id}` : undefined };
      models.push(info);
    }));
  }
  // Aliases and models the API routes to another are priced as their target
  for (const model of models) {
    const target = aliasOf(model.id);
    const priced = target && models.find(m => m.id === target);
    if (priced && !Object.keys(model.pricing).length) {
      model.pricing = priced.pricing;
      missing.splice(missing.indexOf(model.id), 1);
    }
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  console.log(`✓ Built ${models.length} models${missing.length ? `, no prices for: ${missing.join(', ')}` : ''}`);

  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(path.join(outputDir, 'google-models.json'), JSON.stringify(listed, null, 2));
  await writeScraped('google', models);
}

// CLI execution
if (process.argv[1].endsWith('google.ts')) {
  const args = process.argv.slice(2);
  const outputDir = args.find((arg) => !arg.startsWith('--')) || path.join(__dirname, '../../data');
  const today = args.find((arg) => arg.startsWith('--date='))?.split('=')[1];
  scrapeGoogle(outputDir, { today }).catch((error) => {
    console.error('✗ Google scraping failed:', error);
    process.exit(1);
  });
}
