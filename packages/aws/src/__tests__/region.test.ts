/**
 * Region-correct model ids: what the client region's listings say
 * (ListFoundationModels + ListInferenceProfiles) decides the id a call
 * sends, model discovery, and zero data retention as Bedrock answers it.
 * Both Bedrock clients are mocked.
 */

import type { ModelInfo } from '@aeye/ai';
import {
  AccessDeniedException,
  BedrockClient,
  type FoundationModelSummary,
  GetAccountDataRetentionCommand,
  GetModelInvocationLoggingConfigurationCommand,
  type InferenceProfileSummary,
  ListFoundationModelsCommand,
  ListInferenceProfilesCommand,
  type LoggingConfig,
} from '@aws-sdk/client-bedrock';
import { BedrockRuntimeClient, ConverseCommand, ValidationException } from '@aws-sdk/client-bedrock-runtime';
import { AWSBedrockProvider, type AWSBedrockConfig } from '../aws.js';
import { pickProfile, regionGeographies, withoutVariantSuffix } from '../region.js';

const credentials = { accessKeyId: 'a', secretAccessKey: 'b' };
const config = (region: string, extra: Partial<AWSBedrockConfig> = {}): AWSBedrockConfig => ({ region, credentials, ...extra });

const summary = (modelId: string, types: string[], extra: Partial<FoundationModelSummary> = {}): FoundationModelSummary => ({
  modelId,
  modelArn: `arn:aws:bedrock:us-east-2::foundation-model/${modelId}`,
  modelName: modelId,
  inputModalities: ['TEXT'],
  outputModalities: ['TEXT'],
  responseStreamingSupported: true,
  inferenceTypesSupported: types as FoundationModelSummary['inferenceTypesSupported'],
  ...extra,
});

const profile = (id: string, model: string, extra: Partial<InferenceProfileSummary> = {}): InferenceProfileSummary => ({
  inferenceProfileId: id,
  inferenceProfileName: id,
  inferenceProfileArn: `arn:aws:bedrock:us-east-2:123:inference-profile/${id}`,
  status: 'ACTIVE',
  type: 'SYSTEM_DEFINED',
  models: ['us-east-1', 'us-east-2', 'us-west-2'].map(r => ({ modelArn: `arn:aws:bedrock:${r}::foundation-model/${model}` })),
  ...extra,
});

/** us-east-2 as the issue describes it. */
const US_EAST_2 = {
  summaries: [
    summary('amazon.nova-micro-v1:0', ['INFERENCE_PROFILE']),
    summary('amazon.titan-text-express-v1', ['ON_DEMAND']),
    summary('meta.llama3-1-8b-instruct-v1:0', ['INFERENCE_PROFILE']),
    summary('meta.llama3-1-8b-instruct-v1:0:128k', ['PROVISIONED']),
  ],
  profiles: [
    profile('us.amazon.nova-micro-v1:0', 'amazon.nova-micro-v1:0'),
    profile('us.anthropic.claude-3-haiku-20240307-v1:0', 'anthropic.claude-3-haiku-20240307-v1:0'),
    profile('us.meta.llama3-1-8b-instruct-v1:0', 'meta.llama3-1-8b-instruct-v1:0'),
    profile('global.anthropic.claude-opus-5-5', 'anthropic.claude-opus-5-5'),
    profile('us.anthropic.claude-old', 'anthropic.claude-old', { status: 'INACTIVE' as InferenceProfileSummary['status'] }),
  ],
};

/**
 * Answer the Bedrock control plane with `listing` (profiles split over two
 * pages), or with `profilesError` for ListInferenceProfiles.
 */
function fakeControlPlane(listing: { summaries: FoundationModelSummary[]; profiles: InferenceProfileSummary[] }, options: { profilesError?: Error; logging?: LoggingConfig | Error; retention?: string | Error } = {}): object[] {
  const sent: object[] = [];
  jest.spyOn(BedrockClient.prototype, 'send').mockImplementation(async (command: object) => {
    sent.push(command);
    if (command instanceof ListFoundationModelsCommand) {
      return { modelSummaries: listing.summaries, $metadata: {} };
    }
    if (command instanceof ListInferenceProfilesCommand) {
      if (options.profilesError) throw options.profilesError;
      expect(command.input.typeEquals).toBe('SYSTEM_DEFINED');
      const half = Math.ceil(listing.profiles.length / 2);
      return command.input.nextToken
        ? { inferenceProfileSummaries: listing.profiles.slice(half), $metadata: {} }
        : { inferenceProfileSummaries: listing.profiles.slice(0, half), nextToken: 'page-2', $metadata: {} };
    }
    if (command instanceof GetModelInvocationLoggingConfigurationCommand) {
      if (options.logging instanceof Error) throw options.logging;
      return { loggingConfig: options.logging, $metadata: {} };
    }
    if (command instanceof GetAccountDataRetentionCommand) {
      if (options.retention instanceof Error) throw options.retention;
      return { mode: options.retention, $metadata: {} };
    }
    throw new Error(`unexpected ${command.constructor.name}`);
  });
  return sent;
}

