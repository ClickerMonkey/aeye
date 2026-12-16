/**
 * Signs in with ChatGPT and checks, on a real Plus or Pro plan, what the tests
 * can only fake: `npm run live:chatgpt -w @aeye/openai`
 *
 * It prints a link to open in a browser on this computer. The sign-in is kept
 * in `~/.config/aeye/chatgpt.json` for the next run; `-- --sign-out` ends it.
 * `-- --model <id>` picks the model (the plan's first by default). Uses a
 * little of the plan.
 */

import { AI, type AIContextAny, type Request } from '@aeye/ai';
import { openaiModels } from '@aeye/models';
import { a } from '@aeye/schema';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { type ChatGPTCredentials, ChatGPTProvider, ChatGPTSession, createChatGPTHostId, hasPlanUsage, signInWithChatGPT } from '../src/index.js';

const FILE = join(homedir(), '.config', 'aeye', 'chatgpt.json');
interface Saved { hostId: string; credentials?: ChatGPTCredentials }

const { values: args } = parseArgs({ options: { model: { type: 'string' }, 'sign-out': { type: 'boolean' } } });

const saved: Saved = await readFile(FILE, 'utf8').then(text => JSON.parse(text) as Saved, () => ({ hostId: createChatGPTHostId() }));
const save = async (credentials?: ChatGPTCredentials) => {
  saved.credentials = credentials;
  await mkdir(dirname(FILE), { recursive: true });
  await writeFile(`${FILE}.new`, JSON.stringify(saved, null, 2), { mode: 0o600 });
  await rename(`${FILE}.new`, FILE);
};
await save(saved.credentials);

if (args['sign-out']) {
  if (saved.credentials) {
    console.log('Signed out; OpenAI confirmed it:', await new ChatGPTSession({ credentials: saved.credentials, onChange: save }).signOut());
  }
  process.exit();
}

if (!saved.credentials || !hasPlanUsage(saved.credentials)) {
  await save(await signInWithChatGPT({
    appName: 'aeye', hostId: saved.hostId, account: saved.credentials, reconsent: !!saved.credentials,
    open: url => console.log(`Open this in a browser on this computer:\n\n${url}\n`),
  }));
}

const session = new ChatGPTSession({ credentials: saved.credentials!, onChange: save });
const provider = new ChatGPTProvider({ session, models: openaiModels });
const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };

let failed = 0;
async function check(name: string, run: () => Promise<string>) {
  try {
    console.log(`ok    ${name}: ${await run()}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}:`, error);
  }
}

const models = await provider.listModels();
console.log(`The plan's models: ${models.map(model => `${model.id}${model.contextWindow ? '' : ' (no data)'}`).join(', ')}`);
const model = args.model ? models.find(({ id }) => id === args.model) : models[0];
if (!model) throw new Error(`The plan has no model ${args.model ?? ''}`);

const ask = (request: Request) => provider.createExecutor()(request, ctx, { model });
const expect = (right: boolean, got: unknown) => {
  if (!right) throw new Error(`Got ${JSON.stringify(got)}`);
  return JSON.stringify(got);
};
const weather = { name: 'weather', description: 'The weather in a city', parameters: a.object({ city: a.string() }).bind() };
const time = { name: 'time', description: 'The local time in a city', parameters: a.object({ city: a.string() }).bind() };

await check('text', async () => {
  const { content, usage } = await ask({ messages: [{ role: 'system', content: 'Answer with one word.' }, { role: 'user', content: 'Say hello.' }], maxTokens: 50, temperature: 0 });
  return expect(!!content, { content, usage });
});
await check('a tool call and its answer', async () => {
  const messages: Request['messages'] = [{ role: 'user', content: 'What is the weather in Paris? Use the tool.' }];
  const call = await ask({ messages, tools: [weather, time] });
  expect(call.toolCalls?.[0]?.name === 'weather', call);
  const { content } = await ask({
    messages: [...messages, { role: 'assistant', content: call.content, toolCalls: call.toolCalls, reasoning: call.reasoning }, { role: 'tool', toolCallId: call.toolCalls![0].id, content: '21 degrees, sunny' }],
    tools: [weather, time],
  });
  return expect(content.includes('21'), content);
});
await check('a named tool', async () => {
  const { toolCalls } = await ask({ messages: [{ role: 'user', content: 'Paris' }], tools: [weather, time], toolChoice: { tool: 'time' } });
  return expect(toolCalls?.[0]?.name === 'time', toolCalls);
});
await check('structured output', async () => {
  const { content } = await ask({ messages: [{ role: 'user', content: 'The capital of France, as JSON.' }], responseFormat: { type: a.object({ capital: a.string() }).bind(), strict: true } });
  return expect((JSON.parse(content) as { capital: string }).capital === 'Paris', content);
});
await check('web search', async () => {
  const { content } = await ask({ messages: [{ role: 'user', content: 'Search the web: what is the newest Node.js LTS major version? One line.' }], hostedTools: [{ type: 'web_search' }] });
  return expect(!!content, content);
});
await check('a forced renewal', async () => {
  const before = session.credentials.refreshToken;
  await session.renew();
  return expect(session.credentials.refreshToken !== before, 'the refresh token was replaced');
});

process.exitCode = failed ? 1 : 0;
