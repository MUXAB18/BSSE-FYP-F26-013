import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AmbiguousError, PermanentError, RetryableError, type NodeContext } from "../handler";
import { DefinitionRegistry, ImplementationRegistry } from "../registry";
import { guardedLookup, HTTP_GET, HTTP_SEND, Refused, registerHttpNodes } from "./http";

/** A small web server on this machine stands in for "the internet", which is only possible with allowPrivate (never set outside tests). */
let server: http.Server, base = "";
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const u = new URL(req.url ?? "/", "http://x");
      if (u.pathname === "/json") { res.writeHead(200, { "content-type": "application/json", "set-cookie": "a=1", etag: "abc" }); res.end(JSON.stringify({ hello: "world", query: u.search })); }
      else if (u.pathname === "/text") { res.writeHead(200, { "content-type": "text/plain" }); res.end("plain words"); }
      else if (u.pathname === "/missing") { res.writeHead(404, { "content-type": "application/json" }); res.end('{"error":"nope"}'); }
      else if (u.pathname === "/boom") { res.writeHead(503); res.end("down"); }
      else if (u.pathname === "/limited") { res.writeHead(429, { "retry-after": "5" }); res.end(); }
      else if (u.pathname === "/big") { res.writeHead(200, { "content-type": "application/json" }); res.end("x".repeat(600_000)); }
      else if (u.pathname === "/redirect") { res.writeHead(302, { location: "http://127.0.0.1:9/elsewhere" }); res.end(); }
      else if (u.pathname === "/echo") { res.writeHead(201, { "content-type": "application/json" }); res.end(JSON.stringify({ method: req.method, body, key: req.headers["idempotency-key"], type: req.headers["content-type"] })); }
      else if (u.pathname === "/hang") { /* never answers */ }
      else { res.writeHead(200); res.end("ok"); }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });

const registry = (rules: { allowPrivate?: boolean; allowHosts?: readonly string[] | null; maxBytes?: number }) => {
  const defs = new DefinitionRegistry(), impls = new ImplementationRegistry();
  registerHttpNodes(defs, impls, { allowHosts: rules.allowHosts ?? null, ...(rules.allowPrivate ? { allowPrivate: true } : {}), ...(rules.maxBytes ? { maxBytes: rules.maxBytes } : {}) });
  return { defs, impls };
};
const ctxOf = (o: Partial<{ has: boolean; shadow: boolean; outputs: Record<string, unknown>; signal: AbortSignal }> = {}) => ({
  permissions: { userId: "u1", has: () => o.has ?? true }, idempotencyKey: "key-123", signal: o.signal ?? new AbortController().signal, shadow: o.shadow ?? false,
  outputs: o.outputs ?? {}, log() { /* quiet */ },
}) as unknown as NodeContext;
const approved = { gate: { decision: "approved" } };
const local = registry({ allowPrivate: true });
const run = (type: string, input: unknown, config: Record<string, unknown>, ctx = ctxOf()) =>
  local.impls.get(type)!.execute(ctx, input as never, local.defs.get(type)!.config.parse(config) as never) as Promise<{ output: Record<string, unknown> }>;

describe("the HTTP nodes' definitions", () => {
  const { defs } = local;
  it("make reading free and sending subject to an approval that must come first", () => {
    expect(defs.get(HTTP_GET)).toMatchObject({ sideEffect: "none", category: "action", permission: "integrations.manage" });
    expect(defs.get(HTTP_GET)!.requiresApproval).toBeFalsy();
    expect(defs.get(HTTP_SEND)).toMatchObject({ sideEffect: "external", requiresApproval: true, onAmbiguous: "hold" });
  });
  it("refuse headers that carry a secret or that the platform sets itself", () => {
    const cfg = defs.get(HTTP_GET)!.config;
    expect(cfg.safeParse({ url: "https://a.example.com", headers: { "X-Trace": "1" } }).success).toBe(true);
    for (const h of ["Authorization", "x-api-key", "Host", "Content-Length", "Cookie", "Proxy-Authorization", "bad name"]) expect(cfg.safeParse({ url: "https://a.example.com", headers: { [h]: "v" } }).success, h).toBe(false);
  });
  it("tell the editor when the address cannot be called, before anything runs", () => {
    const strict = registry({});
    const note = (u: string) => strict.defs.get(HTTP_GET)!.validate!({ url: u, timeoutMs: 10_000 } as never, {});
    expect(note("https://api.example.com/x")).toEqual([]);
    expect(note("http://api.example.com/x")[0]).toMatchObject({ level: "error", code: "bad_url" });
    expect(note("https://127.0.0.1/x")[0]?.message).toMatch(/private/);
    const closed = registry({ allowHosts: [] });
    expect(closed.defs.get(HTTP_SEND)!.validate!({ url: "https://api.example.com/x", method: "POST", timeoutMs: 10_000 } as never, {})[0]?.message).toMatch(/switched off/);
  });
});

