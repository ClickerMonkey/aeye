/**
 * Prompt `resolveTool` (dynamic tool calling) Tests
 *
 * A model's call to a tool the request doesn't have asks the prompt's
 * `resolveTool`. A returned tool is parsed, validated and run like a declared
 * one; `undefined` or a throw keeps the "Tool not found" answer. Covers:
 *
 * - resolved and run (events, `onToolIntercept`, `onToolResult`)
 * - missing and throwing resolvers
 * - `keep` (default true) vs `keep: false`: the tools of later requests
 * - a bad call to a resolved tool shows its arguments as TypeScript
 * - parallel calls of one name share one lookup
 * - one lookup per name per run (hits and misses)
 * - a call by another name (an alias the resolver maps)
 * - the dispatcher path (a capped model), and a planned provider
 */

import { a } from '@aeye/schema';
import { Prompt, PromptEvent, ToolResolveEvent } from '../prompt.js';
import { AnyTool, Tool } from '../tool.js';
import { Chunk, Context, Executor, Response, Streamer, ToolCall } from '../types.js';
import { MODELS, plannedExecutor } from './mocks/planned.js';

type Ev = PromptEvent<any, [AnyTool]>;

/** A scripted executor that records the tool names each request sent. */
function scripted(turns: Partial<Response>[]) {
  const sentTools: string[][] = [];
  let index = 0;
  const execute: Executor<any, any> = async (request) => {
    sentTools.push((request.tools ?? []).map(tool => tool.name));
    const turn = turns[Math.min(index++, turns.length - 1)]!;
    return { content: '', finishReason: 'stop', model: 'mock', ...turn } as Response;
  };
  return { execute, sentTools };
}

const call = (id: string, name: string, args: unknown): ToolCall => ({
  id,
  name,
  arguments: typeof args === 'string' ? args : JSON.stringify(args),
});

const toolTurn = (...toolCalls: ToolCall[]): Partial<Response> => ({ content: '', finishReason: 'tool_calls', toolCalls });
const done: Partial<Response> = { content: 'Done', finishReason: 'stop' };

async function run(prompt: Prompt<any, any, any, any, any, any>, ctx: Context<any, any>) {
  const events: Ev[] = [];
  for await (const event of prompt.get('stream', {}, ctx)) {
    events.push(event as Ev);
  }
  const messages = events
    .filter((e): e is Extract<Ev, { type: 'message' }> => e.type === 'message')
    .map(e => e.message);
  const replies = Object.fromEntries(messages.filter(m => m.role === 'tool').map(m => [m.toolCallId, m.content as string]));
  const resolves = events.filter((e): e is ToolResolveEvent => e.type === 'toolResolve');
  return { events, messages, replies, resolves };
}

function secretTool(handler = jest.fn((input: { x: number }) => `secret ${input.x}`)) {
  return new Tool({
    name: 'secret',
    description: 'Reveals a secret',
    instructions: 'Use secret to reveal one.',
    schema: a.object({ x: a.number() }),
    call: handler,
  });
}

const echo = new Tool({
  name: 'echo',
  description: 'Echoes',
  schema: a.object({ text: a.string() }),
  call: (input: { text: string }) => input.text,
});

