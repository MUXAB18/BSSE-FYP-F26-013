import { randomUUID } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { BUILTIN_TEMPLATES, loadRegistries, WorkflowVersioning } from "@exora/workflow";
import { PrismaStore } from "@exora/workflow/prisma";
import { DbPermissions, ExecutionEngine, WorkflowWorker } from "@exora/workflow/runtime";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApprovalsService } from "../src/approvals.service";
import { createBusinessPorts } from "../src/business/ports";
import { DeliveryPromiseService } from "../src/delivery-promise.service";
import { api, reset, startRig, stopRig, type Rig, type Who as Person } from "./helpers";

/**
 * Chunk 15: the Delivery Promise Engine inside the product. Real database, real services, real engine and worker: the prediction is the
 * engine's own simulation, never faked. Nothing here asserts an exact date (the simulation is random inside); it asserts the direction a
 * change must move the answer, what is stored, what staff are asked, and what a buyer can and cannot receive.
 */
let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, svc: DeliveryPromiseService, approvals: ApprovalsService;
const NOW = new Date("2027-03-10T09:00:00Z");           // a Wednesday
const DAY = "2027-03-10";
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); svc = rig.app.get(DeliveryPromiseService); approvals = rig.app.get(ApprovalsService); });
afterAll(() => stopRig(rig));
beforeEach(() => { svc.now = () => NOW; return reset(rig); });

const who = (p: Person, role: "owner" | "manager" | "supervisor") => ({ orgId: p.orgId, userId: p.userId, role });
const as = (p: Person) => ({ token: p.token, org: p.orgId });
type Db = ReturnType<typeof tenantClient>;

interface Shape { code: string; qty?: number; promised?: string | null; requested?: string | null; vendors?: Partial<Record<"cut" | "stitch" | "pack", string | null>>; progress?: Partial<Record<"cut" | "stitch" | "pack", number>>; status?: string; stages?: boolean }
/** An order of one line and one lot, with cut (800/day), stitch (400/day) and pack (700/day) planned rates. */
async function makeOrder(db: Db, customerId: string, s: Shape) {
  const qty = s.qty ?? 2000;
  const order = await db.order.create({ data: { customerId, code: s.code, currency: "EUR", totalAmountMinor: 4_700_000n, status: s.status ?? "in_production",
    promisedShipDate: s.promised === null ? null : new Date(s.promised ?? "2027-05-14"), requestedShipDate: s.requested ? new Date(s.requested) : null } as never });
  const line = await db.orderLine.create({ data: { orderId: order.id, description: "Football", quantity: qty, unitPriceMinor: 100n } as never });
  const lotStages: { id: string; code: string }[] = [];
  if (s.stages !== false) {
    const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: qty, qrToken: `qr-${randomUUID()}`, status: "in_progress" } as never });
    for (const [i, [code, type, rate]] of ([["cut", "process", 800], ["stitch", "process", 400], ["pack", "packing", 700]] as const).entries()) {
      const st = await db.orderStage.create({ data: { orderLineId: line.id, seq: i + 1, code, nameEn: code, type, plannedRatePerDay: rate } as never });
      const done = s.progress?.[code] ?? 0, vendorId = s.vendors?.[code] ?? null;
      const ls = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: st.id, status: done >= qty ? "done" : done > 0 ? "in_progress" : "pending", qtyIn: qty, qtyDone: done,
        startedAt: done > 0 ? new Date("2027-03-08T08:00:00Z") : null, completedAt: done >= qty ? new Date("2027-03-09T08:00:00Z") : null, ...(vendorId ? { assigneeType: "vendor", vendorId } : {}) } as never });
      lotStages.push({ id: ls.id, code });
    }
  }
  return { order, line, lotStages };
}

async function world() {
  const tag = randomUUID().slice(0, 5);
  const owner = await A.signup("Musab", `owner-${tag}@example.test`);
  const mgr = await A.addMember(owner, "manager", `Mgr${tag}`), sup = await A.addMember(owner, "supervisor", `Sup${tag}`);
  const db = tenantClient(prisma, owner.orgId);
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH", email: "buyer@nordball.test", phoneE164: "+4915112345678" } as never });
  const star = await db.vendor.create({ data: { legalName: "Star Stitching Private Limited", displayName: "Star Stitching", contactPhone: "+923001234567", status: "active", capabilities: ["stitch", "pack"],
    capacityPerDay: { stitch: 400, pack: 700 }, workshopKey: "sialkot-unit-17" } as never });
  const bright = await db.vendor.create({ data: { legalName: "Bright Cutting Works", displayName: "Bright Cutting", contactPhone: "+923009876543", status: "active", capabilities: ["cut"],
    capacityPerDay: { cut: 800 }, workshopKey: "sialkot-unit-04" } as never });
  const vendors = { cut: bright.id, stitch: star.id, pack: star.id };
  return { tag, owner, mgr, sup, db, customer, star, bright, vendors };
}
type W = Awaited<ReturnType<typeof world>>;
const predict = (w: W, orderId: string, o: Parameters<DeliveryPromiseService["predict"]>[2] = {}) => svc.predict(who(w.owner, "owner"), orderId, o);
const approvalsOf = (w: W) => prisma.approvalRequest.findMany({ where: { orgId: w.owner.orgId } });
const reportsOf = (w: W) => prisma.report.findMany({ where: { orgId: w.owner.orgId } });
const deliveriesOf = (w: W) => prisma.reportDelivery.findMany({ where: { orgId: w.owner.orgId } });
/** A review is needed when the promised date is out of reach. */
async function lateOrder(w: W, code = "EX-LATE") {
  const o = await makeOrder(w.db, w.customer.id, { code, promised: "2027-03-16", vendors: w.vendors });
  const p = await predict(w, o.order.id);
  expect(p.status).toBe("ok"); expect(p.reviewNeeded).toBe(true);
  return { ...o, p };
}
const decide = (w: W, id: string, outcome: "approved" | "rejected", by: "mgr" | "owner" = "mgr") => approvals.decide(who(w[by], by === "mgr" ? "manager" : "owner"), id, outcome, outcome === "rejected" ? "no" : "ok");

