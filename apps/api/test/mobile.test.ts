import { tenantClient, type PrismaClient } from "@exora/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const as = (w: Who) => ({ token: w.token, org: w.orgId });
let n = 0;
const key = () => `k-${++n}-${Math.random().toString(36).slice(2, 10)}`;
const now = () => new Date().toISOString();
const PIXEL = Buffer.from("not-really-a-jpeg-but-bytes").toString("base64");

interface World { owner: Who; vendorUser: Who; worker: Who; buyer: Who; stitch: string; cut: string; stitchOther: string; stitch3: string; cut3: string; orderId: string; vendorId: string; customerId: string }

/** One company, one confirmed order of 100 pieces in one lot, cut at the company's section and stitched by a vendor; plus a second vendor's stage. */
async function world(): Promise<World> {
  const owner = await A.signup("Musab");
  const vendorUser = await A.addMember(owner, "vendor_worker", "Vendy");
  const worker = await A.addMember(owner, "worker", "Wally");
  const buyer = await A.addMember(owner, "buyer_viewer", "Buyer");
  const db = tenantClient(prisma, owner.orgId);
  const vendor = await db.vendor.create({ data: { legalName: "Secret Stitching Pvt Ltd", displayName: "Unit A", contactPhone: "+923001234567", capabilities: ["stitch"] } as never });
  const other = await db.vendor.create({ data: { legalName: "Other Workshop", displayName: "Unit B", capabilities: ["stitch"] } as never });
  const section = await db.section.create({ data: { name: "Cutting", stageCodes: ["cut"] } as never });
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH" } as never });
  const order = await db.order.create({ data: { customerId: customer.id, code: "EX-2027-0042", status: "in_production", promisedShipDate: new Date("2027-03-01") } as never });
  const line = await db.orderLine.create({ data: { orderId: order.id, description: "Match ball 32 panel", sku: "MB-32", quantity: 100 } as never });
  const cutDef = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "cut", nameEn: "Cutting", nameUr: "کٹنگ" } as never });
  const stitchDef = await db.orderStage.create({ data: { orderLineId: line.id, seq: 2, code: "stitch", nameEn: "Stitching", nameUr: "سلائی" } as never });
  const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 100, qrToken: "qr-lot-1", status: "planned" } as never });
  const lot2 = await db.lot.create({ data: { orderLineId: line.id, lotNo: 2, quantity: 50, qrToken: "qr-lot-2", status: "planned" } as never });
  const cut = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: cutDef.id, qtyIn: 100, assigneeType: "section", sectionId: section.id } as never });
  // Lot 1's cutting is already finished upstream, so stitching has received its 100 pieces. Lot 3 is the opposite: nothing has reached stitching yet.
  const stitch = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: stitchDef.id, qtyIn: 100, assigneeType: "vendor", vendorId: vendor.id } as never });
  const stitchOther = await db.lotStage.create({ data: { lotId: lot2.id, orderStageId: stitchDef.id, qtyIn: 50, assigneeType: "vendor", vendorId: other.id } as never });
  const lot3 = await db.lot.create({ data: { orderLineId: line.id, lotNo: 3, quantity: 20, qrToken: "qr-lot-3", status: "planned" } as never });
  const cut3 = await db.lotStage.create({ data: { lotId: lot3.id, orderStageId: cutDef.id, qtyIn: 20, assigneeType: "section", sectionId: section.id } as never });
  const stitch3 = await db.lotStage.create({ data: { lotId: lot3.id, orderStageId: stitchDef.id, qtyIn: 0, assigneeType: "vendor", vendorId: vendor.id } as never });
  await prisma.membership.update({ where: { orgId_userId: { orgId: owner.orgId, userId: vendorUser.userId } }, data: { vendorId: vendor.id } });
  await prisma.membership.update({ where: { orgId_userId: { orgId: owner.orgId, userId: worker.userId } }, data: { sectionId: section.id } });
  await prisma.membership.update({ where: { orgId_userId: { orgId: owner.orgId, userId: buyer.userId } }, data: { customerId: customer.id } });
  return { owner, vendorUser, worker, buyer, stitch: stitch.id, cut: cut.id, stitchOther: stitchOther.id, stitch3: stitch3.id, cut3: cut3.id, orderId: order.id, vendorId: vendor.id, customerId: customer.id };
}
const pull = (w: Who) => A.call("GET", "/v1/mobile/sync/pull", as(w));
const push = (w: Who, ...commands: object[]) => A.call("POST", "/v1/mobile/sync/push", { ...as(w), body: { deviceId: "dev-1", commands } });
const progress = (lotStageId: string, qtyDone: number, qtyRejected = 0, extra: object = {}) => ({ idempotencyKey: key(), type: "progress.record", occurredAt: now(), data: { lotStageId, qtyDone, qtyRejected, ...extra } });

