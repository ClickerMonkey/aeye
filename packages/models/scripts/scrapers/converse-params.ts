/**
 * Which request settings each Bedrock chat model takes (`supportedParameters`),
 * worked out without AWS credentials.
 *
 * Bedrock has no list of them: a model card only sometimes says which sampling
 * settings are refused, and a model sent one it refuses fails the whole request
 * ("`temperature` is deprecated for this model", aeye #201). So it is read, in
 * this order, from:
 *
 * 1. the model card, where it says sampling isn't supported, and which service
 *    tiers Converse takes;
 * 2. OpenRouter's Amazon Bedrock endpoints for the same model, which list what
 *    Bedrock takes for it;
 * 3. the same model on OpenRouter at any host: sampling no host takes, the
 *    model refuses. (Only sampling: a host may lack stop sequences that
 *    Converse has.)
 *
 * A model none of them knows gets what Converse takes of every model.
 * `overrides/aws.ts` then corrects families known to refuse sampling, so a new
 * Claude or GPT is right on the day it appears.
 */

import type { ModelCapability, ModelParameter } from '@aeye/ai';

const OPENROUTER = 'https://openrouter.ai/api/v1';

/** The settings a model may refuse, as OpenRouter names them. */
const REFUSABLE: ReadonlyArray<readonly [ModelParameter, string]> = [['temperature', 'temperature'], ['topP', 'top_p'], ['stop', 'stop']];

/** What OpenRouter says about the same model. */
export interface UpstreamParameters {
  /** What each of its Amazon Bedrock endpoints takes. */
  readonly bedrock: readonly (readonly string[])[];
  /** What any of its hosts takes. */
  readonly any: readonly string[];
}

/** What is known about one Bedrock chat model. */
export interface ConverseEvidence {
  readonly capabilities: ReadonlySet<ModelCapability>;
  /** Its model card, with check icons as ✓ and ✗ and without emphasis or escapes. */
  readonly card: string;
  readonly upstream?: UpstreamParameters;
}

/**
 * Whether a card says the model doesn't take sampling settings. "temperature
 * must be 1.0 or unset" counts: the only value it takes is the default.
 */
export function cardRefusesSampling(card: string): boolean {
  return card.split('\n').some(line =>
    /\btemperature\b/i.test(line) && (/\bmust be 1(\.0)? or unset\b/i.test(line) || /(no longer|not|n't) supported/i.test(line.split(/(?<=\.)\s/).find(s => /\btemperature\b/i.test(s)) ?? '')));
}

/**
 * Whether Converse takes a service tier besides Standard for the model, by its
 * card's table (a card may say that its other tiers aren't for Converse).
 */
export function cardTakesServiceTier(card: string): boolean {
  if (/\bConverse\b[^.\n]{0,40}\bsupports (the )?Standard (tier )?only\b/i.test(card)) {
    return false;
  }
  const lines = card.split('\n');
  const header = lines.findIndex(line => /^\|\s*Standard\s*\|.*\bFlex\b/.test(line));
  if (header < 0) {
    return false;
  }
  const cells = (line = '') => line.trim().slice(1, -1).split('|').map(cell => cell.trim());
  const row = cells(lines[header + 2]);
  return cells(lines[header]).some((tier, i) => /^(Priority|Flex|Reserved)$/.test(tier) && !!row[i]?.startsWith('✓'));
}

/**
 * The settings a Bedrock chat model takes through Converse.
 */
export function converseParameters({ capabilities, card, upstream }: ConverseEvidence): Set<ModelParameter> {
  const out = new Set<ModelParameter>(['maxTokens', 'temperature', 'topP', 'stop']);
  for (const [parameter, name] of REFUSABLE) {
    const refused = upstream?.bedrock.length
      ? upstream.bedrock.some(endpoint => !endpoint.includes(name))
      : parameter !== 'stop' && !!upstream?.any.length && !upstream.any.includes(name);
    if (refused) {
      out.delete(parameter);
    }
  }
  if (cardRefusesSampling(card)) {
    out.delete('temperature');
    out.delete('topP');
  }
  if (capabilities.has('tools')) {
    out.add('tools').add('toolChoice');
  }
  if (capabilities.has('structured')) {
    out.add('responseFormat').add('structuredOutput');
  }
  if (capabilities.has('reasoning')) {
    out.add('reason');
  }
  if (cardTakesServiceTier(card)) {
    out.add('serviceTier');
  }
  return out;
}

/**
 * A model name as both catalogs say it, reduced to what tells models apart:
 * Bedrock's "Claude Haiku 5.5" and OpenRouter's "Anthropic: Claude Haiku 5.5".
 */
export function twinKey(name: string): string {
  return name.toLowerCase()
    .replace(/^[^:]+:\s+/, '')
    .replace(/\(.*?\)/g, ' ')
    .split(/[^a-z0-9.+]+/)
    .map(word => word.replace(/\.0$/, ''))
    .filter(word => word && !['amazon', 'anthropic', 'deepseek', 'meta', 'nvidia', 'openai', 'qwen', 'instruct', 'it', 'pt'].includes(word))
    .join('-');
}

interface OpenRouterEntry {
  id: string;
  name: string;
  supported_parameters?: string[];
}

/** A JSON response, or undefined for one that doesn't exist (404); any other failure is tried again, then thrown. */
async function getJSON<T>(url: string, tries = 4, delay = 1000): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    let problem: string;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (response.ok) return await response.json() as T;
      if (response.status === 404) return undefined;
      problem = `HTTP ${response.status}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (attempt >= tries) throw new Error(`Could not read ${url}: ${problem}`);
    await new Promise(resolve => setTimeout(resolve, delay * 2 ** (attempt - 1)));
  }
}

/**
 * What OpenRouter says about each named model it also has, by the name given.
 * A failure is thrown after several tries: it must fail the scrape (which
 * keeps the last snapshot), not read as models that take everything. A model
 * listed without endpoints (404: gpt-5.6-cyber, 2026-12-22) isn't a failure:
 * the list itself says what it takes.
 */
export async function fetchUpstreamParameters(names: readonly string[], concurrency = 8): Promise<Map<string, UpstreamParameters>> {
  const data = (await getJSON<{ data: OpenRouterEntry[] }>(`${OPENROUTER}/models`))?.data;
  if (!data?.length) {
    throw new Error('OpenRouter lists no models');
  }
  const twins = new Map<string, OpenRouterEntry>();
  for (const entry of data) {
    // `:free`, `:batch` and `~latest` are variants of a model listed plainly too
    if (!/[:~]/.test(entry.id)) twins.set(twinKey(entry.name), entry);
  }
  const found = new Map<string, UpstreamParameters>();
  const wanted = [...new Set(names)].flatMap(name => {
    const twin = twins.get(twinKey(name));
    return twin ? [[name, twin] as const] : [];
  });
  for (let i = 0; i < wanted.length; i += concurrency) {
    await Promise.all(wanted.slice(i, i + concurrency).map(async ([name, twin]) => {
      const model = (await getJSON<{ data: { endpoints: { provider_name: string; supported_parameters?: string[] }[] } }>(`${OPENROUTER}/models/${twin.id}/endpoints`))?.data;
      found.set(name, {
        bedrock: (model?.endpoints ?? []).filter(e => e.provider_name === 'Amazon Bedrock' && e.supported_parameters?.length).map(e => e.supported_parameters!),
        any: twin.supported_parameters ?? [],
      });
    }));
  }
  return found;
}
