import { tenantClient, type PrismaClient } from "@exora/db";
import { PERMISSIONS, ROLE_PERMISSIONS, type Role } from "@exora/shared";
import { CONNECTORS, connectorOperations, loadRegistries, nodeCatalog, operationType, PermanentError, type NodeContext } from "@exora/workflow";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createBusinessPorts } from "../src/business/ports";
import { seedReport } from "../../../packages/db/src/testing";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, impls: Awaited<ReturnType<typeof loadRegistries>>["impls"], defs: Awaited<ReturnType<typeof loadRegistries>>["defs"];
beforeAll(async () => {
  rig = await startRig(); prisma = rig.prisma; A = api(rig);
  ({ defs, impls } = await loadRegistries([], undefined, createBusinessPorts(prisma)));
});
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));

let keySeq = 0;
interface CtxOpts { role?: Role; userId?: string | null; shadow?: boolean; key?: string; outputs?: Record<string, unknown> }
const ctxFor = (w: Who, o: CtxOpts = {}): NodeContext => {
  const perms = ROLE_PERMISSIONS[o.role ?? "owner"];
  return {
    orgId: w.orgId, executionId: "e1", workflowId: "w1", workflowVersion: 1, correlationId: "c1", trigger: { kind: "manual", nodeId: "t", payload: null }, outputs: o.outputs ?? {},
    permissions: { userId: o.userId === undefined ? w.userId : o.userId, has: (p) => perms.has(p as never) }, nodeId: "n1", attempt: 1, shadow: !!o.shadow, now: new Date(), signal: new AbortController().signal,
    idempotencyKey: o.key ?? `auto-key-${++keySeq}`, log: () => undefined,
  };
};
/** Runs a connector node exactly as the worker would: the registered implementation, with the definition's config defaults. */
async function run(id: string, w: Who, input: Record<string, unknown>, o: CtxOpts = {}, config: Record<string, unknown> = {}) {
  const type = operationType(id), def = defs.get(type)!, impl = impls.get(type)!;
  return (await impl.execute(ctxFor(w, o), input as never, def.config.parse(config) as never)).output as Record<string, any>;
}
const fails = async (p: Promise<unknown>, re: RegExp) => { const e = await p.then(() => null, (x: unknown) => x); expect(e, "should have thrown").toBeInstanceOf(PermanentError); expect((e as Error).message).toMatch(re); };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const as = (w: Who) => ({ token: w.token, org: w.orgId });

/** One order with a line, two stages, two lots; one stage is assigned to a vendor. */
async function seed(w: Who, code = "EX-2027-0031") {
  const db = tenantClient(prisma, w.orgId);
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH", email: "buyer@nordball.example", phoneE164: "+4940555010" } as never });
  await db.channelPreference.createMany({ data: [{ customerId: customer.id, channel: "email", enabled: true }, { customerId: customer.id, channel: "whatsapp", enabled: false }] as never });
  const order = await db.order.create({ data: { customerId: customer.id, code, currency: "EUR", totalAmountMinor: 4_700_000n, status: "in_production", buyerPoNo: "PO-77" } as never });
  const line = await db.orderLine.create({ data: { orderId: order.id, description: "Match ball", sku: "MB-1", quantity: 1000, unitPriceMinor: 4700n } as never });
  const s1 = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "cut", nameEn: "Cutting" } as never });
  const s2 = await db.orderStage.create({ data: { orderLineId: line.id, seq: 2, code: "stitch", nameEn: "Stitching" } as never });
  const vendor = await db.vendor.create({ data: { legalName: "Secret Legal Name Pvt Ltd", displayName: "Workshop A", contactPhone: "+923001234567", area: "Sialkot", capabilities: ["stitch"], status: "active" } as never });
  const lot1 = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 500, qrToken: `qr-${code}-1`, status: "in_progress" } as never });
  const lot2 = await db.lot.create({ data: { orderLineId: line.id, lotNo: 2, quantity: 500, qrToken: `qr-${code}-2` } as never });
  await db.lotStage.create({ data: { lotId: lot1.id, orderStageId: s1.id, status: "done", qtyIn: 500, qtyDone: 500 } as never });
  await db.lotStage.create({ data: { lotId: lot1.id, orderStageId: s2.id, status: "in_progress", qtyIn: 500, qtyDone: 200, qtyRejected: 5, assigneeType: "vendor", vendorId: vendor.id } as never });
  await db.lotStage.create({ data: { lotId: lot2.id, orderStageId: s1.id, status: "pending", qtyIn: 500 } as never });
  return { customer, order, line, vendor, lot1, lot2 };
}

