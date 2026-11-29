/**
 * Errors the Google provider throws, so callers can tell failures apart
 * without reading the Gemini API's error bodies.
 */

/**
 * A Gemini API error body, as the SDK puts it in `ApiError.message`.
 */
export interface GoogleErrorBody {
  /** HTTP status code */
  code?: number;
  /** What went wrong */
  message?: string;
  /** gRPC status, such as `RESOURCE_EXHAUSTED` */
  status?: string;
  /** `ErrorInfo`, `RetryInfo`, `QuotaFailure` and the like */
  details?: Array<Record<string, any>>;
}

/**
 * Base class for errors from the Google provider. `status` is the HTTP
 * status when the API answered with one.
 */
export class GoogleError extends Error {
  constructor(
    message: string,
    public cause?: Error,
    public status?: number,
    public body?: GoogleErrorBody,
  ) {
    // Never just "[google] ": an empty message says so, and an HTTP status is always named
    const text = message.trim() || 'The request failed with no error message';
    super(`[google] ${text}${status && !text.includes(String(status)) ? ` (HTTP ${status})` : ''}`);
    this.name = 'GoogleError';
  }
}

/**
 * The API key or credentials were refused (401/403), or the key is invalid.
 */
export class GoogleAuthError extends GoogleError {
  constructor(message: string, cause?: Error, status?: number, body?: GoogleErrorBody) {
    super(`Authentication failed: ${message}`, cause, status, body);
    this.name = 'GoogleAuthError';
  }
}

/**
 * A rate limit was hit (429). `retryAfter` is in seconds, when the API said.
 */
export class GoogleRateLimitError extends GoogleError {
  constructor(message: string, public retryAfter?: number, cause?: Error, status?: number, body?: GoogleErrorBody) {
    super(`Rate limit exceeded: ${message}`, cause, status, body);
    this.name = 'GoogleRateLimitError';
  }
}

/**
 * The account's quota or prepaid credit ran out (429 with a daily or
 * monthly quota, or 402).
 */
export class GoogleQuotaError extends GoogleError {
  constructor(message: string, cause?: Error, status?: number, body?: GoogleErrorBody) {
    super(`Quota exceeded: ${message}`, cause, status, body);
    this.name = 'GoogleQuotaError';
  }
}

/**
 * The request was longer than the model's context window.
 */
export class GoogleContextWindowError extends GoogleError {
  constructor(message: string, public contextWindow?: number, cause?: Error, status?: number, body?: GoogleErrorBody) {
    super(message, cause, status, body);
    this.name = 'GoogleContextWindowError';
  }
}

/**
 * The prompt or the answer was blocked by safety filters, where the API
 * fails the call instead of returning a blocked response (the Decisions API).
 */
export class GoogleSafetyError extends GoogleError {
  constructor(message: string, public reason?: string, cause?: Error, status?: number, body?: GoogleErrorBody) {
    super(message, cause, status, body);
    this.name = 'GoogleSafetyError';
  }
}
