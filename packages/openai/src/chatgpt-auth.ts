/**
 * Sign in with ChatGPT: the OAuth flow that lets an app spend its user's
 * ChatGPT plan instead of an API key.
 *
 * OpenAI offers it, self-serve, to open-source and locally hosted apps; a paid
 * or remotely hosted app needs OpenAI's approval first
 * (developers.openai.com/siwc/token-sharing-open-source, read 2026-12-16).
 *
 * - `startChatGPTSignIn` / `finishChatGPTSignIn`: the two halves of a sign-in,
 *   for an app that opens the browser and receives the callback itself. What
 *   is kept between them is plain JSON.
 * - `signInWithChatGPT`: both halves with a local callback server (Node).
 * - `ChatGPTSession`: keeps a signed-in account's access token fresh.
 */

import { ProviderError } from './types.js';

/** OpenAI's OAuth issuer. */
const ISSUER = 'https://auth.openai.com';
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const REVOKE_URL = `${ISSUER}/api/accounts/oauth/revoke`;
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;

/** The API the tokens are for, and the only one they are sent to. */
export const CHATGPT_RESOURCE = 'https://api.openai.com/v1';

/** The client id that registers the app for an account signing in for the first time. */
const DYNAMIC_CLIENT = 'dynamic_agent_client';

/** The scope that lets requests spend the user's plan; the user can decline it. */
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;

/** Where users see what their plan was spent on, and set each app's limit. */
export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';

/** An access token this close to running out is renewed before it is used. */
const REFRESH_BEFORE_MS = 5 * 60_000;

/** A token renewed this recently isn't the reason a request was refused. */
const JUST_RENEWED_MS = 30_000;

/** How long one call to OpenAI's sign-in service may take. */
const AUTH_TIMEOUT_MS = 30_000;

/** Token endpoint errors that mean only a new sign-in helps. */
const SIGN_IN_AGAIN = new Set([
  'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused',
]);

/**
 * A ChatGPT sign-in or token renewal failed.
 */
export class ChatGPTAuthError extends ProviderError {
  /** Whether the user must sign in again: no other try with these credentials can work. */
  readonly signInNeeded: boolean;
  /**
   * The client id OpenAI issued before the sign-in failed. Pass it as the next
   * sign-in's `account`, so the app isn't registered a second time.
   */
  clientId?: string;

  constructor(
    /** OAuth's error code, or this module's own (`state_mismatch`, `account_mismatch`, `plan_usage_declined`, `network_error`, ...). */
    readonly code: string,
    message: string,
    options: { signInNeeded?: boolean; retryable?: boolean; cause?: Error } = {},
  ) {
    super('chatgpt', message, options.cause);
    this.name = 'ChatGPTAuthError';
    this.signInNeeded = options.signInNeeded ?? false;
    this.retryable = options.retryable ?? false;
  }
}

/**
 * A signed-in ChatGPT account: plain JSON, for the app to store encrypted or
 * in a file only its user can read. The tokens spend the user's plan.
 */
export interface ChatGPTCredentials {
  /** The client id OpenAI issued this app for this account and workspace. */
  clientId: string;
  /** The account's id. With `clientId` it tells accounts apart; the email doesn't. */
  subject: string;
  email?: string;
  name?: string;
  /** Absent when the user declined every permission but signing in. */
  accessToken?: string;
  refreshToken?: string;
  /** When the access token runs out, in epoch milliseconds. */
  expiresAt: number;
  /** The scopes granted (see {@link hasPlanUsage}). */
  scopes: string[];
}

/** An account that signed in before: what a new sign-in to it needs. */
export type ChatGPTAccount = Pick<ChatGPTCredentials, 'clientId'> & Partial<Pick<ChatGPTCredentials, 'subject' | 'email'>>;

/** What a sign-in asks for. */
export interface ChatGPTSignInOptions {
  /** The app's name, the same on every installation. The user sees it and can change it. */
  appName: string;
  /** This installation's id, from {@link createChatGPTHostId}: made once, then kept. */
  hostId: string;
  /** The account to sign in to again. Absent: the user picks one, and the app is registered for it. */
  account?: ChatGPTAccount;
  /** Ask for the permissions again, after the user declined them. */
  reconsent?: boolean;
}

