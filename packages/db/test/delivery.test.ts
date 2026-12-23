import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, tenantClient, type PrismaClient } from "../src";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "../src/testing";

let prisma: PrismaClient;
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

const prediction = (orderId: string, over: Record<string, unknown> = {}) => ({
  orderId, status: "ok", trigger: "manual", modelVersion: "exora-dpe/1.0.0", asOf: new Date("2027-03-01"), predictedAt: new Date("2027-03-01T08:00:00Z"), input: { a: 1 }, result: { b: 2 }, ...over,
});
async function order(orgId: string, customerId: string, code = "EX-1") {
  const db = tenantClient(prisma, orgId);
  const o = await db.order.create({ data: { customerId, code } as never });
  const line = await db.orderLine.create({ data: { orderId: o.id, description: "Ball", quantity: 500 } as never });
  return { o, line };
}
/** Runs as an ordinary role (superusers skip row-level security), the way the API connects. */
async function asApp<T>(orgId: string | null, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<T>) {
  await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
  await prisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test`);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE exora_app_test`);
    if (orgId) await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
    return fn(tx);
  });
}

describe("stored predictions", () => {
  it("are scoped to the company, with and without the tenant client, and by row-level security", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const oa = await order(a.org.id, a.customer.id, "EX-A"), ob = await order(b.org.id, b.customer.id, "EX-B");
    await tenantClient(prisma, a.org.id).deliveryPrediction.create({ data: prediction(oa.o.id) as never });
    const theirs = await tenantClient(prisma, b.org.id).deliveryPrediction.create({ data: prediction(ob.o.id) as never });
    const db = tenantClient(prisma, a.org.id);
    expect(await db.deliveryPrediction.findMany()).toHaveLength(1);
    expect(await db.deliveryPrediction.findUnique({ where: { id: theirs.id } })).toBeNull();
    expect(await asApp(null, (tx) => tx.deliveryPrediction.count())).toBe(0);
    expect(await asApp(a.org.id, (tx) => tx.deliveryPrediction.findMany())).toHaveLength(1);
    await expect(asApp(a.org.id, (tx) => tx.deliveryPrediction.create({ data: { ...prediction(ob.o.id), orgId: b.org.id } as never }))).rejects.toThrow();
  });
  it("can never be changed or removed: a new prediction is a new row", async () => {
    const a = await seedOrg(prisma, "A"), { o } = await order(a.org.id, a.customer.id);
    const db = tenantClient(prisma, a.org.id);
    const p = await db.deliveryPrediction.create({ data: prediction(o.id) as never });
    await expect(db.deliveryPrediction.update({ where: { id: p.id }, data: { risk: "late" } })).rejects.toThrow(/append-only/);
    await expect(db.deliveryPrediction.delete({ where: { id: p.id } })).rejects.toThrow(/append-only/);
  });
  it("keeps one prediction per automation key, so a retried step finds the first", async () => {
    const a = await seedOrg(prisma, "A"), { o } = await order(a.org.id, a.customer.id);
    const db = tenantClient(prisma, a.org.id);
    await db.deliveryPrediction.create({ data: prediction(o.id, { idempotencyKey: "k1" }) as never });
    await expect(db.deliveryPrediction.create({ data: prediction(o.id, { idempotencyKey: "k1" }) as never })).rejects.toThrow();
    await db.deliveryPrediction.create({ data: prediction(o.id, { idempotencyKey: "k2" }) as never });
    await db.deliveryPrediction.create({ data: prediction(o.id) as never });
    await db.deliveryPrediction.create({ data: prediction(o.id) as never });
    expect(await db.deliveryPrediction.count()).toBe(4);
  });
});