/** Record the model ids Converse is sent; ids starting with `fail.` are refused as needing a profile. */
function fakeRuntime(): string[] {
  const sent: string[] = [];
  jest.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation(async (command: object) => {
    const modelId = command instanceof ConverseCommand ? command.input.modelId ?? '' : '';
    sent.push(modelId);
    if (modelId.startsWith('fail.')) {
      throw new ValidationException({ message: `Invocation of model ID ${modelId} with on-demand throughput isn’t supported.`, $metadata: {} });
    }
    return { output: { message: { role: 'assistant', content: [{ text: 'ok' }] } }, stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, $metadata: {} };
  });
  return sent;
}

const registryModel = (id: string, metadata: Record<string, unknown> = { inRegion: true }): ModelInfo => ({
  provider: 'aws', id, name: `Registry ${id}`, tier: 'efficient', capabilities: new Set(['chat', 'tools']), pricing: { text: { input: 1, output: 2 } }, contextWindow: 128_000, metadata,
});

function chat(provider: AWSBedrockProvider, model: ModelInfo | string) {
  return provider.createExecutor()({ messages: [{ role: 'user', content: 'Hi' }] }, {}, { model });
}

afterEach(() => jest.restoreAllMocks());

describe('region geographies', () => {
  it('knows the narrow Asia Pacific geographies, most local first', () => {
    expect(regionGeographies('ap-northeast-1')).toEqual(['jp', 'apac']);
    expect(regionGeographies('ap-southeast-2')).toEqual(['au', 'apac']);
    expect(regionGeographies('ap-south-1')).toEqual(['in', 'apac']);
    expect(regionGeographies('ap-southeast-1')).toEqual(['apac']);
    expect(regionGeographies('us-east-2')).toEqual(['us']);
    expect(regionGeographies('us-gov-west-1')).toEqual(['us-gov']);
    expect(regionGeographies('eu-west-1')).toEqual(['eu']);
  });

  it('picks the registry profile for the region, else global, else the base id', () => {
    const id = 'anthropic.claude-haiku-5-5';
    expect(pickProfile(id, 'ap-northeast-1', [`jp.${id}`, `au.${id}`, `us.${id}`])).toBe(`jp.${id}`);
    expect(pickProfile(id, 'ap-northeast-1', [`apac.${id}`, `global.${id}`])).toBe(`apac.${id}`);
    expect(pickProfile(id, 'ap-northeast-1', [`us.${id}`, `global.${id}`])).toBe(`global.${id}`);
    expect(pickProfile(id, 'ap-northeast-1', [`us.${id}`])).toBe(id);
    expect(pickProfile(id, 'ap-northeast-1', [])).toBe(`apac.${id}`);
  });

  it('takes any non-global profile a region lists before global', () => {
    const id = 'x.model-v1:0';
    expect(pickProfile(id, 'ca-central-1', [`global.${id}`, `us.${id}`], true)).toBe(`us.${id}`);
    expect(pickProfile(id, 'ca-central-1', [`global.${id}`], true)).toBe(`global.${id}`);
  });

  it('drops provisioned variant suffixes', () => {
    expect(withoutVariantSuffix('meta.llama3-1-8b-instruct-v1:0:128k')).toBe('meta.llama3-1-8b-instruct-v1:0');
    expect(withoutVariantSuffix('meta.llama3-1-8b-instruct-v1:0')).toBe('meta.llama3-1-8b-instruct-v1:0');
    expect(withoutVariantSuffix('amazon.titan-text-express-v1')).toBe('amazon.titan-text-express-v1');
  });

  it('calls by the jp. profile in Tokyo when the registry lists jp./au. and no apac.', async () => {
    const sent = fakeRuntime();
    const id = 'anthropic.claude-haiku-5-5';
    await chat(new AWSBedrockProvider(config('ap-northeast-1')), registryModel(id, { inRegion: false, inferenceIds: [`jp.${id}`, `au.${id}`, `us.${id}`] }));
    expect(sent).toEqual([`jp.${id}`]);
  });
});

