import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@exora/db";
import { asSystem, errText, inOrg, noLog, type Log } from "./db";
import { rateLimit } from "./rate-limit";
import { openSecret, sha256 } from "./sync";

/**
 * Incoming webhooks. The sender calls `POST /v1/webhooks/<token>` with a JSON object. Checks, in this order, cheapest first:
 *   1. the URL token must belong to an enabled webhook trigger (unknown and switched-off look the same: 404);
 *   2. rate limits: per caller address and per trigger (counters live in the database);
 *   3. body size and content type;
 *   4. the HMAC signature: `x-exora-signature: sha256=<hex of HMAC-SHA256(secret, "<timestamp>.<raw body>")>` and `x-exora-timestamp: <unix seconds>`;
 *      a timestamp more than the tolerance away from our clock is refused, so a captured request cannot be replayed later;
 *   5. the body must be a JSON object that is not absurdly deep;
 *   6. duplicates: the sender's `x-exora-delivery` id (or a hash of the call) is the event's dedupe key, so the same call twice is stored once.
 * Only then is the event stored. It is handled later by the dispatcher; the request never waits for a workflow.
 * Every call that reached a known trigger is written to `webhook_deliveries` (result, status, size; never the body, the signature or the secret).
 *
 * Outbound SSRF is a different door and is closed elsewhere: this receiver never fetches a URL, and workflows reach other systems
 * only through connectors, whose URLs pass `webhookUrlProblem` / `isPrivateIp` in @exora/domain.
 */
export interface WebhookRequest {
  token: string;
  rawBody: Buffer | string;
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}
export interface WebhookResponse { status: number; body: Record<string, unknown>; headers?: Record<string, string> }
export interface WebhookOptions {
  encryptionKey: Buffer;
  clock?: () => Date;
  maxBodyBytes?: number;
  toleranceMs?: number;
  /** Calls per minute from one address, to any webhook (also counts calls with an unknown token). */
  ipLimitPerMinute?: number;
  log?: Log;
}

export const SIGNATURE_HEADER = "x-exora-signature", TIMESTAMP_HEADER = "x-exora-timestamp", DELIVERY_HEADER = "x-exora-delivery";
/** What a sender computes. `timestampSec` is unix seconds. */
export function signWebhook(secret: string, timestampSec: number | string, rawBody: Buffer | string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestampSec}.`).update(rawBody).digest("hex")}`;
}
const header = (h: WebhookRequest["headers"], name: string): string | undefined => {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === want) return Array.isArray(v) ? v[0] : v;
  return undefined;
};
const safeEqual = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
function depthOf(v: unknown, d = 0): number { if (v === null || typeof v !== "object") return d; let m = d + 1; for (const x of Array.isArray(v) ? v : Object.values(v)) { m = Math.max(m, depthOf(x, d + 1)); if (m > 40) return m; } return m; }
const MAX_DEPTH = 20;

export class WebhookReceiver {
  private readonly clock: () => Date; private readonly maxBody: number; private readonly tolerance: number; private readonly ipLimit: number; private readonly log: Log;
  constructor(private readonly prisma: PrismaClient, private readonly o: WebhookOptions) {
    this.clock = o.clock ?? (() => new Date()); this.maxBody = o.maxBodyBytes ?? 256 * 1024; this.tolerance = o.toleranceMs ?? 5 * 60_000; this.ipLimit = o.ipLimitPerMinute ?? 300; this.log = o.log ?? noLog;
  }