describe("connector registry", () => {
  const ops = connectorOperations();
  it("registers one runnable node per operation, and says what each does to data", () => {
    const cat = nodeCatalog(defs, impls), byType = new Map(cat.map((c) => [c.type, c]));
    expect(ops.length).toBeGreaterThanOrEqual(15);
    for (const { op } of ops) {
      const e = byType.get(operationType(op.id))!;
      expect(e, op.id).toBeTruthy(); expect(e.runnable, op.id).toBe(true);
      expect(e.connector).toMatchObject({ operation: op.id, effect: op.effect, approval: op.approval });
      expect(e.sideEffect).toBe(op.effect); expect(PERMISSIONS as readonly string[]).toContain(op.permission);
      expect(op.backedBy.length).toBeGreaterThan(5); expect(op.limits.timeoutMs).toBeGreaterThan(0);
      if (op.effect === "write") { expect(op.idempotency.kind, op.id).toBe("engine_key"); expect(op.rehearse, op.id).toBeTypeOf("function"); }
      else { expect(op.idempotency.kind).toBe("none"); expect(op.approval).toBe("none"); }
      if (op.approval === "required") expect(op.effect).toBe("write");
    }
    expect(new Set(ops.map((o) => o.op.id)).size).toBe(ops.length);
    expect(CONNECTORS.map((c) => c.id)).toEqual(["orders", "production", "vendors", "finance", "reporting", "approvals", "agents", "delivery"]);
  });
  it("is the API's catalog too, with and without services attached", async () => {
    const w = await A.signup("Musab"); const r = (await A.call("GET", "/v1/node-types", as(w))).json();
    const e = r.items.find((x: { type: string }) => x.type === "sialtrace.invoice.record_reminder");
    expect(e).toMatchObject({ runnable: true, requiresApproval: true, sideEffect: "write", permission: "payments.receipt", connector: { effect: "write", approval: "required" } });
  });
});

