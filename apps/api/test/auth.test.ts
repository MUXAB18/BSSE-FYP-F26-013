import type { PrismaClient } from "@exora/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, PASSWORD, reset, startRig, stopRig, type Rig } from "./helpers";
import { signAccess, sha256 } from "../src/security";
import { config } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const signup = (o: Record<string, unknown> = {}) => A.call("POST", "/v1/auth/signup", { body: { name: "Musab", email: "musab@example.test", password: PASSWORD, orgName: "Musab Industries", ...o } });
const login = (email: string, password: string) => A.call("POST", "/v1/auth/login", { body: { email, password } });

describe("sign-up (F-TEN-01)", () => {
  it("creates the user, an organisation they own, and a session", async () => {
    const r = await signup();
    expect(r.statusCode).toBe(201);
    const b = r.json();
    const m = await prisma.membership.findFirstOrThrow({ where: { userId: b.user.id } });
    expect(m).toMatchObject({ role: "owner", status: "active", orgId: b.organisation.id });
    expect(b.tokens.expiresIn).toBe(900);
    expect(JSON.stringify(b)).not.toMatch(/passwordHash|argon2/);
    const me = await A.call("GET", "/v1/auth/me", { token: b.tokens.accessToken });
    expect(me.json().memberships).toEqual([{ orgId: b.organisation.id, orgName: "Musab Industries", role: "owner" }]);
  });
  it("stores an argon2id hash and only a hash of the refresh token", async () => {
    const b = (await signup()).json();
    const u = await prisma.user.findUniqueOrThrow({ where: { id: b.user.id } });
    expect(u.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await prisma.refreshToken.count({ where: { tokenHash: b.tokens.refreshToken } })).toBe(0);
    expect(await prisma.refreshToken.count({ where: { tokenHash: sha256(b.tokens.refreshToken) } })).toBe(1);
  });
  it("refuses weak passwords, bad emails and a repeated email", async () => {
    expect((await signup({ password: "short" })).statusCode).toBe(400);
    expect((await signup({ password: "password123" })).json().errors.join()).toMatch(/too common/);
    expect((await signup({ email: "nope" })).statusCode).toBe(400);
    expect((await signup({ extra: "x" })).statusCode).toBe(400);
    expect((await signup()).statusCode).toBe(201);
    expect((await signup({ email: "MUSAB@example.test" })).statusCode).toBe(409);
  });
});

describe("login", () => {
  it("signs in and returns memberships", async () => {
    await signup();
    const r = await login("Musab@Example.test", PASSWORD);
    expect(r.statusCode).toBe(200);
    expect(r.json().memberships[0].role).toBe("owner");
  });
  it("gives the same answer for a wrong password and an unknown email", async () => {
    await signup();
    const a = await login("musab@example.test", "wrong password!!"), b = await login("nobody@example.test", "wrong password!!");
    expect([a.statusCode, b.statusCode]).toEqual([401, 401]);
    expect(a.json().title).toBe(b.json().title);
  });
  it("locks an account out after repeated failures, even with the right password", async () => {
    // Its own address: the limiter lives in the process, so it must not catch the other tests' logins.
    await signup({ email: "locked@example.test" });
    for (let i = 0; i < 5; i++) expect((await login("locked@example.test", "wrong password!!")).statusCode).toBe(401);
    expect((await login("locked@example.test", PASSWORD)).statusCode).toBe(429);
  });
  it("writes failures and sign-ins to the audit log", async () => {
    await signup(); await login("musab@example.test", "wrong password!!"); await login("musab@example.test", PASSWORD);
    expect((await prisma.auditLog.findMany()).map((a) => a.action).sort()).toEqual(["auth.login", "auth.login_failed", "auth.signup"]);
  });
});

