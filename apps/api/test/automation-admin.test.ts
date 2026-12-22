import { createClient } from "@exora/db";
import { resetDb, TEST_DATABASE_URL } from "@exora/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { ClerkVerifier } from "../src/clerk";
import type { ApiConfig } from "../src/tokens";
import { api, config, type Rig } from "./helpers";

/** A stand-in for Clerk: "tok-<id>" is a valid session for Clerk user <id>. Emails are the verified ones. */
const people: Record<string, { name: string; email: string | null }> = {
  root: { name: "Root Admin", email: "admin@example.test" },
  bob: { name: "Bob", email: "bob@example.test" },
};
const clerk: ClerkVerifier = {
  verify: async (t) => (t.startsWith("tok-") && people[t.slice(4)] ? { clerkUserId: `user_${t.slice(4)}`, sessionId: `sess_${t.slice(4)}` } : null),
  profile: async (id) => people[id.replace("user_", "")]!,
};
const NOT_ME = "6f1d6b0e-6c0f-4a0e-9a53-0d6a3f5d2c11";

async function rig(extra: Partial<ApiConfig>): Promise<Rig & { c: ReturnType<typeof api> }> {
  const prisma = createClient(TEST_DATABASE_URL);
  const r = { prisma, app: await createApp(prisma, { ...config, clerk, legacyAuth: true, ...extra }) };
  return { ...r, c: api(r) };
}
const close = async (r: Rig) => { await r.app.close(); await r.prisma.$disconnect(); };

describe("only an administrator creates or changes automations", () => {
  let r: Awaited<ReturnType<typeof rig>>;
  beforeAll(async () => { r = await rig({ automationAdmins: ["Admin@Example.test"] }); });
  afterAll(() => close(r));
  beforeEach(() => resetDb(r.prisma));

  const onboard = async (token: string, orgName: string) => (await r.c.call("POST", "/v1/auth/onboard", { token, body: { orgName } })).json().organisation.id as string;

  it("lets the listed administrator create, change and list workflows (the list is not case sensitive)", async () => {
    const org = await onboard("tok-root", "Root Co");
    const made = await r.c.call("POST", "/v1/workflows", { token: "tok-root", org, body: { name: "Tell buyers" } });
    expect(made.statusCode).toBe(201);
    const id = made.json().workflow.id as string;
    expect((await r.c.call("PATCH", `/v1/workflows/${id}`, { token: "tok-root", org, body: { name: "Tell buyers early" } })).statusCode).toBe(200);
    expect((await r.c.call("GET", "/v1/workflows", { token: "tok-root", org })).statusCode).toBe(200);
    const me = (await r.c.call("GET", "/v1/auth/me", { token: "tok-root" })).json();
    expect(me).toMatchObject({ admin: true, canEditAutomations: true });
  });

  it("links an administrator that was seeded by email to their company at the first Clerk sign-in", async () => {
    const seeded = await r.prisma.user.create({ data: { name: "Administrator", email: "admin@example.test" } });
    const org = await r.prisma.organisation.create({ data: { name: "Demo Co", slug: "demo-co" } });
    await r.prisma.membership.create({ data: { orgId: org.id, userId: seeded.id, role: "owner" } });
    const me = (await r.c.call("GET", "/v1/auth/me", { token: "tok-root" })).json();
    expect(me.user.id).toBe(seeded.id);
    expect(me.memberships).toEqual([{ orgId: org.id, orgName: "Demo Co", role: "owner" }]);
    expect(me).toMatchObject({ admin: true, canEditAutomations: true });
    expect((await r.c.call("POST", "/v1/workflows", { token: "tok-root", org: org.id, body: { name: "First" } })).statusCode).toBe(201);
  });

  it("lets a company owner who is not an administrator look, but not create or change anything", async () => {
    const org = await onboard("tok-bob", "Bob Co");
    expect((await r.c.call("GET", "/v1/workflows", { token: "tok-bob", org })).statusCode).toBe(200);
    const made = await r.c.call("POST", "/v1/workflows", { token: "tok-bob", org, body: { name: "Sneaky" } });
    expect(made.statusCode).toBe(403);
    expect(made.json().title ?? made.json().message).toMatch(/administrator/i);
    expect((await r.c.call("PATCH", `/v1/workflows/${NOT_ME}`, { token: "tok-bob", org, body: { name: "x" } })).statusCode).toBe(403);
    expect((await r.c.call("PUT", `/v1/workflows/${NOT_ME}/draft`, { token: "tok-bob", org, body: { graph: {} } })).statusCode).toBe(403);
    expect((await r.c.call("POST", `/v1/workflows/${NOT_ME}/publish`, { token: "tok-bob", org })).statusCode).toBe(403);
    expect((await r.c.call("POST", `/v1/workflows/${NOT_ME}/archive`, { token: "tok-bob", org })).statusCode).toBe(403);
    expect(await r.prisma.workflow.count()).toBe(0);
    const me = (await r.c.call("GET", "/v1/auth/me", { token: "tok-bob" })).json();
    expect(me).toMatchObject({ admin: false, canEditAutomations: false });
  });

  it("does not make running or approving admin-only: that stays with the roles", async () => {
    const org = await onboard("tok-bob", "Bob Co");
    // The guard lets this through to the service, which cannot find the workflow: a 404, not the administrator 403.
    expect((await r.c.call("POST", `/v1/workflows/${NOT_ME}/executions`, { token: "tok-bob", org, body: {} })).statusCode).toBe(404);
  });

  it("does not treat a password account with the administrator's email as an administrator", async () => {
    const mallory = await r.c.signup("Mallory", "admin@example.test", "Mallory Co");
    const made = await r.c.call("POST", "/v1/workflows", { token: mallory.token, org: mallory.orgId, body: { name: "Takeover" } });
    expect(made.statusCode).toBe(403);
    expect((await r.c.call("GET", "/v1/auth/me", { token: mallory.token })).json()).toMatchObject({ admin: false, canEditAutomations: false });
  });
});

describe("the administrator list is optional, and empty means nobody", () => {
  it("adds no rule when there is no list: the roles decide", async () => {
    const r = await rig({});
    try {
      await resetDb(r.prisma);
      const owner = await r.c.signup("Olive");
      expect((await r.c.call("POST", "/v1/workflows", { token: owner.token, org: owner.orgId, body: { name: "Fine" } })).statusCode).toBe(201);
      expect((await r.c.call("GET", "/v1/auth/me", { token: owner.token })).json()).toMatchObject({ admin: false, canEditAutomations: true });
    } finally { await close(r); }
  });

  it("lets nobody create or change automations when the list is empty", async () => {
    const r = await rig({ automationAdmins: [] });
    try {
      await resetDb(r.prisma);
      const org = (await r.c.call("POST", "/v1/auth/onboard", { token: "tok-root", body: { orgName: "Root Co" } })).json().organisation.id as string;
      expect((await r.c.call("POST", "/v1/workflows", { token: "tok-root", org, body: { name: "No" } })).statusCode).toBe(403);
    } finally { await close(r); }
  });
});
