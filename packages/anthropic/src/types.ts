/**
 * Errors the Anthropic provider throws.
 */

/**
 * The text of a provider error: what failed, then what the cause says. A
 * cause with no message of its own (an HTTP error with an empty body) still
 * gives its status, so the error is never just the provider's name.
 */
export function providerErrorText(message: string, cause?: Error): string {
  const what = message.trim();
  const detail = cause?.message?.trim();
  const status = (cause as { status?: unknown } | undefined)?.status;
  const parts = [what || (detail ? '' : 'Request failed')].filter(Boolean);
  if (detail && !what.includes(detail)) parts.push(detail);
  else if (!detail && typeof status === 'number' && !what.includes(String(status))) parts.push(`HTTP ${status} with no error message`);
  return parts.join(': ');
}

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
    super(`[${provider}] ${providerErrorText(message, cause)}`);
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
