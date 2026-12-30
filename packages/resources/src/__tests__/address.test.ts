import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createDefaultResourceRegistry } from "../default.js";
import {
  AddressRefusedError, RedirectError, guardedFetch, isLocalName, isPrivateAddress, pinnedConnect, pinnedRequestOptions, vetAddress,
  type HostLookup, type PinnedConnect,
} from "../http/address.js";
import { fetchResource, statUrl } from "../http/loader.js";

const registry = createDefaultResourceRegistry();

/** A lookup that answers each name with the next of its answers (the last one again once they run out), counting calls. */
function changingLookup(answers: Record<string, ReadonlyArray<readonly string[]>>): HostLookup & { calls: string[] } {
  const calls: string[] = [];
  const lookup = async (host: string) => {
    calls.push(host);
    const list = answers[host];
    if (list === undefined) throw new Error(`ENOTFOUND ${host}`);
    return list[Math.min(calls.filter((name) => name === host).length - 1, list.length - 1)]!;
  };
  return Object.assign(lookup, { calls });
}

/** A connection that records where each request went and answers with what `answer` makes. */
function recordingConnect(answer: (url: URL) => Response): PinnedConnect & { sent: Array<{ url: string; address: string | undefined; init: RequestInit }> } {
  const sent: Array<{ url: string; address: string | undefined; init: RequestInit }> = [];
  const connect: PinnedConnect = async (url, address, init) => {
    sent.push({ url: url.href, address, init });
    const response = answer(url);
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  };
  return Object.assign(connect, { sent });
}

const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });

describe("address rules", () => {
  it("knows private and public addresses", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "[::1]", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "224.0.0.1"]) {
      expect(isPrivateAddress(address)).toBe(true);
    }
    for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "example.com"]) expect(isPrivateAddress(address)).toBe(false);
  });

  it("knows names that mean this machine", () => {
    for (const name of ["localhost", "LOCALHOST.", "app.localhost", "printer.local", "db.internal"]) expect(isLocalName(name)).toBe(true);
    expect(isLocalName("example.com")).toBe(false);
  });

  it("gives the checked address to connect to, refusing what isn't public", async () => {
    const lookup = changingLookup({ "public.test": [["93.184.216.34", "2606:4700::1111"]], "mixed.test": [["93.184.216.34", "10.0.0.1"]], "empty.test": [[]] });
    await expect(vetAddress(new URL("https://public.test/a"), { lookup })).resolves.toBe("93.184.216.34");
    await expect(vetAddress(new URL("http://8.8.8.8/"), { lookup })).resolves.toBe("8.8.8.8");
    await expect(vetAddress(new URL("http://[2606:4700::1111]/"), { lookup })).resolves.toBe("2606:4700::1111");
    const refusal = async (url: string) => (await vetAddress(new URL(url), { lookup }).catch((error: unknown) => error)) as AddressRefusedError;
    expect((await refusal("ftp://public.test/")).refusal).toBe("not-http");
    expect((await refusal("http://127.0.0.1:4300/")).refusal).toBe("private");
    expect((await refusal("http://localhost/")).refusal).toBe("private");
    expect((await refusal("http://mixed.test/")).refusal).toBe("private");
    expect((await refusal("http://empty.test/")).refusal).toBe("unresolved");
    expect((await refusal("http://nowhere.test/")).refusal).toBe("unresolved");
    expect(await refusal("http://mixed.test/")).toBeInstanceOf(AddressRefusedError);
  });

  it("lets private addresses through when allowed, resolving nothing", async () => {
    const lookup = changingLookup({});
    await expect(vetAddress(new URL("http://localhost/"), { allowPrivate: true, lookup })).resolves.toBeUndefined();
    expect(lookup.calls).toEqual([]);
    await expect(vetAddress(new URL("file:///etc/passwd"), { allowPrivate: true })).rejects.toMatchObject({ refusal: "not-http" });
  });
});

