/**
 * Fetching URLs someone else named without letting them reach this machine or its network. A guarded fetch
 * ({@link guardedFetch}, or `ResolveOptions.addresses` on the url loader) takes only http and https, follows redirects
 * itself, and for every hop resolves the host once, refuses it when any of its addresses is private (loopback,
 * private ranges, link-local, shared CGNAT space, benchmarking, documentation, multicast, reserved) or its name means
 * this machine (`localhost`, `*.local`, `*.internal`), and then connects to the very address it checked. The name
 * still goes in the `Host` header and, for https, in the TLS server name (SNI) and the certificate check, so the
 * server sees an ordinary request; but a name whose DNS answer changes between the check and the connection (DNS
 * rebinding) can't move the connection somewhere private.
 */
import { Buffer } from "node:buffer";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import type { FetchFn } from "../types.js";

/** Resolves a host name to its addresses (every A and AAAA record). A seam, so tests answer without DNS. */
export type HostLookup = (hostname: string, signal?: AbortSignal) => Promise<readonly string[]>;

/** The machine's resolver: every address, in the order DNS gave them. */
export const systemLookup: HostLookup = async (hostname) => (await dns.lookup(hostname, { all: true, order: "verbatim" })).map((found) => found.address);

/**
 * Makes one request to `url`, connecting to `address` (an IP address) instead of resolving the URL's host; the host
 * stays in the `Host` header and the TLS server name. `address` is undefined when private addresses are allowed:
 * the host is then resolved as usual. Never follows redirects. A seam, so tests answer without a network.
 */
export type PinnedConnect = (url: URL, address: string | undefined, init: RequestInit) => Promise<Response>;

/** What a guarded fetch allows and how it connects. */
export interface AddressPolicy {
  /** Let private addresses and local names through (http and https stay the only schemes). Defaults to false. */
  allowPrivate?: boolean;
  /** How host names are resolved. Defaults to {@link systemLookup}. */
  lookup?: HostLookup;
  /** The most redirects followed. Defaults to 20 (as `fetch`). */
  maxRedirects?: number;
  /** Certificate authorities trusted for https on top of the system's (a private CA, a test certificate). */
  ca?: string | Buffer | Array<string | Buffer>;
  /** How a checked request is sent. Defaults to node's http and https, connecting to the checked address. */
  connect?: PinnedConnect;
}

/** Why a URL may not be fetched: not http(s); a private address or local name; a name that didn't resolve. */
export type AddressRefusal = "not-http" | "private" | "unresolved";

/** A URL a guarded fetch refused to reach, and why (`refusal`). */
export class AddressRefusedError extends Error {
  override readonly name = "AddressRefusedError";
  readonly refusal: AddressRefusal;
  /** The URL refused (a redirect's target when a redirect led there). */
  readonly url: string;

  constructor(refusal: AddressRefusal, url: URL, options?: { cause?: unknown }) {
    super(refusalMessage(refusal, url), options);
    this.refusal = refusal;
    this.url = url.href;
  }
}

/** Why a guarded fetch's redirects couldn't be followed: one with no usable location, or too many of them. */
export class RedirectError extends Error {
  override readonly name = "RedirectError";
  readonly reason: "no-location" | "too-many";
  /** The URL that redirected without a location, or the one the chain started from. */
  readonly url: string;
  /** The redirect limit, for `too-many`. */
  readonly limit?: number;

  constructor(reason: "no-location" | "too-many", url: URL, limit?: number) {
    super(reason === "no-location" ? `${url.host} redirected without a usable location` : `${url.href} redirected more than ${limit} times`);
    this.reason = reason;
    this.url = url.href;
    if (limit !== undefined) this.limit = limit;
  }
}

function refusalMessage(refusal: AddressRefusal, url: URL): string {
  switch (refusal) {
    case "not-http": return `Only http and https URLs can be fetched, not ${url.protocol}`;
    case "private": return `${url.hostname} is a private or local address`;
    case "unresolved": return `Could not look up ${url.hostname}`;
  }
}

