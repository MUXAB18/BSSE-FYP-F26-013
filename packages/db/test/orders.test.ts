import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, tenantClient, type PrismaClient } from "../src";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "../src/testing";

let prisma: PrismaClient;
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

/** One order with one line, one stage and one lot, written through the tenant client. */
async function seedLot(orgId: string, customerId: string, code = "EX-1") {
  const db = tenantClient(prisma, orgId);
  const order = await db.order.create({ data: { customerId, code } as never });
  const line = await db.orderLine.create({ data: { orderId: order.id, description: "Match ball", quantity: 500 } as never });
  const stage = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "stitch", nameEn: "Stitching" } as never });
  const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 500, qrToken: `qr-${code}` } as never });
  const lotStage = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: stage.id, qtyIn: 500 } as never });
  return { order, line, stage, lot, lotStage };
}
const event = (orgId: string, lotStageId: string, key: string, over: Record<string, unknown> = {}) =>
  ({ orgId, lotStageId, kind: "progress" as const, qty: 10, idempotencyKey: key, occurredAt: new Date(), ...over });

describe("orders and production tables", () => {
  it("scopes every new model to the organisation, with and without the tenant client", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await seedLot(a.org.id, a.customer.id, "EX-A"); const theirs = await seedLot(b.org.id, b.customer.id, "EX-B");
    const db = tenantClient(prisma, a.org.id);
    expect(await db.order.findMany()).toHaveLength(1);
    expect(await db.lot.count()).toBe(1);
    expect(await db.lotStage.findUnique({ where: { id: theirs.lotStage.id } })).toBeNull();
    expect((await db.order.updateMany({ where: { id: theirs.order.id }, data: { notes: "x" } })).count).toBe(0);
  });

  it("keeps a progress event once however many times it is sent", async () => {
    const a = await seedOrg(prisma, "A"); const { lotStage } = await seedLot(a.org.id, a.customer.id);
    const db = tenantClient(prisma, a.org.id);
    await db.progressEvent.create({ data: event(a.org.id, lotStage.id, "k1") as never });
    await expect(db.progressEvent.create({ data: event(a.org.id, lotStage.id, "k1") as never })).rejects.toThrow();
    const again = await db.progressEvent.createMany({ data: [event(a.org.id, lotStage.id, "k1"), event(a.org.id, lotStage.id, "k2")] as never, skipDuplicates: true });
    expect(again.count).toBe(1);
    expect(await db.progressEvent.count()).toBe(2);
  });

  it("refuses to change or delete a progress event (append-only)", async () => {
    const a = await seedOrg(prisma, "A"); const { lotStage } = await seedLot(a.org.id, a.customer.id);
    const db = tenantClient(prisma, a.org.id);
    const e = await db.progressEvent.create({ data: event(a.org.id, lotStage.id, "k1") as never });
    await expect(db.progressEvent.update({ where: { id: e.id }, data: { qty: 999 } })).rejects.toThrow(/append-only/);
    await expect(db.progressEvent.delete({ where: { id: e.id } })).rejects.toThrow(/append-only/);
    expect((await db.progressEvent.findUniqueOrThrow({ where: { id: e.id } })).qty).toBe(10);
  });

  it("rejects quantities that do not add up", async () => {
    const a = await seedOrg(prisma, "A"); const { lotStage } = await seedLot(a.org.id, a.customer.id);
    const db = tenantClient(prisma, a.org.id);
    await expect(db.lotStage.update({ where: { id: lotStage.id }, data: { qtyDone: 400, qtyRejected: 101 } })).rejects.toThrow();
    await expect(db.lotStage.update({ where: { id: lotStage.id }, data: { qtyDone: -1 } })).rejects.toThrow();
    await db.lotStage.update({ where: { id: lotStage.id }, data: { qtyDone: 400, qtyRejected: 100 } });
  });
});

describe("row-level security (the second wall)", () => {
  /** Runs `sql` as an ordinary role, which is how the API must connect: superusers skip RLS. */
  async function asApp<T>(orgId: string | null, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<T>) {
    await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
    await prisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test`);
    return prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE exora_app_test`);
      if (orgId) await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      return fn(tx);
    });
  }

  it("shows nothing when no organisation is set, and only its own rows when one is", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await seedLot(a.org.id, a.customer.id, "EX-A"); await seedLot(b.org.id, b.customer.id, "EX-B");
    expect(await asApp(null, (tx) => tx.order.count())).toBe(0);
    expect(await asApp(a.org.id, (tx) => tx.order.findMany())).toHaveLength(1);
    expect((await asApp(a.org.id, (tx) => tx.order.findMany()))[0].orgId).toBe(a.org.id);
  });

  it("blocks a write that names another organisation, even from code that forgot the filter", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await expect(asApp(a.org.id, (tx) => tx.vendor.create({ data: { orgId: b.org.id, legalName: "X", displayName: "Unit B" } }))).rejects.toThrow();
    const mine = await asApp(a.org.id, (tx) => tx.vendor.create({ data: { orgId: a.org.id, legalName: "X", displayName: "Unit B" } }));
    expect(mine.orgId).toBe(a.org.id);
  });
});