// ============================================================================================================== storing the answer
describe("a prediction is stored with what it rests on", () => {
  it("keeps the model version, the time, the inputs, the assumptions and the comparison with the promise", async () => {
    const w = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-1", vendors: w.vendors, progress: { cut: 1200 } });
    const p = await predict(w, order.id, { trigger: "stage_completed" });
    expect(p).toMatchObject({ status: "ok", trigger: "stage_completed", orderCode: "EX-1", asOf: DAY, modelVersion: expect.stringMatching(/^exora-dpe\//) });
    expect(p.predictedAt).toBe(NOW.toISOString());
    const row = await prisma.deliveryPrediction.findFirstOrThrow({ where: { id: p.id } });
    expect(row.requestHash).toMatch(/^[0-9a-f]{64}$/);
    const input = row.input as { scope: { lines: { stages: { code: string; completedQty: number }[] }[] }; workshops: unknown[] }, result = row.result as { provenance: { coverage: { stages: number } }; assumptions: { code: string }[]; distribution: { curve: unknown[] } };
    expect(input.scope.lines[0]!.stages.find((s) => s.code === "cut")!.completedQty).toBe(1200);        // stage progress is an input
    expect(input.workshops.length).toBeGreaterThanOrEqual(2);                                              // vendor capacity is an input
    expect(result.provenance.coverage.stages).toBe(3); expect(result.assumptions.length).toBeGreaterThan(0); expect(result.distribution.curve.length).toBeGreaterThan(2);
    expect(p.assessment).toMatchObject({ commitment: { promisedShipDate: "2027-05-14" } });               // compared with the existing commitment
    expect(typeof p.probabilityOnTime).toBe("number"); expect(["on_track", "at_risk", "late"]).toContain(p.risk);
  });

  it("returns the same prediction for the same key and stores one row; listing and reading it are tenant-scoped", async () => {
    const w = await world(), other = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-2", vendors: w.vendors });
    const a = await predict(w, order.id, { idempotencyKey: "run-1:recalc" }), b = await predict(w, order.id, { idempotencyKey: "run-1:recalc" });
    expect(b.id).toBe(a.id);
    expect(await prisma.deliveryPrediction.count({ where: { orgId: w.owner.orgId } })).toBe(1);
    const list = await A.call("GET", `/v1/orders/${order.id}/delivery-predictions`, as(w.owner));
    expect(list.statusCode).toBe(200); expect(list.json().items).toHaveLength(1);
    expect((await A.call("GET", `/v1/delivery-predictions/${a.id}`, as(w.owner))).json()).toMatchObject({ id: a.id, orderCode: "EX-2" });
    // another company can neither read it nor see the order
    expect((await A.call("GET", `/v1/delivery-predictions/${a.id}`, as(other.owner))).statusCode).toBe(404);
    expect((await A.call("GET", `/v1/orders/${order.id}/delivery-predictions`, as(other.owner))).json().items).toEqual([]);
    expect((await A.call("POST", `/v1/orders/${order.id}/delivery-predictions`, { ...as(other.owner), body: {} })).statusCode).toBe(404);
  });

  it("a stored prediction can never be changed or removed (a correction is a new prediction)", async () => {
    const w = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-3", vendors: w.vendors });
    const p = await predict(w, order.id);
    await expect(prisma.$executeRaw`UPDATE delivery_predictions SET risk = 'on_track' WHERE id = ${p.id}::uuid`).rejects.toThrow(/append-only/i);
    await expect(prisma.$executeRaw`DELETE FROM delivery_predictions WHERE id = ${p.id}::uuid`).rejects.toThrow(/append-only/i);
  });

  it("needs permission to read orders and vendors: a worker cannot ask, and the call is refused before anything is computed", async () => {
    const w = await world(), worker = await A.addMember(w.owner, "worker", `Wrk${w.tag}`);
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-4", vendors: w.vendors });
    const r = await A.call("POST", `/v1/orders/${order.id}/delivery-predictions`, { ...as(worker), body: {} });
    expect(r.statusCode).toBe(403);
    expect(await prisma.deliveryPrediction.count()).toBe(0);
  });
});

// ================================================================================================================ late production
describe("late production", () => {
  it("a promised date the work cannot reach is late, needs review, and says why; a comfortable date does not", async () => {
    const w = await world();
    const tight = await makeOrder(w.db, w.customer.id, { code: "EX-TIGHT", promised: "2027-03-16", vendors: w.vendors });
    const easy = await makeOrder(w.db, w.customer.id, { code: "EX-EASY", promised: "2027-06-30", vendors: w.vendors });
    const a = await predict(w, tight.order.id), b = await predict(w, easy.order.id);
    expect(a.risk).toBe("late"); expect(a.reviewNeeded).toBe(true); expect(a.probabilityOnTime!).toBeLessThan(0.5);
    expect(a.assessment!.review.reasons.map((r) => r.code)).toContain("promise_unlikely");
    expect(b.risk).toBe("on_track"); expect(b.reviewNeeded).toBe(false); expect(b.probabilityOnTime!).toBeGreaterThan(0.85);
    expect(a.expectedDate! > "2027-03-16").toBe(true); expect(a.confidentDate! >= a.expectedDate!).toBe(true);
  });

  it("finished stages count: the same order is predicted earlier after cutting is done", async () => {
    const w = await world();
    const fresh = await makeOrder(w.db, w.customer.id, { code: "EX-F", vendors: w.vendors, promised: "2027-05-14" });
    const cut = await makeOrder(w.db, w.customer.id, { code: "EX-C", vendors: w.vendors, promised: "2027-05-14", progress: { cut: 2000, stitch: 1200 } });
    const a = await predict(w, fresh.order.id), b = await predict(w, cut.order.id);
    expect(b.expectedDate! < a.expectedDate!).toBe(true);
  });

  it("a nearly finished order is on track even with a near date, and a shipped order has nothing left to predict", async () => {
    const w = await world();
    const done = await makeOrder(w.db, w.customer.id, { code: "EX-D", vendors: w.vendors, promised: "2027-03-18", progress: { cut: 2000, stitch: 2000, pack: 1800 } });
    expect((await predict(w, done.order.id)).risk).toBe("on_track");
    const shipped = await makeOrder(w.db, w.customer.id, { code: "EX-S", vendors: w.vendors, status: "shipped" });
    const p = await predict(w, shipped.order.id);
    expect(p).toMatchObject({ status: "failed", failureKind: "invalid_input", reviewNeeded: false });
  });
});

// ===================================================================================================== vendor load, capacity, quantity
describe("vendor workload, capacity and quantity changes move the answer the right way", () => {
  it("another open order of the company waiting at the same vendor pushes the date out, and is listed as an input", async () => {
    const w = await world();
    const mine = await makeOrder(w.db, w.customer.id, { code: "EX-MINE", vendors: w.vendors, promised: "2027-06-30" });
    const alone = await predict(w, mine.order.id);
    await makeOrder(w.db, w.customer.id, { code: "EX-BIG", qty: 6000, vendors: w.vendors, promised: "2027-06-30" });
    const crowded = await predict(w, mine.order.id);
    expect(crowded.expectedDate! > alone.expectedDate!).toBe(true);
    const input = (await prisma.deliveryPrediction.findFirstOrThrow({ where: { id: crowded.id } })).input as { workload: { own: unknown[] } };
    expect(input.workload.own.length).toBe(1);
  });

  it("a capacity cut at the stitching vendor makes every order there later, and finds exactly those orders", async () => {
    const w = await world();
    const a = await makeOrder(w.db, w.customer.id, { code: "EX-A", vendors: w.vendors }), b = await makeOrder(w.db, w.customer.id, { code: "EX-B", vendors: w.vendors });
    const elsewhere = await w.db.vendor.create({ data: { legalName: "Else", displayName: "Else", status: "active", capabilities: ["cut"], capacityPerDay: { cut: 800, stitch: 400, pack: 700 } } as never });
    const c = await makeOrder(w.db, w.customer.id, { code: "EX-C", vendors: { cut: elsewhere.id, stitch: elsewhere.id, pack: elsewhere.id } });
    const before = await predict(w, a.order.id);
    await prisma.vendor.update({ where: { id: w.star.id }, data: { capacityPerDay: { stitch: 150, pack: 700 } } });
    const after = await predict(w, a.order.id, { trigger: "vendor_capacity_changed" });
    expect(after.expectedDate! > before.expectedDate!).toBe(true);
    const hit = await svc.affected(w.owner.orgId, { reason: "vendor_capacity_changed", vendorId: w.star.id });
    expect(hit.items.map((i) => i.orderCode).sort()).toEqual(["EX-A", "EX-B"]);
    expect(hit.items.map((i) => i.orderCode)).not.toContain(c.order.code);
    // the batch call predicts both and stores both, and says which need a person
    const r = await svc.recalculate(who(w.owner, "owner"), { reason: "vendor_capacity_changed", vendorId: w.star.id });
    expect(r).toMatchObject({ count: 2, failed: 0, truncated: false });
    expect(r.items.map((i) => i.orderCode).sort()).toEqual(["EX-A", "EX-B"]);
    expect(await prisma.deliveryPrediction.count({ where: { orgId: w.owner.orgId, trigger: "vendor_capacity_changed" } })).toBeGreaterThanOrEqual(3);
    // a vendor change with no vendor named is refused, not guessed
    await expect(svc.affected(w.owner.orgId, { reason: "vendor_capacity_changed" })).rejects.toThrow(/vendor/i);
  });

  it("a quantity increase makes the order later, and the change is recorded as a business event", async () => {
    const w = await world();
    const { order, line } = await makeOrder(w.db, w.customer.id, { code: "EX-Q", vendors: w.vendors, promised: "2027-06-30" });
    const before = await predict(w, order.id);
    await prisma.orderLine.update({ where: { id: line.id }, data: { quantity: 6000 } });
    const after = await predict(w, order.id, { trigger: "order_quantity_changed" });
    expect(after.expectedDate! > before.expectedDate!).toBe(true);
    const ev = await prisma.outbox.findMany({ where: { orgId: w.owner.orgId, topic: "order.quantity_changed" } });
    expect(ev).toHaveLength(1); expect(ev[0]!.payload).toMatchObject({ orderId: order.id, orderLineId: line.id, previousQuantity: 2000, quantity: 6000 });
    const cap = await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "vendor.capacity_changed" } });
    await prisma.vendor.update({ where: { id: w.star.id }, data: { capacityPerDay: { stitch: 399, pack: 700 } } });
    expect(await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "vendor.capacity_changed" } })).toBe(cap + 1);
  });

  it("a stage that finishes, a new vendor assignment and a rule's delay alert each find the order they belong to", async () => {
    const w = await world();
    const a = await makeOrder(w.db, w.customer.id, { code: "EX-A", vendors: w.vendors });
    const stitch = a.lotStages.find((s) => s.code === "stitch")!;
    expect((await svc.affected(w.owner.orgId, { reason: "stage_completed", lotStageId: stitch.id })).items.map((i) => i.orderCode)).toEqual(["EX-A"]);
    expect((await svc.affected(w.owner.orgId, { reason: "vendor_assigned", lotStageId: stitch.id })).items.map((i) => i.orderCode)).toEqual(["EX-A"]);
    expect((await svc.affected(w.owner.orgId, { reason: "production_delay_detected", orderId: a.order.id })).items.map((i) => i.orderCode)).toEqual(["EX-A"]);
    expect((await svc.affected(w.owner.orgId, { reason: "buyer_delivery_change", orderId: a.order.id })).count).toBe(1);
    // a shipped order has no delivery left to promise
    await prisma.order.update({ where: { id: a.order.id }, data: { status: "shipped" } });
    expect((await svc.affected(w.owner.orgId, { reason: "production_delay_detected", orderId: a.order.id })).count).toBe(0);
    await expect(svc.affected(w.owner.orgId, { reason: "stage_completed" })).rejects.toThrow(/Say which/);
  });

  it("the buyer asking for an earlier date than the engine expects is a reason to ask staff, only when the buyer changed it", async () => {
    const w = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-BR", vendors: w.vendors, promised: "2027-06-30", requested: "2027-03-20" });
    const asked = await predict(w, order.id, { trigger: "buyer_delivery_change" });
    expect(asked.assessment!.review.reasons.map((r) => r.code)).toContain("buyer_asked_earlier");
    expect(asked.reviewNeeded).toBe(true);
    const routine = await predict(w, order.id, { trigger: "stage_completed" });
    expect(routine.assessment!.review.reasons.map((r) => r.code)).not.toContain("buyer_asked_earlier");
  });
});

