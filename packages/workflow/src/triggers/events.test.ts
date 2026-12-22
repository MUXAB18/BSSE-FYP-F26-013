import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tenantClient, type PrismaClient } from "@exora/db";
import { BUSINESS_EVENTS, projectPayload } from "./events";
import { ingestOutbox } from "./ingest";
import { addOutbox, connect, outboxOf, seedProduction, world, type World } from "./testkit";
import { platformEvents } from "../events";

let prisma: PrismaClient, w: World;
beforeAll(() => { prisma = connect(); });
afterAll(() => prisma.$disconnect());
beforeEach(async () => { w = await world(prisma); });

describe("the event catalog", () => {
  it("lists only events with a real writer, each with a source and an allow-listed payload", () => {
    const topics = BUSINESS_EVENTS.map((e) => e.topic);
    expect(new Set(topics).size).toBe(topics.length);
    for (const e of BUSINESS_EVENTS) { expect(e.source.where.length).toBeGreaterThan(5); expect(e.payload.kind).toBe("object"); }
    // asked for, but nothing in the application can emit them (see docs/TRIGGERS.md)
    for (const absent of ["order.change_requested", "production.delayed", "vendor.deadline_missed", "evidence.submitted", "evidence.verified", "evidence.rejected", "buyer.approval_received", "shipment.created", "shipment.delayed", "payment.milestone_overdue", "invoice.generated", "compliance.document_missing"]) expect(topics).not.toContain(absent);
  });
  it("is the same list the workflow validator checks trigger fields against", () => {
    expect(platformEvents().list()).toEqual(BUSINESS_EVENTS.map((e) => e.topic).sort());
  });
  it("keeps only declared fields and drops nulls", () => {
    expect(projectPayload("delivery.failed", { channel: "email", recipient: "buyer@example.com", vendorName: "Real Legal Name" })).toEqual({ channel: "email" });
    expect(projectPayload("order.created", { orderId: "o", code: "EX-1", status: "draft", customerId: "c", currency: "USD", totalAmountMinor: 0, promisedShipDate: null })).not.toHaveProperty("promisedShipDate");
    expect(projectPayload("nope.nothing", { a: 1 })).toEqual({});
  });
});

