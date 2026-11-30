/**
 * Google zero data retention: never on the Gemini API; on Vertex AI only for
 * a project set up for it, without grounding or explicit caching.
 */

import { ZDRError, type AIContextAny, type Request } from '@aeye/ai';
import { content, ctx, FakeFetch, info, provider } from './fake.js';

const zdr: AIContextAny = { ...ctx, metadata: { zdr: true } };
const hi: Request = { messages: [{ role: 'user', content: 'Hi' }] };

describe('Google zero data retention', () => {
  it('the Gemini API refuses every ZDR call, before sending', async () => {
    const fake = new FakeFetch().reply(content([{ text: 'ok' }]));
    const google = provider(fake);
    await expect(google.createExecutor()(hi, zdr, { model: 'gemini-3.5-flash' })).rejects.toThrow(/Gemini API logs prompts/);
    expect(google.zdrRefusal(info('gemini-3.5-flash'))).toMatch(/no zero data retention/);
    expect(fake.sent).toHaveLength(0);
  });

  it('Vertex AI needs the project set up for it, and refuses grounding and explicit caching', () => {
    const fake = new FakeFetch();
    expect(provider(fake, { vertexai: true }).zdrRefusal(info('gemini-3.5-flash'))).toMatch(/zdrAccount/);
    const vertex = provider(fake, { vertexai: true, privacy: { zdrAccount: true } });
    expect(vertex.zdrRefusal(info('gemini-3.5-flash'))).toBeUndefined();
    const prepare = (p: unknown, request: object) => (p as { prepare: (...args: unknown[]) => unknown }).prepare('chat', request, zdr, undefined, undefined, undefined, 'chat');
    expect(() => prepare(vertex, { ...hi, model: 'gemini-3.5-flash', hostedTools: [{ type: 'web_search' }] })).toThrow(/web_search/);
    const caching = provider(fake, { vertexai: true, privacy: { zdrAccount: true }, explicitCaching: true });
    expect(() => prepare(caching, { ...hi, model: 'gemini-3.5-flash' })).toThrow(ZDRError);
  });
});