describe("reading with net.http_get", () => {
  it("returns the status, a few safe headers and the parsed JSON, adding the query to the address", async () => {
    seen.length = 0;
    const r = await run(HTTP_GET, { query: { a: 1, tag: ["x", "y"], skip: { nested: true } } }, { url: `${base}/json?fixed=1` });
    expect(r.output).toMatchObject({ status: 200, ok: true, truncated: false, body: { hello: "world" } });
    expect((r.output.body as { query: string }).query).toBe("?fixed=1&a=1&tag=x&tag=y");
    expect(r.output.headers).toMatchObject({ etag: "abc", "content-type": "application/json" });
    expect(r.output.headers).not.toHaveProperty("set-cookie");
    expect(seen[0]).toMatchObject({ method: "GET" });
    expect(seen[0]!.headers["idempotency-key"]).toBeUndefined();
  });
  it("returns plain text as text", async () => { expect((await run(HTTP_GET, {}, { url: `${base}/text` })).output).toMatchObject({ body: "plain words", ok: true }); });
  it("reports a 4xx as an answer the workflow can branch on, not as a failure", async () => {
    expect((await run(HTTP_GET, {}, { url: `${base}/missing` })).output).toMatchObject({ status: 404, ok: false, body: { error: "nope" } });
  });
  it("retries a 5xx or a rate limit, and does not follow a redirect", async () => {
    await expect(run(HTTP_GET, {}, { url: `${base}/boom` })).rejects.toBeInstanceOf(RetryableError);
    await expect(run(HTTP_GET, {}, { url: `${base}/limited` })).rejects.toBeInstanceOf(RetryableError);
    seen.length = 0;
    expect((await run(HTTP_GET, {}, { url: `${base}/redirect` })).output).toMatchObject({ status: 302, ok: false, headers: { location: "http://127.0.0.1:9/elsewhere" } });
    expect(seen.map((s) => s.url)).toEqual(["/redirect"]);
  });
  it("cuts a long answer and says so", async () => {
    const r = (await run(HTTP_GET, {}, { url: `${base}/big` })).output;
    expect(r).toMatchObject({ status: 200, truncated: true });
    expect(typeof r.body).toBe("string"); expect((r.body as string).length).toBe(256 * 1024);
  });
  it("gives up after the timeout, and retries (a read can always be repeated)", async () => {
    await expect(run(HTTP_GET, {}, { url: `${base}/hang`, timeoutMs: 1000 })).rejects.toBeInstanceOf(RetryableError);
  });
  it("stops at once when the node is cancelled", async () => {
    const c = new AbortController(); setTimeout(() => c.abort(), 50);
    await expect(run(HTTP_GET, {}, { url: `${base}/hang` }, ctxOf({ signal: c.signal }))).rejects.toBeInstanceOf(RetryableError);
  });
  it("needs the permission, and never reaches a private address when that is not switched on", async () => {
    await expect(run(HTTP_GET, {}, { url: `${base}/json` }, ctxOf({ has: false }))).rejects.toBeInstanceOf(PermanentError);
    const strict = registry({});
    seen.length = 0;
    await expect(strict.impls.get(HTTP_GET)!.execute(ctxOf(), {} as never, strict.defs.get(HTTP_GET)!.config.parse({ url: `https://127.0.0.1:${new URL(base).port}/json` }) as never)).rejects.toThrow(/private network/);
    await expect(strict.impls.get(HTTP_GET)!.execute(ctxOf(), {} as never, strict.defs.get(HTTP_GET)!.config.parse({ url: `${base}/json` }) as never)).rejects.toThrow(/https/);
    expect(seen).toEqual([]);
  });
  it("calls only the hosts on the list when there is one", async () => {
    const listed = registry({ allowPrivate: true, allowHosts: ["api.example.com"] });
    await expect(listed.impls.get(HTTP_GET)!.execute(ctxOf(), {} as never, listed.defs.get(HTTP_GET)!.config.parse({ url: `${base}/json` }) as never)).rejects.toThrow(/not on the list/);
  });
});

