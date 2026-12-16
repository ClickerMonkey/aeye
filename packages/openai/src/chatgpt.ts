/**
 * OpenAI's models on the user's ChatGPT plan, instead of an API key
 * (`chatgpt-auth.ts` signs the user in).
 *
 * The calls go to the public Responses API with the user's access token, which
 * takes less there than an API key does: everything streams and nothing is
 * stored, several parameters are refused, function tools come in a namespace,
 * web search is the only hosted tool, and chat is the only operation
 * (developers.openai.com/siwc/token-sharing-open-source/preview-limitations,
 * read 2026-12-16).
 */

import type { AIContextAny, AIMetadataAny, ModelInfo, ModelParameter, Provider, ZDRPolicy } from '@aeye/ai';
import { detectTier } from '@aeye/ai';
import type { Executor, Request, Streamer } from '@aeye/core';
import OpenAI from 'openai';
import { CHATGPT_RESOURCE, CHATGPT_USAGE_URL, ChatGPTAuthError, type ChatGPTSession } from './chatgpt-auth.js';
import { type DefaultModels, type OpenAIConfig, OpenAIProvider, type OperationRun } from './openai.js';
import { errorStatus } from './retry.js';
import { ProviderError } from './types.js';

/** A signed-in account, as the provider uses one: a `ChatGPTSession`, or something that finds it when asked. */
export type ChatGPTPlan = Pick<ChatGPTSession, 'token' | 'renew'>;

/** What the plan adds to OpenAI's configuration. */
interface ChatGPTSettings {
  /**
   * The signed-in account whose plan pays. For an app several people use, a
   * function that gives the account of the person a call is for, from the
   * call's context (it throws when they have none); `listModels` then needs
   * one person's (`listModels({ ...provider.config, session })`).
   */
  session: ChatGPTPlan | ((ctx: AIContextAny) => ChatGPTPlan);
  /**
   * What is known about OpenAI's models (`openaiModels` of `@aeye/models`).
   * ChatGPT lists only ids and names; the rest (window, abilities, schema
   * rules) is read from here. A model missing here is listed with chat and
   * tools alone.
   */
  models?: readonly ModelInfo[];
  fetch?: typeof fetch;
}

/** What a `ChatGPTProvider` is made from. */
export interface ChatGPTOptions extends ChatGPTSettings, Omit<OpenAIConfig, 'apiKey' | 'api' | 'baseURL' | 'organization' | 'project' | 'store'> {}

/** A `ChatGPTProvider`'s configuration, as the provider holds it. */
export interface ChatGPTConfig extends ChatGPTSettings, OpenAIConfig {}

/** The plan refused a request, rather than the model. */
export class ChatGPTPlanError extends ProviderError {
  constructor(
    /** OpenAI's error code (`subscription_sharing_usage_limit_exceeded`, ...). */
    readonly code: string,
    message: string,
    retryable: boolean,
    readonly status?: number,
    /** The parameter or tool refused, when that was why. */
    readonly param?: string,
    cause?: Error,
  ) {
    super('chatgpt', message, cause);
    this.name = 'ChatGPTPlanError';
    this.retryable = retryable;
  }

  /** The user's plan, or the share of it they gave this app, is used up. They can look at `CHATGPT_USAGE_URL`. */
  get limitReached(): boolean {
    return this.code === LIMIT_REACHED;
  }
}

const LIMIT_REACHED = 'subscription_sharing_usage_limit_exceeded';

