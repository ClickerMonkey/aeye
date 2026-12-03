/**
 * Compile-time checks for `withEvents` / `Events`, compiled against the built
 * packages (dist .d.ts) the way a consumer sees them.
 *
 * 1. `Events<AnyComponent>` and `withEvents({...})` without a type argument
 *    compile (they used to fail with TS2589 "Type instantiation is excessively
 *    deep and possibly infinite").
 * 2. With `withEvents<typeof root>`, checking `instance.component.name` narrows
 *    the component to the exact prompt, tool or agent of that name, at any depth.
 * 3. Deep trees compile, and every level stays in the union.
 *
 * Run with `npm run test:types` at the repository root (after `npm run build`).
 */
import { a } from '@aeye/schema';
import {
  Agent,
  Prompt,
  Tool,
  withEvents,
  type AnyComponent,
  type AnyPrompt,
  type ComponentChildren,
  type ComponentsAll,
  type Events,
  type Instance,
  type Runner,
} from '@aeye/core';

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;
function assertType<T extends true>(): T | undefined { return undefined; }

// ---------------------------------------------------------------------------
// 1. Untyped roots no longer blow the instantiation depth (TS2589).
// ---------------------------------------------------------------------------

export const anyComponentEvents: Events<AnyComponent> = {
  onStatus: (node) => { node.component.name; },
  onChild: (node, child) => { child.component.name; },
  onPromptEvent: (instance, event) => { event.type; },
};
export const anyEvents: Events<any> = {};
export const untypedRunner: Runner = withEvents({
  onStatus: (node) => { node.component.name; },
  onChild: (parent, child) => { parent.component.kind; child.component.kind; },
  onPromptEvent: (instance, event) => { event.type; },
});
assertType<Equal<ComponentsAll<AnyComponent>, AnyComponent>>();
assertType<Equal<ComponentsAll<any>, AnyComponent>>();

// ---------------------------------------------------------------------------
// 2. Narrowing on name: prompt, tool, agent, nested agents and tools.
// ---------------------------------------------------------------------------

const lookup = new Tool({
  name: 'lookup',
  description: 'Looks something up',
  instructions: 'Look it up',
  schema: a.object({ q: a.string() }),
  call: (input) => input.q.length,
});
const save = new Tool({
  name: 'save',
  description: 'Saves',
  instructions: 'Save it',
  schema: a.object({ text: a.string() }),
  call: () => true,
});
const ask = new Prompt({ name: 'ask', description: 'Asks', content: 'Ask', tools: [lookup] });
const write = new Prompt({ name: 'write', description: 'Writes', content: 'Write', tools: [save] });
const inner = new Agent({
  name: 'inner',
  description: 'Inner agent',
  refs: [ask, save],
  call: (input: { depth: number }) => 'done',
});
const outer = new Agent({
  name: 'outer',
  description: 'Outer agent',
  refs: [inner, write],
  call: (input: {}) => 1,
});

type Tree = typeof outer | typeof inner | typeof write | typeof ask | typeof save | typeof lookup;
assertType<Equal<ComponentsAll<typeof outer>, Tree>>();
assertType<Equal<ComponentChildren<typeof outer>, typeof inner | typeof write>>();
assertType<Equal<ComponentChildren<typeof ask>, typeof lookup>>();

export const typedRunner: Runner = withEvents<typeof outer>({
  onStatus: (node) => {
    assertType<Equal<typeof node, Instance<Tree>>>();
    const component = node.component;
    if (component.name === 'lookup') {
      assertType<Equal<typeof component, typeof lookup>>();
    } else if (component.name === 'save') {
      assertType<Equal<typeof component, typeof save>>();
    } else if (component.name === 'ask') {
      assertType<Equal<typeof component, typeof ask>>();
    } else if (component.name === 'write') {
      assertType<Equal<typeof component, typeof write>>();
    } else if (component.name === 'inner') {
      assertType<Equal<typeof component, typeof inner>>();
    } else {
      assertType<Equal<typeof component, typeof outer>>();
    }
    // Narrowing through the property access works too.
    if (node.component.name === 'inner') {
      assertType<Equal<typeof node.component, typeof inner>>();
    }
    // @ts-expect-error 'missing' is not a component in this tree
    if (component.name === 'missing') { }
  },
  onChild: (parent, child) => {
    parent.component.name;
    child.component.name;
  },
  onPromptEvent: (instance, event) => {
    // Only prompts emit prompt events (the instance is generic over them).
    const component: Extract<Tree, AnyPrompt> = instance.component;
    assertType<Equal<typeof component, typeof ask | typeof write>>();
    if (instance.component.name === 'ask') {
      const narrowed: typeof ask = instance.component;
    } else {
      const narrowed: typeof write = instance.component;
    }
    if (component.name === 'ask') {
      assertType<Equal<typeof component, typeof ask>>();
    } else {
      assertType<Equal<typeof component, typeof write>>();
    }
    // @ts-expect-error 'inner' is an agent, not a prompt
    if (component.name === 'inner') { }
    event.type;
  },
});

// Children of an instance are the components it references, not the refs tuple.
declare const outerInstance: Instance<typeof outer>;
assertType<Equal<NonNullable<typeof outerInstance.children>[number]['component'], typeof inner | typeof write>>();

// ---------------------------------------------------------------------------
// 3. Deep nesting compiles and keeps every level.
// ---------------------------------------------------------------------------

type Level<N extends string, R extends [] | [AnyComponent, ...AnyComponent[]]> = Agent<{}, {}, N, {}, string, R>;
type L0 = Level<'l0', []>;
type L1 = Level<'l1', [L0]>;
type L2 = Level<'l2', [L1]>;
type L3 = Level<'l3', [L2]>;
type L4 = Level<'l4', [L3]>;
type L5 = Level<'l5', [L4]>;
type L6 = Level<'l6', [L5]>;
type L7 = Level<'l7', [L6]>;
type L8 = Level<'l8', [L7]>;
type L9 = Level<'l9', [L8]>;
type L10 = Level<'l10', [L9]>;
type L11 = Level<'l11', [L10]>;
type L12 = Level<'l12', [L11]>;
type L13 = Level<'l13', [L12]>;
type L14 = Level<'l14', [L13]>;
type L15 = Level<'l15', [L14]>;
type L16 = Level<'l16', [L15]>;
type L17 = Level<'l17', [L16]>;
type L18 = Level<'l18', [L17]>;
type L19 = Level<'l19', [L18]>;
type L20 = Level<'l20', [L19, typeof outer]>;

type Deep = ComponentsAll<L20>;
assertType<Equal<Extract<Deep, { name: 'l0' }>, L0>>();
assertType<Equal<Extract<Deep, { name: 'l13' }>, L13>>();
assertType<Equal<Extract<Deep, { name: 'lookup' }>, typeof lookup>>();
assertType<Equal<Deep['name'], `l${0|1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16|17|18|19|20}` | Tree['name']>>();

export const deepRunner: Runner = withEvents<L20>({
  onStatus: (node) => {
    const component = node.component;
    if (component.name === 'l0') {
      assertType<Equal<typeof component, L0>>();
    }
    if (component.name === 'lookup') {
      assertType<Equal<typeof component, typeof lookup>>();
    }
  },
});

// A component whose refs are untyped still lists itself, plus AnyComponent for what it may run.
type Loose = Agent<{}, {}, 'loose', {}, string, any>;
assertType<Equal<ComponentsAll<Level<'top', [Loose]>>, Level<'top', [Loose]> | Loose | AnyComponent>>();
