import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { z } from "zod";
import { AmbiguousError, PermanentError, RetryableError, type NodeContext } from "../handler";
import { DefinitionRegistry, ImplementationRegistry, type NodeDefinition, type NodeImplementation, type ValidationNote } from "../registry";
import { t } from "../schema";
import { allowHostsFromEnv, checkUrl, isPublicAddress, UrlRefused, type UrlRules } from "./net-guard";

/**
 * Two nodes that call a web address, the way an "HTTP Request" node does in other tools, with the limits this platform needs:
 *  - `net.http_get` reads (a GET). It has no effect on the other side, so it runs freely and is retried.
 *  - `net.http_send` writes (POST, PUT, PATCH, DELETE). It changes something outside, so, like every node that does, it only runs after a Human
 *    approval has approved, it is never resent on an unclear failure (it holds for a person), and it sends an Idempotency-Key header.
 * Only https addresses on the public internet can be called (net-guard.ts), nothing is followed to another address, the answer is cut at 256 KB, and
 * a rehearsal run does not send anything. In production no host may be called until FLOW_HTTP_ALLOW_HOSTS lists them.
 */
export const HTTP_GET = "net.http_get";
export const HTTP_SEND = "net.http_send";

export interface HttpNodeOptions extends UrlRules { maxBytes?: number }

const MAX_BODY_IN = 256 * 1024;
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade", "te", "trailer", "expect", "keep-alive", "cookie", "set-cookie"]);
const headerName = /^[A-Za-z0-9-]{1,60}$/;
const headers = z.record(z.string(), z.string().max(2000)).superRefine((h, ctx) => {
  const names = Object.keys(h);
  if (names.length > 20) ctx.addIssue({ code: "custom", message: "At most 20 headers" });
  for (const n of names) {
    if (!headerName.test(n)) ctx.addIssue({ code: "custom", message: `"${n}" is not a header name` });
    else if (FORBIDDEN_HEADERS.has(n.toLowerCase()) || n.toLowerCase().startsWith("proxy-")) ctx.addIssue({ code: "custom", message: `The ${n} header is set by the platform` });
    // A secret in a stored header would be readable by anyone who can read the workflow.
    else if (/^(authorization|x-api-key)$/i.test(n)) ctx.addIssue({ code: "custom", message: `${n} would be stored in the workflow in plain text. Use a linked account instead` });
  }
}).optional();

const baseConfig = { url: z.string().min(8).max(2000), headers, timeoutMs: z.number().int().min(1000).max(30_000).default(10_000) };
const getConfig = z.object(baseConfig).strict();
const sendConfig = z.object({ method: z.enum(["POST", "PUT", "PATCH", "DELETE"]).default("POST"), ...baseConfig }).strict();
type GetCfg = z.infer<typeof getConfig>;
type SendCfg = z.infer<typeof sendConfig>;

const out = t.object({
  status: t.req(t.number(), "The HTTP status code"), ok: t.req(t.boolean(), "True for a 2xx status"),
  headers: t.opt(t.any(), "A few safe response headers"), body: t.opt(t.any(), "JSON is parsed; anything else is text"),
  truncated: t.req(t.boolean(), "True when the answer was longer than 256 KB and was cut"), rehearsed: t.opt(t.boolean()),
});
const permission = "integrations.manage";

const urlNotes = (rules: UrlRules, c: { url: string }): ValidationNote[] => {
  try { checkUrl(c.url, rules); return []; } catch (e) { return [{ level: "error", code: "bad_url", message: e instanceof UrlRefused ? e.message : "That address cannot be called" }]; }
};