describe("events written by the database in the same transaction as the change", () => {
  it("order.created carries ids and codes only", async () => {
    const p = await seedProduction(prisma, w.A, w.customerA, "EX-100");
    const [e] = await outboxOf(prisma, w.A, "order.created");
    expect(e.aggregateId).toBe(p.order.id);
    expect(e.payload).toMatchObject({ orderId: p.order.id, code: "EX-100", status: "draft", customerId: w.customerA, currency: "USD", totalAmountMinor: 0 });
    expect(JSON.stringify(e.payload)).not.toMatch(/Nordball|Real Legal/);
  });

  it("a rolled-back change leaves no event, a committed one leaves exactly one", async () => {
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${w.A}, true)`;
      await tx.order.create({ data: { orgId: w.A, customerId: w.customerA, code: "EX-GONE" } });
      expect(await tx.outbox.count({ where: { orgId: w.A } })).toBe(1);        // visible inside the transaction
      throw new Error("the business operation failed after the insert");
    })).rejects.toThrow("failed after");
    expect(await outboxOf(prisma, w.A)).toHaveLength(0);
    expect(await prisma.order.count({ where: { orgId: w.A } })).toBe(0);
    await tenantClient(prisma, w.A).order.create({ data: { customerId: w.customerA, code: "EX-OK" } as never });
    expect(await outboxOf(prisma, w.A, "order.created")).toHaveLength(1);
  });

  it("order status moves emit updated, and approved / shipped when they apply; other edits emit nothing", async () => {
    const { order } = await seedProduction(prisma, w.A, w.customerA);
    const db = tenantClient(prisma, w.A);
    await prisma.outbox.deleteMany();
    await db.order.update({ where: { id: order.id }, data: { notes: "internal note" } });
    expect(await outboxOf(prisma, w.A)).toHaveLength(0);
    await db.order.update({ where: { id: order.id }, data: { status: "confirmed" } });
    expect((await outboxOf(prisma, w.A)).map((e) => e.topic)).toEqual(["order.updated", "order.approved"]);
    await db.order.update({ where: { id: order.id }, data: { promisedShipDate: new Date("2027-03-01") } });
    await db.order.update({ where: { id: order.id }, data: { status: "shipped" } });
    const topics = (await outboxOf(prisma, w.A)).map((e) => e.topic);
    expect(topics).toEqual(["order.updated", "order.approved", "order.updated", "order.updated", "order.shipped"]);
    const shipped = (await outboxOf(prisma, w.A, "order.shipped"))[0].payload as Record<string, unknown>;
    expect(shipped).toMatchObject({ status: "shipped", previousStatus: "confirmed", changed: ["status"] });
    expect(JSON.stringify(shipped)).not.toContain("internal note");
  });

  it("production and progress events: started, stage completed, vendor assigned, progress recorded", async () => {
    const p = await seedProduction(prisma, w.A, w.customerA);
    const db = tenantClient(prisma, w.A);
    await prisma.outbox.deleteMany();
    await db.lot.update({ where: { id: p.lot.id }, data: { status: "in_progress" } });
    await db.lotStage.update({ where: { id: p.lotStage.id }, data: { vendorId: p.vendor.id, assigneeType: "vendor" } });
    await db.progressEvent.create({ data: { lotStageId: p.lotStage.id, kind: "progress", qty: 40, idempotencyKey: "k1", occurredAt: new Date(), photoFileIds: ["f1"] } as never });
    await db.lotStage.update({ where: { id: p.lotStage.id }, data: { status: "done", qtyDone: 480, qtyRejected: 20, completedAt: new Date() } });
    const evs = await outboxOf(prisma, w.A);
    expect(evs.map((e) => e.topic)).toEqual(["production.started", "vendor.assigned", "progress.recorded", "production.stage_completed"]);
    expect(evs[0].payload).toMatchObject({ lotId: p.lot.id, orderId: p.order.id, quantity: 500 });
    expect(evs[1].payload).toEqual({ lotStageId: p.lotStage.id, lotId: p.lot.id, vendorId: p.vendor.id });
    expect(evs[2].payload).toMatchObject({ kind: "progress", qty: 40, hasPhotos: true, lotId: p.lot.id });
    expect(evs[3].payload).toMatchObject({ stageCode: "stitch", orderId: p.order.id, qtyDone: 480, qtyRejected: 20 });
    const all = JSON.stringify(evs.map((e) => e.payload));
    expect(all).not.toMatch(/Real Legal|Workshop 7|actor|device|photo/);            // no vendor names, worker data or file ids
  });

  it("events are created by the database whichever way the row is written", async () => {
    await prisma.order.create({ data: { orgId: w.A, customerId: w.customerA, code: "EX-RAW" } });          // plain client, no tenant wrapper
    await prisma.$executeRaw`INSERT INTO orders (id, org_id, customer_id, code, updated_at) VALUES (gen_random_uuid(), ${w.A}::uuid, ${w.customerA}::uuid, 'EX-SQL', now())`;
    expect(await outboxOf(prisma, w.A, "order.created")).toHaveLength(2);
  });
});

describe("copying the outbox into events", () => {
  it("copies business events once, ignores internal topics, and projects the payload", async () => {
    await addOutbox(prisma, w.A, "report.approved", "r1", { reportId: "r1", deliveryId: "d1", secretNote: "x" });
    await addOutbox(prisma, w.A, "connection.check", "c1", { connectionId: "c1" });
    await addOutbox(prisma, w.A, "delivery.failed", "d1", { channel: "email", recipient: "buyer@example.com" });
    const r = await ingestOutbox(prisma);
    expect(r).toEqual({ seen: 3, ingested: 2, skipped: 1 });
    const evs = await prisma.automationEvent.findMany({ where: { orgId: w.A }, orderBy: { receivedAt: "asc" } });
    expect(evs.map((e) => [e.eventType, e.sourceEntity, e.sourceEntityId, e.status])).toEqual([["report.approved", "report", "r1", "RECEIVED"], ["delivery.failed", "report_delivery", "d1", "RECEIVED"]]);
    expect(evs[0].payload).toEqual({ reportId: "r1" });
    expect(evs[1].payload).toEqual({ channel: "email" });
    expect(evs[0].correlationId).toBe("r1");
    expect(await ingestOutbox(prisma)).toEqual({ seen: 0, ingested: 0, skipped: 0 });
    expect(await prisma.automationEvent.count()).toBe(2);
    expect((await prisma.outbox.findMany()).every((o) => o.ingestedAt)).toBe(true);
  });

  it("stays correct with several ingesters at once: one event per fact", async () => {
    for (let i = 0; i < 40; i++) await addOutbox(prisma, i % 2 ? w.A : w.B, "report.approved", `r${i}`, { reportId: `r${i}` });
    const runs = await Promise.all([1, 2, 3, 4].map(() => ingestOutbox(prisma, { batch: 7 })));
    for (let i = 0; i < 6; i++) await ingestOutbox(prisma, { batch: 7 });
    expect(await prisma.automationEvent.count()).toBe(40);
    expect(runs.reduce((n, r) => n + r.ingested, 0)).toBeLessThanOrEqual(40);
    expect((await prisma.automationEvent.groupBy({ by: ["dedupeKey"], _count: true })).every((g) => g._count === 1)).toBe(true);
  });

  it("the same fact arriving twice becomes one event (unique dedupe key), and an event's content cannot be changed", async () => {
    const o = await addOutbox(prisma, w.A, "report.approved", "r1", { reportId: "r1" });
    await ingestOutbox(prisma);
    await prisma.$executeRaw`UPDATE outbox SET ingested_at = NULL WHERE id = ${o.id}`;       // pretend the mark was lost
    await ingestOutbox(prisma);
    expect(await prisma.automationEvent.count()).toBe(1);
    const ev = await prisma.automationEvent.findFirstOrThrow();
    await expect(prisma.automationEvent.update({ where: { id: ev.id }, data: { payload: { reportId: "forged" } } })).rejects.toThrow(/never changes/);
    await expect(prisma.automationEvent.update({ where: { id: ev.id }, data: { targetTriggerId: crypto.randomUUID() } })).rejects.toThrow(/never changes/);
  });

  it("one unstorable row does not block the rows behind it", async () => {
    await prisma.$executeRaw`INSERT INTO outbox (org_id, topic, aggregate_id, payload) VALUES (gen_random_uuid(), 'report.approved', 'ghost', '{"reportId":"x"}')`;   // a company that does not exist
    await addOutbox(prisma, w.A, "report.approved", "r1", { reportId: "r1" });
    const r = await ingestOutbox(prisma);
    expect(r).toMatchObject({ seen: 2, ingested: 1, skipped: 1 });
    expect((await prisma.automationEvent.findMany()).map((e) => e.sourceEntityId)).toEqual(["r1"]);
  });
});

describe("row-level security and history", () => {
  async function asApp<T>(orgId: string | null, system: string | null, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<T>) {
    await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
    await prisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test`);
    return prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE exora_app_test`);
      if (orgId) await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      if (system) await tx.$executeRaw`SELECT set_config('app.system', ${system}, true)`;
      return fn(tx);
    });
  }
  it("an ordinary session sees only its own company's events; only the dispatcher purpose sees across companies", async () => {
    await addOutbox(prisma, w.A, "report.approved", "ra", { reportId: "ra" }); await addOutbox(prisma, w.B, "report.approved", "rb", { reportId: "rb" });
    await ingestOutbox(prisma);
    expect(await asApp(null, null, (tx) => tx.automationEvent.count())).toBe(0);
    expect(await asApp(w.A, null, (tx) => tx.automationEvent.count())).toBe(1);
    expect(await asApp(null, "event-dispatch", (tx) => tx.automationEvent.count())).toBe(2);
    expect(await asApp(null, "something-else", (tx) => tx.automationEvent.count())).toBe(0);
  });
  it("the webhook lookup can read webhook triggers and nothing else", async () => {
    expect(await asApp(null, "webhook-lookup", (tx) => tx.automationTrigger.count())).toBe(0);
    expect(await asApp(null, "webhook-lookup", (tx) => tx.automationEvent.count())).toBe(0);
  });
});
