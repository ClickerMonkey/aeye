/**
 * AWS Bedrock overrides, merged over `scraped/aws.json` by
 * `npm run models:merge` (see overrides/types.ts for the layers).
 *
 * What `@aeye/aws` reads per model (`AWSModelOptions`) isn't in Bedrock's
 * model cards: how reasoning is sent, whether Claude can turn thinking off
 * or be forced to call a tool, and how an embedding model is called. Claude
 * on Bedrock behaves as Claude does on Anthropic's API
 * (docs/plans/anthropic-measured-2026-11.md), and its strict dialect is
 * Anthropic's through Converse.
 *
 * - `rules`: one family rule per vendor whose new models arrive often and
 *   behave like the newest of their line (Claude, OpenAI); justified in
 *   docs/plans/model-driven-2026-11-29.md § Pattern rules.
 * - `models`: every Claude, Nova and embedding model by exact id.
 */

import type { ModelPatch, ProviderOverrides } from './types.js';

/** Claude that still takes `temperature` and `topP` (4.6 and earlier): one at a time, as the Claude rule says. */
const sampling: ModelPatch = { supportedParameters: { add: ['temperature', 'topP'] } };

/** Claude that always thinks: `disabled` is a 400; most also reject a forced tool choice. */
const alwaysThinks = (forcedToolChoice: boolean): ModelPatch => ({
  providerOptions: { aws: { reasoning: 'claude-adaptive', thinkingOff: false, forcedToolChoice } },
});

/** Claude before 4.6: a thinking token budget, no adaptive thinking. */
const budget: ModelPatch = { ...sampling, providerOptions: { aws: { reasoning: 'claude-budget' } } };

/** Claude before 4.5: no strict tools or structured output. */
const notStrict: ModelPatch = { capabilities: { remove: ['toolsStrict'] }, supportedParameters: { add: ['temperature', 'topP'], remove: ['toolsStrict'] } };