describe("shared workshop load", () => {
  const snap = (orgId: string, over: Record<string, unknown> = {}) => tenantClient(prisma, orgId).workshopLoadSnapshot.create({ data: { workshopKey: "unit-17", stageCode: "stitch", asOf: new Date("2027-03-01"), orders: 2, pieces: 600, ...over } as never });
  const load = (orgId: string, keys = ["unit-17"], since = "2027-02-25", min = 3) =>
    prisma.$queryRaw<{ workshop_key: string; stage_code: string; orders: number; pieces: bigint; exporters: number }[]>`SELECT * FROM shared_workshop_load(${orgId}::uuid, ${keys}::text[], ${since}::date, ${min})`;
  async function orgs(n: number) { const out = []; for (let i = 0; i < n; i++) out.push((await seedOrg(prisma, `Co${i}`)).org.id); return out; }

  it("adds up the other companies and leaves the caller out", async () => {
    const [me, b, c, d] = await orgs(4);
    for (const o of [me!, b!, c!, d!]) await snap(o, { orders: 2, pieces: 600 });
    const rows = await load(me!);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workshop_key: "unit-17", stage_code: "stitch", orders: 6, exporters: 3 });
    expect(Number(rows[0]!.pieces)).toBe(1800);
  });
  it("answers nothing when fewer than the minimum number of other companies stand behind the total", async () => {
    const [me, b, c] = await orgs(3);
    for (const o of [me!, b!, c!]) await snap(o);
    expect(await load(me!)).toEqual([]);                 // only two others
    expect(await load(me!, ["unit-17"], "2027-02-25", 2)).toHaveLength(1);
  });
  it("uses each company's latest snapshot, and ignores stale ones and other workshops", async () => {
    const [me, b, c, d, e] = await orgs(5);
    await snap(b!, { asOf: new Date("2027-02-26"), pieces: 9000 }); await snap(b!, { asOf: new Date("2027-03-01"), pieces: 100 });
    await snap(c!, { pieces: 100 }); await snap(d!, { pieces: 100 });
    await snap(e!, { asOf: new Date("2027-02-01"), pieces: 5000 });          // too old
    await snap(e!, { workshopKey: "unit-99", pieces: 5000 });                // another workshop
    const rows = await load(me!);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.pieces)).toBe(300);
    expect(rows[0]!.exporters).toBe(3);
  });
  it("opens no door: row-level security still hides other companies' snapshots from an ordinary query, before and after the function runs", async () => {
    const [me, b, c, d] = await orgs(4);
    for (const o of [b!, c!, d!]) await snap(o);
    await snap(me!, { pieces: 50 });
    const seen = await asApp(me!, async (tx) => {
      const before = await tx.workshopLoadSnapshot.count();
      const viaFn = await tx.$queryRaw<{ pieces: bigint; exporters: number }[]>`SELECT * FROM shared_workshop_load(${me!}::uuid, ${["unit-17"]}::text[], ${"2027-02-25"}::date, ${3})`;
      const after = await tx.workshopLoadSnapshot.count();
      const setting = await tx.$queryRaw<{ s: string | null }[]>`SELECT current_setting('app.system', true) AS s`;
      return { before, after, viaFn, setting: setting[0]!.s };
    });
    expect(seen.before).toBe(1);                         // only my own
    expect(seen.viaFn).toHaveLength(1);
    expect(seen.viaFn[0]!.exporters).toBe(3);
    expect(seen.after).toBe(1);                          // the function closed what it opened
    expect(seen.setting === null || seen.setting === "").toBe(true);
  });
  it("never returns a company id, an order or a name: the answer has five columns of totals", async () => {
    const [me, b, c, d] = await orgs(4);
    for (const o of [b!, c!, d!]) await snap(o);
    const rows = await load(me!);
    expect(Object.keys(rows[0]!).sort()).toEqual(["exporters", "orders", "pieces", "stage_code", "workshop_key"]);
    expect(JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? Number(v) : v))).not.toContain(b!);
  });
});

describe("the two new events", () => {
  const topics = async (orgId: string) => (await prisma.outbox.findMany({ where: { orgId }, orderBy: { id: "asc" } })).map((e) => ({ topic: e.topic, payload: e.payload as Record<string, unknown>, aggregateId: e.aggregateId }));
  it("vendor.capacity_changed is written with the change, carries the vendor id only, and not for other edits", async () => {
    const a = await seedOrg(prisma, "A");
    const db = tenantClient(prisma, a.org.id);
    const v = await db.vendor.create({ data: { legalName: "Real Legal Name Ltd", displayName: "Unit 17", capacityPerDay: { stitch: 100 } } as never });
    await prisma.outbox.deleteMany();
    await db.vendor.update({ where: { id: v.id }, data: { area: "Sialkot" } });
    await db.vendor.update({ where: { id: v.id }, data: { capacityPerDay: { stitch: 100 } } });          // same value
    expect(await topics(a.org.id)).toEqual([]);
    await db.vendor.update({ where: { id: v.id }, data: { capacityPerDay: { stitch: 60 } } });
    const ev = await topics(a.org.id);
    expect(ev).toEqual([{ topic: "vendor.capacity_changed", aggregateId: v.id, payload: { vendorId: v.id } }]);
    expect(JSON.stringify(ev)).not.toMatch(/Real Legal|Unit 17/);
  });
  it("order.quantity_changed is written with the change, and a rolled-back change leaves nothing", async () => {
    const a = await seedOrg(prisma, "A"), { o, line } = await order(a.org.id, a.customer.id);
    const db = tenantClient(prisma, a.org.id);
    await prisma.outbox.deleteMany();
    await db.orderLine.update({ where: { id: line.id }, data: { description: "Ball, size 5" } });
    expect(await topics(a.org.id)).toEqual([]);
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${a.org.id}, true)`;
      await tx.orderLine.update({ where: { id: line.id }, data: { quantity: 900 } });
      throw new Error("later step failed");
    })).rejects.toThrow("later step failed");
    expect(await topics(a.org.id)).toEqual([]);
    await db.orderLine.update({ where: { id: line.id }, data: { quantity: 800 } });
    expect(await topics(a.org.id)).toEqual([{ topic: "order.quantity_changed", aggregateId: o.id, payload: { orderId: o.id, orderLineId: line.id, previousQuantity: 500, quantity: 800 } }]);
  });
});
