import { createClient, decryptSecret, encryptSecret, parseKey, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, seedReport, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { exchangeConnection, revokeConnection } from "../src/connection-jobs";
import { fakeConnectors } from "../src/connectors/fake";
import { DailyLimitError } from "../src/connectors/types";
import { linkedProviders } from "../src/providers/linked";
import { takePlace, withQuota } from "../src/quota";
import { sendDelivery } from "../src/send-delivery";

let prisma: PrismaClient;
const KEY = parseKey(Buffer.alloc(32, 7).toString("base64"));
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

const ana = randomUUID(), bo = randomUUID();
/** What the API leaves behind when someone signs in: a pending row holding the one-time code (and the PKCE secret), owned by whoever started it. */
async function pending(orgId: string, provider: "gmail" | "outlook", code: string, over: { ownerUserId?: string | null; codeVerifier?: string } = {}) {
  const id = randomUUID();
  await prisma.connection.create({ data: { id, orgId, provider, label: `Connecting ${provider}`, externalId: `pending-${id}`, status: "needs_attention", ownerUserId: over.ownerUserId ?? null,
    secretEnc: encryptSecret(KEY, { code, ...(over.codeVerifier ? { codeVerifier: over.codeVerifier } : {}) }, id), meta: {} } as never });
  return id;
}

describe("finishing a mailbox sign-in", () => {
  it("links the mailbox the code belongs to and keeps who owns it", async () => {
    const { org } = await seedOrg(prisma), f = fakeConnectors();
    const id = await pending(org.id, "outlook", "Ana-1", { ownerUserId: ana, codeVerifier: "VERIFIER" });
    expect(await exchangeConnection(prisma, f, KEY, org.id, id)).toBe("connected");
    const c = await prisma.connection.findUniqueOrThrow({ where: { id } });
    expect(c).toMatchObject({ provider: "outlook", status: "connected", externalId: "ana1@outlook.fake.example", label: "Outlook: ana1@outlook.fake.example", ownerUserId: ana, lastError: null });
    expect(c.meta).toMatchObject({ email: "ana1@outlook.fake.example", pkce: true });         // the PKCE secret reached the provider call
    expect(decryptSecret<Record<string, string>>(KEY, c.secretEnc!, id)).toMatchObject({ refreshToken: "fake-refresh", email: "ana1@outlook.fake.example" });
    expect(decryptSecret<Record<string, string>>(KEY, c.secretEnc!, id)).not.toHaveProperty("code");    // the one-time code and verifier are gone
  });

  it("reconnecting your own mailbox updates it and keeps its default flag and sender name", async () => {
    const { org } = await seedOrg(prisma), f = fakeConnectors();
    const first = await pending(org.id, "gmail", "Ana-1", { ownerUserId: ana });
    await exchangeConnection(prisma, f, KEY, org.id, first);
    await prisma.connection.update({ where: { id: first }, data: { isDefault: true, senderName: "Ana at Musab" } });
    const again = await pending(org.id, "gmail", "Ana-1", { ownerUserId: ana });
    expect(await exchangeConnection(prisma, f, KEY, org.id, again)).toBe("connected");
    expect(await prisma.connection.count({ where: { orgId: org.id, provider: "gmail" } })).toBe(1);
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: first } })).toMatchObject({ isDefault: true, senderName: "Ana at Musab", ownerUserId: ana, status: "connected" });
  });

  it("will not let someone else take over a mailbox that is already linked, personal or shared", async () => {
    const { org } = await seedOrg(prisma), f = fakeConnectors();
    const mine = await pending(org.id, "gmail", "Ana-1", { ownerUserId: ana });
    await exchangeConnection(prisma, f, KEY, org.id, mine);
    const before = (await prisma.connection.findUniqueOrThrow({ where: { id: mine } })).secretEnc;
    for (const owner of [bo, null]) {
      const theirs = await pending(org.id, "gmail", "Ana-1", { ownerUserId: owner });
      expect(await exchangeConnection(prisma, f, KEY, org.id, theirs)).toBe("failed");
      const row = await prisma.connection.findUniqueOrThrow({ where: { id: theirs } });
      expect(row.lastError).toMatch(/already connected by someone else/); expect(row.secretEnc).toBeNull();
    }
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: mine } })).secretEnc).toBe(before);   // Ana's saved sign-in is untouched
  });

  it("lets anyone link a mailbox that was disconnected, and the new owner takes it over cleanly", async () => {
    const { org } = await seedOrg(prisma), f = fakeConnectors();
    const first = await pending(org.id, "gmail", "Ana-1", { ownerUserId: ana });
    await exchangeConnection(prisma, f, KEY, org.id, first);
    await prisma.connection.update({ where: { id: first }, data: { status: "disconnected", secretEnc: null, isDefault: true, senderName: "Ana at Musab" } });
    expect(await exchangeConnection(prisma, f, KEY, org.id, await pending(org.id, "gmail", "Ana-1", { ownerUserId: bo }))).toBe("connected");
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: first } })).toMatchObject({ status: "connected", ownerUserId: bo, isDefault: false, senderName: null });
    expect(await prisma.connection.count({ where: { orgId: org.id } })).toBe(1);
  });

  it("lets two companies each link the same address", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B"), f = fakeConnectors();
    expect(await exchangeConnection(prisma, f, KEY, a.org.id, await pending(a.org.id, "gmail", "Same-1"))).toBe("connected");
    expect(await exchangeConnection(prisma, f, KEY, b.org.id, await pending(b.org.id, "gmail", "Same-1"))).toBe("connected");
  });

  it("a refused code ends in a clear failure and wipes the code", async () => {
    const { org } = await seedOrg(prisma);
    const id = await pending(org.id, "outlook", "reject-me", { ownerUserId: ana });
    expect(await exchangeConnection(prisma, fakeConnectors(), KEY, org.id, id)).toBe("failed");
    expect(await prisma.connection.findUniqueOrThrow({ where: { id } })).toMatchObject({ secretEnc: null, lastError: expect.stringMatching(/refused the sign-in code/) });
  });
});