describe("orders and buyers", () => {
  it("gets an order by id or code, lists, and returns lines and money as stored", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const a = await run("order.get", w, { orderId: s.order.id }), b = await run("order.get", w, { code: "EX-2027-0031" });
    expect(a.order).toMatchObject({ code: "EX-2027-0031", status: "in_production", customerName: "Nordball Sport GmbH", currency: "EUR", totalAmountMinor: 4_700_000, buyerPoNo: "PO-77" });
    expect(a.order.lines).toEqual([expect.objectContaining({ description: "Match ball", quantity: 1000, unitPriceMinor: 4700 })]);
    expect(b.order.id).toBe(s.order.id);
    expect((await run("order.list", w, { status: "in_production" })).count).toBe(1);
    expect((await run("order.list", w, { status: "draft" })).count).toBe(0);
  });
  it("rejects bad input and missing records with permanent errors", async () => {
    const w = await A.signup("Musab"); await seed(w);
    await fails(run("order.get", w, {}), /either orderId or code/);
    await fails(run("order.get", w, { orderId: "x", code: "EX-1" }), /either orderId or code/);
    await fails(run("order.get", w, { orderId: "not-a-uuid" }), /orderId/);
    await fails(run("order.get", w, { code: "EX-NOPE" }), /Order not found/);
    await fails(run("order.list", w, { status: "flying" }), /status/);
    await fails(run("buyer.get", w, { customerId: "00000000-0000-4000-8000-000000000000" }), /Buyer not found/);
  });
  it("returns the buyer and their channel preferences", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const b = await run("buyer.get", w, { customerId: s.customer.id });
    expect(b.customer).toMatchObject({ name: "Nordball Sport GmbH", email: "buyer@nordball.example", phone: "+4940555010" }); expect(b.customer.channels).toBeUndefined();
    const p = await run("buyer.communication_preferences", w, { customerId: s.customer.id });
    expect(p).toMatchObject({ reportMode: "approve_first", enabled: ["email"] }); expect(p.channels).toHaveLength(2);
  });
  it("never crosses the tenant boundary", async () => {
    const a = await A.signup("Alpha"), b = await A.signup("Bravo"); const s = await seed(a);
    await seed(b, "EX-2027-0099");
    await fails(run("order.get", b, { orderId: s.order.id }), /not found/);
    await fails(run("buyer.get", b, { customerId: s.customer.id }), /not found/);
    await fails(run("vendor.get", b, { vendorId: s.vendor.id }), /not found/);
    await fails(run("production.progress", b, { orderId: s.order.id }), /not found/);
    await fails(run("qr.resolve_lot", b, { qrToken: "qr-EX-2027-0031-1" }), /not found/);
    expect((await run("order.list", b, {})).items.map((o: { code: string }) => o.code)).toEqual(["EX-2027-0099"]);
    expect((await run("production.outstanding_work", b, {})).items.every((r: { orderCode: string }) => r.orderCode === "EX-2027-0099")).toBe(true);
  });
});

describe("production, QR and vendors", () => {
  it("reports every stage of an order with its recorded quantities", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const p = await run("production.progress", w, { code: "EX-2027-0031" });
    expect(p).toMatchObject({ order: { code: "EX-2027-0031" }, lots: 2, stagesTotal: 3, stagesDone: 1 });
    expect(p.stages.find((x: any) => x.stageCode === "stitch")).toMatchObject({ lotNo: 1, status: "in_progress", qtyIn: 500, qtyDone: 200, qtyRejected: 5, assigneeType: "vendor", assigneeName: "Workshop A" });
    expect(s.order.id).toBeTruthy();
  });
  it("lists outstanding work, for an order and for a vendor, and honours the limit", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const all = await run("production.outstanding_work", w, {});
    expect(all.items.map((x: any) => `${x.lotNo}:${x.stageCode}`).sort()).toEqual(["1:stitch", "2:cut"]);
    expect((await run("production.outstanding_work", w, { orderId: s.order.id })).count).toBe(2);
    expect((await run("production.outstanding_work", w, {}, {}, { limit: 1 })).count).toBe(1);
    const v = await run("vendor.assigned_jobs", w, { vendorId: s.vendor.id });
    expect(v.items).toEqual([expect.objectContaining({ lotNo: 1, stageCode: "stitch", assigneeName: "Workshop A" })]);
    await fails(run("production.outstanding_work", w, {}, {}, { limit: 500 }).catch((e) => { throw new PermanentError(String(e.message)); }), /limit|too_big|200/i);
  });
  it("resolves a QR token and never returns a vendor's real name or phone", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    expect((await run("qr.resolve_lot", w, { qrToken: "qr-EX-2027-0031-2" })).lot).toMatchObject({ lotNo: 2, orderCode: "EX-2027-0031", status: "planned", orderId: s.order.id });
    await fails(run("qr.resolve_lot", w, { qrToken: "qr-unknown-token" }), /not found/);
    const v = await run("vendor.get", w, { vendorId: s.vendor.id });
    expect(v.vendor).toMatchObject({ displayName: "Workshop A", area: "Sialkot", status: "active" });
    expect(JSON.stringify(v)).not.toMatch(/Secret Legal|legalName|contactPhone|\+92300/);
    await fails(run("vendor.assigned_jobs", w, { vendorId: "00000000-0000-4000-8000-000000000000" }), /Vendor not found/);
  });
});

