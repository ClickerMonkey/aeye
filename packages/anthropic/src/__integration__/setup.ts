/**
 * Anthropic Integration Test Setup
 */

import dotenv from 'dotenv';
import path from 'path';

// Load .env.test from root
dotenv.config({ path: path.resolve(__dirname, '../../../../.env.test'), quiet: true } as dotenv.DotenvConfigOptions);

export const getAPIKey = (): string => {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    throw new Error('Missing ANTHROPIC_API_KEY in environment. Add it to .env.test or set it as an environment variable.');
  }
  return key;
};

export const hasAPIKey = (): boolean => !!process.env.ANTHROPIC_API_KEY;

export const skipIfNoAPIKey = () => {
  if (!hasAPIKey()) {
    console.warn('Skipping Anthropic integration tests - no API key found');
    return describe.skip;
  }
  return describe;
};
