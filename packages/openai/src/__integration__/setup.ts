/**
 * OpenAI Integration Test Setup
 */

import dotenv from 'dotenv';
import path from 'path';

// Load .env.test from root
dotenv.config({ path: path.resolve(__dirname, '../../../../.env.test') });

export const getAPIKey = (): string => {
  const key = process.env.OPENAI_API_KEY;

  if (!key) {
    throw new Error(
      'Missing OPENAI_API_KEY in environment. ' +
      'Add it to .env.test or set it as an environment variable.'
    );
  }

  return key;
};

export const hasAPIKey = (): boolean => {
  return !!process.env.OPENAI_API_KEY;
};

/**
 * Live suites run only when asked (OPENAI_LIVE=1) and a key is set: a key in
 * the environment alone never makes `npm test` spend money.
 */
export const liveEnabled = (): boolean => hasAPIKey() && process.env.OPENAI_LIVE === '1';

export const skipIfNoAPIKey = () => {
  if (!liveEnabled()) {
    console.warn('Skipping OpenAI integration tests - set OPENAI_LIVE=1 (and OPENAI_API_KEY) to run them');
    return describe.skip;
  }
  return describe;
};
