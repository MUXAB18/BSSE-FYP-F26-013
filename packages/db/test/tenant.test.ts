import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, tenantClient, type PrismaClient } from "../src";
import { resetDb, seedOrg, seedReport, TEST_DATABASE_URL } from "../src/testing";

let prisma: PrismaClient;
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

describe("tenant-scoped client (AGENTS.md rule 1)", () => {
  it("only sees its own organisation's rows", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await seedReport(prisma, a.org.id, a.customer.id); await seedReport(prisma, b.org.id, b.customer.id);
    const db = tenantClient(prisma, a.org.id);
    expect(await db.report.findMany()).toHaveLength(1);
    expect(await db.customer.count()).toBe(1);
    expect((await db.customer.findMany())[0].orgId).toBe(a.org.id);
  });
  it("cannot read, update or delete another organisation's row by id", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const theirs = await seedReport(prisma, b.org.id, b.customer.id);
    const db = tenantClient(prisma, a.org.id);
    expect(await db.report.findUnique({ where: { id: theirs.id } })).toBeNull();
    expect((await db.report.updateMany({ where: { id: theirs.id }, data: { trigger: "hacked" } })).count).toBe(0);
    expect((await db.report.deleteMany({ where: { id: theirs.id } })).count).toBe(0);
    await expect(db.report.update({ where: { id: theirs.id }, data: { trigger: "hacked" } })).rejects.toThrow();
    expect((await prisma.report.findUniqueOrThrow({ where: { id: theirs.id } })).trigger).not.toBe("hacked");
  });
  it("stamps org_id on writes, and overrides one it is given", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const db = tenantClient(prisma, a.org.id);
    const c = await db.customer.create({ data: { name: "New", orgId: b.org.id } as never });
    expect(c.orgId).toBe(a.org.id);
    await db.customer.createMany({ data: [{ name: "x" }, { name: "y" }] as never });
    expect(await prisma.customer.count({ where: { orgId: a.org.id } })).toBe(4);
    expect(await prisma.customer.count({ where: { orgId: b.org.id } })).toBe(1);
  });
  it("scopes aggregates and counts", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await seedReport(prisma, a.org.id, a.customer.id); await seedReport(prisma, b.org.id, b.customer.id); await seedReport(prisma, b.org.id, b.customer.id);
    expect(await tenantClient(prisma, b.org.id).report.count()).toBe(2);
    expect((await tenantClient(prisma, a.org.id).report.groupBy({ by: ["status"], _count: true }))[0]._count).toBe(1);
  });
  it("needs an organisation", () => { expect(() => tenantClient(prisma, "")).toThrow(); });
});

describe("resetDb", () => {
  it("refuses a database that is not a test database", async () => {
    const dev = createClient("postgresql://exora@localhost:5433/exora_dev");
    try { await expect(resetDb(dev)).rejects.toThrow(/not a test database/); } finally { await dev.$disconnect(); }
  });
});
