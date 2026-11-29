/**
 * Google Integration Test Setup
 *
 * The tests run when GEMINI_API_KEY (or GOOGLE_API_KEY) is set, from the
 * environment or the repo's .env.test, and are skipped otherwise.
 */

import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../../.env.test') });

export const getAPIKey = (): string => {
  const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!key) {
    throw new Error('Missing GEMINI_API_KEY (or GOOGLE_API_KEY) in the environment or .env.test.');
  }
  return key;
};

export const hasAPIKey = (): boolean => !!(process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY);

export const skipIfNoAPIKey = () => {
  if (!hasAPIKey()) {
    console.warn('Skipping Google integration tests - no GEMINI_API_KEY or GOOGLE_API_KEY');
    return describe.skip;
  }
  return describe;
};

/**
 * Models the tests use: a free-tier Flash-Lite for most features, a paid
 * Gemini 4 and Pro for the thinking and tool paths that differ, and the
 * media models. Override any with GOOGLE_TEST_<NAME>.
 */
export const MODELS = {
  flash: process.env.GOOGLE_TEST_FLASH ?? 'gemini-3.5-flash-lite',
  flash3: process.env.GOOGLE_TEST_FLASH3 ?? 'gemini-3.8-flash',
  gemini4: process.env.GOOGLE_TEST_GEMINI4 ?? 'gemini-4-hydrogen',
  pro: process.env.GOOGLE_TEST_PRO ?? 'gemini-3.1-pro-preview',
  embedding: process.env.GOOGLE_TEST_EMBEDDING ?? 'gemini-embedding-2',
  image: process.env.GOOGLE_TEST_IMAGE ?? 'gemini-3.1-flash-lite-image',
  tts: process.env.GOOGLE_TEST_TTS ?? 'gemini-3.8-flash-lite-tts',
  transcribe: process.env.GOOGLE_TEST_TRANSCRIBE ?? 'gemini-3.5-transcribe',
  decision: process.env.GOOGLE_TEST_DECISION ?? 'gemini-decision-1',
};