describe("mobile pull (F-WRK-01, F-WRK-02)", () => {
  it("shows a vendor user only their own vendor's tasks, with the QR token and both stage names", async () => {
    const w = await world();
    const r = (await pull(w.vendorUser)).json();
    expect(r.tasks.map((t: { lotStageId: string }) => t.lotStageId).sort()).toEqual([w.stitch, w.stitch3].sort());
    expect(r.tasks[0]).toMatchObject({ lotNo: 1, lotQty: 100, qrToken: "qr-lot-1", orderCode: "EX-2027-0042", stage: { code: "stitch", nameEn: "Stitching", nameUr: "سلائی" }, shipBy: "2027-03-01" });
  });
  it("shows a worker their section, and the owner everything", async () => {
    const w = await world();
    expect((await pull(w.worker)).json().tasks.map((t: { lotStageId: string }) => t.lotStageId)).toEqual([w.cut, w.cut3]);
    expect((await pull(w.owner)).json().tasks).toHaveLength(5);
  });
  it("gives a vendor user with no vendor link nothing, and hides draft orders", async () => {
    const w = await world();
    await prisma.membership.update({ where: { orgId_userId: { orgId: w.owner.orgId, userId: w.vendorUser.userId } }, data: { vendorId: null } });
    expect((await pull(w.vendorUser)).json().tasks).toEqual([]);
    await prisma.order.update({ where: { id: w.orderId }, data: { status: "draft" } });
    expect((await pull(w.owner)).json().tasks).toEqual([]);
  });
  it("resolves a QR online, only for lots the person may see", async () => {
    const w = await world();
    expect((await A.call("GET", "/v1/lots/by-qr/qr-lot-1", as(w.vendorUser))).json().tasks).toHaveLength(1);
    expect((await A.call("GET", "/v1/lots/by-qr/qr-lot-2", as(w.vendorUser))).statusCode).toBe(404);
    expect((await A.call("GET", "/v1/lots/by-qr/nope", as(w.owner))).statusCode).toBe(404);
  });
});

