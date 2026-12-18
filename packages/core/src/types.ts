import type { Bound, ErrorFormatInput, RenderedRequest } from "@aeye/schema";
import { Resolved } from "./common.js";
import { AnyPrompt, PromptEvent, ToolResolution, ToolResolveInfo } from "./prompt.js";

/**
 * Utility type for representing tuples (arrays with at least zero elements).
 *
 * @template T - The element type of the tuple.
 */
export type Tuple<T> = [] | [T, ...T[]];

/**
 * Simplifies complex intersection types into a flat, readable type.
 * Useful for improving TypeScript hints and error messages.
 *
 * @template T - The type to simplify
 */
export type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * Overrides properties in TBase with those from TOverride.
 *
 * @template TBase - The base type.
 * @template TOverride - The type with properties to override.
 */
export type Extend<TBase, TOverride> = TBase & TOverride; // Simplify<TBase & Omit<TOverride, keyof TBase>>;

/**
 * T plus any extra properties.
 */
export type Plus<T> = T & { [P in PropertyKey]: P extends keyof T ? T[P] : any };

/**
 * Extracts the required keys from an object type.
 *
 * @template T - The object type to extract required keys from.
 */
export type RequiredKeys<T> = {
  [K in keyof T]-?: {} extends Pick<T, K> ? never : K
}[keyof T];

/**
 * Converts function parameters into optional arguments if they have no required keys.
 * This allows methods to accept optional parameters elegantly.
 *
 * @template P - The parameter tuple type.
 * @example
 * function<A, B, C>(...[a, b, c]: OptionalParams<[A, B, C]>): void
 */
export type OptionalParams<P> = 
  P extends []
    ? []
    : P extends [infer F]
      ? RequiredKeys<F> extends never ? [param?: F] : [param: F]
      : P extends [...infer F, infer R]
        ? RequiredKeys<R> extends never
          ? [...OptionalParams<F>, param?: R]
          : [...F, R]
        : never;

/**
* The base interface for AI components.
* 
* @template TName - The name of the component, typed for inference in parent components.
* @template TInput - The input type for the component.
* @template TOutput - The output type for the component.
* @template TContext - The context type needed for the component's operation.
* @template TMetadata - The metadata type needed during execution/streaming.
*/
export interface Component<
  TContext = {},
  TMetadata = {},
  TName extends string = string,
  // Widened from `object` to `unknown`: a component's input is the DECODED
  // value (a codec may decode to a class instance or other non-plain
  // object), so `TInput` stays permissive. Default stays `{}`.
  TInput extends unknown = {},
  TOutput = string,
  TRefs extends Tuple<ComponentCompatible<TContext, TMetadata>> = [],
> {

  /**
   * The component kind/type. Base kinds are prompt, tool, and agent.
   */
  kind: string;
  
  /**
  * The name of the component. Typed so parent components can infer child component names.
  */
  name: TName;
  
  /**
  * A brief description of the component.
  * 
  * This may or may not be used directly by the component or its parents, but is useful for documentation and understanding the component's purpose.
  */
  description: string;
  
  /**
  * References to other components that this component depends on.
  * 
  * Useful for understanding the potential hierarchy or graph of components.
  */
  refs: TRefs;
  
  /**
  * Executes the component with the given context and input.
  * 
  * @param ctx - The context for the component's operation.
  * @param input - The input for the component.
  * @returns A promise that resolves to the output of the component.
  */
  run<
    TRuntimeContext extends TContext,
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(...[input, ctx]: OptionalParams<[TInput, TCoreContext]>): TOutput;

  /**
   * Determines if the component is applicable in the given context.
   * 
   * @param ctx - The context to check applicability against.
   */
  applicable<
    TRuntimeContext extends TContext,
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(...[ctx]: OptionalParams<[TCoreContext]>): Promise<boolean>;

  /**
   * Returns metadata for the component based on the input and context.
   * Metadata is typically used during execution/streaming to provide additional context.
   * 
   * @param input - The input for the component.
   * @param ctx - The context for the component's operation.
   * @returns The metadata for the component.
   */
  metadata(): TMetadata;
  metadata<
    TRuntimeContext extends TContext,
    TRuntimeMetadata extends TMetadata,
    TCoreContext extends Context<TRuntimeContext, TRuntimeMetadata>,
  >(input?: TInput, ctx?: TCoreContext): TMetadata | Promise<TMetadata>;
}

/**
 * A type representing a tuple of AI components that are all compatible with the given context and metadata.
 */
export type ComponentTuple<TContext, TMetadata, TComponents extends Tuple<AnyComponent>> = TComponents & {
  [K in keyof TComponents]: TComponents[K] extends Component<infer U, infer V, any, any, any, any>
    ? TContext extends U
      ? TMetadata extends V
        ? TComponents[K]
        : never
      : never
    : never
};

/**
 * A type representing any AI component that is compatible with the given context and metadata.
 */
