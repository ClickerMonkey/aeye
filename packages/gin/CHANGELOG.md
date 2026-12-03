# `@aeye/gin` changelog

Releases before `0.4.0` are recorded in the git log (`chore(release): @aeye/gin <version>`
commits); this file starts here and is the place to look from now on.

## 0.10.1 – 0.12.0

No changes to gin itself: `@aeye/*` packages are versioned in lockstep, so these
releases only move the version and the `@aeye/schema` dependency.

## 0.10.0

### gin's zod is gone

`toValueSchema`, `toNewSchema`, `toInstanceSchema`, `toNewExprSchema`, every
type and expr class's static `toSchema` / `toNewSchema`, `buildZodSchemas` /
`ZodSchemasOverrides` and `SchemaOptions` (the zod schema bag) are removed, with
`schemas.ts`'s zod grammar and its helpers. gin no longer depends on `zod`.
`ValueSchemaOptions` (`includeDocs`, `scope`, `unknownKeys`, `override`) is
what `toA` takes, and is now exported.

**Migrating.** A value check (not a model) parses the bound value schema
leniently: `type.toValueSchema(opts).safeParse(v)` →
`ginValue(type, opts).render(LENIENT).parse(v)` (`.ok`, `.value`, `.issues` with
`path` / `message`, `.message`). `argProblems` does this now; its unknown-arg
line reads `Unknown field "x".`. Differences: `map<text, V>` is a record, an
object lets an undeclared key through unless `unknownKeys: 'refuse'` (gin's
`parse` drops it), and LENIENT decodes a JSON-encoded answer. A custom class's
`static toSchema` → `static toA()`. The old zod path is frozen in
`packages/schema/bench/legacy-gin` as a test baseline.

### A text-keyed map's logical JSON is a record

`map<text, V>` parses an object of values by key (and pairs, as before) and
encodes its logical form as that object, so a value a model wrote against `toA`
(a record) parses, and gin's own logical JSON passes its `toA` check. Envelopes
and maps keyed by anything else keep pairs.

## 0.9.0

### Model-facing schemas are `@aeye/schema` (`a`), not zod

Everything a model writes against is now an `a` schema: rendered per model
(records as pairs on OpenAI strict, recursion as JSON text on Anthropic strict,
…), decoded back into the code shape in one pass, mistakes told in
`@aeye/schema`'s format (the model's JSON with markers, "did you mean").

- **`type.toA(opts?)`** — every type's value schema (`toNewA` for a `new` value
  slot, `defineA` for a named type's own shape). Same verdicts as `toValueSchema`;
  `map<text, V>` is a record in the code shape; registered named types are refs.
- **`GinGrammar`** — the TypeDef / ExprDef grammar as one module: static defs per
  aid, one dynamic step `(registry, overrides?)`. Compose tools with
  `GinGrammar.result(a.object({ program: a.ref('Expr') })).adapt(ctx => [ctx.registry])`.
- **`buildSchemas(registry, overrides?)`** now returns `{ Type, Expr }` as `a`
  bounds (`Bound<GinShapes.TypeDef>` / `Bound<GinShapes.ExprDef>`), cached per
  registry version. `overrides.exprs` is gone (it was never wired).
- **`ginValue(type)`** — a value of a type, bound with the grammar.
- **`registry.version`** — bumped by `define` / `register` / `defineExpr` /
  `augment`; the bind cache key. The old `keptLazy` workaround is gone with zod.
- **`GinShapes`** — the code types the grammar decodes to.
- Custom type / expr classes: optional `static toA()` (and `static toNewA()`).

**Migrating.**
- `buildSchemas(r).Expr` handed to a zod-taking API → `GinGrammar.result(...)`
  (or `buildSchemas(r).Expr` where a bound is wanted). `.safeParse(v)` →
  `bound.render(profile).parse(v)`.
- `z.object({ program: buildSchemas(r).Expr })` as a tool schema →
  `GinGrammar.result(a.object({ program: a.ref('Expr') })).adapt((ctx) => [ctx.registry])`.
- `type.toValueSchema()` as a tool / prompt schema → `ginValue(type)` (or
  `type.toA()` inside a `GinGrammar.result`).
- The zod grammar was `buildZodSchemas` (deprecated): it only backed
  `toValueSchema`; both are now gone (see "gin's zod is gone" above).

## 0.8.0

### Export to runnable TypeScript

`engine.toTypeScript(expr, options)` compiles a gin expression to a TypeScript
function that does what `engine.run` does, plus a `type` declaration (never
`interface`) for every non-native type it reaches. An object type with members
splits into `XData` (its stored fields) and `X = XData & { members }`. Type names
are allocated registry-wide in sorted order, so they never collide (namespaced
names, TypeScript globals like `Map`, a real `PersonData`, `ctx` types are
numbered) and are the same in every export of one registry. A lambda becomes
`function name(args, ctx?)` — one args object, gin's calling convention — and any
other expression `function name(ctx?)`; `ctx` carries the engine globals and run
extras the code reads. Named types list their members as properties; members
written in gin come with a `makeX(data: XData)` constructor that attaches the compiled
bodies, host natives are members the value carries. Built-in natives compile to
inline TypeScript or to small prelude helpers that mirror gin (`$listGet`,
`$numEq`, `$mapAsync`, …), so the output runs without gin. `joinTypeScript` merges
outputs with each type and helper once; `renderTypeScriptFile` /
`renderTypeScriptTypes` write the file / the declarations alone. Options: `name`,
`types`, `includeComments`, `prelude`, `async` (`'always'` | `'auto'`), `export`,
`scope`. Constructs with no TypeScript form throw `TypeScriptExportError` listing
each. See [`aeye-gin-typescript.md`](./aeye-gin-typescript.md).

### A type accepts a named extension where it accepts the extension's base

`list<obj{key, value}>` takes a `list<api/HttpParam>` when `api/HttpParam`
extends that `obj`: a named extension is compatible wherever its base is.

