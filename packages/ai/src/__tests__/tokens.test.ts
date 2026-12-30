/**
 * Token estimates by tokenizer family: every family has a ratio, unknown ones read at the default, and an estimate
 * rounds up and is 0 only for nothing.
 */

import { charsPerToken, DEFAULT_CHARS_PER_TOKEN, estimateTokens, TOKENIZER_CHARS_PER_TOKEN } from '../tokens.js';
import type { ModelTokenizer } from '../types.js';

describe('charsPerToken', () => {
  it('reads a model\'s tokenizer family, or the family itself', () => {
    expect(charsPerToken({ tokenizer: 'Claude' })).toBe(3.8);
    expect(charsPerToken('Llama3')).toBe(3.5);
    expect(charsPerToken({ tokenizer: 'GPT' })).toBe(4);
  });

  it('reads an unknown or missing tokenizer at the default', () => {
    expect(charsPerToken()).toBe(DEFAULT_CHARS_PER_TOKEN);
    expect(charsPerToken({})).toBe(DEFAULT_CHARS_PER_TOKEN);
    expect(charsPerToken('Nope' as ModelTokenizer)).toBe(DEFAULT_CHARS_PER_TOKEN);
  });

  it('gives every family a sane ratio', () => {
    for (const ratio of Object.values(TOKENIZER_CHARS_PER_TOKEN)) {
      expect(ratio).toBeGreaterThanOrEqual(2);
      expect(ratio).toBeLessThanOrEqual(6);
    }
  });
});

describe('estimateTokens', () => {
  it('divides the length by the ratio, rounding up', () => {
    expect(estimateTokens('abcdefgh')).toBe(2);
    expect(estimateTokens('abcdefghi')).toBe(3);
    expect(estimateTokens('a'.repeat(35), { tokenizer: 'Qwen3' })).toBe(10);
    expect(estimateTokens('a'.repeat(38), 'Claude')).toBe(10);
  });

  it('takes a count of characters too', () => {
    expect(estimateTokens(400)).toBe(100);
    expect(estimateTokens(380, 'Claude')).toBe(100);
  });

  it('is 0 for nothing', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(-5)).toBe(0);
  });
});