/** IPv4 ranges no public fetch may reach. */
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
];

/** IPv6 ranges no public fetch may reach. */
const BLOCKED_V6: ReadonlyArray<readonly [string, number]> = [
  ["::", 128], ["::1", 128], ["64:ff9b:1::", 48], ["100::", 64], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
];

const blocked = new BlockList();
for (const [network, prefix] of BLOCKED_V4) blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of BLOCKED_V6) blocked.addSubnet(network, prefix, "ipv6");

/** An address without the brackets a URL host puts around IPv6. */
function unbracketed(address: string): string {
  return address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
}

/** The IPv4 address inside an IPv4-mapped (`::ffff:a.b.c.d`, `::ffff:7f00:1`) or IPv4-compatible IPv6 address. */
function embeddedV4(address: string): string | undefined {
  const dotted = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (dotted !== undefined) return dotted;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex?.[1] === undefined || hex[2] === undefined) return undefined;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/** True when an IP address (v4 or v6, bracketed or not) is not on the public internet. Names are not addresses: false. */
export function isPrivateAddress(address: string): boolean {
  const bare = unbracketed(address);
  const family = isIP(bare);
  if (family === 4) return blocked.check(bare, "ipv4");
  if (family === 6) {
    const v4 = embeddedV4(bare);
    return v4 === undefined ? blocked.check(bare, "ipv6") : blocked.check(v4, "ipv4");
  }
  return false;
}

/** True when a host name names this machine or its network whatever DNS says. */
export function isLocalName(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal");
}

/**
 * Checks `url` under `policy` and gives the address to connect to: the host itself when it is an address, else the
 * first address its one lookup gave (every one of them checked). Undefined when private addresses are allowed (the
 * connection resolves the host itself then: there is nothing to keep it from). Throws {@link AddressRefusedError}.
 */
export async function vetAddress(url: URL, policy: Pick<AddressPolicy, "allowPrivate" | "lookup"> = {}, signal?: AbortSignal): Promise<string | undefined> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new AddressRefusedError("not-http", url);
  if (policy.allowPrivate) return undefined;
  const host = unbracketed(url.hostname);
  if (isLocalName(host) || isPrivateAddress(host)) throw new AddressRefusedError("private", url);
  if (isIP(host) !== 0) return host;
  let addresses: readonly string[];
  try {
    addresses = await (policy.lookup ?? systemLookup)(host, signal);
  } catch (cause) {
    signal?.throwIfAborted();
    throw new AddressRefusedError("unresolved", url, { cause });
  }
  if (addresses.length === 0) throw new AddressRefusedError("unresolved", url);
  // a lookup gives only addresses; anything else is treated as unsafe
  if (addresses.some((address) => isIP(unbracketed(address)) === 0 || isPrivateAddress(address))) throw new AddressRefusedError("private", url);
  return unbracketed(addresses[0]!);
}

/** A lookup that answers every name with `address`, in whichever form node asks (one address, or all of them). */
function pinnedLookup(address: string): LookupFunction {
  const family = isIP(address);
  return (_hostname, options, callback) => {
    if (typeof options === "object" && options !== null && options.all) {
      (callback as unknown as (error: null, addresses: Array<{ address: string; family: number }>) => void)(null, [{ address, family }]);
    } else {
      callback(null, address, family);
    }
  };
}

/** A request body as bytes (what a guarded fetch sends: strings, bytes, form parameters). */
function bodyBytes(body: RequestInit["body"]): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError("A guarded fetch sends only string, byte or URLSearchParams bodies");
}

/** Statuses whose response has no body. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);

/** The body stream, decoded from its content encoding as `fetch` would. */
function decoded(message: http.IncomingMessage): Readable {
  switch ((message.headers["content-encoding"] ?? "").trim().toLowerCase()) {
    case "gzip": case "x-gzip": return message.pipe(zlib.createGunzip({ flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH }));
    case "deflate": return message.pipe(zlib.createInflate());
    case "br": return message.pipe(zlib.createBrotliDecompress());
    default: return message;
  }
}

