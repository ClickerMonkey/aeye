/**
 * Provider errors always say what happened: the cause's message, or its
 * HTTP status when it has none (an empty body), never just "[openai] ".
 */

import { ProviderError, providerErrorText } from '../types.js';

describe('provider errors are never empty', () => {
  it('adds the cause message', () => {
    expect(new ProviderError('openai', 'Failed to list models', new Error('401 Incorrect API key provided')).message)
      .toBe('[openai] Failed to list models: 401 Incorrect API key provided');
  });
  it('names the status of a cause with no message', () => {
    expect(new ProviderError('openrouter', '', Object.assign(new Error(''), { status: 404 })).message)
      .toBe('[openrouter] Request failed: HTTP 404 with no error message');
  });
  it('an empty message and no cause still says it failed', () => {
    expect(providerErrorText('')).toBe('Request failed');
  });
  it('does not repeat a cause already in the message', () => {
    expect(providerErrorText('Boom: 500 oops', new Error('500 oops'))).toBe('Boom: 500 oops');
  });
});