describe("mobile push: progress (F-WRK-03, F-WRK-04)", () => {
  it("applies an update and moves the running totals and statuses", async () => {
    const w = await world();
    const res = await push(w.vendorUser, progress(w.stitch, 40, 3));
    expect(res.json().results[0].status).toBe("applied");
    const ls = await prisma.lotStage.findUniqueOrThrow({ where: { id: w.stitch } });
    expect(ls).toMatchObject({ qtyDone: 40, qtyRejected: 3, status: "in_progress" });
    expect(await prisma.progressEvent.count({ where: { lotStageId: w.stitch } })).toBe(2);
    expect((await prisma.lot.findFirstOrThrow({ where: { qrToken: "qr-lot-1" } })).status).toBe("in_progress");
    expect(await prisma.outbox.count({ where: { orgId: w.owner.orgId, topic: "lot.stage_progress" } })).toBe(1);
  });
  it("counts a retried command once, even in the same batch", async () => {
    const w = await world();
    const cmd = progress(w.stitch, 10);
    expect((await push(w.vendorUser, cmd, cmd)).json().results.map((r: { status: string }) => r.status)).toEqual(["applied", "duplicate"]);
    expect((await push(w.vendorUser, cmd)).json().results[0].status).toBe("duplicate");
    expect((await prisma.lotStage.findUniqueOrThrow({ where: { id: w.stitch } })).qtyDone).toBe(10);
  });
  it("keeps going past a bad command and says why each one was refused", async () => {
    const w = await world();
    const res = (await push(w.vendorUser, { nonsense: true }, progress(w.stitch, 101), progress(w.stitchOther, 5), progress(w.stitch, 7))).json().results;
    expect(res.map((r: { status: string }) => r.status)).toEqual(["rejected", "rejected", "rejected", "applied"]);
    expect(res.slice(0, 3).map((r: { code: string }) => r.code)).toEqual(["invalid", "over_quantity", "not_found"]);
    expect((await prisma.lotStage.findUniqueOrThrow({ where: { id: w.stitchOther } })).qtyDone).toBe(0);
  });
  it("never lets done plus rejected pass the lot size across updates", async () => {
    const w = await world();
    await push(w.vendorUser, progress(w.stitch, 90, 5));
    expect((await push(w.vendorUser, progress(w.stitch, 6))).json().results[0].code).toBe("over_quantity");
    expect((await push(w.vendorUser, progress(w.stitch, 5))).json().results[0].status).toBe("applied");
  });
  it("lets a stage take only what the stage before has finished, and opens the next stage as pieces are made", async () => {
    const w = await world();
    expect((await push(w.vendorUser, progress(w.stitch3, 1))).json().results[0].code).toBe("no_input");
    await push(w.worker, progress(w.cut3, 12));
    expect((await prisma.lotStage.findUniqueOrThrow({ where: { id: w.stitch3 } })).qtyIn).toBe(12);
    expect((await push(w.vendorUser, progress(w.stitch3, 13))).json().results[0].code).toBe("over_quantity");
    expect((await push(w.vendorUser, progress(w.stitch3, 12))).json().results[0].status).toBe("applied");
    // Rejected pieces at cutting never reach stitching.
    await push(w.worker, progress(w.cut3, 5, 3));
    expect((await prisma.lotStage.findUniqueOrThrow({ where: { id: w.stitch3 } })).qtyIn).toBe(17);
  });
  it("flags an entry made more than a day ago and clamps a clock set in the future", async () => {
    const w = await world();
    const old = { ...progress(w.stitch, 5), occurredAt: new Date(Date.now() - 3 * 86_400_000).toISOString() };
    const future = { ...progress(w.stitch, 5), occurredAt: new Date(Date.now() + 5 * 86_400_000).toISOString() };
    expect((await push(w.vendorUser, old, future)).json().results.map((r: { status: string }) => r.status)).toEqual(["late_entry", "applied"]);
    const ev = await prisma.progressEvent.findMany({ where: { lotStageId: w.stitch } });
    expect(ev.map((e) => e.kind).sort()).toEqual(["late_entry", "progress"]);
    expect(Math.max(...ev.map((e) => e.occurredAt.getTime()))).toBeLessThanOrEqual(Date.now() + 1000);
  });
  it("stores a small photo once and refuses an oversize one", async () => {
    const w = await world();
    const id = "7c1d2f4e-5b6a-4c8d-9e0f-112233445566";
    const photo = { id, mime: "image/jpeg", base64: PIXEL };
    await push(w.vendorUser, progress(w.stitch, 1, 0, { photos: [photo] }), progress(w.stitch, 1, 0, { photos: [photo] }));
    expect(await prisma.storedFile.count({ where: { id } })).toBe(1);
    const ev = await prisma.progressEvent.findFirstOrThrow({ where: { lotStageId: w.stitch } });
    expect(ev.photoFileIds).toEqual([id]);
    const big = { id: "8c1d2f4e-5b6a-4c8d-9e0f-112233445566", mime: "image/jpeg", base64: Buffer.alloc(600 * 1024, 1).toString("base64") };
    const res = (await push(w.vendorUser, progress(w.stitch, 1, 0, { photos: [big] }))).json().results[0];
    expect(res.status).toBe("rejected");
  });
  it("completes a stage, refuses more updates, and tells exporter staff and the customer", async () => {
    const w = await world();
    await push(w.worker, progress(w.cut, 100));
    const done = { idempotencyKey: key(), type: "stage.complete", occurredAt: now(), data: { lotStageId: w.cut } };
    expect((await push(w.worker, done)).json().results[0].status).toBe("applied");
    expect((await prisma.lotStage.findUniqueOrThrow({ where: { id: w.cut } })).status).toBe("done");
    expect((await push(w.worker, progress(w.cut, 1))).json().results[0].code).toBe("stage_closed");
    const complete = (id: string) => ({ idempotencyKey: key(), type: "stage.complete", occurredAt: now(), data: { lotStageId: id } });
    // Lot 3 still has cutting to do, so the customer hears nothing yet. Once the last lot finishes the stage, they do.
    expect((await A.call("GET", "/v1/notifications", as(w.buyer))).json().items).toEqual([]);
    await push(w.worker, progress(w.cut3, 20), complete(w.cut3));
    const staff = (await A.call("GET", "/v1/notifications", as(w.owner))).json();
    expect(staff.items[0]).toMatchObject({ kind: "stage.done", read: false });
    const client = (await A.call("GET", "/v1/notifications", as(w.buyer))).json();
    expect(client.items.map((i: { title: string }) => i.title)).toEqual(["EX-2027-0042: Cutting complete"]);
    expect(JSON.stringify(client)).not.toMatch(/Wally|Unit A|Secret/);
  });
  it("refuses another company's token and a role without progress.record", async () => {
    const w = await world(), rival = await A.signup("Rival");
    expect((await A.call("POST", "/v1/mobile/sync/push", { token: rival.token, org: w.owner.orgId, body: { deviceId: "x", commands: [progress(w.stitch, 1)] } })).statusCode).toBe(403);
    expect((await push(rival, progress(w.stitch, 1))).json().results[0].code).toBe("not_found");
    expect((await pull(w.buyer)).statusCode).toBe(403);
    expect((await A.call("POST", "/v1/mobile/sync/push", { body: { deviceId: "x", commands: [] } })).statusCode).toBe(401);
    expect((await push(w.vendorUser)).statusCode).toBe(400);
  });
});

