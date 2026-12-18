/**
 * AI.prompt() and `resolveTool` (dynamic tool calling): the prompt's own
 * resolver and the context's both get the full AI context, and the prompt's
 * own wins.
 */

import { a } from '@aeye/schema';
import { Tool, type ToolCall } from '@aeye/core';
import { AI } from '../ai.js';
import type { Chunk, Provider, Response } from '../types.js';
import { createMockProvider } from './mocks/provider.mock.js';

/** A provider whose first reply calls `secret`, then answers 'Done'. */
function callingProvider(): Provider {
  const base = createMockProvider({
    name: 'p',
    models: [{
      id: 'p-chat',
      provider: 'p',
      name: 'P Chat',
      capabilities: new Set(['chat', 'streaming', 'tools']),
      tier: 'flagship',
      pricing: { text: { input: 1, output: 1 } },
      contextWindow: 128000,
      maxOutputTokens: 4096,
    }],
  });
  let round = 0;
  const reply = (): Response => {
    round++;
    if (round === 1) {
      const toolCall: ToolCall = { id: 'c1', name: 'secret', arguments: JSON.stringify({ x: 9 }) };
      return { content: '', finishReason: 'tool_calls', toolCalls: [toolCall], model: 'p-chat' };
    }
    return { content: 'Done', finishReason: 'stop', model: 'p-chat' };
  };
  return {
    ...base,
    createExecutor: () => async () => reply(),
    createStreamer: () => async function* () {
      const response = reply();
      for (const toolCall of response.toolCalls ?? []) {
        yield { toolCallNamed: toolCall, toolCallArguments: toolCall, toolCall } as Chunk;
      }
      yield { content: response.content, finishReason: response.finishReason } as Chunk;
      return response;
    },
  };
}

const secret = new Tool({
  name: 'secret',
  description: 'Reveals a secret',
  schema: a.object({ x: a.number() }),
  call: (input: { x: number }) => `secret ${input.x}`,
});

describe('AI.prompt() resolveTool', () => {
  it("the prompt's own gets the full AI context", async () => {
    const ai = AI.with<{ registry: Map<string, typeof secret> }>().providers({ p: callingProvider() }).create({
      defaultContext: { registry: new Map([['secret', secret]]) },
      defaultMetadata: { model: 'p-chat' },
    } as any);
    await ai.models.refresh();
    const seen: unknown[] = [];
    const prompt = ai.prompt({
      name: 'asker',
      description: 'Asks',
      content: 'Go',
      metadata: { model: 'p-chat' },
      resolveTool: (name, ctx) => { seen.push(ctx.ai); return ctx.registry.get(name); },
    });
    const outputs = await prompt.get('tools', {}, {});
    expect(outputs).toEqual([{ tool: 'secret', result: 'secret 9' }]);
    expect(seen).toEqual([ai]);
  });

  it("the context's applies to every prompt, and the prompt's own wins", async () => {
    const fromContext = jest.fn(() => secret);
    const ai = AI.with().providers({ p: callingProvider() }).create({ defaultContext: { resolveTool: fromContext }, defaultMetadata: { model: 'p-chat' } } as any);
    await ai.models.refresh();
    const prompt = ai.prompt({ name: 'asker', description: 'Asks', content: 'Go', metadata: { model: 'p-chat' } });
    expect(await prompt.get('tools', {}, {})).toEqual([{ tool: 'secret', result: 'secret 9' }]);
    expect(fromContext).toHaveBeenCalledTimes(1);

    const ai2 = AI.with().providers({ p: callingProvider() }).create({ defaultContext: { resolveTool: fromContext }, defaultMetadata: { model: 'p-chat' } } as any);
    await ai2.models.refresh();
    const own = ai2.prompt({ name: 'asker', description: 'Asks', content: 'Go', metadata: { model: 'p-chat' }, resolveTool: () => undefined });
    expect(await own.get('tools', {}, {})).toEqual([]);
    expect(fromContext).toHaveBeenCalledTimes(1);
  });
});
