/**
 * Compile-time checks for what `ai.tool(...)` and `ai.agent(...)` return,
 * compiled against the built packages (dist .d.ts) the way a consumer sees
 * them: an async `call` gives `Tool<..., Promise<T>>`, never
 * `Promise<Promise<T>>` (which no value has), so a tool can be declared with
 * its own type (`const t: Tool<Ctx, Meta, 'name', Params, Promise<string>>`).
 *
 * Run with `npm run test:types` at the repository root (after `npm run build`).
 */
import { a } from '@aeye/schema';
import { AI, type AIContextRequired, type AIMetadataRequired } from '@aeye/ai';
import type { Agent, Tool } from '@aeye/core';

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;
function assertType<T extends true>(): T | undefined { return undefined; }

const ai = AI.with<{ user: string }>().providers({}).create({});
type T = typeof ai extends AI<infer U> ? U : never;
type Ctx = AIContextRequired<T>;
type Meta = AIMetadataRequired<T>;

const asyncTool = ai.tool({
  name: 'greet',
  description: 'Greets',
  schema: a.object({ who: a.string() }),
  call: async (input) => `hello ${input.who}`,
});
const syncTool = ai.tool({
  name: 'count',
  description: 'Counts',
  schema: a.object({ n: a.number() }),
  call: (input) => input.n + 1,
});
const asyncAgent = ai.agent({
  name: 'runner',
  description: 'Runs',
  refs: [],
  call: async (_input: { task: string }) => ({ done: true }),
});

assertType<Equal<typeof asyncTool, Tool<Ctx, Meta, 'greet', { who: string }, Promise<string>, []>>>();
assertType<Equal<typeof syncTool, Tool<Ctx, Meta, 'count', { n: number }, Promise<number>, []>>>();
assertType<Equal<typeof asyncAgent, Agent<Ctx, Meta, 'runner', { task: string }, Promise<{ done: boolean }>, []>>>();

// A tool declared with its own type takes the inferred one.
export const declared: Tool<Ctx, Meta, 'greet', { who: string }, Promise<string>> = asyncTool;