/**
 * A sign-in waiting for its callback: plain JSON, to keep (privately) until
 * then.
 */
export interface ChatGPTSignIn {
  /** The page to open in the user's browser. */
  url: string;
  redirectUri: string;
  state: string;
  nonce: string;
  verifier: string;
  account?: ChatGPTAccount;
}

/** How the sign-in calls are made: another `fetch`, and a signal to give up. */
export interface ChatGPTAuthCall {
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

/** Whether the user let the app spend their ChatGPT plan. */
export function hasPlanUsage(credentials: Pick<ChatGPTCredentials, 'accessToken' | 'scopes'>): boolean {
  return !!credentials.accessToken && credentials.scopes.includes(PLAN_SCOPE);
}

/**
 * An id for this installation of the app. Make it once, before the first
 * sign-in, and keep it: OpenAI shows usage by it. It is not a secret.
 */
export function createChatGPTHostId(): string {
  return `urn:uuid:${crypto.randomUUID()}`;
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

const randomValue = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * Begin a sign-in: the page to open, and what to keep until the callback.
 *
 * @param options - What to ask for, and `redirectUri`: where the browser comes
 *   back to. OpenAI takes only `http://127.0.0.1:<port><path>` (never
 *   `localhost`), and for one account only the port may change later.
 */
export async function startChatGPTSignIn(options: ChatGPTSignInOptions & { redirectUri: string }): Promise<ChatGPTSignIn> {
  const { appName, hostId, account, reconsent, redirectUri } = options;
  const state = randomValue();
  const nonce = randomValue();
  const verifier = randomValue();
  const challenge = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)));
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: account?.clientId ?? DYNAMIC_CLIENT,
    // The name belongs to the registration; an issued client already has one
    ...(account ? {} : { agent_name_hint: appName }),
    ext_agent_host_id: hostId,
    ...(account?.email ? { login_hint: account.email } : {}),
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPES,
    resource: CHATGPT_RESOURCE,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: base64url(challenge),
    ...(reconsent ? { prompt: 'consent' } : {}),
  }).toString();
  return { url: url.toString(), redirectUri, state, nonce, verifier, ...(account ? { account } : {}) };
}

/**
 * Finish a sign-in from its callback. Check {@link hasPlanUsage} on the
 * result: the user can sign in and still decline to share their plan.
 *
 * @param signIn - What `startChatGPTSignIn` returned. Use it once.
 * @param callback - The whole address the browser came back to. Where the
 *   browser runs on another machine it shows an error page there, and the user
 *   can copy that address from the address bar.
 * @param options - How the calls are made
 * @throws {ChatGPTAuthError} When the user declined, the callback isn't this
 *   sign-in's, or OpenAI refuses it
 */
export async function finishChatGPTSignIn(signIn: ChatGPTSignIn, callback: string | URL, options: ChatGPTAuthCall = {}): Promise<ChatGPTCredentials> {
  const { account } = signIn;
  if (!URL.canParse(String(callback))) {
    throw new ChatGPTAuthError('invalid_callback', 'That is not the address the browser was sent back to; copy the whole address, starting with http://127.0.0.1');
  }
  const params = new URL(callback).searchParams;
  if (params.get('state') !== signIn.state) {
    throw new ChatGPTAuthError('state_mismatch', 'That address belongs to another sign-in; start again');
  }
  const refused = params.get('error');
  if (refused) {
    throw new ChatGPTAuthError(refused, refused === 'access_denied' ? 'The sign-in was declined' : `ChatGPT refused the sign-in (${refused})`);
  }
  const code = params.get('code');
  const returned = params.get('client_id');
  const clientId = account?.clientId ?? returned;
  if (!code || !clientId || clientId === DYNAMIC_CLIENT || (returned && returned !== clientId)) {
    throw new ChatGPTAuthError('registration_incomplete', 'ChatGPT did not finish registering this app; sign in again');
  }

  try {
    const body = await tokenRequest({
      grant_type: 'authorization_code', client_id: clientId, code, code_verifier: signIn.verifier, redirect_uri: signIn.redirectUri, resource: CHATGPT_RESOURCE,
    }, options);
    const claims = await verifiedClaims(body.id_token, clientId, signIn.nonce, options);
    if (account?.subject && claims.sub !== account.subject) {
      throw new ChatGPTAuthError('account_mismatch', 'That was a different ChatGPT account; sign in to the same one, or add it as a new account');
    }
    return {
      clientId,
      subject: claims.sub,
      ...(claims.email ? { email: claims.email } : {}),
      ...(claims.name ? { name: claims.name } : {}),
      ...tokensOf(body, scopeList(body.scope)),
    };
  } catch (error) {
    // The app is registered even when this fails: the next sign-in should use the same registration
    if (error instanceof ChatGPTAuthError) error.clientId = clientId;
    throw error;
  }
}