export function httpDefinitions(rules: UrlRules): { get: NodeDefinition<GetCfg>; send: NodeDefinition<SendCfg> } {
  const common = { version: 1, compatibleFrom: 1, category: "action" as const, inputs: ["in"] as const, outputs: ["default"] as const, execution: "handler" as const, permission, output: out };
  return {
    get: {
      ...common, type: HTTP_GET, name: "HTTP request (read)", description: "Reads a web address (GET) and returns its answer. Only public https addresses. Use it to look something up; it changes nothing.",
      input: t.object({ query: t.opt(t.any(), "An object whose fields are added to the address as ?name=value") }), config: getConfig,
      sideEffect: "none", timeoutMs: 35_000, retry: { maxAttempts: 3, backoff: "exponential", initialMs: 1_000, maxMs: 10_000 },
      validate: (c) => urlNotes(rules, c),
    },
    send: {
      ...common, type: HTTP_SEND, name: "HTTP request (send)", description: "Sends data to a web address (POST, PUT, PATCH or DELETE). It changes something outside, so it only runs after a person approved. Only public https addresses.",
      input: t.object({ body: t.opt(t.any(), "Sent as JSON") }), config: sendConfig,
      sideEffect: "external", requiresApproval: true, onAmbiguous: "hold", timeoutMs: 35_000, retry: { maxAttempts: 2, backoff: "exponential", initialMs: 1_000, maxMs: 5_000 },
      validate: (c) => urlNotes(rules, c),
    },
  };
}

// ---- the request ---------------------------------------------------------------------------------------------------------
export class Refused extends Error { code = "EREFUSED"; }
type Resolver = (host: string, options: { all: true; verbatim: true }, cb: (err: NodeJS.ErrnoException | null, found: LookupAddress[]) => void) => void;

/** The name lookup the request uses. Unless private addresses are switched on (tests), it fails when ANY address the name resolves to is not public, so a name cannot be used to reach the inside of the network. */
export function guardedLookup(allowPrivate: boolean, resolve: Resolver = dnsLookup as unknown as Resolver) {
  return (host: string, options: { all?: boolean }, cb: (...a: unknown[]) => void): void => resolve(host, { all: true, verbatim: true }, (err, found) => {
    if (err) return cb(err);
    if (!found.length) return cb(Object.assign(new Error(`${host} did not resolve`), { code: "ENOTFOUND" }));
    if (!allowPrivate && found.some((a) => !isPublicAddress(a.address))) return cb(new Refused("That name points at a private network"));
    return options.all ? cb(null, found) : cb(null, found[0]!.address, found[0]!.family);
  });
}
interface Answer { status: number; headers: Record<string, string>; body: Buffer; truncated: boolean }
const KEEP = ["content-type", "content-length", "etag", "last-modified", "location", "retry-after"];

/** One request with a lookup that refuses non-public addresses at connect time, no redirects, no keep-alive, and an answer size cap. */
function requestOnce(url: URL, o: { method: string; headers: Record<string, string>; body: Buffer | null; signal: AbortSignal; maxBytes: number; allowPrivate: boolean }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const lookup = guardedLookup(o.allowPrivate);
    const req = lib.request({
      protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || undefined, path: `${url.pathname}${url.search}`,
      method: o.method, headers: o.headers, agent: false, signal: o.signal, lookup: lookup as never,
    }, (res) => {
      const chunks: Buffer[] = []; let size = 0, truncated = false;
      const finish = () => {
        const h: Record<string, string> = {};
        for (const k of KEEP) { const v = res.headers[k]; if (typeof v === "string") h[k] = v.slice(0, 500); }
        resolve({ status: res.statusCode ?? 0, headers: h, body: Buffer.concat(chunks), truncated });
      };
      res.on("data", (c: Buffer) => {
        if (truncated) return;
        const room = o.maxBytes - size;
        if (c.length > room) { chunks.push(c.subarray(0, room)); size = o.maxBytes; truncated = true; res.destroy(); return; }
        chunks.push(c); size += c.length;
      });
      res.on("end", finish);
      res.on("close", () => { if (truncated) finish(); });
      res.on("error", (e) => { if (!truncated) reject(e); });
    });
    req.on("error", reject);
    req.end(o.body ?? undefined);
  });
}

const NOT_SENT = new Set(["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EREFUSED"]);
const parseBody = (a: Answer): unknown => {
  const text = a.body.toString("utf8");
  if (!a.truncated && /json/i.test(a.headers["content-type"] ?? "")) { try { return JSON.parse(text); } catch { /* fall through to text */ } }
  return text;
};

