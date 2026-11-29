/**
 * Quick live smoke test of the provider on one model. Needs GEMINI_API_KEY.
 *
 *   npx tsx scripts/smoke.ts [model]
 */
import { a } from '@aeye/schema';
import { GoogleProvider } from '../src';

const model = process.argv[2] ?? 'gemini-3.5-flash-lite';
const google = new GoogleProvider({ retry: { maxRetries: 4, initialDelay: 5000 } });
const ctx = {} as any;
const run = google.createExecutor();

async function main() {
  const r1 = await run({ messages: [{ role: 'user', content: 'Reply with the single word: pong' }], maxTokens: 200, reason: { effort: 'low' } }, ctx, { model });
  console.log('chat:', JSON.stringify({ content: r1.content, finish: r1.finishReason, usage: r1.usage, reasoning: r1.reasoning?.content?.slice(0, 80) }));

  const weather = { name: 'get_weather', description: 'Weather for a city', parameters: a.object({ city: a.string() }).bind() };
  const time = { name: 'get_time', description: 'Local time in a city', parameters: a.object({ city: a.string() }).bind() };
  const r2 = await run({ messages: [{ role: 'user', content: 'Call get_weather for Paris and get_time for Tokyo, in parallel.' }], tools: [weather, time] as any, toolChoice: 'auto', maxTokens: 400 }, ctx, { model });
  console.log('tools:', JSON.stringify({ calls: r2.toolCalls, finish: r2.finishReason, details: r2.reasoning?.details?.map(d => d.id) }));

  if (r2.toolCalls?.length) {
    const r3 = await run({
      messages: [
        { role: 'user', content: 'Call get_weather for Paris and get_time for Tokyo, in parallel.' },
        { role: 'assistant', content: r2.content, toolCalls: r2.toolCalls, reasoning: r2.reasoning },
        ...r2.toolCalls.map(c => ({ role: 'tool' as const, toolCallId: c.id, content: c.name === 'get_weather' ? '{"temp":"12C","sky":"rain"}' : '{"time":"21:05"}' })),
      ],
      tools: [weather, time] as any, maxTokens: 400,
    }, ctx, { model });
    console.log('tool result turn:', JSON.stringify({ content: r3.content, finish: r3.finishReason }));
  }

  const schema = a.object({ name: a.string(), tags: a.array(a.string()), score: a.number().optional(), kind: a.enum(['a', 'b']) }).bind();
  const r4 = await run({ messages: [{ role: 'user', content: 'Describe a cat as JSON.' }], responseFormat: { type: schema, strict: true }, maxTokens: 400 }, ctx, { model });
  console.log('structured:', r4.content);

  const streamer = google.createStreamer();
  let text = '';
  for await (const chunk of streamer({ messages: [{ role: 'user', content: 'Count from 1 to 5.' }], maxTokens: 200 }, ctx, { model })) {
    text += chunk.content ?? '';
    if (chunk.finishReason) console.log('stream end:', chunk.finishReason, JSON.stringify(chunk.usage));
  }
  console.log('stream:', JSON.stringify(text));
}

main().catch(e => {
  console.error('FAILED', e?.name, e?.message?.slice(0, 500));
  process.exit(1);
});