export type ComponentCompatible<TContext, TMetadata> = AnyComponent extends infer R
  ? R extends Component<infer U extends TContext, infer V extends TMetadata, any, any, any, any>
    ? Component<U, V, any, any, any, any>
    : never
  : never;

// Component<TContext, TMetadata, any, any, any, any>;

/**
 * A type representing any AI component.
 */
export type AnyComponent = Component<any, any, any, any, any, any>;

/**
 * Extracts contact type from a given AI component.
 */
export type ComponentContext<C extends AnyComponent> = C extends Component<infer TContext, infer t0, infer t1, infer t2, infer t3, infer t4> ? TContext : {};

/**
 * Extracts metadata type from a given AI component.
 */
export type ComponentMetadata<C extends AnyComponent> = C extends Component<infer t0, infer TMetadata, infer t1, infer t2, infer t3, infer t4> ? TMetadata : {};

/**
 * Extracts input type from a given AI component.
 */
export type ComponentInput<C extends AnyComponent> = C extends Component<infer t0, infer t1, infer t2, infer TInput, infer t3, infer t4> ? TInput : never;

/**
 * Extracts output type from a given AI component.
 */
export type ComponentOutput<C extends AnyComponent> = C extends Component<infer t0, infer t1, infer t2, infer t3, infer TOutput, infer t4> ? TOutput : never;

/**
 * Extracts refs type from a given AI component.
 */
export type ComponentRefs<C extends AnyComponent> = C extends Component<infer t0, infer t1, infer t2, infer t3, infer t4, infer TRefs> ? TRefs : never;

/**
 * True when T is `any`.
 */
type IsAny<T> = 0 extends (1 & T) ? true : false;

/**
 * The components a component (or each component of a union) references directly.
 * A component whose refs are untyped (`any`, as on `AnyComponent`) may run any component, so it gives `AnyComponent`.
 */
export type ComponentChildren<C> = C extends Component<any, any, any, any, any, infer TRefs>
  ? IsAny<TRefs> extends true ? AnyComponent : TRefs[number]
  : never;

/**
 * Like ComponentChildren, but leaves out untyped refs so the walk below has nothing endless to follow.
 */
type TypedChildren<C> = C extends Component<any, any, any, any, any, infer TRefs>
  ? IsAny<TRefs> extends true ? never : TRefs[number]
  : never;

/**
 * `AnyComponent` for each component whose refs are untyped, otherwise never.
 */
type UntypedRefs<C> = C extends Component<any, any, any, any, any, infer TRefs>
  ? IsAny<TRefs> extends true ? AnyComponent : never
  : never;

/**
 * Walks the component tree one level at a time (breadth first), gathering every component it meets.
 *
 * Written tail-recursive with a level counter on purpose: the earlier form
 * (`C | TRefs[number] | ComponentsAll<TRefs[number]>`) never ended for `AnyComponent`
 * (its refs are `any`, so it recursed into itself), which gave consumers TS2589
 * "Type instantiation is excessively deep and possibly infinite" on `Events<AnyComponent>`
 * and on `withEvents({...})` without a type argument. The result is still the plain union of
 * the exact component types, so checking `component.name` narrows to the specific component.
 */
type CollectComponents<TLevel, TFound, TDepth extends unknown[]> =
  [TLevel] extends [never]
    ? TFound
    : TDepth['length'] extends 64
      ? TFound | TLevel | AnyComponent
      : CollectComponents<
          TypedChildren<TLevel>,
          TFound | TLevel | UntypedRefs<TLevel>,
          [...TDepth, 0]
        >;

/**
 * All components referenced directly or indirectly by a given component, including itself.
 */
export type ComponentsAll<C extends AnyComponent> = IsAny<C> extends true
  ? AnyComponent
  : CollectComponents<C, never, []>;

/**
 * Extracts the names of a tuple of components.
 */
export type Names<T extends Tuple<AnyComponent>> = 
  T extends Tuple<infer C extends Component<infer t0, infer t1, infer TName, infer t2, infer t3, infer t4>>
    ? TName
    : never;

/**
 * Function type for executing AI requests synchronously (non-streaming).
 *
 * @template TContext - The context type for the request.
 * @template TMetadata - The metadata type for the request.
 * @param request - The AI request parameters.
 * @param context - The context for the request.
 * @param metadata - Optional metadata for the request.
 * @param signal - Optional abort signal for cancellation.
 * @returns A promise resolving to the complete AI response.
 */
export type Executor<
  TContext,
  TMetadata
> = <TRuntimeContext extends TContext, TRuntimeMetadata extends TMetadata>(request: Request, context: TRuntimeContext, metadata?: TRuntimeMetadata, signal?: AbortSignal) => Promise<Response>;

