import Handlebars from "handlebars";
import { LENIENT, mergeErrorFormats, SchemaParseError, type Bound, type Encoder, type ErrorFormatInput } from '@aeye/schema';

import { ALL_CLAIMS, claimsConflict, NO_CLAIMS, ToolClaims } from './claims.js';
import { accumulateReasoning, accumulateUsage, extractJSONObject, Fn, getChunksFromResponse, getInputTokens, getModel, getOutputTokens, getTotalTokens, resolve, Resolved, resolveFn, yieldAll } from "./common.js";
import { AnyTool, forcesTool, Tool, ToolCompatible, ToolInterrupt, PromptSuspend } from "./tool.js";
import { Citation, Component, Context, Events, Executor, FinishReason, GeneratedAudio, GeneratedImage, LengthReason, Message, Moderation, Names, OptionalParams, Reasoning, Request, RequiredKeys, ResponseFormat, SchemaDelivery, SchemaFallback, SchemaTarget, Streamer, ToolCall, ToolDefinition, Tuple, Usage } from "./types.js";
import { isTextOutput, planRequest, renderTemplate, requestPlan, schemaSource, trackedEncoder, type OutputSchema, type RequestPlan, type TemplateTrack } from "./schema.js";
import { OutputValidationError, PromptError, ReviewRejectedError, SchemaRejectedError, ToolExecutionError, ToolFailure, ToolInputError } from "./errors.js";
import { SCHEMA_FALLBACKS, structuredOutput } from "./delivery.js";

/** Default cap (chars) for validation error messages surfaced back to the
 *  LLM. Read by `Prompt.truncateValidationError`; subclasses may override
 *  the method to ignore this. Anything past `max` is replaced with a
 *  `… (N more characters)` marker. */
const DEFAULT_VALIDATION_ERROR_MAX_LENGTH = 4096;

/**
 * The user message a prompt adds when it runs without a conversation.
 * Override it with `userTurn` on the prompt or the context.
 */
export const DEFAULT_USER_TURN = 'Begin.';

/**
 * The user message that asks for the rest of an answer cut off at the output
 * token limit (`continueRetries`).
 */
export const CONTINUE_TURN = 'Your reply was cut off at the length limit. Continue exactly where you stopped: repeat nothing and add no introduction.';

