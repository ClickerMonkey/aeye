/**
 * Errors always say what happened: an HTTP error with an empty body (a 404
 * for a model id the API doesn't serve) names its status instead of
 * leaving just "[google] ".
 */

import { toGoogleError } from '../retry.js';
import { GoogleError } from '../types.js';

describe('google errors are never empty', () => {
  it.each([
    ['an empty message', Object.assign(new Error(''), { status: 404 })],
    ['an empty JSON body', Object.assign(new Error('{}'), { status: 404 })],
    ['whitespace', Object.assign(new Error('  '), { status: 404 })],
  ])('%s with a 404', (_, cause) => {
    const error = toGoogleError(cause);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error.message).toMatch(/^\[google\] .*404/);
    expect(error.message).not.toBe('[google] ');
  });

  it('keeps the API message and adds the status', () => {
    const error = toGoogleError(Object.assign(new Error(JSON.stringify({ error: { code: 400, message: 'Bad thing.', status: 'INVALID_ARGUMENT' } })), { status: 400 }));
    expect(error.message).toBe('[google] Bad thing. (HTTP 400)');
  });

  it('an error with no message and no status still says it failed', () => {
    expect(new GoogleError('').message).toBe('[google] The request failed with no error message');
  });
});
