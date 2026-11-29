/**
 * Retries for Anthropic API calls.
 *
 * Follows the API's own guidance: an `x-should-retry` header decides when
 * present; otherwise connection errors, 408, 409, 429 and 5xx (529
 * overloaded included) are retried, waiting what `retry-after-ms` or
 * `retry-after` asks for, or backing off exponentially. A 429 for a reached
 * spend limit is never retried, since waiting doesn't lift it. The SDK's own
 * retries are off, so these are the only ones and their events fire.
 */

/**
 * Configuration for retry behavior.
 */
export interface RetryConfig {
  /** Maximum number of retry attempts (default: 3) */
  maxRetries?: number;
  /** Initial delay in milliseconds before the first retry (default: 1000) */
  initialDelay?: number;
  /** Maximum delay in milliseconds between retries, `retry-after` included (default: 60000) */
  maxDelay?: number;
  /** Multiplier for exponential backoff (default: 2) */
  backoffMultiplier?: number;
  /** Whether to add random jitter to backoff delays (default: true) */
  jitter?: boolean;
  /** HTTP status codes to retry; 0 is a connection error (default: 0, 408, 409, 429, 500, 502, 503, 504, 529) */
  retryableStatuses?: number[];
  /** Regex patterns for error messages that should also trigger a retry */
  retryableMessages?: RegExp[];
  /** Timeout in milliseconds for each attempt (optional) */
  timeout?: number;
}

/**
 * Context information passed to retry event handlers.
 */
export interface RetryContext {
  /** The operation being performed (e.g. 'chat', 'count tokens') */
  operation: string;
  /** The model being used, if any */
  model?: string;
  /** The provider name */
  provider: string;
  /** When the operation started */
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
  /** Called when the operation succeeds, with the retries it took and its duration */
  onSuccess?: (attempts: number, duration: number, context: RetryContext) => void;
}

const DEFAULTS = {
  maxRetries: 3,
  initialDelay: 1000,
  maxDelay: 60000,
  backoffMultiplier: 2,
  jitter: true,
  retryableStatuses: [0, 408, 409, 429, 500, 502, 503, 504, 529],
};

/**
 * Error codes of a 429 that waiting doesn't fix.
 */
const SPEND_LIMITS = new Set(['contract_spend_limit_reached', 'enforced_spend_limit_reached']);

/**
 * The parts of an SDK error the retry looks at.
 */
interface StatusError {
  status?: number;
  headers?: Headers | Record<string, string | null | undefined>;
  error?: { error?: { type?: string; details?: { error_code?: string } } };
  message?: string;
}

/**
 * A response header of an SDK error, whichever way it carries them.
 */
export function errorHeader(error: unknown, name: string): string | undefined {
  const headers = (error as StatusError | undefined)?.headers;
  if (!headers) return undefined;
  const value = typeof (headers as Headers).get === 'function' ? (headers as Headers).get(name) : (headers as Record<string, string | null | undefined>)[name];
  return value ?? undefined;
}

/**
 * The `error.details.error_code` of an API error body, if any.
 */
export function errorCode(error: unknown): string | undefined {
  return (error as StatusError | undefined)?.error?.error?.details?.error_code;
}

/**
 * The HTTP status of an error: 0 for a connection error or timeout.
 */
export function errorStatus(error: unknown): number {
  const e = error as StatusError & { name?: string } | undefined;
  if (typeof e?.status === 'number') return e.status;
  return /Connection|Timeout/i.test(e?.name ?? '') ? 0 : -1;
}

/**
 * Whether a 429 is a spend limit rather than a rate limit.
 */
export function isSpendLimit(error: unknown): boolean {
  const code = errorCode(error);
  return errorStatus(error) === 429 && !!code && SPEND_LIMITS.has(code);
}

/**
 * Milliseconds the API asked to wait (`retry-after-ms`, or `retry-after` in
 * seconds or as a date), if it did.
 */
export function retryAfterMs(error: unknown): number | undefined {
  const ms = Number(errorHeader(error, 'retry-after-ms'));
  if (Number.isFinite(ms) && ms >= 0 && errorHeader(error, 'retry-after-ms') !== undefined) {
    return ms;
  }
  const after = errorHeader(error, 'retry-after');
  if (after === undefined) return undefined;
  const seconds = Number(after);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(after);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/**
 * Whether an error should be retried.
 */
export function isRetryableError(error: unknown, config: RetryConfig = {}): boolean {
  if (!error) return false;
  const should = errorHeader(error, 'x-should-retry');
  if (should === 'true') return true;
  if (should === 'false') return false;
  if (isSpendLimit(error)) return false;
  const status = errorStatus(error);
  if ((config.retryableStatuses ?? DEFAULTS.retryableStatuses).includes(status)) {
    return true;
  }
  const message = (error as StatusError).message ?? '';
  return !!config.retryableMessages?.some(pattern => pattern.test(message));
}

/**
 * The delay before a retry: what the API asked for, else exponential backoff.
 *
 * @param attempt - The retry number, from 0.
 */
export function calculateBackoff(attempt: number, config: RetryConfig = {}, error?: unknown): number {
  const maxDelay = config.maxDelay ?? DEFAULTS.maxDelay;
  const asked = error === undefined ? undefined : retryAfterMs(error);
  if (asked !== undefined) {
    return Math.min(asked, maxDelay);
  }
  const base = (config.initialDelay ?? DEFAULTS.initialDelay) * Math.pow(config.backoffMultiplier ?? DEFAULTS.backoffMultiplier, attempt);
  const delay = Math.min(base, maxDelay);
  return Math.floor((config.jitter ?? DEFAULTS.jitter) ? delay / 2 + Math.random() * delay / 2 : delay);
}

/**
 * The error an aborted call throws.
 */
export function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('Request aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Wait, unless the signal aborts first.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError(signal)); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run an operation, retrying it as configured.
 *
 * @param operation - The call, given the signal for this attempt (the
 *   caller's, joined with the attempt's timeout).
 * @param context - Reported to the events.
 * @param config - Retry configuration.
 * @param events - Retry events.
 * @param signal - Aborts the call and any wait between attempts.
 */
export async function withRetry<T>(
  operation: (signal?: AbortSignal) => Promise<T>,
  context: RetryContext,
  config: RetryConfig = {},
  events?: RetryEvents,
  signal?: AbortSignal,
): Promise<T> {
  const maxRetries = config.maxRetries ?? DEFAULTS.maxRetries;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) {
      throw abortError(signal);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = config.timeout ? new AbortController() : undefined;
    try {
      if (timeout) {
        timer = setTimeout(() => {
          events?.onTimeout?.(config.timeout!, context);
          timeout.abort(Object.assign(new Error(`Operation timed out after ${config.timeout}ms`), { name: 'TimeoutError' }));
        }, config.timeout);
      }
      const attemptSignal = timeout ? (signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal) : signal;
      const result = await operation(attemptSignal);
      events?.onSuccess?.(attempt, Date.now() - context.startTime, context);
      return result;
    } catch (e) {
      const error = timeout?.signal.aborted && !signal?.aborted ? timeout.signal.reason as Error : e as Error;
      if (signal?.aborted) {
        throw error;
      }
      if (attempt >= maxRetries || !isRetryableError(error, config)) {
        if (attempt >= maxRetries && isRetryableError(error, config)) {
          events?.onMaxRetriesExceeded?.(attempt, error, context);
        }
        throw error;
      }
      const delay = calculateBackoff(attempt, config, error);
      events?.onRetry?.(attempt, error, delay, context);
      await sleep(delay, signal);
    } finally {
      clearTimeout(timer);
    }
  }
}