/**
 * Function type for executing AI requests with streaming support.
 *
 * @template TContext - The context type for the request.
 * @template TMetadata - The metadata type for the request.
 * @param request - The AI request parameters.
 * @param context - The context for the request.
 * @param metadata - Optional metadata for the request.
 * @param signal - Optional abort signal for cancellation.
 * @returns An async generator yielding response chunks and returning the final response.
 */
export type Streamer<
  TContext,
  TMetadata
> = <TRuntimeContext extends TContext, TRuntimeMetadata extends TMetadata>(request: Request, context: TRuntimeContext, metadata?: TRuntimeMetadata, signal?: AbortSignal) => AsyncGenerator<Chunk, Response>;

/**
* The context type for AI components, combining TContext and the inputs this AI system requires to operate.
*/
export type Context<TContext, TMetadata> = TContext & 
{
  /**
   * Messages in the context
   */
  messages?: Message[];

  /**
  * Executor and Streamer for this context
  */
  execute?: Executor<TContext, TMetadata>;
  
  /**
  * Streamer for this context
  */
  stream?: Streamer<TContext, TMetadata>;

  /**
   * An optional AbortSignal to cancel operations.
   */
  signal?: AbortSignal;

  /**
   * An optional function to estimate usage for a message. 
   * 
   * This handles non-text data types (images, audio, files) more accurately than just token counting.
   * If this is not provided, and the message has no tokens - it will use the average available tokens per message.
   * 
   * @param message - The message to estimate usage for.
   * @returns The estimated usage statistics.
   */
  estimateUsage?: (message: Message) => Usage | undefined;

  /**
   * The default number of completion tokens to reserve when calculating available prompt tokens.
   */
  maxOutputTokens?: number;

  /**
   * The context window size restriction to impose, if any.
   */
  contextWindow?: number;

  /** 
   * Number of attempts to get the output in the right format and to pass validation. Defaults to 2. 
   */
  outputRetries?: number;

  /** 
   * Number of attempts that will be made to forget context messages of the past in order to complete the request. Defaults to 1.
   */
  forgetRetries?: number;

  /**
   * How many times a text answer cut off at the output token limit is continued from where it stopped. Defaults to 0:
   * the cut-off text is the answer.
   */
  continueRetries?: number;

  /**
   * Number of attempts to retry tool calls upon failure. Defaults to 2.
   */
  toolRetries?: number;

  /**
   * How bad tool arguments and outputs are told to the model in this
   * context's requests (a detail level or the full options); a tool's or
   * prompt's own `errorFormat` wins over it. Default `'full'`.
   */
  errorFormat?: ErrorFormatInput;

  /**
   * The steps a prompt takes, in order, when a provider rejects a schema.
   * Defaults to `SCHEMA_FALLBACKS`.
   */
  schemaFallbacks?: readonly SchemaFallback[];

  /**
   * The user message a prompt adds when there's no conversation: Anthropic,
   * Bedrock and some OpenRouter hosts reject a request without a user turn.
   * The prompt itself stays the system message, keeping its authority.
   * Defaults to `DEFAULT_USER_TURN`.
   */
  userTurn?: string;

  /**
   * Finds a tool the model called that the request doesn't have, for every
   * prompt run with this context ("dynamic tool calling"); a prompt's own
   * `resolveTool` wins over it. See `PromptInput.resolveTool`.
   */
  resolveTool?(
    name: string,
    ctx: Context<TContext, TMetadata>,
    info: ToolResolveInfo,
  // The tool is loosely typed so the context stays assignable across
  // context types (a component's runtime context extends its own).
  ): ToolResolution<any, any> | undefined | Promise<ToolResolution<any, any> | undefined>;

  /**
   * The current instance of the component being executed, if any.
   */
  instance?: Instance<any>;

  /**
   * A custom component runner that can override how components are executed.
   */
  runner?: Runner;

  /**
   * The tool call ID of the currently executing tool, if any.
   * This is set automatically by the prompt loop before invoking a tool's call function,
   * allowing the tool to reference its own ID (e.g. when throwing PromptSuspend).
   */
  toolCallId?: string;
}

/**
 * A custom component runner that can override how components are executed.
 * 
 * @param component - The component to run.
 * @param ctx - The context for the component's operation.
 * @param input - The input for the component.
 * @param getOutput - A function that returns the output of the component.
 * @returns 
 */
export type Runner = <
  TComponent extends AnyComponent,
  TContext extends ComponentContext<TComponent>,
  TMetadata extends ComponentMetadata<TComponent>,
  TCoreContext extends Context<TContext, TMetadata>,
  >(
  component: TComponent, 
  input: ComponentInput<TComponent>, 
  ctx: TCoreContext, 
  getOutput: (ctx: TCoreContext, events?: Events<TComponent>) => ComponentOutput<TComponent>
) => ComponentOutput<TComponent>

/**
 * A resource that can be converted to a URL, Base64 string, text, or Readable.
 */