  async receive(req: WebhookRequest): Promise<WebhookResponse> {
    const now = this.clock();
    const notFound: WebhookResponse = { status: 404, body: { error: "not_found" } };
    const token = req.token;
    if (typeof token !== "string" || token.length < 20 || token.length > 100 || !/^[A-Za-z0-9_-]+$/.test(token)) return notFound;

    // 2a. per address (before we even look the token up, so guessing tokens is rate limited too)
    const src = req.ip ? sha256(req.ip).slice(0, 16) : "unknown";
    const ip = await rateLimit(this.prisma, `wh:ip:${src}`, this.ipLimit, 60_000, now);
    if (!ip.allowed) return { status: 429, body: { error: "rate_limited" }, headers: { "retry-after": String(ip.retryAfterSec) } };

    // 1. whose is this token?
    const t = await asSystem(this.prisma, "webhook-lookup", (tx) => tx.automationTrigger.findFirst({ where: { webhookTokenHash: sha256(token), kind: "WEBHOOK" } }));
    if (!t) return notFound;
    const orgId = t.orgId;
    const bodyBytes = Buffer.byteLength(req.rawBody);
    const record = (result: string, httpStatus: number, extra: { eventId?: string; requestKey?: string; error?: string } = {}) =>
      inOrg(this.prisma, orgId, (tx) => tx.webhookDelivery.create({ data: { orgId, triggerId: t.id, result: result as never, httpStatus, bodyBytes, sourceHash: src, eventId: extra.eventId ?? null, requestKey: extra.requestKey ?? null, error: extra.error?.slice(0, 300) ?? null } }))
        .catch((e) => this.log("error", "could not write the webhook log", { triggerId: t.id, error: errText(e) }));
    const refuse = async (result: string, status: number, error: string, headers?: Record<string, string>): Promise<WebhookResponse> => { await record(result, status, { error }); return { status, body: { error: result.toLowerCase() }, ...(headers ? { headers } : {}) }; };

    if (!t.enabled) { await record("DISABLED", 404); return notFound; }

    // 2b. per trigger
    const lim = await rateLimit(this.prisma, `wh:trigger:${t.id}`, t.ratePerMinute, 60_000, now);
    if (!lim.allowed) return refuse("RATE_LIMITED", 429, `More than ${t.ratePerMinute} calls a minute`, { "retry-after": String(lim.retryAfterSec) });

    // 3. size and type
    if (bodyBytes > this.maxBody) return refuse("TOO_LARGE", 413, `Body is ${bodyBytes} bytes; the limit is ${this.maxBody}`);
    if (!/^application\/json\b/i.test(header(req.headers, "content-type") ?? "")) return refuse("BAD_REQUEST", 415, "Send Content-Type: application/json");

    // 4. signature
    const sig = header(req.headers, SIGNATURE_HEADER), ts = header(req.headers, TIMESTAMP_HEADER);
    if (!sig || !ts || !/^sha256=[0-9a-f]{64}$/.test(sig) || !/^\d{9,13}$/.test(ts)) return refuse("BAD_SIGNATURE", 401, "Missing or malformed signature headers");
    if (!t.webhookSecretEnc) return refuse("BAD_SIGNATURE", 401, "The trigger has no secret");
    const secrets = [openSecret(this.o.encryptionKey, t.webhookSecretEnc, t.id)];
    if (t.webhookPrevSecretEnc && t.webhookPrevUntil && t.webhookPrevUntil > now) secrets.push(openSecret(this.o.encryptionKey, t.webhookPrevSecretEnc, t.id));
    const valid = secrets.map((s) => safeEqual(signWebhook(s, ts, req.rawBody), sig)).some(Boolean);   // no early exit: same work either way
    if (!valid) return refuse("BAD_SIGNATURE", 401, "The signature does not match");
    const sentMs = ts.length <= 10 ? Number(ts) * 1000 : Number(ts);
    if (Math.abs(now.getTime() - sentMs) > this.tolerance) return refuse("STALE", 401, "The timestamp is too far from the server's clock");

    // 5. shape
    let body: unknown;
    try { body = JSON.parse(Buffer.from(req.rawBody).toString("utf8")); } catch { return refuse("BAD_REQUEST", 400, "The body is not valid JSON"); }
    if (body === null || typeof body !== "object" || Array.isArray(body)) return refuse("BAD_REQUEST", 400, "Send a JSON object");
    if (depthOf(body) > MAX_DEPTH) return refuse("BAD_REQUEST", 400, `The JSON is nested deeper than ${MAX_DEPTH} levels`);

    // 6. persist (the unique dedupe key is the duplicate guard)
    const given = header(req.headers, DELIVERY_HEADER);
    const requestKey = given && /^[A-Za-z0-9_.:-]{1,100}$/.test(given) ? given : createHash("sha256").update(`${ts}.`).update(req.rawBody).digest("hex").slice(0, 40);
    try {
      const ev = await inOrg(this.prisma, orgId, (tx) => tx.automationEvent.create({ data: {
        orgId, eventType: "webhook.call", sourceEntity: "webhook_trigger", sourceEntityId: t.id, targetTriggerId: t.id, dedupeKey: `webhook:${t.id}:${requestKey}`,
        payload: { data: body, receivedAt: now.toISOString() } as never, occurredAt: now,
      } }));
      await record("ACCEPTED", 202, { eventId: ev.id, requestKey });
      return { status: 202, body: { accepted: true, duplicate: false, eventId: ev.id } };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        const prior = await inOrg(this.prisma, orgId, (tx) => tx.automationEvent.findFirst({ where: { orgId, dedupeKey: `webhook:${t.id}:${requestKey}` }, select: { id: true } }));
        await record("DUPLICATE", 200, { eventId: prior?.id, requestKey });
        return { status: 200, body: { accepted: true, duplicate: true, eventId: prior?.id ?? null } };
      }
      this.log("error", "webhook event could not be stored", { triggerId: t.id, error: errText(e) });
      return { status: 503, body: { error: "unavailable" }, headers: { "retry-after": "5" } };
    }
  }
}
