/**
 * One hiccup doesn't keep every model from going out: a source whose data is
 * broken is found and held back alone, data lost quietly is noticed, blanks
 * are filled from OpenRouter, and Google's pages are read in both the markups
 * they have had (tables became HTML on 2026-12-14, and prices, thinking
 * levels, sizes and dates read as missing).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModelInfo } from '@aeye/ai';
import { fillFromOpenRouter, hasPrice } from '../fill.js';
import { parseCard } from '../scrapers/aws.js';
import { pageModel, parseDimensions, parsePage, parsePricing, shutdownDates } from '../scrapers/google.js';
import { dropProblem, sourceChange } from './guard.js';
import { changedSources, isolate, sourceFiles } from './verify.js';

const model = (id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  id, provider: 'google', name: id, capabilities: new Set(['chat']), tier: 'efficient', pricing: {}, contextWindow: 1000, ...extra,
}) as ModelInfo;

describe('isolating the source that breaks the tests', () => {
  /** Fails whenever one of `bad` has new data; records what it was asked, as the files would be left. */
  const tests = (...bad: string[]) => {
    const runs: string[][] = [];
    return { runs, check: async (use: readonly string[]) => { runs.push([...use]); return !use.some(s => bad.includes(s)); } };
  };

  it('runs once when everything passes', async () => {
    const { runs, check } = tests();
    assert.deepEqual(await isolate(['aws', 'google', 'openai'], check), { kept: ['aws', 'google', 'openai'], held: [] });
    assert.equal(runs.length, 1);
  });

  it('holds back only the ones that fail', async () => {
    assert.deepEqual(await isolate(['aws', 'google', 'openai'], tests('google').check), { kept: ['aws', 'openai'], held: ['google'] });
    assert.deepEqual(await isolate(['aws', 'google', 'openai'], tests('aws', 'openai').check), { kept: ['google'], held: ['aws', 'openai'] });
    assert.deepEqual(await isolate(['aws'], tests('aws').check), { kept: [], held: ['aws'] });
  });

  it('holds back nothing for a test that failed by chance', async () => {
    let first = true;
    assert.deepEqual(await isolate(['aws', 'google'], async () => { const pass = !first; first = false; return pass; }), { kept: ['aws', 'google'], held: [] });
  });

  it('blames the code when it fails with none of the new data', async () => {
    assert.equal(await isolate(['aws', 'google'], async () => false), undefined);
  });

  it('knows which files are whose', () => {
    assert.deepEqual(changedSources(['packages/models/scraped/aws.json', 'packages/models/src/models/aws.ts', 'packages/models/src/models/index.ts', 'packages/ollama/src/catalog-data.ts', 'README.md']), ['aws', 'ollama']);
    for (const source of ['aws', 'ollama']) assert.deepEqual(changedSources(sourceFiles(source)), [source]);
  });
});

describe('noticing lost data', () => {
  const full = Array.from({ length: 20 }, (_, i) => model(`m${i}`, {
    pricing: { text: { input: 1, output: 2 } }, reasoningEfforts: ['low', 'high'], embedding: { dimensions: 3072 },
  }));

  for (const [what, lost] of Object.entries({
    'prices, though their empty groups stay': { pricing: { text: {} } },
    'reasoning efforts': { reasoningEfforts: undefined },
    'embedding sizes': { embedding: undefined },
  } satisfies Record<string, Partial<ModelInfo>>)) {
    it(`holds back a source that lost its ${what}`, () => {
      assert.match(dropProblem(sourceChange('google', full, full.map(m => ({ ...m, ...lost })))) ?? '', /on 20 of its 20/);
    });
  }

  it('lets a price change through', () => {
    assert.equal(dropProblem(sourceChange('google', full, full.map(m => ({ ...m, pricing: { text: { input: 3, output: 4 } } })))), undefined);
  });
});