export type Resource = 
 | string // plain text, or data URL, or http(s) URL, or file:// URL
 | AsyncIterable<Uint8Array> // fs.ReadStream, ReadableStream
 | Blob // File
 | Uint8Array 
 | URL
 | ArrayBuffer
 | DataView
 | Buffer
 | { blob(): Promise<Blob> | Blob }
 | { url(): string }
 | { read(): Promise<ReadableStream> | ReadableStream }
;

/**
 * Reasoning details.
 */
export interface ReasoningDetail {
  /** Unique identifier of the reasoning if any */
  id?: string | null;
  /** The type of reasoning detail. */
  type: string;
  /** The format */
  format: string;
  /** The index */
  index?: number;
  /** The summary if the type is summary */
  summary?: string;
  /** The text if the type is text */
  text?: string;
  /** The optional signature if the type is text */
  signature?: string;
  /** The encrypted payload if the type is encryped */
  data?: string;
}

/**
 * Reasoning information.
 */
export interface Reasoning {
  /** The accumulated reasoning */
  content?: string | null;
  /** Detailed reasoning steps */
  details?: ReasoningDetail[];
  /** The provider that produced the reasoning. Signed and encrypted details are bound to it, so only it gets them back. */
  provider?: string;
}

/**
 * The role of a message in a conversation with an AI system.
 */
export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * Represents a message in a conversation with an AI system.
 * Messages can come from different roles and contain various types of content.
 */
export interface Message
{
  /** The role of the message sender */
  role: MessageRole;
  /** Content can be a simple string or an array of structured content parts */
  content: string | MessageContent[];
  /** Number of tokens in the content, if known. Used for automatic trimming when token limits are exceeded. */
  tokens?: number;
  /** Optional name of the sender for the given role */
  name?: string;
  /** Used for tool call results (when role='tool') */
  toolCallId?: string;
  /** Set on a tool result that reports a failure, naming who caused it */
  failure?: ErrorKind;
  /** Used to acknowledge an assistant is running tools (when role='assistant') */
  toolCalls?: ToolCall[];
  /** Used for refusals (when role='assistant') */
  refusal?: string;
  /** Original reasoning in an assistant response */
  reasoning?: Reasoning;
  /** Used to pass cache data along with the message */
  cache?: Record<string, any>;
}

/**
 * The type of content within a message.
 */
export type MessageContentType = 'text' | 'image' | 'file' | 'audio' | 'video';

/**
 * How closely a model should look at an image or document.
 * `original` keeps the source resolution where the provider supports it.
 */
export type ContentDetail = 'auto' | 'low' | 'high' | 'original';

/**
 * Structured content part within a message.
 * Supports multiple content types including text, images, files, audio, and video.
 */
export interface MessageContent
{
  /** The type of content */
  type: MessageContentType;
  /** The actual content data */
  content: Resource;
  /** Format of the content if known (e.g., 'png', 'mp3', 'pdf') */
  format?: string;
  /** File name shown to the model, for file content */
  name?: string;
  /** How closely the model should look at image or file content */
  detail?: ContentDetail;
  /** Marks the end of a reusable prompt prefix the provider should cache */
  cacheBreakpoint?: boolean;
}

/**
 * Audio encodings shared by speech synthesis and audio output.
 */
export type AudioFormat = 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm';

/**
 * Modalities a chat model can be asked to produce.
 */
export type OutputModality = 'text' | 'image' | 'audio';

/**
 * Voice and encoding for audio produced by a chat model.
 */
export interface AudioOutput
{
  /** Voice name or custom voice id */
  voice: string;
  /** Audio encoding, provider default when omitted */
  format?: AudioFormat;
}

/**
 * A tool the provider runs itself, as opposed to a `ToolDefinition` the
 * caller executes. Providers that can't run a given type reject the request.
 */
export type HostedTool =
  | { type: 'web_search'; maxResults?: number; allowedDomains?: string[]; blockedDomains?: string[] }
  | { type: 'web_fetch' }
  | { type: 'file_search'; vectorStoreIds: string[]; maxResults?: number }
  | { type: 'code_interpreter' }
  | { type: 'image_generation' }
  | { type: 'mcp'; label: string; url: string; headers?: Record<string, string>; allowedTools?: string[] };

/**
 * The kinds of hosted tools.
 */
export type HostedToolType = HostedTool['type'];

/**
 * A source the model cited in its response.
 */
export interface Citation
{
  /** Source URL */
  url: string;
  /** Source title */
  title?: string;
  /** First character of the cited span in the response content */
  start?: number;
  /** Character after the last of the cited span in the response content */
  end?: number;
}

/**
 * An image produced by a model, as a URL or base64 data.
 */
export interface GeneratedImage
{
  url?: string;
  b64_json?: string;
  /** The prompt the provider actually used, if it rewrote it */
  revisedPrompt?: string;
}

/**
 * Audio produced by a chat model. Streaming chunks each carry the next part,
 * which `accumulateAudio` joins.
 */