describe('Prompt resolveTool', () => {
  it('runs a tool the request does not have, like a declared one', async () => {
    const handler = jest.fn((input: { x: number }) => `secret ${input.x}`);
    const secret = secretTool(handler);
    const resolveTool = jest.fn(async () => secret);
    const intercepted: string[] = [];
    const results: string[] = [];
    const prompt = new Prompt({
      name: 'p',
      description: 'p',
      content: 'Go',
      tools: [echo],
      resolveTool,
      onToolIntercept: (tool) => { intercepted.push(tool.name); return false; },
      onToolResult: (event) => { results.push(event.tool); return event.result; },
    });
    const { execute } = scripted([toolTurn(call('c1', 'secret', { x: 7 })), done]);
    const { events, replies, resolves } = await run(prompt, { execute, messages: [] });

    expect(handler).toHaveBeenCalledWith({ x: 7 }, [], expect.anything());
    expect(replies['c1']).toBe('secret 7');
    expect(resolveTool).toHaveBeenCalledTimes(1);
    expect(resolveTool).toHaveBeenCalledWith('secret', expect.anything(), expect.objectContaining({ called: 'secret', call: expect.objectContaining({ id: 'c1' }) }));
    expect(resolves).toHaveLength(1);
    expect(resolves[0]).toMatchObject({ status: 'resolved', name: 'secret', called: 'secret', toolCallId: 'c1', keep: true });
    const types = events.map(e => e.type);
    expect(types.indexOf('toolResolve')).toBeLessThan(types.indexOf('toolParseName'));
    expect(events.find(e => e.type === 'toolOutput')).toMatchObject({ tool: secret, toolCallId: 'c1', result: 'secret 7' });
    expect(intercepted).toEqual(['secret']);
    expect(results).toEqual(['secret']);
    expect(events.find(e => e.type === 'complete')).toMatchObject({ output: 'Done' });
  });

  it('answers "Tool not found" when the resolver returns nothing', async () => {
    const resolveTool = jest.fn(() => undefined);
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool });
    const { execute } = scripted([toolTurn(call('c1', 'nope', {})), done]);
    const { replies, resolves, events } = await run(prompt, { execute, messages: [] });

    expect(replies['c1']).toMatch(/Tool not found: nope/);
    expect(resolves).toEqual([expect.objectContaining({ status: 'missing', name: 'nope', toolCallId: 'c1' })]);
    expect(events.find(e => e.type === 'complete')).toMatchObject({ output: 'Done' });
  });

  it('treats a throwing resolver as missing and reports the error', async () => {
    const boom = new Error('registry down');
    const prompt = new Prompt({
      name: 'p', description: 'p', content: 'Go', tools: [echo],
      resolveTool: async () => { throw boom; },
    });
    const { execute } = scripted([toolTurn(call('c1', 'secret', { x: 1 })), done]);
    const { replies, resolves, events } = await run(prompt, { execute, messages: [] });

    expect(replies['c1']).toMatch(/Tool not found: secret/);
    expect(resolves).toEqual([expect.objectContaining({ status: 'failed', name: 'secret', error: boom })]);
    expect(events.find(e => e.type === 'complete')).toMatchObject({ output: 'Done' });
  });

  it('keeps a resolved tool in the later requests by default', async () => {
    const secret = secretTool();
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool: () => secret });
    const { execute, sentTools } = scripted([toolTurn(call('c1', 'secret', { x: 1 })), done]);
    await run(prompt, { execute, messages: [] });

    expect(sentTools).toEqual([['echo'], ['echo', 'secret']]);
  });

  it('keep: false leaves the request unchanged and still answers the name', async () => {
    const handler = jest.fn((input: { x: number }) => `secret ${input.x}`);
    const secret = secretTool(handler);
    const resolveTool = jest.fn(() => ({ tool: secret, keep: false }));
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool });
    const { execute, sentTools } = scripted([
      toolTurn(call('c1', 'secret', { x: 1 })),
      toolTurn(call('c2', 'secret', { x: 2 })),
      done,
    ]);
    const { replies, resolves } = await run(prompt, { execute, messages: [] });

    expect(sentTools).toEqual([['echo'], ['echo'], ['echo']]);
    expect(replies).toEqual({ c1: 'secret 1', c2: 'secret 2' });
    // One lookup for the run, reported once.
    expect(resolveTool).toHaveBeenCalledTimes(1);
    expect(resolves).toHaveLength(1);
    expect(resolves[0]).toMatchObject({ status: 'resolved', keep: false });
  });

  it('adds a resolved tool to a prompt with no tools', async () => {
    const secret = secretTool();
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', resolveTool: () => secret });
    const { execute, sentTools } = scripted([toolTurn(call('c1', 'secret', { x: 3 })), done]);
    const { replies } = await run(prompt, { execute, messages: [] });

    expect(replies['c1']).toBe('secret 3');
    expect(sentTools).toEqual([[], ['secret']]);
  });

  it('shows the arguments of a resolved tool the model never saw when its call is bad', async () => {
    const handler = jest.fn((input: { x: number }) => `secret ${input.x}`);
    const secret = secretTool(handler);
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool: () => secret });
    const { execute } = scripted([
      toolTurn(call('c1', 'secret', { x: 'seven' })),
      // Kept, so sent: a bad call now gets the plain error.
      toolTurn(call('c2', 'secret', { y: 1 })),
      toolTurn(call('c3', 'secret', { x: 7 })),
      done,
    ]);
    const { replies, events } = await run(prompt, { execute, messages: [] });

    expect(replies['c1']).toMatch(/^Error parsing tool arguments: /);
    expect(replies['c1']).toContain('secret is not in your tool list, so here are its arguments (TypeScript):');
    expect(replies['c1']).toContain('// Reveals a secret');
    expect(replies['c1']).toMatch(/x: number/);
    expect(replies['c2']).toMatch(/^Error parsing tool arguments: /);
    expect(replies['c2']).not.toContain('not in your tool list');
    expect(replies['c3']).toBe('secret 7');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(events.filter(e => e.type === 'toolError')).toHaveLength(2);
  });

  it('caps the message with the signature at validationErrorMaxLength', async () => {
    const secret = secretTool();
    const prompt = new Prompt({
      name: 'p', description: 'p', content: 'Go', tools: [echo], validationErrorMaxLength: 60,
      resolveTool: () => ({ tool: secret, keep: false }),
    });
    const { execute } = scripted([toolTurn(call('c1', 'secret', { x: 'seven' })), done]);
    const { replies } = await run(prompt, { execute, messages: [] });

    expect(replies['c1']!.length).toBeLessThan(120);
    expect(replies['c1']).toMatch(/… \(\d+ more characters\)$/);
  });

  it('parallel calls of one name share one lookup', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const secret = secretTool();
    const resolveTool = jest.fn(async () => { await gate; return secret; });
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], toolExecution: 'parallel', resolveTool });
    const { execute } = scripted([
      toolTurn(call('c1', 'secret', { x: 1 }), call('c2', 'secret', { x: 2 }), call('c3', 'echo', { text: 'hi' })),
      done,
    ]);
    setTimeout(release, 10);
    const { replies, resolves } = await run(prompt, { execute, messages: [] });

    expect(resolveTool).toHaveBeenCalledTimes(1);
    expect(resolves).toHaveLength(1);
    expect(replies).toEqual({ c1: 'secret 1', c2: 'secret 2', c3: 'hi' });
  });

  it('looks a missing name up once per run', async () => {
    const resolveTool = jest.fn(() => undefined);
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool });
    const { execute } = scripted([
      toolTurn(call('c1', 'nope', {})),
      toolTurn(call('c2', 'nope', {})),
      done,
    ]);
    const { replies, resolves } = await run(prompt, { execute, messages: [] });

    expect(resolveTool).toHaveBeenCalledTimes(1);
    expect(resolves).toHaveLength(1);
    expect(replies['c2']).toMatch(/Tool not found: nope/);
  });

  it('runs the tool a resolver maps another name to', async () => {
    const webSearch = new Tool({
      name: 'web_search',
      description: 'Searches',
      schema: a.object({ q: a.string() }),
      call: (input: { q: string }) => `results for ${input.q}`,
    });
    const prompt = new Prompt({
      name: 'p', description: 'p', content: 'Go', tools: [echo],
      resolveTool: (name) => name === 'search_web' ? webSearch : undefined,
    });
    const { execute, sentTools } = scripted([toolTurn(call('c1', 'search_web', { q: 'cats' })), toolTurn(call('c2', 'web_search', { q: 'dogs' })), done]);
    const { replies } = await run(prompt, { execute, messages: [] });

    expect(replies).toEqual({ c1: 'results for cats', c2: 'results for dogs' });
    expect(sentTools[1]).toEqual(['echo', 'web_search']);
  });

  it('can hand back a declared tool for a misspelt name', async () => {
    const prompt = new Prompt({
      name: 'p', description: 'p', content: 'Go', tools: [echo],
      resolveTool: (name) => name === 'Echo' ? echo : undefined,
    });
    const { execute, sentTools } = scripted([toolTurn(call('c1', 'Echo', { text: 'yo' })), done]);
    const { replies } = await run(prompt, { execute, messages: [] });

    expect(replies['c1']).toBe('yo');
    expect(sentTools[1]).toEqual(['echo']);
  });

  it('a resolved tool can interrupt the run like a declared one', async () => {
    const { ToolInterrupt } = await import('../tool.js');
    const stopper = new Tool({
      name: 'stop',
      description: 'Stops',
      schema: a.object({}),
      call: () => { throw new ToolInterrupt('stop'); },
    });
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool: () => stopper });
    const { execute } = scripted([toolTurn(call('c1', 'stop', {})), done]);
    const { events, replies } = await run(prompt, { execute, messages: [] });
    expect(events.some(e => e.type === 'toolInterrupt')).toBe(true);
    expect(replies['c1']).toBe('[interrupted]');
    // The run parks at the interrupt: the model isn't asked again.
    expect(events.filter(e => e.type === 'request')).toHaveLength(1);
  });
});

