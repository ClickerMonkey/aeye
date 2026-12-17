/**
 * The model data decides what goes on the wire: for every Bedrock chat model
 * in @aeye/models, a request that asks for everything is sent only what the
 * model's data (supportedParameters, capabilities, providerOptions.aws,
 * reasoningEfforts) says it takes. Nothing is read from the model id.
 */

import type { ModelInfo } from '@aeye/ai';
import type { Request } from '@aeye/core';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { a } from '@aeye/schema';
import { awsModels } from '../../../models/src/models/aws.js';
import { AWSBedrockProvider } from '../aws.js';
import { awsModelOptions } from '../models.js';

const provider = () => new AWSBedrockProvider({ region: 'us-east-1', credentials: { accessKeyId: 'k', secretAccessKey: 's' } });

/** The Converse input the provider sends for a request. */
async function sent(request: Request): Promise<ConverseCommand['input']> {
  const commands: ConverseCommand[] = [];
  jest.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation(async (command: object) => {
    if (command instanceof ConverseCommand) commands.push(command);
    return { $metadata: {}, output: { message: { role: 'assistant', content: [{ text: 'ok' }] } } };
  });
  await provider().createExecutor()(request, {});
  return commands[0].input;
}

afterEach(() => jest.restoreAllMocks());

const tools = [
  { name: 'lookup', description: 'Look up', parameters: a.object({ q: a.string() }).bind() },
  { name: 'other', description: 'Other', parameters: a.object({ n: a.int() }).bind() },
];

/** A request that asks for every optional setting. */
const everything = (model: ModelInfo, overrides: Partial<Request> = {}): Request => ({
  model: { ...model, metadata: { ...model.metadata, inRegion: true } },
  messages: [{ role: 'user', content: 'Go' }],
  temperature: 0.5,
  topP: 0.9,
  stop: ['END'],
  seed: 7,
  serviceTier: 'flex',
  reason: { effort: 'xhigh' },
  tools,
  toolChoice: { tool: 'lookup' },
  ...overrides,
});

const chat = awsModels.filter(m => m.capabilities.has('chat'));

describe.each(chat.map(m => [m.id, m] as const))('%s', (_, model) => {
  const options = awsModelOptions(model);

  it('is sent only what its data says it takes', async () => {
    const input = await sent(everything(model));
    const fields = (input.additionalModelRequestFields ?? {}) as Record<string, any>;
    const params = model.supportedParameters!;
    expect(params?.size).toBeGreaterThan(0);
    if (!params.has('temperature')) expect(input.inferenceConfig?.temperature).toBeUndefined();
    if (!params.has('topP')) expect(input.inferenceConfig?.topP).toBeUndefined();
    if (!params.has('stop')) expect(input.inferenceConfig?.stopSequences).toBeUndefined();
    if (!params.has('serviceTier')) expect(input.serviceTier).toBeUndefined();
    // Reasoning is sent the way the data says, and only that way
    if (!options.reasoning.startsWith('claude')) expect(fields.thinking).toBeUndefined();
    if (options.reasoning !== 'nova') expect(fields.reasoningConfig).toBeUndefined();
    if (options.reasoning !== 'effort') expect(fields.reasoning_effort).toBeUndefined();
    const effort = input.outputConfig?.effort ?? fields.reasoning_effort ?? fields.reasoningConfig?.maxReasoningEffort;
    if (effort && model.reasoningEfforts) expect(model.reasoningEfforts).toContain(effort);
    // A model that can't be forced is offered the forced tool alone instead
    const choice = input.toolConfig?.toolChoice;
    if (!options.forcedToolChoice) {
      expect(choice?.tool ?? choice?.any).toBeUndefined();
      expect(input.toolConfig?.tools?.map(t => t.toolSpec?.name)).toEqual(['lookup']);
    }
    // Strict tools only where the capability says so
    if (!model.capabilities.has('toolsStrict')) {
      expect(input.toolConfig?.tools?.some(t => t.toolSpec?.strict)).toBeFalsy();
    }
  });

  it('is sent every setting its data lists', async () => {
    const input = await sent(everything(model, { reason: undefined }));
    const params = model.supportedParameters!;
    expect({
      temperature: input.inferenceConfig?.temperature,
      topP: input.inferenceConfig?.topP,
      stop: input.inferenceConfig?.stopSequences,
      serviceTier: input.serviceTier?.type,
    }).toEqual({
      temperature: params.has('temperature') ? 0.5 : undefined,
      topP: params.has('topP') && options.samplingTogether ? 0.9 : undefined,
      stop: params.has('stop') ? ['END'] : undefined,
      serviceTier: params.has('serviceTier') ? 'flex' : undefined,
    });
  });

  it('is never sent thinking: disabled when it can\'t turn thinking off', async () => {
    const input = await sent(everything(model, { reason: { effort: 'none' }, tools: undefined, toolChoice: undefined }));
    const thinking = (input.additionalModelRequestFields as any)?.thinking;
    if (!options.thinkingOff) expect(thinking?.type).not.toBe('disabled');
  });
});

describe('behaviour follows the data, not the id', () => {
  const base: ModelInfo = {
    id: 'anthropic.claude-opus-4-7', provider: 'aws', name: 'x', tier: 'flagship', pricing: {}, contextWindow: 200_000, maxOutputTokens: 8_000,
    capabilities: new Set(['chat', 'tools', 'reasoning']),
    metadata: { inRegion: true },
  };

  it('an id that looks like Claude gets nothing Claude-specific without data', async () => {
    const input = await sent(everything(base));
    expect(input.additionalModelRequestFields).toBeUndefined();
    expect(input.toolConfig?.toolChoice).toEqual({ tool: { name: 'lookup' } });
  });

  it('an override turns Claude behaviour on for any id', async () => {
    const custom: ModelInfo = { ...base, id: 'my.custom-model', providerOptions: { aws: { reasoning: 'claude-adaptive', forcedToolChoice: false, thinkingOff: false } }, reasoningEfforts: ['low', 'high'] };
    const input = await sent(everything(custom));
    expect(input.additionalModelRequestFields).toEqual({ thinking: { type: 'adaptive', display: 'summarized' } });
    expect(input.outputConfig?.effort).toBe('high');
    expect(input.toolConfig?.tools?.map(t => t.toolSpec?.name)).toEqual(['lookup']);
    expect(input.toolConfig?.toolChoice).toEqual({ auto: {} });
  });

  it('supportedParameters leave settings off the wire', async () => {
    const input = await sent(everything({ ...base, supportedParameters: new Set(['maxTokens', 'tools', 'toolChoice']) }));
    expect(input.inferenceConfig?.temperature).toBeUndefined();
    expect(input.inferenceConfig?.topP).toBeUndefined();
    expect(input.inferenceConfig?.stopSequences).toBeUndefined();
    expect(input.serviceTier).toBeUndefined();
    expect(input.additionalModelRequestFields).toBeUndefined();
  });

  it('a model without schema data is planned lenient; schema data makes it strict', async () => {
    const tool = [{ ...tools[0], strict: true as const }];
    const plain = await sent(everything({ ...base, capabilities: new Set(['chat', 'tools', 'toolsStrict']) }, { tools: tool, toolChoice: undefined }));
    expect(plain.toolConfig?.tools?.[0].toolSpec?.strict).toBeUndefined();
    const strict = await sent(everything({ ...base, capabilities: new Set(['chat', 'tools', 'toolsStrict']), schema: { base: 'anthropic' } }, { tools: tool, toolChoice: undefined }));
    expect(strict.toolConfig?.tools?.[0].toolSpec?.strict).toBe(true);
  });
});
