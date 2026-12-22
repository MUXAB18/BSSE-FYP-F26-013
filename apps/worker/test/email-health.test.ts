import { createClient, encryptSecret, parseKey, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkConnection, flagNeedsAttention } from "../src/connection-jobs";
import { fakeConnectors } from "../src/connectors/fake";
import { AuthError, PermanentError, type Connectors } from "../src/connectors/types";
import { scheduleHealthChecks } from "../src/email/health";

let prisma: PrismaClient;
const KEY = parseKey(Buffer.alloc(32, 7).toString("base64"));
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

const NOW = new Date("2027-03-10T12:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
async function conn(orgId: string, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  return prisma.connection.create({ data: { id, orgId, provider: "gmail", label: "Gmail", externalId: `x-${id}`, status: "connected", secretEnc: encryptSecret(KEY, { refreshToken: "RT" }, id), meta: {}, scopes: [], lastCheckedAt: ago(7), ...over } as never });
}
const queued = async () => (await prisma.outbox.findMany({ where: { topic: "connection.check" } })).map((o) => o.aggregateId).sort();

describe("scheduled health checks", () => {
  it("queue a check for working mailboxes that have not been looked at lately, and only those", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const stale = await conn(a.org.id), never = await conn(a.org.id, { lastCheckedAt: null }), smtp = await conn(b.org.id, { provider: "email_smtp" }), outlook = await conn(b.org.id, { provider: "outlook", lastCheckedAt: ago(30) });
    await conn(a.org.id, { lastCheckedAt: ago(1) });                                   // looked at an hour ago
    await conn(a.org.id, { status: "needs_attention" });                               // already known to be broken
    await conn(a.org.id, { status: "disconnected" });
    await conn(a.org.id, { externalId: "pending-abc", secretEnc: "x" });               // a sign-in in progress
    await conn(b.org.id, { provider: "telegram_bot" });                                // not email
    expect(await scheduleHealthChecks(prisma, { now: NOW })).toBe(4);
    expect(await queued()).toEqual([stale.id, never.id, smtp.id, outlook.id].sort());
    const job = await prisma.outbox.findFirstOrThrow({ where: { aggregateId: smtp.id } });
    expect(job.orgId).toBe(b.org.id);                                                  // written in its own company
  });
  it("do not pile up when the queue is slow", async () => {
    const a = await seedOrg(prisma, "A"); await conn(a.org.id);
    expect(await scheduleHealthChecks(prisma, { now: NOW })).toBe(1);
    expect(await scheduleHealthChecks(prisma, { now: NOW })).toBe(0);
    await prisma.outbox.updateMany({ data: { publishedAt: NOW } });                    // the queue took it; if the mailbox is still stale, ask again
    expect(await scheduleHealthChecks(prisma, { now: NOW })).toBe(1);
  });
  it("take the longest-waiting first and never more than a round's worth", async () => {
    const a = await seedOrg(prisma, "A");
    const oldest = await conn(a.org.id, { lastCheckedAt: ago(100) }), mid = await conn(a.org.id, { lastCheckedAt: ago(50) });
    for (let i = 0; i < 3; i++) await conn(a.org.id, { lastCheckedAt: ago(8) });
    expect(await scheduleHealthChecks(prisma, { now: NOW, batch: 2 })).toBe(2);
    expect(await queued()).toEqual([oldest.id, mid.id].sort());
  });
  it("use the window they are given", async () => {
    const a = await seedOrg(prisma, "A"); await conn(a.org.id, { lastCheckedAt: ago(2) });
    expect(await scheduleHealthChecks(prisma, { now: NOW })).toBe(0);
    expect(await scheduleHealthChecks(prisma, { now: NOW, staleMs: 3_600_000 })).toBe(1);
  });
});

describe("noticing that a mailbox stopped working", () => {
  const failing: Connectors = { ...fakeConnectors(), check: async () => { throw new AuthError("Google no longer accepts this sign-in. Reconnect Gmail."); } };
  const notices = () => prisma.auditLog.findMany({ where: { action: "email.account_needs_attention" } });
  it("marks the mailbox, keeps the reason for the administrator, and writes it down once", async () => {
    const a = await seedOrg(prisma, "A"), c = await conn(a.org.id);
    expect(await checkConnection(prisma, failing, KEY, a.org.id, c.id)).toBe("needs_attention");
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ status: "needs_attention", lastError: "Google no longer accepts this sign-in. Reconnect Gmail." });
    const n = await notices();
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ orgId: a.org.id, entityId: c.id, actorUserId: null, meta: { provider: "gmail" } });
    expect(JSON.stringify(n[0]!.meta)).not.toMatch(/Google no longer/);               // a fact, not the provider's words
    await checkConnection(prisma, failing, KEY, a.org.id, c.id);                       // still broken: not news again
    expect(await notices()).toHaveLength(1);
  });
  it("is also written when a send finds out first", async () => {
    const a = await seedOrg(prisma, "A"), c = await conn(a.org.id);
    await flagNeedsAttention(prisma, a.org.id, c.id, "Refused");
    await flagNeedsAttention(prisma, a.org.id, c.id, "Refused again");
    expect(await notices()).toHaveLength(1);
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("needs_attention");
  });
  it("a successful check clears the problem, and a temporary network problem is not blamed on the account", async () => {
    const a = await seedOrg(prisma, "A"), c = await conn(a.org.id, { status: "needs_attention", lastError: "old" });
    expect(await checkConnection(prisma, fakeConnectors(), KEY, a.org.id, c.id)).toBe("connected");
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ status: "connected", lastError: null });
    const blip: Connectors = { ...fakeConnectors(), check: async () => { throw new Error("socket hang up"); } };
    await expect(checkConnection(prisma, blip, KEY, a.org.id, c.id)).rejects.toThrow("socket hang up");   // the queue retries it
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("connected");
    expect(await notices()).toHaveLength(0);
    expect(new PermanentError("x")).toBeInstanceOf(Error);
  });
});