export interface GeneratedAudio
{
  /** Provider id for referencing this audio in later turns */
  id?: string;
  /** Base64 encoded audio */
  data?: string;
  /** Transcript of the audio */
  transcript?: string;
  /** Audio encoding */
  format?: AudioFormat;
}

/**
 * A moderation verdict for one side of a request.
 */
export interface ModerationResult
{
  /** Whether any category was flagged */
  flagged: boolean;
  /** The flagged categories */
  categories: string[];
}

/**
 * Moderation verdicts for a request's input and the generated output.
 */
export interface Moderation
{
  input?: ModerationResult;
  output?: ModerationResult;
}

/**
 * Defines a tool that can be called by the AI system.
 * Tools extend the AI's capabilities by allowing it to interact with external systems.
 */
export interface ToolDefinition
{
  /** Tool name, must be unique within the request */
  name: string;
  /** Description of what the tool does */
  description?: string;
  /**
   * The tool's argument schema, bound for this call (an `a` schema). The
   * provider renders it for the model with the rest of the request
   * (`prepareRequest`); the prompt decodes the call through the same plan.
   */
  parameters: Bound<any>;
  /**
   * Strict-mode policy. See `ToolInput.strict` JSDoc for full semantics.
   *
   * - `true` — require strict (selection filter)
   * - `false` — force lenient
   * - `number > 0` (default `1`) — prefer strict, accept fallback; the
   *   number is the priority when the request can't give every tool what it
   *   asks for (strict slots, request totals, the provider's tool cap).
   */
  strict?: boolean | number;
  /** How a call with bad arguments is told to the model (the tool's `errorFormat`). */
  errorFormat?: ErrorFormatInput;
  /**
   * The plan the request was prepared with (`prepareRequest`), pinned here so
   * the prompt decodes the call the way it was sent. Absent until the
   * request is planned.
   */
  plan?: RenderedRequest;
  /**
   * Takes its input as free text instead of JSON, optionally constrained by
   * a grammar. The text arrives as the `input` field, so the tool's schema
   * is `{ input: string }` (see `TEXT_TOOL_SCHEMA`). Providers without
   * text tools send it as an ordinary one-field function.
   */
  format?: ToolTextFormat;
  /** Loaded only when the model searches for it, keeping it out of the prompt */
  defer?: boolean;
  /** The model keeps working while the tool runs; its result can arrive on a later turn */
  async?: boolean;
}

/**
 * The text a free-text tool accepts: anything, or text matching a Lark or
 * regex grammar.
 */
export type ToolTextFormat =
  | { type: 'text' }
  | { type: 'grammar'; syntax: 'lark' | 'regex'; definition: string };

/**
 * Represents a tool invocation by the AI system.
 * The AI provides the tool name and arguments, which are then executed and results returned.
 */
export interface ToolCall
{
  /** Unique identifier for this tool call, used to match results back to the request */
  id: string;
  /** Name of the tool to call */
  name: string;
  /** The arguments for the tool call as a JSON string */
  arguments: string;
  /**
   * Set by a provider that already decoded the call and found its arguments
   * wrong (a gateway that relays another provider's plan): the message the
   * model is told. The prompt answers the call with it instead of decoding
   * the arguments again.
   */
  invalid?: string;
}

/**
 * Tool choice options.
 * 
 * - `auto`: Let the model decide whether to use a tool or not.
 * - `none`: Do not use any tools.
 * - `required`: Use a tool for this request.
 * - `{ tool: 'name' }`: Specify a particular tool to use by name.
 * - `{ allowed: ['a', 'b'] }`: Only let the model call these tools, while
 *   still sending every tool (which keeps the prompt cacheable). With
 *   `required`, it must call one of them.
 */
export type ToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { tool: string }
  | { allowed: string[]; required?: boolean };

/**
 * How a structured output schema is delivered to the model.
 *
 * - `'auto'` (default): send the schema as structured output (`response_format`)
 *   when the selected model's dialect can express it, otherwise transparently
 *   DROP the wire schema and deliver it as prompt TEXT (see the ai-layer
 *   `applySchemaDeliveryFallback`). Rescues providers (e.g. Gemini) whose
 *   structured-output endpoint 400s on unions/`$ref`.
 * - `'structured'`: always send structured output — even for models whose
 *   dialect can't express the schema (current pre-fallback behavior).
 * - `'json'`: DROP the wire schema, deliver it as prompt text, and ask for
 *   JSON mode (`responseFormat: 'json'`).
 * - `'prompt'`: always DROP the wire schema and deliver it as prompt text.
 */
export type SchemaDelivery = 'auto' | 'structured' | 'json' | 'prompt';

/**
 * A schema a provider rejected: the output's, one tool's parameters, or every
 * tool's when the error doesn't say which.
 */
export type SchemaTarget = { kind: 'output' } | { kind: 'tool'; name: string } | { kind: 'tools' };

/**
 * One step down the schema-delivery ladder, taken after a provider rejects a
 * schema (see `SCHEMA_FALLBACKS`).
 */
