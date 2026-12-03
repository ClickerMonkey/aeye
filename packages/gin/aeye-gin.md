# @aeye/gin

> A JSON-based type & expression system that LLMs author, validate, and execute programs against at runtime.

`@aeye/gin` is a real type system (generics, structural subtyping, extension-based
inheritance) plus an expression language serialized as plain JSON. It is the
**runtime an LLM writes programs for** — not a model wrapper, not a prompt library.

```bash
npm install @aeye/gin          # with @aeye/schema (its schemas); no zod
```

```ts
import { createRegistry, createEngine, val } from '@aeye/gin';
```

## Why it exists

When an LLM emits "code" you either `eval` untrusted text or constrain it with a
structured-output schema that explodes for anything non-trivial. gin gives you a
third option:

- **Validate before execution.** A program is parsed and type-checked against the
  registry; broken programs are rejected before they run.
- **No silent mis-builds.** `parse` refuses a key it does not read — on a
  `TypeDef`, on the `props` / `get` / `call` / `init` shapes hanging off it, and
  on a path step — so a def with a slot wrong cannot become a plausible, wrong
  type. See [strict parsing](./aeye-gin-types.md#the-typedef-wire-format-and-strict-parsing).
- **Round-trippable JSON.** Programs survive `JSON.stringify` / `JSON.parse`
  losslessly — persist, index, edit, replay.
- **A real type system.** Generics, interfaces, structural subtyping, extensions,
  augmentations — available to the LLM at authoring time.
- **Pluggable native dispatch.** Methods on `num`, `text`, `list<V>`, `date`,
  etc. are gin methods whose JS implementations you register; the LLM calls them
  as if built in.
- **An LLM-facing schema.** gin's grammar is one `@aeye/schema` module
  (`GinGrammar`, `buildSchemas(registry)`): every valid program against *this*
  registry, rendered for each model's dialect and decoded back; hand it to a tool
  and the model can only author well-formed programs. A value of any type is
  `type.toA()`.

## When to use it

- You want an LLM to author a typed function/program that you then test, persist,
  and re-invoke deterministically (this is what `@aeye/ginny` does).
- You need a sandboxed, statically-checked computation layer driven by model output.
- You need compiler-style diagnostics (`^^^` underlines) pointing at the exact
  offending node in the model's output.

Do **not** reach for it when a plain structured-output schema or a single tool call
suffices — gin is a whole language runtime.

## The three concepts

1. **Types** — every value has a `Type` describing its shape and four behavior
   *surfaces* (`props`, `get`, `call`, `init`). Built-ins (`num`, `text`,
   `list<V>`, `obj`, `date`, `color`, ...) ship pre-registered. You add your own
   via `extend` (real subtyping) or `augment` (gap-filling on an existing type).
2. **Expressions** — twelve `kind`s of `ExprDef` JSON nodes (`new`, `get`, `set`,
   `define`, `block`, `if`, `switch`, `loop`, `lambda`, `template`, `flow`,
   `native`). A program is a tree of these.
3. **The Registry** — the central object. It owns the type catalog, native
   bindings, expression-class dispatch, parsing, and the type builders.
   `createRegistry()` ships with everything pre-registered.

## Hello, gin

```ts
import { createRegistry, createEngine } from '@aeye/gin';

const r = createRegistry();
const engine = createEngine(r);

// (1 + 2) * 3  — authored as an ExprDef JSON tree
const program = {
  kind: 'get',
  path: [
    { prop: 'one' },                 // first step = a scope variable
    { prop: 'add' },
    { args: { other: { kind: 'new', type: { name: 'num' }, value: 2 } } },
    { prop: 'mul' },
    { args: { other: { kind: 'new', type: { name: 'num' }, value: 3 } } },
  ],
};

const result = await engine.run(program, {
  one: r.num().parse(1),            // seed a scope variable as a Value
});
console.log(result.raw); // 9
```

Key shapes to internalize:
- A `get` path **always starts** with a `{ prop: '<scopeVar>' }` step.
- A method call is two steps: `{ prop: 'add' }` then `{ args: { ... } }`.
- A literal is `{ kind: 'new', type: <TypeDef>, value: <raw> }`. **Any slot of a
  `new` payload may hold an Expr instead**, at any depth — see
  [`new`](./aeye-gin-expressions.md#new--construct-a-value).
- `engine.run` returns a `Value` — a `{ type, raw }` pair. Read `.raw` for the JS
  value, `.encodeLogical()` for bare logical JSON, `.toJSON()` for the full
  `{type, value}` wire envelope. There are four wire forms at three very
  different costs — see [value wire
  forms](./aeye-gin-registry.md#value-wire-forms--what-to-serialize-and-what-it-costs).

## Public API at a glance

| Export | What it is |
|---|---|
| `createRegistry(): Registry` | Registry pre-loaded with all built-in types, natives, expr classes. |
| `createEngine(registry): Engine` | Evaluation / validation / inference / rendering. |
| `Registry` | Implements `TypeBuilder` (`r.num()`, `r.list(...)`, ...) + parsing + registration. |
| `Engine` | `run`, `validate`, `typeOf`, `toCode`, `toGinCode`, `toJSONCode`, `toTypeScript`, `validateValue`. |
| `RunOptions`, `RunStoppedError`, `RunControl` | `engine.run(expr, extras, { signal, slice })`: a run that stops when `signal` aborts (loop rounds and fn calls are checkpoints) and yields to the event loop every `slice` ms (default 10). |
| `toTypeScript`, `joinTypeScript`, `renderTypeScriptFile`, `renderTypeScriptTypes` | Compile programs to runnable TypeScript plus `type` declarations for every named type they reach — see [TypeScript export](./aeye-gin-typescript.md). |
| `buildSchemas(registry, overrides?)`, `GinGrammar`, `ginValue(type)` | `@aeye/schema` schemas a model writes against: `.Type`, `.Expr` (bound), the grammar module to compose tools from, a value of a type — see [schema generation](./aeye-gin-registry.md#schema-generation-for-llms). |
| `type.toA(opts?)` / `type.toNewA(opts?)`, `ValueSchemaOptions` | A value of the type / a `new` value slot, as `a`. The zod value schemas (`toValueSchema`, `buildZodSchemas`) are gone: check a value with `ginValue(type).render(LENIENT).parse(v)`. |
| `Value<T>`, `val(type, raw)` | Runtime typed value; constructor helper. `toLogical()` is the plain JS value (`T`); `encodeLogical` / `toJSONLogical` / `toJSONRefs` / `toJSON` are its four wire forms. |
| `Infer<X>`, `ObjValue`, `FnArgs` / `FnReturns`, … | Static inference: the TypeScript value every builder's type describes — see [building types](./aeye-gin-types.md#building-types-programmatically-typebuilder). |
| `typeReferences(def, r)`, `typeClosure(defs, r, resolve)`, `type.references()`, `type.closure()` | The named types a def depends on, direct and transitive — see [named type references](./aeye-gin-types.md#named-type-references-references-closure). |
| `Type`, `Prop`, `GetSet`, `Call`, `Init` | Type-system runtime classes. |
| `TypeScope`, `LocalScope` | Type-NAME resolution. `registry.scope({X})` layers an overlay above the registry: `X` resolves for that session and still serializes as `{name:'X'}`. |
| `Expr` + `NewExpr` ... `NativeExpr` | Abstract expr base + the 12 concrete classes. |
| `Code`, `code`, `span`, `plain` | Rendered-source container with span tracking. |
| `Effects`, `combineEffects`, `hasEffects`, `formatEffects` | Side-effect classification bitset. |
| `Problems`, `Problem` | Validation diagnostics bag. |
| `Path`, `PathStep`, `walkPath` | Path-walking primitives. |
| `registerBuiltinNatives(registry)` | (Re)register the built-in native impls. |
| `typeSurface`, `disclose`, `missingArgs`, `argProblems`, `exprProblems` | Authoring aids for a model writing gin: a type printed compactly with the names it refers to, progressive disclosure of those names within a character budget, call-args checks, and an expression check against an expected type — each answering in words a model can act on. |
| `didYouMean`, `nearest`, `editDistance`, `suggestionBudget` | The "did you mean" suggester behind gin's messages. |
| `TYPE_NAME`, `isTypeName` | The one rule for a type name (namespaced with `/`: `fs/Entry`). |
| `checkWireKeys`, `checkDefKeys`, `checkPathStep`, `TYPE_DEF_KEYS`, … | The strict-key checks `parse` runs on a `TypeDef`, its nested defs and a path step. |

## Read next

- [Type system](./aeye-gin-types.md) — the four surfaces, generics, compatibility, extend vs augment, built-in catalog.
- [Expressions](./aeye-gin-expressions.md) — the 12 kinds, path grammar, parsing model.
- [Registry & Engine](./aeye-gin-registry.md) — builders, natives, scopes, globals, schema generation.
- [Codegen & diagnostics](./aeye-gin-codegen.md) — `toCode` / `toGinCode` / `toJSONCode`, `Code`, `formatProblems`.
- [TypeScript export](./aeye-gin-typescript.md) — `toTypeScript`: gin programs as runnable TypeScript, with their types.

For a full application built on gin, see `@aeye/ginny`.
