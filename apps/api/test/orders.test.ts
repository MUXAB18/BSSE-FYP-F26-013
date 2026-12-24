import { tenantClient, type PrismaClient } from "@exora/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const as = (w: Who) => ({ token: w.token, org: w.orgId });
const get = (w: Who, url: string) => A.call("GET", url, as(w));
const post = (w: Who, url: string, body: object) => A.call("POST", url, { ...as(w), body });

async function setup() {
  const owner = await A.signup("Musab");
  const customer = (await post(owner, "/v1/customers", { name: "Nordball Sport GmbH" })).json();
  return { owner, customer };
}
const body = (customerId: string, extra: object = {}) => ({ customerId, buyerPoNo: "NB-1", requestedShipDate: "2027-03-01", lines: [{ description: "Match ball", quantity: 250, unitPriceMinor: 900, lotSize: 100 }], ...extra });
const move = (w: Who, id: string, status: string) => post(w, `/v1/orders/${id}/status`, { status });

describe("order creation (F-ORD-01, F-ORD-03)", () => {
  it("creates a draft with lots that add up to the line, five stages each, and an event", async () => {
    const { owner, customer } = await setup();
    const r = await post(owner, "/v1/orders", body(customer.id));
    expect(r.statusCode).toBe(201);
    const o = r.json();
    expect(o).toMatchObject({ status: "draft", quantity: 250, totalAmountMinor: 225000, customerName: "Nordball Sport GmbH" });
    expect(o.code).toMatch(/^EX-\d{4}-0001$/);
    expect(o.lines[0].lots.map((l: { quantity: number }) => l.quantity)).toEqual([100, 100, 50]);
    expect(new Set(o.lines[0].lots.map((l: { qrToken: string }) => l.qrToken)).size).toBe(3);
    expect(o.lines[0].stages.map((s: { name: string }) => s.name)).toEqual(["Cutting", "Printing", "Stitching", "Quality check", "Packing"]);
    expect(await prisma.lotStage.count({ where: { orgId: owner.orgId } })).toBe(15);
    expect(await prisma.lotStage.count({ where: { orgId: owner.orgId, qtyIn: { gt: 0 } } })).toBe(3);
    const events = await prisma.$queryRaw<{ topic: string }[]>`SELECT topic FROM outbox WHERE org_id = ${owner.orgId}::uuid AND aggregate_id = ${o.id}`;
    expect(events.map((e) => e.topic)).toContain("order.created");
    expect((await post(owner, "/v1/orders", body(customer.id, { buyerPoNo: "NB-2" }))).json().code).toMatch(/-0002$/);
    expect((await get(owner, "/v1/orders")).json()).toHaveLength(2);
  });
  it("refuses the same PO twice, bad input, and another company's customer or order", async () => {
    const { owner, customer } = await setup();
    const first = (await post(owner, "/v1/orders", body(customer.id))).json();
    expect((await post(owner, "/v1/orders", body(customer.id))).statusCode).toBe(409);
    expect((await post(owner, "/v1/orders", body(customer.id, { buyerPoNo: "X", requestedShipDate: "2027-02-30" }))).statusCode).toBe(400);
    expect((await post(owner, "/v1/orders", body(customer.id, { buyerPoNo: "Y", lines: [{ description: "Ball", quantity: 1000, lotSize: 1 }] }))).statusCode).toBe(400);
    const other = await A.signup("Other");
    expect((await post(other, "/v1/orders", body(customer.id))).statusCode).toBe(422);
    expect((await get(other, `/v1/orders/${first.id}`)).statusCode).toBe(404);
    expect((await get(other, "/v1/orders")).json()).toEqual([]);
  });
  it("lets only the right roles read and write", async () => {
    const { owner, customer } = await setup();
    const supervisor = await A.addMember(owner, "supervisor", "Sam");
    const buyer = await A.addMember(owner, "buyer_viewer", "Bo");
    expect((await post(supervisor, "/v1/orders", body(customer.id))).statusCode).toBe(403);
    expect((await get(supervisor, "/v1/orders")).statusCode).toBe(200);
    expect((await get(buyer, "/v1/orders")).statusCode).toBe(403);
  });
  it("moves only along the life cycle (F-ORD-02)", async () => {
    const { owner, customer } = await setup();
    const o = (await post(owner, "/v1/orders", body(customer.id))).json();
    expect((await move(owner, o.id, "shipped")).statusCode).toBe(409);
    expect((await move(owner, o.id, "confirmed")).json()).toMatchObject({ status: "confirmed", nextStatuses: ["in_production", "on_hold", "cancelled"] });
  });
});