### A plain field of a `new` value takes its value as is or an Expr

A `text`, `num`, `enum`, `literal`, `date`, … field in a `new` payload accepts
the literal value or any Expr that produces it.

### `parseValue` reads `{ type, value }` as an envelope only when `type` is a TypeDef

A record that happens to carry a `type` string (`{ type: 'graph', … }`) is data,
not a value envelope.

## 0.7.0

From this release every `@aeye/*` package shares one version, published from a
`v*` tag with npm trusted publishing (the `repository` field is set for
provenance).

### Stoppable runs

`engine.run(expr, extras, { signal, slice })` (`RunOptions`): every loop round and
fn call is a checkpoint (`RunControl`) that throws once `signal` aborts — its
reason, else `RunStoppedError` — and a long run yields to the event loop every
`slice` ms (default 10) so timers, I/O and the abort can land. Without options a
run is never interrupted.

### Authoring aids

`typeSurface` (a type printed compactly, with the names it refers to),
`disclose` (progressive disclosure of those names within a character budget),
`missingArgs` / `argProblems` (call args against an `obj` args type) and
`exprProblems` (an expression validated and checked against an expected type,
with compiler-style pointers) — each answers in words a model can act on.

### `typ<T>` and `fn<…>` values are checked strictly

`typ.parse` refuses a TypeDef that names a type nothing resolves. The value
schema of `typ<T>` is the strict TypeDef schema (the class schemas of compatible
types, named refs by name, an inline extension), and of `fn<…>` a native id or
the strict ExprDef schema. (These were zod schemas then; since 0.9.0 they are
`toA`.)

### Type-reference walks skip constants

The reference walker no longer reads `enum` and `literal` values as type
references.

### Namespaced type names

A type name may be namespaced with `/` (`fs/Entry`, `my-app/billing/Invoice`).
`registry.parse` (`name`, `extends`, `satisfies`) and the extension schema used
to refuse everything but `w+`, so a host loading types from several sources had
to escape names into `w+` and back around every call. One rule, `TYPE_NAME` /
`isTypeName` (exported), now governs every check.

### Plain JSON out

- `type.toJSON()` (and every `PropDef` / `GetSetDef` / `CallDef` / `InitDef` in
  it) no longer writes keys whose value is `undefined` (`docs`, `get`, `set`,
  `default`, `options`, `extends`, …).
- An absent `optional` field of an `obj` or an Extension's stored prop is left
  out when encoding instead of written as `null`. `null` was refused by the
  type's own `toValueSchema()`, so `encodeLogical()` produced JSON its own
  schema rejected. `parse` still reads `null` as absent.

### The type builder infers TypeScript values

Every `TypeBuilder` method returns its concrete class carrying the logical value
it describes, and `Infer<X>` reads it back: `r.obj({ path: r.text(), offset:
r.optional(r.num()) })` is an `ObjType<{ path: string; offset?: number | undefined }>`.
`or` / `and` / `tuple` / `enum` / `literal` / `fn` (`FnArgs` / `FnReturns` /
`FnThrows`) / `iface` (data props) / `alias<T>` / `extend` (base value plus added
data props) all infer. New: `obj` fields may be bare types; `field(type, { docs,
default })`; `enum(['a', 'b'])`; `literal('x')`; `Value.toLogical()` (the plain JS
value). `Type` carries a phantom value slot (`ValueSlot`) — type-only, no runtime
cost. Class generics added with defaults: `OrType<T>`, `AndType<T>`,
`AliasType<T>`, `IfaceType<T>`, `TupleType<T>`, `FnType<A, R, E>`,
`EnumType<V, B>`, `LiteralType<T, B>`, `Prop<T>`, `PropSpec<T>`.

### Named type references

`typeReferences(def, registry)` / `type.references()` report the named types a
def refers to and does not define; `typeClosure(defs, registry, resolve)` /
`type.closure(scope)` follow them transitively, dependencies first, with the
names the resolver did not know. New `TypeClass` flags `declaresGenerics` (fn)
and `valuesAreTypes` (typ); `registry.typeClass(name)`.

### `toDefinitionJSON` inlined the first registered type under a plain root

`obj{ c: Customer }.toDefinitionJSON()` wrote `Customer` in full: only an
Extension root counted as "inside a definition". A root that is not itself a
registered type now writes every registered type it reaches as `{name}`.

### `compatible` refused an `and` on the right

No type accepted an intersection, including the same `and` re-parsed from its
own JSON. An `and` on the right is now assignable wherever one part is, or where
its single equivalent (`and<obj{a}, obj{b}>` → `obj{a, b}`) is.

### zod 4.6.7

The `zod` dependency is `^4.6.7`; everything builds and tests against it.
(gin dropped `zod` entirely in 0.10.0.)

## 0.4.5

References with arguments resolve like bare names, and types that share
references stay linear. Found loading the dg-engine model (3,534 types) into a
registry: it hung as written, and parsed 1,873 types in a scope overlay. It now
parses all 3,534 either way and `registry.validate` sweeps it in under a second.

### Self, forward and scoped references with arguments (`Node<T>`, `PlayerText{maxLength=40}`)

A bare name (`{name: 'Node'}`) resolves through the scope chain and, when nothing
binds it yet, becomes a lazy `AliasType`. A reference carrying `generic` or
`options` consulted registered names ONLY, so:

```ts
next?: Node<T>          // inside Node<T>        → threw "unknown type 'Node'"
c: Cond<A>              // Cond declared later   → threw
c: Cond<text>           // Cond bound in r.scope → threw, even when bound first
PlayerText{maxLength=4} // PlayerText registered → options silently DROPPED: 8 chars valid
```

A use-site reference (a name plus `generic` and/or `options`, nothing else) now
resolves LocalScope → registry → lazily. A lazy one is an `AliasType` carrying its
arguments, applied on resolve. Options build an Extension marked `useSite` that
prints and serializes as `PlayerText{maxLength=4}`; options that narrow nothing
keep the registered identity, and widening still throws. A lowercase name one edit
from a built-in (`lst<num>`) still throws with its suggestion.

