/**
 * A `length` finish is either the output token limit (keep the text, don't
 * trim the conversation) or the context window (forget and retry).
 */

import { a } from '@aeye/schema';
import { PromptError } from '../errors.js';
import { CONTINUE_TURN, Prompt } from '../prompt.js';
import { Tool } from '../tool.js';
import type { Chunk, Context, Message, Request } from '../types.js';

/** Streams one scripted reply per request, recording what each request held. */
function scripted(replies: Chunk[][]) {
  const sent: Message[][] = [];
  const stream = async function* (request: Request): AsyncGenerator<Chunk, any> {
    sent.push([...request.messages]);
    const reply = replies[sent.length - 1];
    if (!reply) throw new Error('more requests than replies');
    yield* reply;
    return undefined;
  };
  return { sent, stream };
}

const history: Message[] = [
  { role: 'user', content: 'old question' },
  { role: 'assistant', content: 'old answer' },
  { role: 'user', content: 'question' },
];

async function run(prompt: any, stream: any, ctx: Partial<Context<{}, {}>> = {}) {
  const events: any[] = [];
  const iterator = prompt.get('stream', {}, { stream, messages: history, ...ctx });
  let output: unknown;
  for (;;) {
    const next = await iterator.next();
    if (next.done) { output = next.value; break; }
    events.push(next.value);
  }
  return { events, output, types: events.map(event => event.type) };
}

const text = (extra: object = {}) => new Prompt({ name: 'p', description: 'p', content: 'Answer.', ...extra });
const done: Chunk[] = [{ content: 'done', finishReason: 'stop' }];

describe('the output token limit', () => {
  it.each<[string, Chunk, object]>([
    ['usage reaches maxTokens', { finishReason: 'length', usage: { text: { input: 50, output: 256 } } }, { maxTokens: 256 }],
    ['no usage, with maxTokens', { finishReason: 'length' }, { maxTokens: 256 }],
    ['no usage or maxTokens (the provider\'s own default)', { finishReason: 'length' }, {}],
    ['the provider says so', { finishReason: 'length', lengthReason: 'output' }, {}],
  ])('keeps the text and the conversation: %s', async (_, end, config) => {
    const { sent, stream } = scripted([[{ content: 'part' }, { content: 'ial' }, end]]);
    const { events, output, types } = await run(text({ config }), stream);
    expect(output).toBe('partial');
    expect(sent).toHaveLength(1);
    expect(types).not.toContain('textReset');
    expect(events.find(event => event.type === 'textTruncated')).toMatchObject({ content: 'partial', continuing: false });
    expect(types.indexOf('textTruncated')).toBeLessThan(types.indexOf('complete'));
  });

  it('continues a text answer when asked to, and joins the parts', async () => {
    const { sent, stream } = scripted([
      [{ content: 'one ' , finishReason: 'length' }],
      [{ content: 'two ' , finishReason: 'length' }],
      [{ content: 'three', finishReason: 'stop' }],
    ]);
    const { events, output } = await run(text({ continueRetries: 2 }), stream);
    expect(output).toBe('one two three');
    expect(sent[1].slice(-2)).toMatchObject([{ role: 'assistant', content: 'one ' }, { role: 'user', content: CONTINUE_TURN }]);
    expect(sent[2]).toHaveLength(sent[0].length + 4);
    expect(events.find(event => event.type === 'textComplete').content).toBe('one two three');
  });

  it('stops continuing after continueRetries and keeps what it has', async () => {
    const { stream } = scripted([[{ content: 'one ', finishReason: 'length' }], [{ content: 'two', finishReason: 'length' }]]);
    const { events, output } = await run(text(), stream, { continueRetries: 1 });
    expect(output).toBe('one two');
    expect(events.filter(event => event.type === 'textTruncated').map(event => event.continuing)).toEqual([true, false]);
  });

  it('fails clearly when reasoning used the whole limit', async () => {
    const { sent, stream } = scripted([[{ finishReason: 'length', usage: { text: { input: 50 }, reasoning: { output: 256 } } }]]);
    await expect(run(text({ config: { maxTokens: 256 } }), stream)).rejects.toThrow(/output token limit before it wrote an answer/);
    expect(sent).toHaveLength(1);
  });

  it('asks for a shorter structured answer, and the error keeps the text', async () => {
    const prompt = text({ schema: a.object({ city: a.string() }), outputRetries: 1 });
    const cut: Chunk[] = [{ content: '{"city":"Par', finishReason: 'length' }];
    const ok = scripted([cut, [{ content: '{"city":"Paris"}', finishReason: 'stop' }]]);
    expect((await run(prompt, ok.stream)).output).toEqual({ city: 'Paris' });
    expect(ok.sent[1].at(-1)!.content).toMatch(/cut off at the output token limit/);

    const error = await run(prompt, scripted([cut, cut]).stream).catch(e => e);
    expect(error).toBeInstanceOf(PromptError);
    expect(error.text).toBe('{"city":"Par');
  });

  it('never runs a tool call whose arguments were cut off', async () => {
    const call = jest.fn(() => 'ran');
    const tool = new Tool({ name: 'save', description: 'Save', instructions: 'Save', schema: a.object({ note: a.string().optional() }), call });
    const named = (args: string): Chunk[] => {
      const toolCall = { id: 'c1', name: 'save', arguments: args };
      return [{ toolCallNamed: toolCall }, { toolCall, finishReason: 'length' }];
    };
    for (const args of ['', '{"note":"lon']) {
      const { sent, stream } = scripted([named(args), done]);
      expect((await run(text({ tools: [tool] }), stream)).output).toBe('done');
      expect(call).not.toHaveBeenCalled();
      expect(sent[1].at(-1)).toMatchObject({ role: 'tool', content: expect.stringMatching(/cut off at the output token limit/) });
    }
  });
});

describe('the context window', () => {
  const estimateUsage = () => ({ text: { input: 400 } });

  it.each<[string, Chunk]>([
    ['nothing written', { finishReason: 'length', usage: { text: { input: 1600 } } }],
    ['the window filled while writing', { content: 'par', finishReason: 'length', usage: { text: { input: 990, output: 20 } } }],
    ['the provider says so', { content: 'par', finishReason: 'length', lengthReason: 'context', usage: { text: { input: 900, output: 10 } } }],
  ])('forgets and retries: %s', async (_, end) => {
    const { sent, stream } = scripted([[end], done]);
    // Trimming before the first request is left to the overflow under test
    const { output, types } = await run(text({ config: { maxTokens: 100 } }), stream, { contextWindow: 1000, messages: history.map(m => ({ ...m, tokens: 290 })) });
    expect(output).toBe('done');
    expect(types).toContain('textReset');
    expect(sent).toHaveLength(2);
  });

  it('estimates what was sent when the provider reports no usage', async () => {
    const { sent, stream } = scripted([[{ finishReason: 'length' }], done]);
    const { output } = await run(text({ config: { maxTokens: 100 } }), stream, { estimateUsage });
    expect(output).toBe('done');
    expect(sent[1].length).toBeLessThan(sent[0].length);
    expect(sent[1].at(-1)!.content).toBe('question');
  });

  it('says so when no retries are left', async () => {
    const { stream } = scripted([[{ finishReason: 'length', usage: { text: { input: 1600 } } }]]);
    await expect(run(text({ forgetRetries: 0 }), stream)).rejects.toThrow(/over the model's context window/);
  });
});