// ============================================================================================================ missing and failed data
describe("missing data is said, not invented; failed predictions are stored and never reviewed", () => {
  it("uses the order template's planned rate when a vendor has no capacity recorded, and says so", async () => {
    const w = await world();
    const bare = await w.db.vendor.create({ data: { legalName: "Bare Works", displayName: "Bare", status: "active", capabilities: [], capacityPerDay: {} } as never });
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-NOCAP", vendors: { cut: bare.id, stitch: bare.id, pack: bare.id } });
    const p = await predict(w, order.id);
    expect(p.status).toBe("ok");
    const input = (await prisma.deliveryPrediction.findFirstOrThrow({ where: { id: p.id } })).input as { notes: { code: string }[] };
    expect(input.notes.map((n) => n.code)).toContain("capacity_from_template");
    expect((p.result as { assumptions: { code: string }[] }).assumptions.map((a) => a.code)).toContain("speed_unmeasured");
  });

  it("an order with no production stages cannot be predicted: the failure is stored with a reason and no review can be asked", async () => {
    const w = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-NOSTAGES", stages: false });
    const p = await predict(w, order.id);
    expect(p).toMatchObject({ status: "failed", failureKind: "insufficient_data", reviewNeeded: false, expectedDate: null });
    expect((p.result as { failure: { message: string } }).failure.message).toMatch(/no production stages/);
    expect(await prisma.deliveryPrediction.count({ where: { orgId: w.owner.orgId, status: "failed" } })).toBe(1);
    await expect(svc.requestReview(who(w.owner, "owner"), p.id)).rejects.toThrow(/failed/);
    expect(await approvalsOf(w)).toHaveLength(0);
    const batch = await svc.recalculate(who(w.owner, "owner"), { reason: "production_delay_detected", orderId: order.id });
    expect(batch).toMatchObject({ count: 1, failed: 1, reviewCount: 0, reviewPredictionIds: [] });
    expect(batch.items[0]).toMatchObject({ status: "failed", failureKind: "insufficient_data" });
  });

  it("a stage nobody is assigned to and no rate for is a failure the answer explains, not a guess", async () => {
    const w = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-NORATE" });
    await prisma.orderStage.updateMany({ where: { orgId: w.owner.orgId, code: "stitch" }, data: { plannedRatePerDay: null } });
    const p = await predict(w, order.id);
    expect(p.status).toBe("failed");
    expect(["insufficient_data", "invalid_input", "engine_error"]).toContain(p.failureKind);
    expect(p.expectedDate).toBeNull();
  });

  it("thin history is said in the warnings and never raised to certainty", async () => {
    const w = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-THIN", vendors: w.vendors, promised: "2027-06-30" });
    const p = await predict(w, order.id);
    expect(p.assessment!.warnings.map((x) => x.code)).toContain("thin_data");
    expect(p.confidentDate! > p.expectedDate!).toBe(true);
  });
});