describe("issues and notifications (F-WRK-06, F-WRK-08)", () => {
  const issue = (lotStageId: string | null, extra: object = {}) => ({ idempotencyKey: key(), type: "issue.report", occurredAt: now(), data: { lotStageId, kind: "material", description: "Thread khatam", ...extra } });
  it("creates one issue per key, alerts exporter staff, and lets only staff resolve it", async () => {
    const w = await world();
    const cmd = issue(w.stitch);
    expect((await push(w.vendorUser, cmd, cmd)).json().results.map((r: { status: string }) => r.status)).toEqual(["applied", "duplicate"]);
    const list = (await A.call("GET", "/v1/issues", as(w.owner))).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "material", status: "open", description: "Thread khatam" });
    const alerts = (await A.call("GET", "/v1/notifications", as(w.owner))).json();
    expect(alerts.unread).toBe(1);
    expect(alerts.items[0].title).toContain("material");
    expect((await A.call("POST", `/v1/issues/${list[0].id}/resolve`, as(w.vendorUser))).statusCode).toBe(403);
    expect((await A.call("POST", `/v1/issues/${list[0].id}/resolve`, as(w.owner))).json().status).toBe("resolved");
    expect((await A.call("POST", "/v1/notifications/read", as(w.owner))).json().marked).toBe(1);
    expect((await A.call("GET", "/v1/notifications", as(w.owner))).json().unread).toBe(0);
  });
  it("shows a vendor user only the issues they reported, and refuses an issue on someone else's stage", async () => {
    const w = await world();
    await push(w.vendorUser, issue(null, { kind: "machine" }));
    await push(w.worker, issue(w.cut, { kind: "quality" }));
    expect((await A.call("GET", "/v1/issues", as(w.vendorUser))).json().map((i: { kind: string }) => i.kind)).toEqual(["machine"]);
    expect((await push(w.vendorUser, issue(w.cut))).json().results[0].code).toBe("not_found");
    expect((await A.call("GET", "/v1/issues", as(w.owner))).json()).toHaveLength(2);
  });
});

