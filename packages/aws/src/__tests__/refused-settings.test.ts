/**
 * A setting the model refuses doesn't fail the call (aeye #201): the model
 * data keeps it off the wire, and without that data the call is made again
 * without what Bedrock said it refuses. The Bedrock client is mocked.
 */

import { AI, type ModelInfo } from '@aeye/ai';
import type { Request } from '@aeye/core';
import { BedrockRuntimeClient, ConverseCommand, ConverseStreamCommand, ValidationException } from '@aws-sdk/client-bedrock-runtime';
import { awsModels } from '../../../models/src/models/aws.js';
import { AWSBedrockProvider } from '../aws.js';
import { refusedSettings, type ConverseSetting } from '../converse.js';

const HAIKU = 'anthropic.claude-haiku-5-5';
const haiku = awsModels.find(m => m.id === HAIKU)!;
const DEPRECATED = 'The model returned the following errors: `temperature` is deprecated for this model.';
const refusal = (message: string) => new ValidationException({ message, $metadata: { httpStatusCode: 400 } });

const provider = () => new AWSBedrockProvider({ region: 'us-east-1', credentials: { accessKeyId: 'k', secretAccessKey: 's' } });
const ask = (model: Request['model'], extra: Partial<Request> = {}): Request => ({ model, messages: [{ role: 'user', content: 'Hi' }], ...extra });

type Input = ConverseCommand['input'];

/** Bedrock, refusing what `refuse` says of an input. */
function fakeBedrock(refuse: (input: Input) => string | undefined = () => undefined): Input[] {
  const inputs: Input[] = [];
  jest.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation(async (command: object) => {
    const { input } = command as ConverseCommand;
    inputs.push(input);
    const message = refuse(input);
    if (message) throw refusal(message);
    return command instanceof ConverseStreamCommand
      ? { $metadata: {}, stream: (async function* () { yield { contentBlockDelta: { delta: { text: 'ok' }, contentBlockIndex: 0 } }; yield { messageStop: { stopReason: 'end_turn' } }; })() }
      : { $metadata: {}, output: { message: { role: 'assistant', content: [{ text: 'ok' }] } }, stopReason: 'end_turn' };
  });
  return inputs;
}

/** Claude 5.5 as Bedrock serves it. */
const claude = (input: Input) => input.inferenceConfig?.temperature !== undefined ? DEPRECATED
  : input.inferenceConfig?.topP !== undefined ? 'The model returned the following errors: `top_p` is deprecated for this model.'
  : undefined;

afterEach(() => jest.restoreAllMocks());

describe('with the model data', () => {
  it('never sends Claude Haiku 5.5 a temperature', async () => {
    const inputs = fakeBedrock(claude);
    const response = await provider().createExecutor()(ask(haiku, { temperature: 0.2, topP: 0.9, stop: 'END' }), {});
    expect(response.content).toBe('ok');
    expect(inputs).toHaveLength(1);
    expect(inputs[0].inferenceConfig).toMatchObject({ stopSequences: ['END'] });
  });

  it.each(['us.', 'eu.', 'global.'])('nor by its %s inference profile', async (geography) => {
    const inputs = fakeBedrock(claude);
    const id = `${geography}${HAIKU}`;
    await provider().createExecutor()(ask(id, { temperature: 0.2 }), { metadata: { model: haiku } } as never);
    expect(inputs.map(i => [i.modelId, i.inferenceConfig?.temperature])).toEqual([[id, undefined]]);
  });

  it('through ai.chat, whole and streamed', async () => {
    const inputs = fakeBedrock(claude);
    const ai = AI.with().providers({ aws: provider() }).create({ models: [haiku as ModelInfo<'aws'>] });
    const request = { messages: [{ role: 'user' as const, content: 'Hi' }], temperature: 0.2 };
    expect((await ai.chat.get(request, { metadata: { model: HAIKU } } as never)).content).toBe('ok');
    let text = '';
    for await (const chunk of ai.chat.stream(request, { metadata: { model: HAIKU } } as never)) text += chunk.content ?? '';
    expect(text).toBe('ok');
    expect(inputs.map(i => i.inferenceConfig?.temperature)).toEqual([undefined, undefined]);
  });

  it('sends Claude that takes one sampling setting the temperature alone', async () => {
    const inputs = fakeBedrock();
    const run = provider().createExecutor();
    const sonnet = awsModels.find(m => m.id === 'anthropic.claude-sonnet-4-6')!;
    await run(ask(sonnet, { temperature: 0.2, topP: 0.9 }), {});
    await run(ask(sonnet, { topP: 0.9 }), {});
    expect(inputs.map(i => [i.inferenceConfig?.temperature, i.inferenceConfig?.topP])).toEqual([[0.2, undefined], [undefined, 0.9]]);
  });
});

