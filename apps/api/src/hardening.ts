import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { correlationIdFrom, requestContext } from "./request-context";

/**
 * Rate limiting that covers every route, security headers, and the correlation id (docs/SECURITY_REPORT.md). The per-account, per-webhook and per-mailbox limits
 * stay where they are; this one stops a single caller from hammering anything.
 * In memory, per API process (the same trade-off as RateLimiter in security.ts); with several processes the counts move to Redis.
 */
export interface RateLimitConfig {
  /** Requests per window for a signed-in caller (keyed by a hash of the token, so the token itself is never held). */
  max: number;
  /** Requests per window for a caller with no token (keyed by address). */
  anonMax: number;
  windowMs: number;
}
export const DEFAULT_RATE_LIMIT: RateLimitConfig = { max: 1200, anonMax: 240, windowMs: 60_000 };

class Windows {
  private hits = new Map<string, { start: number; n: number }>();
  /** Counts this request. Returns the seconds to wait when it is over the limit. */
  hit(key: string, max: number, windowMs: number, now = Date.now()): number {
    if (this.hits.size > 20_000) for (const [k, v] of this.hits) if (now - v.start >= windowMs) this.hits.delete(k);
    const w = this.hits.get(key);
    if (!w || now - w.start >= windowMs) { this.hits.set(key, { start: now, n: 1 }); return 0; }
    return ++w.n > max ? Math.max(1, Math.ceil((w.start + windowMs - now) / 1000)) : 0;
  }
}

const LIVE = new Set(["/health", "/v1/health", "/v1/health/ready"]);
export function installHardening(fastify: FastifyInstance, rate: RateLimitConfig | null) {
  const windows = new Windows();
  fastify.addHook("onRequest", (req, reply, done) => {
    const correlationId = correlationIdFrom(req.headers["x-correlation-id"]);
    reply.header("x-correlation-id", correlationId);
    // An API answers data, never a page: nothing here should be sniffed, framed, cached or rendered.
    reply.header("x-content-type-options", "nosniff").header("x-frame-options", "DENY").header("referrer-policy", "no-referrer").header("cache-control", "no-store")
      .header("content-security-policy", "default-src 'none'; frame-ancestors 'none'").header("cross-origin-resource-policy", "same-origin");
    if (rate && !LIVE.has(req.url.split("?")[0]!)) {
      const bearer = typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer ") ? req.headers.authorization.slice(7) : null;
      const key = bearer ? `t:${createHash("sha256").update(bearer).digest("base64url").slice(0, 22)}` : `ip:${req.ip}`;
      const wait = windows.hit(key, bearer ? rate.max : rate.anonMax, rate.windowMs);
      if (wait) {
        reply.header("retry-after", String(wait)).status(429).type("application/problem+json").send({ type: "about:blank", title: "Too many requests. Wait a moment and try again.", status: 429 });
        return;
      }
    }
    requestContext.run({ correlationId }, done);
  });
}