describe('filling blanks from OpenRouter', () => {
  const twin = model('google/gemini-9-flash', {
    name: 'Google: Gemini 9 Flash', contextWindow: 5000, maxOutputTokens: 700, supportedParameters: new Set(['maxTokens']),
    pricing: { text: { input: 1, output: 2, cached: 0.1, cacheWrite: 0.2 } },
  });
  const blank = model('gemini-9-flash', { name: 'Gemini 9 Flash', contextWindow: 0, pricing: { text: {} } });

  it('fills what the provider leaves blank, and says so', () => {
    const [out] = fillFromOpenRouter('google', [blank], [twin]);
    assert.deepEqual(out.pricing, { text: { input: 1, output: 2, cached: 0.1 } });
    assert.equal(out.contextWindow, 5000);
    assert.equal(out.maxOutputTokens, 700);
    assert.deepEqual([...out.supportedParameters!], ['maxTokens']);
    assert.deepEqual(out.metadata?.fromOpenRouter, ['pricing', 'contextWindow', 'maxOutputTokens', 'supportedParameters']);
  });

  it('never replaces what the provider says', () => {
    const own = model('gemini-9-flash', { name: 'Gemini 9 Flash', maxOutputTokens: 5, supportedParameters: new Set(['stop']), pricing: { text: { input: 9 } } });
    assert.deepEqual(fillFromOpenRouter('google', [own], [twin]), [own]);
  });

  it('leaves Bedrock the output limit and cache prices, which change what is sent', () => {
    const [out] = fillFromOpenRouter('aws', [blank], [twin]);
    assert.deepEqual(out.pricing, { text: { input: 1, output: 2 } });
    assert.equal(out.maxOutputTokens, undefined);
  });

  it('uses only the same model, of the same vendor', () => {
    assert.deepEqual(fillFromOpenRouter('openai', [blank], [twin]), [blank]);
    assert.deepEqual(fillFromOpenRouter('google', [blank], [{ ...twin, id: 'google/gemini-9-flash:free' }]), [blank]);
    const gemma = model('gemma-4-31b-it', { name: 'Gemma 4 31B' });
    assert.ok(!hasPrice(fillFromOpenRouter('google', [gemma], [{ ...twin, id: 'google/gemma-4-31b-it', name: 'Google: Gemma 4 31B' }])[0].pricing));
  });
});

describe('reading Google\'s pages, in HTML tables or the older tags', () => {
  const row = (...cells: string[]) => `<tr>\n${cells.map(c => `<td>\n\n${c}\n\n</td>`).join('\n')}\n</tr>\n`;

  it('reads types, badges and tiers from HTML', () => {
    const page = `<table>\n${row('Supported data types', '**Inputs**\nText, image, and [Documents](/docs/x) (PDF)\n\n**Output**\nAudio')}${row('Capabilities', '[**Image generation**](/a)\n\nnot-supported\n\n[**Thinking**](/b)\n\nSupported (low, medium, high)\n\n[**Function calling**](/c)\n\nsupported')}${row('Consumption options', '[**Batch API**](/d)\n\nsupported\n\n[**Flex inference**](/e)\n\nnot-supported')}</table>`;
    const facts = parsePage(page);
    assert.ok(facts.inputs.includes('image') && facts.inputs.some(i => i.includes('pdf')));
    assert.deepEqual(facts.outputs, ['audio']);
    assert.equal(facts.badges.get('Image generation')?.supported, false);
    assert.deepEqual([facts.badges.get('Thinking')?.supported, facts.badges.get('Thinking')?.label], [true, 'low, medium, high']);
    assert.equal(facts.badges.get('Function calling')?.supported, true);
    assert.deepEqual([...facts.consumption], [['Batch API', true], ['Flex inference', false]]);
  });

  it('reads types and badges from tags', () => {
    const facts = parsePage('Supported data types\n* **Inputs** Text, image\n* **Output** Text\n\n[**Thinking**](/b) {% badge label=Supported (low, high) type="supported" /%}\n');
    assert.deepEqual(facts.inputs.slice(0, 2), ['text', 'image']);
    assert.deepEqual(facts.outputs, ['text']);
    assert.equal(facts.badges.get('Thinking')?.supported, true);
  });

  it('reads prices by tier, of the day', () => {
    const table = (input: string, output: string) => `<table>\n<thead>\n${row('Feature', 'Free Tier', 'Paid Tier')}</thead>\n<tbody>\n${row('Input price', 'Not available', input)}${row('Output price (including thinking tokens)', 'Not available', output)}</tbody>\n</table>`;
    const section = `Intro.\n\nStandard\n\n${table('$0.75 through December 31, 2026.   \n$1.50 starting January 1, 2027.', '$20.00')}\n\nBatch\n\n${table('$0.40', '$10.00')}\n`;
    const { pricing, extra } = parsePricing(section, 'chat', '2026-12-17');
    assert.deepEqual([pricing.text?.input, pricing.text?.output], [0.75, 20]);
    assert.deepEqual(extra.batchPricing, { input: 0.4, output: 10 });
    assert.equal(parsePricing(section, 'chat', '2027-01-02').pricing.text?.input, 1.5);
  });

  it('reads embedding sizes on the label\'s line or the next', () => {
    const sizes = { min: 128, max: 3072, recommended: [768, 1536, 3072] };
    assert.deepEqual(parseDimensions('**Output dimension size**\nFlexible, supports: 128 - 3072, Recommended: 768, 1536, 3072\n'), sizes);
    assert.deepEqual(parseDimensions('* **Output dimension size** Flexible, supports: 128 - 3072, Recommended: 768, 1536, 3072\n'), sizes);
  });

  it('reads shutdown dates from both', () => {
    assert.deepEqual([...shutdownDates(`<table>\n${row('Model', 'Release date', 'Shutdown date')}${row('`gemini-9-pro`', 'June 17, 2025', 'December 1, 2026')}${row('`gemini-9-live`', 'June 1, 2026', 'No shutdown date announced')}</table>`)], [['gemini-9-pro', '2026-12-01']]);
    assert.deepEqual([...shutdownDates('* `gemini-9-pro`\n* June 17, 2025\n* December 1, 2026\n')], [['gemini-9-pro', '2026-12-01']]);
  });

  it('reads which model a page is about, for one redirected from an old name', () => {
    assert.equal(pageModel(`# Gemini Nine\n\nGemini Nine (\`gemini-nine\`)\n<table>${row('Property', 'Description')}${row('Model code', '`gemini-nine`')}</table>`), 'gemini-nine');
    assert.equal(pageModel('# Not a model page'), undefined);
  });
});