/**
 * Sign in from a program on the user's own computer (Node): opens the page,
 * waits for the browser to come back to a server on `127.0.0.1`, and finishes.
 *
 * @param options - What to ask for; `open`: shows the page to the user (opens
 *   the browser, or prints the link); `port`: the callback server's, any free
 *   one by default; `signal`: gives up waiting
 */
export async function signInWithChatGPT(options: ChatGPTSignInOptions & ChatGPTAuthCall & {
  open: (url: string) => void | Promise<void>;
  port?: number;
}): Promise<ChatGPTCredentials> {
  const { open, port = 0, signal, fetch, ...asked } = options;
  signal?.throwIfAborted();
  const { createServer } = await import('node:http');
  let signIn: ChatGPTSignIn | undefined;
  let arrived!: (url: URL) => void;
  let failed!: (error: Error) => void;
  const callback = new Promise<URL>((resolve, reject) => { arrived = resolve; failed = reject; });
  // It can fail while the browser is still being opened
  callback.catch(() => undefined);
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    const url = signIn && URL.canParse(path, signIn.redirectUri) ? new URL(path, signIn.redirectUri) : undefined;
    // Anything on this machine can call the port: only this sign-in's callback ends the wait
    if (!signIn || !url || url.pathname !== new URL(signIn.redirectUri).pathname || url.searchParams.get('state') !== signIn.state) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' });
    response.end('<!doctype html><meta charset="utf-8"><title>Return to the app</title><p style="font:18px system-ui;margin:20vh auto;max-width:30rem">You can close this tab and return to the app.</p>');
    arrived(url);
  });
  const aborted = () => failed(new ChatGPTAuthError('cancelled', 'The sign-in was cancelled'));
  signal?.addEventListener('abort', aborted, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    const address = server.address();
    const listening = typeof address === 'object' && address ? address.port : port;
    signIn = await startChatGPTSignIn({ ...asked, redirectUri: `http://127.0.0.1:${listening}/auth/callback` });
    await open(signIn.url);
    return await finishChatGPTSignIn(signIn, await callback, { fetch, signal });
  } finally {
    signal?.removeEventListener('abort', aborted);
    server.close();
  }
}

/** What a `ChatGPTSession` is made from. */
export interface ChatGPTSessionOptions {
  credentials: ChatGPTCredentials;
  /**
   * Stores the credentials each time they change. Each renewal replaces the
   * refresh token and ends the old one, so a change that isn't stored signs
   * the user out at the next restart; nothing is sent until this resolves.
   */
  onChange: (credentials: ChatGPTCredentials) => void | Promise<void>;
  fetch?: typeof fetch;
}

/**
 * A signed-in account's access token, renewed as it runs out. Make one for
 * each account, and let one process hold it: two that renew the same
 * credentials end each other's session.
 */
export class ChatGPTSession {
  #credentials: ChatGPTCredentials;
  readonly #onChange: ChatGPTSessionOptions['onChange'];
  readonly #call: ChatGPTAuthCall;
  #renewing?: Promise<void>;
  #renewedAt = 0;
  // Renewed, but `onChange` hasn't stored it yet
  #unsaved = false;
  // Why no further renewal can work
  #ended?: ChatGPTAuthError;

  constructor(options: ChatGPTSessionOptions) {
    this.#credentials = options.credentials;
    this.#onChange = options.onChange;
    this.#call = { fetch: options.fetch };
  }

  /** The account and its tokens, as they are now. */
  get credentials(): ChatGPTCredentials {
    return this.#credentials;
  }