describe("a guarded fetch: DNS rebinding", () => {
  it("connects to the address it checked, though the host resolves private a moment later", async () => {
    // public at the check, private for anyone who resolves it again
    const lookup = changingLookup({ "rebind.test": [["93.184.216.34"], ["127.0.0.1"]] });
    const connect = recordingConnect(() => new Response("hello"));
    const response = await guardedFetch({ lookup, connect })("http://rebind.test/page", {});
    expect(await response.text()).toBe("hello");
    expect(lookup.calls).toEqual(["rebind.test"]);
    expect(connect.sent).toEqual([{ url: "http://rebind.test/page", address: "93.184.216.34", init: expect.anything() }]);
  });

  it("refuses a redirect back to the same host once it resolves private", async () => {
    const lookup = changingLookup({ "rebind.test": [["93.184.216.34"], ["127.0.0.1"]] });
    const connect = recordingConnect((url) => (url.pathname === "/start" ? redirect("/admin") : new Response("secret")));
    const error = await guardedFetch({ lookup, connect })("http://rebind.test/start", {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AddressRefusedError);
    expect(error).toMatchObject({ refusal: "private", url: "http://rebind.test/admin" });
    expect(connect.sent.map((one) => one.address)).toEqual(["93.184.216.34"]);
  });

  it("checks and pins every hop of a redirect chain", async () => {
    const lookup = changingLookup({ "a.test": [["93.184.216.34"]], "b.test": [["151.101.1.69"]] });
    const connect = recordingConnect((url) => (url.host === "a.test" ? redirect("https://b.test/final", 301) : new Response("done")));
    const response = await guardedFetch({ lookup, connect })("http://a.test/", { headers: { authorization: "Bearer x", accept: "text/html" } });
    expect(response.url).toBe("https://b.test/final");
    expect(connect.sent.map((one) => [one.url, one.address])).toEqual([["http://a.test/", "93.184.216.34"], ["https://b.test/final", "151.101.1.69"]]);
    // credentials stay with the origin they were given for
    const second = new Headers(connect.sent[1]!.init.headers);
    expect([second.get("authorization"), second.get("accept")]).toEqual([null, "text/html"]);
  });

  it("turns a 303 into a GET without the body", async () => {
    const lookup = changingLookup({ "a.test": [["93.184.216.34"]] });
    const connect = recordingConnect((url) => (url.pathname === "/post" ? redirect("/after", 303) : new Response("ok")));
    await guardedFetch({ lookup, connect })("http://a.test/post", { method: "POST", body: "x=1", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(connect.sent[1]!.init.method).toBe("GET");
    expect(connect.sent[1]!.init.body).toBeNull();
    expect(new Headers(connect.sent[1]!.init.headers).get("content-type")).toBeNull();
  });

  it("fails a redirect without a location, and too many of them", async () => {
    const lookup = changingLookup({ "a.test": [["93.184.216.34"]] });
    const noLocation = recordingConnect(() => new Response(null, { status: 302 }));
    await expect(guardedFetch({ lookup, connect: noLocation })("http://a.test/", {})).rejects.toMatchObject({ reason: "no-location" });
    const loop = recordingConnect(() => redirect("/again"));
    const error = await guardedFetch({ lookup, connect: loop, maxRedirects: 3 })("http://a.test/", {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RedirectError);
    expect(error).toMatchObject({ reason: "too-many", limit: 3 });
    expect(loop.sent).toHaveLength(4);
  });
});

describe("the url loader with address rules", () => {
  it("fetches through the guarded fetch, pinned", async () => {
    const lookup = changingLookup({ "docs.test": [["93.184.216.34"], ["10.0.0.5"]] });
    const connect = recordingConnect(() => new Response("# Title\n", { headers: { "content-type": "text/markdown" } }));
    const page = await fetchResource("https://docs.test/readme.md", registry, { addresses: { lookup, connect } });
    expect(page.url).toBe("https://docs.test/readme.md");
    expect(connect.sent[0]!.address).toBe("93.184.216.34");
  });

  it("refuses a private URL, and a redirect to one", async () => {
    const lookup = changingLookup({ "docs.test": [["93.184.216.34"]] });
    const connect = recordingConnect(() => redirect("http://169.254.169.254/latest/meta-data"));
    await expect(fetchResource("http://127.0.0.1:4300/api", registry, { addresses: { lookup, connect } })).rejects.toMatchObject({ refusal: "private" });
    await expect(fetchResource("https://docs.test/", registry, { addresses: { lookup, connect } })).rejects.toMatchObject({ refusal: "private", url: "http://169.254.169.254/latest/meta-data" });
    await expect(statUrl("http://localhost/", registry, { addresses: { lookup, connect } })).rejects.toBeInstanceOf(AddressRefusedError);
  });

  it("takes fetch or addresses, not both", async () => {
    await expect(fetchResource("https://docs.test/", registry, { addresses: {}, fetch: async () => new Response("") })).rejects.toThrow(/not both/);
  });
});

describe("node's connection to a checked address", () => {
  const cert = readFileSync(join(__dirname, "fixtures", "rebind-test.cert.pem"));
  const key = readFileSync(join(__dirname, "fixtures", "rebind-test.key.pem"));
  const seen: Array<{ host: string | undefined; servername?: string | false }> = [];
  const handler = (request: http.IncomingMessage, response: http.ServerResponse) => {
    const socket = request.socket as { servername?: string | false };
    seen.push({ host: request.headers.host, ...(socket.servername === undefined ? {} : { servername: socket.servername }) });
    if (request.url === "/gzip") {
      response.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      response.end(gzipSync("unzipped"));
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(`${request.method} ${request.url}`);
  };
  const plain = http.createServer(handler);
  const secure = https.createServer({ cert, key }, handler);
  let plainPort = 0;
  let securePort = 0;

  beforeAll(async () => {
    await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => secure.listen(0, "127.0.0.1", resolve));
    plainPort = (plain.address() as AddressInfo).port;
    securePort = (secure.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise((resolve) => plain.close(resolve));
    await new Promise((resolve) => secure.close(resolve));
  });

  it("connects to the address with the name as the Host, for a name DNS doesn't know", async () => {
    // `rebind.test` resolves nowhere: the request can only have gone to the pinned address
    const response = await pinnedConnect()(new URL(`http://rebind.test:${plainPort}/x?y=1`), "127.0.0.1", {});
    expect(await response.text()).toBe("GET /x?y=1");
    expect(response.url).toBe(`http://rebind.test:${plainPort}/x?y=1`);
    expect(seen.at(-1)?.host).toBe(`rebind.test:${plainPort}`);
  });

  it("keeps the name as the TLS server name, and checks the certificate against it", async () => {
    const response = await pinnedConnect(cert)(new URL(`https://rebind.test:${securePort}/tls`), "127.0.0.1", {});
    expect(await response.text()).toBe("GET /tls");
    expect(seen.at(-1)).toEqual({ host: `rebind.test:${securePort}`, servername: "rebind.test" });
    // the certificate names rebind.test, not another name pinned to the same address
    await expect(pinnedConnect(cert)(new URL(`https://other.test:${securePort}/`), "127.0.0.1", {})).rejects.toThrow();
  });

  it("decodes a compressed body, and sends no body for HEAD", async () => {
    expect(await (await pinnedConnect()(new URL(`http://rebind.test:${plainPort}/gzip`), "127.0.0.1", {})).text()).toBe("unzipped");
    const head = await pinnedConnect()(new URL(`http://rebind.test:${plainPort}/`), "127.0.0.1", { method: "HEAD" });
    expect(head.body).toBeNull();
  });

  it("builds request options that resolve nothing", () => {
    const options = pinnedRequestOptions(new URL("https://rebind.test/a?b"), "93.184.216.34", { headers: { accept: "*/*" } });
    expect(options).toMatchObject({ hostname: "rebind.test", servername: "rebind.test", path: "/a?b", method: "GET", agent: false });
    let answered: unknown;
    options.lookup!("rebind.test", { all: true }, (_error: unknown, address: unknown) => { answered = address; });
    expect(answered).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(pinnedRequestOptions(new URL("http://[2606:4700::1111]/"), "2606:4700::1111", {}).hostname).toBe("2606:4700::1111");
  });
});
