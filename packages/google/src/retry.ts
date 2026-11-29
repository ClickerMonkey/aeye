/**
 * Retries with exponential backoff and jitter, and the mapping from Gemini
 * API failures to the provider's error classes.
 *
 * The SDK retries only when `httpOptions.retryOptions` is set, which the
 * provider never does: it retries here, so the hooks, events and abort signal
 * see every attempt.
 */

import {
  GoogleAuthError,
  GoogleContextWindowError,
  GoogleError,
  type GoogleErrorBody,
  GoogleQuotaError,
  GoogleRateLimitError,
} from './types.js';

/**
 * Configuration for retry behavior.
 */
export interface RetryConfig {
  /** Maximum number of retry attempts (default: 3) */
  maxRetries?: number;
  /** Initial delay in milliseconds before first retry (default: 1000) */
  initialDelay?: number;
  /** Maximum delay in milliseconds between retries (default: 60000) */
  maxDelay?: number;
  /** Multiplier for exponential backoff (default: 2) */
  backoffMultiplier?: number;
  /** Whether to add random jitter to delays (default: true) */
  jitter?: boolean;
  /** HTTP status codes that trigger a retry (default: [0, 429, 500, 502, 503, 504]); 0 is a network failure */
  retryableStatuses?: number[];
  /** Regex patterns for error messages that trigger a retry */
  retryableMessages?: RegExp[];
  /** Timeout in milliseconds for each attempt (optional) */
  timeout?: number;
}

/**
 * Context information passed to retry event handlers.
 */
export interface RetryContext {
  /** The operation being performed (e.g., 'chat', 'image', 'embed') */
  operation: string;
  /** The model being used (if applicable) */
  model?: string;
  /** The provider name */
  provider: string;
  /** Timestamp when the operation started */
  startTime: number;
}

/**
 * Event handlers for retry lifecycle events.
 */
export interface RetryEvents {
  /** Called before each retry attempt */
  onRetry?: (attempt: number, error: Error, delay: number, context: RetryContext) => void;
  /** Called when an attempt times out */
  onTimeout?: (duration: number, context: RetryContext) => void;
  /** Called when max retries are exceeded */
  onMaxRetriesExceeded?: (attempts: number, lastError: Error, context: RetryContext) => void;
  /** Called when the operation succeeds (retry count and total duration) */
  onSuccess?: (attempts: number, duration: number, context: RetryContext) => void;
}

const DEFAULTS = {
  maxRetries: 3,
  initialDelay: 1000,
  maxDelay: 60000,
  backoffMultiplier: 2,
  jitter: true,
  retryableStatuses: [0, 429, 500, 502, 503, 504],
};

/**
 * How the Gemini API says a prompt didn't fit, e.g. "The input token count
 * (1200000) exceeds the maximum number of tokens allowed (1048576)."
 */
const CONTEXT_WINDOW = /input token count.*exceeds|exceeds the maximum number of tokens|context (length|window)|prompt is too long|too many (input )?tokens/i;

/**
 * The status and error body of a failed call: the SDK's `ApiError` keeps the
 * HTTP status on `status` and the JSON error body as its message.
 */
export function errorDetails(error: unknown): { status: number; body?: GoogleErrorBody; message: string } {
  const e = error as { status?: unknown; code?: unknown; message?: unknown } | undefined;
  const raw = typeof e?.message === 'string' ? e.message : String(error);
  let body: GoogleErrorBody | undefined;
  try {
    const parsed = JSON.parse(raw);
    body = parsed?.error ?? parsed;
  } catch {
    body = undefined;
  }
  const status = typeof e?.status === 'number' ? e.status : typeof body?.code === 'number' ? body.code : 0;
  // An answer with an empty body (a 404 for a model the API doesn't serve) still says what happened
  const own = body?.message ?? (body && typeof body === 'object' && !Object.keys(body).length ? '' : raw);
  const message = String(own).trim() ||`${status ? `HTTP ${status}` : 'The request failed'}${body?.status ? ` ${body.status}` : ''} with no error message`;
  return { status, body, message };
}

/**
 * Seconds the API asks to wait before retrying (`RetryInfo.retryDelay`, such
 * as `"31s"`, or "Please retry in 31.2s" in the message).
 */
export function retryDelaySeconds(body: GoogleErrorBody | undefined, message: string): number | undefined {
  const info = body?.details?.find(d => typeof d?.['@type'] === 'string' && d['@type'].endsWith('RetryInfo'));
  const delay = typeof info?.retryDelay === 'string' ? info.retryDelay : /retry in ([\d.]+)s/i.exec(message)?.[1];
  const seconds = delay === undefined ? NaN : parseFloat(delay);
  return Number.isFinite(seconds) ? seconds : undefined;
}

/**
 * Whether a 429 is a quota that won't clear with a retry soon: a per-day
 * limit, or a model the plan doesn't include (limit 0).
 */
function isHardQuota(body: GoogleErrorBody | undefined, message: string): boolean {
  const failures = body?.details?.filter(d => typeof d?.['@type'] === 'string' && d['@type'].endsWith('QuotaFailure')) ?? [];
  const ids = failures.flatMap(f => (f.violations ?? []).map((v: any) => `${v.quotaId ?? ''} ${v.quotaValue ?? ''}`));
  return ids.some(id => /PerDay/i.test(id) || /\s0$/.test(id)) || /limit: 0\b/.test(message);
}

/**
 * Whether an error is an abort, which is never retried.
 */
export function isAbortError(error: unknown): boolean {
  const e = error as { name?: string } | undefined;
  return e?.name === 'AbortError' || /aborted/i.test(String((error as Error)?.message ?? ''));
}