### `compatible` saw an alias on the right as a foreign type

`list<Cond<num>>` was not compatible with itself when `Cond<num>` was lazy: the
left resolved, the right stayed an `AliasType`, and no class accepts one. A
resolvable alias on the right is now the type it names. Following aliases reaches
cycles, so `compatible` assumes a pair it is already deciding (coinductive), and
memoizes within one outermost call (keyed by options and by scope content, via the
new `scopeKey`). A type is compatible with itself without a walk.

### Shared references were serialized exponentially

- `tuple<…>` serialized its elements in its CONSTRUCTOR; a registered element's
  `toJSON` writes out everything it reaches. Now lazy and memoized, as `list` is.
- `Extension.toJSON` serialized an anonymous base's props twice (4^depth). Once now.
- New `Type.toDefinitionJSON()`: the type's own definition with every OTHER
  registered type as `{name}` (plus arguments for a specialization).
  `Type.validate`'s round-trip uses it; the fully inlined form ran a large model out
  of memory. `toJSON()` is unchanged and still self-contained.

## 0.4.4

One relation fix. `compatible` opens an `or` on the **right**, for every type —
the long-open `A.compatible(or<A, A>)` ask.

### `num.compatible(or<num, num>)` was `false`

`a.compatible(b)` reads "every value of `b` is also a valid value of `a`", so a
union on the right is assignable to `a` exactly when **every one of its variants
is**. Every concrete class implements the relation by matching on `other`'s
class first — `if (!(other instanceof NumType)) return false` — and an `or` is
not an instance of any of them. So the answer was `false` for a union that
nothing about it could fail:

```ts
num.compatible(or<num, num>)     // false ← every value of that union IS a num
A.compatible(or<A, A>)           // false ← same instance, twice
```

`OrType` alone carried the correct branch, and it only fired with the `Or` on
the LEFT. What surfaced it: a downstream API-kind program whose slot declared
`HttpRequest` met an `or<HttpRequest, HttpRequest>` built from that very type,
and the compatibility check refused its own type.

The descent now lives **once**, on the base class, and it recurses through the
public method — so a nested union (`or<num, or<num, num>>`) and a union of mixed
variant classes both reach the leaves, and a slot type inside a `list` / `obj` /
`map` gets it for free. Nothing is newly accepted that shouldn't be: one foreign
arm still refuses the whole union.

```ts
num.compatible(or<num, text>)              // false — the text arm genuinely isn't a num
list<num>.compatible(list<or<num, num>>)   // true  — nested slots descend too
num.compatible(or<>)                       // true  — the empty union has no values
```

**One API addition.** The per-class half of the relation is now
`compatibleType(other, opts?, scope?)` — the abstract method a concrete type
implements, guaranteed never to be handed a union. `compatible` is the concrete
base-class method that opens the union and then delegates; it is unchanged for
every caller, and it stays the one to call from anywhere asking the semantic
question. **Only a custom `Type` SUBCLASS is affected** — rename its
`compatible` override to `compatibleType`. `registry.extend`, which is how
consumers actually add types, is untouched.

The Extension half of the same family is still open: `num.compatible(<Extension
over num>)` remains `false`, and `slotAccepts` still walks the Extension chain
itself. An Extension is a NAMED subtype each class may want an opinion on; a
union is pure structure, which is why the two got different answers. The gap is
pinned by a test so the two cannot be silently conflated.

## 0.4.3

One diagnostic. `registry.parse` refuses a LIVE `Type` by name, instead of
tripping over the instance's own bookkeeping.

### `parse(liveType)` said `type 'alias' has unknown key 'scope'`

`parse` takes the SERIALIZED form, so handing it a live `Type` was always going
to fail — but *how* it failed was the problem. Every `Type` carries a `scope`
(the registry/parent back-references), so a live instance walked past the name
and `extends` checks and reached `checkWireKeys`, which reported the first key it
did not recognise:

```
registry.parse: type 'alias' has unknown key 'scope' — valid keys: name, docs,
extends, satisfies, generic, options, init, props, get, call, constraint
```

Every word of that is true and none of it names the caller's mistake. It says
`'alias'` because that is the live instance's `.name`, and `'scope'` because that
is whichever internal field enumerated first — so the message changes with the
subclass and points at gin's internals either way.

It cost a downstream consumer a debugging session, and the path there is worth
recording because it is the one that will recur: their jsonb read boundary
revived a stored `{kind:'new', type:{name:'HttpRequest'}, value:…}` program's
`type` slot into a live `Type`, `NewExpr.from` resolves that slot through
`registry.parse`, and **every stored program in their catalogue stopped
parsing** — reported as a complaint about a key nobody wrote.

Now:

```
registry.parse: expected a serialized TypeDef, got a LIVE AliasType instance
(`alias`) — pass `type.toJSON()`, or use the type as it stands.
```

**Refusal, not pass-through**, and deliberately so. `parseExpr` and `parseValue`
both hand back an already-live `Expr`/`Value`, so idempotence would have been the
consistent-looking choice — but a `Type` is not like those two: it is bound to
the `scope` it was built against. Accepting one would install a type resolved in
the WRONG registry, which for the case above means an unbound `AliasType` whose
`create()` answers `null` — a silent wrong value at runtime in place of a loud
error at parse. A caller that genuinely holds the right live type does not need
`parse` at all.

No behaviour change: these inputs threw before and throw now.

## 0.4.2

Four defects found by the first real consumers of `0.4.1`, plus one diagnostic
regression found while fixing them. **Three of the four are `0.4.1`'s own** — the
cost of tightening a seam is that the tightening has to be right, and two places
it was not. `0.4.1`'s headline fixes are confirmed working in a real consumer:
`Resource.parse(handle).raw` now carries its props, and the specialized-generic
path walk resolves (`typeOf(res.data.USD)` is `num`, `validate` is clean).