describe("access tokens", () => {
  it("rejects missing, garbage, expired-style and wrongly signed tokens", async () => {
    const b = (await signup()).json();
    const org = b.organisation.id;
    expect((await A.call("GET", "/v1/reports", { org })).statusCode).toBe(401);
    expect((await A.call("GET", "/v1/reports", { org, token: "garbage" })).statusCode).toBe(401);
    const forged = await signAccess("another-secret-another-secret-another-secret", { userId: b.user.id, sessionId: "00000000-0000-4000-8000-000000000000" });
    expect((await A.call("GET", "/v1/reports", { org, token: forged })).statusCode).toBe(401);
    // A token for a session that does not exist is no good, whatever it is signed with.
    const orphan = await signAccess(config.jwtSecret, { userId: b.user.id, sessionId: "00000000-0000-4000-8000-000000000000" });
    expect((await A.call("GET", "/v1/reports", { org, token: orphan })).statusCode).toBe(401);
    expect((await A.call("GET", "/v1/reports", { org, token: b.tokens.accessToken })).statusCode).toBe(200);
  });
  it("needs X-Org-Id, and a membership in that organisation", async () => {
    const a = (await signup()).json(), b = (await signup({ email: "other@example.test", orgName: "Other" })).json();
    expect((await A.call("GET", "/v1/reports", { token: a.tokens.accessToken })).statusCode).toBe(401);
    expect((await A.call("GET", "/v1/reports", { token: a.tokens.accessToken, org: b.organisation.id })).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/reports", { token: a.tokens.accessToken, org: "00000000-0000-4000-8000-000000000000" })).statusCode).toBe(403);
  });
});

describe("refresh tokens and sessions (F-IAM-04)", () => {
  it("rotates: a new pair each time, and the old token stops working", async () => {
    const b = (await signup()).json();
    const r1 = await A.call("POST", "/v1/auth/refresh", { body: { refreshToken: b.tokens.refreshToken } });
    expect(r1.statusCode).toBe(200);
    const t2 = r1.json().tokens;
    expect(t2.refreshToken).not.toBe(b.tokens.refreshToken);
    expect((await A.call("GET", "/v1/auth/me", { token: t2.accessToken })).statusCode).toBe(200);
  });
  it("treats a reused refresh token as theft and revokes the whole session", async () => {
    const b = (await signup()).json();
    const t2 = (await A.call("POST", "/v1/auth/refresh", { body: { refreshToken: b.tokens.refreshToken } })).json().tokens;
    expect((await A.call("POST", "/v1/auth/refresh", { body: { refreshToken: b.tokens.refreshToken } })).statusCode).toBe(401);
    // The newer token and the access tokens of that session are dead too.
    expect((await A.call("POST", "/v1/auth/refresh", { body: { refreshToken: t2.refreshToken } })).statusCode).toBe(401);
    expect((await A.call("GET", "/v1/auth/me", { token: t2.accessToken })).statusCode).toBe(401);
    expect((await prisma.auditLog.findMany()).map((x) => x.action)).toContain("auth.refresh_reuse");
  });
  it("only one of several simultaneous refreshes can win", async () => {
    const b = (await signup()).json();
    const rs = await Promise.all(Array.from({ length: 4 }, () => A.call("POST", "/v1/auth/refresh", { body: { refreshToken: b.tokens.refreshToken } })));
    expect(rs.filter((r) => r.statusCode === 200).length).toBe(1);
  });
  it("refuses an expired refresh token", async () => {
    const b = (await signup()).json();
    await prisma.refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await A.call("POST", "/v1/auth/refresh", { body: { refreshToken: b.tokens.refreshToken } })).statusCode).toBe(401);
  });
  it("logging out kills the session at once, not in fifteen minutes", async () => {
    const b = (await signup()).json();
    expect((await A.call("POST", "/v1/auth/logout", { token: b.tokens.accessToken })).statusCode).toBe(204);
    expect((await A.call("GET", "/v1/auth/me", { token: b.tokens.accessToken })).statusCode).toBe(401);
    expect((await A.call("POST", "/v1/auth/refresh", { body: { refreshToken: b.tokens.refreshToken } })).statusCode).toBe(401);
  });
  it("lists a user's sessions and revokes one from another", async () => {
    const first = (await signup()).json(), second = (await login("musab@example.test", PASSWORD)).json().tokens;
    const list = (await A.call("GET", "/v1/auth/sessions", { token: second.accessToken })).json();
    expect(list).toHaveLength(2);
    const other = list.find((s: { current: boolean }) => !s.current);
    expect((await A.call("DELETE", `/v1/auth/sessions/${other.id}`, { token: second.accessToken })).statusCode).toBe(204);
    expect((await A.call("GET", "/v1/auth/me", { token: first.tokens.accessToken })).statusCode).toBe(401);
    expect((await A.call("GET", "/v1/auth/me", { token: second.accessToken })).statusCode).toBe(200);
  });
  it("cannot revoke somebody else's session", async () => {
    const a = (await signup()).json(), b = (await signup({ email: "b@example.test", orgName: "Bee Co" })).json();
    const s = (await A.call("GET", "/v1/auth/sessions", { token: a.tokens.accessToken })).json()[0];
    expect((await A.call("DELETE", `/v1/auth/sessions/${s.id}`, { token: b.tokens.accessToken })).statusCode).toBe(404);
    expect((await A.call("GET", "/v1/auth/me", { token: a.tokens.accessToken })).statusCode).toBe(200);
  });
});