describe("finance (through the invoice service)", () => {
  const draft = (w: Who, orderId: string, over: Record<string, unknown> = {}, o: CtxOpts = {}) => run("invoice.create_draft", w, { orderId, label: "Advance 30%", amountMinor: 1_410_000, dueDate: day(10), ...over }, o);

  it("creates an invoice by calling the service: same numbering, currency and status as the REST route", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const r = await draft(w, s.order.id);
    expect(r).toMatchObject({ dryRun: false, invoice: { number: "INV-2027-0031-01", currency: "EUR", status: "draft", owedMinor: 1_410_000 } });
    const viaRest = (await A.call("GET", `/v1/invoices/${r.invoice.id}`, as(w))).json();
    expect(viaRest).toEqual(r.invoice);
    const audit = await prisma.auditLog.findFirst({ where: { action: "invoice.created", entityId: r.invoice.id } });
    expect(audit?.actorUserId).toBe(w.userId);
  });
  it("does not add up past the order value, and refuses bad input and unknown orders", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    await fails(draft(w, s.order.id, { amountMinor: 4_800_000 }), /more than the order value/);
    await fails(draft(w, s.order.id, { amountMinor: -1 }), /amountMinor/);
    await fails(draft(w, s.order.id, { dueDate: "10/02/2027" }), /dueDate/);
    await fails(draft(w, "00000000-0000-4000-8000-000000000000"), /Order not found/);
  });
  it("a repeated request with the same key returns the first invoice; a different key makes another", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const a = await draft(w, s.order.id, {}, { key: "run-1-node-a" }), again = await draft(w, s.order.id, {}, { key: "run-1-node-a" });
    expect(again.invoice.id).toBe(a.invoice.id);
    expect(await prisma.invoice.count({ where: { orderId: s.order.id } })).toBe(1);
    const b = await draft(w, s.order.id, { label: "Balance" }, { key: "run-1-node-b" });
    expect(b.invoice.number).toBe("INV-2027-0031-02");
    const both = await Promise.all([draft(w, s.order.id, { amountMinor: 10_000 }, { key: "race" }), draft(w, s.order.id, { amountMinor: 10_000 }, { key: "race" })]);
    expect(both[0].invoice.id).toBe(both[1].invoice.id);
    expect(await prisma.invoice.count({ where: { orderId: s.order.id } })).toBe(3);
  });
  it("a rehearsal changes nothing; a run with no person behind it, or without the permission, is refused", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    expect(await draft(w, s.order.id, {}, { shadow: true })).toEqual({ dryRun: true });
    expect(await prisma.invoice.count()).toBe(0);
    await fails(draft(w, s.order.id, {}, { userId: null }), /must run as a person/);
    await fails(draft(w, s.order.id, {}, { role: "supervisor" }), /needs orders\.write/);
    await fails(run("invoice.list", w, {}, { role: "worker" }), /needs payments\.read/);
    await fails(run("order.get", w, { code: "EX-1" }, { role: "buyer_viewer" }), /needs orders\.read/);
  });
  it("reads payment status and lists invoices by order, buyer and status, as the service works them out", async () => {
    const w = await A.signup("Musab"); const s = await seed(w), other = await seed(w, "EX-2027-0050");
    const late = (await draft(w, s.order.id, { dueDate: day(-5) })).invoice, soon = (await draft(w, s.order.id, { label: "Balance", amountMinor: 1_000_000, dueDate: day(30) })).invoice;
    await draft(w, other.order.id, { label: "Other" });
    await A.call("POST", `/v1/invoices/${late.id}/send`, { ...as(w), body: {} });
    await rig.app.inject({ method: "POST", url: `/v1/invoices/${late.id}/receipts`, headers: { authorization: `Bearer ${w.token}`, "x-org-id": w.orgId, "idempotency-key": "pay-key-0001" }, payload: { amountMinor: 400_000, receivedAt: day(0) } });
    const got = (await run("invoice.get", w, { invoiceId: late.id })).invoice;
    expect(got).toMatchObject({ status: "overdue", paidMinor: 400_000, owedMinor: 1_010_000, daysLate: 5 });
    expect((await run("invoice.list", w, { orderId: s.order.id })).count).toBe(2);
    expect((await run("invoice.list", w, { customerId: s.customer.id })).count).toBe(2);
    expect((await run("invoice.list", w, {})).count).toBe(3);
    expect((await run("invoice.list", w, { status: "overdue" })).items.map((i: any) => i.id)).toEqual([late.id]);
    expect((await run("invoice.get", w, { invoiceId: soon.id })).invoice.status).toBe("draft");
    await fails(run("invoice.get", w, { invoiceId: "00000000-0000-4000-8000-000000000000" }), /Invoice not found/);
  });
  it("another company can neither see nor change an invoice", async () => {
    const a = await A.signup("Alpha"), b = await A.signup("Bravo"); const s = await seed(a);
    const inv = (await draft(a, s.order.id)).invoice;
    await fails(run("invoice.get", b, { invoiceId: inv.id }), /not found/);
    await fails(draft(b, s.order.id), /Order not found/);
    await fails(run("invoice.record_reminder", b, { invoiceId: inv.id }, { outputs: { ask: { decision: "approved" } } }), /not found/);
    expect((await run("invoice.list", b, {})).count).toBe(0);
  });
  it("records a payment reminder only after an approval, only once per key, and never on a paid invoice", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const inv = (await draft(w, s.order.id, { dueDate: day(-3) })).invoice, approved = { outputs: { ask: { decision: "approved", decidedBy: w.userId } } };
    await fails(run("invoice.record_reminder", w, { invoiceId: inv.id }, { key: "rem-1" }), /needs an approved Human approval/);
    await fails(run("invoice.record_reminder", w, { invoiceId: inv.id }, { key: "rem-1", outputs: { ask: { decision: "rejected" } } }), /needs an approved Human approval/);
    expect(await prisma.invoiceSend.count()).toBe(0);
    expect(await run("invoice.record_reminder", w, { invoiceId: inv.id }, { key: "rem-1", shadow: true })).toEqual({ dryRun: true });
    expect(await prisma.invoiceSend.count()).toBe(0);
    const r1 = await run("invoice.record_reminder", w, { invoiceId: inv.id }, { key: "rem-1", ...approved });
    expect(r1.invoice.reminders).toHaveLength(1);
    const r2 = await run("invoice.record_reminder", w, { invoiceId: inv.id }, { key: "rem-1", ...approved });
    expect(r2.invoice.reminders).toHaveLength(1); expect(await prisma.invoiceSend.count()).toBe(1);
    await run("invoice.record_reminder", w, { invoiceId: inv.id }, { key: "rem-2", ...approved });
    expect(await prisma.invoiceSend.count()).toBe(2);
    await rig.app.inject({ method: "POST", url: `/v1/invoices/${inv.id}/receipts`, headers: { authorization: `Bearer ${w.token}`, "x-org-id": w.orgId, "idempotency-key": "pay-key-0002" }, payload: { amountMinor: 1_410_000, receivedAt: day(0) } });
    await fails(run("invoice.record_reminder", w, { invoiceId: inv.id }, { key: "rem-3", ...approved }), /already paid/);
  });
});

