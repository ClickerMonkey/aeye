/**
 * Errors the Anthropic provider throws.
 */

/**
 * Base error for the Anthropic provider, with the underlying error as its
 * cause.
 *
 * @example
 * ```typescript
 * throw new ProviderError('anthropic', 'Invalid model specified', originalError);
 * ```
 */
export class ProviderError extends Error {
  constructor(
    // The provider identifier
    public provider: string,
    message: string,
    // Original error that caused this provider error
    public cause?: Error
  ) {
    super(`[${provider}] ${message}`);
    this.name = 'ProviderError';
  }
}

/**
 * The API key was rejected (401) or lacks permission (403).
 */
export class ProviderAuthError extends ProviderError {
  constructor(provider: string, cause?: Error) {
    super(provider, 'Authentication failed', cause);
    this.name = 'ProviderAuthError';
  }
}

/**
 * Rate limited (429) or overloaded (529) after every retry, with the wait
 * the API asked for when it said.
 */
export class RateLimitError extends ProviderError {
  constructor(
    provider: string,
    message: string,
    // Seconds to wait before retrying, from `retry-after`
    public retryAfter?: number,
    cause?: Error
  ) {
    super(provider, message, cause);
    this.name = 'RateLimitError';
  }
}

/**
 * A spend limit was reached (a 429 that waiting doesn't fix).
 */
export class ProviderQuotaError extends ProviderError {
  constructor(provider: string, cause?: Error) {
    super(provider, 'Spend limit reached', cause);
    this.name = 'ProviderQuotaError';
  }
}

/**
 * The prompt is longer than the model's context window.
 */
export class ContextWindowError extends ProviderError {
  constructor(
    provider: string,
    message: string,
    // The context window in tokens, when the error says
    public contextWindow?: number,
    cause?: Error
  ) {
    super(provider, message, cause);
    this.name = 'ContextWindowError';
  }
}
