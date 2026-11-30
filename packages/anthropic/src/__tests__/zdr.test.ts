/**
 * Anthropic zero data retention: an organization arrangement, no request
 * parameter; Covered Models, code execution, the MCP connector, batches and
 * file uploads keep data and are refused.
 */

import { ZDRError, type AIContextAny, type ModelInfo, type Request } from '@aeye/ai';
import { ctx, fakeProvider, message } from './fake.js';

const zdr: AIContextAny = { ...ctx, metadata: { zdr: true } };
const hi: Request = { messages: [{ role: 'user', content: 'Hi' }] };
const info = (id: string, privacy: ModelInfo['privacy']): ModelInfo => ({ id, provider: 'anthropic', name: id, capabilities: new Set(['chat']), tier: 'flagship', pricing: {}, contextWindow: 200000, privacy });

describe('Anthropic zero data retention', () => {
  it('refuses without the organization arrangement, before sending', async () => {
    const { api, provider } = fakeProvider();
    await expect(provider.createExecutor()(hi, zdr, { model: 'claude-sonnet-5' })).rejects.toThrow(/zdrAccount/);
    expect(api.sent).toHaveLength(0);
  });

  it('sends a ZDR call as it is for an organization that has it', async () => {
    const { api, provider } = fakeProvider({ privacy: { zdrAccount: true } });
    api.reply({ json: message([{ type: 'text', text: 'ok', citations: null }]) });
    const response = await provider.createExecutor()(hi, zdr, { model: 'claude-sonnet-5' });
    expect(response.content).toBe('ok');
    expect(api.sent).toHaveLength(1);
  });

  it('refuses Covered Models, code execution, the MCP connector and batches', async () => {
    const { api, provider } = fakeProvider({ privacy: { zdrAccount: true } });
    const fable = info('claude-fable-5', { zdr: false, reason: 'Covered Models keep 30 days' });
    await expect(provider.createExecutor()(hi, { ...zdr, metadata: { zdr: true, model: fable } }, { model: fable })).rejects.toThrow(/Covered Models/);
    await expect(provider.createExecutor()({ ...hi, hostedTools: [{ type: 'code_interpreter' }] }, zdr, { model: 'claude-sonnet-5' })).rejects.toThrow(/code_interpreter/);
    await expect(provider.createExecutor()({ ...hi, hostedTools: [{ type: 'mcp', label: 'x', url: 'https://x.test' }] }, zdr, { model: 'claude-sonnet-5' })).rejects.toThrow(/MCP connector/);
    await expect(provider.submitBatch!([{ ...hi, model: 'claude-sonnet-5' }], zdr)).rejects.toBeInstanceOf(ZDRError);
    expect(api.sent).toHaveLength(0);
  });

  it('requires it for every call with privacy.requireZDR', async () => {
    const { api, provider } = fakeProvider({ privacy: { requireZDR: true } });
    expect(provider.requiresZDR()).toBe(true);
    await expect(provider.createExecutor()(hi, ctx, { model: 'claude-sonnet-5' })).rejects.toBeInstanceOf(ZDRError);
    expect(api.sent).toHaveLength(0);
  });
});
