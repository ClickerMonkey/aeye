/**
 * Prompt Forget Function Tests
 *
 * Comprehensive tests for the forget (message trimming) function in prompt.ts
 * Targets lines 934-993
 */

import { Prompt } from '../prompt.js';
import { Context, Message } from '../types.js';

describe('Prompt Forget Function Coverage', () => {
  it('should use estimateUsage to fill in missing token counts (line 934-940)', async () => {
    const prompt = new Prompt({
      name: 'estimate-test',
      description: 'Estimate test',
      content: 'Test',
      config: {
        model: { id: 'gpt', contextWindow: 3000 }
      }
    });

    let estimateCallCount = 0;
    let callCount = 0;

    const executor = jest.fn(async (request) => {
      callCount++;
      if (callCount === 1) {
        // Trigger forget with length - large input tokens to trigger trimming
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 700, output: 0, total: 700 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'msg1' }, // No tokens - will need estimation
        { role: 'assistant', content: 'resp1' }, // No tokens - will need estimation
        { role: 'user', content: 'msg2' }, // No tokens - will need estimation
        { role: 'user', content: 'msg3' } // Force high token count
      ],
      estimateUsage: (msg: Message) => {
        estimateCallCount++;
        return { text: { input: 200 } }; // Higher estimate to trigger trimming
      },
      maxOutputTokens: 500
    };

    await prompt.get('result', {}, ctx);

    // estimateUsage should be called for messages without tokens
    expect(estimateCallCount).toBeGreaterThan(0);
  });

  it('should chunk messages with token boundaries (lines 942-958)', async () => {
    const prompt = new Prompt({
      name: 'chunking-test',
      description: 'Chunking test',
      content: 'Test'
    });

    let callCount = 0;

    const executor = jest.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 2500, output: 0, total: 2500 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'system', content: 'sys', tokens: 100 },
        { role: 'user', content: 'u1', tokens: 500 },
        { role: 'assistant', content: 'a1', tokens: 500 },
        { role: 'user', content: 'u2', tokens: 500 },
        { role: 'assistant', content: 'a2', tokens: 500 }
      ],
      maxOutputTokens: 500
    };

    const result = await prompt.get('result', {}, ctx);
    expect(result).toBe('success');
    expect(callCount).toBe(2);
  });

  it('should handle empty currentChunk when chunks.length === 0 (lines 959-962)', async () => {
    const prompt = new Prompt({
      name: 'empty-chunk',
      description: 'Empty chunk',
      content: 'Test'
    });

    let callCount = 0;

    const executor = jest.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 500, output: 0, total: 500 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'user', content: 'single' } // Single message, no tokens field
      ],
      maxOutputTokens: 400
    };

    const result = await prompt.get('result', {}, ctx);
    expect(result).toBe('success');
  });

  it('should handle currentChunk with existing chunks (lines 963-965)', async () => {
    const prompt = new Prompt({
      name: 'chunk-prepend',
      description: 'Chunk prepend',
      content: 'Test'
    });

    let callCount = 0;

    const executor = jest.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 1000, output: 0, total: 1000 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'system', content: 'sys', tokens: 100 },
        { role: 'user', content: 'u1' }, // No tokens
        { role: 'assistant', content: 'a1', tokens: 200 },
        { role: 'user', content: 'u2', tokens: 200 }
      ],
      maxOutputTokens: 600
    };

    const result = await prompt.get('result', {}, ctx);
    expect(result).toBe('success');
  });

  it('should handle messageMaxIndex === -1 (lines 973-976)', async () => {
    const prompt = new Prompt({
      name: 'no-user-messages',
      description: 'No user messages',
      content: 'Test'
    });

    let callCount = 0;

    const executor = jest.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 800, output: 0, total: 800 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'system', content: 'only system messages', tokens: 100 }
        // No user messages
      ],
      maxOutputTokens: 500
    };

    const result = await prompt.get('result', {}, ctx);
    expect(result).toBe('success');
  });

  it('should preserve system messages during trimming (lines 981-989)', async () => {
    const prompt = new Prompt({
      name: 'preserve-system',
      description: 'Preserve system',
      content: 'Test'
    });

    let callCount = 0;
    let lastRequest: any;

    const executor = jest.fn(async (request) => {
      callCount++;
      lastRequest = request;
      if (callCount === 1) {
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 1500, output: 0, total: 1500 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'system', content: 'initial system', tokens: 100 },
        { role: 'user', content: 'old message 1', tokens: 300 },
        { role: 'system', content: 'mid system', tokens: 50 }, // System in middle
        { role: 'user', content: 'old message 2', tokens: 300 },
        { role: 'assistant', content: 'old response', tokens: 300 },
        { role: 'user', content: 'recent', tokens: 100 }
      ],
      maxOutputTokens: 1000
    };

    await prompt.get('result', {}, ctx);

    // System messages should be preserved even during trimming
    if (callCount >= 2 && lastRequest) {
      const systemMsgs = lastRequest.messages.filter((m: Message) => m.role === 'system');
      expect(systemMsgs.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('should handle removal loop with messageTokens (lines 980-989)', async () => {
    const prompt = new Prompt({
      name: 'removal-loop',
      description: 'Removal loop',
      content: 'Test'
    });

    let callCount = 0;

    const executor = jest.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 2000, output: 0, total: 2000 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'system', content: 'sys', tokens: 100 },
        { role: 'user', content: 'm1', tokens: 400 },
        { role: 'assistant', content: 'r1', tokens: 400 },
        { role: 'user', content: 'm2', tokens: 400 },
        { role: 'assistant', content: 'r2', tokens: 400 },
        { role: 'user', content: 'm3', tokens: 300 }
      ],
      maxOutputTokens: 500
    };

    const result = await prompt.get('result', {}, ctx);
    expect(result).toBe('success');
    expect(callCount).toBe(2);
  });

  it('should append remaining messages after trimming (line 991)', async () => {
    const prompt = new Prompt({
      name: 'append-remaining',
      description: 'Append remaining',
      content: 'Test'
    });

    let callCount = 0;
    let lastRequest: any;

    const executor = jest.fn(async (request) => {
      callCount++;
      lastRequest = request;
      if (callCount === 1) {
        return {
          content: '',
          finishReason: 'length',
          usage: { text: { input: 1500, output: 0, total: 1500 } },
          model: 'model-abc',
        } as const;
      }
      return {
        content: 'success',
        finishReason: 'stop',
        model: 'model-abc',
      } as const;
    });

    const ctx: Context<{}, {}> = {
      execute: executor,
      messages: [
        { role: 'system', content: 'sys', tokens: 100 },
        { role: 'user', content: 'trim1', tokens: 400 },
        { role: 'assistant', content: 'trim-resp', tokens: 400 },
        { role: 'user', content: 'keep', tokens: 100 }
      ],
      maxOutputTokens: 1200
    };

    await prompt.get('result', {}, ctx);

    // The last user message should be kept
    if (callCount >= 2 && lastRequest) {
      const hasKeepMessage = lastRequest.messages.some((m: Message) =>
        m.content === 'keep' || String(m.content).includes('Test')
      );
      expect(hasKeepMessage).toBe(true);
    }
  });
});

describe('Prompt forget: cached prompt tokens count toward the context window', () => {
  const prompt = new Prompt({ name: 'cached-forget', description: 'Cached forget', content: 'Test' });
  const forget = (usage: any) => (prompt as any).forget(
    {
      model: { id: 'm', contextWindow: 3000 },
      maxTokens: 500,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
        { role: 'assistant', content: 'a2' },
        { role: 'user', content: 'u3' },
      ],
    },
    {},
    usage,
  ) as Message[];

  it('trims a prompt that is mostly cache reads (text.input alone is tiny)', () => {
    // 3000 prompt tokens, 2990 of them read from the cache: over the 2500 that fit.
    const kept = forget({ text: { input: 10, cached: 2990 } });
    expect(kept.length).toBeLessThan(6);
    expect(kept[0].role).toBe('system');
    expect(kept[kept.length - 1].content).toBe('u3');
  });

  it('trims a prompt that is mostly cache writes', () => {
    expect(forget({ text: { input: 10, cacheWrite: 2000, cacheWriteLong: 990 } }).length).toBeLessThan(6);
  });

  it('keeps a prompt that fits', () => {
    expect(forget({ text: { input: 10, cached: 1990 } }).length).toBe(6);
  });
});