### The DECLARED type is asked before the node's SHAPE (**the important one**)

`parseValue` tested for the value-envelope shape `'type' in json && 'value' in
json` and refused a node carrying an expr `kind` — **before** consulting
`expectedType`. So the same value got a different verdict depending on how deep
it sat:

```ts
fn.parse({kind:'new', type:{name:'bool'}, value:false})   // OK
obj{probe: fn}.parse({probe: <that same node>})           // THREW
list<fn>.parse([<the new node>])                          // THREW
obj{probe: fn}.parse({probe: {kind:'get', path:[…]}})     // OK
```

`new` is the only expr kind carrying BOTH a `type` and a `value` key, which is
why it alone tripped the envelope branch and `get` in the identical slot did
not. But **a `fn` value IS an ExprDef** — `FnType.parse` and `FnType.valid`
accept a `{kind, …}` node, and `FnType.toNewSchema` describes exactly that to a
model — so a fn-declared slot holding its own body was refused as smuggling.

**0.4.1 did not create this and did not merely expose it; it changed one wrong
answer for another.** Measured on the 0.4.0 tree at the same call:

```
0.4.0  obj{probe:fn}.parse({probe:<new bool false>})
  slot type : bool          ← the LAMBDA replaced by the LITERAL its body constructs
  slot raw  : false
```

That is the corruption class the slot-type reconciliation was written to kill,
and it was live in a shipping product. The refusal was a strict improvement; it
was still the wrong answer for a slot whose declared type says an ExprDef is its
value.

Fixed by making the dispatch order explicit and written out in the body rather
than left to fall out of an `if` chain — **(1)** an already-built `Value`,
**(2)** the DECLARED type when it claims Expr values, **(3)** a `{type, value}`
envelope, **(4)** plain data. New `Type.parsesExprValue()` declares the claim on
the type instead of testing for a class, so it travels with an `Extension` over
`fn`, an `optional<fn>`, an `or<fn, text>`. `any` answers **false**
deliberately: it accepts every value but does not DECLARE that an ExprDef is one
of them. The refusal now also names the slot that refused (`This slot is
declared \`text\`.`).

A value that parses standalone and throws one level in is always a
dispatch-order bug, so the test asserts all four measurements together — the
asymmetry is the thing that must not come back.

### A `Value` is not a payload (**0.4.1 regression**)

`isRecordPayload` did not exclude `Value`, and a `Value` passes every structural
test for "a plain object". So when a nested `{kind:'new', …}` slot was
evaluated, `newFill` handed back the finished `Value` — and `Extension.newFill`,
adding a defaulted stored local prop, **spread it into a fresh object**,
destroying the `(type, raw)` pair. It surfaced three frames later as

```
text.parse: expected string, got undefined
```

blaming a field that was never missing. It needed all three conditions at once —
a NESTED `new`, an Extension with a STORED local prop, and a `default` on it —
which is why it looked like "defaults are broken" from outside: the `default` is
what made the loop write anything at all, and without one the `Value` came back
untouched by luck. This is the `params: [new HttpParam{…}]` form the authoring
guides teach.

`isRecordPayload` now excludes `Value` — the truthful definition, since a
`Value` is a BUILT value and never a payload awaiting construction — which fixes
every site at once. `ObjType`'s own field-map probe routes through the same
predicate.

### `fn.create()` produced a value `fn.valid()` rejects

```ts
r.fn({args: r.obj({x: {type: r.num()}})}).create()   // null
                                        .valid(null) // false
```

The one type whose own constructor produced a value its own predicate refused —
the `map.create()` shape the create/parse sweep exists to catch. It propagated:
`obj{m: fn}.valid(obj.create())` was `false`, and `list<fn>.parse([fn.create()])`
threw **`list.parse: length constraints violated`** for a one-element list with
no bounds declared anywhere.

`fn` sat in the sweep's `noDerivableWitness` bucket on the reasoning that "a fn
value is a JS function / string ref / Expr; there is nothing to synthesize". Two
of those three are indeed underivable — **the third is not, and the declaration
names it.** `fn.create()` is now `{kind:'new', type: <returns>}`, a body that
constructs the declared return type's own zero value: `valid`, runnable, and
deliberately valueless so a fn returning a fn cannot spiral into recursive
`create()` calls. A fn with no declared return gets a `void` body. `fn` moved to
`inhabitable` in the sweep, along with an obj holding a fn field and a
`list<fn>`.

`FnType.parse` is unchanged and still returns `Value(this, null)` for an input
it cannot read (`parse(42)`). That half of the open `parse`/`valid` asymmetry is
a separate ask and is not closed here.

### One mistake now reports ONE problem (**0.4.1 regression**)

`typeOf` returns `any` for everything it cannot infer, and `validateNewValue`
compared that against the slot's declared type — so an unresolvable variable
produced `var.unknown` **and** "this slot is declared `text` but the expression
here produces `any`", the second pointing at the slot instead of at the name the
author got wrong. `any` as a RESULT means "not known", never "known to be
wrong", and is now suppressed. `any` as the declared SLOT type is unrelated and
still accepts everything.

### Two findings reported, not fixed

Both measured, both with the root cause named, so neither has to be
re-discovered:

- **`registry.parse(ext.toJSON())` does not round-trip an Extension**, and a
  slot declared with the result refuses the original with the baffling
  *"declared `HttpParam` but the value carries `HttpParam`"*. Root cause is the
  `extends` fold in `Registry.parseInner`, which re-attributes an Extension's
  LOCAL props to the base — turning SURFACE into SHAPE, so a method comes back
  as a required field and `back.valid(back.parse(row).raw)` is `false`.
  **0.4.1 removed the fold's original justification** (it existed because
  `Extension.parse` never consulted the local; it does now), and the comment at
  the site said so and was stale — corrected. **Not removed, and the blocker is
  specific:** `Extension.compatible` compares BASES only, so moving props to the
  local gives every Extension over `obj` the same empty base and
  `HttpParam.compatible(HttpHeader)` becomes `true`. Compatibility is what every
  declared-return and claim check rests on. Teach `compatible` about stored
  local props first; doing it in the other order silently widens everything.