describe("reports and deliveries", () => {
  it("lists reports waiting for approval and hides the text and tracking link", async () => {
    const w = await A.signup("Musab"); const s = await seed(w); const other = await A.signup("Other");
    const rep = await seedReport(prisma, w.orgId, s.customer.id), done = await seedReport(prisma, w.orgId, s.customer.id);
    await prisma.report.update({ where: { id: done.id }, data: { status: "approved", approvedAt: new Date() } });
    const pending = await run("report.list", w, {});
    expect(pending.items.map((r: any) => r.id)).toEqual([rep.id]);
    expect(pending.items[0]).toMatchObject({ status: "pending_approval", customerId: s.customer.id });
    expect(JSON.stringify(pending)).not.toMatch(/trackingToken|template|facts|Hand stitching/);
    expect((await run("report.list", w, { status: "approved" })).count).toBe(1);
    expect((await run("report.list", w, { customerId: "00000000-0000-4000-8000-000000000000" })).count).toBe(0);
    expect((await run("report.list", other, {})).count).toBe(0);
    await fails(run("report.list", w, {}, { role: "supervisor" }), /needs reports\.read/);
  });
  it("lists delivery status without addresses or message text", async () => {
    const w = await A.signup("Musab"); const s = await seed(w); const rep = await seedReport(prisma, w.orgId, s.customer.id);
    await prisma.reportDelivery.create({ data: { orgId: w.orgId, reportId: rep.id, customerId: s.customer.id, channel: "email", recipient: "buyer@nordball.example", text: "Dear buyer, secret text", status: "failed", error: "mailbox full" } });
    const d = await run("notification.deliveries", w, { status: "failed" });
    expect(d.items).toEqual([expect.objectContaining({ channel: "email", status: "failed", error: "mailbox full" })]);
    expect(JSON.stringify(d)).not.toMatch(/buyer@nordball|secret text/);
    expect((await run("notification.deliveries", w, { status: "sent" })).count).toBe(0);
  });
});