describe("revoking after a disconnect", () => {
  it("decrypts the saved sign-in (keyed to the connection) and tells the provider, with nothing readable in the job", async () => {
    const f = fakeConnectors(), id = randomUUID();
    const secretEnc = encryptSecret(KEY, { refreshToken: "RT-1", email: "a@b.co" }, id);
    expect(secretEnc).not.toContain("RT-1");
    expect(await revokeConnection(f, KEY, { connectionId: id, provider: "gmail", secretEnc })).toBe("revoked");
    expect(f.revoked).toEqual([{ provider: "gmail", secret: { refreshToken: "RT-1", email: "a@b.co" } }]);
  });
  it("skips a payload that cannot be read (wrong connection, wrong key, damaged) instead of failing forever", async () => {
    const f = fakeConnectors(), id = randomUUID(), secretEnc = encryptSecret(KEY, { refreshToken: "RT" }, id);
    expect(await revokeConnection(f, KEY, { connectionId: randomUUID(), provider: "gmail", secretEnc })).toBe("skipped");
    expect(await revokeConnection(f, parseKey(Buffer.alloc(32, 9).toString("base64")), { connectionId: id, provider: "gmail", secretEnc })).toBe("skipped");
    expect(await revokeConnection(f, KEY, { connectionId: id, provider: "gmail", secretEnc: "garbage" })).toBe("skipped");
    expect(f.revoked).toHaveLength(0);
  });
});