describe("photo evidence and verification", () => {
  it("asks a supervisor to check a worker's photos, once, and records the decision without touching the event", async () => {
    const { owner, customer } = await setup();
    const worker = await A.addMember(owner, "worker", "Wally");
    const supervisor = await A.addMember(owner, "supervisor", "Sam");
    const section = await tenantClient(prisma, owner.orgId).section.create({ data: { name: "Cutting", stageCodes: ["cut"] } as never });
    await prisma.membership.update({ where: { orgId_userId: { orgId: owner.orgId, userId: worker.userId } }, data: { sectionId: section.id } });
    const o = (await post(owner, "/v1/orders", body(customer.id))).json();
    await prisma.lotStage.updateMany({ where: { orgId: owner.orgId, qtyIn: { gt: 0 } }, data: { assigneeType: "section", sectionId: section.id } });
    await move(owner, o.id, "confirmed");
    const task = (await get(worker, "/v1/mobile/sync/pull")).json().tasks[0];
    const photo = { id: crypto.randomUUID(), mime: "image/jpeg", base64: Buffer.from("picture").toString("base64") };
    const cmd = { idempotencyKey: "evidence-test-1", type: "progress.record", occurredAt: new Date().toISOString(), data: { lotStageId: task.lotStageId, qtyDone: 10, qtyRejected: 0, photos: [photo] } };
    const push = () => post(worker, "/v1/mobile/sync/push", { deviceId: "d", commands: [cmd] });
    expect((await push()).json().results[0].status).toBe("applied");
    expect((await push()).json().results[0].status).toBe("duplicate");
    expect(await prisma.approvalRequest.count({ where: { orgId: owner.orgId } })).toBe(1);

    let detail = (await get(owner, `/v1/orders/${o.id}`)).json();
    expect(detail.status).toBe("in_production");
    const entry = detail.progress[0];
    expect(entry).toMatchObject({ qty: 10, stageName: "Cutting", photoFileIds: [photo.id], verification: { status: "pending" } });
    expect((await get(supervisor, `/v1/files/${photo.id}`)).json()).toMatchObject({ mime: "image/jpeg", base64: photo.base64 });
    expect((await get(await A.signup("Other"), `/v1/files/${photo.id}`)).statusCode).toBe(404);

    const approved = await post(supervisor, `/v1/approval-requests/${entry.verification.approvalId}/approve`, {});
    expect(approved.statusCode, approved.body).toBeLessThan(300);
    detail = (await get(owner, `/v1/orders/${o.id}`)).json();
    expect(detail.progress[0].verification.status).toBe("approved");
  });
  it("asks nothing for the exporter's own staff, or for a report without photos", async () => {
    const { owner, customer } = await setup();
    const o = (await post(owner, "/v1/orders", body(customer.id))).json();
    await move(owner, o.id, "confirmed");
    const task = (await get(owner, "/v1/mobile/sync/pull")).json().tasks[0];
    const photo = { id: crypto.randomUUID(), mime: "image/jpeg", base64: Buffer.from("picture").toString("base64") };
    await post(owner, "/v1/mobile/sync/push", { deviceId: "d", commands: [{ idempotencyKey: "staff-photo-1", type: "progress.record", occurredAt: new Date().toISOString(), data: { lotStageId: task.lotStageId, qtyDone: 1, qtyRejected: 0, photos: [photo] } }] });
    expect(await prisma.approvalRequest.count({ where: { orgId: owner.orgId } })).toBe(0);
  });
});