describe('resolveTool on the context', () => {
  it('applies to a prompt without its own', async () => {
    const secret = secretTool();
    const resolveTool = jest.fn(() => secret);
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo] });
    const { execute } = scripted([toolTurn(call('c1', 'secret', { x: 4 })), done]);
    const ctx = { execute, messages: [], resolveTool };
    const { replies, resolves } = await run(prompt, ctx);

    expect(replies['c1']).toBe('secret 4');
    expect(resolveTool).toHaveBeenCalledWith('secret', expect.objectContaining({ execute }), expect.objectContaining({ called: 'secret' }));
    expect(resolves).toEqual([expect.objectContaining({ status: 'resolved', name: 'secret' })]);
  });

  it("loses to the prompt's own", async () => {
    const secret = secretTool();
    const fromContext = jest.fn(() => secret);
    const fromPrompt = jest.fn(() => undefined);
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool: fromPrompt });
    const { execute } = scripted([toolTurn(call('c1', 'secret', { x: 4 })), done]);
    const { replies } = await run(prompt, { execute, messages: [], resolveTool: fromContext });

    expect(fromPrompt).toHaveBeenCalledTimes(1);
    expect(fromContext).not.toHaveBeenCalled();
    expect(replies['c1']).toMatch(/Tool not found: secret/);
  });
});