describe('listModels', () => {
  it('lists what the region can call, profile-only models too, by base id with where it is served', async () => {
    fakeControlPlane(US_EAST_2);
    const listed = await new AWSBedrockProvider(config('us-east-2')).listModels();
    const byId = new Map(listed.map(m => [m.id, m]));

    expect([...byId.keys()].sort()).toEqual([
      'amazon.nova-micro-v1:0',
      'amazon.titan-text-express-v1',
      'anthropic.claude-3-haiku-20240307-v1:0',
      'anthropic.claude-opus-5-5',
      'meta.llama3-1-8b-instruct-v1:0',
    ]);
    expect(byId.get('amazon.nova-micro-v1:0')?.metadata).toMatchObject({ inRegion: false, inferenceIds: ['us.amazon.nova-micro-v1:0'] });
    expect(byId.get('amazon.titan-text-express-v1')?.metadata).toMatchObject({ inRegion: true, inferenceIds: [] });
    expect(byId.get('anthropic.claude-3-haiku-20240307-v1:0')?.metadata).toMatchObject({ inRegion: false, inferenceIds: ['us.anthropic.claude-3-haiku-20240307-v1:0'] });
  });

  it('primes calls with what the region said, so none needs the retry', async () => {
    fakeControlPlane(US_EAST_2);
    const sent = fakeRuntime();
    const provider = new AWSBedrockProvider(config('us-east-2'));
    await provider.listModels();

    // The registry (gathered elsewhere) says on demand; the region says profile-only
    await chat(provider, registryModel('amazon.nova-micro-v1:0'));
    await chat(provider, registryModel('anthropic.claude-opus-5-5'));
    await chat(provider, registryModel('amazon.titan-text-express-v1', { inRegion: false, inferenceIds: ['us.amazon.titan-text-express-v1'] }));
    expect(sent).toEqual(['us.amazon.nova-micro-v1:0', 'global.anthropic.claude-opus-5-5', 'amazon.titan-text-express-v1']);
  });

  it('falls back to the foundation model listing without permission to list profiles', async () => {
    fakeControlPlane(US_EAST_2, { profilesError: new AccessDeniedException({ message: 'denied', $metadata: {} }) });
    const listed = await new AWSBedrockProvider(config('us-east-2')).listModels();
    expect(listed.map(m => m.id)).toEqual(US_EAST_2.summaries.map(s => s.modelId));
  });
});

describe('discoverModels', () => {
  const registry = [
    registryModel('amazon.nova-micro-v1:0'),
    registryModel('anthropic.claude-3-haiku-20240307-v1:0'),
    registryModel('meta.llama3-1-8b-instruct-v1:0'),
  ];

  it('gives each model by the id to send, matched with the registry', async () => {
    fakeControlPlane(US_EAST_2);
    const { models, aliases } = await new AWSBedrockProvider(config('us-east-2')).discoverModels({ registry });
    const byBase = new Map(models.map(m => [m.metadata.modelId, m]));

    const nova = byBase.get('amazon.nova-micro-v1:0')!;
    expect(nova.id).toBe('us.amazon.nova-micro-v1:0');
    expect(nova.name).toBe('Registry amazon.nova-micro-v1:0');
    expect(nova.pricing).toEqual({ text: { input: 1, output: 2 } });
    expect(nova.metadata).toMatchObject({ onDemand: false, profiles: ['us.amazon.nova-micro-v1:0'], registryId: 'amazon.nova-micro-v1:0', inRegion: true });

    const titan = byBase.get('amazon.titan-text-express-v1')!;
    expect(titan.id).toBe('amazon.titan-text-express-v1');
    expect(titan.metadata.onDemand).toBe(true);
    expect(titan.metadata.registryId).toBeUndefined();

    expect(byBase.get('anthropic.claude-3-haiku-20240307-v1:0')?.id).toBe('us.anthropic.claude-3-haiku-20240307-v1:0');
    expect(byBase.has('meta.llama3-1-8b-instruct-v1:0:128k')).toBe(false);
    expect(aliases.get('anthropic.claude-opus-5-5')).toBe('global.anthropic.claude-opus-5-5');
  });

  it('matches a suffixed listing to the registry id without its suffix', async () => {
    fakeControlPlane({ summaries: [summary('meta.llama3-1-8b-instruct-v1:0:128k', ['ON_DEMAND'])], profiles: [] });
    const sent = fakeRuntime();
    const provider = new AWSBedrockProvider(config('us-east-2'));
    const { models, aliases } = await provider.discoverModels({ registry });

    expect(models[0].metadata.registryId).toBe('meta.llama3-1-8b-instruct-v1:0');
    expect(aliases.get('meta.llama3-1-8b-instruct-v1:0')).toBe('meta.llama3-1-8b-instruct-v1:0:128k');
    await chat(provider, registry[2]);
    expect(sent).toEqual(['meta.llama3-1-8b-instruct-v1:0:128k']);
  });

  it("prefers the region's own geography profile in Tokyo", async () => {
    const id = 'anthropic.claude-haiku-5-5';
    fakeControlPlane({ summaries: [summary(id, ['INFERENCE_PROFILE'])], profiles: [profile(`global.${id}`, id), profile(`apac.${id}`, id), profile(`jp.${id}`, id)] });
    const { models } = await new AWSBedrockProvider(config('ap-northeast-1')).discoverModels();
    expect(models.map(m => m.id)).toEqual([`jp.${id}`]);
    expect(models[0].metadata.profiles).toEqual([`global.${id}`, `apac.${id}`, `jp.${id}`]);
  });

  it('throws an AWSError when the region cannot be listed', async () => {
    fakeControlPlane(US_EAST_2, { profilesError: new AccessDeniedException({ message: 'not allowed to list profiles', $metadata: {} }) });
    await expect(new AWSBedrockProvider(config('us-east-2')).discoverModels()).rejects.toThrow(/Failed to discover models: not allowed to list profiles/);
  });
});

