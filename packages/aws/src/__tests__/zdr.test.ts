/**
 * Amazon Bedrock zero data retention: the account's (or project's) data
 * retention mode `none`, said by `privacy.zdrAccount`.
 */

import { AI, ZDRError, type AIContextAny, type ModelInfo } from '@aeye/ai';
import { AWSBedrockProvider } from '../aws.js';

const zdr: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: { zdr: true } };
const config = { region: 'us-east-1', credentials: { accessKeyId: 'a', secretAccessKey: 'b' } };
const info = (id: string, privacy: ModelInfo['privacy']): ModelInfo => ({ id, provider: 'aws', name: id, capabilities: new Set(['chat']), tier: 'flagship', pricing: {}, contextWindow: 1000, privacy });

describe('Bedrock zero data retention', () => {
  it('refuses without the account mode none, before sending', async () => {
    const provider = new AWSBedrockProvider(config);
    await expect(provider.createExecutor()({ messages: [{ role: 'user', content: 'Hi' }] }, zdr, { model: 'amazon.nova-micro-v1:0' })).rejects.toThrow(/zdrAccount/);
    await expect(provider.embed!({ inputs: ['a'], model: 'amazon.titan-embed-text-v2:0' }, zdr)).rejects.toBeInstanceOf(ZDRError);
  });

  it('allows ZDR models on an account that has it, never the Covered Models', () => {
    const provider = new AWSBedrockProvider({ ...config, privacy: { zdrAccount: true } });
    expect(provider.zdrRefusal(info('amazon.nova-micro-v1:0', { zdr: true, zdrBy: 'account' }))).toBeUndefined();
    expect(provider.zdrRefusal(info('anthropic.claude-fable-5', { zdr: false, reason: 'review retention' }))).toBe('review retention');
  });
});