// =============================================================================================================== staff review
describe("staff are asked, with the buyer message drafted and held", () => {
  it("opens one approval for the order with the draft attached, and nothing reaches the buyer", async () => {
    const w = await world(), { order, p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id, { sourceRef: "test" });
    expect(r).toMatchObject({ alreadyOpen: false, status: "pending" }); expect(r.reportId).toBeTruthy();
    const [ap] = await approvalsOf(w);
    expect(ap).toMatchObject({ kind: "delivery_date_change", entityType: "order", entityId: order.id, status: "pending", assigneeRole: "manager" });
    expect(ap!.payload).toMatchObject({ predictionId: p.id, reportId: r.reportId, risk: "late" });
    const [rep] = await reportsOf(w);
    expect(rep).toMatchObject({ id: r.reportId, kind: "delay", status: "pending_approval", trigger: `delivery-promise:${p.id}`, customerId: w.customer.id });
    expect(await deliveriesOf(w)).toHaveLength(0);                                                                   // nothing queued
    expect(await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "report.approved" } })).toBe(0);
    expect(await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "approval.requested" } })).toBe(1);
  });

  it("asking again finds the open approval; a repeat prediction that changes nothing is held back; a materially worse one joins the open approval instead of piling up requests", async () => {
    const w = await world(), { order, p } = await lateOrder(w);
    const a = await svc.requestReview(who(w.owner, "owner"), p.id);
    const again = await svc.requestReview(who(w.owner, "owner"), p.id);
    expect(again).toMatchObject({ approvalId: a.approvalId, alreadyOpen: true });
    // the same inputs again: nothing material changed, so nobody is asked a second time (the debounce is the engine's, in the assessment)
    const same = await predict(w, order.id);
    expect(same.reviewNeeded).toBe(false); expect(same.assessment!.review.heldBack).toMatch(/Nothing material/);
    await expect(svc.requestReview(who(w.owner, "owner"), same.id)).rejects.toMatchObject({ status: 409 });
    // the world gets worse: the new prediction needs a look, and it is attached to the approval already open for this order
    await prisma.vendor.update({ where: { id: w.star.id }, data: { capacityPerDay: { stitch: 100, pack: 700 } } });
    const worse = await predict(w, order.id, { trigger: "vendor_capacity_changed" });
    expect(worse.reviewNeeded).toBe(true); expect(worse.assessment!.review.reasons.map((r) => r.code)).toContain("expected_date_moved");
    expect(await svc.requestReview(who(w.owner, "owner"), worse.id)).toMatchObject({ approvalId: a.approvalId, alreadyOpen: true });
    expect(await approvalsOf(w)).toHaveLength(1);
    expect(await reportsOf(w)).toHaveLength(1);
  });

  it("refuses a review when the prediction says none is needed, and when the person may not ask", async () => {
    const w = await world();
    const easy = await makeOrder(w.db, w.customer.id, { code: "EX-OK", vendors: w.vendors, promised: "2027-06-30" });
    const p = await predict(w, easy.order.id);
    expect(p.reviewNeeded).toBe(false);
    await expect(svc.requestReview(who(w.owner, "owner"), p.id)).rejects.toThrow();
    const late = await lateOrder(w);
    const buyer = await A.addMember(w.owner, "buyer_viewer", `Buyer${w.tag}`);
    expect((await A.call("POST", "/v1/delivery-predictions/review", { ...as(buyer), body: { predictionId: late.p.id } })).statusCode).toBe(403);
    expect(await approvalsOf(w)).toHaveLength(0);
  });

  it("the buyer's draft is worded from placeholders and the validated facts: no numbers typed in, no vendor, no capacity, no probability", async () => {
    const w = await world(), { p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id);
    const rep = await prisma.report.findFirstOrThrow({ where: { id: r.reportId! } });
    expect(rep.template).toMatch(/\{\{orderCode\}\}/); expect(rep.template).toMatch(/\{\{expectedDate\}\}/); expect(rep.template).not.toMatch(/\d/);
    const facts = rep.facts as Record<string, string>;
    expect(Object.keys(facts).sort()).toEqual(["confidentDate", "expectedDate", "orderCode", "promisedDate"].filter((k) => k in facts).sort());
    const blob = JSON.stringify(rep);
    for (const secret of ["Star Stitching", "Bright Cutting", "Private Limited", "Cutting Works", "+92300", "capacity", "probab", "stitch", "sialkot-unit"]) expect(blob.toLowerCase(), secret).not.toContain(secret.toLowerCase());
  });
});