describe('zdrStatus', () => {
  const empty = { summaries: [], profiles: [] };
  const logsTo: LoggingConfig = { cloudWatchConfig: { logGroupName: 'bedrock', roleArn: 'arn:role' }, textDataDeliveryEnabled: true };
  const denied = () => new AccessDeniedException({ message: 'denied', $metadata: {} });
  const status = (options: Parameters<typeof fakeControlPlane>[1], zdrAccount?: boolean) => {
    fakeControlPlane(empty, options);
    return new AWSBedrockProvider(config('us-east-2', zdrAccount === undefined ? {} : { privacy: { zdrAccount } })).zdrStatus();
  };

  it('holds with retention mode none and logging off', async () => {
    await expect(status({ retention: 'none' })).resolves.toEqual({ held: true, logging: 'off', retentionMode: 'none' });
    await expect(status({ retention: 'none', logging: { ...logsTo, textDataDeliveryEnabled: false, imageDataDeliveryEnabled: false, embeddingDataDeliveryEnabled: false, videoDataDeliveryEnabled: false, audioDataDeliveryEnabled: false } })).resolves.toMatchObject({ held: true, logging: 'off' });
  });

  it('never holds with logging delivering data, even attested', async () => {
    await expect(status({ retention: 'none', logging: logsTo }, true)).resolves.toMatchObject({ held: false, logging: 'on', reason: expect.stringMatching(/logging/) });
    await expect(status({ retention: 'none', logging: { s3Config: { bucketName: 'logs' } } }, true)).resolves.toMatchObject({ held: false, logging: 'on' });
  });

  it('never holds with a retention mode other than none', async () => {
    await expect(status({ retention: 'default' }, true)).resolves.toMatchObject({ held: false, retentionMode: 'default', reason: expect.stringMatching(/default/) });
    await expect(status({ retention: 'provider_data_share' }, true)).resolves.toMatchObject({ held: false });
  });

  it('falls back to privacy.zdrAccount when the mode is inherited or unreadable', async () => {
    await expect(status({ retention: 'inherit' }, true)).resolves.toMatchObject({ held: true, retentionMode: 'inherit', reason: expect.stringMatching(/inherited; held on privacy.zdrAccount/) });
    await expect(status({ retention: 'inherit' })).resolves.toMatchObject({ held: false, reason: expect.stringMatching(/not set/) });
    await expect(status({ retention: denied() }, true)).resolves.toMatchObject({ held: true, reason: expect.stringMatching(/could not be read/) });
    await expect(status({ retention: 'none', logging: denied() })).resolves.toMatchObject({ held: false, logging: 'unknown' });
    await expect(status({ retention: 'none', logging: denied() }, true)).resolves.toMatchObject({ held: true, logging: 'unknown' });
  });
});
