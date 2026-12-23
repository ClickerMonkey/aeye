/**
 * What the catalog says each chat model takes (`supportedParameters`). A
 * model with none is sent everything, and one sent a setting it refuses fails
 * the whole request (aeye #201): so every chat model says, and a model newer
 * than anything known here defaults to what its family takes.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModelInfo } from '@aeye/ai';
import { awsModelOptions } from '@aeye/aws';
import { overrides as aws } from '../../overrides/aws.js';
import { anthropicModels } from '../../src/models/anthropic.js';
import { awsModels } from '../../src/models/aws.js';
import { googleModels } from '../../src/models/google.js';
import { openaiModels } from '../../src/models/openai.js';
import { mergeOverrides } from '../merge.js';
import { cardRefusesSampling, cardTakesServiceTier, converseParameters, fetchUpstreamParameters, twinKey } from '../scrapers/converse-params.js';

const chat = (models: readonly ModelInfo[]) => models.filter(m => m.capabilities.has('chat'));
const ids = (models: readonly ModelInfo[]) => models.map(m => m.id);
const aChat = (id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  id, provider: 'aws', name: id, capabilities: new Set(['chat', 'tools', 'reasoning']), tier: 'efficient', pricing: {}, contextWindow: 1000, ...extra,
}) as ModelInfo;

describe('the catalog\'s parameters', () => {
  for (const [name, models] of Object.entries({ aws: awsModels, openai: openaiModels, anthropic: anthropicModels, google: googleModels })) {
    it(`every ${name} chat model says what it takes`, () => {
      assert.deepEqual(ids(chat(models).filter(m => !m.supportedParameters?.size)), []);
    });
  }

  it('Claude Haiku 5.5 on Bedrock takes no sampling (#201)', () => {
    const params = awsModels.find(m => m.id === 'anthropic.claude-haiku-5-5')!.supportedParameters!;
    assert.ok(params.has('maxTokens') && params.has('stop') && params.has('tools') && params.has('structuredOutput'));
    assert.ok(!params.has('temperature') && !params.has('topP'));
  });

  it('no Claude on Bedrock takes sampling that the same Claude refuses on Anthropic\'s API', () => {
    const first = new Map(anthropicModels.map(m => [m.id, m]));
    const twins = awsModels.flatMap(m => {
      const twin = first.get(m.id.replace(/^anthropic\./, '').replace(/-v\d+(:\d+)?$/, ''));
      return twin ? [[m, twin] as const] : [];
    });
    assert.ok(twins.length >= 10, `only ${twins.length} Claude models matched`);
    const refuses = (twin: ModelInfo) => (twin.providerOptions as { anthropic?: { sampling?: boolean } } | undefined)?.anthropic?.sampling === false;
    assert.ok(twins.some(([, twin]) => refuses(twin)));
    const wrong = twins.filter(([m, twin]) => refuses(twin) && (m.supportedParameters!.has('temperature') || m.supportedParameters!.has('topP')));
    assert.deepEqual(ids(wrong.map(([m]) => m)), []);
  });

  it('a Bedrock model whose reasoning is sent lists it, or it would be dropped', () => {
    assert.deepEqual(ids(chat(awsModels).filter(m => awsModelOptions(m).reasoning !== 'none' && !m.supportedParameters!.has('reason'))), []);
  });

  it('a new Claude, GPT or Kimi K3 on Bedrock starts without the settings its family refuses', () => {
    const everything = new Set(['maxTokens', 'temperature', 'topP', 'stop'] as const);
    const { models } = mergeOverrides(['anthropic.claude-haiku-9', 'openai.gpt-9-nova', 'moonshotai.kimi-k3.9', 'openai.gpt-oss-999b', 'acme.model-1'].map(id => aChat(id, { supportedParameters: new Set(everything) })), aws);
    const takes = Object.fromEntries(models.map(m => [m.id, ['temperature', 'topP', 'stop'].filter(p => m.supportedParameters!.has(p as 'stop'))]));
    assert.deepEqual(takes, {
      'anthropic.claude-haiku-9': ['stop'],
      'openai.gpt-9-nova': [],
      'moonshotai.kimi-k3.9': ['stop'],
      'openai.gpt-oss-999b': ['temperature', 'topP', 'stop'],
      'acme.model-1': ['temperature', 'topP', 'stop'],
    });
  });
});

describe('reading what a Bedrock model takes', () => {
  const tiers = (row: string) => `| Standard | Priority | Flex | Reserved | \n| --- | --- | --- | --- | \n| ${row} | `;
  const params = (extra: Partial<Parameters<typeof converseParameters>[0]> = {}) => [...converseParameters({ capabilities: new Set(['chat']), card: '', ...extra })];

  it('a model nothing is known of takes what Converse takes', () => {
    assert.deepEqual(params(), ['maxTokens', 'temperature', 'topP', 'stop']);
  });

  it('reads the refusals cards state', () => {
    assert.ok(cardRefusesSampling('+ Sampling parameters: temperature must be 1.0 or unset; top_p must be 0.99 or unset'));
    assert.ok(cardRefusesSampling('Starting with Claude Opus 4.7, `temperature`, `top_p`, and `top_k` parameters are no longer supported. Omit them.'));
    assert.ok(!cardRefusesSampling('such as `system` prompts, `temperature`, `topP`, and `toolConfig`, see the schema'));
    assert.ok(!cardRefusesSampling('Set the temperature as you like. Priority is not supported.'));
    assert.deepEqual(params({ card: '+ Sampling parameters: temperature must be 1.0 or unset' }), ['maxTokens', 'stop']);
  });

  it('believes the Bedrock endpoints over the other hosts', () => {
    const all = ['max_tokens', 'temperature', 'top_p', 'stop'];
    assert.deepEqual(params({ upstream: { bedrock: [all, ['max_tokens', 'stop']], any: all } }), ['maxTokens', 'stop']);
    assert.deepEqual(params({ upstream: { bedrock: [all], any: ['max_tokens'] } }), ['maxTokens', 'temperature', 'topP', 'stop']);
  });

  it('takes sampling no host takes as refused, but not stop sequences', () => {
    assert.deepEqual(params({ upstream: { bedrock: [], any: ['max_tokens'] } }), ['maxTokens', 'stop']);
    assert.deepEqual(params({ upstream: { bedrock: [], any: [] } }), ['maxTokens', 'temperature', 'topP', 'stop']);
  });

  it('reads the service tiers Converse takes', () => {
    assert.ok(cardTakesServiceTier(tiers('✓ | ✓ | ✓ | ✗')));
    assert.ok(!cardTakesServiceTier(tiers('✓ | ✗ | ✗ | ✗')));
    assert.ok(!cardTakesServiceTier(`the Converse API supports Standard only.\n${tiers('✓ | ✓ | ✓ | ✗')}`));
    assert.ok(!cardTakesServiceTier('no table'));
  });

  it('goes by the list for a model OpenRouter lists without endpoints (404), and keeps the others', async (t) => {
    const entry = (id: string) => ({ id: `acme/${id}`, name: `Acme: ${id}`, supported_parameters: ['max_tokens'] });
    t.mock.method(globalThis, 'fetch', async (url: string) =>
      url.endsWith('/models') ? Response.json({ data: [entry('One'), entry('Two')] })
      : url.includes('/One/') ? new Response('', { status: 404 })
      : Response.json({ data: { endpoints: [{ provider_name: 'Amazon Bedrock', supported_parameters: ['stop'] }] } }));
    const found = await fetchUpstreamParameters(['One', 'Two']);
    assert.deepEqual(found.get('One'), { bedrock: [], any: ['max_tokens'] });
    assert.deepEqual(found.get('Two'), { bedrock: [['stop']], any: ['max_tokens'] });
  });

  it('lists what its capabilities take', () => {
    assert.deepEqual(params({ capabilities: new Set(['chat', 'tools', 'structured', 'reasoning']) }).slice(4), ['tools', 'toolChoice', 'responseFormat', 'structuredOutput', 'reason']);
  });

  it('matches a model by name across catalogs, and not its neighbours', () => {
    assert.equal(twinKey('Claude Haiku 5.5'), twinKey('Anthropic: Claude Haiku 5.5'));
    assert.equal(twinKey('Llama 3.1 8B Instruct'), twinKey('Meta: Llama 3.1 8B Instruct'));
    assert.notEqual(twinKey('Command R'), twinKey('Cohere: Command R+ (08-2024)'));
    assert.notEqual(twinKey('Claude Opus 5'), twinKey('Anthropic: Claude Opus 5.5'));
  });
});