// ======================================================================================================== the buyer update gate
describe("the buyer update is released only after the right approval", () => {
  it("sends nothing while the approval is pending, rejected, sent back, cancelled or expired", async () => {
    const w = await world();
    const states: string[] = [];
    for (const [i, how] of (["pending", "rejected", "changes_requested", "cancelled"] as const).entries()) {
      const { p } = await lateOrder(w, `EX-G${i}`);
      const r = await svc.requestReview(who(w.owner, "owner"), p.id);
      if (how === "rejected") await decide(w, r.approvalId, "rejected");
      if (how === "changes_requested") await approvals.decide(who(w.mgr, "manager"), r.approvalId, "changes_requested", "please check the date");
      if (how === "cancelled") await approvals.cancel(who(w.owner, "owner"), r.approvalId, "no longer needed");
      await expect(svc.publishUpdate(who(w.owner, "owner"), r.approvalId), how).rejects.toMatchObject({ status: 409 });
      states.push(how);
    }
    const old = await lateOrder(w, "EX-G-OLD"), r = await svc.requestReview(who(w.owner, "owner"), old.p.id);
    await prisma.approvalRequest.update({ where: { id: r.approvalId }, data: { status: "expired", decidedAt: new Date() } });
    await expect(svc.publishUpdate(who(w.owner, "owner"), r.approvalId)).rejects.toMatchObject({ status: 409 });
    expect(states).toHaveLength(4);
    expect(await deliveriesOf(w)).toHaveLength(0);
    expect((await reportsOf(w)).every((x) => x.status === "pending_approval")).toBe(true);
    expect(await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "report.approved" } })).toBe(0);
  });

  it("after a manager approves, releases the drafted message through the buyer's own channels, once", async () => {
    const w = await world(), { p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id);
    await decide(w, r.approvalId, "approved");
    const sent = await svc.publishUpdate(who(w.owner, "owner"), r.approvalId);
    expect(sent).toMatchObject({ published: true, replay: false, reportId: r.reportId });
    expect((await reportsOf(w))[0]).toMatchObject({ status: "approved" });
    const rows = await deliveriesOf(w);
    expect(rows.length).toBeGreaterThan(0); expect(rows.every((d) => d.status === "queued")).toBe(true);
    expect(await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "report.approved" } })).toBe(1);
    // the words the buyer receives: the order and the dates; never a vendor, a phone, a capacity or a chance
    for (const d of rows) {
      expect(d.text).toContain("Update on order EX-LATE");
      for (const secret of ["Star Stitching", "Bright Cutting", "Limited", "+92300", "capacity", "%", "probab"]) expect(d.text.toLowerCase(), `${d.channel} ${secret}`).not.toContain(secret.toLowerCase());
    }
    // a second release is a replay, not a second message
    const again = await svc.publishUpdate(who(w.owner, "owner"), r.approvalId);
    expect(again).toMatchObject({ published: true, replay: true });
    expect(await deliveriesOf(w)).toHaveLength(rows.length);
    expect(await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "report.approved" } })).toBe(1);
  });

  it("refuses a person who may not approve buyer messages, and an approver who has since lost that right", async () => {
    const w = await world(), { p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id);
    await decide(w, r.approvalId, "approved");
    await expect(svc.publishUpdate(who(w.sup, "supervisor"), r.approvalId)).rejects.toMatchObject({ status: 403 });
    expect((await A.call("POST", "/v1/delivery-predictions/publish", { ...as(w.sup), body: { approvalId: r.approvalId } })).statusCode).toBe(403);
    await prisma.membership.updateMany({ where: { userId: w.mgr.userId, orgId: w.owner.orgId }, data: { role: "supervisor" } });     // the approver is demoted before the release
    await expect(svc.publishUpdate(who(w.owner, "owner"), r.approvalId)).rejects.toMatchObject({ status: 403 });
    expect(await deliveriesOf(w)).toHaveLength(0);
    expect((await reportsOf(w))[0]!.status).toBe("pending_approval");
  });

  it("refuses when a newer prediction has changed the outlook since the approval, and sends nothing", async () => {
    const w = await world(), { order, p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id);
    await decide(w, r.approvalId, "approved");
    await prisma.vendor.update({ where: { id: w.star.id }, data: { capacityPerDay: { stitch: 100, pack: 700 } } });          // the world moved after staff approved
    const newer = await predict(w, order.id, { trigger: "vendor_capacity_changed" });
    expect(newer.expectedDate! > p.expectedDate!).toBe(true);
    await expect(svc.publishUpdate(who(w.owner, "owner"), r.approvalId)).rejects.toMatchObject({ status: 409 });
    expect(await deliveriesOf(w)).toHaveLength(0);
  });

  it("only releases an approval that is about a delivery estimate of this company: another kind, another company, or a made-up id is refused", async () => {
    const w = await world(), other = await world(), { order, p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id);
    await decide(w, r.approvalId, "approved");
    await expect(svc.publishUpdate(who(other.owner, "owner"), r.approvalId)).rejects.toMatchObject({ status: 404 });
    await expect(svc.publishUpdate(who(w.owner, "owner"), randomUUID())).rejects.toMatchObject({ status: 404 });
    const plain = await approvals.create(who(w.owner, "owner"), { kind: "delivery_date_change", entityType: "order", entityId: order.id, action: "x", title: "x", payload: {}, evidence: [], expiresInHours: 24, onExpiry: "expire" } as never).catch(() => null);
    if (plain) { await approvals.decide(who(w.mgr, "manager"), plain.id, "approved", "ok"); await expect(svc.publishUpdate(who(w.owner, "owner"), plain.id)).rejects.toMatchObject({ status: 422 }); }
    expect(await deliveriesOf(w)).toHaveLength(0);
  });
});