/** The plan's errors: what to tell the user, and whether trying again can help. */
const PLAN_ERRORS: Readonly<Record<string, { message: string; retryable?: boolean }>> = {
  [LIMIT_REACHED]: { message: `The ChatGPT plan's limit, or this app's share of it, is used up; see ${CHATGPT_USAGE_URL}` },
  subscription_sharing_user_not_eligible: { message: 'This ChatGPT account or workspace can\'t use its plan in other apps' },
  subscription_sharing_unsupported_capability: { message: 'The ChatGPT plan doesn\'t take something in this request' },
  subscription_sharing_route_not_supported: { message: 'The ChatGPT plan doesn\'t cover this kind of request' },
  subscription_sharing_invalid_user: { message: 'ChatGPT could not check this account\'s plan' },
  subscription_sharing_usage_unavailable: { message: 'ChatGPT could not check the plan\'s usage just now', retryable: true },
  subscription_sharing_user_unavailable: { message: 'ChatGPT could not look up this account just now', retryable: true },
  chatpass_v2_scope_not_authorized: { message: 'The permissions given at sign-in don\'t allow this request' },
  chatpass_v2_invalid_authorization_context: { message: 'The permissions given at sign-in don\'t allow this request' },
};

/** What `/models` answers for a plan: not the list an API key gets. */
interface PlanCatalog {
  models: Array<{ slug: string; display_name?: string; visibility?: string }>;
}

/** The Responses parameters the plan refuses. */
const REFUSED_PARAMS = [
  'background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata', 'moderation', 'multi_agent', 'previous_response_id', 'prompt',
  'prompt_cache_retention', 'safety_identifier', 'temperature', 'top_logprobs', 'top_p', 'truncation', 'user',
];

/** The request settings those are sent from: no model takes them on the plan. */
const REFUSED_SETTINGS: ReadonlySet<ModelParameter> = new Set<ModelParameter>(['maxTokens', 'temperature', 'topP', 'logProbabilities']);

/** The namespace the app's tools are sent in: the plan takes function tools only inside one. */
const TOOL_NAMESPACE = { type: 'namespace', name: 'app', description: 'The tools of this app.' } as const;

/** No cost per token: the plan has a limit instead. */
const PLAN_PRICING: ModelInfo['pricing'] = { text: { input: 0, output: 0 } };

/**
 * Chat with OpenAI's models on a user's ChatGPT plan. It has a name of its
 * own, so it can stand beside an `OpenAIProvider`: the same model is
 * `chatgpt/<id>` on the plan and `openai/<id>` on the API key.
 *
 * A session is one person's plan: use it only for that person's requests.
 *
 * @example
 * ```typescript
 * const session = new ChatGPTSession({ credentials, onChange: save });
 * const chatgpt = new ChatGPTProvider({ session, models: openaiModels });
 * const ai = AI.with().providers({ chatgpt }).create();
 * ```
 */
export class ChatGPTProvider extends OpenAIProvider<ChatGPTConfig> implements Provider<ChatGPTConfig> {
  override readonly name: string = 'chatgpt';

  // The account's plan decides which models it has: none is assumed
  protected override readonly defaults: DefaultModels = {};

  // The plan pays for chat alone
  override generateImage: Provider['generateImage'] = undefined;
  override generateImageStream: Provider['generateImageStream'] = undefined;
  override editImage: Provider['editImage'] = undefined;
  override editImageStream: Provider['editImageStream'] = undefined;
  override transcribe: Provider['transcribe'] = undefined;
  override transcribeStream: Provider['transcribeStream'] = undefined;
  override transcribeLive: Provider['transcribeLive'] = undefined;
  override speech: Provider['speech'] = undefined;
  override embed: Provider['embed'] = undefined;
  override decide: Provider['decide'] = undefined;
  override submitBatch: Provider['submitBatch'] = undefined;
  override getBatch: Provider['getBatch'] = undefined;

  constructor(options: ChatGPTOptions) {
    // The session has the credential; there is no key
    super({ ...options, apiKey: '' });
  }

  protected override createClient(config: ChatGPTConfig): OpenAI {
    const { session } = config;
    if (typeof session === 'function') {
      throw new ProviderError(this.name, 'Each person has their own plan here: name whose (`session`)');
    }
    return new OpenAI({
      apiKey: () => session.token(),
      // All explicit, so no OPENAI_* variable sends the user's token elsewhere or under another account
      baseURL: CHATGPT_RESOURCE,
      organization: null,
      project: null,
      adminAPIKey: null,
      // `retry` decides: the SDK would try a used-up plan again
      maxRetries: 0,
      ...(config.fetch ? { fetch: config.fetch } : {}),
    });
  }