describe('without model data', () => {
  it('asks again without what the model refuses, and remembers it', async () => {
    const inputs = fakeBedrock(claude);
    const run = provider().createExecutor();
    const request = ask(`us.${HAIKU}`, { temperature: 0.2, topP: 0.9, maxTokens: 50 });
    expect((await run(request, {})).content).toBe('ok');
    expect(inputs.map(i => [i.inferenceConfig?.temperature, i.inferenceConfig?.topP])).toEqual([[0.2, 0.9], [undefined, 0.9], [undefined, undefined]]);
    expect(inputs[2].inferenceConfig?.maxTokens).toBe(50);
    await run(request, {});
    expect(inputs).toHaveLength(4);
    // Another model is asked as usual
    await run(ask('amazon.nova-pro-v1:0', { temperature: undefined, topP: undefined }), {});
    expect(inputs).toHaveLength(5);
  });

  it('streams the same way', async () => {
    const inputs = fakeBedrock(claude);
    let text = '';
    for await (const chunk of provider().createStreamer()(ask(`us.${HAIKU}`, { temperature: 0.2 }), {})) text += chunk.content ?? '';
    expect(text).toBe('ok');
    expect(inputs).toHaveLength(2);
  });

  it('finds the inference profile and the refused setting in one call', async () => {
    const inputs = fakeBedrock(input => input.modelId === HAIKU ? `Invocation of model ID ${HAIKU} with on-demand throughput isn’t supported.` : claude(input));
    await provider().createExecutor()(ask(HAIKU, { temperature: 0.2 }), {});
    expect(inputs[inputs.length - 1]).toMatchObject({ modelId: expect.stringMatching(/^(us|global)\./), inferenceConfig: { temperature: undefined } });
  });

  it('leaves out a service tier the model has not, for that call only', async () => {
    const inputs = fakeBedrock(i => i.serviceTier?.type === 'flex' ? 'The provided service tier is not supported for this model.' : undefined);
    const run = provider().createExecutor();
    await run(ask('x.model', { serviceTier: 'flex' }), {});
    await run(ask('x.model', { serviceTier: 'fast' }), {});
    expect(inputs.map(i => i.serviceTier?.type)).toEqual(['flex', undefined, 'priority']);
  });

  it('reports any other error, at once', async () => {
    const inputs = fakeBedrock(() => "1 validation error detected: Value '1.5' at 'inferenceConfig.temperature' failed to satisfy constraint: Member must have value less than or equal to 1");
    await expect(provider().createExecutor()(ask('x.model', { temperature: 1.5 }), {})).rejects.toThrow(/less than or equal to 1/);
    expect(inputs).toHaveLength(1);
  });

  it('gives up when the model keeps refusing what is no longer sent', async () => {
    const inputs = fakeBedrock(() => DEPRECATED);
    await expect(provider().createExecutor()(ask('x.model', { temperature: 0.5 }), {})).rejects.toThrow(/deprecated/);
    expect(inputs).toHaveLength(2);
  });
});

describe('refusedSettings', () => {
  const all = new Set<ConverseSetting>(['temperature', 'topP', 'stopSequences', 'serviceTier']);

  it.each([
    [DEPRECATED, ['temperature'], true],
    ['The model returned the following errors: `temperature` and `top_p` cannot both be specified for this model. Please use only one.', ['topP'], false],
    ["Unsupported parameter: 'temperature' is not supported with this model.", ['temperature'], true],
    ["Unsupported parameter: 'stop' is not supported with this model.", ['stopSequences'], true],
    ["This model doesn't support the stopSequences field. Remove stopSequences and try again.", ['stopSequences'], true],
    ['This model does not support temperature or topP.', ['temperature', 'topP'], true],
    ['`temperature` may only be set to 1 when thinking is enabled.', ['temperature'], false],
    ['temperature must be 1.0 or unset', ['temperature'], true],
  ])('%s', (message, settings, always) => {
    expect(refusedSettings(refusal(message), all)).toEqual({ settings, always });
  });

  it.each([
    'temperature: range: 0..1',
    "This model doesn't support tool use in streaming mode.",
    'The temperature was set. Images are not supported for this model.',
    'This model is not supported; stop and pick another.',
  ])('not: %s', (message) => {
    expect(refusedSettings(refusal(message), all)).toBeUndefined();
  });

  it('only names what was sent, and only for validation errors', () => {
    expect(refusedSettings(refusal(DEPRECATED), new Set())).toBeUndefined();
    expect(refusedSettings(new Error(DEPRECATED), all)).toBeUndefined();
  });
});