// ======================================================================================================================== privacy
describe("shared workshop load never exposes one company to another", () => {
  const publish = (orgId: string, key: string, stage: string, orders: number, pieces: number) =>
    prisma.workshopLoadSnapshot.create({ data: { orgId, workshopKey: key, stageCode: stage, asOf: new Date(`${DAY}T00:00:00Z`), orders, pieces } });

  it("with three other companies queueing at the same workshop the engine gets rounded totals and nothing that names them", async () => {
    const w = await world(), rivals = [await world(), await world(), await world()];
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-SH", vendors: w.vendors, promised: "2027-06-30" });
    const without = await predict(w, order.id);
    for (const [i, x] of rivals.entries()) await publish(x.owner.orgId, "sialkot-unit-17", "stitch", 2, [1237, 2011, 3003][i]!);
    const withLoad = await predict(w, order.id);
    expect(withLoad.expectedDate! > without.expectedDate!).toBe(true);                                        // their queue is felt
    const row = await prisma.deliveryPrediction.findFirstOrThrow({ where: { id: withLoad.id } });
    const input = row.input as { workload: { shared: Record<string, unknown>[]; sharedWithheld: number } };
    expect(input.workload.shared).toHaveLength(1);
    expect(Object.keys(input.workload.shared[0]!).sort()).toEqual(["exporters", "orders", "pieces", "stage", "workshopRef"]);
    expect(input.workload.shared[0]).toMatchObject({ stage: "stitch", orders: 6, exporters: 3 });
    expect((input.workload.shared[0]!.pieces as number) % 50).toBe(0);                                        // rounded: 6251 became a bucket, not the real sum
    expect(input.workload.shared[0]!.pieces).not.toBe(1237 + 2011 + 3003);
    const stored = JSON.stringify([row.input, row.result, row.assessment]);
    for (const x of rivals) { expect(stored).not.toContain(x.owner.orgId); expect(stored).not.toContain(x.owner.email); expect(stored).not.toContain(x.star.id); expect(stored).not.toContain(x.customer.id); }
    expect(stored).not.toContain("sialkot-unit-17");                                                          // even the shared code is not echoed into the answer
  });

  it("with only two other companies the totals are withheld, because two could be read as one company's queue", async () => {
    const w = await world(), a = await world(), b = await world();
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-K2", vendors: w.vendors, promised: "2027-06-30" });
    await publish(a.owner.orgId, "sialkot-unit-17", "stitch", 3, 4000); await publish(b.owner.orgId, "sialkot-unit-17", "stitch", 3, 4000);
    const p = await predict(w, order.id);
    const input = (await prisma.deliveryPrediction.findFirstOrThrow({ where: { id: p.id } })).input as { workload: { shared: unknown[] } };
    expect(input.workload.shared).toEqual([]);
    expect((p.result as { assumptions: { code: string }[] }).assumptions.map((x) => x.code)).not.toContain("shared_load");
  });

  it("an old snapshot, another workshop and a workshop the order does not use contribute nothing", async () => {
    const w = await world(), rivals = [await world(), await world(), await world()];
    const { order } = await makeOrder(w.db, w.customer.id, { code: "EX-OLD", vendors: w.vendors, promised: "2027-06-30" });
    for (const x of rivals) {
      await prisma.workshopLoadSnapshot.create({ data: { orgId: x.owner.orgId, workshopKey: "sialkot-unit-17", stageCode: "stitch", asOf: new Date("2027-02-01T00:00:00Z"), orders: 5, pieces: 9000 } });
      await publish(x.owner.orgId, "sialkot-unit-99", "stitch", 5, 9000);
    }
    const p = await predict(w, order.id);
    expect((await prisma.deliveryPrediction.findFirstOrThrow({ where: { id: p.id } })).input).toMatchObject({ workload: { shared: [] } });
  });

  it("publishing our own queue writes only our company's rows, and a company's own totals are never fed back to it", async () => {
    const w = await world(), a = await world(), b = await world(), c = await world();
    await makeOrder(w.db, w.customer.id, { code: "EX-MY", vendors: w.vendors, promised: "2027-06-30" });
    const mine = await makeOrder(w.db, w.customer.id, { code: "EX-MY2", vendors: w.vendors, promised: "2027-06-30" });
    for (const x of [a, b, c]) await publish(x.owner.orgId, "sialkot-unit-17", "stitch", 1, 500);
    const p = await predict(w, mine.order.id);
    const rows = await prisma.workshopLoadSnapshot.findMany({ where: { orgId: w.owner.orgId } });
    expect(rows.length).toBeGreaterThan(0); expect(rows.every((r) => r.orgId === w.owner.orgId)).toBe(true);
    expect(rows.find((r) => r.stageCode === "stitch" && r.workshopKey === "sialkot-unit-17")).toMatchObject({ orders: 2, pieces: 4000 });
    const input = (await prisma.deliveryPrediction.findFirstOrThrow({ where: { id: p.id } })).input as { workload: { shared: { orders: number; exporters: number }[] } };
    expect(input.workload.shared[0]).toMatchObject({ orders: 3, exporters: 3 });                              // the three others only: not our own two
    expect(await prisma.workshopLoadSnapshot.count({ where: { orgId: a.owner.orgId } })).toBe(1);             // theirs untouched
  });

  it("nothing a buyer can be sent or shown names a vendor or a worker, anywhere in the stored records", async () => {
    const w = await world(), { p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id);
    await decide(w, r.approvalId, "approved"); await svc.publishUpdate(who(w.owner, "owner"), r.approvalId);
    const buyerSide = JSON.stringify([await reportsOf(w), await deliveriesOf(w)]);
    for (const secret of ["Star Stitching", "Bright Cutting", "Private Limited", "Cutting Works", "+923001234567", "+923009876543", w.star.id, w.bright.id]) expect(buyerSide, secret).not.toContain(secret);
  });
});