export const overrides: ProviderOverrides = {
  provider: 'aws',
  // Zero data retention on Bedrock is the account's or project's data retention mode `none` per Region: nothing is
  // written to durable storage or shared with the model provider (docs.aws.amazon.com/bedrock/latest/userguide/
  // data-retention.html, read 2026-11-30). @aeye/aws refuses a ZDR call without `privacy.zdrAccount`.
  defaults: {
    privacy: { zdr: true, zdrBy: 'account' },
    capabilities: { add: ['zdr' as const] },
  },
  rules: [
    {
      match: '^anthropic\\.claude-(fable|mythos)-',
      why: 'Claude Covered Models on Bedrock require the aws_review retention mode (data-retention guide, 2026-11-30)',
      over: true,
      set: { privacy: { zdr: false, reason: 'Bedrock serves the Claude Covered Models (Fable, Mythos) only with 30-day retention for review' }, capabilities: { remove: ['zdr' as const] } },
    },
    {
      match: '^anthropic\\.claude-',
      why: 'Claude on Bedrock: the Anthropic strict dialect through Converse, strict tools (4.5 and later), adaptive thinking (4.6 and later), and no sampling settings (4.7 and later refuse the request: aeye #201); older models are corrected by id below',
      over: true,
      set: {
        schema: { base: 'anthropic' },
        capabilities: { add: ['toolsStrict'] },
        supportedParameters: { add: ['maxTokens', 'stop', 'tools', 'toolChoice', 'toolsStrict'], remove: ['temperature', 'topP'] },
        providerOptions: { aws: { reasoning: 'claude-adaptive', samplingTogether: false } },
      },
    },
    {
      match: '^openai\\.gpt-(?!oss)',
      why: 'GPT-5.4 and later refuse temperature, top_p and stop on Bedrock (OpenRouter\'s Amazon Bedrock endpoints, 2026-12-17); new ones arrive before any source lists their parameters',
      over: true,
      set: { supportedParameters: { add: ['maxTokens', 'tools', 'toolChoice'], remove: ['temperature', 'topP', 'stop'] } },
    },
    {
      match: '^moonshot(ai)?\\.kimi-k3',
      why: 'Kimi K3 refuses temperature and top_p on Bedrock (OpenRouter\'s Amazon Bedrock endpoints, 2026-12-17); Bedrock names its variants differently, so they aren\'t always matched there',
      over: true,
      set: { supportedParameters: { add: ['maxTokens', 'stop', 'tools', 'toolChoice'], remove: ['temperature', 'topP'] } },
    },
    {
      match: '^openai\\.',
      why: 'OpenAI models on Bedrock take an OpenAI-style reasoning_effort; their cards list no efforts',
      set: { providerOptions: { aws: { reasoning: 'effort' } }, supportedParameters: { add: ['reason'] } },
    },
    // The tokenizer of each vendor's models, which Bedrock's cards don't give (the others come from OpenRouter's
    // twin, see fill.ts)
    { match: '^anthropic\\.', why: 'Claude reads text with Claude\'s tokenizer', set: { tokenizer: 'Claude' } },
    { match: '^amazon\\.nova-', why: 'Nova models read text with Nova\'s tokenizer', set: { tokenizer: 'Nova' } },
    { match: '^cohere\\.', why: 'Cohere models read text with Cohere\'s tokenizer', set: { tokenizer: 'Cohere' } },
    { match: '^deepseek\\.', why: 'DeepSeek models read text with DeepSeek\'s tokenizer', set: { tokenizer: 'DeepSeek' } },
    { match: '^google\\.gemma-', why: 'Gemma reads text with Gemma\'s tokenizer', set: { tokenizer: 'Gemma' } },
    { match: '^meta\\.llama3-', why: 'Llama 3 models read text with the Llama 3 tokenizer', set: { tokenizer: 'Llama3' } },
    { match: '^meta\\.llama4-', why: 'Llama 4 models read text with the Llama 4 tokenizer', set: { tokenizer: 'Llama4' } },
    { match: '^mistral\\.', why: 'Mistral models read text with Mistral\'s tokenizer', set: { tokenizer: 'Mistral' } },
    { match: '^openai\\.', why: 'OpenAI models read text with OpenAI\'s tokenizers', set: { tokenizer: 'GPT' } },
    { match: '^qwen\\.qwen3', why: 'Qwen3 models read text with the Qwen3 tokenizer', set: { tokenizer: 'Qwen3' } },
    { match: '^xai\\.grok-', why: 'Grok reads text with Grok\'s tokenizer', set: { tokenizer: 'Grok' } },
    {
      match: '^(amazon\\.nova-.*embeddings|twelvelabs\\.marengo)',
      why: 'They take audio to embed it; `hearing` is transcribing it',
      over: true,
      set: { capabilities: { remove: ['hearing'] } },
    },
    {
      match: '^amazon\\.nova-.*sonic',
      why: 'Nova Sonic gives the speaker\'s words while it listens (@aeye/aws transcribeLive) and takes no recordings; speech prices from the AmazonBedrock price list (us-east-1, 2026-12-01), the same for 2.0 and 2.5, which the cards leave out',
      over: true,
      set: {
        capabilities: { add: ['hearing'] },
        supportedParameters: { add: ['transcribeLive', 'transcribePrompt'] },
        pricing: { text: { input: 0.33, output: 2.75 }, audio: { input: 3, output: 12 } },
      },
    },
    {
      match: '^mistral\\.voxtral-',
      why: 'Voxtral transcribes through Converse (@aeye/aws), which takes these settings; listed so ai.transcribe can pick it with a prompt or a stream',
      set: {
        supportedParameters: {
          add: ['maxTokens', 'temperature', 'topP', 'stop', 'tools', 'toolChoice', 'responseFormat', 'structuredOutput', 'serviceTier', 'transcribePrompt', 'transcribeStream'],
        },
      },
    },
  ],
  models: {
    // Claude that always thinks (Anthropic measured 2026-11-29: `disabled` 400s; forced tool choice 400s except on Fable 5)
    'anthropic.claude-opus-5-5': alwaysThinks(false),
    'anthropic.claude-sonnet-5-5': alwaysThinks(false),
    'anthropic.claude-fable-5': alwaysThinks(true),
    'anthropic.claude-fable-5-1': alwaysThinks(false),
    'anthropic.claude-mythos-5-1': alwaysThinks(false),
    // New in the 2026-11-29 scrape; as on the Claude API (measured there): always thinks, no forced tools
    'anthropic.claude-fable-5-2': alwaysThinks(false),
    'anthropic.claude-mythos-5-2': alwaysThinks(false),
    // Claude 4.6 takes every effort but xhigh (added with Opus 4.7)
    'anthropic.claude-opus-4-6-v1': { ...sampling, reasoningEfforts: ['low', 'medium', 'high', 'max'] },
    'anthropic.claude-sonnet-4-6': { ...sampling, reasoningEfforts: ['low', 'medium', 'high', 'max'] },
    // Claude 4.5: budgets, strict
    'anthropic.claude-opus-4-5-20251101-v1:0': budget,
    'anthropic.claude-sonnet-4-5-20250929-v1:0': budget,
    'anthropic.claude-haiku-4-5-20251001-v1:0': budget,
    // Claude 4 and 4.1: budgets, not strict
    'anthropic.claude-opus-4-1-20250805-v1:0': { ...budget, ...notStrict },
    'anthropic.claude-sonnet-4-20250514-v1:0': { ...budget, ...notStrict, providerOptions: { aws: { reasoning: 'claude-budget', samplingTogether: true } } },
    // Claude 3 Haiku: no thinking, not strict
    'anthropic.claude-3-haiku-20240307-v1:0': { ...notStrict, providerOptions: { aws: { reasoning: 'none', samplingTogether: true } } },
    // Nova 2 Lite reasons through reasoningConfig
    'amazon.nova-2-lite-v1:0': { providerOptions: { aws: { reasoning: 'nova' } } },
    // How each embedding model is called. Vector sizes come from OpenRouter's entries for the same models (fill.ts);
    // Nova Multimodal Embeddings' is its documented default (docs.aws.amazon.com/nova/latest/userguide/
    // embeddings-schema.html: embeddingDimension 256 | 384 | 1024 | 3072, default 3072; read 2026-12-30). Titan G1
    // text-02 and the Marengo models have no size in Amazon's or TwelveLabs' docs, so they stay unsized.
    'amazon.titan-embed-text-v1': { providerOptions: { aws: { embedding: 'titan-text' } } },
    'amazon.titan-embed-text-v2:0': { providerOptions: { aws: { embedding: 'titan-text' } } },
    'amazon.titan-embed-g1-text-02': { providerOptions: { aws: { embedding: 'titan-text' } } },
    'amazon.titan-embed-image-v1': { capabilities: { add: ['imageEmbedding', 'crossModalEmbedding'] }, providerOptions: { aws: { embedding: 'titan-multimodal' } } },
    'amazon.nova-2-multimodal-embeddings-v1:0': { embedding: { dimensions: 3072 }, capabilities: { add: ['imageEmbedding', 'crossModalEmbedding'] }, providerOptions: { aws: { embedding: 'nova-multimodal' } } },
    'cohere.embed-english-v3': { capabilities: { add: ['imageEmbedding', 'crossModalEmbedding'] }, providerOptions: { aws: { embedding: 'cohere' } } },
    'cohere.embed-multilingual-v3': { capabilities: { add: ['imageEmbedding', 'crossModalEmbedding'] }, providerOptions: { aws: { embedding: 'cohere' } } },
    'cohere.embed-v4:0': { capabilities: { add: ['imageEmbedding', 'crossModalEmbedding'] }, providerOptions: { aws: { embedding: 'cohere' } } },
  },
};