export interface SchemaFallback
{
  /** Reported on the prompt's `schemaFallback` event */
  name: string;
  /**
   * Moves the request to this step for the rejected schema and returns true,
   * or returns false when the step doesn't apply (another target, or the
   * request is already past it).
   */
  apply: (request: Request, target: SchemaTarget) => boolean;
}

/**
 * Who caused a failure: the `model`, which can fix it on another try, or the
 * `tool`'s own code.
 */
export type ErrorKind = 'model' | 'tool';

/**
 * A request message whose text depends on the model's schemas.
 */
export interface RequestTemplates
{
  /** The message (by identity) to replace. */
  message: Message;
  /** Its text for a plan. */
  render: (plan: RenderedRequest) => Promise<string>;
}

/**
* Response format options.
*
* - `text`: Plain text response.
* - `json`: JSON formatted response.
* - an object: the output schema (an `a` schema, bound for this call).
*/
export type ResponseFormat =
  | 'text'
  | 'json'
  | {
      type: Bound<any>,
      /**
       * Strict-mode policy. See `PromptInput.strict` for tri-state semantics.
       * `true` requires; `false` forces lenient; positive number prefers
       * strict with that priority.
       */
      strict: boolean | number,
      /** How an answer that doesn't fit is told to the model (the prompt's `errorFormat`). */
      errorFormat?: ErrorFormatInput,
      /** The plan the request was prepared with (see `ToolDefinition.plan`). */
      plan?: RenderedRequest,
      /**
       * Schema-delivery policy. See `SchemaDelivery`. Defaults to `'auto'`
       * (structured when expressible, prompt-text fallback otherwise).
       */
      schemaDelivery?: SchemaDelivery,
    };

/**
 * Statistics about usage for an AI request.
 * Structured to match ModelPricing for accurate cost calculation and usage tracking.
 * All token counts are specified per modality (text, audio, image, reasoning, embeddings).
 */
export interface Usage
{
  /**
   * Text token usage (chat, completion, etc.). Each token is counted once, in
   * the category it is billed at: the prompt's tokens are `input + cached +
   * cacheWrite` (plus audio and image input), so `input` alone is only the
   * part neither read from nor written to the prompt cache. A prompt that is
   * almost all cache reads or writes has a tiny `input` (OpenAI's Responses
   * and Chat Completions, and OpenRouter, report prompt totals; providers
   * split them here).
   */
  text?: {
    /** Prompt tokens neither read from nor written to the prompt cache */
    input?: number;
    /** Output tokens (completion), without reasoning tokens */
    output?: number;
    /** Prompt tokens read from the prompt cache */
    cached?: number;
    /** Prompt tokens written to the prompt cache, where the provider bills writes */
    cacheWrite?: number;
    /**
     * Prompt tokens written to a longer-lived cache tier, priced apart from
     * `cacheWrite` (OpenAI's 12-hour lifetime: 2.5x input against 1.25x for
     * the 30-minute default). Not counted in `cacheWrite`.
     */
    cacheWriteLong?: number;
  };
  /** Audio usage */
  audio?: {
    /** Input tokens used (for audio processing) */
    input?: number;
    /** Output tokens used (for audio generation) */
    output?: number;
    /** Duration in seconds (for time-based pricing) */
    seconds?: number;
  };
  /** Image usage */
  image?: {
    /** Input tokens/images used (for image analysis) */
    input?: number;
    /** Output image tokens, for models that bill image output per token */
    tokens?: number;
    /** Output images generated */
    output?: {
      /** Quality level (e.g., 'low', 'medium', 'high', 'hd', 'standard') */
      quality: string;
      /** Image dimensions */
      size: { width: number; height: number; };
      /** Number of images at this quality/size */
      count: number;
    }[];
  };
  /** Reasoning token usage (for models with extended reasoning like o1) */
  reasoning?: {
    /** Input tokens used for reasoning */
    input?: number;
    /** Output reasoning tokens used */
    output?: number;
    /** Cached reasoning tokens, if applicable */
    cached?: number;
  };
  /** Embeddings usage */
  embeddings?: {
    /** Number of embeddings generated */
    count?: number;
    /** Total tokens processed for embeddings */
    tokens?: number;
    /** Images embedded (priced by `ModelPricing.embeddings.perImage`) */
    images?: number;
  };
  /** Hosted tool calls made by the provider, by tool type */
  tools?: Partial<Record<HostedToolType, number>>;
  /** Total cost of the request in dollars, if calculated */
  cost?: number;
}

/**
 * Reasoning effort levels, from cheapest to most thorough.
 */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Effort level for reasoning-capable AI models.
 * Higher effort may produce better results but takes longer and uses more tokens.
 * Models accept different subsets of the levels.
 */
export type ReasoningEffort = typeof REASONING_EFFORTS[number];

/**
 * Reasoning configuration for reasoning-capable models.
 */