describe('Prompt resolveTool on a streamed call', () => {
  /**
   * A streamer whose first round names the call, then streams its arguments
   * in pieces, then completes it; later rounds answer 'Done'. Records the
   * chunks the prompt pulled in the first round.
   */
  function streamed(c: ToolCall) {
    const pulled: string[] = [];
    let round = 0;
    const stream: Streamer<any, any> = async function* () {
      round++;
      if (round > 1) {
        yield { content: 'Done', finishReason: 'stop' } as Chunk;
        return { content: 'Done', finishReason: 'stop', model: 'mock' } as Response;
      }
      const half = Math.floor(c.arguments.length / 2);
      pulled.push('named');
      yield { toolCallNamed: { ...c, arguments: '' } } as Chunk;
      pulled.push('args 1');
      yield { toolCallArguments: { ...c, arguments: c.arguments.slice(0, half) } } as Chunk;
      pulled.push('args 2');
      yield { toolCallArguments: c } as Chunk;
      pulled.push('complete');
      yield { toolCall: c, finishReason: 'tool_calls' } as Chunk;
      return { content: '', finishReason: 'tool_calls', model: 'mock' } as Response;
    };
    return { stream, pulled };
  }

  it('a resolvable name is not stopped early: its arguments stream in full and it runs', async () => {
    const handler = jest.fn((input: { x: number }) => `secret ${input.x}`);
    const secret = secretTool(handler);
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool: async () => secret });
    const { stream, pulled } = streamed(call('c1', 'secret', { x: 42 }));
    const { replies, events } = await run(prompt, { stream, messages: [] });

    expect(pulled).toEqual(['named', 'args 1', 'args 2', 'complete']);
    expect(handler).toHaveBeenCalledWith({ x: 42 }, [], expect.anything());
    expect(replies['c1']).toBe('secret 42');
    expect(events.filter(e => e.type === 'toolParseArguments')).toHaveLength(2);
  });

  it('an unresolvable name still stops the stream at the name', async () => {
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool: async () => undefined });
    const { stream, pulled } = streamed(call('c1', 'nope', { x: 42 }));
    const { replies } = await run(prompt, { stream, messages: [] });

    expect(pulled.length).toBeLessThanOrEqual(2);
    expect(pulled).not.toContain('complete');
    expect(replies['c1']).toMatch(/Tool not found: nope/);
  });
});

