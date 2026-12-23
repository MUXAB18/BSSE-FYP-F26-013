import { describe, expect, it } from "vitest";
import { containsSecret, redact } from "./redact";
import { ExprError, evalExpr } from "./expr";
import { isPublicAddress } from "./nodes/net-guard";

/** Chunk 17: the small safety nets, pinned down with the inputs an attacker or a careless developer would actually produce. */
describe("secret redaction", () => {
  it("masks credentials written in running text, keeping the label", () => {
    const out = redact({ message: "login failed: password: hunter2, token=abc123def and api_key = sk_test_zzzzzzzzzzzz; client_secret:xyzxyz", note: "Authorization: Bearer abcdefghijkl1234" }) as { message: string; note: string };
    for (const leak of ["hunter2", "abc123def", "sk_test_zzzzzzzzzzzz", "xyzxyz", "abcdefghijkl1234"]) expect(JSON.stringify(out), leak).not.toContain(leak);
    expect(out.message).toContain("login failed"); expect(out.message).toContain("password: [redacted]");
  });
  it("masks by key name at any depth and in arrays, and never throws on cycles of depth", () => {
    const out = JSON.stringify(redact({ a: [{ b: { refresh_token: "r1", cookie: "c1", privateKey: "k1", cardNumber: "4111111111111111", fine: "ok" } }] }));
    for (const leak of ["r1", "c1", "k1", "4111111111111111"]) expect(out).not.toContain(`"${leak}"`);
    expect(out).toContain("ok");
    const deep: Record<string, unknown> = {}; let cur = deep; for (let i = 0; i < 50; i++) { const n = {}; cur.n = n; cur = n as Record<string, unknown>; }
    expect(() => redact(deep)).not.toThrow();
  });
  it("does not damage ordinary text that merely mentions the words", () => {
    expect(redact("The token of appreciation is a key part of the secret garden")).toBe("The token of appreciation is a key part of the secret garden");
  });
  it("containsSecret finds credential shapes anywhere inside a value", () => {
    expect(containsSecret({ a: [{ b: "see https://x.test/cb?token=abcd1234" }] })).toBe(true);
    expect(containsSecret("-----BEGIN RSA PRIVATE KEY-----\nabc")).toBe(true);
    expect(containsSecret({ a: "Order EX-1 ships 2027-04-15" })).toBe(false);
  });
});

describe("expressions cannot reach the host", () => {
  const ctx = { trigger: { name: "x" }, list: [1, 2] };
  for (const src of ["trigger.__proto__", "trigger.constructor", "trigger['constructor']['constructor']('return process')()", "list.constructor.constructor", "require('fs')", "(() => 1)()", "eval('1')", "Function('return 1')()", "trigger.__proto__.polluted = 1", "`${process}`"])
    it(`refuses: ${src}`, () => { expect(() => evalExpr(src, ctx)).toThrow(); });
  // A bare name that is not in the data is simply empty: it never resolves to the host's own objects.
  for (const src of ["this", "process.env", "globalThis", "process", "global.process", "window"])
    it(`${src} is empty, not a host object`, () => { let v: unknown; try { v = evalExpr(src, ctx); } catch { v = null; } expect(v === null || v === undefined).toBe(true); });
  it("a refused expression throws the expression error, not a host error", () => { expect(() => evalExpr("trigger.__proto__", ctx)).toThrow(ExprError); });
  it("pollution attempts leave Object.prototype alone", () => { try { evalExpr("trigger.__proto__.x", ctx); } catch { /* refused */ } expect(({} as Record<string, unknown>).x).toBeUndefined(); });
  it("work is bounded: a very long expression is refused", () => { expect(() => evalExpr("1" + "+1".repeat(50_000), ctx)).toThrow(); });
});

describe("addresses an outbound call must never reach (SSRF)", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "100.64.0.1"])
    it(`refuses ${a}`, () => { expect(isPublicAddress(a)).toBe(false); });
  for (const a of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) it(`allows ${a}`, () => { expect(isPublicAddress(a)).toBe(true); });
});