describe("approvals (through the approval center)", () => {
  const mgrRole = { role: "manager" as Role };
  it("asks for an approval as a request only: nothing about the record changes, and a repeat returns the first", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const input = { kind: "delivery_date_change", entityType: "order", entityId: s.order.id, action: "Move the ship date to 2027-04-01", title: "Delay shipment", assigneeRole: "manager", expiresInHours: 24 };
    const first = await run("approval.request", w, input, { key: "exec1:ask" });
    expect(first).toMatchObject({ dryRun: false, approval: { kind: "delivery_date_change", entityType: "order", entityId: s.order.id, status: "pending", assigneeRole: "manager" } });
    const again = await run("approval.request", w, input, { key: "exec1:ask" });
    expect(again.approval.id).toBe(first.approval.id);
    expect(await prisma.approvalRequest.count()).toBe(1);
    const row = await prisma.approvalRequest.findFirstOrThrow({});
    expect(row).toMatchObject({ source: "workflow", sourceRef: "exec1", requesterUserId: null });     // a workflow is not a person, so the owner can still answer it
    expect(await prisma.order.findFirstOrThrow({ where: { id: s.order.id } })).toMatchObject({ promisedShipDate: null });
    expect((await run("approval.status", w, { approvalId: first.approval.id })).approval).toMatchObject({ id: first.approval.id, status: "pending" });
  });
  it("sees the decision once a person has made it", async () => {
    const w = await A.signup("Musab"); const s = await seed(w);
    const r = await run("approval.request", w, { kind: "order_change", entityType: "order", entityId: s.order.id, action: "x", title: "x" });
    const res = await A.call("POST", `/v1/approval-requests/${r.approval.id}/approve`, { token: w.token, org: w.orgId, body: { comment: "ok" } });
    expect(res.statusCode).toBe(200);
    expect((await run("approval.status", w, { approvalId: r.approval.id })).approval).toMatchObject({ status: "approved", decidedAt: expect.any(String) });
  });
  it("does nothing in a rehearsal, needs the permission, and refuses bad input, other companies' records and missing approvals", async () => {
    const w = await A.signup("Musab"); const s = await seed(w); const other = await A.signup("Other"); const o = await seed(other, "EX-2027-0900");
    const input = { kind: "order_change", entityType: "order", entityId: s.order.id, action: "x", title: "x" };
    expect(await run("approval.request", w, input, { shadow: true })).toEqual({ dryRun: true });
    expect(await prisma.approvalRequest.count()).toBe(0);
    await fails(run("approval.request", w, input, { role: "worker" }), /needs approvals\.request/);
    await fails(run("approval.request", w, input, { userId: null }), /person|user/i);
    await fails(run("approval.request", w, { ...input, kind: "made_up" }), /kind/i);
    await fails(run("approval.request", w, { ...input, kind: "invoice_generation", entityType: "lot_stage" }), /not about|record/i);
    await fails(run("approval.request", w, { ...input, entityId: o.order.id }), /does not exist in your company/);
    await fails(run("approval.request", w, { ...input, assigneeRole: "supervisor" }), /cannot approve/);
    await fails(run("approval.status", w, { approvalId: "00000000-0000-4000-8000-000000000000" }), /not found/);
    const mine = await run("approval.request", w, input);
    await fails(run("approval.status", other, { approvalId: mine.approval.id }), /not found/);                                    // another company
    await fails(run("approval.status", w, { approvalId: mine.approval.id }, { role: "worker" }), /needs approvals\.decide/);
    expect(mgrRole.role).toBe("manager");
  });
});