- **"`validateWalk` does not walk a slot whose declared type is a named
  Extension"** — **could not be reproduced**, across eight shapes including the
  exact `new HttpRequest{headers: [new HttpHeader{…}]}` form, a named type
  extending a NAMED base, a named type carrying a method in local props, a list
  element with and without an inner `new`, and a name bound in a `registry.scope`
  OVERLAY rather than registered. All eight report. One row in the original
  table is explained: a `template` whose placeholder is unresolvable reports
  `template.placeholder.unresolved` rather than `var.unknown` — a different,
  more specific code, not silence. A reproduction against `0.4.2` is welcome.

### Tests

99 files / 1199 tests, up from 98 / 1154. New `fn-slot-expr-value.test.ts` (25
tests; **19 of them fail against 0.4.1**, verified by running the file against
the stashed tree — the six that pass are the deliberate "must not change"
assertions). `new-payload-walk.test.ts` grew the `default`-through-a-nested-`new`
matrix and the single-problem assertions; `fn.test.ts` grew the `create()`
witness and every failure it propagated into.

## 0.4.1

**Five asks from the consuming product, and they turned out to be ONE defect wearing five
faces.** A `Value` is a `(Type, raw)` pair where every nested slot is itself a `Value` carrying
its own concrete type. So wherever a value meets a **declaring context** — a container's element
type, an Extension's local props, a specialized generic's binding, a `new` payload slot — there
are TWO type opinions present. gin kept exactly one of them and silently discarded the other,
and **which one it kept varied by seam**:

| Seam | Kept | Discarded | Symptom |
|---|---|---|---|
| `Extension.parse` | the Type | the raw | `W.parse({id:'i'}).raw` was `{}` while `toValueSchema()` REQUIRED `id` |
| the path walk over a specialization | the declared Type | the raw's per-slot Types | `res.data.USD` ⇒ `no prop 'USD' on type 'alias'` |
| a composite slot | the raw's own Type | the declared element type | a `num` inside a `list<text>`, and `valid()` said true |

The middle and bottom rows are **opposite errors at the same seam class** — one trusts the
declaration and refuses to look at the value, the other trusts the value and refuses to look at
the declaration. That is not two bugs that rhyme; it is one missing step, absent in both
directions. Every claim below was reproduced against `0.4.0` before anything was written, and
each reproduction is now a test.

Two corrections to the asks as filed are recorded at the end — **do not re-file them.**

### The `new` payload: one shared traversal, used by all four consumers (**P0**)

`NewExpr.evaluate` filled embedded Exprs at an obj's OWN fields, one level, and nowhere else.
`Type.newEffects` / `newComplexity` already descended composite element slots — so gin's static
analysis and its evaluator disagreed about what a `new` payload contains. Everything reaching a
list element, a map key or value, a tuple position or a **nested obj** was handed to `Type.parse`
as data:

```
new obj{a:text} <- {a: <get>}                    validate []   run OK      ← the only row that worked
new obj{a: obj{b:text}} <- {a: {b: <get>}}       validate []   run THREW
new list<text> <- [ <get> ]                      validate []   run THREW
new map<text,text> <- [ {key:<get>, value:<get>} ] validate [] run THREW
new tuple<text,text> <- [ <get>, "lit" ]         validate []   run THREW
new optional<list<text>> <- [ <get> ]            validate []   run THREW
```

Every static gate green, the run broken — which is the worst shape a defect can take for an
agent iterating against `validate`.

**And a PERMISSIVE element type made it worse, not better.** `list<any>` — or anything extending
`any` — ACCEPTED the raw `{"kind":"get",…}` node as the value. A program reading a credential
into such a param shipped the expression itself instead of what it evaluates to: a wrong value
on the wire rather than a failure. The type chosen for convenience turned a loud error into a
silent one.

Fixed by making the payload walk **one type-driven recursive traversal** —
`Type.forEachNewSlot(value, visitor)` (sync read) and `Type.newFill(value, engine, scope)` (async
map) — which `newEffects`, `newComplexity`, `validate` and `evaluate` all run on. A type that
decomposes its payload for one consumer can no longer fail to decompose it for another. Slots
evaluate **sequentially in authored order**, because a slot's Expr may carry `STATE` effects.

### `validate` now walks a `new` payload at all (**P0**)

Not "walked it and mis-scoped it" — `NewExpr.validateWalk` returned after one "missing value"
warning without touching `this.value`. So `validate(new obj{a: <get missing>})` reported
`hasErrors: false`, and the belief that an unbound name dies to gin's unknown-variable check was
simply false inside a `new`. Every read an authoring agent writes lives inside some `new`.

Now reported: an unresolvable variable anywhere in the payload (with the problem path pointing at
the slot), and a new `new.slot.type` error where a slot's Expr produces a type the slot cannot
accept —

```
new.slot.type — this slot is declared `text` but the expression here produces `num`
```

A genuine subtype is accepted; a permissive slot stays quiet, because nothing is known there to
contradict.

### A slot enforces its DECLARED type (**P0**, and it was silent)

`{kind:'new', type, value}` and a `JSONValue` envelope `{type, value}` are the same JSON shape,
so an expression written into a value slot was read as a literal of whatever type it named and
`kind` was ignored. Nothing downstream caught the result:

```ts
listText.valid(raw)                       // true   ← ListType.valid asked each cell whether it
                                          //          was valid BY ITS OWN LIGHTS
engine.validateValue(value)               // []
listText.toValueSchema().safeParse([5])   // FAILS  ← the only surface that saw it — and a
                                          //          generated schema is a PROMPT schema,
                                          //          not a validator
```

