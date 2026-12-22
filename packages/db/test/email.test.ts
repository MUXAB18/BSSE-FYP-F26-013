import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, tenantClient, type PrismaClient } from "../src";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "../src/testing";

let prisma: PrismaClient;
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

const mailbox = (orgId: string, over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  return prisma.connection.create({ data: { id, orgId, provider: "gmail", label: "Gmail", externalId: `m-${id}`, status: "connected", secretEnc: "x", meta: {}, scopes: [], ...over } as never });
};
const message = (orgId: string, over: Record<string, unknown> = {}) => prisma.emailMessage.create({ data: { orgId, provider: "gmail", fromAddress: "orders@musab.example", toAddresses: ["buyer@nordball.example"], subject: "Hi", bodyHtml: "<p>Hi</p>", bodyText: "Hi", ...over } as never });

describe("email tables and the tenant client", () => {
  it("shows each company only its own templates and messages", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await prisma.emailTemplate.create({ data: { orgId: a.org.id, name: "Invoice", subject: "s", bodyHtml: "<p>x</p>", bodyText: "x" } });
    const theirs = await prisma.emailTemplate.create({ data: { orgId: b.org.id, name: "Invoice", subject: "s", bodyHtml: "<p>x</p>", bodyText: "x" } });
    await message(a.org.id); const bMsg = await message(b.org.id);
    const db = tenantClient(prisma, a.org.id);
    expect(await db.emailTemplate.count()).toBe(1);
    expect(await db.emailMessage.count()).toBe(1);
    expect(await db.emailTemplate.findUnique({ where: { id: theirs.id } })).toBeNull();
    expect(await db.emailMessage.findUnique({ where: { id: bMsg.id } })).toBeNull();
    expect((await db.emailMessage.create({ data: { provider: "gmail", fromAddress: "a@a.example", toAddresses: ["b@b.example"], subject: "s", bodyHtml: "x", bodyText: "x" } as never })).orgId).toBe(a.org.id);
  });

  it("allows one template name a company, but another company may reuse it", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const t = (orgId: string) => prisma.emailTemplate.create({ data: { orgId, name: "Reminder", subject: "s", bodyHtml: "<p>x</p>", bodyText: "x" } });
    await t(a.org.id); await t(b.org.id);
    await expect(t(a.org.id)).rejects.toThrow();
  });

  it("makes asking twice with one key queue once, per company, while messages without a key never clash", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await message(a.org.id, { idempotencyKey: "k-1" }); await message(b.org.id, { idempotencyKey: "k-1" });
    await expect(message(a.org.id, { idempotencyKey: "k-1" })).rejects.toThrow();
    await message(a.org.id); await message(a.org.id);
  });
});

describe("what a message row refuses", () => {
  it.each([
    ["no recipient", { toAddresses: [] }],
    ["more than fifty recipients in all", { toAddresses: Array.from({ length: 30 }, (_, i) => `a${i}@x.example`), ccAddresses: Array.from({ length: 21 }, (_, i) => `c${i}@x.example`) }],
    ["a source it does not know", { source: "carrier-pigeon" }],
    ["a negative attempt count", { attempts: -1 }],
    ["zero allowed attempts", { maxAttempts: 0 }],
    ["accepted with no time of acceptance", { status: "accepted" }],
    ["a time of acceptance while still queued", { status: "queued", acceptedAt: new Date() }],
  ])("%s", async (_n, over) => {
    const a = await seedOrg(prisma, "A");
    await expect(message(a.org.id, over)).rejects.toThrow();
  });

  it("takes an accepted message that has its time, and a failed one that has none", async () => {
    const a = await seedOrg(prisma, "A");
    await message(a.org.id, { status: "accepted", acceptedAt: new Date() }); await message(a.org.id, { status: "failed", error: "x" });
  });

  it("refuses an attachment larger than 3 MB or a negative size", async () => {
    const a = await seedOrg(prisma, "A"), m = await message(a.org.id);
    await expect(prisma.emailAttachment.create({ data: { orgId: a.org.id, messageId: m.id, filename: "a.pdf", contentType: "application/pdf", size: 3 * 1024 * 1024 + 1 } })).rejects.toThrow();
    await expect(prisma.emailAttachment.create({ data: { orgId: a.org.id, messageId: m.id, filename: "a.pdf", contentType: "application/pdf", size: -1 } })).rejects.toThrow();
    await prisma.emailAttachment.create({ data: { orgId: a.org.id, messageId: m.id, filename: "a.pdf", contentType: "application/pdf", size: 10, content: Buffer.from("x") } });
  });

  it("removes attachments with their message, and keeps a message when its mailbox is removed", async () => {
    const a = await seedOrg(prisma, "A"), box = await mailbox(a.org.id), m = await message(a.org.id, { connectionId: box.id });
    await prisma.emailAttachment.create({ data: { orgId: a.org.id, messageId: m.id, filename: "a.pdf", contentType: "application/pdf", size: 1 } });
    await prisma.connection.delete({ where: { id: box.id } });
    expect((await prisma.emailMessage.findUniqueOrThrow({ where: { id: m.id } })).connectionId).toBeNull();
    await prisma.emailMessage.delete({ where: { id: m.id } });
    expect(await prisma.emailAttachment.count()).toBe(0);
  });
});