export interface Reason
{
  /** How much effort to spend reasoning */
  effort?: ReasoningEffort;
  /** Maximum tokens to spend reasoning, for budget-based providers */
  maxTokens?: number;
  /** `pro` spends more compute on the same model */
  mode?: 'pro';
  /** Whether reasoning from earlier turns stays in context */
  context?: 'auto' | 'all_turns' | 'current_turn';
  /** Request a readable summary of the reasoning */
  summary?: 'auto' | 'concise' | 'detailed';
  /** Reason without returning the reasoning */
  exclude?: boolean;
}

/**
 * How long or terse a model's answer should be.
 */
export type Verbosity = 'low' | 'medium' | 'high';

/**
 * Processing tier for a request: `flex` is cheaper and slower, `fast` is
 * pricier and quicker than `default`.
 */
export type ServiceTier = 'auto' | 'default' | 'flex' | 'fast' | 'scale';

/**
 * Parameters for an AI request.
 * Configures the model's behavior, available tools, and output format.
 */
export interface Request extends BaseRequest
{
  /** Optional name to identify the request. Could be the component name. */
  name?: string;
  /** Messages in the conversation history */
  messages: Message[];
  /** Temperature setting for response generation (0.0 to 2.0, higher = more random) */
  temperature?: number;
  /** Maximum tokens for the output */
  maxTokens?: number;
  /** Nucleus sampling parameter (0.0 to 1.0) */
  topP?: number;
  /** Frequency penalty to reduce repetition (-2.0 to 2.0) */
  frequencyPenalty?: number;
  /** Presence penalty to encourage new topics (-2.0 to 2.0) */
  presencePenalty?: number;
  /** Stop sequences to end the response */
  stop?: string | string[];
  /** Whether to return log probabilities of the output tokens or not */
  logProbabilities?: boolean;
  /** Modify the likelihood of specified tokens appearing in the completion. */
  logitBias?: Record<string, number>;
  /** Tools available for this request */
  tools?: ToolDefinition[];
  /** Use tools one at a time instead of parallel execution */
  toolsOneAtATime?: boolean;
  /** Tool choice strategy for this request */
  toolChoice?: ToolChoice;
  /** The expected response format. Defaults to text. */
  responseFormat?: ResponseFormat;
  /**
   * How bad answers are told to the model, for every schema in the request;
   * a tool's or prompt's own `errorFormat` wins over it. A prompt sets it
   * from `ctx.errorFormat`.
   */
  errorFormat?: ErrorFormatInput;
  /**
   * The plan of the request's schemas for the model it goes to. Set on the
   * request a provider sends (`prepareRequest`).
   */
  plan?: RenderedRequest;
  /**
   * Text in the request that shows schema values (`{{encode}}`, `{{schema}}`,
   * an encoder in a function-form instruction): `message` is re-rendered
   * for the plan once the model is known (`prepareRequest`).
   */
  templates?: RequestTemplates;
  /** Reasoning configuration for reasoning-capable models */
  reason?: Reason;
  /** A key that can help optimize cache hit rates */
  cacheKey?: string;
  /** Uniquely identifies the user */
  userKey?: string;
  /** Seed for repeatable sampling, where supported */
  seed?: number;
  /** How long or terse the answer should be */
  verbosity?: Verbosity;
  /** Processing tier to run the request on */
  serviceTier?: ServiceTier;
  /** Tags the provider stores with the request */
  metadata?: Record<string, string>;
  /** Modalities to produce. Defaults to text only. */
  modalities?: OutputModality[];
  /** Voice and encoding when `modalities` includes audio */
  audio?: AudioOutput;
  /** Tools the provider runs itself, such as web search */
  hostedTools?: HostedTool[];
  /** Run the provider's moderation over the input and output */
  moderate?: boolean;
}

/**
 * Indicates why an AI response finished generating.
 *
 * - `stop`: Natural completion of the response
 * - `length`: Maximum token limit reached
 * - `tool_calls`: Model wants to call tools
 * - `content_filter`: Content was filtered by safety systems
 * - `refusal`: Model refused to respond
 */
export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'refusal';

/**
 * Which limit a `length` finish hit.
 *
 * - `output`: the reply reached the output token limit (the request's `maxTokens`, or the provider's own default).
 *   The prompt fit, so trimming it wouldn't help.
 * - `context`: the conversation no longer fits the model's context window.
 */
export type LengthReason = 'output' | 'context';

/**
 * Information about an AI model.
 */
export interface Model 
{
  // Model unique identifier
  id: string;
  // Maximum context window size in tokens
  contextWindow?: number;
  // Maximum output tokens (if different from context window)
  maxOutputTokens?: number;
}

/**
 * Input type for specifying a model, either by ID or full Model object.
 */
export type ModelInput = string | Model;

/**
 * Base request for an AI operation.
 */
export interface BaseRequest
{
  // Optional model to use for this request
  model?: ModelInput;
  // Optional provider-specific configuration
  extra?: Record<string, any>;
}