describe('reading Bedrock model cards, with checks as icons alone or (since 2026-12-20) followed by words', () => {
  const card = (words: boolean) => {
    const mark = (label: string, on: boolean) => `![${on ? '' : 'not-'}supported](https://docs.aws.amazon.com/images/icons/icon-${on ? 'yes' : 'no'}.png) ${label}${words ? ` — ${on ? 'Yes' : 'No'}` : ''}`;
    return [
      '# Acme One', '', '+ **Context window:** 300K tokens', '',
      '| **Input Modalities** | **Output Modalities** | **[APIs supported](apis.html)** | **[Endpoints supported](endpoints.html)** | ', '| --- | --- | --- | --- | ',
      `| ${mark('Image', true)} | ${mark('Image', false)} | ${mark('Invoke', true)} | ${mark('bedrock-runtime', true)} | `,
      `| ${mark('Text', true)} | ${mark('Text', true)} | ${mark('Converse', true)} |  | `,
      `| ${mark('Video', false)} | ${mark('Video', false)} |  |  | `, '',
      '**Features supported using `bedrock-runtime` endpoint**', '', '| **Supported** | **Not Supported** | ', '| --- | --- | ',
      `|  + ${mark('[Response streaming](/api.html)', true)}<br />+ ${mark('[Guardrails](guardrails.html)', true)}  |  + ${mark('[Structured outputs](structured-output.md)', false)}  | `, '',
      '| **Endpoint** | **Model ID** | **In-Region endpoint URL** | **Geo inference ID** | **Global inference ID** | ', '| --- | --- | --- | --- | --- | ',
      '| bedrock-runtime | acme.one-v1:0 | https://bedrock-runtime.{region}.amazonaws.com | Not supported | Not supported | ', '',
    ].join('\n');
  };

  for (const words of [false, true]) {
    it(words ? 'icons followed by words' : 'icons alone', () => {
      const model = parseCard(card(words), new Map())?.model;
      assert.equal(model?.id, 'acme.one-v1:0');
      assert.deepEqual([...model.capabilities].sort(), ['chat', 'streaming', 'tools', 'vision']);
    });
  }
});