  /**
   * An access token good for the next few minutes.
   *
   * @throws {ChatGPTAuthError} When the user must sign in again
   *   (`signInNeeded`), or a renewal failed for now (`retryable`)
   */
  async token(): Promise<string> {
    this.#usable();
    if (this.#renewing || this.#unsaved || this.#runningOut()) {
      await this.#renewOnce(false);
    }
    return this.#usable();
  }

  /**
   * Renew the token now, because OpenAI refused it. Does nothing when it was
   * renewed moments ago.
   */
  async renew(): Promise<void> {
    this.#usable();
    if (this.#renewing || Date.now() - this.#renewedAt > JUST_RENEWED_MS) {
      await this.#renewOnce(true);
    }
  }

  /**
   * End the session at OpenAI, then forget its tokens. The credentials left
   * (`onChange` gets them) still name the account, for a later sign-in.
   *
   * @returns Whether OpenAI confirmed it. When not, the user can disconnect
   *   the app in ChatGPT's settings
   */
  async signOut(): Promise<boolean> {
    this.#ended = new ChatGPTAuthError('signed_out', 'Signed out of ChatGPT; sign in again', { signInNeeded: true });
    // A renewal under way would leave a newer token behind
    await this.#renewing?.catch(() => undefined);
    const { refreshToken, accessToken: _, ...account } = this.#credentials;
    const confirmed = !refreshToken || await post(REVOKE_URL, { token: refreshToken, token_type_hint: 'refresh_token', client_id: account.clientId }, this.#call)
      .then(response => response.ok, () => false);
    this.#credentials = { ...account, expiresAt: 0, scopes: [] };
    this.#unsaved = false;
    await this.#onChange(this.#credentials);
    return confirmed;
  }

  #runningOut(): boolean {
    return this.#credentials.expiresAt - Date.now() < REFRESH_BEFORE_MS;
  }

  #usable(): string {
    if (this.#ended) throw this.#ended;
    const { accessToken } = this.#credentials;
    if (!accessToken || !hasPlanUsage(this.#credentials)) {
      throw new ChatGPTAuthError('plan_usage_declined', 'This app may not use the ChatGPT plan; sign in again and allow it', { signInNeeded: true });
    }
    return accessToken;
  }

  /** Renew, with every caller meanwhile waiting on the same renewal. */
  #renewOnce(force: boolean): Promise<void> {
    this.#renewing ??= this.#renew(force).finally(() => { this.#renewing = undefined; });
    return this.#renewing;
  }

  async #renew(force: boolean): Promise<void> {
    // Otherwise only the last change was left to store
    if (force || this.#runningOut()) {
      const { refreshToken, clientId, subject, scopes } = this.#credentials;
      if (!refreshToken) {
        throw this.#ended = new ChatGPTAuthError('no_refresh_token', 'The ChatGPT sign-in ran out; sign in again', { signInNeeded: true });
      }
      let body: TokenBody;
      try {
        body = await tokenRequest({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, resource: CHATGPT_RESOURCE }, this.#call);
      } catch (error) {
        if (error instanceof ChatGPTAuthError && error.signInNeeded) this.#ended = error;
        throw error;
      }
      // The connection to the token endpoint vouches for the id token here (OpenID Connect Core 3.1.3.7), so a renewal
      // never waits on the key service with the old refresh token already spent
      if (body.id_token && claimsOf(body.id_token).sub !== subject) {
        throw this.#ended = new ChatGPTAuthError('account_mismatch', 'ChatGPT renewed a different account; sign in again', { signInNeeded: true });
      }
      const tokens = tokensOf(body, body.scope === undefined ? scopes : scopeList(body.scope));
      this.#credentials = { ...this.#credentials, ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
      this.#renewedAt = Date.now();
      this.#unsaved = true;
    }
    await this.#onChange(this.#credentials);
    this.#unsaved = false;
  }
}

/** What the token endpoint answers. */
interface TokenBody {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string | { code?: string };
}

function scopeList(scope = ''): string[] {
  return scope.split(' ').filter(Boolean);
}

/** The tokens of an answer, as credentials keep them. */
function tokensOf(body: TokenBody, scopes: string[]): Pick<ChatGPTCredentials, 'accessToken' | 'refreshToken' | 'expiresAt' | 'scopes'> {
  return {
    ...(body.access_token ? { accessToken: body.access_token } : {}),
    ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
    expiresAt: Date.now() + (body.expires_in ?? 0) * 1000,
    scopes,
  };
}