describe("default mailbox", () => {
  it("is one per person, and one for the shared mailboxes, per company", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B"), ana = randomUUID(), bo = randomUUID();
    await mailbox(a.org.id, { isDefault: true });                                       // shared default
    await mailbox(a.org.id, { isDefault: true, ownerUserId: ana });                     // Ana's default
    await mailbox(a.org.id, { isDefault: true, ownerUserId: bo });                      // Bo's default
    await mailbox(b.org.id, { isDefault: true });                                       // another company's shared default
    await mailbox(a.org.id, { isDefault: false });                                      // not a default: any number
    await mailbox(a.org.id, { isDefault: false });
    await expect(mailbox(a.org.id, { isDefault: true })).rejects.toThrow();             // a second shared default
    await expect(mailbox(a.org.id, { isDefault: true, ownerUserId: ana })).rejects.toThrow();
  });
  it("starts shared, not default and without a sender name", async () => {
    const a = await seedOrg(prisma, "A");
    expect(await mailbox(a.org.id)).toMatchObject({ ownerUserId: null, isDefault: false, senderName: null });
  });
  it("can hold an Outlook mailbox", async () => {
    const a = await seedOrg(prisma, "A");
    expect((await mailbox(a.org.id, { provider: "outlook" })).provider).toBe("outlook");
  });
});

describe("row-level security on the email tables (the second wall)", () => {
  async function asApp<T>(who: { orgId?: string | null; system?: string }, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<T>) {
    await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
    await prisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test`);
    return prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE exora_app_test`);
      if (who.orgId) await tx.$executeRaw`SELECT set_config('app.org_id', ${who.orgId}, true)`;
      if (who.system) await tx.$executeRaw`SELECT set_config('app.system', ${who.system}, true)`;
      return fn(tx);
    });
  }
  const seed = async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const ma = await message(a.org.id), mb = await message(b.org.id);
    await prisma.emailTemplate.create({ data: { orgId: a.org.id, name: "T", subject: "s", bodyHtml: "x", bodyText: "x" } });
    await prisma.emailAttachment.create({ data: { orgId: b.org.id, messageId: mb.id, filename: "a.pdf", contentType: "application/pdf", size: 1 } });
    return { a, b, ma, mb };
  };

  it("shows nothing when no company is set, and only its own rows when one is", async () => {
    const { a, ma } = await seed();
    expect(await asApp({}, (tx) => tx.emailMessage.count())).toBe(0);
    expect(await asApp({}, (tx) => tx.emailTemplate.count())).toBe(0);
    expect(await asApp({}, (tx) => tx.emailAttachment.count())).toBe(0);
    expect((await asApp({ orgId: a.org.id }, (tx) => tx.emailMessage.findMany())).map((m) => m.id)).toEqual([ma.id]);
    expect(await asApp({ orgId: a.org.id }, (tx) => tx.emailAttachment.count())).toBe(0);
  });

  it("refuses to write a row for another company, and to change or remove another company's row", async () => {
    const { a, b, mb } = await seed();
    const data = (orgId: string) => ({ orgId, provider: "gmail" as const, fromAddress: "a@a.example", toAddresses: ["b@b.example"], subject: "s", bodyHtml: "x", bodyText: "x" });
    await expect(asApp({ orgId: a.org.id }, (tx) => tx.emailMessage.create({ data: data(b.org.id) }))).rejects.toThrow();
    expect((await asApp({ orgId: a.org.id }, (tx) => tx.emailMessage.updateMany({ where: { id: mb.id }, data: { subject: "hijacked" } }))).count).toBe(0);
    expect((await asApp({ orgId: a.org.id }, (tx) => tx.emailMessage.deleteMany({ where: { id: mb.id } }))).count).toBe(0);
    expect((await prisma.emailMessage.findUniqueOrThrow({ where: { id: mb.id } })).subject).toBe("Hi");
  });

  it("lets the send worker find waiting messages across companies, and nothing else", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const q = await message(a.org.id), s = await message(b.org.id, { status: "sending" });
    await message(a.org.id, { status: "accepted", acceptedAt: new Date() }); await message(b.org.id, { status: "failed" }); await message(a.org.id, { status: "cancelled" });
    const seen = await asApp({ system: "email-dispatch" }, (tx) => tx.emailMessage.findMany({ select: { id: true } }));
    expect(seen.map((m) => m.id).sort()).toEqual([q.id, s.id].sort());
    // Only to look: it cannot change anything, and it cannot read templates or attachments.
    expect((await asApp({ system: "email-dispatch" }, (tx) => tx.emailMessage.updateMany({ data: { subject: "x" } }))).count).toBe(0);
    expect(await asApp({ system: "email-dispatch" }, (tx) => tx.emailTemplate.count())).toBe(0);
    expect(await asApp({ system: "some-other-purpose" }, (tx) => tx.emailMessage.count())).toBe(0);
  });
});
