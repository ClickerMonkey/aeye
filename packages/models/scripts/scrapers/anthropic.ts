/**
 * Anthropic Model Scraper
 *
 * The model list, limits, effort levels, thinking modes and input types come
 * from the Models API (needs ANTHROPIC_API_KEY). Prices, and what each model
 * takes that the Models API doesn't say (sampling parameters, forced tool
 * choice, mid-conversation system messages, which thinking mode runs by
 * default, fast mode), come from the official docs pages as Markdown.
 *
 * What each model takes goes in `providerOptions.anthropic`, the shape
 * `@aeye/anthropic` reads (`AnthropicModelOptions`), so the provider sends
 * each model only what it takes. Only what the docs and the API say is
 * written here, to `scraped/anthropic.json`; family defaults, corrections and
 * what the live matrix measured (`packages/anthropic/live`) are in
 * `overrides/anthropic.ts`, merged by `npm run models:merge`.
 */

import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ModelCapability, ModelInfo, ModelParameter, ModelTier } from '@aeye/ai';
import type { ReasoningEffort } from '@aeye/core';
import { writeModelJSON } from '../codegen.js';
import { writeScraped } from '../scraped.js';
import { fetchMarkdown, section, tableRecords } from './docs.js';
import * as fs from 'fs/promises';

const DOCS = 'https://platform.claude.com/docs/en';
const API = 'https://api.anthropic.com/v1';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** A Models API entry, as far as it is read here. */
interface ApiModel {
  id: string;
  display_name: string;
  created_at: string;
  lifecycle?: string;
  line?: string | null;
  max_input_tokens: number | null;
  max_tokens: number | null;
  retires_at?: string | null;
  capabilities: null | {
    batch?: { supported: boolean };
    citations?: { supported: boolean };
    code_execution?: { supported: boolean };
    effort?: { supported: boolean } & Partial<Record<ReasoningEffort, { supported: boolean } | null>>;
    image_input?: { supported: boolean };
    pdf_input?: { supported: boolean };
    server_tools?: { supported: boolean; web_search?: { supported: boolean }; code_execution?: { supported: boolean } };
    structured_outputs?: { supported: boolean };
    thinking?: { supported: boolean; types: Record<'adaptive' | 'enabled' | 'disabled' | 'between_tools', { supported: boolean }> };
  };
}