describe("report emails and personal mailboxes", () => {
  const cfg = { trackingBaseUrl: "https://t.test" }, job = { name: "send-delivery", attempt: 1, maxAttempts: 5 };
  async function company(mailboxes: { provider: "gmail" | "outlook" | "email_smtp"; ownerUserId?: string | null; isDefault?: boolean; label: string }[]) {
    const { org, customer } = await seedOrg(prisma), report = await seedReport(prisma, org.id, customer.id);
    for (const m of mailboxes) { const id = randomUUID(); await prisma.connection.create({ data: { id, orgId: org.id, provider: m.provider, label: m.label, externalId: id, status: "connected", ownerUserId: m.ownerUserId ?? null, isDefault: m.isDefault ?? false, secretEnc: encryptSecret(KEY, { email: "x@y.co", from: "x@y.co" }, id), meta: {} } as never }); }
    const d = await prisma.reportDelivery.create({ data: { id: randomUUID(), orgId: org.id, reportId: report.id, customerId: customer.id, channel: "email", recipient: "orders@nordball.example", text: "Hello. Track: https://t.test/x" } as never });
    return { org, d };
  }
  const run = async (d: { id: string }, f = fakeConnectors()) => ({ f, r: await sendDelivery(prisma, linkedProviders(prisma, f, KEY), cfg, { ...job, data: { deliveryId: d.id } }) });

  it("never goes out through a mailbox someone linked as their own", async () => {
    const { d } = await company([{ provider: "gmail", ownerUserId: ana, label: "Ana's Gmail" }]);
    const { f, r } = await run(d);
    expect(r).toBe("failed"); expect(f.calls).toHaveLength(0);
  });
  it("uses the shared mailbox even when a personal one is older", async () => {
    const { d } = await company([{ provider: "gmail", ownerUserId: ana, label: "Ana's Gmail" }, { provider: "email_smtp", label: "Company SMTP" }]);
    const { f, r } = await run(d);
    expect(r).toBe("sent"); expect(f.calls[0]).toMatchObject({ provider: "email_smtp" });
  });
  it("prefers the company's default shared mailbox, and can use Outlook", async () => {
    const { d } = await company([{ provider: "gmail", label: "Gmail" }, { provider: "outlook", label: "Outlook", isDefault: true }]);
    const { f, r } = await run(d);
    expect(r).toBe("sent"); expect(f.calls[0]).toMatchObject({ provider: "outlook" });
  });
  it("without a default it keeps the old order: Gmail, then Outlook, then SMTP", async () => {
    const { d } = await company([{ provider: "email_smtp", label: "SMTP" }, { provider: "outlook", label: "Outlook" }, { provider: "gmail", label: "Gmail" }]);
    expect((await run(d)).f.calls[0]).toMatchObject({ provider: "gmail" });
  });
});

describe("the daily allowance", () => {
  it("stops an account at its limit with an error that says it will wait for tomorrow, and counts a retry of the same message once", async () => {
    const { org } = await seedOrg(prisma), id = randomUUID();
    await prisma.connection.create({ data: { id, orgId: org.id, provider: "outlook", label: "Outlook", externalId: id, status: "connected", secretEnc: encryptSecret(KEY, {}, id), meta: {} } as never });
    const c = { id, orgId: org.id, provider: "outlook" as const };
    const day = new Date(Date.UTC(2027, 0, 5, 10));
    for (let i = 0; i < 300; i++) await takePlace(prisma, c, `k${i}`, day);
    await takePlace(prisma, c, "k0", day);                                         // a retry of one already counted: no new place
    const e = await takePlace(prisma, c, "k300", day).catch((x) => x);
    expect(e).toBeInstanceOf(DailyLimitError); expect(e.message).toMatch(/Daily limit reached/);
    await takePlace(prisma, c, "k301", new Date(Date.UTC(2027, 0, 6, 0, 0, 1)));   // the next day starts fresh
  }, 60_000);
  it("counts an email sent through the new route against the account", async () => {
    const { org } = await seedOrg(prisma), id = randomUUID();
    await prisma.connection.create({ data: { id, orgId: org.id, provider: "outlook", label: "Outlook", externalId: id, status: "connected", secretEnc: encryptSecret(KEY, {}, id), meta: {} } as never });
    const f = withQuota(prisma, fakeConnectors()), ctx = { id, orgId: org.id, provider: "outlook" as const, externalId: id, meta: {}, secret: {}, persist: async () => {} };
    const m = { to: ["a@x.example"], subject: "s", text: "t", html: "<p>t</p>", key: "msg:1" };
    await f.sendEmail(ctx, m); await f.sendEmail(ctx, m);
    expect(await prisma.connectionUsage.count({ where: { connectionId: id } })).toBe(1);
  });
});