async function call(opts: HttpNodeOptions, ctx: NodeContext, method: string, cfg: GetCfg, extra: { query?: unknown; body?: unknown }, writes: boolean) {
  if (!ctx.permissions.has(permission)) throw new PermanentError(`The person this workflow runs as may not call outside addresses (needs ${permission})`);
  let url: URL;
  try { url = checkUrl(cfg.url, opts); } catch (e) { throw new PermanentError(e instanceof UrlRefused ? e.message : "That address cannot be called"); }
  if (extra.query && typeof extra.query === "object" && !Array.isArray(extra.query)) {
    for (const [k, v] of Object.entries(extra.query as Record<string, unknown>)) {
      for (const one of Array.isArray(v) ? v : [v]) if (one !== undefined && one !== null && typeof one !== "object") url.searchParams.append(k, String(one));
    }
  }
  const h: Record<string, string> = { "user-agent": "Exora-Automation/1", accept: "application/json, text/plain;q=0.9, */*;q=0.5", ...Object.fromEntries(Object.entries(cfg.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) };
  let body: Buffer | null = null;
  if (writes) {
    h["idempotency-key"] = ctx.idempotencyKey;
    if (extra.body !== undefined) {
      body = Buffer.from(JSON.stringify(extra.body), "utf8");
      if (body.length > MAX_BODY_IN) throw new PermanentError("The body is larger than 256 KB");
      h["content-type"] = "application/json"; h["content-length"] = String(body.length);
    }
  }
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(cfg.timeoutMs)]);
  let answer: Answer;
  try {
    answer = await requestOnce(url, { method, headers: h, body, signal, maxBytes: opts.maxBytes ?? 256 * 1024, allowPrivate: !!opts.allowPrivate });
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    if (code === "EREFUSED" && e instanceof Refused) throw new PermanentError(e.message);
    if (!writes || NOT_SENT.has(code)) throw new RetryableError(`Could not reach ${url.hostname}: ${code || (e as Error).name || "network error"}`);
    // A write may have arrived before the connection failed or timed out: never resend it on its own.
    throw new AmbiguousError(`${url.hostname} did not answer, and the request may have been received`);
  }
  if (answer.status === 429 || (answer.status >= 500 && !writes)) throw new RetryableError(`${url.hostname} answered ${answer.status}`);
  if (answer.status >= 500) throw new AmbiguousError(`${url.hostname} answered ${answer.status}, so the change may or may not have been made`);
  ctx.log("info", `${method} ${url.hostname}: ${answer.status}`);
  return { output: { status: answer.status, ok: answer.status >= 200 && answer.status < 300, headers: answer.headers, body: parseBody(answer), truncated: answer.truncated } };
}

const approvedUpstream = (outputs: Readonly<Record<string, unknown>>) => Object.values(outputs).some((o) => !!o && typeof o === "object" && (o as { decision?: unknown }).decision === "approved");

export function registerHttpNodes(defs: DefinitionRegistry, impls: ImplementationRegistry, opts: HttpNodeOptions): void {
  const d = httpDefinitions(opts);
  defs.register(d.get); defs.register(d.send);
  const get: NodeImplementation<GetCfg, { query?: unknown }> = { type: HTTP_GET, version: 1, execute: (ctx, input, cfg) => call(opts, ctx, "GET", cfg, { query: input?.query }, false) };
  const send: NodeImplementation<SendCfg, { body?: unknown }> = {
    type: HTTP_SEND, version: 1,
    async execute(ctx, input, cfg) {
      if (ctx.shadow) { ctx.log("info", `${cfg.method}: rehearsal, nothing sent`); return { output: { status: 202, ok: true, headers: {}, body: null, truncated: false, rehearsed: true } }; }
      if (!approvedUpstream(ctx.outputs)) throw new PermanentError("Sending needs an approved Human approval before it, and none approved");
      return call(opts, ctx, cfg.method, cfg, { body: input?.body }, true);
    },
  };
  impls.register(get as never); impls.register(send as never);
}

/** The options this process uses: FLOW_HTTP_ALLOW_HOSTS decides who may be called (see net-guard.ts). */
export const httpOptionsFromEnv = (env: Record<string, string | undefined> = process.env): HttpNodeOptions => ({ allowHosts: allowHostsFromEnv(env) });