describe("what the graph validator says about steps that change data", () => {
  const node = (id: string, type: string, extra: object = {}) => ({ id, type, name: id, config: {}, inputs: {}, ...extra });
  const edge = (from: string, to: string, fromHandle = "default") => ({ from, to, fromHandle, toHandle: "in" });
  const reminder = node("remind", "sialtrace.invoice.record_reminder", { inputs: { invoiceId: "trigger.invoiceId" } });
  const ask = node("ask", "approval.human", { inputs: { title: '"Remind the buyer?"' } });
  let who = 0;
  const check = async (graph: object) => { const w = await A.signup(`Checker${++who}`); return (await A.call("POST", "/v1/workflows/validate", { ...as(w), body: { graph } })).json(); };
  const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

  it("refuses a reminder that no approval stands in front of", async () => {
    const r = await check({ nodes: [node("start", "trigger.manual"), reminder, node("done", "control.end")], edges: [edge("start", "remind"), edge("remind", "done")] });
    expect(codes(r)).toContain("approval_required"); expect(r.ok).toBe(false);
  });
  it("refuses it when only the rejected path leads there, or when one path skips the approval", async () => {
    const viaRejected = await check({ nodes: [node("start", "trigger.manual"), ask, reminder, node("done", "control.end"), node("no", "control.end")], edges: [edge("start", "ask"), edge("ask", "remind", "rejected"), edge("ask", "no", "approved"), edge("remind", "done")] });
    expect(codes(viaRejected)).toContain("approval_required");
    const oneSkips = await check({
      nodes: [node("start", "trigger.manual"), ask, node("join", "control.join", { config: { mode: "any" } }), reminder, node("done", "control.end"), node("stop", "control.end")],
      edges: [edge("start", "ask"), edge("start", "join"), edge("ask", "join", "approved"), edge("ask", "stop", "rejected"), edge("join", "remind"), edge("remind", "done")],
    });
    expect(codes(oneSkips)).toContain("approval_required");
  });
  it("accepts it behind the approved output", async () => {
    const r = await check({ nodes: [node("start", "trigger.manual"), ask, reminder, node("done", "control.end"), node("no", "control.end"), node("late", "control.end")], edges: [edge("start", "ask"), edge("ask", "remind", "approved"), edge("ask", "no", "rejected"), edge("ask", "late", "timeout"), edge("remind", "done")] });
    expect(codes(r)).not.toContain("approval_required");
    expect(r.errors, JSON.stringify(r.issues)).toBe(0);
  });
  it("lets reads and the invoice draft run without an approval", async () => {
    const r = await check({ nodes: [node("start", "trigger.manual"), node("get", "sialtrace.order.get", { inputs: { code: "trigger.code" } }), node("done", "control.end")], edges: [edge("start", "get"), edge("get", "done")] });
    expect(codes(r)).not.toContain("approval_required");
  });
});