/** The request options for one pinned request: node resolves nothing, and the name is the Host and TLS server name. */
export function pinnedRequestOptions(url: URL, address: string | undefined, init: RequestInit, ca?: AddressPolicy["ca"]): https.RequestOptions {
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
  headers["accept-encoding"] ??= "gzip, deflate, br";
  const hostname = unbracketed(url.hostname);
  return {
    protocol: url.protocol,
    hostname,
    ...(url.port ? { port: Number(url.port) } : {}),
    path: `${url.pathname}${url.search}`,
    method: (init.method ?? "GET").toUpperCase(),
    headers,
    // a fresh connection: a pooled one may have been opened to another address
    agent: false,
    ...(address === undefined ? {} : { lookup: pinnedLookup(address) }),
    ...(url.protocol === "https:" && isIP(hostname) === 0 ? { servername: hostname } : {}),
    ...(ca === undefined ? {} : { ca }),
    ...(init.signal ? { signal: init.signal } : {}),
  };
}

/** Node's http and https, connecting to the checked address (see {@link PinnedConnect}). */
export function pinnedConnect(ca?: AddressPolicy["ca"]): PinnedConnect {
  return (url, address, init) => new Promise<Response>((resolve, reject) => {
    const body = bodyBytes(init.body);
    const options = pinnedRequestOptions(url, address, init, ca);
    const request = (url.protocol === "https:" ? https : http).request(options, (message) => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(message.headers)) {
        if (value === undefined) continue;
        for (const one of Array.isArray(value) ? value : [value]) headers.append(key, one);
      }
      const status = message.statusCode ?? 502;
      const empty = NO_BODY.has(status) || options.method === "HEAD";
      if (empty) message.resume();
      const stream = empty ? null : (Readable.toWeb(decoded(message)) as ReadableStream<Uint8Array>);
      const response = new Response(stream, { status, statusText: message.statusMessage ?? "", headers });
      Object.defineProperty(response, "url", { value: url.href });
      resolve(response);
    });
    request.on("error", reject);
    request.end(body);
  });
}

/** The statuses that redirect. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Headers that carry credentials or a body, dropped when a redirect leaves the origin or turns into a GET. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
const BODY_HEADERS = ["content-type", "content-length", "content-encoding", "content-language", "content-location"];

/**
 * A `fetch` that reaches only what `policy` allows: every hop of a redirect chain is checked and connected to at the
 * address it was checked at (see {@link vetAddress}). Redirects are followed as `fetch` follows them (a 303, and a
 * 301 or 302 after a POST, become a GET without the body; credentials don't go to another origin); `init.redirect`
 * is ignored. The response is located at its final URL. Throws {@link AddressRefusedError} and {@link RedirectError}.
 */
export function guardedFetch(policy: AddressPolicy = {}): FetchFn {
  const connect = policy.connect ?? pinnedConnect(policy.ca);
  const limit = policy.maxRedirects ?? 20;
  return async (input, init) => {
    const start = new URL(input);
    const signal = init.signal ?? undefined;
    let url = start;
    let request: RequestInit = { ...init, headers: new Headers(init.headers) };
    for (let hop = 0; ; hop += 1) {
      const address = await vetAddress(url, policy, signal);
      signal?.throwIfAborted();
      const response = await connect(url, address, request);
      if (!REDIRECTS.has(response.status)) return response;
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (location === null || !URL.canParse(location, url.href)) throw new RedirectError("no-location", url);
      if (hop >= limit) throw new RedirectError("too-many", start, limit);
      const next = new URL(location, url);
      const headers = new Headers(request.headers);
      const method = (request.method ?? "GET").toUpperCase();
      if (response.status === 303 ? method !== "HEAD" : (response.status === 301 || response.status === 302) && method === "POST") {
        request = { ...request, method: "GET", body: null };
        for (const name of BODY_HEADERS) headers.delete(name);
      }
      if (next.origin !== url.origin) for (const name of CREDENTIAL_HEADERS) headers.delete(name);
      request = { ...request, headers };
      url = next;
    }
  };
}