/**
 * Base response from an AI request.
 */
export interface BaseResponse
{
  /** Usage statistics for this request **/
  usage?: Usage;
  /** Model used for this response **/
  model: ModelInput;
  /** Provider-specific extra response data **/
  extra?: Record<string, any>;
}

/**
 * Base chunk of a streaming AI response.
 */
export interface BaseChunk
{
  /** Usage statistics (sent at the end) */
  usage?: Usage;
  /** Model used for this chunk **/
  model?: ModelInput;
}

/**
 * Complete response from an AI request.
 * Contains the generated content, any tool calls, and metadata about the response.
 */
export interface Response extends BaseResponse
{
  /** The main text content of the response */
  content: string;
  /** Any tool calls requested by the model */
  toolCalls?: ToolCall[];
  /** Why the response finished generating */
  finishReason: FinishReason;
  /** Which limit a `length` finish hit, when the provider says */
  lengthReason?: LengthReason;
  /** Refusal reason if the model declined to respond */
  refusal?: string;
  /** Reasoning trace for reasoning-capable models */
  reasoning?: Reasoning;
  /** Sources cited in the content */
  citations?: Citation[];
  /** Images produced alongside the content */
  images?: GeneratedImage[];
  /** Audio produced alongside the content */
  audio?: GeneratedAudio;
  /** Moderation verdicts, when the request asked for moderation */
  moderation?: Moderation;
  /** The tier the provider processed the request on */
  serviceTier?: ServiceTier;
}

/**
 * A chunk of a streaming AI response.
 * Chunks are sent incrementally as the model generates the response.
 *
 * Most fields are partial updates, except:
 * - `finishReason` is sent when the response is complete
 * - `toolCallNamed` is sent when a tool call name is fully received
 * - `toolCall` is sent when a tool call is fully received
 */
export interface Chunk extends BaseChunk
{
  /** Partial text content received */
  content?: string;
  /** Sent when a tool call name is fully received */
  toolCallNamed?: ToolCall;
  /** Sent as tool call arguments are being streamed */
  toolCallArguments?: ToolCall;
  /** Sent when a tool call is fully received */
  toolCall?: ToolCall;
  /** Sent when the response is finished */
  finishReason?: FinishReason;
  /** Which limit a `length` finish hit, when the provider says */
  lengthReason?: LengthReason;
  /** Partial refusal reason */
  refusal?: string;
  /** Partial reasoning trace */
  reasoning?: Reasoning;
  /** Citations received */
  citations?: Citation[];
  /** Completed images received */
  images?: GeneratedImage[];
  /** Partial audio, concatenated in order */
  audio?: GeneratedAudio;
  /** Moderation verdicts received */
  moderation?: Moderation;
  /** The tier the provider processed the request on */
  serviceTier?: ServiceTier;
}

/**
 * A status of an instance of a component.
 * 
 * - `pending` is the first status emitted immediately
 * - `running` is the status emitted once input has been evaluated and actual component execution is about to be ran. started is set at this time.
 * - `completed` is the status emitted on success, completed & output are set here.
 * - `failed` is the status emitted on complete failure, completed & error are set here.
 * - `interuppted` is the status emitted while it was running and an interrupt signal was sent, completed & error are set here.
 */
export type InstanceStatus = 'pending' | 'running' | 'completed' | 'failed' | 'interrupted';

/**
 * An instance of a component execution.
 */
export interface Instance<C extends AnyComponent> 
{
  // The parent of this instance, if any
  parent?: Instance<AnyComponent>;
  // A unique identifier for this instance within a scope
  id: string;
  // The component being executed
  component: C;
  // The context for this instance
  context: ComponentContext<C>;
  // The input for this instance
  input: ComponentInput<C>;
  // The current status of this instance
  status: InstanceStatus;
  // Timestamps for tracking execution
  started?: number;
  // The time the instance started running
  running?: number;
  // The time the instance completed
  completed?: number;
  // Any error that occurred during execution
  error?: any;
  // The output of the instance, if completed successfully
  output?: Resolved<ComponentOutput<C>>;
  // Child instances, if any
  children?: Instance<ComponentChildren<C>>[];
}

/**
 * Events related to component instances.
 */
export interface Events<
  TRoot extends AnyComponent, 
  TNodes extends ComponentsAll<TRoot> = ComponentsAll<TRoot>
> {
  // An event when the status of a node changes
  onStatus?: (node: Instance<TNodes>) => void;
  // An event when a child instance is created
  onChild?: <N extends TNodes>(node: Instance<N>, child: Instance<ComponentChildren<N>>) => void;
  // An event when a prompt node generates a new prompt event
  onPromptEvent?: <N extends Extract<TNodes, AnyPrompt>>(instance: Instance<N>, event: PromptEvent<ComponentOutput<N>, ComponentRefs<N>>) => void;
}