describe('Prompt resolveTool through a planned provider', () => {
  // A model that takes two tools: the third goes behind the dispatcher.
  const capped = { id: 'capped', provider: 'openai', schema: { base: 'openai', limits: { tools: 2 } }, capabilities: ['toolsStrict', 'structured', 'json'] };
  const extra = (name: string) => new Tool({ name, description: name, schema: a.object({ n: a.number() }), call: (input: { n: number }) => `${name} ${input.n}` });

  it('resolves a tool a dispatcher call picks', async () => {
    const secret = secretTool();
    const resolveTool = jest.fn(() => secret);
    const prompt = new Prompt({
      name: 'p', description: 'p', content: 'Go', tools: [extra('one'), extra('two'), extra('three')], resolveTool,
    });
    const { execute, sent } = plannedExecutor(capped, [
      (s) => ({ raw: [{ name: s.request.plan!.dispatcher!.name, arguments: JSON.stringify({ tool: 'secret', args: { x: 5 } }) }] }),
      { content: 'Done' },
    ]);
    const { replies, resolves, events } = await run(prompt, { execute, messages: [] });

    const dispatcher = sent[0]!.request.plan!.dispatcher!.name;
    expect(resolveTool).toHaveBeenCalledWith('secret', expect.anything(), expect.objectContaining({ called: 'secret', via: dispatcher }));
    expect(resolves).toEqual([expect.objectContaining({ status: 'resolved', name: 'secret', via: dispatcher })]);
    expect(Object.values(replies)).toEqual(['secret 5']);
    expect(events.find(e => e.type === 'toolOutput')).toMatchObject({ tool: secret });
    // A dispatched declared tool still runs as before.
    expect(sent[1]!.request.tools!.map(t => t.name)).toContain('secret');
  });

  it('a dispatched declared tool is intercepted, and onToolResult names it (not the dispatcher)', async () => {
    const intercepted: string[] = [];
    const results: string[] = [];
    const prompt = new Prompt({
      name: 'p', description: 'p', content: 'Go', tools: [extra('one'), extra('two'), extra('three')],
      onToolIntercept: (tool) => { intercepted.push(tool.name); return false; },
      onToolResult: (event) => { results.push(event.tool); return event.result; },
    });
    const { execute, sent } = plannedExecutor(capped, [
      { calls: [{ tool: 'three', args: { n: 3 } }] },
      { content: 'Done' },
    ]);
    const { replies } = await run(prompt, { execute, messages: [] });

    expect(sent[0]!.request.plan!.dispatcher).toBeDefined();
    expect(Object.values(replies)).toEqual(['three 3']);
    expect(intercepted).toEqual(['three']);
    expect(results).toEqual(['three']);
  });

  it('a dispatcher call to a missing tool keeps its nearest-name error', async () => {
    const resolveTool = jest.fn(() => undefined);
    const prompt = new Prompt({
      name: 'p', description: 'p', content: 'Go', tools: [extra('one'), extra('two'), extra('three')], resolveTool,
    });
    const { execute } = plannedExecutor(capped, [
      (s) => ({ raw: [{ name: s.request.plan!.dispatcher!.name, arguments: JSON.stringify({ tool: 'thre', args: { n: 1 } }) }] }),
      { calls: [{ tool: 'three', args: { n: 3 } }] },
      { content: 'Done' },
    ]);
    const { replies, resolves } = await run(prompt, { execute, messages: [] });

    expect(resolveTool).toHaveBeenCalledWith('thre', expect.anything(), expect.objectContaining({ via: expect.any(String) }));
    expect(resolves).toEqual([expect.objectContaining({ status: 'missing', name: 'thre' })]);
    const [first, second] = Object.values(replies);
    expect(first).toMatch(/three/);
    expect(first).not.toMatch(/^three \d/);
    expect(second).toBe('three 3');
  });

  it('a kept tool goes to a strict provider with its schema, and its later calls decode through the plan', async () => {
    const handler = jest.fn((input: { x: number; note?: string }) => `secret ${input.x}${input.note ?? ''}`);
    const secret = new Tool({
      name: 'secret',
      description: 'Reveals a secret',
      schema: a.object({ x: a.number(), note: a.string().optional() }),
      call: handler,
    });
    const prompt = new Prompt({ name: 'p', description: 'p', content: 'Go', tools: [echo], resolveTool: () => secret });
    const { execute, sent } = plannedExecutor(MODELS.gpt, [
      { raw: [{ name: 'secret', arguments: JSON.stringify({ x: 1 }) }] },
      // Written the way this model writes it (absent optional as null).
      { calls: [{ tool: 'secret', args: { x: 2 } }] },
      { content: 'Done' },
    ]);
    const { replies } = await run(prompt, { execute, messages: [] });

    expect(sent[0]!.tools.map(t => t.name)).toEqual(['echo']);
    expect(sent[1]!.tools.map(t => t.name)).toEqual(['echo', 'secret']);
    expect(Object.values(replies)).toEqual(['secret 1', 'secret 2']);
    expect(handler).toHaveBeenLastCalledWith({ x: 2 }, [], expect.anything());
  });
});
