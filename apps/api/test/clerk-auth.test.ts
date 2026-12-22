import { createClient } from "@exora/db";
import { resetDb, TEST_DATABASE_URL } from "@exora/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { ClerkVerifier } from "../src/clerk";
import { api, config, PASSWORD, type Rig } from "./helpers";

/** A stand-in for Clerk: "tok-<id>" is a valid session for Clerk user <id>. */
const people: Record<string, { name: string; email: string | null }> = {
  ada: { name: "Ada Lovelace", email: "ada@example.test" },
  eve: { name: "Eve", email: null },
};
const clerk: ClerkVerifier = {
  verify: async (t) => (t.startsWith("tok-") && people[t.slice(4)] ? { clerkUserId: `user_${t.slice(4)}`, sessionId: `sess_${t.slice(4)}` } : null),
  profile: async (id) => people[id.replace("user_", "")]!,
};

let r: Rig, c: ReturnType<typeof api>;
beforeAll(async () => { const prisma = createClient(TEST_DATABASE_URL); r = { prisma, app: await createApp(prisma, { ...config, clerk, legacyAuth: false }) }; c = api(r); });
afterAll(async () => { await r.app.close(); await r.prisma.$disconnect(); });
beforeEach(() => resetDb(r.prisma));

describe("sign-in with Clerk", () => {
  it("creates the local user on first sight, with no company yet", async () => {
    const me = await c.call("GET", "/v1/auth/me", { token: "tok-ada" });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ name: "Ada Lovelace", email: "ada@example.test" });
    expect(me.json().memberships).toEqual([]);
    expect(await r.prisma.user.count({ where: { clerkUserId: "user_ada" } })).toBe(1);
    await c.call("GET", "/v1/auth/me", { token: "tok-ada" });
    expect(await r.prisma.user.count()).toBe(1);
  });

  it("rejects a token Clerk does not know, and a missing one", async () => {
    expect((await c.call("GET", "/v1/auth/me", { token: "tok-nobody" })).statusCode).toBe(401);
    expect((await c.call("GET", "/v1/auth/me")).statusCode).toBe(401);
  });

  it("onboarding creates a company with the person as owner, once", async () => {
    const made = await c.call("POST", "/v1/auth/onboard", { token: "tok-ada", body: { orgName: "Ada Sports" } });
    expect(made.statusCode).toBe(201);
    expect(made.json().role).toBe("owner");
    const me = await c.call("GET", "/v1/auth/me", { token: "tok-ada" });
    expect(me.json().memberships).toHaveLength(1);
    expect((await c.call("POST", "/v1/auth/onboard", { token: "tok-ada", body: { orgName: "Second" } })).statusCode).toBe(409);
    // The new owner can use an organisation route with the Clerk token.
    const team = await c.call("GET", "/v1/team/members", { token: "tok-ada", org: made.json().organisation.id });
    expect(team.statusCode).toBe(200);
  });

  it("links an existing account that has the same verified email", async () => {
    const old = await r.prisma.user.create({ data: { name: "Ada (old)", email: "ada@example.test" } });
    const org = await r.prisma.organisation.create({ data: { name: "Old Co", slug: "old-co" } });
    await r.prisma.membership.create({ data: { orgId: org.id, userId: old.id, role: "owner" } });
    const me = await c.call("GET", "/v1/auth/me", { token: "tok-ada" });
    expect(me.json().user.id).toBe(old.id);
    expect(me.json().memberships).toHaveLength(1);
    expect((await r.prisma.user.findUniqueOrThrow({ where: { id: old.id } })).clerkUserId).toBe("user_ada");
  });

  it("does not link by an unverified email", async () => {
    const me = await c.call("GET", "/v1/auth/me", { token: "tok-eve" });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBeNull();
  });

  it("keeps people out of companies they do not belong to", async () => {
    const owner = await r.prisma.user.create({ data: { name: "Bob", email: "bob@example.test" } });
    const org = await r.prisma.organisation.create({ data: { name: "Bob Co", slug: "bob-co" } });
    await r.prisma.membership.create({ data: { orgId: org.id, userId: owner.id, role: "owner" } });
    expect((await c.call("GET", "/v1/team/members", { token: "tok-ada", org: org.id })).statusCode).toBe(403);
  });

  it("turns the password routes off", async () => {
    expect((await c.call("POST", "/v1/auth/login", { body: { email: "ada@example.test", password: PASSWORD } })).statusCode).toBe(404);
    expect((await c.call("POST", "/v1/auth/signup", { body: { name: "X Y", email: "x@example.test", password: PASSWORD, orgName: "X Co" } })).statusCode).toBe(404);
    expect((await c.call("POST", "/v1/auth/refresh", { body: { refreshToken: "x".repeat(20) } })).statusCode).toBe(404);
  });

  it("signing out is a no-op for a Clerk session", async () => {
    expect((await c.call("POST", "/v1/auth/logout", { token: "tok-ada" })).statusCode).toBe(204);
  });
});