  /** Nothing is stored, but OpenAI offers a plan no zero-data-retention arrangement. */
  protected override zdrPolicy(): ZDRPolicy {
    return { provider: this.name, by: false, never: 'A ChatGPT plan has no zero-data-retention arrangement; use the API key of an organization that has one' };
  }

  /**
   * The models the account's plan has, in OpenAI's order.
   */
  override async listModels(config?: ChatGPTConfig): Promise<ModelInfo[]> {
    const effective = { ...this.config, ...config };
    try {
      const { models } = await this.createClient(effective).get<PlanCatalog>('/models');
      return models.filter(model => model.visibility === 'list').map(({ slug, display_name }) => this.planModel(slug, display_name ?? slug, effective.models));
    } catch (e) {
      const error = e instanceof Error ? this.planError(e) : undefined;
      throw error instanceof ChatGPTAuthError || error instanceof ChatGPTPlanError ? error : new ProviderError(this.name, 'Failed to list models', error);
    }
  }

  override async checkHealth(config?: ChatGPTConfig): Promise<boolean> {
    return this.listModels(config).then(() => true, () => false);
  }

  /** A model as the plan serves it: OpenAI's data for it, less what the plan doesn't take. */
  protected planModel(id: string, name: string, known: readonly ModelInfo[] = []): ModelInfo {
    const api = known.find(model => model.id === id && !model.batchOnly);
    if (!api) {
      return { provider: this.name, id, name, capabilities: new Set(['chat', 'streaming', 'tools']), tier: detectTier(id), pricing: PLAN_PRICING, contextWindow: 0 };
    }
    const { privacy: _, ...model } = api;
    return {
      ...model,
      provider: this.name,
      name,
      capabilities: new Set([...api.capabilities].filter(capability => capability !== 'zdr')),
      pricing: PLAN_PRICING,
      ...(api.supportedParameters ? { supportedParameters: new Set([...api.supportedParameters].filter(param => !REFUSED_SETTINGS.has(param))) } : {}),
      providerOptions: { [this.name]: { ...api.providerOptions?.openai, responsesOnly: true, toolSearch: false } },
    };
  }

  /** The plan has no Chat Completions. */
  protected override usesResponses(): boolean {
    return true;
  }

  protected override prepare(...[operation, request, ctx, metadata, config, ...rest]: Parameters<OpenAIProvider<ChatGPTConfig>['prepare']>): OperationRun<ChatGPTConfig> {
    const effective = { ...this.config, ...config };
    const session = typeof effective.session === 'function' ? effective.session(ctx) : effective.session;
    const run = super.prepare(operation, request, ctx, metadata, { ...effective, session }, ...rest);
    let renewed = false;
    const attempt = async <R>(call: (signal?: AbortSignal) => Promise<R>, signal?: AbortSignal): Promise<R> => {
      try {
        return await call(signal);
      } catch (error) {
        // The token can end early (the user changed something in ChatGPT): once, try a new one
        if (!renewed && errorStatus(error) === 401) {
          renewed = true;
          await session.renew();
          return attempt(call, signal);
        }
        throw error instanceof Error ? this.planError(error) : error;
      }
    };
    return { ...run, retry: call => run.retry(signal => attempt(call, signal)) };
  }

  /**
   * A plan or sign-in problem as its own error, from what the SDK or the
   * stream threw; any other error as it is.
   */
  protected planError(error: Error): Error {
    if (error instanceof ChatGPTPlanError || error instanceof ChatGPTAuthError) return error;
    // The SDK wraps what its key function throws
    if (error.cause instanceof ChatGPTAuthError) return error.cause;
    const { code, param } = error as { code?: unknown; param?: unknown };
    const known = typeof code === 'string' ? PLAN_ERRORS[code] : undefined;
    if (typeof code !== 'string' || !known) return error;
    const refused = typeof param === 'string' ? param : undefined;
    return new ChatGPTPlanError(code, refused ? `${known.message} (${refused})` : known.message, known.retryable ?? false, errorStatus(error) || undefined, refused, error);
  }