/** A call's signal: the caller's, and a limit on how long it takes. */
function limited(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(AUTH_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** A form POST to OpenAI's sign-in service. Never follows a redirect: the body holds credentials. */
function post(url: string, form: Record<string, string>, call: ChatGPTAuthCall): Promise<globalThis.Response> {
  return (call.fetch ?? fetch)(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    redirect: 'error',
    signal: limited(call.signal),
  });
}

async function tokenRequest(form: Record<string, string>, call: ChatGPTAuthCall): Promise<TokenBody> {
  let response: globalThis.Response;
  try {
    response = await post(TOKEN_URL, form, call);
  } catch (error) {
    throw new ChatGPTAuthError('network_error', 'Could not reach ChatGPT sign-in', { retryable: true, cause: error instanceof Error ? error : undefined });
  }
  const body = await response.json().catch(() => undefined) as TokenBody | undefined;
  // An id token alone is an answer too: signed in, with the other permissions declined
  if (response.ok && (body?.access_token || (body?.id_token && form.grant_type === 'authorization_code'))) return body;
  const code = (typeof body?.error === 'string' ? body.error : body?.error?.code) ?? (response.ok ? 'invalid_token_response' : `http_${response.status}`);
  const signInNeeded = form.grant_type === 'refresh_token' && SIGN_IN_AGAIN.has(code);
  throw new ChatGPTAuthError(code, signInNeeded ? `The ChatGPT sign-in is no longer valid (${code}); sign in again` : `ChatGPT sign-in failed (${code})`, {
    signInNeeded, retryable: response.status === 429 || response.status >= 500,
  });
}

/** The claims of an id token this module reads. */
interface IdClaims {
  iss?: string;
  aud?: string | string[];
  azp?: string;
  sub?: string;
  exp?: number;
  nonce?: string;
  email?: string;
  name?: string;
}

const invalidIdentity = (why: string) => new ChatGPTAuthError('invalid_id_token', `ChatGPT's answer did not prove who signed in (${why}); sign in again`);

function jwtPart<T>(part: string | undefined): T {
  try {
    return JSON.parse(new TextDecoder().decode(fromBase64url(part ?? ''))) as T;
  } catch {
    throw invalidIdentity('not a token');
  }
}

/** An id token's claims, unchecked. */
function claimsOf(token: string): IdClaims {
  return jwtPart<IdClaims>(token.split('.')[1]);
}

/**
 * An id token's claims, once its signature, issuer, audience, expiry and nonce
 * check out.
 */
async function verifiedClaims(token: string | undefined, clientId: string, nonce: string, call: ChatGPTAuthCall): Promise<IdClaims & { sub: string }> {
  const [head, payload, signature] = (token ?? '').split('.');
  const header = jwtPart<{ alg?: string; kid?: string }>(head);
  const claims = jwtPart<IdClaims>(payload);
  if (header.alg !== 'RS256') throw invalidIdentity('algorithm');
  let keys: Array<{ kid?: string; kty?: string; n?: string; e?: string }>;
  try {
    const response = await (call.fetch ?? fetch)(JWKS_URL, { redirect: 'error', signal: limited(call.signal) });
    keys = (await response.json() as { keys: typeof keys }).keys;
  } catch (error) {
    throw new ChatGPTAuthError('network_error', 'Could not check who signed in; sign in again shortly', { retryable: true, cause: error instanceof Error ? error : undefined });
  }
  const jwk = keys.find(key => key.kid === header.kid);
  if (!jwk) throw invalidIdentity('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromBase64url(signature ?? ''), encoder.encode(`${head}.${payload}`))) throw invalidIdentity('signature');
  if (claims.iss !== ISSUER) throw invalidIdentity('issuer');
  if (![claims.aud].flat().includes(clientId) || (claims.azp ?? clientId) !== clientId) throw invalidIdentity('audience');
  if (!claims.exp || claims.exp * 1000 < Date.now() - 60_000) throw invalidIdentity('expired');
  if (claims.nonce !== nonce) throw invalidIdentity('nonce');
  if (!claims.sub) throw invalidIdentity('no account');
  return { ...claims, sub: claims.sub };
}