/** Whether text is complete JSON. */
function isJSON(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Represents a tool that can be selected by the retool function.
 * Can be either a tool name (string) to select from predefined tools,
 * or a full tool object for dynamic tools.
 */
export type RetoolEntry<TContext, TMetadata> = string | ToolCompatible<TContext, TMetadata>;

/**
 * The return type for the retool function.
 * Can return an array of tool names and/or tool objects, or false to indicate incompatibility.
 */
export type RetoolResult<TContext, TMetadata, TTools extends Tuple<ToolCompatible<TContext, TMetadata>>> = 
  | (Names<TTools> | ToolCompatible<TContext, TMetadata>)[]
  | false;

/**
 * Input provided to the prompt reconfiguration function.
 * 
 * This allows the prompt to adjust its configuration based on runtime statistics.
 */
export interface PromptReconfigInput {
  // The current iteration in the prompt execution loop
  iteration: number;
  // The number of iterations that will be attempted before stopping taking into account all retry types
  maxIterations: number;
  // Total argument parsing & validation errors on tools so far
  toolParseErrors: number;
  // Total tool call errors so far
  toolCallErrors: number;
  // Names of tools called so far
  tools: string[];
  // Total successful tool calls so far
  toolSuccesses: number;
  // Remaining retries for tool calls
  toolRetries: number;
  // Remaining retries for valid structured output generation
  outputRetries: number;
  // Remaining retries for forgetting context
  forgetRetries: number;
}

/**
 * Reconfiguration options for a prompt during execution.
 */
export interface PromptReconfig {
  // The config to use for the next iteration
  config?: Partial<Request>;
  // Overrides the iterations left
  maxIterations?: number;
  // Overrides the number of tool call retries
  toolRetries?: number;
  // Overrides the number of output retries
  outputRetries?: number;
  // Overrides the number of forget retries
  forgetRetries?: number;
}

/**
 * A review's verdict on a prompt's output: it passes, or the model gets the
 * feedback and another round.
 */
export type PromptReview = { pass: true } | { feedback: string };

/**
 * What a prompt's `review` sees besides the output.
 */
export interface PromptReviewContext<TContext, TMetadata, TInput> {
  // The prompt's input.
  input: TInput;
  // The request so far; `request.messages` ends with the reviewed answer.
  request: Request;
  // The prompt's context, for running a reviewer prompt.
  ctx: Context<TContext, TMetadata>;
  // Which review this is, from 1.
  attempt: number;
}

/**
 * What a prompt's `resolveTool` gets besides the tool's name and the context.
 */
export interface ToolResolveInfo {
  // The name as the model wrote it. Usually `name`; differs when the request
  // plan maps the written name back to another (a renamed duplicate).
  called: string;
  // The dispatcher the call went through (`run_tool`, when the request had
  // more tools than the provider takes), if it did.
  via?: string;
  // The model's call that named the tool (its `id`, and its raw arguments
  // as far as they had streamed in).
  call: ToolCall;
  // The request the call answered.
  request: Request;
  // The prompt's abort signal (`ctx.signal`).
  signal?: AbortSignal;
}

/**
 * What a prompt's `resolveTool` returns for a tool it found: the tool
 * itself, or the tool with a `keep` choice. `keep` (default `true`) adds the
 * tool to the tools sent on the run's later requests, so the model sees its
 * schema from then on; `false` leaves the request as it was (a request
 * whose tools change misses a provider's prompt cache once), and the tool
 * still answers further calls by that name in this run.
 */
export type ToolResolution<TContext, TMetadata> =
  | ToolCompatible<TContext, TMetadata>
  | { tool: ToolCompatible<TContext, TMetadata>; keep?: boolean };

/**
 * The event of a `resolveTool` lookup, one per distinct name per run:
 * `resolved` (the tool, and whether it's kept), `missing` (the resolver
 * returned nothing; the call is answered "Tool not found" as without a
 * resolver) or `failed` (the resolver threw; treated like `missing`).
 */
export type ToolResolveEvent =
  | { type: 'toolResolve', status: 'resolved', name: string, called: string, via?: string, toolCallId: string, tool: AnyTool, keep: boolean, request: Request }
  | { type: 'toolResolve', status: 'missing', name: string, called: string, via?: string, toolCallId: string, request: Request }
  | { type: 'toolResolve', status: 'failed', name: string, called: string, via?: string, toolCallId: string, error: unknown, request: Request };

/**
 * Input structure for defining a prompt.
 * 
 * @template TContext - The context type needed for the prompt's operation.
 * @template TMetadata - The metadata type needed during execution/streaming.
 * @template TName - The name of the prompt, typed for inference in parent components.
 * @template TInput - The input type for the prompt.
 * @template TOutput - The output type for the prompt.
 * @template TTools - The tools available to the prompt.
 */
export interface PromptInput<
  TContext = {},
  TMetadata = {},
  TName extends string = string,
  TInput extends object = {},
  TOutput extends object | string = string,
  TTools extends Tuple<ToolCompatible<TContext, TMetadata>> = []
> {
  // The name of the prompt.
  name: TName;
  // A brief description of the prompt (not used directly).
  description: string;
  // A string defining the prompt content in Handlebars format.
  content: string;
  /**
   * An object or function/promise that returns an object for the variables
   * that are injected into the prompt content. `encode` writes a value of
   * the output the way this model writes it (`encode(example)`); the
   * content can also say `{{encode value}}` and `{{schema}}`.
   */
  input?: Fn<Record<string, any>, [TInput | undefined, Context<TContext, TMetadata>, Encoder<TOutput>]>;
  /**
   * The output: one static `a` schema, or a bundle whose dynamic step takes
   * `(ctx, input)`, bound per call. Without one the output is the model's
   * text; `a.string()` (with checks, e.g. `.min(5)`) is the text too,
   * checked. `TOutput` is inferred from it. Use `applicable` for a prompt
   * that doesn't apply in some contexts. Mapping the answer into what the
   * prompt returns is a codec on the schema (`a.codec`), checks are
   * `.refine`.
   */
  schema?: OutputSchema<TOutput, Context<TContext, TMetadata>, TInput>;
  /**
   * How an answer that doesn't fit `schema` is told to the model: a detail
   * level (`'summary'` · `'list'` · `'markers'` · `'full'`, the default) or
   * the full options (see `ToolInput.errorFormat`). Wins over
   * `ctx.errorFormat`.
   */
  errorFormat?: ErrorFormatInput;
  /**
   * Strict-mode policy for the output schema. Tri-state, with `1`
   * (best-effort preference) as the default when omitted:
   *
   * - `true` — REQUIRE strict structured output. Selection filters out
   *   models without the matching strict-output family.
   * - `false` — FORCE lenient. Output emitted as standard JSON, no `strict`
   *   flag on the wire.
   * - `number > 0` (default `1`) — PREFER strict, tolerate fallback. The
   *   number is the priority when the request can't give every schema what
   *   it asks for (e.g. Anthropic's 24 optional parameters per request).
   *
   * The legacy default of `true` was changed to `1` in v2 to keep
   * "it just works" against unknown/unannotated models.
   */
  strict?: boolean | number;
  /**
   * Schema-delivery policy for the output schema. Tri-state, default `'auto'`:
   *
   * - `'auto'` — send the schema as structured output (`response_format`) when
   *   the selected model's dialect can express it; otherwise transparently DROP
   *   the wire schema and deliver it as prompt TEXT. The answer is decoded
   *   and validated by the same schema either way. Rescues providers
   *   (e.g. Gemini) whose structured output 400s on unions/`$ref`. Under `'auto'`
   *   a RUNTIME fallback also fires (see `runtimeSchemaFallback`): if the model
   *   accepts the wire schema but replies with empty/unparseable content, or the
   *   request itself fails (e.g. a provider `400` on a too-complex schema), the
   *   prompt retries once with prompt-text delivery.
   * - `'structured'` — always send structured output, even for dialects that
   *   can't express the schema (pre-fallback behavior).
   * - `'json'` — DROP the wire schema, deliver it as prompt text, and ask for
   *   JSON mode.
   * - `'prompt'` — always DROP the wire schema and deliver it as prompt text.
   *
   * Only affects prompts with a structured (non-string) `schema`. When a
   * provider rejects a schema (`SchemaRejectedError`) the prompt steps down
   * `schemaFallbacks` from here.
   */
  schemaDelivery?: SchemaDelivery;
  /**
   * The steps taken, in order, when a provider rejects a schema with a
   * `SchemaRejectedError`. Each rejection takes the first step that applies
   * to the rejected schema and sends the request again; the request keeps
   * the step for the rest of the run, so later iterations don't fail first.
   * Each step is taken at most once per schema, and the error is thrown when
   * none applies. Defaults to the context's, then `SCHEMA_FALLBACKS`: output
   * strict → non-strict → JSON mode → text, and tools strict → non-strict.
   * Disabled by `runtimeSchemaFallback: false`.
   */
  schemaFallbacks?: readonly SchemaFallback[];
  /**
   * The user message added when the prompt runs without a conversation, as
   * providers need a user turn; the prompt stays the system message. Defaults
   * to the context's, then `DEFAULT_USER_TURN`.
   */
  userTurn?: string;
  /**
   * Enables the RUNTIME schema-delivery fallback under `schemaDelivery: 'auto'`.
   * Default `true`. The static (pre-flight) part of `'auto'` — dropping a schema
   * the dialect can't express — always runs; this governs the two POST-request
   * recoveries that can only be detected at runtime:
   *
   * - the model accepts the wire schema but returns EMPTY/unparseable content, or
   * - the request FAILS (throws — e.g. a provider `400` that accepts a simple
   *   `json_schema` but rejects our complex recursive one).
   *
   * In either case the prompt promotes delivery to prompt-text and retries once
   * (consuming one `outputRetries`). Set `false` to disable both — the empty
   * response becomes an ordinary parse-retry and a request error propagates.
   * No effect unless `schemaDelivery` resolves to `'auto'`.
   */
  runtimeSchemaFallback?: boolean;
  // A configuration object or function/promise that returns a configuration object for the AI request.
  config?: Fn<Partial<Request> | false, [TInput | undefined, Context<TContext, TMetadata>]>;
  // After an iteration, a function that can reconfigure the prompt based on runtime statistics.
  reconfig?: (stats: PromptReconfigInput, ctx: Context<TContext, TMetadata>) => PromptReconfig | Promise<PromptReconfig>;
  // An array of tools available to the prompt.
  tools?: TTools;
  // When the tools should execute (defaults to immediate).
  // - sequential: wait for each tool to finish before continuing
  // - parallel: start all tools at once and wait for all to finish
  // - immediate: start tools as soon as they are available
  // Under parallel and immediate, a call whose `parallelClaims` conflict with
  // an earlier call in the same batch waits for that call to finish first
  // (see ToolInput.parallelClaims).
  toolExecution?: 'sequential' | 'parallel' | 'immediate';
  // Number of attempts to retry tool calls upon failure. Defaults to 2. */
  toolRetries?: number;
  // Maximum number of characters of any validation error message
  // (tool-arg parse, output schema parse, output validate, JSON parse)
  // surfaced back to the LLM as a corrective user message. Schema errors
  // are already capped by their errorFormat (maxChars); a validate hook's
  // or a JSON error can still run long.
  // Truncation appends a `… (N more characters)` marker. Default 4096.
  validationErrorMaxLength?: number;
  // Number of attempts to get the output in the right format and to pass validation. Defaults to what's on the context, which defaults to 2.
  outputRetries?: number;
  // Number of attempts that will be made to forget context messages of the past in order to complete the request. Defaults to what's on the context, which defaults to 1.
  forgetRetries?: number;
  // How many times a text answer cut off at the output token limit is continued from where it stopped (the parts are joined into the output). Defaults to what's on the context, which defaults to 0: the cut-off text is the output, after a `textTruncated` event. A structured answer isn't continued: it's asked for again, shorter (outputRetries).
  continueRetries?: number;
  // Only use tools for this request, don't generate text responses
  toolsOnly?: boolean;
  // Maximum number of tool call iterations allowed. Defaults to 3.
  toolIterations?: number;
  // Maximum tool calls allowed. We can't enforce this exact number unless toolsOneAtATime=true, but we will stop sending tools if we have tool successes >= this number
  toolsMax?: number;
  /**
   * Guarantee every `toolCalls[i]` on an emitted assistant message has a
   * matching `role: 'tool'` reply in `request.messages` before the loop
   * returns — even when execution was aborted via the signal or
   * short-circuited by a `ToolInterrupt`. Without this guarantee, the
   * next round-trip fails (OpenAI / Anthropic both reject unpaired
   * `tool_calls`).
   *
   * The synthetic reply carries a short marker (`[interrupted]`,
   * `[aborted: …]`, `[error: …]`) so the model can see WHY the tool
   * didn't run and the caller can detect the synthesized state via the
   * message content if they need to re-issue.
   *
   * `PromptSuspend` is NEVER auto-paired — suspend/resume relies on
   * the missing result slot to know which tool to resume. Suspended
   * tools still skip result emission regardless of this flag.
   *
   * Note: abort-aware dispatch (the `if (signal.aborted) break;` at
   * the top of the sequential / parallel / immediate dispatch loops)
   * runs unconditionally so Ctrl+C unwinds quickly regardless of this
   * flag. Only the synthesis pass that fills in placeholder replies
   * is gated.
   *
   * Default: `true`.
   */
  toolsComplete?: boolean;
  // A function/promise that returns an array of tool names and/or tool objects to use, or false to indicate the prompt is not compatible with the context.
  // Tool names (strings) select from the predefined tools array, while tool objects allow for dynamic tools.
  retool?: Fn<RetoolResult<TContext, TMetadata, TTools>, [TInput | undefined, Context<TContext, TMetadata>]>;
  // If true, the prompt is re-resolved at the end of each iteration, allowing input, content, config, schema, and tools to change dynamically. If resolve returns undefined, iteration ends.
  dynamic?: boolean;
  // Metadata about the prompt to be passed during execution/streaming. Typically contains which model, or requirements, etc.
  metadata?: TMetadata;
  // A function/promise that returns metadata about the prompt to be passed during execution/streaming.
  metadataFn?: (input: TInput, ctx: Context<TContext, TMetadata>) => TMetadata | Promise<TMetadata>;
  // If messages on the context should be excluded when rendering the prompt.
  excludeMessages?: boolean;
  /**
   * Optional per-prompt transformer that intercepts each tool's result
   * BEFORE it's handed to the model. The RETURN VALUE is what the model
   * sees for that tool's `role: 'tool'` message (serialized exactly like
   * an untransformed result — a string is used verbatim, anything else is
   * `JSON.stringify`-d). To pass a result through unchanged, return
   * `event.result`.
   *
   * The `event` is a discriminated union over this prompt's `TTools`:
   * narrowing on `event.tool` types BOTH `event.result` and `event.args`
   * for that specific tool; the default branch is the catch-all.
   *
   * MODEL-FACING ONLY: the raw result is still what `get('tools')`,
   * `streamTools`, and the `toolOutput` event's `result` field report.
   * The presented (possibly transformed) value is additionally exposed on
   * the `toolOutput` event as `toModel`.
   *
   * v1 SCOPE — success results only. Errored / suspended / interrupted /
   * synthetic (`toolsComplete`) tool slots BYPASS this handler and keep
   * their existing content path. A handler that THROWS is treated as a
   * tool error for that slot (the model sees the error content), so the
   * `tool_call` ↔ `role: 'tool'` pairing guarantee still holds.
   */
  onToolResult?: (event: ToolResultEvent<TContext, TMetadata, TTools>) => unknown | Promise<unknown>;
  /**
   * Optional per-prompt interceptor invoked for EVERY tool call the model
   * makes, BEFORE the tool's own handler runs. Lets a caller observe, veto,
   * mock, cache, or gate a tool call without touching the tool definitions.
   *
   * Return semantics:
   * - A RESULT VALUE short-circuits: the returned value is used AS this tool
   *   call's result (fed back to the model as the `role: 'tool'` output,
   *   serialized exactly like a real result — strings verbatim, everything
   *   else `JSON.stringify`-d) and the tool's own handler is NOT run. The
   *   value flows through the same success path a real result would, so
   *   `onToolResult` (if present) still transforms it and the `toolOutput`
   *   event fires normally.
   * - `false` (or `undefined`) means "NOT intercepted": the library proceeds
   *   to run the tool's actual handler as usual. (Because `false`/`undefined`
   *   are the pass-through sentinels, they can't be injected AS a result —
   *   return e.g. an object/string to short-circuit.)
   *
   * A THROW is NOT swallowed — it propagates through the SAME dispatch path
   * a throw from the tool's handler would: throwing `ToolInterrupt` parks the
   * loop (interrupted slot) and throwing `PromptSuspend` suspends it (the
   * suspend/resume protocol), identical to throwing those from inside a
   * tool's `call`. Any other throw becomes a tool error for that slot,
   * preserving the `tool_call` ↔ `role: 'tool'` pairing guarantee.
   *
   * `tool` is the matched Tool instance (`tool.name` discriminates which
   * tool was called); `args` is the parsed tool arguments; `ctx` is the
   * prompt's context; `call` is the model's tool call (its `id` pairs the
   * call with the `role: 'tool'` reply and with the tool events'
   * `toolCallId`). Runs once per tool call, before parsing errors are
   * only reached when the args parsed successfully (an invalid tool call
   * never reaches execution, so the interceptor isn't consulted for it).
   */
  onToolIntercept?: (
    tool: PromptTools<TTools>,
    args: unknown,
    ctx: Context<TContext, TMetadata>,
    call: ToolCall,
  ) => unknown | false | Promise<unknown | false>;
  /**
   * Finds a tool the model called that the request doesn't have ("dynamic
   * tool calling"), so the call runs instead of failing with "Tool not
   * found". Wins over `ctx.resolveTool`, which applies to every prompt run
   * with the context. Called with the tool's name (mapped back through the request's
   * plan where the plan knows the written name; `info.called` is the name
   * as written, `info.via` the dispatcher for a call through one), the
   * prompt's context, and the call. Return the tool (or `{ tool, keep }`),
   * or `undefined` when there's no such tool.
   *
   * - A returned tool's call is parsed, validated and run exactly like a
   *   declared tool's: the same argument repair, `validate`, claims,
   *   `onToolIntercept` / `onToolResult`, events, interrupt and suspend.
   *   Its definition comes from `tool.definition(ctx)`; its `applicable`
   *   isn't asked (returning it says it applies) and its `instructions`
   *   don't join the system prompt. The model never saw its schema, so when
   *   the arguments don't fit, the error it gets shows the tool's arguments
   *   as TypeScript (within `validationErrorMaxLength`).
   * - `keep` (default `true`) adds the tool to the tools sent on the run's
   *   later requests (see `ToolResolution`). `false` keeps the request
   *   unchanged (better for a provider's prompt cache); the tool still
   *   answers later calls of the name.
   * - `undefined`, or a throw, is today's behaviour: the call is answered
   *   "Tool not found" (with the nearest name where the plan has one) and
   *   the model retries. A throw never fails the prompt.
   *
   * Each distinct name is looked up once per run, the misses and failures
   * included; calls of the name in the same batch share the lookup. Every
   * lookup emits a `toolResolve` event (`resolved` · `missing` · `failed`).
   *
   * Tool events (`toolStart`, `toolOutput`, …) of a resolved tool carry a
   * tool that isn't in this prompt's `tools` type: narrow on `tool.name`
   * with a default branch.
   *
   * @example
   * resolveTool: async (name, ctx) => registry.find(name), // a Tool or undefined
   */
  resolveTool?: (
    name: string,
    ctx: Context<TContext, TMetadata>,
    info: ToolResolveInfo,
  ) => ToolResolution<TContext, TMetadata> | undefined | Promise<ToolResolution<TContext, TMetadata> | undefined>;
  // Optional post-validation hook that runs after decoding succeeds on the final DECODED output (`TOutput`). Can throw to trigger re-prompting.
  validate?: (output: TOutput, ctx: Context<TContext, TMetadata>) => void | Promise<void>;
  /**
   * Optional review of the parsed, validated output before it's returned,
   * for example by a reviewer prompt run on `context.ctx`. On `{ feedback }`
   * the feedback is added as a user message and the model answers again, up
   * to `reviewRetries` times; feedback after that throws a `PromptError`
   * whose cause is a `ReviewRejectedError` carrying the last output. Emits
   * `reviewStart`, then `reviewPass` or `reviewFeedback`.
   */
  review?: (output: TOutput, context: PromptReviewContext<TContext, TMetadata, TInput>) => PromptReview | Promise<PromptReview>;
  // Number of times the model answers review feedback. Defaults to 1.
  reviewRetries?: number;
  // Optional function to determine if the component is applicable in the given context. If this is defined it is used over the default check.
  applicable?: (ctx: Context<TContext, TMetadata>) => boolean | Promise<boolean>;
  // Optional way to explicitly declare the types used in this component.
  types?: {
    input?: TInput;
    output?: TOutput;
    decoded?: TOutput;
    context?: TContext;
    metadata?: TMetadata;
  },
}

/**
 * Converts TTools into:
 * 
 * { tool: 'name1', result: Result1 } | { tool: 'name2', result: Result2 } | ...
 */
export type PromptToolOutput<TTools extends AnyTool[]> =
  TTools extends Array<infer TI>
    ? TI extends Tool<any, any, infer TName, any, infer TO, any>
      ? { tool: TName, result: Resolved<TO> }
      : never
    : never
;

/**
 * The event passed to a prompt's `onToolResult` transformer, built as a
 * discriminated union over the prompt's `TTools` tuple. Narrowing on
 * `event.tool` (the discriminant) types BOTH `event.result` and
 * `event.args` for that specific tool; the default branch is the
 * catch-all covering every tool.
 *
 * Mirrors `PromptToolOutput` and the `Tool<...>` type-param order:
 * `Tool<TContext, TMetadata, TName, TParams, TOutput, TRefs>`.
 * `args` is the tool's parsed input (`TParams`); `result` is the tool's
 * awaited output (`Resolved<TOutput>`).
 *
 * v1 covers SUCCESS results only. A future v2 could add a
 * `status: 'success' | 'error'` field so a handler can also transform
 * error results — narrowing on `status` alongside `tool`.
 *
 * @template TContext - The prompt's context type.
 * @template TMetadata - The prompt's metadata type.
 * @template TTools - The prompt's tools tuple.
 */
export type ToolResultEvent<TContext, TMetadata, TTools> =
  TTools extends Array<infer TI>
    ? TI extends Tool<any, any, infer TName, infer TArgs, infer TOut, any>
      ? { tool: TName; result: Resolved<TOut>; args: TArgs; ctx: Context<TContext, TMetadata>; request: Request }
      : never
    : never
;

/**
 * Converts TTools into a union of their names:
 * 
 * 'name1' | 'name2' | ...
 */
export type PromptToolNames<TTools extends AnyTool[]> =
  TTools extends Tool<any, any, infer TName, any, any, any>[]
    ? TName
    : never
;

/**
 * Convers TTools (tuple [T1, T2, ...]) into a single tool type (union T1 | T2 | ...)
 */
export type PromptTools<TTools extends AnyTool[]> =
  TTools extends (infer TTool)[]
    ? TTool
    : never
;

/**
 * Converts TTools into tool-related events:
 * 
 * { type: 'toolStart', tool: TTool, toolCallId: string, args: any } |
 * { type: 'toolOutput', tool: TTool, toolCallId: string, args: any, result: TOutput, toModel: unknown } |
 * { type: 'toolError', tool: TTool, toolCallId: string, args: any, error: string, failure: ToolFailure }
 *
 * `toolCallId` is the id of the model's tool call the event is about (the id
 * its `role: 'tool'` reply carries), so a consumer can tell apart two calls
 * of the same tool in one batch.
 */
export type PromptToolEvents<TTools extends Tuple<AnyTool>> =
  TTools extends Array<infer TTool>
    ? TTool extends Tool<infer t0, infer t1, infer t2, infer t3, infer TOutput, infer t4>
      ? { type: 'toolStart', tool: TTool, toolCallId: string, args: any, request: Request }
      // `result` is the RAW tool output; `toModel` is the value actually
      // presented to the model (equal to `result` unless a prompt's
      // `onToolResult` transformer changed it). See PromptInput.onToolResult.
      | { type: 'toolOutput', tool: TTool, toolCallId: string, args: any, result: Resolved<TOutput>, toModel: unknown, request: Request }
      | { type: 'toolInterrupt', tool: TTool, toolCallId: string, args: any, request: Request }
      | { type: 'toolSuspend', tool: TTool, toolCallId: string, args: any, request: Request }
      // `failure.kind` says who caused it: `model` for a bad call, `tool` for the tool's own error.
      | { type: 'toolError', tool: TTool, toolCallId: string, args: any, error: string, failure: ToolFailure, rawArgs?: string, request: Request }
      : never
    : never;

/**
 * The events emitted during prompt execution/streaming.
 */
export type PromptEvent<TOutput, TTools extends Tuple<AnyTool>> =
  { type: 'request', request: Request, iterations: number } |
  { type: 'textPartial', content: string, request: Request } |
  { type: 'text', content: string, request: Request } |
  { type: 'refusal', content: string, request: Request } |
  { type: 'reason', reasoning: Reasoning, request: Request } |
  { type: 'reasonPartial', reasoning: Reasoning, request: Request } |
  { type: 'citations', citations: Citation[], request: Request } |
  { type: 'images', images: GeneratedImage[], request: Request } |
  { type: 'audioPartial', audio: GeneratedAudio, request: Request } |
  { type: 'moderation', moderation: Moderation, request: Request } |
  { type: 'toolParseName', tool: PromptTools<TTools>, request: Request } |
  { type: 'toolParseArguments', tool: PromptTools<TTools>, args: string, request: Request } |
  { type: 'toolArgRepairAttempt', tool: PromptTools<TTools>, toolCallId: string, fields: ReadonlyArray<string>, success: boolean, request: Request } |
  PromptToolEvents<TTools> |
  ToolResolveEvent |
  { type: 'message', message: Message, request: Request } |
  { type: 'textComplete', content: string, request: Request } |
  { type: 'complete', output: TOutput, request: Request } |
  { type: 'suspend', request: Request } |
  // `error` is set when the model's output was invalid and it's asked again.
  { type: 'textReset', reason?: string, error?: OutputValidationError, request: Request } |
  // The reply hit the output token limit (`maxTokens`, or the provider's default). `content` is the text so far; `continuing` when it's being continued (`continueRetries`).
  { type: 'textTruncated', content: string, continuing: boolean, request: Request } |
  { type: 'schemaFallback', fallback: string, error: SchemaRejectedError, request: Request } |
  { type: 'reviewStart', output: TOutput, attempt: number, request: Request } |
  { type: 'reviewPass', output: TOutput, attempt: number, request: Request } |
  { type: 'reviewFeedback', output: TOutput, feedback: string, attempt: number, request: Request } |
  { type: 'requestUsage', usage: Usage, request: Request } |
  { type: 'responseTokens', tokens: number, request: Request } |
  { type: 'usage', usage: Usage, request: Request };

/**
 * A type representing any prompt component.
 */
export type AnyPrompt = Prompt<any, any, any, any, any, any>;

/**
 * The different modes for retrieving prompt output from the convenience get() method.
 */
export type PromptGetType = 'result' | 'tools' | 'stream' | 'streamTools' | 'streamContent';

/**
 * The result type of the prompt get() method based on the selected mode.
 */
export type PromptGet<
  TGetType extends PromptGetType,
  TOutput,
  TTools extends Tuple<AnyTool>,
> = {
  result: Promise<TOutput | undefined>;
  tools: Promise<PromptToolOutput<TTools>[] | undefined>;
  stream: AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown>;
  streamTools: AsyncGenerator<PromptToolOutput<TTools>, TOutput | undefined, unknown>;
  streamContent: AsyncGenerator<string, TOutput | undefined, unknown>;
}[TGetType];

/**
 * A Prompt component that generates AI responses based on input, context, and available tools.
 * Prompts orchestrate interactions with AI models, handle tool calls, and manage streaming responses.
 *
 * @template TContext - The context type needed for the prompt's operation.
 * @template TMetadata - The metadata type needed during execution/streaming.
 * @template TName - The name of the prompt, typed for inference in parent components.
 * @template TInput - The input type for the prompt.
 * @template TOutput - The output type for the prompt.
 * @template TTools - The tools available to the prompt.
 *
 * @example
 * const summarizer = new Prompt({
 *   name: 'summarize',
 *   description: 'Summarizes text',
 *   content: 'Summarize the following text:\n\n{{text}}',
 *   input: (input) => ({ text: input.text }),
 *   schema: a.object({ summary: a.string() }),
 * });
 *
 * const result = await summarizer.get({ text: 'Long text here...' });
 */
export class Prompt<
  TContext = {},
  TMetadata = {},
  TName extends string = string,
  TInput extends object = {},
  TOutput extends object | string = string,
  TTools extends Tuple<ToolCompatible<TContext, TMetadata>> = []
> implements Component<
  TContext,
  TMetadata,
  TName,
  TInput,
  AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown>,
  TTools
> {

  /**
   * Compiles the prompt content template.
   * Automatically appends tool instructions section if tools are available.
   *
   * @param content - The prompt content template string.
   * @param hasTools - Whether tools are available.
   * @returns A compiled Handlebars template function.
   */
  static compileContent(content: string, hasTools: boolean) {
    let template = content;
    if (hasTools && !template.includes('{{tools}}')) {
      template = template + "\n\n<tools>\n{{tools}}\n</tools>";
    }
    return Handlebars.compile(template, { noEscape: true });
  }

  constructor(
    public input: PromptInput<TContext, TMetadata, TName, TInput, TOutput, TTools>,
    private retool = resolveFn(input.retool),
    // One static schema; its dynamic part is bound per run with (ctx, input),
    // and the answer is decoded through the plan the request was sent with,
    // so decoding always matches the wire shape the model actually saw.
    private output = input.schema === undefined
      ? undefined
      : schemaSource<TOutput, [Context<TContext, TMetadata>, TInput]>(input.schema),
    private config = resolveFn(input.config),
    private translate = resolveFn(input.input),
    private content = Prompt.compileContent(input.content, !!input.tools?.length),
    private metadataFn = resolveFn(input.metadataFn),
  ) {
  }

  get kind(): 'prompt' {
    return 'prompt';
  }

  get name(): TName {
    return this.input.name;
  }

  get description(): string {
    return this.input.description;
  }

  get refs(): TTools {
    return this.input.tools || [] as unknown as TTools;
  }

  /**
   * Retrieves the prompt output in various modes.
   *
   * - `result`: Returns the final output only
   * - `tools`: Returns all tool outputs only
   * - `stream`: Streams all prompt events
   * - `streamTools`: Streams only tool output events
   * - `streamContent`: Streams only text content events
   *
   * @param mode - The mode of output to retrieve. Defaults to 'result'.
   * @param input - The input parameters for the prompt.
   * @param ctx - The context for the prompt's operation.
   * @returns The prompt output based on the specified mode.
   * @example
   * // Get final result
   * const result = await prompt.get();
   *
   * // Stream content
   * for await (const chunk of prompt.get('streamContent', { text: 'hello' })) {
   *   console.log(chunk);
   * }
   */
  public get<
    TGetType extends PromptGetType,
    TRuntimeContext extends TContext,
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(
    mode: TGetType = 'result' as TGetType,
    ...[inputMaybe, contextMaybe]: OptionalParams<[TInput, TCoreContext]>
  ): PromptGet<TGetType, TOutput, TTools> {
    const prompt = this as Component<TContext, TMetadata, TName, TInput, AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown>, TTools>;
    const input = (inputMaybe || {}) as TInput;
    const ctx = (contextMaybe || {}) as Context<TContext, TMetadata>;
    const preferStream = (mode || 'result').startsWith('stream');
    const toolsOnly = mode === 'tools';
    const stream = ctx.runner
      // @ts-ignore
      ? ctx.runner(prompt, input, ctx, (innerCtx, events) => this.stream(input, preferStream, toolsOnly, events, innerCtx))
      : this.stream(input, preferStream, toolsOnly, undefined, ctx);

    switch (mode) {
    case 'result':
      return (async function() {
        for await (const event of stream) {
          if (event.type === 'complete') {
            return event.output;
          }
        }
      })() as PromptGet<TGetType, TOutput, TTools>;
    case 'tools':
      return (async function() {
        const tools: PromptToolOutput<TTools>[] = [];
        for await (const event of stream) {
          if (event.type === 'toolOutput') {
            tools.push({ tool: event.tool.name, result: event.result } as PromptToolOutput<TTools>);
          }
        }
        return tools;
      })() as PromptGet<TGetType, TOutput, TTools>;
    case 'stream':
      return (async function*() {
        let output: TOutput | undefined = undefined;
        for await (const event of stream) {
          yield event;
          if (event.type === 'complete') {
            output = event.output;
          }
        }
        return output;
      })() as PromptGet<TGetType, TOutput, TTools>;
    case 'streamTools':
      return (async function*() {
        let output: TOutput | undefined = undefined;
        for await (const event of stream) {
          if (event.type === 'toolOutput') {
            yield { tool: event.tool.name, result: event.result } as PromptToolOutput<TTools>;
          }
          if (event.type === 'complete') {
            output = event.output;
          }
        }
        return output;
      })() as PromptGet<TGetType, TOutput, TTools>;
    case 'streamContent':
      return (async function*() {
        let output: TOutput | undefined = undefined;
        for await (const event of stream) {
          if (event.type === 'textPartial') {
            yield event.content;
          }
          if (event.type === 'complete') {
            output = event.output;
          }
        }
        return output;
      })() as PromptGet<TGetType, TOutput, TTools>;
    }
  }

  /**
   * Runs the prompt with the given context and input.
   * 
   * @param ctx - The context for the prompt's operation.
   * @param input - The input parameters for the prompt.
   * @returns An async generator yielding prompt events and ultimately the final output.
   */
  run<
    TRuntimeContext extends TContext, 
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(...[inputMaybe, contextMaybe]: OptionalParams<[TInput, TCoreContext]>): AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown> {
    const input = (inputMaybe || {}) as TInput;
    const ctx = (contextMaybe || {}) as Context<TContext, TMetadata>;
    const prompt = this as Component<TContext, TMetadata, TName, TInput, AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown>, TTools>;

    return ctx.runner
      // @ts-ignore
      ? ctx.runner(prompt, input, ctx, (innerCtx, events) => this.stream(input, true, false, events, innerCtx))
      : this.stream(input, true, false, undefined, ctx);
  }

  /**
   * Determines if the prompt is applicable in the given context.
   * By default, checks the retool and config functions if provided.
   * 
   * @param ctx - The context to check applicability against.
   * @returns Whether the prompt is applicable.
   */
  async applicable<
    TRuntimeContext extends TContext, 
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(...[contextMaybe]: OptionalParams<[TCoreContext]>): Promise<boolean> {
    const ctx = (contextMaybe || {}) as Context<TContext, TMetadata>;

    if (this.input.applicable) {
      return this.input.applicable(ctx);
    }
    if (this.input.retool && await this.retool(undefined, ctx) === false) {
      return false;
    }
    if (this.input.config && await this.config(undefined, ctx) === false) {
      return false;
    }
    return true;
  }

  /**
   * Returns metadata for the prompt based on the input and context.
   * Combines static metadata with dynamically generated metadata from metadataFn.
   *
   * @param input - The input for the prompt.
   * @param ctx - The context for the prompt's operation.
   * @returns The metadata for the prompt.
   */
  metadata(): TMetadata;
  metadata<
    TRuntimeContext extends TContext,
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(input?: TInput, ctx?: TCoreContext): Promise<TMetadata>;
  metadata<
    TRuntimeContext extends TContext,
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(input?: TInput, ctx?: TCoreContext): TMetadata | Promise<TMetadata> {
    // If both input and context are not specified, just return static metadata
    if (input === undefined && ctx === undefined) {
      return (this.input.metadata || {}) as TMetadata;
    }

    const actualInput = (input || {}) as TInput;
    const actualCtx = (ctx || {}) as Context<TContext, TMetadata>;

    return this.metadataFn(actualInput, actualCtx).then(dynamicMetadata => ({
      ...(this.input.metadata || {} as TMetadata),
      ...(dynamicMetadata || {}),
    } as TMetadata));
  }

  /**
   * Streams the prompt execution, yielding events as they occur.
   * This is the core execution method that handles AI interaction, tool calling, and response parsing.
   *
   * @param input - The input parameters for the prompt.
   * @param preferStream - Whether to prefer streaming execution over batch execution.
   * @param events - Optional event handlers for prompt events.
   * @param ctx - The context for the prompt's operation.
   * @returns An async generator yielding prompt events and ultimately the final output.
   */
  async* stream<
    TRuntimeContext extends TContext, 
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(
    ...[inputMaybe, preferStream = true, toolsOnly = false, eventsMaybe, contextMaybe]: OptionalParams<[
      TInput,
      boolean,
      boolean,
      // @ts-ignore
      Events<Component<TRuntimeContext, TRuntimeMetadata, TName, TInput, AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown>, TTools>> | undefined,
      TCoreContext, 
    ]>
  ): AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown> {
    const input = (inputMaybe || {}) as TInput;
    const events = (eventsMaybe || {}) as Events<Component<TContext, TMetadata, TName, TInput, AsyncGenerator<PromptEvent<TOutput, TTools>, TOutput | undefined, unknown>, TTools>>;
    const ctx = (contextMaybe || {}) as Context<TContext, TMetadata>;

    const streamer = ctx.stream && preferStream 
      ? ctx.stream
      : ctx.execute
        ? this.streamify(ctx.execute)
        : undefined;

    if (!streamer) {
      throw new Error(`No executor or streamer available in context for prompt ${this.input.name}`);
    }
    
    const resolved = await this.resolve(ctx, input);
    if (!resolved) {
      return undefined;
    }

    const { config, content, tools, toolObjects, responseFormat, output, textOutput, render } = resolved;
    const toolMode = this.input.toolExecution || 'immediate';
    const toolMap = new Map<string, ToolInfo<PromptTools<TTools>>>(
      toolObjects?.map(({ tool, definition }) => [tool.name, { tool, definition }] as any) || []
    );

    // Dynamic tool calling (`resolveTool`): one lookup per distinct name per
    // run, misses and failures included, shared by every call of the name.
    // The prompt's own resolver wins over the context's.
    const resolveTool = this.input.resolveTool ?? ctx.resolveTool;
    const lookups = new Map<string, Promise<ToolLookup<PromptTools<TTools>>>>();
    // Resolved tools that stay: in the tool map and the request's tools from
    // the next iteration on (and again after a dynamic prompt re-resolves).
    const kept: ToolInfo<PromptTools<TTools>>[] = [];
    // The tools were taken off the request (retries used up, `toolsMax`):
    // a kept tool doesn't put them back.
    let toolsOff = false;
    const lookupTool = resolveTool
      ? (name: string, called: string, call: ToolCall, via?: string): Promise<ToolLookup<PromptTools<TTools>>> => {
          const cached = lookups.get(name);
          if (cached) {
            // Only the first call of a name reports the lookup.
            return cached.then(({ info }) => ({ info }));
          }
          const about = { type: 'toolResolve' as const, name, called, ...(via !== undefined ? { via } : {}), toolCallId: call.id, request };
          const pending = (async (): Promise<ToolLookup<PromptTools<TTools>>> => {
            let info: ToolInfo<PromptTools<TTools>>;
            let keep: boolean;
            try {
              const found = await resolveTool(name, ctx, { called, ...(via !== undefined ? { via } : {}), call, request, signal: ctx.signal });
              if (!found) {
                return { event: { ...about, status: 'missing' } };
              }
              // A Tool has a `kind`; the `{ tool, keep }` form doesn't.
              const tool = ('kind' in found ? found : found.tool) as PromptTools<TTools>;
              keep = ('kind' in found ? undefined : found.keep) ?? true;
              info = { tool, definition: await tool.definition(ctx), resolved: true };
            } catch (error) {
              return { event: { ...about, status: 'failed', error } };
            }
            if (keep && !toolMap.has(info.tool.name) && !kept.some(entry => entry.tool.name === info.tool.name)) {
              kept.push(info);
            }
            return { info, event: { ...about, status: 'resolved', tool: info.tool, keep } };
          })();
          lookups.set(name, pending);
          return pending;
        }
      : undefined;

    const onlyTools = toolsOnly || this.input.toolsOnly;
    const systemMessage: Message = {
      role: 'system',
      content,
    };

    const request: Request = {
      name: this.name,
      ...config,
      maxTokens: config?.maxTokens ?? ctx.maxOutputTokens,
      messages: [ systemMessage ],
      tools,
      responseFormat,
      ...(ctx.errorFormat !== undefined ? { errorFormat: ctx.errorFormat } : {}),
      ...(render ? { templates: { message: systemMessage, render } } : {}),
    };

    const fixedToolChoice = forcesTool(request.toolChoice);

    if (fixedToolChoice && (!tools || tools.length === 0)) {
      throw new Error(`Prompt ${this.input.name} is configured to require tools, but no tools are available.`);
    }

    if (!this.input.excludeMessages && ctx.messages?.length) {
      request.messages = request.messages.concat(ctx.messages);

      // Pre-emptively trim context messages if we have a context window limit
      request.messages = this.forget(request, ctx);
    }

    // Without a conversation the request still needs a user turn: APIs such
    // as Anthropic's and Bedrock's reject a request that has none
    if (request.messages.length === 1) {
      request.messages.push({ role: 'user', content: this.input.userTurn ?? ctx.userTurn ?? DEFAULT_USER_TURN });
    }

    let outputRetries = this.input.outputRetries ?? ctx.outputRetries ?? 2;
    let forgetRetries = this.input.forgetRetries ?? ctx.forgetRetries ?? 1;
    let continueRetries = this.input.continueRetries ?? ctx.continueRetries ?? 0;
    let toolIterations = this.input.toolIterations ?? 3;
    let toolRetries = this.input.toolRetries ?? ctx.toolRetries ?? 2;
    let reviewRetries = this.input.reviewRetries ?? 1;
    let reviews = 0;
    const toolsComplete = this.input.toolsComplete ?? true;
    const schemaFallbacks = this.input.schemaFallbacks ?? ctx.schemaFallbacks ?? SCHEMA_FALLBACKS;
    // Schema fallbacks taken this run, re-applied when a dynamic prompt
    // re-resolves its request.
    const fallbacksTaken: [SchemaFallback, SchemaTarget][] = [];

    let result: TOutput | undefined = undefined;
    let lastError: PromptError | undefined = undefined;
    // The last tool failure, the cause when the iterations run out.
    let toolFailure: ToolFailure | undefined = undefined;
    let completeText: string = '';
    // The parts of an answer cut off at the output limit that came before the one being written.
    let continued = '';
    // What the model wrote last, for the error when the prompt gives up.
    let lastText = '';
    // Runtime schema-delivery fallback guard. A model whose descriptor ALLOWS
    // the schema (so the static `canExpress` check passes and structured output
    // is sent) can still fail at runtime in two ways: it returns EMPTY or
    // unparseable content (see the json-parsing branch below), or the request
    // itself FAILS with an error (e.g. a provider `400` on a too-complex schema —
    // see the request-error catch around the stream). Under `schemaDelivery:
    // 'auto'` (and unless `runtimeSchemaFallback` is `false`) either case promotes
    // delivery to prompt-text for the RETRY. This flag keeps the promotion
    // idempotent within a single prompt run — we switch at most once and never
    // loop. Per-run only; nothing is persisted across requests.
    let promotedToPromptDelivery = false;
    let maxIterations = outputRetries + forgetRetries + toolIterations + toolRetries + reviewRetries + 1;
    let requestUsageSent = false;
    let usage: Usage | undefined = undefined;
    let iterations = 0;
    let accumulatedUsage: Usage = {};
    let suspended = false;

    // Track stats for reconfig
    let toolParseErrors = 0;
    let toolCallErrors = 0;
    let toolSuccesses = 0;
    const toolsCalled = new Set<string>();

    // Emit is a helper to optionally emit events and return the value passed in so it can be yielded.
    const emit = events?.onPromptEvent && ctx.instance
      ? (ev: PromptEvent<TOutput, TTools>) => {
          // @ts-ignore
          events.onPromptEvent!(ctx.instance!, ev as any);
          return ev;
        }
      : (ev: PromptEvent<TOutput, TTools>) => ev;
    const emitTool = (ev: PromptToolEvents<[AnyTool]>) => emit(ev as PromptEvent<TOutput, TTools>);
    const emitMessage = (message: Message) => {
      request.messages.push(message);
      return emit({ type: 'message', message, request });
    };
    // The events a tool execution is ready to emit, each emitted once.
    const toolEvents = function* (te: ToolExecution<PromptTools<TTools>>) {
      const { tool, args } = te;
      const toolCallId = te.toolCall.id;
      // A lookup made while parsing (a dispatched call's tool).
      if (te.emitResolve()) {
        yield emit(te.resolution!);
      }
      if (te.emitRepairAttempt()) {
        yield emit({ type: 'toolArgRepairAttempt', tool: tool!, toolCallId, fields: te.repairAttempt!.fields, success: te.repairAttempt!.success, request });
      }
      if (te.emitStart()) {
        yield emitTool({ type: 'toolStart', tool: tool!, toolCallId, args, request });
      }
      if (te.emitOutput()) {
        yield emitTool({ type: 'toolOutput', tool: tool!, toolCallId, args, result: te.result, toModel: te.toModel, request });
      }
      if (te.emitInterrupt()) {
        yield emitTool({ type: 'toolInterrupt', tool: tool!, toolCallId, args, request });
      }
      if (te.emitSuspend()) {
        yield emitTool({ type: 'toolSuspend', tool: tool!, toolCallId, args, request });
      }
      if (te.emitError()) {
        const failure = te.error!;
        yield emitTool({ type: 'toolError', tool: tool!, toolCallId, args, error: failure.message, failure, rawArgs: failure instanceof ToolInputError ? failure.rawArgs : undefined, request });
      }
    };

    // Main execution loop!
    while (iterations < maxIterations) {
      // Honor the caller's abort signal at iteration boundaries — if a
      // tool dispatch already paired its tool_calls via the synthesis
      // pass on the previous iteration, there's no reason to start
      // another round-trip. Without this guard the loop would spin
      // until `maxIterations` because each inner stream call would
      // immediately observe `signal.aborted`, yield nothing, and fall
      // through to "no tool calls" — wasting time and tokens for an
      // already-cancelled request.
      if (ctx.signal?.aborted) break;
      // Kept resolved tools join the request from the iteration after they
      // were found (never mid-request) and survive a dynamic re-resolve.
      for (const entry of kept) {
        if (!toolMap.has(entry.tool.name)) {
          toolMap.set(entry.tool.name, entry);
        }
        if (!toolsOff && !request.tools?.some(tool => tool.name === entry.definition.name)) {
          request.tools = [...(request.tools ?? []), entry.definition];
        }
      }
      // The tools this request sends: a resolved tool outside them is one
      // the model never saw the schema of.
      const sentTools = new Set(request.tools?.map(tool => tool.name));
      const toolExecutors: ToolExecution<PromptTools<TTools>>[] = [];
      const toolExecutorMap = new Map<string, ToolExecution<PromptTools<TTools>>>();
      const toolErrorsPrevious = (toolCallErrors + toolParseErrors);
      const toolParseErrorsPrevious = toolParseErrors;

      let finishReason: FinishReason | undefined = undefined;
      let refusal = '';
      let reasoning: Reasoning | undefined = undefined;
      let content = '';
      let disableTools = false;
      let iterationUsage: Usage | undefined = undefined;
      let lengthReason: LengthReason | undefined = undefined;
      // The reply stopped at the output token limit.
      let truncated = false;

      const streamController = new AbortController();
      const streamAbort = () => streamController.abort();

      ctx.signal?.addEventListener('abort', streamAbort);

      const metadata: TMetadata = {
        ...(this.input.metadata || {} as TMetadata),
        ...(await this.metadataFn(input, ctx) || {}),
      };

      yield emit({ type: 'request', request, iterations });

      // Wrap request execution so a REQUEST-TIME failure can drive the runtime
      // schema-delivery fallback (Mode 4). A provider that accepts a simple
      // json_schema but 400s on our complex recursive one THROWS here rather
      // than returning empty content, so the json-parsing fallback inside the
      // loop never sees it. On such a failure — under `auto`, structured
      // actually attempted, fallback enabled, not already promoted, retries
      // left, and not aborted — promote to prompt-text and retry; else rethrow.
      let requestFailedNeedsRetry = false;
      try {
      const stream = streamer(request, ctx, metadata, streamController.signal);

      for await (const chunk of stream) {
        if (streamController.signal.aborted) {
          break;
        }

        if (chunk.usage) {
          usage = iterationUsage = chunk.usage;
          if (!requestUsageSent) {
            yield emit({ type: 'requestUsage', usage: chunk.usage, request });
            requestUsageSent = true;
          }
          accumulateUsage(accumulatedUsage, chunk.usage);
        }

        if (chunk.content) {
          content += chunk.content;
          yield emit({ type: 'textPartial', content: chunk.content, request });
        }

        if (chunk.refusal) {
          refusal += chunk.refusal;
          yield emit({ type: 'textPartial', content: chunk.refusal, request });
        }

        if (chunk.reasoning) {
          reasoning = accumulateReasoning(reasoning, chunk.reasoning)!;
          yield emit({ type: 'reasonPartial', reasoning, request });
        }

        if (chunk.citations) {
          yield emit({ type: 'citations', citations: chunk.citations, request });
        }
        if (chunk.images) {
          yield emit({ type: 'images', images: chunk.images, request });
        }
        if (chunk.audio) {
          yield emit({ type: 'audioPartial', audio: chunk.audio, request });
        }
        if (chunk.moderation) {
          yield emit({ type: 'moderation', moderation: chunk.moderation, request });
        }

        // Handle tool calls
        if (chunk.toolCallNamed) {
          const toolName = chunk.toolCallNamed.name;
          let toolInfo = toolMap.get(chunk.toolCallNamed.name);
          // A call to the request's dispatcher (more tools than the provider
          // takes) names its tool in its arguments: resolved once they're in.
          const plan = toolInfo?.definition.plan ?? requestPlan(request);
          const dispatched = !toolInfo && plan.dispatcher?.name === toolName;
          // A tool the request doesn't have: ask `resolveTool` (once per name).
          if (!toolInfo && !dispatched && lookupTool) {
            const name = plan.has(toolName) ? plan.get(toolName as never).requestedName : toolName;
            const found = await lookupTool(name, toolName, chunk.toolCallNamed);
            if (found.event) {
              yield emit(found.event);
            }
            toolInfo = found.info;
          }
          const onToolResult = this.input.onToolResult;
          const onToolIntercept = this.input.onToolIntercept;
          const toolExecutor = newToolExecution(
            ctx,
            chunk.toolCallNamed,
            toolInfo,
            this.input.validationErrorMaxLength,
            this.truncateValidationError.bind(this),
            // Boundary: the streaming loop has erased the per-tool types, so
            // build the discriminated event from the runtime tool name +
            // parsed args/result and cast once to the public event type
            // (mirrors the `as PromptEvent<...>` boundary cast in `emitTool`).
            // The event names the tool that ran (not the dispatcher it was
            // called through, nor the name a resolved tool was called by).
            onToolResult
              ? (tool, result, args) => onToolResult({
                  tool: tool.name,
                  result,
                  args,
                  ctx,
                  request,
                } as ToolResultEvent<TContext, TMetadata, TTools>)
              : undefined,
            // Pre-bind the interceptor with the ctx so newToolExecution only
            // feeds it the matched Tool instance and the parsed args (mirrors
            // the `present` binding above). An unknown tool errors out before
            // run() and is never intercepted. Runs inside run() BEFORE the
            // handler; a returned value short-circuits, false/undefined
            // proceeds, a throw propagates through run()'s existing catch
            // (interrupt/suspend/error).
            onToolIntercept
              ? (tool, args, call) => onToolIntercept(tool, args, ctx, call)
              : undefined,
            // The calls the model made before this one in the batch, the
            // ones its parallel claims may have it wait for.
            toolExecutors.slice(),
            plan,
            dispatched ? (name: string) => toolMap.get(name) : undefined,
            { lookup: lookupTool, sent: (name: string) => sentTools.has(name) },
          );
          toolExecutors.push(toolExecutor);
          toolExecutorMap.set(chunk.toolCallNamed.id, toolExecutor);

          if (toolExecutor.tool) {
            yield emit({ type: 'toolParseName', tool: toolExecutor.tool, request });
          } else if (!dispatched) {
            streamController.abort(toolExecutor.error);
            break;
          }
        }

        if (chunk.toolCallArguments) {
          const toolExecutor = toolExecutorMap.get(chunk.toolCallArguments.id);
          if (toolExecutor) {
            toolExecutor.toolCall = chunk.toolCallArguments;

            if (toolExecutor.tool) {
              yield emit({ type: 'toolParseArguments', tool: toolExecutor.tool, args: chunk.toolCallArguments.arguments, request });
            }
          } else {
            console.error(`Received tool call arguments for unknown tool call ID ${chunk.toolCallArguments.id}`);
          }
        }

        if (chunk.toolCall) {
          const toolExecutor = toolExecutorMap.get(chunk.toolCall.id);
          if (toolExecutor) {
            toolExecutor.toolCall = chunk.toolCall;

            // A dispatched call learns its tool from its arguments.
            if (!toolExecutor.tool && toolExecutor.resolveDispatched()) {
              yield emit({ type: 'toolParseName', tool: toolExecutor.tool!, request });
            }

            if (toolMode === 'immediate') {
              // Start execution immediately
              setImmediate(toolExecutor.run);
            }
          } else {
            console.error(`Received tool call for unknown tool call ID ${chunk.toolCall.id}`);
          }
        }

        if (chunk.finishReason) {
          finishReason = chunk.finishReason;
        }
        if (chunk.lengthReason) {
          lengthReason = chunk.lengthReason;
        }

        // In immediate mode we might be getting more chunks while executing, emit events as soon as possible.
        if (toolMode === 'immediate') {
          for (const toolCall of toolExecutors) {
            yield* toolEvents(toolCall);
          }
        }
      }

      ctx.signal?.removeEventListener('abort', streamAbort);
      lastText = continued + content || lastText;

      // If the model reasoned, yield it
      if (reasoning) {
        yield emit({ type: 'reason', reasoning, request });
      }

      // If the model refused to answer and stop
      if (finishReason === 'refusal' || refusal) {
        yield emit({ type: 'refusal', content: refusal || 'unspecified', request });
        lastError = new PromptError(refusal || 'Model refused to answer.', 'model');
        break;
      }

      // If the model was stopped due to content filtering
      if (finishReason === 'content_filter') {
        yield emit({ type: 'refusal', content: 'Content filtered by AI model', request });
        lastError = new PromptError('Model response was filtered due to content policy.', 'model');
        break;
      }

      // `length` is two things: the conversation outgrew the context window,
      // or the reply reached the output limit. Only the first is answered by
      // forgetting.
      if (finishReason === 'length') {
        const reason = lengthReason ?? this.lengthReason(request, ctx, iterationUsage, !!content || toolExecutors.length > 0);

        // If we sent too much, forget the past homie 
        if (reason === 'context') {
          const sent = iterationUsage ?? this.estimateSent(request, ctx);
          if (sent && forgetRetries > 0) {
            request.messages = this.forget(request, ctx, sent);
            forgetRetries--;
            continued = '';

            yield emit({ type: 'textReset', reason: 'length', request });

            // Lets retry immediately
            continue;          
          }
          lastError = new PromptError(sent
            ? 'The conversation is over the model\'s context window and no retries to trim it are left.'
            : 'Model indicated length finish reason but no token usage was provided so context cannot be trimmed.', 'model');
          break;
        }

        truncated = true;
        const lastCall = toolExecutors[toolExecutors.length - 1];
        if (lastCall) {
          // The call being written when the limit hit: incomplete arguments
          // never run, and the model is told why.
          if (!isJSON(lastCall.toolCall.arguments)) {
            lastCall.toolCall = { ...lastCall.toolCall, invalid: 'your reply was cut off at the output token limit before the arguments were complete. Call the tool again with shorter arguments.' };
          }
        } else if (!content && !continued) {
          lastError = new PromptError('The model reached its output token limit before it wrote an answer (reasoning counts towards the limit). Raise maxTokens or lower the reasoning effort.', 'model');
          break;
        } else {
          // A structured answer would start over rather than pick up mid-JSON.
          const continuing = continueRetries > 0 && !!content && !onlyTools && (!output || textOutput);
          yield emit({ type: 'textTruncated', content: continued + content, continuing, request });

          if (continuing) {
            continueRetries--;
            continued += content;
            completeText += content;
            yield emit({ type: 'text', content, request });
            yield emitMessage({ role: 'assistant', content, reasoning });
            yield emitMessage({ role: 'user', content: CONTINUE_TURN });
            continue;
          }
        }
      }

      // Yield text event if content exists before processing tool calls
      if (content.length > 0) {
        yield emit({ type: 'text', content, request });
      }

      // If we need to make some tool calls, lets do it! 
      // We might not have a finish_reason if we got a bad tool name.
      if (finishReason === 'tool_calls' || toolExecutors.length) {
        // Add the assistant's response with tool calls to the conversation
        yield emitMessage({
          role: 'assistant',
          content,
          toolCalls: toolExecutors.map(te => te.toolCall),
          reasoning,
        });

        // If there are any error/invalid - just stop and add their errors and retry
        let skip = false;
        for (const toolExecutor of toolExecutors) {
          if (toolExecutor.error) {
            skip = true;
          } else {
            // Non-blocking call, we don't want to hold up execution here. But if we can emit start or error early below this we will try.
            toolExecutor.parse();
          }
          yield* toolEvents(toolExecutor);
        }

        // The execution mode for this iteration. Skipping leaves every valid
        // sibling unrun, and its reply says so.
        const iterationMode = skip ? 'skip' : toolMode;
        if (skip) {
          for (const toolExecutor of toolExecutors) {
            // Only a call that has not started: under 'immediate' a valid call may
            // already be running, and its reply is its real outcome.
            // A call still waiting on a conflicting sibling is 'parsed', so it
            // is skipped too, and it never starts.
            if (!toolExecutor.error && (toolExecutor.status === 'ready' || toolExecutor.status === 'parsed')) {
              toolExecutor.skipped = true;
              toolExecutor.release();
            }
          }
        }

        // All tool calls are valid, lets start this!
        switch (iterationMode) {
          case 'sequential':
            for (const toolExecutor of toolExecutors) {
              // Abort-aware dispatch — once the caller's signal trips,
              // stop starting subsequent tools so Ctrl+C unwinds within
              // ~1 tool's duration instead of grinding through the rest
              // of the batch. The synthesis pass below pairs every
              // unstarted tool_call with an `[aborted]` placeholder.
              // We check `ctx.signal` directly (not the streamController
              // relay) because the relay's listener was already
              // removed by the time tool dispatch runs.
              if (ctx.signal?.aborted) break;
              await toolExecutor.begin();
              yield* toolEvents(toolExecutor);
              await toolExecutor.run();
              yield* toolEvents(toolExecutor);
            }
            break;
          case 'parallel':
          case 'immediate':
            // `begin` settles when the call starts, after any wait on a
            // conflicting sibling's claims, so its `toolStart` is emitted
            // then rather than while it is queued.
            const parseRuns = toolExecutors.map(tc => [tc.parse(), tc.begin(), tc.run()]).flat();
            for await (const { result: toolCallPromise } of yieldAll(parseRuns)) {
              // The promises in `parseRuns` were started eagerly, so
              // tools already in flight will keep running in the
              // background (orphaned). What we control here is whether
              // we accumulate their results / emit their events. Bail
              // on abort so the caller doesn't have to wait for stragglers
              // to finish — synthesis below covers any unpaired tool_call.
              // (We check `ctx.signal` directly — streamController's
              // listener was already removed before tool dispatch.)
              if (ctx.signal?.aborted) break;
              yield* toolEvents(await toolCallPromise);
            }
            break;
        }

        // Emit tool results for every executor. The pairing guarantee:
        // every assistant `tool_calls[i]` pushed by this block must
        // have a matching `role: 'tool'` entry by the end of the loop,
        // otherwise the next round-trip 400s (OpenAI / Anthropic both
        // reject unpaired tool_calls).
        //
        // - `suspended`: skipped on purpose (suspend/resume relies on
        //   the missing slot to know which tool to resume).
        // - incomplete (`ready` / `parsed` / `executing` / `interrupted`
        //   without an error string): no real content. With
        //   `toolsComplete: true` (default) we synthesize a marker
        //   (`[aborted: …]`, `[interrupted]`) so the model knows WHY
        //   the slot is empty. With `toolsComplete: false` we omit
        //   the message entirely — the caller is on their own.
        // - complete (`success` / `error` / `invalid` / `interrupted`
        //   with an error string): emit the real result / error.
        let anySuspended = false;
        for (const toolExecutor of toolExecutors) {
          if (toolExecutor.status === 'suspended') {
            anySuspended = true;
            continue;
          }
          const hasError = !!toolExecutor.error;
          const hasResult = toolExecutor.result !== undefined && toolExecutor.result !== null;
          const isComplete = hasError || hasResult || toolExecutor.status === 'success';
          if (!isComplete && !toolsComplete) {
            // Opt-out — leave the unfinished tool_call without a
            // paired result. Caller has accepted responsibility for
            // handling the broken history shape (e.g. they're about
            // to discard the request entirely, or they have their
            // own retry logic).
            continue;
          }
          // Model-facing value: on a real success we present `toModel`
          // (the raw result, or whatever `onToolResult` transformed it into
          // — set inside run() before success is marked). Any other slot
          // with a lingering result keeps the raw `result`. Serialized
          // exactly as before: strings verbatim, everything else JSON.
          const modelValue = toolExecutor.status === 'success' ? toolExecutor.toModel : toolExecutor.result;
          const content = hasError
            ? toolExecutor.error!.message
            : hasResult
              ? typeof modelValue === 'string'
                ? modelValue
                : JSON.stringify(modelValue)
              : this.synthesizeUnpairedResult(toolExecutor);

          yield emitMessage({
            role: 'tool',
            content,
            toolCallId: toolExecutor.toolCall.id,
            failure: toolExecutor.error?.kind,
          });

          toolFailure = toolExecutor.error ?? toolFailure;
          if (toolExecutor.status === 'invalid') {
            toolParseErrors++;
          } else if (toolExecutor.status === 'error') {
            toolCallErrors++;
          } else if (toolExecutor.status === 'success') {
            toolSuccesses++;
          }
        }

        if (anySuspended) {
          suspended = true;
          break;
        }

        if ((toolCallErrors + toolParseErrors) > toolErrorsPrevious) {
          if (toolRetries > 0) {
            toolRetries--;
          } else {
            disableTools = true;
          }
        }
      } else {
        // No tool calls, just add the assistant response
        yield emitMessage({
          role: 'assistant',
          content,
          reasoning,
        });
      }

      const hadToolErrors = toolParseErrorsPrevious !== toolParseErrors;
      const hitMax = this.input.toolsMax && toolSuccesses >= this.input.toolsMax;

      // If if there are only tool calls wanted...
      if (onlyTools) {
        const noTools = toolExecutors.length === 0;

        // If we met our max tool calls, or had some successes with no new errors, or there are no more tools to call, end it.
        if (hitMax || noTools) {
          // got what we needed!
          lastError = undefined;
          break;
        }
      } else {
        // We don't only want tools, but if we had some successes and no new parse errors, remove tool requirement
        if (fixedToolChoice && toolSuccesses > 0 && !hadToolErrors) {
          delete request.toolChoice;
        }

        // If we met our max tool calls, remove the tools from the request
        if (hitMax) {
          // No more tools for you!
          disableTools = true;
        }
      }

      // Accumulate text content from this iteration
      if (content.length > 0) {
        completeText += content;
      }

      // Text before a tool call is a step, not the start of the answer.
      if (toolExecutors.length > 0) {
        continued = '';
      } else {
        content = continued + content;
      }

      // Determine if we should stop
      const stop = (finishReason === 'stop' || truncated) && toolExecutors.length === 0 ||
        toolExecutors.some(toolExecutor => toolExecutor.status === 'interrupted');

      // If we are finished, parse the output
      if (stop) {
        let failure: OutputValidationError | undefined;
        // The output went as a schema (structured or as prompt text), not plain text.
        const structured = !!output && !textOutput;
        const invalid = (message: string, reason: OutputValidationError['reason']) =>
          new OutputValidationError(this.truncateValidationError(message, this.input.validationErrorMaxLength), reason, content);
        if (!output) {
          result = content as unknown as TOutput;
        } else if (textOutput) {
          // `a.string()`: the text is the answer, checked against the schema.
          const parsed = output.render(LENIENT).parse(content, {
            errorFormat: mergeErrorFormats(ctx.errorFormat, this.input.errorFormat),
            label: 'your answer',
          });
          if (!parsed.ok) {
            failure = invalid(parsed.message, 'schema-parsing');
          } else {
            result = parsed.value as unknown as TOutput;
            try {
              await this.input.validate?.(result, ctx);
            } catch (validationError: any) {
              failure = invalid(`The output failed validation:\n${validationError.message}`, 'validation');
            }
          }
        } else {
          // The answer is decoded through the plan the request was sent
          // with: the same rendering the model was shown, so pairs become
          // records, `null` becomes absent and JSON text is parsed back.
          let parsedJSON: unknown;
          let parsedOk = true;
          try {
            parsedJSON = parseAnswer(content);
          } catch (parseError: any) {
            parsedOk = false;
            failure = invalid(`The output was not valid JSON:\n${parseError.message}`, 'json-parsing');
          }
          if (parsedOk) {
            const entry = requestPlan(request).output!;
            const decoded = entry.parse(parsedJSON);
            if (!decoded.ok) {
              failure = invalid(decoded.message, 'schema-parsing');
            } else {
              // The schema's code shape (codecs applied) is the output.
              result = decoded.value as unknown as TOutput;
            }

            if (!failure && result !== undefined) {
              try {
                await this.input.validate?.(result, ctx);
              } catch (validationError: any) {
                failure = invalid(`The output failed validation:\n${validationError.message}`, 'validation');
              }
            }
          }

          // Runtime schema-delivery fallback. The structured response was EMPTY
          // or its JSON was UNPARSEABLE (`json-parsing` reset — either the
          // content had no JSON object to extract or `JSON.parse` threw). Some
          // models (e.g. meta-llama/llama-4-maverick via OpenRouter) accept a
          // `response_format` json_schema whose descriptor CAN express the
          // schema yet reply with `finish: stop` and empty content, so the
          // static `canExpress` fallback in the ai layer never fires. Promote
          // this prompt's schema delivery to prompt-text for the RETRY: flip
          // the outgoing request's `responseFormat.schemaDelivery` to 'prompt'
          // so `applySchemaDeliveryFallback` (ai layer) drops `response_format`
          // and appends the schema as text + fallback instruction on the next
          // request build. Only when delivery is 'auto' and structured output
          // was actually attempted (`responseFormat` still an object), and only
          // once per run (`promotedToPromptDelivery` guard) so we never loop.
          // The switch is not remembered beyond this run. This reuses the
          // existing outputRetries re-prompt mechanism below to re-issue.
          if (
            structured &&
            this.input.runtimeSchemaFallback !== false &&
            failure?.reason === 'json-parsing' &&
            !truncated &&
            !promotedToPromptDelivery &&
            typeof request.responseFormat === 'object' &&
            (request.responseFormat.schemaDelivery ?? 'auto') === 'auto'
          ) {
            request.responseFormat.schemaDelivery = 'prompt';
            promotedToPromptDelivery = true;
          }

        }

        // Half an answer: say so rather than point at where its JSON broke.
        if (truncated && failure && failure.reason !== 'validation') {
          failure = invalid('Your answer was cut off at the output token limit before it was complete. Answer again, shorter.', failure.reason);
        }

        if (failure) {
          result = undefined;
          continued = '';
          if (outputRetries > 0) {
            outputRetries--;

            yield emit({ type: 'textReset', reason: failure.reason, error: failure, request });

            yield emitMessage({
              role: 'user',
              content: failure.message,
            });
          } else {
            lastError = failure;
            break; // No more retries left
          }
        } else if (this.input.review) {
          // A valid result goes to the review, whose feedback asks the model
          // to answer again.
          const output = result!;
          const attempt = ++reviews;
          yield emit({ type: 'reviewStart', output, attempt, request });
          const verdict = await this.input.review(output, { input, request, ctx, attempt });
          if ('pass' in verdict) {
            yield emit({ type: 'reviewPass', output, attempt, request });
            lastError = undefined;
            break;
          }
          yield emit({ type: 'reviewFeedback', output, feedback: verdict.feedback, attempt, request });
          result = undefined;
          if (reviewRetries <= 0) {
            lastError = new ReviewRejectedError(output, verdict.feedback);
            break;
          }
          reviewRetries--;
          yield emitMessage({ role: 'user', content: verdict.feedback });
        } else {
          // A result was successfully parsed and validated!
          lastError = undefined;
          break;
        }
      }
      } catch (requestError) {
        const recoverable = !ctx.signal?.aborted && !streamController.signal.aborted && this.input.runtimeSchemaFallback !== false;
        // A classified schema rejection takes the first schema fallback not
        // yet taken for its schema that applies, and the request goes again.
        // The step stays on the request, so later iterations start there.
        const rejected = requestError instanceof SchemaRejectedError ? requestError : undefined;
        const fallback = rejected && recoverable
          ? schemaFallbacks.find(step => !fallbacksTaken.some(([taken, target]) => taken === step && sameTarget(target, rejected.target)) && step.apply(request, rejected.target))
          : undefined;
        if (rejected && fallback) {
          fallbacksTaken.push([fallback, rejected.target]);
          yield emit({ type: 'schemaFallback', fallback: fallback.name, error: rejected, request });
          continue;
        }
        if (
          !rejected &&
          recoverable &&
          !promotedToPromptDelivery &&
          typeof request.responseFormat === 'object' &&
          (request.responseFormat.schemaDelivery ?? 'auto') === 'auto' &&
          outputRetries > 0
        ) {
          // Mode-4 fallback: promote to prompt-text and retry (mirrors the
          // empty/unparseable json-parsing promotion above). Consumes one
          // `outputRetries`; the guard makes it fire at most once per run.
          request.responseFormat.schemaDelivery = 'prompt';
          promotedToPromptDelivery = true;
          outputRetries--;
          yield emit({ type: 'textReset', reason: 'request-error', request });
          requestFailedNeedsRetry = true;
        } else {
          throw requestError;
        }
      } finally {
        // However this iteration ends, every call in its batch settles, so a
        // call waiting on a conflicting sibling that will never run (the
        // batch was skipped or aborted, or the iteration ended early) stops
        // waiting instead of hanging. A released call that hadn't started
        // never starts.
        for (const toolExecutor of toolExecutors) {
          toolExecutor.release();
        }
      }

      // A request-time failure was promoted to prompt-text delivery: skip the
      // rest of this iteration (reconfig/dynamic/parse) and re-issue.
      if (requestFailedNeedsRetry) {
        iterations++;
        continue;
      }

      // Call reconfig if provided
      if (this.input.reconfig) {
        const stats: PromptReconfigInput = {
          iteration: iterations,
          maxIterations,
          toolParseErrors,
          toolCallErrors,
          toolSuccesses,
          toolRetries,
          outputRetries,
          forgetRetries,
          tools: Array.from(toolsCalled),
        };
        const reconfigResult = await this.input.reconfig(stats, ctx);
        if (reconfigResult) {
          // Apply custom config if provided
          if (reconfigResult.config) {
            delete reconfigResult.config.messages;

            Object.assign(request, reconfigResult.config);
          }

          // Update maxIterations if provided
          if (reconfigResult.maxIterations !== undefined) {
            if (reconfigResult.maxIterations === 0) {
              // Stop immediately
              break;
            } else if (reconfigResult.maxIterations > 0) {
              maxIterations = iterations + reconfigResult.maxIterations;
            }
          }
          if (reconfigResult.outputRetries !== undefined) {
            outputRetries = reconfigResult.outputRetries;
          }
          if (reconfigResult.forgetRetries !== undefined) {
            forgetRetries = reconfigResult.forgetRetries;
          }
          if (reconfigResult.toolRetries !== undefined) {
            toolRetries = reconfigResult.toolRetries;
            if (toolRetries === 0) {
              disableTools = true;
            }
          }
        }
      }

      // Dynamic resolve - re-resolve prompt at end of iteration if enabled
      if (this.input.dynamic) {
        const dynamicResolved = await this.resolve(ctx, input);
        if (dynamicResolved === undefined) {
          // Prompt is no longer compatible with context, end iteration
          break;
        }

        const { config: dynamicConfig, content: dynamicContent, tools: dynamicTools, toolObjects: dynamicToolObjects, responseFormat: dynamicResponseFormat, render: dynamicRender } = dynamicResolved;

        // Update request with new resolved state
        Object.assign(request, dynamicConfig);
        systemMessage.content = dynamicContent;
        request.tools = dynamicTools;
        request.responseFormat = dynamicResponseFormat;
        if (dynamicRender) {
          request.templates = { message: systemMessage, render: dynamicRender };
        } else {
          delete request.templates;
        }
        fallbacksTaken.forEach(([step, target]) => step.apply(request, target));

        toolsOff = false;

        // Update toolMap with new tool objects (kept resolved tools are
        // added back when the next iteration starts)
        toolMap.clear();
        if (dynamicToolObjects) {
          for (const { tool, definition } of dynamicToolObjects) {
            toolMap.set(tool.name, { tool, definition } as any);
          }
        }
      }

      // If we disabled tools because of hitting retry limits or max tool calls desired, remove them!
      if (disableTools) {
        toolsOff = true;
        delete request.tools;
        delete request.toolChoice;
        delete request.toolsOneAtATime;
      }

      // Lets go again!
      // We are hungry for valid tool calls and output!
      iterations++;
    }

    yield emit({ type: 'textComplete', content: completeText, request });

    // Yield token usage if available
    const outputTokens = getOutputTokens(usage);
    if (outputTokens > 0) {
      yield emit({ type: 'responseTokens', tokens: outputTokens, request });
    }

    yield emit({ type: 'usage', usage: accumulatedUsage, request });

    // If the prompt was suspended by a tool, emit a suspend event.
    // request.messages at this point ends with the assistant tool-call message and any
    // completed tool results; the suspended tool's result is absent and must be supplied on resume.
    // The caller can save request.messages, append the pending tool result, and re-run.
    // Returns undefined (not TOutput) — the prompt has not produced a final result yet.
    if (suspended) {
      yield emit({ type: 'suspend', request });
      return undefined;
    }

    // We don't emit complete without a valid result unless toolsOnly is set
    if (result === undefined && !onlyTools) {
      // Abort is not an error — the caller asked us to stop. Exit
      // silently with the partial `request.messages` they may want
      // for resume/inspection, without emitting `complete` (no real
      // output to surface) and without raising. Mirrors the suspend
      // path's `return undefined` semantics.
      if (ctx.signal?.aborted) {
        return undefined as any;
      }
      const reason = lastError?.message ?? (iterations === maxIterations
        ? `Maximum iterations (${maxIterations}) reached without a valid response.`
        : `Prompt ${this.input.name} failed without a specified error.`);
      const cause = lastError ?? toolFailure;
      throw new PromptError(`Prompt ${this.input.name} failed: ${reason}`, cause?.kind ?? 'model', cause, lastText || undefined);
    }

    yield emit({ type: 'complete', output: result!, request });

    return result!;
  }

  /**
   * Prepares the prompt for execution by resolving all configuration, tools, and templates.
   * Returns undefined if the prompt is not compatible with the given context.
   *
   * @param ctx - The context to prepare against.
   * @param input - The input to the prompt.
   * @returns The resolved prompt components or undefined if not compatible.
   */
  private async resolve(ctx: Context<TContext, TMetadata>, input: TInput) {
    // Get config, if false is returned context is not compatible with prompt
    const config = await this.config(input, ctx);
    if (config === false) {
      return undefined;
    }

    // A prompt that says it doesn't apply here doesn't run (was: a schema function returning false).
    if (this.input.applicable && !(await this.input.applicable(ctx))) {
      return undefined;
    }

    // The output schema, bound for this run.
    const output: Bound<TOutput> | undefined = this.output ? await this.output.bind(ctx, input) : undefined;

    // Determine if prompt can run based on tool compatibility with the context
    const retooling = await this.retool(input, ctx);
    if (retooling === false) {
      return undefined;
    }

    // Extract tools, their instructions, and schemas.
    // Handle both tool names (strings) and tool objects from retool
    let selectedTools: ToolCompatible<TContext, TMetadata>[] | undefined;
    
    if (this.input.retool && retooling) {
      // Separate retool results into tool names (strings) and tool objects
      const toolNames = new Set<string>();
      const dynamicTools: ToolCompatible<TContext, TMetadata>[] = [];
      
      for (const entry of retooling) {
        if (typeof entry === 'string') {
          toolNames.add(entry);
        } else {
          // This is a tool object
          dynamicTools.push(entry);
        }
      }
      
      // Select predefined tools by name
      const predefinedTools = this.input.tools?.filter(t => toolNames.has(t.name)) || [];
      
      // Combine predefined tools with dynamic tools
      selectedTools = [...predefinedTools, ...dynamicTools];
    } else {
      // Default: use all predefined tools
      selectedTools = this.input.tools ? [...this.input.tools] : undefined;
    }

    // Check tool applicability
    if (selectedTools && selectedTools.length > 0) {
      const applicabilityResults = await Promise.all(
        selectedTools.map(async (tool) => ({
          tool,
          applicable: await tool.applicable(ctx)
        }))
      );
      selectedTools = applicabilityResults
        .filter(r => r.applicable)
        .map(r => r.tool);
    }

    // Each tool with its definition (its schema bound for this run).
    const defined = selectedTools && selectedTools.length > 0
      ? await Promise.all(selectedTools.map(async (tool) => ({ tool, definition: await tool.definition(ctx) })))
      : undefined;
    const tools = defined?.map(d => d.definition);
    const toolObjects = defined ?? [];

    // Determine response format: `a.string()` answers in text.
    const textOutput = !!output && isTextOutput(output);
    const responseFormat: ResponseFormat = output && !textOutput
      ? {
          type: output,
          strict: this.input.strict ?? 1,
          schemaDelivery: this.input.schemaDelivery ?? 'auto',
          ...(this.input.errorFormat !== undefined ? { errorFormat: this.input.errorFormat } : {}),
        }
      : 'text';

    // The system text for a plan: each tool's instructions (into
    // `{{tools}}`) and the content, with `{{encode}}` / `{{schema}}` and the
    // `input` function's encoder writing in the plan's shapes.
    const render = async (plan: RequestPlan, track?: TemplateTrack): Promise<string> => {
      const instructions = defined
        ? (await Promise.all(defined.map(({ tool }) => tool.instructionsFor(ctx, plan, track)))).filter(Boolean).join("\n\n")
        : undefined;

      // Compute the input that is fed to the prompt's prompt content
      let contentInput: Record<string, any> = input;
      const encode = trackedEncoder<TOutput>(plan, 'output', textOutput ? output : undefined, track);
      const translated = await this.translate(input, ctx, encode);
      if (translated) {
        contentInput = translated;
      }
      contentInput.tools = instructions;

      return renderTemplate(this.content, contentInput, plan, plan.output ? 'output' : undefined, track);
    };

    // Rendered now in the code shape; text that used the schemas is
    // rendered again for the model once the request is planned for it.
    const track: TemplateTrack = { used: false };
    const content = await render(planRequest({ tools, responseFormat, errorFormat: ctx.errorFormat }), track);

    return {
      config,
      content,
      tools,
      toolObjects,
      responseFormat,
      output,
      textOutput,
      render: track.used ? (plan: RequestPlan) => render(plan) : undefined,
    };
  }



  /**
   * Converts a non-streaming executor into a streamer by yielding response parts.
   * This allows uniform handling of streaming and non-streaming AI providers.
   *
   * @param execute - The executor function to convert.
   * @returns A streamer function that yields parts of the executor's response.
   */
  private streamify(execute: Executor<TContext, TMetadata>): Streamer<TContext, TMetadata> {
    return async function* (request, ctx, metadata, signal) {
      const response = await execute(request, ctx, metadata, signal);
      for (const chunk of getChunksFromResponse(response)) {
        yield chunk;
      }
      return response;
    };
  }

  /**
   * Truncate a validation error so the corrective user message we send back
   * to the LLM stays bounded. A validate hook's or a JSON error can run
   * long (schema errors are capped by their errorFormat) — eating context and burning tokens
   * on noise the model can't usefully act on. Anything past `max` is
   * replaced with a `… (N more characters)` marker so the LLM both knows
   * the message was clipped and roughly how much was lost.
   *
   * `protected` so a subclass can override — e.g. to emit a shorter
   * marker, route errors through a custom formatter, or skip truncation
   * entirely when targeting a model with a large context window.
   */
  protected truncateValidationError(message: string, max?: number): string {
    const cap = max ?? DEFAULT_VALIDATION_ERROR_MAX_LENGTH;
    if (cap <= 0 || message.length <= cap) return message;
    const dropped = message.length - cap;
    return `${message.slice(0, cap)}… (${dropped} more characters)`;
  }

  /**
   * Build a short, model-readable placeholder for a `tool_call` that
   * never produced a real result. Used by the result-emit loop when
   * `toolsComplete` is true to keep `request.messages` well-paired
   * even when the dispatch loop short-circuited (signal abort or
   * `ToolInterrupt` cutting a parallel batch short) or a tool errored
   * before its content could be accumulated.
   *
   * The marker prefix (`[aborted: …]`, `[interrupted]`, `[error: …]`,
   * `[not run: …]` for a valid call skipped because a sibling was invalid)
   * gives the model a clear cue and lets callers detect synthesized
   * replies by inspecting the message content if they need to
   * differentiate. Suspended tools are intentionally NOT routed
   * through here — the suspend/resume protocol depends on the
   * missing result slot.
   *
   * `protected` so a subclass can override — e.g. to emit
   * project-specific markers, log diagnostics for every synthesized
   * result, or fall back to a model-specific instruction string.
   */
  protected synthesizeUnpairedResult<T extends ToolCompatible<any, any>>(
    te: ToolExecution<T>,
  ): string {
    if (te.skipped) {
      return '[not run: another call in this batch was invalid; call it again]';
    }
    switch (te.status) {
      case 'interrupted':
        return te.error
          ? `[interrupted: ${te.error.message}]`
          : '[interrupted]';
      case 'error':
      case 'invalid':
        return te.error
          ? `[error: ${te.error.message}]`
          : '[error]';
      case 'ready':
      case 'parsed':
      case 'executing':
        // Never reached a terminal status — the dispatch loop cut out
        // mid-flight (abort or interrupt of a sibling).
        return '[aborted: tool call did not complete before the request was cancelled]';
      default:
        return '[no result]';
    }
  }

  /**
   * Which limit a `length` finish hit, when the provider doesn't say: the
   * output limit when the reply used up `maxTokens`, or wrote anything without
   * filling the context window; the context window otherwise.
   */
  private lengthReason(request: Request, ctx: Context<TContext, TMetadata>, usage: Usage | undefined, wrote: boolean): LengthReason {
    const output = getOutputTokens(usage);
    if (request.maxTokens !== undefined && output >= request.maxTokens) {
      return 'output';
    }
    const contextWindow = getModel(request.model)?.contextWindow ?? ctx.contextWindow;
    if (contextWindow && usage && getTotalTokens(usage) >= contextWindow) {
      return 'context';
    }
    return wrote || output > 0 ? 'output' : 'context';
  }

  /**
   * The tokens a request's messages come to, for a response that reported no
   * usage: from `ctx.estimateUsage`, else the messages' own counts.
   * Undefined when neither is known.
   */
  private estimateSent(request: Request, ctx: Context<TContext, TMetadata>): Usage | undefined {
    const input = request.messages.reduce((sum, message) => sum + (message.tokens ?? getTotalTokens(ctx.estimateUsage?.(message))), 0);
    return input > 0 ? { text: { input } } : undefined;
  }

  /**
   * Trims messages from the request to fit within token limits.
   * 
   * This is called:
   * - Before a request is made to ensure the prompt fits within the model's context window if it's specified
   * - After a response with a 'length' finish reason to allow retrying with trimmed context
   * - After a provider catches an early context window error and emits amn artificial length event.
   * 
   * Scenarios that support trimming:
   * 1. Token usage is provided from a previous request (we can use this to infer token counts)
   * 2. A token estimation function is provided in the context (we can estimate token counts)
   * 3. Messages already have token counts assigned (we can use these directly)
   * 
   * What is removed, oldest first, is whole groups: a message together with
   * the `role: 'tool'` replies that follow it, so an assistant's
   * `tool_calls` never lose their replies (providers reject that history).
   * System messages and the last user message are always kept. Groups after
   * the last user message (an agent's tool loop) are removed too when the
   * earlier history is not enough, except the most recent group.
   *
   * `protected` so a subclass can replace it, for example to summarize the
   * removed history instead of dropping it.
   *
   * @param request - The original request with messages.
   * @param ctx - The context containing message history and token estimation.
   * @param usage - The current token usage.
   * @returns The trimmed array of messages.
   */
  protected forget(request: Request, ctx: Context<TContext, TMetadata>, usage?: Usage): Message[] {
    const model = getModel(request.model);
    // Calculate total tokens from usage structure
    const totalTokens = usage ? getTotalTokens(usage) : undefined;
    const contextWindow = model?.contextWindow ?? ctx.contextWindow ?? totalTokens;

    // We can't forget our past if we don't know the context window
    if (!contextWindow) {
      return request.messages;
    }

    // Calculate max input tokens allowed
    const maxOutput = request.maxTokens ?? ctx.maxOutputTokens ?? 4096; // Default completion buffer
    const maxInput = contextWindow - maxOutput;

    // ctx.messages structure: system -> (user -> assistant)[] -> user? -> assistant.tool_calls ->  tool[]
    
    // If we have any tokens defined, spread them out
    // If we have no tokens defined & estimateUsage, estimate them
    // If we have no tokens defined & no estimateUsage but we have usage.text.input, spread them out
    // If we have no tokens defined & no estimateUsage & no usage.text.input, we can't trim

    let messageTokens: number[] = [];
    const totalMessageTokens = request.messages.reduce((sum, t) => sum + (t.tokens || 0), 0);
    if (totalMessageTokens > 0) {
      const chunks: Message[][] = [];
      const chunkTokens: number[] = [];
      let currentChunk: Message[] = [];

      for (let i = request.messages.length - 1; i >= 0; i--) {
        const msg = request.messages[i];
        currentChunk.push(msg);
        if (msg.tokens) {
          chunks.unshift(currentChunk);
          chunkTokens.unshift(msg.tokens);
          currentChunk = [];
        }
      }
      if (currentChunk.length) {
        chunks[0].unshift(...currentChunk);
      }
      // Distribute tokens across messages in each chunk
      // If we have usage input tokens, we add them to the last chunk (usage.text.input - totalMessageTokens)
      if (usage) {
        const usageInputTokens = getInputTokens(usage);
        if (usageInputTokens > 0) {
          const overage = totalMessageTokens - usageInputTokens;
          if (overage > 0) {
            chunkTokens[chunkTokens.length - 1] += overage;
          }
        }
      }
      messageTokens = chunks.map((c, i) => c.map(() => chunkTokens[i] / c.length)).flat();
    } else if (ctx.estimateUsage) {
      for (const msg of request.messages) {
        const msgUsage = ctx.estimateUsage(msg);
        // Calculate total tokens from structured usage
        msg.tokens = getTotalTokens(msgUsage);
      }
      messageTokens = request.messages.map(m => m.tokens!);
    } else if (getInputTokens(usage) > 0) {
      // The whole prompt, cache reads and writes included (`text.input` alone leaves them out).
      const spreadTokens = getInputTokens(usage);
      const perMessage = Math.floor(spreadTokens / request.messages.length);
      messageTokens = request.messages.map(() => perMessage);
    } else {
      // we have no way to know token counts, so we can't trim
      return request.messages;
    }

    const totalMessageTokensFinal = messageTokens.reduce((sum, t) => sum + t, 0);
    if (totalMessageTokensFinal <= maxInput) {
      // No trimming needed
      return request.messages;
    }
    
    const removeTokens = totalMessageTokensFinal - maxInput;

    // Group the history: each message with the tool replies that follow it.
    const messages = request.messages;
    const groups: Array<{ start: number; end: number }> = [];
    for (let i = 0; i < messages.length; i++) {
      const last = groups[groups.length - 1];
      if (messages[i].role === 'tool' && last) {
        last.end = i + 1;
      } else {
        groups.push({ start: i, end: i + 1 });
      }
    }
    const lastUser = messages.findLastIndex(m => m.role === 'user');
    const finalGroup = groups[groups.length - 1];
    const removable = (group: { start: number }) => {
      const first = messages[group.start];
      return first.role !== 'system' && group.start !== lastUser && group !== finalGroup;
    };
    // Oldest first: the history before the last user message, then the tool loop after it.
    const order = groups.filter(removable);

    const removed = new Set<number>();
    let removesRemaining = removeTokens;
    for (const group of order) {
      if (removesRemaining <= 0) break;
      for (let i = group.start; i < group.end; i++) {
        removed.add(i);
        removesRemaining -= messageTokens[i] || 0;
      }
    }

    return messages.filter((_, i) => !removed.has(i));
  }
}

type ToolStatus = 'ready' | 'parsed' | 'invalid' | 'executing' | 'success' | 'error' | 'interrupted' | 'suspended';

/** A tool of a prompt's run with its definition. */
type ToolInfo<T> = {
  tool: T;
  definition: ToolDefinition;
  /** Found by `resolveTool` rather than declared. */
  resolved?: boolean;
};

/** A `resolveTool` lookup: the tool if found, and the event when this call made the lookup. */
type ToolLookup<T> = {
  info?: ToolInfo<T>;
  event?: ToolResolveEvent;
};

/** What a tool call needs for dynamic tool calling (`resolveTool`). */
type ToolResolving<T> = {
  /** Looks up a tool the request doesn't have (cached per run); absent without `resolveTool`. */
  lookup?: (name: string, called: string, call: ToolCall, via?: string) => Promise<ToolLookup<T>>;
  /** Whether the request this call answers sent the tool of this name. */
  sent: (name: string) => boolean;
};

type ToolExecution<T> = {
  toolCall: ToolCall;
  tool?: T;
  definition?: ToolDefinition;
  status: ToolStatus;
  /** The `toolResolve` event of a lookup this call made while parsing. */
  resolution?: ToolResolveEvent;
  /** Returns true exactly once after `resolution` is set. */
  emitResolve(): boolean;
  emitStart(): boolean;
  emitOutput(): boolean;
  emitError(): boolean;
  emitInterrupt(): boolean;
  emitSuspend(): boolean;
  /** Returns true exactly once after the arg-parse fallback ran a
   *  repair attempt. Lets the surrounding prompt loop emit a
   *  `toolArgRepairAttempt` telemetry event regardless of outcome
   *  (we WANT visibility into model misbehavior; the prior name
   *  `emitRepaired` suggested success-only, which was wrong). */
  emitRepairAttempt(): boolean;
  /** For a call to the request's dispatcher: picks the tool its arguments
   *  name (once they're in). True when the call has its tool. */
  resolveDispatched(): boolean;
  parse: () => Promise<ToolExecution<T>>;
  /** Parses, works out the call's claims, waits for the earlier calls in the
   *  batch they conflict with, then starts the call (status `executing`)
   *  unless something ruled it out meanwhile: it was skipped, its batch was
   *  released, or the signal aborted while it waited. Settles either way. */
  begin: () => Promise<ToolExecution<T>>;
  /** Begins the call and, if it started, runs it to its outcome. */
  run: () => Promise<ToolExecution<T>>;
  /** The call's claims once worked out, or none once the call settles
   *  without them (it was invalid, skipped, or never began). */
  claimed: Promise<ToolClaims>;
  /** Resolves once the call can no longer be running: it finished, failed
   *  before starting, was skipped, or its batch was released. */
  settled: Promise<void>;
  /** Settles the call. A call released before it started never starts.
   *  Idempotent; every call in a batch is released when the batch ends. */
  release(): void;
  args?: any;
  result?: any;
  /** The value actually presented to the model for this tool's
   *  `role: 'tool'` message. Equal to `result` unless the owning prompt's
   *  `onToolResult` transformer changed it. Only set once the tool reaches
   *  `success` (transforms run on success results only in v1). */
  toModel?: any;
  /** Set when the call was valid but deliberately not run because another
   *  call in the same batch was invalid, such as a call to an unknown tool (the batch is skipped and
   *  the model retries). Its reply then tells the model to call it again,
   *  rather than claiming the request was cancelled. */
  skipped?: boolean;
  /** Why the call failed: a `ToolInputError` the model caused (its
   *  `rawArgs` keep the untruncated arguments for log post-mortems) or a
   *  `ToolExecutionError` from the tool's own code. */
  error?: ToolFailure;
  /** Diagnostic info from the parse-fallback when it ran a repair
   *  attempt. `fields` lists which top-level string fields were
   *  JSON.parse-d; `success` says whether the schema accepted the
   *  repaired value (false → original error was rethrown). */
  repairAttempt?: { fields: ReadonlyArray<string>; success: boolean };
}

/**
 * The JSON of a structured answer: the whole reply, or the outermost
 * object in it (a reply fenced or wrapped in prose, as in prompt-text
 * delivery).
 */
function parseAnswer(content: string): unknown {
  const text = content.trim();
  try {
    return JSON.parse(text);
  } catch (e) {
    const extracted = extractJSONObject(content);
    if (!extracted || extracted === text) {
      throw e;
    }
    return JSON.parse(extracted);
  }
}

/**
 * Whether two schema targets name the same schema.
 */
function sameTarget(a: SchemaTarget, b: SchemaTarget): boolean {
  return a.kind === 'tool' && b.kind === 'tool' ? a.name === b.name : a.kind === b.kind;
}

function once<R>(fn: () => Promise<R>): () => Promise<R> {
  let promise: Promise<R>;
  return () => {
    if (!promise) {
      promise = fn();
    }
    return promise;
  };
}

/**
 * A promise with its resolver. Resolving again does nothing.
 */
function latch<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

/**
 * Waits until every earlier call in the batch whose claims conflict with
 * these claims has settled. Only earlier calls are waited for, so waiting
 * never deadlocks and conflicting calls run in model order. Returns whether
 * anything was waited for.
 */
async function waitForConflicts(claims: ToolClaims, earlier: readonly ToolExecution<AnyTool>[]): Promise<boolean> {
  // A call that runs alone conflicts with every earlier call whatever it
  // claims, and a tool that declares no claims claims nothing, so in both
  // cases there's no need to wait for the earlier call's claims.
  const alone = claims.includes(ALL_CLAIMS);
  let waited = false;
  for (const prior of earlier) {
    let priorClaims = NO_CLAIMS;
    if (!alone && prior.tool?.hasParallelClaims) {
      waited = true;
      priorClaims = await prior.claimed;
    }
    if (claimsConflict(claims, priorClaims)) {
      waited = true;
      await prior.settled;
    }
  }
  return waited;
}

/**
 * The tool arguments inside a dispatcher call's (`{ tool, args }`), as JSON
 * text; the call's own text when they can't be read.
 */
function dispatchedArgs(args: string): string {
  try {
    let inner = (JSON.parse(args) as { args?: unknown })?.args;
    if (typeof inner === 'string') {
      try {
        inner = JSON.parse(inner);
      } catch {
        // Left as the string: it fails to parse as the tool's arguments.
      }
    }
    return JSON.stringify(inner ?? {});
  } catch {
    return args;
  }
}

/**
 * A resolved tool's arguments as TypeScript, for the model that called it
 * without having seen its schema.
 */
function toolSignature(plan: RequestPlan, definition: ToolDefinition): string {
  let typescript: string;
  try {
    typescript = plan.get(definition.name as never).rendered.typescript();
  } catch {
    return '';
  }
  const about = definition.description ? `// ${definition.description.trim().replace(/\n/g, '\n// ')}\n` : '';
  return `\n\n${definition.name} is not in your tool list, so here are its arguments (TypeScript):\n\`\`\`ts\n${about}${typescript}\n\`\`\``;
}

function emitter() {
  const emitter = {
    called: false,
    ready: false,
    emit: () => {
      const emit = emitter.ready && !emitter.called;
      if (emit) {
        emitter.called = true;
      }
      return emit;
    },
  };
  return emitter;
}

function newToolExecution<T extends AnyTool>(
  ctx: Context<any, any>,
  toolCall: ToolCall,
  toolInfo?: ToolInfo<T>,
  validationErrorMaxLength?: number,
  // Pluggable truncator — the owning Prompt instance forwards its
  // (overridable) `truncateValidationError` method here so a subclass
  // can change how tool-arg parse errors are formatted without having
  // to fork the whole prompt loop.
  truncate?: (message: string, max?: number) => string,
  // Optional per-prompt result transformer (PromptInput.onToolResult),
  // pre-bound by the loop to build the discriminated event (tool name,
  // ctx, request) so this function only needs to feed it the raw result
  // and parsed args. Runs on the SUCCESS path only, INSIDE run() before
  // the tool is marked `success` / its output emitter is armed — so the
  // presented value lands on `toModel` and any throw converts the slot to
  // a normal tool error (correct events + preserved pairing). Absent ⇒
  // `toModel` is just the raw result.
  present?: (tool: T, result: any, args: any) => unknown | Promise<unknown>,
  // Optional per-prompt tool interceptor (PromptInput.onToolIntercept),
  // pre-bound by the loop with the matched Tool instance + ctx so this
  // function only needs the parsed args and the tool call. Runs INSIDE run() BEFORE the tool's
  // own handler. A returned VALUE short-circuits and becomes `result` (the
  // handler is skipped, then the normal present/success path runs). Returning
  // `false`/`undefined` means "not intercepted" — the real handler runs. A
  // throw is NOT caught here: it propagates to run()'s catch and is routed
  // identically to a throw from the handler (PromptSuspend ⇒ suspended,
  // ToolInterrupt ⇒ interrupted, anything else ⇒ tool error). Absent ⇒ the
  // handler always runs.
  intercept?: (tool: T, args: any, call: ToolCall) => unknown | false | Promise<unknown | false>,
  // The calls the model made before this one in the same batch, in model
  // order: the only calls this one may wait for (ToolInput.parallelClaims).
  earlier: readonly ToolExecution<T>[] = [],
  // The plan the request was sent with: the call is decoded through it.
  plan?: RequestPlan,
  // For a call to the plan's dispatcher: the prompt's tool by the name the
  // call's arguments pick.
  dispatchTo?: (name: string) => ToolInfo<T> | undefined,
  // Dynamic tool calling: looks up a dispatched call's tool the prompt
  // doesn't have, and says which tools the request sent.
  resolving?: ToolResolving<T>,
) {
  // The context the call runs with, which its claims are worked out with too.
  const callCtx = { ...ctx, toolCallId: toolCall.id };
  const claimed = latch<ToolClaims>();
  const settled = latch<void>();
  let released = false;
  const start = emitter();
  const output = emitter();
  const error = emitter();
  const interrupt = emitter();
  const suspend = emitter();
  const repairAttempt = emitter();
  const resolveEmitter = emitter();
  // The tool name a dispatcher call's arguments pick, as the model wrote it.
  let picked: string | undefined;

  if (!toolInfo && !dispatchTo) {
    error.ready = true;
  }

  const execution: ToolExecution<T> = {
    toolCall: toolCall,
    tool: toolInfo?.tool,
    definition: toolInfo?.definition,
    status: toolInfo || dispatchTo ? 'ready' : 'error',
    error: toolInfo || dispatchTo ? undefined : new ToolInputError(toolCall.name, `Tool not found: ${toolCall.name}`),
    resolveDispatched: () => {
      if (toolInfo || !dispatchTo) {
        return !!toolInfo;
      }
      let named: unknown;
      try {
        named = (JSON.parse(execution.toolCall.arguments) as { tool?: unknown })?.tool;
      } catch {
        return false;
      }
      if (typeof named !== 'string') {
        return false;
      }
      picked = named;
      const name = plan?.has(named) ? plan.get(named as never).requestedName : named;
      toolInfo = dispatchTo(name);
      if (toolInfo) {
        execution.tool = toolInfo.tool;
        execution.definition = toolInfo.definition;
      }
      return !!toolInfo;
    },
    emitStart: start.emit,
    emitOutput: output.emit,
    emitError: error.emit,
    emitInterrupt: interrupt.emit,
    emitSuspend: suspend.emit,
    emitRepairAttempt: repairAttempt.emit,
    emitResolve: resolveEmitter.emit,
    parse: once(async () => {
      // Already ran or failed earlier?
      if (execution.status !== 'ready') {
        return execution;
      }
      const rawArgs = execution.toolCall.arguments;
      const isEmpty = !rawArgs || rawArgs.trim() === '';
      const args = isEmpty ? '{}' : rawArgs;
      execution.resolveDispatched();
      if (!toolInfo && dispatchTo && picked !== undefined && resolving?.lookup) {
        // A dispatcher call picking a tool the prompt doesn't have: ask
        // `resolveTool`, as for a direct call.
        const name = plan?.has(picked) ? plan.get(picked as never).requestedName : picked;
        const found = await resolving.lookup(name, picked, execution.toolCall, toolCall.name);
        if (found.event) {
          execution.resolution = found.event;
          resolveEmitter.ready = true;
        }
        if (found.info) {
          toolInfo = found.info;
          execution.tool = toolInfo.tool;
          execution.definition = toolInfo.definition;
        }
      }
      if (!toolInfo) {
        // A dispatcher call whose `tool` names no tool of the prompt: the
        // plan says what went wrong (and the nearest name).
        let message = `Tool not found: ${toolCall.name}`;
        try {
          const decoded = plan?.decodeCall(toolCall.name, JSON.parse(args));
          if (decoded && !decoded.ok) message = decoded.message;
        } catch (e: any) {
          message = `Error parsing tool arguments: ${e.message}`;
        }
        execution.status = 'invalid';
        execution.error = new ToolInputError(toolCall.name, message, args);
        error.ready = true;
        return execution;
      }
      // How the call decodes: through the plan its request was sent with,
      // or, for a resolved tool that plan doesn't have (or one called by
      // another name), through the tool's own plan. The model never saw the
      // schema of a resolved tool the request didn't send, so a bad call
      // is shown the tool's arguments.
      let decodePlan = plan ?? toolInfo.definition.plan;
      let callName = toolCall.name;
      let callArgs = args;
      let signature = '';
      if (toolInfo.resolved) {
        const written = dispatchTo ? picked : toolCall.name;
        if (!(decodePlan?.has(toolInfo.tool.name) && written === toolInfo.tool.name)) {
          decodePlan = planRequest({ tools: [{ ...toolInfo.definition }], errorFormat: ctx.errorFormat });
          callName = toolInfo.tool.name;
          if (dispatchTo) {
            callArgs = dispatchedArgs(args);
          }
          if (!resolving?.sent(toolInfo.tool.name)) {
            signature = toolSignature(decodePlan, toolInfo.definition);
          }
        }
      }
      if (execution.toolCall.invalid !== undefined) {
        // A relaying provider decoded the call already and says what was wrong.
        execution.status = 'invalid';
        const formatted = `Error parsing tool arguments: ${execution.toolCall.invalid}${signature}`;
        execution.error = new ToolInputError(toolCall.name, truncate ? truncate(formatted, validationErrorMaxLength) : formatted, args);
        error.ready = true;
        return execution;
      }
      try {
        execution.args = await toolInfo!.tool.parse(
          ctx,
          callArgs,
          decodePlan,
          (info) => {
            // String-encoded-field fallback ran a repair attempt
            // (success OR failure). Stash the outcome so the outer
            // loop can emit `toolArgRepairAttempt`. Keeping failures
            // visible matters as much as successes — they tell us the
            // model double-encoded AND the inner content was also
            // bad, which is a different bug than either alone.
            execution.repairAttempt = info;
            repairAttempt.ready = true;
          },
          { name: callName },
        );
        execution.status = 'parsed';
      } catch (e: any) {
        execution.status = 'invalid';
        // Distinguish "model sent no arguments at all" from "model sent
        // bad arguments". The former is usually a streaming-relay issue
        // (OpenRouter/Anthropic) or a genuine model gaffe — calling it
        // out by name in the error gives the model a clearer cue to
        // fix itself on the retry turn instead of repeating the empty
        // call. The latter (bad arguments) keeps its original schema /
        // JSON.parse message, which already names the offending field.
        // A schema error already shows the model its own arguments.
        const reason = isEmpty
          ? `the tool was called with NO arguments. The schema requires arguments — re-call this tool with the required fields populated. Validation: ${e.message}`
          : e instanceof SchemaParseError ? e.message : `${e.message}, args: ${args}`;
        const formatted = `Error parsing tool arguments: ${reason}${signature}`;
        // The untruncated raw args go alongside the truncated model-facing
        // message so the diagnostic log gets the full payload.
        execution.error = new ToolInputError(
          toolCall.name,
          truncate ? truncate(formatted, validationErrorMaxLength) : formatted,
          args,
        );
        error.ready = true;
      }

      return execution;
    }),
    claimed: claimed.promise,
    settled: settled.promise,
    release: () => {
      released = true;
      claimed.resolve(NO_CLAIMS);
      settled.resolve();
    },
    begin: once(async (): Promise<ToolExecution<T>> => {
      try {
        await execution.parse();
        if (execution.status !== 'parsed') {
          return execution;
        }
        let claims: ToolClaims;
        try {
          claims = await toolInfo!.tool.claims(execution.args, callCtx);
        } catch (e: any) {
          // A broken claims function fails this call alone, like a throw
          // from the tool's own code.
          execution.status = 'error';
          execution.error = new ToolExecutionError(toolCall.name, `Error working out tool claims: ${e.message}, args: ${JSON.stringify(execution.args)}`, e);
          error.ready = true;
          return execution;
        }
        claimed.resolve(claims);
        const waited = await waitForConflicts(claims, earlier);
        // Waiting never starts anything. Once the wait is over the call
        // starts only if nothing ruled it out meanwhile: skipping marks a
        // waiting call (still 'parsed') skipped, a released batch has
        // already answered it, and after an abort a call that had to wait
        // stays unstarted, like the unstarted calls of a sequential batch.
        if (execution.skipped || released || (waited && ctx.signal?.aborted)) {
          return execution;
        }
        execution.status = 'executing';
        start.ready = true;
        return execution;
      } finally {
        if (execution.status !== 'executing') {
          execution.release();
        }
      }
    }),
    run: once(async (): Promise<ToolExecution<T>> => {
      await execution.begin();
      if (execution.status !== 'executing') {
        return execution;
      }
      try {
        // Optional per-prompt interceptor (PromptInput.onToolIntercept) runs
        // BEFORE the tool's own handler. A returned value SHORT-CIRCUITS — it
        // becomes the result and the handler never runs. `false`/`undefined`
        // means "not intercepted": fall through to the real handler. A throw
        // is intentionally NOT caught here — it flows to the catch below and
        // is routed exactly like a throw from the handler (ToolInterrupt ⇒
        // interrupted, PromptSuspend ⇒ suspended, else ⇒ tool error).
        const intercepted = intercept ? await intercept(toolInfo!.tool, execution.args, execution.toolCall) : false;
        execution.result = intercepted === false || intercepted === undefined
          ? await resolve(toolInfo!.tool.run(execution.args, callCtx))
          : intercepted;
        // Tool ran successfully. Apply the optional per-prompt result
        // transformer BEFORE marking success / arming the output emitter,
        // so the `toolOutput` event carries the presented `toModel` and the
        // paired `role: 'tool'` content reflects it. A handler that THROWS
        // is treated exactly like a tool error for this slot — the raw
        // `result` stays on the executor (get('tools') / streamTools keep
        // it) while the model-facing channel emits the error, preserving
        // the tool_call ↔ role:'tool' pairing guarantee.
        try {
          execution.toModel = present ? await present(toolInfo!.tool, execution.result, execution.args) : execution.result;
        } catch (e: any) {
          execution.status = 'error';
          execution.error = new ToolExecutionError(toolCall.name, `Error transforming tool result: ${e.message}`, e);
          error.ready = true;
          return execution;
        }
        execution.status = 'success';
        output.ready = true;
      } catch (e: any) {
        if (e instanceof PromptSuspend) {
          execution.status = 'suspended';
          suspend.ready = true;
        } else if (e instanceof ToolInterrupt) {
          execution.status = 'interrupted';
          interrupt.ready = true;
        } else {
          execution.status = 'error';
          execution.error = new ToolExecutionError(toolCall.name, `Error executing tool: ${e.message}, args: ${JSON.stringify(execution.args)}`, e);
          error.ready = true;
        }
      } finally {
        execution.release();
      }

      return execution;
    }),
  };

  return execution;
};