  /** Everything streams on the plan, so a whole response is a stream read to its end. */
  override createExecutor(config?: ChatGPTConfig): Executor<AIContextAny, AIMetadataAny> {
    const stream = this.createStreamer(config);
    return async (request, ctx, metadata, signal) => {
      const chunks = stream(request, ctx, metadata, signal);
      for (;;) {
        const next = await chunks.next();
        if (next.done) return next.value;
      }
    };
  }

  override createStreamer(config?: ChatGPTConfig): Streamer<AIContextAny, AIMetadataAny> {
    const provider = this;
    const stream = super.createStreamer(config);
    return async function* (request, ctx, metadata, signal) {
      const chunks = stream(request, ctx, metadata, signal);
      let started = false;
      let finished = false;
      try {
        for (;;) {
          const next = await chunks.next();
          if (next.done) {
            // Never told it was the end: the connection dropped, and this is only part of an answer
            if (started && !finished) {
              throw new ProviderError(provider.name, 'The response stopped before it was complete');
            }
            return next.value;
          }
          started = true;
          finished ||= !!next.value.finishReason;
          yield next.value;
        }
      } catch (error) {
        // The plan can run out after the stream has opened
        throw error instanceof Error ? provider.planError(error) : error;
      } finally {
        // A caller that stops reading ends the request too
        await chunks.return(undefined as never);
      }
    };
  }

  protected override async buildResponsesParams(request: Request, run: OperationRun<ChatGPTConfig>): Promise<OpenAI.Responses.ResponseCreateParamsNonStreaming> {
    const other = request.hostedTools?.find(tool => tool.type !== 'web_search');
    if (other) {
      throw new ProviderError(this.name, `The ChatGPT plan has no ${other.type} tool; web_search is the only hosted tool it runs`);
    }
    const params: OpenAI.Responses.ResponseCreateParamsNonStreaming = { ...await super.buildResponsesParams(request, run), store: false };
    for (const refused of REFUSED_PARAMS) {
      delete (params as unknown as Record<string, unknown>)[refused];
    }

    // The tools a choice names are sent alone instead: the plan documents no choice by name within a namespace
    const { toolChoice } = request;
    const only = typeof toolChoice !== 'object' ? undefined : 'tool' in toolChoice ? [toolChoice.tool] : toolChoice.allowed;
    const own: OpenAI.Responses.NamespaceTool['tools'] = [];
    const hosted: OpenAI.Responses.Tool[] = [];
    for (const tool of params.tools ?? []) {
      if (tool.type === 'function' || tool.type === 'custom') {
        // Nothing is deferred without tool search, which the plan doesn't have
        const { defer_loading: _, ...sent } = tool;
        if (!only || only.includes(tool.name)) own.push(sent);
      } else if (tool.type !== 'tool_search' && !only) {
        hosted.push(tool);
      }
    }
    params.tools = [...(own.length ? [{ ...TOOL_NAMESPACE, tools: own }] : []), ...hosted];
    if (typeof toolChoice === 'object') {
      params.tool_choice = 'tool' in toolChoice || toolChoice.required ? 'required' : 'auto';
    }
    if (!params.tools.length) {
      delete params.tools;
      delete params.tool_choice;
      delete params.parallel_tool_calls;
    }
    return params;
  }

  /** Earlier tool calls name the namespace their tools are sent in. */
  protected override async convertResponsesInput(...args: Parameters<OpenAIProvider<ChatGPTConfig>['convertResponsesInput']>): Promise<OpenAI.Responses.ResponseInputItem[]> {
    const input = await super.convertResponsesInput(...args);
    return input.map(item => item.type === 'function_call' || item.type === 'custom_tool_call' ? { ...item, namespace: TOOL_NAMESPACE.name } : item);
  }
}