/**
 * Whether an error says the prompt was longer than the context window.
 */
export function isContextWindowError(error: unknown): boolean {
  if (error instanceof GoogleContextWindowError) {
    return true;
  }
  const { status, message } = errorDetails(error);
  return (status === 400 || status === 413 || status === 500) && CONTEXT_WINDOW.test(message);
}

/**
 * The maximum token count a context window error names, if it does.
 */
export function contextWindowSize(message: string): number | undefined {
  const match = /maximum number of tokens allowed \((\d+)\)|limit of (\d+)/i.exec(message);
  const value = match?.[1] ?? match?.[2];
  return value ? parseInt(value, 10) : undefined;
}

/**
 * A failed call as one of the provider's errors. Errors that already are
 * one (and aborts) pass through.
 */
export function toGoogleError(error: unknown): Error {
  if (error instanceof GoogleError || isAbortError(error)) {
    return error as Error;
  }
  const cause = error instanceof Error ? error : undefined;
  const { status, body, message } = errorDetails(error);
  const reason = body?.details?.find(d => typeof d?.reason === 'string')?.reason as string | undefined;
  if (status === 401 || status === 403 || reason === 'API_KEY_INVALID' || /api key not valid/i.test(message)) {
    return new GoogleAuthError(message, cause, status, body);
  }
  if (status === 402) {
    return new GoogleQuotaError(message, cause, status, body);
  }
  if (status === 429) {
    return isHardQuota(body, message)
      ? new GoogleQuotaError(message, cause, status, body)
      : new GoogleRateLimitError(message, retryDelaySeconds(body, message), cause, status, body);
  }
  if (isContextWindowError(error)) {
    return new GoogleContextWindowError(message, contextWindowSize(message), cause, status, body);
  }
  return new GoogleError(message, cause, status || undefined, body);
}

/**
 * Whether an error should be retried, by status and message.
 */
export function isRetryableError(error: unknown, config: RetryConfig): boolean {
  if (!error || isAbortError(error) || isContextWindowError(error) || error instanceof GoogleQuotaError || error instanceof GoogleAuthError) {
    return false;
  }
  const { status, body, message } = errorDetails(error);
  if (status === 429 && isHardQuota(body, message)) {
    return false;
  }
  const statuses = config.retryableStatuses ?? DEFAULTS.retryableStatuses;
  if (statuses.includes(status) && (status !== 0 || error instanceof TypeError || /fetch failed|network|ECONNRESET|ETIMEDOUT|socket/i.test(message))) {
    return true;
  }
  return !!config.retryableMessages?.some(pattern => pattern.test(message));
}

/**
 * The delay before a retry: exponential backoff with jitter, at least what
 * the API asked for, capped at `maxDelay`.
 */
export function calculateBackoff(attempt: number, config: RetryConfig, error?: unknown): number {
  const initialDelay = config.initialDelay ?? DEFAULTS.initialDelay;
  const maxDelay = config.maxDelay ?? DEFAULTS.maxDelay;
  const multiplier = config.backoffMultiplier ?? DEFAULTS.backoffMultiplier;
  let delay = Math.min(initialDelay * Math.pow(multiplier, attempt), maxDelay);
  if (config.jitter ?? DEFAULTS.jitter) {
    delay = delay / 2 + Math.random() * delay / 2;
  }
  const asked = error instanceof GoogleRateLimitError ? error.retryAfter : error ? retryDelaySeconds(errorDetails(error).body, errorDetails(error).message) : undefined;
  if (asked !== undefined) {
    delay = Math.max(delay, asked * 1000);
  }
  return Math.floor(Math.min(delay, maxDelay));
}

/**
 * Sleep, ending early (with an abort error) when the signal fires.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The error an aborted operation throws.
 */
export function abortError(): Error {
  const error = new Error('Operation aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Run an operation with retries. Each attempt gets a signal that fires on the
 * caller's abort or the per-attempt timeout.
 *
 * @param operation - The call, given the attempt's signal
 * @param context - For the events
 * @param config - Retry configuration
 * @param events - Retry lifecycle events
 * @param signal - The caller's abort signal
 */
export async function withRetry<T>(
  operation: (signal?: AbortSignal) => Promise<T>,
  context: RetryContext,
  config: RetryConfig = {},
  events?: RetryEvents,
  signal?: AbortSignal,
): Promise<T> {
  const maxRetries = config.maxRetries ?? DEFAULTS.maxRetries;
  let attempt = 0;
  for (;;) {
    if (signal?.aborted) {
      throw abortError();
    }
    const controller = config.timeout ? new AbortController() : undefined;
    const onAbort = () => controller?.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = controller && setTimeout(() => {
      timedOut = true;
      events?.onTimeout?.(config.timeout!, context);
      controller.abort();
    }, config.timeout);
    try {
      const result = await operation(controller?.signal ?? signal);
      events?.onSuccess?.(attempt, Date.now() - context.startTime, context);
      return result;
    } catch (e) {
      const error = timedOut ? Object.assign(new Error(`Operation timed out after ${config.timeout}ms`), { status: 0, name: 'TimeoutError' }) : e;
      if (signal?.aborted) {
        throw abortError();
      }
      const retryable = timedOut || isRetryableError(error, config);
      if (!retryable || attempt >= maxRetries) {
        if (retryable) {
          events?.onMaxRetriesExceeded?.(attempt, error as Error, context);
        }
        throw error;
      }
      const delay = calculateBackoff(attempt, config, error);
      events?.onRetry?.(attempt, error as Error, delay, context);
      await sleep(delay, signal);
      attempt++;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      signal?.removeEventListener('abort', onAbort);
    }
  }
}