/** Every model the key can use, from the Models API. */
async function fetchModels(key: string): Promise<ApiModel[]> {
  const models: ApiModel[] = [];
  let after: string | undefined;
  for (;;) {
    const url = `${API}/models?limit=1000${after ? `&after_id=${after}` : ''}`;
    const response = await fetch(url, { headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' } });
    if (!response.ok) {
      throw new Error(`Models API ${response.status}: ${await response.text()}`);
    }
    const page = await response.json() as { data: ApiModel[]; has_more: boolean; last_id: string | null };
    models.push(...page.data);
    if (!page.has_more || !page.last_id) return models;
    after = page.last_id;
  }
}

/** A docs model name without links, footnotes and notes: "Claude Haiku 5.5". */
function modelName(cell: string): string {
  return cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<sup>.*?<\/sup>/g, '').replace(/\s*\(.*$/, '').trim();
}

/** The models a sentence names: "Claude X, Claude Y, and Claude Z". */
function namesIn(text: string): string[] {
  return [...text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').matchAll(/Claude (?:Fable|Mythos|Opus|Sonnet|Haiku)(?: Preview| \d+(?:\.\d+)?)?/g)].map(m => m[0]);
}

/** `$1.25 / MTok` as 1.25. */
function price(cell: string | undefined): number | undefined {
  const match = /\$\s*([\d,]*\.?\d+)/.exec(cell ?? '');
  return match ? Number(match[1].replace(/,/g, '')) : undefined;
}

/** Prices by model name, from the pricing page. */
interface Prices { input: number; output: number; cacheWrite: number; cacheWrite1h: number; cached: number }

function parsePricing(markdown: string): { prices: Map<string, Prices>; longContext: Map<string, Prices & { threshold: number }>; webSearch?: number } {
  const prices = new Map<string, Prices>();
  const longContext = new Map<string, Prices & { threshold: number }>();
  for (const row of tableRecords(markdown, /Base input tokens/)) {
    const cells = [...row.values()];
    const raw = cells[0];
    const parsed: Prices = { input: price(cells[1])!, cacheWrite: price(cells[2])!, cacheWrite1h: price(cells[3])!, cached: price(cells[4])!, output: price(cells[5])! };
    const name = modelName(raw);
    const over = /over ([\d,]+) tokens/.exec(raw);
    if (over) {
      longContext.set(name, { ...parsed, threshold: Number(over[1].replace(/,/g, '')) });
    } else if (!prices.has(name)) {
      prices.set(name, parsed);
    }
  }
  const search = /\$([\d.]+)\s*USD per 1,000 searches/.exec(markdown);
  return { prices, longContext, webSearch: search ? Number(search[1]) / 1000 : undefined };
}

/** Fast mode prices by model name, and the models where it is a research preview (beta header). */
function parseFastMode(markdown: string): { fast: Map<string, { input: number; output: number }>; beta: Set<string> } {
  const fast = new Map<string, { input: number; output: number }>();
  for (const row of tableRecords(markdown, /\| Model \| Input \| Output \|/)) {
    const [name, input, output] = [...row.values()];
    for (const model of name.split('/').map(n => n.trim()).map(n => modelName(n.startsWith('Claude') ? n : `Claude ${n}`))) {
      fast.set(model, { input: price(input)!, output: price(output)! });
    }
  }
  const beta = new Set(tableRecords(markdown, /Status \| Cloud platforms \| Models/)
    .filter(row => /Research preview|Deprecated/.test(row.get('Status') ?? ''))
    .flatMap(row => namesIn(row.get('Models') ?? '')));
  return { fast, beta };
}

/** Thinking modes by model name, from the thinking page's configuration table. */
function parseThinking(markdown: string): Map<string, Record<string, string>> {
  const table = new Map<string, Record<string, string>>();
  for (const row of tableRecords(markdown, /No `thinking` field/)) {
    const cells = [...row.values()];
    table.set(modelName(cells[0]), { none: cells[1], adaptive: cells[2], enabled: cells[3], between: cells[4], disabled: cells[5] });
  }
  return table;
}

/** Models a paragraph says something about, by its leading words. */
function paragraphNames(markdown: string, heading: string, pattern: RegExp): Set<string> {
  const match = pattern.exec(section(markdown, heading));
  return new Set(match ? namesIn(match[1]) : []);
}

const BASE_PARAMETERS: ModelParameter[] = ['maxTokens', 'stop', 'tools', 'toolChoice', 'toolsStrict', 'responseFormat', 'structuredOutput', 'reason', 'serviceTier'];

/**
 * Main scraper function
 */
export async function scrapeAnthropic(outputDir: string): Promise<void> {
  console.log('\n=== Anthropic Scraper ===\n');
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    throw new Error('ANTHROPIC_API_KEY is required: the model list comes from the Models API');
  }
  const [api, pricingPage, thinkingPage, fastPage, midPage] = await Promise.all([
    fetchModels(key),
    fetchMarkdown(`${DOCS}/about-claude/pricing.md`),
    fetchMarkdown(`${DOCS}/build-with-claude/thinking.md`),
    fetchMarkdown(`${DOCS}/build-with-claude/fast-mode.md`),
    fetchMarkdown(`${DOCS}/build-with-claude/mid-conversation-system-messages.md`),
  ]);
  if (!pricingPage || !thinkingPage) {
    throw new Error('The pricing or thinking docs page is missing');
  }
  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(path.join(outputDir, 'anthropic-models.json'), JSON.stringify(api, null, 2));
  console.log(`✓ ${api.length} models from the Models API`);

  const { prices, longContext, webSearch } = parsePricing(pricingPage);
  const { fast, beta } = fastPage ? parseFastMode(fastPage) : { fast: new Map(), beta: new Set<string>() };
  const thinking = parseThinking(thinkingPage);
  // "On Claude A, Claude B, ..., non-default temperature, top_p, or top_k values return a 400 error"
  const noSampling = paragraphNames(thinkingPage, 'Sampling parameters', /^\s*On (.+?), non-default/m);
  // "The exceptions are Claude A, ..., which reject forced tool use"
  const noForced = paragraphNames(thinkingPage, 'Response prefill and forced tool use', /exceptions are (.+?), which reject forced tool use/);
  const midSystem = new Set(tableRecords(midPage ?? '', /Status \| Cloud platforms \| Models/)
    .filter(row => /Claude API/.test(row.get('Cloud platforms') ?? ''))
    .flatMap(row => namesIn(row.get('Models') ?? '')));

  // The newest model of each line (by the API's created_at) is its flagship (Haiku: efficient); the rest are legacy
  const newest = new Map<string, ApiModel>();
  for (const model of api) {
    const line = model.line ?? model.id;
    const current = newest.get(line);
    if (!current || model.created_at > current.created_at) newest.set(line, model);
  }

  const models: ModelInfo[] = api.map((model): ModelInfo => {
    const name = model.display_name;
    const caps = model.capabilities;
    const price = prices.get(name);
    const long = longContext.get(name);
    const modes = thinking.get(name);
    const types = caps?.thinking?.types;
    const efforts = (['low', 'medium', 'high', 'xhigh', 'max'] as ReasoningEffort[]).filter(e => caps?.effort?.[e]?.supported);
    const thinkingMode = !types?.adaptive?.supported ? 'budget'
      : !types.disabled?.supported && !types.between_tools?.supported ? 'always'
      : /^Adaptive/.test(modes?.none ?? '') ? 'default'
      : 'adaptive';

    const capabilities = new Set<ModelCapability>(['chat', 'streaming', 'tools', 'json']);
    const add = (when: boolean | undefined, capability: ModelCapability) => { if (when) capabilities.add(capability); };
    add(caps?.image_input?.supported, 'vision');
    add(caps?.pdf_input?.supported, 'files');
    add(caps?.structured_outputs?.supported, 'structured');
    add(caps?.structured_outputs?.supported, 'toolsStrict');
    add(caps?.thinking?.supported, 'reasoning');

    const line = model.line ?? model.id;
    const tier: ModelTier = newest.get(line) !== model ? 'legacy' : line === 'haiku' ? 'efficient' : 'flagship';
    const fastPrice = fast.get(name);

    return {
      id: model.id,
      provider: 'anthropic',
      name,
      contextWindow: model.max_input_tokens ?? 0,
      maxOutputTokens: model.max_tokens ?? undefined,
      tier,
      tokenizer: 'Claude',
      capabilities,
      supportedParameters: new Set(BASE_PARAMETERS),
      pricing: price ? {
        text: { input: price.input, output: price.output, cached: price.cached, cacheWrite: price.cacheWrite },
        tools: { web_search: webSearch ?? 0.01, web_fetch: 0 },
      } : {},
      reasoningEfforts: efforts.length ? efforts : undefined,
      retiresAt: model.retires_at?.slice(0, 10),
      providerOptions: {
        anthropic: {
          thinking: thinkingMode,
          thinkingOff: types?.between_tools?.supported ? 'between_tools' : types?.disabled?.supported ? 'disabled' : undefined,
          // The thinking page lists the models that refuse sampling ("non-default temperature, top_p, or top_k values return a 400")
          ...(noSampling.has(name) ? { sampling: false } : {}),
          forcedToolChoice: !noForced.has(name),
          midConversationSystem: midSystem.has(name),
          ...(fastPrice ? { fastMode: beta.has(name) ? 'beta' : 'ga' } : {}),
          pricing: {
            cacheWrite1h: price?.cacheWrite1h,
            longContext: long && { threshold: long.threshold, input: long.input, output: long.output, cached: long.cached, cacheWrite: long.cacheWrite, cacheWrite1h: long.cacheWrite1h },
            fast: fastPrice,
          },
        },
      },
      metadata: {
        lifecycle: model.lifecycle,
        line: model.line,
        created: model.created_at.slice(0, 10),
        batch: caps?.batch?.supported,
        citations: caps?.citations?.supported,
        webSearch: caps?.server_tools?.web_search?.supported,
        codeExecution: caps?.server_tools?.code_execution?.supported,
      },
    };
  });
  models.sort((a, b) => a.id.localeCompare(b.id));
  const unpriced = models.filter(m => !m.pricing.text).map(m => m.id);
  console.log(`✓ Parsed ${models.length} models${unpriced.length ? `, no prices for: ${unpriced.join(', ')}` : ''}`);

  await writeModelJSON(models, path.join(outputDir, 'anthropic-modelinfo.json'));
  await writeScraped('anthropic', models);
}

// CLI execution
if (process.argv[1].endsWith('anthropic.ts')) {
  const outputDir = process.argv.slice(2).find((arg) => !arg.startsWith('--')) || path.join(__dirname, '../../data');
  scrapeAnthropic(outputDir).catch((error) => {
    console.error('✗ Anthropic scraping failed:', error);
    process.exit(1);
  });
}
