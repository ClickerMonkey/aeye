/**
 * Sign in with ChatGPT, and chat on the user's plan. The real SDK runs over a
 * fake `fetch`, so these check what goes on the wire.
 */

import { AI, type AIContextAny, type Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import { generateKeyPairSync, sign } from 'node:crypto';
import { openaiModels } from '../../../models/src/models/openai.js';
import {
  ChatGPTAuthError, type ChatGPTCredentials, ChatGPTPlanError, ChatGPTProvider, ChatGPTSession, createChatGPTHostId, finishChatGPTSignIn, hasPlanUsage,
  signInWithChatGPT, startChatGPTSignIn,
} from '../index.js';

const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };
const hi: Request = { messages: [{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Hi' }] };
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** An id token as OpenAI signs it. */
function idToken(claims: object, key = privateKey): string {
  const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part({
    iss: 'https://auth.openai.com', aud: 'oaiapp_1', sub: 'user_1', email: 'sam@example.com', exp: Math.floor(Date.now() / 1000) + 3600, ...claims,
  })}`;
  return `${body}.${sign('sha256', Buffer.from(body), key).toString('base64url')}`;
}

interface Sent { url: string; authorization: string | null; form: URLSearchParams; json: any }

/** A fake OpenAI: answers each URL (by how it ends), and keeps what was sent. */
function fake(answers: Record<string, (sent: Sent) => globalThis.Response | Promise<globalThis.Response>>) {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | globalThis.Request, init: RequestInit = {}) => {
    const url = input instanceof globalThis.Request ? input.url : String(input);
    const body = typeof init.body === 'string' ? init.body : '';
    const call: Sent = { url, authorization: new Headers(init.headers).get('authorization'), form: new URLSearchParams(body), json: body.startsWith('{') ? JSON.parse(body) : undefined };
    sent.push(call);
    const answer = Object.entries(answers).find(([end]) => url.endsWith(end));
    if (!answer) throw new Error(`Nothing answers ${url}`);
    return answer[1](call);
  }) as typeof globalThis.fetch;
  return { fetch, sent, to: (end: string) => sent.filter(call => call.url.endsWith(end)) };
}

const jwks = () => Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] });
const tokens = (extra: object = {}) => Response.json({ access_token: 'at_2', refresh_token: 'rt_2', expires_in: 3600, scope: SCOPES, ...extra });

const credentials = (extra: Partial<ChatGPTCredentials> = {}): ChatGPTCredentials => ({
  clientId: 'oaiapp_1', subject: 'user_1', email: 'sam@example.com', accessToken: 'at_1', refreshToken: 'rt_1', expiresAt: Date.now() + 3600_000, scopes: SCOPES.split(' '), ...extra,
});

const rejection = async (promise: Promise<unknown>) => promise.then(() => { throw new Error('It should have failed'); }, (error: ChatGPTAuthError & ChatGPTPlanError) => error);

describe('sign-in', () => {
  const redirectUri = 'http://127.0.0.1:1455/auth/callback';
  const hostId = createChatGPTHostId();
  const begin = (account?: { clientId: string; subject?: string; email?: string }) => startChatGPTSignIn({ appName: 'Test App', hostId, redirectUri, account });
  const back = (state: string, extra = '&client_id=oaiapp_1') => `${redirectUri}?code=c1&state=${state}${extra}`;

  it('registers the app for a new account, and signs in to a known one', async () => {
    expect(hostId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    const first = new URL((await begin()).url);
    expect(first.origin + first.pathname).toBe('https://auth.openai.com/api/accounts/authorize');
    expect(Object.fromEntries(first.searchParams)).toMatchObject({
      client_id: 'dynamic_agent_client', agent_name_hint: 'Test App', ext_agent_host_id: hostId, response_type: 'code', redirect_uri: redirectUri, scope: SCOPES,
      resource: 'https://api.openai.com/v1', code_challenge_method: 'S256',
    });
    const again = new URL((await begin({ clientId: 'oaiapp_1', email: 'sam@example.com' })).url).searchParams;
    expect(again.get('client_id')).toBe('oaiapp_1');
    expect(again.get('login_hint')).toBe('sam@example.com');
    expect(again.has('agent_name_hint')).toBe(false);
  });

  it('exchanges the code and checks who signed in', async () => {
    const signIn = await begin();
    const openai = fake({ '/oauth/token': () => tokens({ id_token: idToken({ nonce: signIn.nonce }) }), '/jwks.json': jwks });
    // The pending sign-in survives being stored
    const result = await finishChatGPTSignIn(JSON.parse(JSON.stringify(signIn)), back(signIn.state), openai);

    expect(result).toMatchObject({ clientId: 'oaiapp_1', subject: 'user_1', email: 'sam@example.com', accessToken: 'at_2', refreshToken: 'rt_2' });
    expect(hasPlanUsage(result)).toBe(true);
    expect(Object.fromEntries(openai.to('/oauth/token')[0].form)).toEqual({
      grant_type: 'authorization_code', client_id: 'oaiapp_1', code: 'c1', code_verifier: signIn.verifier, redirect_uri: redirectUri, resource: 'https://api.openai.com/v1',
    });
  });

  it('keeps a sign-in whose plan was not shared', async () => {
    const signIn = await begin();
    const openai = fake({ '/oauth/token': () => Response.json({ id_token: idToken({ nonce: signIn.nonce }), scope: 'openid email' }), '/jwks.json': jwks });
    const result = await finishChatGPTSignIn(signIn, back(signIn.state), openai);
    expect(hasPlanUsage(result)).toBe(false);
    const session = new ChatGPTSession({ credentials: result, onChange: () => undefined });
    expect(await rejection(session.token())).toMatchObject({ code: 'plan_usage_declined', signInNeeded: true });
  });

  it('refuses a callback that is not this sign-in\'s', async () => {
    const signIn = await begin({ clientId: 'oaiapp_1' });
    const codes = await Promise.all([
      'not an address', back('other'), `${redirectUri}?error=access_denied&state=${signIn.state}`, back(signIn.state, '&client_id=oaiapp_2'),
    ].map(callback => rejection(finishChatGPTSignIn(signIn, callback, fake({}))).then(error => error.code)));
    expect(codes).toEqual(['invalid_callback', 'state_mismatch', 'access_denied', 'registration_incomplete']);
  });

  it('refuses an identity it can\'t prove, and keeps the registration', async () => {
    const signIn = await begin();
    const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const nonce = signIn.nonce;
    for (const token of [
      idToken({ nonce }, stranger), idToken({ nonce: 'other' }), idToken({ nonce, aud: 'oaiapp_2' }), idToken({ nonce, iss: 'https://example.com' }), idToken({ nonce, exp: 1 }), 'x',
    ]) {
      const error = await rejection(finishChatGPTSignIn(signIn, back(signIn.state), fake({ '/oauth/token': () => tokens({ id_token: token }), '/jwks.json': jwks })));
      expect(error).toMatchObject({ code: 'invalid_id_token', clientId: 'oaiapp_1' });
    }
    const other = await begin({ clientId: 'oaiapp_1', subject: 'user_9' });
    const mismatch = fake({ '/oauth/token': () => tokens({ id_token: idToken({ nonce: other.nonce }) }), '/jwks.json': jwks });
    expect(await rejection(finishChatGPTSignIn(other, back(other.state), mismatch))).toMatchObject({ code: 'account_mismatch' });
  });

  it('hears the browser come back on this computer', async () => {
    let nonce = '';
    const openai = fake({ '/oauth/token': () => tokens({ id_token: idToken({ nonce }) }), '/jwks.json': jwks });
    let strangers = 0;
    const result = await signInWithChatGPT({
      appName: 'Test App', hostId, fetch: openai.fetch,
      open: async (link) => {
        const asked = new URL(link).searchParams;
        nonce = asked.get('nonce')!;
        const callback = asked.get('redirect_uri')!;
        expect(callback).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
        strangers = (await fetch(`${callback}?code=c0&state=other`)).status;
        expect((await fetch(`${callback}?code=c1&client_id=oaiapp_1&state=${asked.get('state')}`)).status).toBe(200);
      },
    });
    expect(strangers).toBe(404);
    expect(result.accessToken).toBe('at_2');

    const stop = new AbortController();
    expect(await rejection(signInWithChatGPT({ appName: 'Test App', hostId, signal: stop.signal, open: () => stop.abort() }))).toMatchObject({ code: 'cancelled' });
  });
});

describe('session', () => {
  it('renews once for everyone, and stores the new tokens before handing them out', async () => {
    const order: string[] = [];
    const openai = fake({ '/oauth/token': () => { order.push('renewed'); return tokens(); } });
    const session = new ChatGPTSession({
      credentials: credentials({ expiresAt: Date.now() + 60_000 }), fetch: openai.fetch,
      onChange: async ({ refreshToken }) => { await new Promise(resolve => setTimeout(resolve, 5)); order.push(`stored ${refreshToken}`); },
    });
    const got = await Promise.all([1, 2, 3].map(() => session.token().then((token) => { order.push(token); return token; })));
    expect(got).toEqual(['at_2', 'at_2', 'at_2']);
    expect(order).toEqual(['renewed', 'stored rt_2', 'at_2', 'at_2', 'at_2']);
    expect(openai.sent[0].form.get('refresh_token')).toBe('rt_1');
    // A token with time left is used as it is
    await session.token();
    expect(openai.sent).toHaveLength(1);
  });

  it('stores again what it could not store', async () => {
    const openai = fake({ '/oauth/token': () => tokens() });
    const onChange = jest.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
    const session = new ChatGPTSession({ credentials: credentials({ expiresAt: 0 }), fetch: openai.fetch, onChange });
    await expect(session.token()).rejects.toThrow('disk full');
    expect(await session.token()).toBe('at_2');
    // The old refresh token is spent: it must not be sent twice
    expect(openai.sent).toHaveLength(1);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('tells a sign-in that ended from one that can\'t be renewed right now', async () => {
    const make = (answer: () => globalThis.Response) => {
      const openai = fake({ '/oauth/token': answer });
      return { openai, session: new ChatGPTSession({ credentials: credentials({ expiresAt: 0 }), fetch: openai.fetch, onChange: () => undefined }) };
    };
    const ended = make(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    expect(await rejection(ended.session.token())).toMatchObject({ code: 'invalid_grant', signInNeeded: true });
    await rejection(ended.session.token());
    expect(ended.openai.sent).toHaveLength(1);

    let down = true;
    const outage = make(() => down ? new Response('', { status: 503 }) : tokens());
    expect(await rejection(outage.session.token())).toMatchObject({ signInNeeded: false, retryable: true });
    down = false;
    expect(await outage.session.token()).toBe('at_2');

    const swapped = make(() => tokens({ id_token: idToken({ sub: 'user_9' }) }));
    expect(await rejection(swapped.session.token())).toMatchObject({ code: 'account_mismatch', signInNeeded: true });
    expect(swapped.session.credentials.accessToken).toBe('at_1');
  });

  it('signs out, and still knows the account', async () => {
    const openai = fake({ '/oauth/revoke': () => new Response('') });
    const onChange = jest.fn();
    const session = new ChatGPTSession({ credentials: credentials(), fetch: openai.fetch, onChange });
    expect(await session.signOut()).toBe(true);
    expect(Object.fromEntries(openai.sent[0].form)).toEqual({ token: 'rt_1', token_type_hint: 'refresh_token', client_id: 'oaiapp_1' });
    expect(onChange).toHaveBeenCalledWith({ clientId: 'oaiapp_1', subject: 'user_1', email: 'sam@example.com', expiresAt: 0, scopes: [] });
    expect(await rejection(session.token())).toMatchObject({ signInNeeded: true });
  });
});

describe('provider', () => {
  const stream = (...events: object[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  const completed = { type: 'response.completed', response: { output: [], usage: { input_tokens: 5, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 2, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 7 } } };
  const says = (text: string) => ({ type: 'response.output_text.delta', delta: text });
  const answer = () => stream(says('Hel'), says('lo'), completed);

  function plan(responses: (sent: Sent) => globalThis.Response, more: Parameters<typeof fake>[0] = {}) {
    const openai = fake({ '/responses': responses, '/oauth/token': () => tokens(), ...more });
    const session = new ChatGPTSession({ credentials: credentials(), fetch: openai.fetch, onChange: () => undefined });
    const provider = new ChatGPTProvider({ session, models: openaiModels, fetch: openai.fetch, retry: { initialDelay: 1 } });
    return { openai, provider, ask: (request: Request, model = 'gpt-6.2-sol') => provider.createExecutor()(request, ctx, { model }) };
  }

  it('answers whole requests from a stream, with the user\'s token and nothing the plan refuses', async () => {
    process.env.OPENAI_BASE_URL = 'https://elsewhere.example.com';
    const { openai, ask } = plan(answer);
    try {
      const response = await ask({
        ...hi, maxTokens: 100, temperature: 0.5, topP: 0.9, metadata: { run: '1' }, userKey: 'u1', moderate: true, cacheKey: 'k', extra: { truncation: 'auto' },
      });
      expect(response).toMatchObject({ content: 'Hello', finishReason: 'stop' });
    } finally {
      delete process.env.OPENAI_BASE_URL;
    }
    const [{ url, authorization, json }] = openai.sent;
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(authorization).toBe('Bearer at_1');
    expect(json).toEqual({
      model: 'gpt-6.2-sol', store: false, stream: true, include: ['reasoning.encrypted_content'], prompt_cache_key: 'k', text: {},
      input: [{ role: 'developer', content: [expect.objectContaining({ text: 'Be brief' })] }, { role: 'user', content: [expect.objectContaining({ text: 'Hi' })] }],
    });
  });

  it('sends tools in a namespace, and earlier calls with it', async () => {
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_2', name: 'weather', namespace: 'app', arguments: '{"city":"LA"}' };
    const { openai, ask } = plan(() => stream({ type: 'response.output_item.added', item: { ...call, arguments: '' } }, { type: 'response.output_item.done', item: call }, completed));
    const tools = [
      { name: 'weather', parameters: a.object({ city: a.string() }).bind(), defer: true },
      { name: 'time', parameters: a.object({ city: a.string() }).bind() },
    ];
    const messages: Request['messages'] = [
      ...hi.messages,
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'weather', arguments: '{"city":"SF"}' }] },
      { role: 'tool', toolCallId: 'call_1', content: 'Fog' },
    ];
    const response = await ask({ messages, tools, hostedTools: [{ type: 'web_search' }] });
    expect(response.toolCalls).toEqual([{ id: 'call_2', name: 'weather', arguments: '{"city":"LA"}' }]);

    const { json } = openai.sent[0];
    expect(json.tools.map((tool: { type: string }) => tool.type)).toEqual(['namespace', 'web_search']);
    expect(json.tools[0].tools.map((tool: { name: string }) => tool.name)).toEqual(['weather', 'time']);
    expect(JSON.stringify(json)).not.toContain('defer_loading');
    expect(json.input[2]).toMatchObject({ type: 'function_call', name: 'weather', namespace: 'app' });

    // A named choice is the only tool sent
    await ask({ messages, tools, toolChoice: { tool: 'time' } });
    expect(openai.sent[1].json).toMatchObject({ tool_choice: 'required', tools: [{ type: 'namespace', tools: [{ name: 'time' }] }] });

    await expect(ask({ ...hi, hostedTools: [{ type: 'code_interpreter' }] })).rejects.toThrow('no code_interpreter tool');
  });

  it('says the plan is used up, without trying again', async () => {
    const limit = { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' };
    const before = plan(() => Response.json({ error: limit }, { status: 429 }));
    const refused = await rejection(before.ask(hi));
    expect(refused).toBeInstanceOf(ChatGPTPlanError);
    expect(refused).toMatchObject({ limitReached: true, status: 429, retryable: false });
    expect(before.openai.sent).toHaveLength(1);

    const during = plan(() => stream(says('Hel'), { type: 'response.failed', response: { error: limit } }));
    expect(await rejection(during.ask(hi))).toMatchObject({ limitReached: true });
  });

  it('tries again when the plan can\'t be checked for now', async () => {
    let calls = 0;
    const { ask } = plan(() => ++calls === 1 ? Response.json({ error: { code: 'subscription_sharing_usage_unavailable' } }, { status: 503 }) : answer());
    expect((await ask(hi)).content).toBe('Hello');
  });

  it('renews a refused token once', async () => {
    const { openai, ask } = plan(({ authorization }) => authorization === 'Bearer at_1' ? Response.json({ detail: 'no' }, { status: 401 }) : answer());
    expect((await ask(hi)).content).toBe('Hello');
    expect(openai.to('/oauth/token')).toHaveLength(1);

    const never = plan(() => Response.json({ detail: 'no' }, { status: 401 }));
    expect(await rejection(never.ask(hi))).toMatchObject({ status: 401 });
    expect(never.openai.to('/responses')).toHaveLength(2);
  });

  it('reports an ended sign-in as that', async () => {
    const { openai, ask } = plan(() => Response.json({ detail: 'no' }, { status: 401 }), { '/oauth/token': () => Response.json({ error: 'refresh_token_expired' }, { status: 400 }) });
    expect(await rejection(ask(hi))).toMatchObject({ code: 'refresh_token_expired', signInNeeded: true });
    expect(openai.to('/responses')).toHaveLength(1);
  });

  it('does not pass off a dropped connection as an answer', async () => {
    await expect(plan(() => stream(says('Hel'))).ask(hi)).rejects.toThrow('stopped before it was complete');
  });

  it('lists the plan\'s models with what is known of them', async () => {
    const { openai, provider } = plan(answer, {
      '/models': () => Response.json({ models: [
        { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' }, { slug: 'gpt-next', display_name: 'GPT Next', visibility: 'list' }, { slug: 'inner', visibility: 'hide' },
      ] }),
    });
    const ai = AI.with().providers({ chatgpt: provider }).create({});
    await ai.models.refresh();
    const [known, unknown, ...rest] = ai.models.list();
    expect(rest).toEqual([]);
    expect(known).toMatchObject({ provider: 'chatgpt', id: 'gpt-6.2-sol', contextWindow: 1050000, pricing: { text: { input: 0, output: 0 } }, providerOptions: { chatgpt: { toolSearch: false, defaultEffort: 'medium' } } });
    expect(known.capabilities.has('reasoning')).toBe(true);
    expect(known.capabilities.has('zdr')).toBe(false);
    expect(known.supportedParameters!.has('maxTokens')).toBe(false);
    expect([...unknown.capabilities]).toEqual(['chat', 'streaming', 'tools']);

    // The whole way through the AI
    const { content } = await ai.chat.get({ messages: [{ role: 'user', content: 'Hi' }] }, { metadata: { model: 'chatgpt/gpt-6.2-sol' } });
    expect(content).toBe('Hello');
    expect(openai.to('/responses')).toHaveLength(1);
  });

  it('spends the plan of the person a call is for', async () => {
    const openai = fake({ '/responses': answer, '/models': () => Response.json({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] }) });
    const plans = Object.fromEntries(['ann', 'bo'].map(who => [who, new ChatGPTSession({ credentials: credentials({ accessToken: `at_${who}` }), onChange: () => undefined })]));
    const provider = new ChatGPTProvider({
      fetch: openai.fetch,
      session: (call) => {
        const own = plans[(call as { who?: string }).who ?? ''];
        if (!own) throw new Error('They have not signed in to ChatGPT');
        return own;
      },
    });
    const ask = (who: string) => provider.createExecutor()(hi, { ...ctx, who } as AIContextAny, { model: 'gpt-6.2-sol' });
    await Promise.all([ask('ann'), ask('bo')]);
    expect(openai.sent.map(call => call.authorization).sort()).toEqual(['Bearer at_ann', 'Bearer at_bo']);
    await expect(ask('cy')).rejects.toThrow('not signed in');
    expect(await provider.listModels({ ...provider.config, session: plans.bo })).toHaveLength(1);
    await expect(provider.listModels()).rejects.toThrow('name whose');
    expect(openai.sent).toHaveLength(3);
  });

  it('offers nothing but chat, and refuses calls that must keep no data', async () => {
    const { provider, ask } = plan(answer);
    const ai = AI.with().providers({ chatgpt: provider }).create({});
    for (const capability of ['image', 'audio', 'hearing', 'embedding', 'decision'] as const) {
      expect(ai.registry.getProviderCapabilities('chatgpt')!.has(capability)).toBe(false);
    }
    expect(provider.submitBatch).toBeUndefined();
    expect(provider.zdrRefusal({ id: 'gpt-6.2-sol' } as never)).toContain('no zero-data-retention');
    await expect(provider.createExecutor()(hi, ctx, { model: 'gpt-6.2-sol', zdr: true } as never)).rejects.toThrow('zero-data-retention');
    expect((await ask(hi)).content).toBe('Hello');
  });
});
