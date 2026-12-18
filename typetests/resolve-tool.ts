/**
 * Compile-time checks for a prompt's `resolveTool` (dynamic tool calling),
 * compiled against the built packages (dist .d.ts) the way a consumer sees
 * them.
 *
 * 1. `resolveTool` takes a tool, `{ tool, keep }` or `undefined`, sync or async,
 *    and gets the prompt's typed context.
 * 2. The `toolResolve` event narrows on `status`.
 *
 * Run with `npm run test:types` at the repository root (after `npm run build`).
 */
import { a } from '@aeye/schema';
import { Prompt, Tool, type PromptEvent, type ToolResolveEvent, type ToolResolveInfo, type ToolResolution } from '@aeye/core';

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;
function assertType<T extends true>(): T | undefined { return undefined; }

interface AppContext { registry: Map<string, Tool<AppContext, {}, string, { x: number }, string>> }

const echo = new Tool<AppContext, {}, 'echo', { text: string }, string>({
  name: 'echo',
  description: 'Echoes',
  schema: a.object({ text: a.string() }),
  call: (input) => input.text,
});

// 1. Every return form compiles, and ctx is the prompt's context.
export const byTool = new Prompt<AppContext, {}, 'p', {}, string, [typeof echo]>({
  name: 'p',
  description: 'p',
  content: 'Go',
  tools: [echo],
  resolveTool: (name, ctx, info) => {
    assertType<Equal<typeof info, ToolResolveInfo>>();
    const called: string = info.called;
    void called;
    return ctx.registry.get(name);
  },
});

export const byObject = new Prompt<AppContext, {}, 'p', {}, string, [typeof echo]>({
  name: 'p',
  description: 'p',
  content: 'Go',
  tools: [echo],
  resolveTool: async (name, ctx) => {
    const tool = ctx.registry.get(name);
    return tool ? { tool, keep: false } : undefined;
  },
});

export const resolution: ToolResolution<AppContext, {}> = { tool: echo };

// 2. The event is in the prompt's events and narrows on `status`.
export function onEvent(event: PromptEvent<string, [typeof echo]>) {
  if (event.type === 'toolResolve') {
    assertType<Equal<typeof event, ToolResolveEvent>>();
    if (event.status === 'resolved') {
      const keep: boolean = event.keep;
      const name: string = event.tool.name;
      void keep; void name;
    } else if (event.status === 'failed') {
      const error: unknown = event.error;
      void error;
    }
  }
}