`Registry.parseValue`'s `expectedType` is now **enforced** rather than used as a fallback, and
every composite's `valid` asks the same question, through one rule: `slotAccepts(declared,
carried)`. A genuine **subtype still lands** — a `Dog` in a `list<Animal>` is what per-slot types
are FOR. An expression reaching a bare `parse` is now diagnosed instead of reinterpreted:

```
registry.parseValue: this node is an EXPRESSION (kind:'new'), not a value envelope — an Expr
only evaluates inside a program (`Engine.run`/`Engine.evaluate`); a bare `parse` takes data.
```

**Found on the way in, and fixed narrowly.** `compatible` matches on the LEFT's class and never
opens the right, so `num.compatible(<Extension over num>)` is `false` — contradicting
`Extension`'s own stated invariant that every Extension value is a valid base value. gin's own
`composite-values.test.ts` covers exactly that case (a `positive` in a `map<num, text>` key
slot), so it surfaced immediately. `slotAccepts` walks the Extension chain; the general fix
belongs in `compatible` itself and is NOT made here — it would move a relation the whole library
is written against, and it is the same family as the open `A.compatible(or<A, A>)` ask.

### An Extension's local props are DATA or SURFACE, and gin now knows which

Nothing drew the line, so every local prop was surface to `parse`/`valid`/`encode` and shape to
`toValueSchema` — three surfaces of one type disagreeing:

```ts
W.toValueSchema().safeParse({})   // FAILS: path ['id'] expected string, received undefined
W.parse({id:'i', opt:'o'}).raw    // {}                  ← every field discarded
W.valid({})                       // true                ← and the loss was blessed
Object.keys(W.props())            // [... 'id', 'opt']   ← still advertised
```

A local prop is **surface** when something else computes it — a `get` expression, or a callable
type (a method carries its body in `get`). Everything else is **stored data** the value carries:
filled by `parse`, required by `valid`, emitted by `encode`, populated by `create`/`random`, and
demanded by `toValueSchema`. One predicate, consulted by all six, so they cannot drift apart
again. The converse case is fixed by the same line: a type whose methods rode local props had a
value schema demanding every method on every value, which no caller can supply — the reason a
`Resource` handle had to use `augment` instead.

Only over a record-shaped base; an `Extension` over `text` has nowhere to put a field and does
not try. The composition the product settled on by measurement — data on the base, methods in
local props — is unchanged.

### A path read resolves a specialization, and falls back to the value's own types

Everything about `specialize` worked except the one thing it exists for. `props()['data'].type`
is still `AliasType('T')` on a bound instance; the binding rides a `LocalScope` that
`valid`/`parse`/`encode` all route through, and the path walk had nowhere to receive it:

```ts
bound.toCode()                                  // 'HttpResponse<obj{USD: num, EUR: num}>'  ok
e.typeOf({get: res.data}, {res: bound})         // 'T'   ← unresolved AliasType             BROKEN
e.validate({get: res.data.USD}, {res: bound})   // ["no prop 'USD' on type 'alias'"]
```

`Path.walk` / `typeOf` / `validateWalk` now resolve a prop declared as a type PARAMETER through
the receiver's own bindings. Only an alias is resolved — `simplify` on anything else is a
canonicalizer, and running every prop read through it would change what the walk reports about
types that were never in question. An unspecialized generic still reads as its placeholder: the
walk reads bindings, it does not guess.

**And at run time the walk has a second source.** A composite's raw holds a `Value` per slot,
each with its own concrete type, and the walk consulted only `dv.type` — answering a question
about a value without looking at it. When the declared type has no such prop, the walk now
consults the value's own slot before reporting `no prop`. The declaration always gets first
refusal.

### Four value wire forms, at three very different costs

There used to be exactly two ways to hold a typed value — the live `Value`, or the full
envelope — and **no third, envelope-free, type-preserving form**. `Value.encode()` drops only the
OUTER layer, so a `list<num>` still encoded as `[{type,value}]`, and nothing could be added from
outside because the composite/leaf split lives on `Type.encode`. Consumers that had to hand a
bare value across a boundary reimplemented gin's own walk.

And the envelope's cost was never the cost of carrying a type: a registered named type's
`toJSON()` inlines its **whole definition at every element**. gin already draws the
reference-vs-definition distinction on the TYPE side (`register` inlines, `scope` references) —
it just never applied it to the value envelope.

| Call | Nested envelopes | Types | Cost¹ | Recovers a per-element subtype |
|---|---|---|---|---|
| `value.encodeLogical()` | none | none | **1.00x** | no — re-parse against the declared type |
| `value.toJSONLogical()` | none | one, at the top, by name | **1.00x** | no — demoted to the declared type |
| `value.toJSONRefs()` | every slot | by name | 4.1x | **yes** |
| `value.toJSON()` *(default, unchanged)* | every slot | full definition | 6.9x | yes |

¹ `list<project>`, 1000 rows, four scalar fields each, against the logical JSON. Pinned in
`value-wire-forms.test.ts` so the numbers cannot rot. Carrying the type now costs a flat ~70
bytes rather than a multiple of the payload.

All four read back through `registry.parseValue`. `typeRefs:'name'` needs the consumer to share
the registry (an unregistered name parses to an unbound alias, which is universal), which is why
it is opt-in and why `toJSON()`'s default is untouched. Internally there is now ONE recursive
serializer — `Type.encodeAs(raw, opts, scope?)` — and every composite's `encode` delegates to it,
so a type cannot serialize one way for the default form and another way for a logical one.

### A closed set declared on a PROP is respelled, and a numeric one keeps its labels

`{type:{name:'text'}, values:['todo','done']}` on a prop is the same mistake as
`{name:'text', options:{values:[…]}}`, one level down — measured twice in a live product
database, both times on a status column. The message named the valid keys and stopped; it now
names the construct, with the author's own members respelled through gin's own `toJSON`:

```
gin.parse: prop 'status' has unknown key 'values' — a closed set of constants is the prop's
TYPE in gin, not a key beside it: {"type":{"name":"enum","generic":{"V":{"name":"text"}},…}}
```

And the respelling **keeps the author's LABELS for a numeric set**. gin built the suggestion from
the members' VALUES, so `{Low: 1, High: 9}` came back as `{"1":1,"9":9}` — the author wrote
names, the correction silently deleted them, and a model that pasted it back lost them from the
column's value set. Text sets were byte-perfect (label and value coincide there), which is why it
survived. Only the bare-ARRAY spelling still synthesizes labels.

### Two asks CORRECTED — already closed, do not re-file

Both were filed from product-side observation and re-measured here against this source:

- **"the parser silently ignores unknown keys; a mis-keyed generic becomes `list<any>` and passes
  every claim check"** — closed. `{name:'list', generic:{item:…}}` and
  `{name:'list', options:{item:…}}` are both refused with an actionable message, and `0.4.0`
  extended the refusal to the nested def shapes and path steps.
- **"three printer defects: a dead `indent` option, depth-unaware `joinAuto`, `obj` never
  wrapping"** — closed. `CodeOptions.indent` is resolved in one place (`indentOf`) and honoured
  by `toCode`, `toCodeDefinition` and every nested wrap; `joinAuto` indents already-multi-line
  items so nesting composes; `obj` wraps on width, item length or an already-wrapped child.

### Exports added

`Value.encodeLogical`, `Value.toJSONLogical`, `Value.toJSONRefs`, `Value.toJSON(opts?)`;
`Type.encodeAs`, `Type.toJSONRef`, `Type.forEachNewSlot`, `Type.newFill`, `Type.validateNewValue`;
`NewSlotVisitor`, `EncodeOptions`, `slotAccepts`, `encodeSlot`, `embeddedExpr`,
`isRecordPayload`, `ENVELOPE_ENCODE`; `PROP_DEF_HINTS`, `CALL_DEF_HINTS`, `DefKeyHint`. The
`json-type` module is re-exported at last — `JSONValue`, `JSONOf`, `RuntimeOf` — so a consumer
can name the type `Value.toJSON()` returns instead of re-deriving it.

### Compatibility

No wire format changed and no default output moved: `toJSON()` / `encode()` are byte-identical
(pinned per composite in `value-wire-forms.test.ts`). What changed is that some things gin used
to ACCEPT are now refused — a value whose carried type the declared slot does not accept, and an
`ExprDef` handed to a bare `parse`. In every case measured, what breaks is a value that was
already wrong and silently meant something else. `Extension.valid` now requires an Extension's
stored local props, which is the point of the fix; a type composing data on the base and methods
in local props is unaffected.

### Tests

98 files / 1153 tests, up from 93 / 1043. New: `new-payload-walk.test.ts` (the seven payload
shapes, the permissive-slot swallow, the validate blind spot, sequential ordering),
`slot-type-reconciliation.test.ts` (the reconciliation, subtype preservation, the Expr-vs-envelope
diagnosis), `extension-stored-props.test.ts` (data vs surface across all six surfaces),
`generic-envelope-path.test.ts` (specialization through the walk, and the runtime fallback),
`value-wire-forms.test.ts` (the four forms, the measured costs, and a per-composite pin that the
default output is unchanged). `wire-strict-keys.test.ts` grew the prop-`values` respelling and the
numeric-label case.

`gaps-parallel.test.ts`'s empirical-concurrency tests are wall-clock sensitive and flake under
load on some machines; they fail identically on the unmodified `0.4.0` tree (measured, 3/3 runs)
and are unrelated to anything here.

## 0.4.0

Four items raised by the consuming product against `0.3.13`, each re-measured against this
source before anything was written. Two are additive API (**G-new-1**, **G-new-2**); one is a
new opt-in on an existing method (**G-new-3**); one **REFUSES DEFS THAT USED TO PARSE**
(**G-new-4**) and is why this is a minor rather than a patch. The breaking half is the same
class of change `0.3.11` made for `TypeDef` keys, one level down — and it found a live
mis-declaration in gin's own rendering fixture on the way in.

### G-new-1 — the scope OVERLAY is public: `registry.scope()`, `LocalScope`, `TypeScope`

`Registry.parseInner`'s bare-name arm has always had two behaviours, and the difference is a
data-corruption story rather than a nuance:

```ts
if (s.localLookup(def.name) !== undefined) return new AliasType(scope, { name: def.name });
//                                          ↑ OVERLAY: resolves, re-serializes BY NAME
if (this.namedTypes.has(def.name)) return this.namedTypes.get(def.name);
//                                        ↑ REGISTERED: the instance, whose toJSON() INLINES
```

gin HAD the overlay (`LocalScope` over a `TypeScope` parent chain) and did not export it — so a
caller who wanted "resolve this name for this session without claiming it globally" had only
`register`, whose instance re-serializes its whole definition inline where the reference used to
be. Measured in the consuming product: a stored user type's `timestamp` field came back out of an
unrelated read-modify-write carrying an unrelated package's `time` definition — wrong props, wrong
docs, no error at any layer — because a boot had `register`ed that name into the shared registry.
Nothing had to be installed and nothing had to be used; a boot was enough.

```ts
const session = r.scope({ time: timeType });   // this session only
session.parse({ name: 'time' }).props();       // resolves — props, methods, all of it
session.parse({ name: 'time' }).toJSON();      // => { name: 'time' }   a reference stays a reference
r.lookup('time');                              // => undefined — the registry is untouched
```

- `Registry.scope(bindings?)` → `LocalScope`, an overlay above the registry.
- `LocalScope` and the `TypeScope` interface are exported. Layer with
  `new LocalScope(scope, {…})` (inner wins), extend with `.bind(name, type)` in dependency order.
- `TypeScope` gained no member, deliberately: a structural implementer of the five-member
  interface keeps compiling.

Nothing about `register` changed. It remains right for a type the registry OWNS; the overlay is
for a name that is true for one session, execution or request.

### G-new-2 — `toValueSchema` takes a scope, like every other value-side op

`valid`, `parse`, `compatible` and `props` all take a trailing `TypeScope`; `toValueSchema(opts?)`
took none. So a signature naming a type its schema-building registry does not hold resolved to an
unbound `AliasType`, whose value schema is `z.any()` — the derived gate accepted every value, and
there was no parameter with which to fix it at the call site.

```ts
const session = registry.scope({ Deployment: deploymentType });
fnType.call()!.args.toValueSchema({ scope: session });   // enforced, nested slots included
```

`ValueSchemaOptions.scope` rides the options bag rather than a positional parameter because a
value schema recurses through slots that already thread `opts` verbatim — so every nested list
element, obj field and map value inherits it, where a positional argument would have to be
re-threaded by each composite and silently dropped by any that forgot. `toNewSchema` reads it too
(it extends the same bag), and the base `toNewSchema` now resolves its `init` through it.

### G-new-3 — `toValueSchema({ unknownKeys: 'refuse' })`, opt-in

Measured on `0.3.13`: `obj{type: text, charThreshold: num}.toValueSchema().safeParse({type:'graph',
charThreshold:5000, bogus:1})` succeeded with `bogus` silently gone. A REQUIRED knob is safe (it
fails as missing); a mis-spelt OPTIONAL one disappears without a word, is stored, and does nothing.

`'refuse'` reaches every nested object, an `Extension`'s local props, and a map's `{key, value}`
entry envelope; `interface`, which passes width through by default, refuses under it too. The issue
is zod's `unrecognized_keys`, so it names the key and its path.

**Opt-in, not the default — and the ask was filed asking for the opposite, so here is the
measurement that changed it.** gin's value semantics are width-subtyped at all three surfaces that
exist today:

```ts
narrow.compatible(wide)                                // true  — a wider obj IS a value of it
narrow.valid({ a: Value(num,1), zz: 9 })               // true  — valid reads the declared fields
Object.keys(narrow.parse({ a: 1, zz: 9 }).raw)         // ['a'] — parse copies them and drops the rest
```

Strict-by-default would make the generated schema the ONE surface in the library that rejects a
value gin's own type system calls a value of that type. Whether an extra key is legitimate width or
a typo depends on the BOUNDARY — an authored settings bag versus a wider row flowing through a
narrower view — and only the caller knows which. That is the opposite of the WIRE side, where
`registry.parse` refuses with no opt-out because a def is gin's own format and an ignored key there
is data loss.

### G-new-4 — the refusal reaches the NESTED def shapes, and path steps (**breaking**)

`0.3.11` stopped at the `TypeDef`. The identical mistake one level down kept its identical silent
fate, in shapes an LLM writes constantly:

```ts
{ name: 'fn', call: { args: {…}, retruns: { name: 'num' } } }   // was: a fn with NO return type
{ name: 'obj', props: { a: { typ: { name: 'num' } } } }         // was: a prop with no type
```

Now checked against their own key lists, with the same `did you mean` correction: `PropDef`
(`docs`, `type`, `get`, `default`, `set`), `GetSetDef` (`docs`, `key`, `value`, `get`, `set`,
`loop`, `loopDynamic`), `CallDef` (`docs`, `types`, `args`, `returns`, `throws`, `get`, `set`),
init (`docs`, `args`, `run`). Each list carries the same `AssertCovered` compile-time proof against
its interface that `TYPE_DEF_KEYS` does, so adding a field and forgetting the list is a build error
rather than a false refusal.

A **PATH STEP must name exactly one form.** `PathStepDef` is a union — `{prop}` |
`{args, generic?, catch?}` | `{key}` — and `PathStep.from` took the first form it recognized and
dropped the rest. Measured on the consuming product's acceptance lane, 2026-08-10: the fused
spelling accounted for **30 of 33 refusals in one turn**, because it parsed as a bare prop read and
was then diagnosed as `method 'announce' needs arguments` — about the arguments supplied in that
very step, so the model rewrote the one thing that was right until its budget ran out.

```
{ "prop": "announce", "args": { "note": … } }
→ gin.parse: path step names 2 forms ('prop' and 'args') —
  each is its own step: [{"prop":"announce"}, {"args":{…}}]