// ================================================================================================= the automation, end to end
describe("the automated response, run by the real engine and worker", () => {
  let engine: ExecutionEngine, worker: WorkflowWorker, wf: WorkflowVersioning;
  beforeAll(async () => {
    const { defs, impls } = await loadRegistries([], undefined, createBusinessPorts(prisma, { trackingBaseUrl: "https://exora.test/track", now: () => NOW }));
    engine = new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma) });
    worker = new WorkflowWorker(prisma, engine, { workerId: "w-dpe", concurrency: 2 });
    wf = new WorkflowVersioning(new PrismaStore(prisma), defs);
  });
  const publishTemplate = async (w: W, slug: string, by: Person = w.owner) => {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === `builtin:delivery-promise-${slug}`)!;
    const flow = await wf.createWorkflow(w.owner.orgId, { name: `dpe-${slug}-${randomUUID().slice(0, 5)}`, ownerId: by.userId });
    await wf.saveDraft(w.owner.orgId, flow.id, { nodes: t.graph.nodes as never, edges: t.graph.edges as never });
    await wf.publish(w.owner.orgId, flow.id, { publishedBy: by.userId });
    return flow;
  };
  const fire = (w: W, workflowId: string, payload: object, o: { shadow?: boolean } = {}) =>
    engine.start(w.owner.orgId, { workflowId, triggerKind: "EVENT", triggerNodeId: "start", payload, idempotencyKey: randomUUID(), startedBy: w.owner.userId, shadow: o.shadow } as never);
  const finish = async (id: string) => { await worker.runUntil(async () => ["COMPLETED", "FAILED", "WAITING_APPROVAL"].includes((await prisma.workflowExecution.findFirstOrThrow({ where: { id } })).status)); return prisma.workflowExecution.findFirstOrThrow({ where: { id } }); };
  const nodes = async (id: string) => Object.fromEntries((await prisma.nodeExecution.findMany({ where: { executionId: id } })).map((n) => [n.nodeKey, n]));

  it("a quantity change recalculates the order, stores the answer, asks staff, and sends nothing to the buyer", async () => {
    const w = await world(), { order, line } = await makeOrder(w.db, w.customer.id, { code: "EX-FLOW", promised: "2027-03-16", vendors: w.vendors });
    await prisma.orderLine.update({ where: { id: line.id }, data: { quantity: 2500 } });
    const flow = await publishTemplate(w, "quantity-changed");
    const s = await fire(w, flow.id, { orderId: order.id, orderLineId: line.id, previousQuantity: 2000, quantity: 2500 });
    const ex = await finish(s.executionId), n = await nodes(s.executionId);
    expect(ex.status).toBe("COMPLETED");
    expect(n.recalc!.output).toMatchObject({ dryRun: false, count: 1, failed: 0, reviewCount: 1 });
    expect(n.ask!.output).toMatchObject({ dryRun: false, count: 1 });
    const preds = await prisma.deliveryPrediction.findMany({ where: { orgId: w.owner.orgId, trigger: "order_quantity_changed" } });
    expect(preds).toHaveLength(1);
    const ap = await approvalsOf(w);
    expect(ap).toHaveLength(1); expect(ap[0]).toMatchObject({ kind: "delivery_date_change", status: "pending" });
    expect(await deliveriesOf(w)).toHaveLength(0);
  });

  it("a second event for the same order is stored too, but staff are not asked a second time", async () => {
    const w = await world(), { order, line } = await makeOrder(w.db, w.customer.id, { code: "EX-RETRY", promised: "2027-03-16", vendors: w.vendors });
    const flow = await publishTemplate(w, "quantity-changed");
    const payload = { orderId: order.id, orderLineId: line.id, previousQuantity: 2000, quantity: 2100 };
    await finish((await fire(w, flow.id, payload)).executionId); await finish((await fire(w, flow.id, payload)).executionId);
    expect((await approvalsOf(w)).length).toBe(1);                                                            // the second run found the open approval
    expect(await reportsOf(w)).toHaveLength(1);
  });

  it("when nothing needs a person the run ends quietly, and a rehearsal stores nothing at all", async () => {
    const w = await world(), { order } = await makeOrder(w.db, w.customer.id, { code: "EX-CALM", vendors: w.vendors, promised: "2027-06-30" });
    const flow = await publishTemplate(w, "delay");
    const ex = await finish((await fire(w, flow.id, { ruleId: "r", ruleName: "n", ruleSet: "s", entityType: "order", entityId: order.id, orderId: order.id, orderCode: "EX-CALM", severity: "high", message: "m" })).executionId);
    expect(ex.status).toBe("COMPLETED");
    expect(await approvalsOf(w)).toHaveLength(0); expect(await prisma.deliveryPrediction.count()).toBe(1);
    const before = await prisma.deliveryPrediction.count();
    const rehearsal = await finish((await fire(w, flow.id, { ruleId: "r", ruleName: "n", ruleSet: "s", entityType: "order", entityId: order.id, orderId: order.id, orderCode: "EX-CALM", severity: "high", message: "m" }, { shadow: true })).executionId);
    expect(rehearsal.status).toBe("COMPLETED");
    expect(await prisma.deliveryPrediction.count()).toBe(before);
  });

  it("an order that cannot be predicted ends the run as failed with the reason stored, and asks nobody", async () => {
    const w = await world(), { order } = await makeOrder(w.db, w.customer.id, { code: "EX-NOPE", stages: false });
    const flow = await publishTemplate(w, "buyer-request");
    const ex = await finish((await fire(w, flow.id, { orderId: order.id, code: "EX-NOPE", status: "in_production", previousStatus: "in_production", changed: ["requestedShipDate"], totalAmountMinor: 1 })).executionId);
    expect(ex.status).toBe("FAILED");
    expect(await approvalsOf(w)).toHaveLength(0);
    expect((await prisma.deliveryPrediction.findFirstOrThrow({ where: { orgId: w.owner.orgId } })).failureKind).toBe("insufficient_data");
  });

  it("the release workflow sends the buyer update only for an approved estimate, and holds for any other decision", async () => {
    const w = await world(), good = await lateOrder(w, "EX-REL1"), bad = await lateOrder(w, "EX-REL2");
    const a = await svc.requestReview(who(w.owner, "owner"), good.p.id), b = await svc.requestReview(who(w.owner, "owner"), bad.p.id);
    const flow = await publishTemplate(w, "release-update");
    const evt = (id: string, outcome: string) => ({ approvalId: id, kind: "delivery_date_change", entityType: "order", entityId: "x", outcome, source: "workflow", sourceRef: "delivery-promise" });
    // the event says approved but the approval is still pending: the service refuses, nothing is sent
    const early = await finish((await fire(w, flow.id, evt(a.approvalId, "approved"))).executionId);
    expect(early.status).toBe("FAILED"); expect(await deliveriesOf(w)).toHaveLength(0);
    await decide(w, a.approvalId, "approved"); await decide(w, b.approvalId, "rejected");
    const sent = await finish((await fire(w, flow.id, evt(a.approvalId, "approved"))).executionId);
    expect(sent.status).toBe("COMPLETED");
    expect((await reportsOf(w)).filter((x) => x.status === "approved")).toHaveLength(1);
    const held = await finish((await fire(w, flow.id, evt(b.approvalId, "approved"))).executionId);              // even a wrong "approved" event cannot release a rejected one
    expect(held.status).toBe("FAILED");
    expect((await reportsOf(w)).filter((x) => x.status === "approved")).toHaveLength(1);
    const rows = await deliveriesOf(w);
    expect(new Set(rows.map((d) => d.reportId)).size).toBe(1);
  });

  it("the run-as person must be allowed to approve buyer messages: a workflow published by a supervisor is refused and nothing is sent", async () => {
    const w = await world(), { p } = await lateOrder(w);
    const r = await svc.requestReview(who(w.owner, "owner"), p.id); await decide(w, r.approvalId, "approved");
    const flow = await publishTemplate(w, "release-update", w.sup);                                                 // the workflow runs as the person who published it: a supervisor
    const s = await fire(w, flow.id, { approvalId: r.approvalId, kind: "delivery_date_change", entityType: "order", entityId: "x", outcome: "approved", source: "workflow", sourceRef: "delivery-promise" });
    expect((await finish(s.executionId)).status).toBe("FAILED");
    expect(await deliveriesOf(w)).toHaveLength(0);
  });
});