describe("sending with net.http_send", () => {
  it("sends the JSON body with an idempotency key, once a person has approved", async () => {
    seen.length = 0;
    const r = await run(HTTP_SEND, { body: { order: "PO-1", qty: 5 } }, { url: `${base}/echo`, method: "PUT" }, ctxOf({ outputs: approved }));
    expect(r.output).toMatchObject({ status: 201, ok: true, body: { method: "PUT", key: "key-123", type: "application/json" } });
    expect(JSON.parse((r.output.body as { body: string }).body)).toEqual({ order: "PO-1", qty: 5 });
    expect(seen).toHaveLength(1);
  });
  it("refuses to run without an approved Human approval before it, and sends nothing", async () => {
    seen.length = 0;
    await expect(run(HTTP_SEND, { body: {} }, { url: `${base}/echo` })).rejects.toBeInstanceOf(PermanentError);
    await expect(run(HTTP_SEND, { body: {} }, { url: `${base}/echo` }, ctxOf({ outputs: { gate: { decision: "rejected" } } }))).rejects.toBeInstanceOf(PermanentError);
    expect(seen).toEqual([]);
  });
  it("sends nothing in a rehearsal", async () => {
    seen.length = 0;
    expect((await run(HTTP_SEND, { body: { a: 1 } }, { url: `${base}/echo` }, ctxOf({ shadow: true }))).output).toMatchObject({ status: 202, ok: true, rehearsed: true });
    expect(seen).toEqual([]);
  });
  it("holds for a person when it cannot tell whether the change was made, and retries only a rate limit", async () => {
    await expect(run(HTTP_SEND, {}, { url: `${base}/boom` }, ctxOf({ outputs: approved }))).rejects.toBeInstanceOf(AmbiguousError);
    await expect(run(HTTP_SEND, {}, { url: `${base}/hang`, timeoutMs: 1000 }, ctxOf({ outputs: approved }))).rejects.toBeInstanceOf(AmbiguousError);
    await expect(run(HTTP_SEND, {}, { url: `${base}/limited` }, ctxOf({ outputs: approved }))).rejects.toBeInstanceOf(RetryableError);
  });
  it("treats a refused connection as not sent, so it is safe to try again", async () => {
    await expect(run(HTTP_SEND, {}, { url: "http://127.0.0.1:1/x" }, ctxOf({ outputs: approved }))).rejects.toBeInstanceOf(RetryableError);
  });
  it("refuses a body over 256 KB", async () => {
    await expect(run(HTTP_SEND, { body: { big: "x".repeat(300_000) } }, { url: `${base}/echo` }, ctxOf({ outputs: approved }))).rejects.toThrow(/larger than 256 KB/);
  });
});

describe("the name lookup used when connecting", () => {
  const resolver = (...addresses: string[]) => (_h: string, _o: unknown, cb: (e: null, found: { address: string; family: number }[]) => void) => cb(null, addresses.map((a) => ({ address: a, family: a.includes(":") ? 6 : 4 })));
  const lookup = (r: ReturnType<typeof resolver>, allowPrivate = false, all = false) => new Promise<unknown[]>((res) => guardedLookup(allowPrivate, r as never)("x.example.com", { all }, (...a) => res(a)));
  it("passes a name that resolves only to public addresses", async () => {
    expect(await lookup(resolver("93.184.216.34"))).toEqual([null, "93.184.216.34", 4]);
    expect(await lookup(resolver("93.184.216.34", "2606:4700:4700::1111"), false, true)).toEqual([null, [{ address: "93.184.216.34", family: 4 }, { address: "2606:4700:4700::1111", family: 6 }]]);
  });
  it("refuses a name that resolves to a private address, even when another answer is public", async () => {
    for (const r of [resolver("10.0.0.5"), resolver("127.0.0.1"), resolver("169.254.169.254"), resolver("93.184.216.34", "10.0.0.5"), resolver("::1"), resolver("::ffff:192.168.0.1")]) {
      const [err] = await lookup(r);
      expect(err).toBeInstanceOf(Refused);
    }
  });
  it("lets a private address through only when tests switch that on, and reports a name that does not resolve", async () => {
    expect(await lookup(resolver("127.0.0.1"), true)).toEqual([null, "127.0.0.1", 4]);
    expect(((await lookup(resolver()))[0] as { code: string }).code).toBe("ENOTFOUND");
  });
});