describe("exporter views", () => {
  it("lists orders with progress, shows detail with stages, and counts the dashboard", async () => {
    const w = await world();
    await push(w.worker, progress(w.cut, 100), { idempotencyKey: key(), type: "stage.complete", occurredAt: now(), data: { lotStageId: w.cut } });
    await push(w.vendorUser, { idempotencyKey: key(), type: "issue.report", occurredAt: now(), data: { kind: "other", description: "Power cut" } });
    const orders = (await A.call("GET", "/v1/mobile/orders", as(w.owner))).json();
    expect(orders[0]).toMatchObject({ code: "EX-2027-0042", customerName: "Nordball Sport GmbH", pieces: 100, risk: "no_commitment" });
    expect(orders[0].progress).toBeGreaterThan(0);
    const d = (await A.call("GET", `/v1/mobile/orders/${w.orderId}`, as(w.owner))).json();
    expect(d.lines[0].stages.map((s: { code: string; percent: number; status: string }) => [s.code, s.status])).toEqual([["cut", "in_progress"], ["stitch", "pending"]]);
    const dash = (await A.call("GET", "/v1/mobile/dashboard", as(w.owner))).json();
    expect(dash).toMatchObject({ activeOrders: 1, openIssues: 1 });
    expect((await A.call("GET", "/v1/mobile/orders", as(w.vendorUser))).statusCode).toBe(403);
  });
});

describe("client views and buyer privacy", () => {
  it("shows a linked client only their own orders, as an allow-list with no vendor, worker or lot data", async () => {
    const w = await world();
    await push(w.vendorUser, progress(w.stitch, 30), { idempotencyKey: key(), type: "issue.report", occurredAt: now(), data: { lotStageId: w.stitch, kind: "quality", description: "Unit A rejects" } });
    const list = (await A.call("GET", "/v1/buyer/orders", as(w.buyer))).json();
    expect(list.map((o: { code: string }) => o.code)).toEqual(["EX-2027-0042"]);
    const res = await A.call("GET", `/v1/buyer/orders/${w.orderId}`, as(w.buyer));
    const body = res.body;
    expect(res.json().lines[0].stages.map((s: { nameEn: string }) => s.nameEn)).toEqual(["Cutting", "Stitching"]);
    for (const secret of ["Secret Stitching", "Unit A", "Unit B", "+923001234567", "Vendy", "Wally", "qr-lot", "Rejects", "vendor", "qrToken"]) expect(body.toLowerCase(), secret).not.toContain(secret.toLowerCase());
    for (const secret of ["Secret Stitching", "+923001234567", "Vendy"]) expect(JSON.stringify(list)).not.toContain(secret);
  });
  it("refuses an unlinked client, another customer's order, and hides drafts", async () => {
    const w = await world();
    const db = tenantClient(prisma, w.owner.orgId);
    const other = await db.customer.create({ data: { name: "Other Buyer" } as never });
    const theirs = await db.order.create({ data: { customerId: other.id, code: "EX-2027-0099", status: "in_production" } as never });
    expect((await A.call("GET", `/v1/buyer/orders/${theirs.id}`, as(w.buyer))).statusCode).toBe(404);
    await prisma.order.update({ where: { id: w.orderId }, data: { status: "draft" } });
    expect((await A.call("GET", "/v1/buyer/orders", as(w.buyer))).json()).toEqual([]);
    await prisma.membership.update({ where: { orgId_userId: { orgId: w.owner.orgId, userId: w.buyer.userId } }, data: { customerId: null } });
    expect((await A.call("GET", "/v1/buyer/orders", as(w.buyer))).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/buyer/orders", as(w.vendorUser))).statusCode).toBe(403);
  });
});