```

A step selecting no form at all now names the selector it probably meant (`{arg:…}` → ``did you
mean `args`?``) instead of the unactionable `unknown step shape`. The LLM-facing schema description
for a `get`/`set` path teaches the split spelling up front.

**Found on the way in, and fixed rather than tolerated:** gin's own `code-render-demo` fixture
declared a generic lambda's type parameter as `call.generic`. `Call.from` ignored it entirely and
the fixture passed anyway — because the unbound `{name:'T'}` left in the signature is a universal
alias that matches anything. So the refusal for a `generic` on a `CallDef` names the construct:
*a fn declares its type parameters on the TYPE, not the call*, with the correct def spelt out.

**Who this breaks.** Anyone whose stored defs carry a key in one of those nested shapes that gin
never read, or a fused path step. In every case measured, what breaks is a def that was already
wrong and silently meant something else. Only AUTHORED shapes are checked — every `from(...)` also
accepts the in-memory instance it produced (`Prop`, `GetSet`, `Call`, `Init`), and those carry
gin's own fields by construction, so nothing pays a key scan per path-walk to police shapes gin
itself built.

### Exports added

`Registry.scope`; `LocalScope`, `TypeScope`; `ValueSchemaOptions.scope`,
`ValueSchemaOptions.unknownKeys`; `PROP_DEF_KEYS`, `GET_SET_DEF_KEYS`, `CALL_DEF_KEYS`,
`INIT_DEF_KEYS`, `checkDefKeys`, `checkPathStep`.

### Tests

93 files / 1043 tests, up from 91 / 1010. New: `scope-overlay.test.ts` (the overlay, the
`register` contrast it exists to prevent, and the scope reaching a value schema through three
composites) and `value-unknown-keys.test.ts` (the measured strip, the refusal, and the three
width-subtyping surfaces that argue for opt-in). `wire-strict-keys.test.ts` grew the nested-shape
and path-step halves, including a maximal legitimate def with every nested key populated at once.
