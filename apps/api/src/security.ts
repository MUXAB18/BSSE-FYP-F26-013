import { hash, verify } from "@node-rs/argon2";
import { jwtVerify, SignJWT } from "jose";
import { createHash, randomBytes } from "node:crypto";
import { ACCESS_TTL_SECONDS } from "./tokens";

const ISSUER = "exora", AUDIENCE = "exora-api";

/** argon2id with the library's defaults (ASVS L1). */
export const hashPassword = (p: string) => hash(p, { algorithm: 2 /* Argon2id */ });
export const checkPassword = (stored: string, p: string) => verify(stored, p).catch(() => false);
/** Verified against when the email is unknown, so a missing account takes as long as a wrong password. */
export const DUMMY_HASH = await hashPassword("exora-dummy-password-for-timing");

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const randomToken = () => randomBytes(32).toString("base64url");

export interface AccessClaims { userId: string; sessionId: string; }
export async function signAccess(secret: string, c: AccessClaims): Promise<string> {
  return new SignJWT({ sid: c.sessionId }).setProtectedHeader({ alg: "HS256" }).setSubject(c.userId).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt().setExpirationTime(`${ACCESS_TTL_SECONDS}s`).sign(new TextEncoder().encode(secret));
}
export async function verifyAccess(secret: string, token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { algorithms: ["HS256"], issuer: ISSUER, audience: AUDIENCE });
    return typeof payload.sub === "string" && typeof payload.sid === "string" ? { userId: payload.sub, sessionId: payload.sid } : null;
  } catch { return null; }
}

/** Sliding window in memory: right for one API process. With several processes the counts move to Redis. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  private recent(key: string, now: number) { const r = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs); this.hits.set(key, r); return r; }
  blocked(key: string, now = Date.now()) { return this.recent(key, now).length >= this.max; }
  record(key: string, now = Date.now()) { this.recent(key, now).push(now); }
  clear(key: string) { this.hits.delete(key); }
}

/** Signed, short-lived `state` for the OAuth round trip. It carries who started it, so the callback cannot be steered by someone else. */
export async function signState(secret: string, claims: { orgId: string; userId: string; provider: string; /** Email sign-ins: the pending connection this state belongs to, so it works once. */ pid?: string }): Promise<string> {
  return new SignJWT({ ...claims, n: randomToken().slice(0, 12) }).setProtectedHeader({ alg: "HS256" }).setIssuer("exora").setAudience("exora-oauth").setExpirationTime("10m").sign(new TextEncoder().encode(secret));
}
export async function verifyState(secret: string, token: string): Promise<{ orgId: string; userId: string; provider: string; pid?: string } | null> {
  try { const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { issuer: "exora", audience: "exora-oauth", algorithms: ["HS256"] }); return payload as never; } catch { return null; }
}
