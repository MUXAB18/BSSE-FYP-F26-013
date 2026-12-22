import { tenantClient, type PrismaClient } from "@exora/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const as = (w: Who) => ({ token: w.token, org: w.orgId });
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
let n = 0;
const key = () => `key-${++n}-${Math.random().toString(36).slice(2)}`;

/** An order worth 47,000.00 EUR for one customer of `w`'s company. */
async function seedOrder(w: Who, code = "EX-2027-0031", total = 4_700_000) {
  const db = tenantClient(prisma, w.orgId);
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH" } as never });
  const order = await db.order.create({ data: { customerId: customer.id, code, currency: "EUR", totalAmountMinor: BigInt(total) } as never });
  return { customer, order };
}
const make = (w: Who, orderId: string, body: object) => A.call("POST", "/v1/invoices", { ...as(w), body: { orderId, label: "Advance 30%", amountMinor: 1_410_000, ...body } });
const payWith = (w: Who, id: string, body: object, k: string | null = key()) => rig.app.inject({ method: "POST", url: `/v1/invoices/${id}/receipts`, payload: { amountMinor: 100_000, receivedAt: day(0), ...body }, headers: { authorization: `Bearer ${w.token}`, "x-org-id": w.orgId, ...(k ? { "idempotency-key": k } : {}) } });

describe("invoices (F-PAY-01)", () => {
  it("creates numbered invoices from an order, in sequence, in the order's currency", async () => {
    const o = await A.signup("Musab"); const { order } = await seedOrder(o);
    const a = (await make(o, order.id, { dueDate: day(10) })).json();
    const b = (await make(o, order.id, { label: "Balance 70%", amountMinor: 3_290_000, dueDate: day(40) })).json();
    expect(a).toMatchObject({ number: "INV-2027-0031-01", currency: "EUR", status: "draft", owedMinor: 1_410_000, paidMinor: 0, customerName: "Nordball Sport GmbH" });
    expect(b.number).toBe("INV-2027-0031-02");
    const list = (await A.call("GET", "/v1/invoices", as(o))).json();
    expect(list.items.map((i: { number: string }) => i.number)).toEqual(["INV-2027-0031-01", "INV-2027-0031-02"]);
  });

  it("refuses invoices that add up to more than the order, a bad body, and someone else's order", async () => {
    const o = await A.signup("Musab"), other = await A.signup("Rival"); const { order } = await seedOrder(o);
    expect((await make(o, order.id, { amountMinor: 4_800_000 })).statusCode).toBe(422);
    expect((await make(o, order.id, { amountMinor: -5 })).statusCode).toBe(400);
    expect((await make(o, order.id, { extra: 1 })).statusCode).toBe(400);
    expect((await make(other, order.id, {})).statusCode).toBe(404);
  });

  it("walks through draft, sent, part-paid, paid and back to unpaid, and keeps every payment on record", async () => {
    const o = await A.signup("Musab"); const { order } = await seedOrder(o);
    const inv = (await make(o, order.id, { dueDate: day(10) })).json();
    const sent = (await A.call("POST", `/v1/invoices/${inv.id}/send`, { ...as(o), body: {} })).json();
    expect(sent).toMatchObject({ status: "sent", reminders: [] });
    expect(sent.sentAt).toBeTruthy();
    const half = (await payWith(o, inv.id, { amountMinor: 500_000, reference: "TT-1" })).json();
    expect(half).toMatchObject({ status: "partially_paid", paidMinor: 500_000, owedMinor: 910_000 });
    const full = (await payWith(o, inv.id, { amountMinor: 910_000 })).json();
    expect(full).toMatchObject({ status: "paid", owedMinor: 0 });
    const undone = (await A.call("POST", `/v1/invoices/${inv.id}/receipts/reverse`, { ...as(o), body: { reason: "Bank returned it" } })).json();
    expect(undone).toMatchObject({ status: "partially_paid", paidMinor: 500_000 });
    expect(undone.receipts.map((r: { voided: boolean }) => r.voided)).toEqual([false, true]);
    // The voided payment is still in the database, with its reason.
    const voided = await prisma.invoiceReceipt.findMany({ where: { invoiceId: inv.id, voidedAt: { not: null } } });
    expect(voided).toHaveLength(1); expect(voided[0].voidReason).toBe("Bank returned it");
    expect(await prisma.invoiceReceipt.count({ where: { invoiceId: inv.id } })).toBe(2);
  });

  it("marks a late invoice overdue and files it in the aging report, per currency", async () => {
    const o = await A.signup("Musab"); const { order } = await seedOrder(o);
    const late = (await make(o, order.id, { dueDate: day(-45) })).json();
    expect(late).toMatchObject({ status: "overdue", daysLate: 45 });
    await make(o, order.id, { label: "Balance", amountMinor: 3_290_000, dueDate: day(20) });
    const ov = (await A.call("GET", "/v1/payments/overview", as(o))).json();
    expect(ov.currencies).toEqual([{ currency: "EUR", openCount: 2, outstandingMinor: 4_700_000, overdueCount: 1, overdueMinor: 1_410_000, agingMinor: [3_290_000, 0, 1_410_000, 0] }]);
    expect((await A.call("GET", "/v1/invoices?status=overdue", as(o))).json().items).toHaveLength(1);
  });

  it("refuses a payment bigger than the balance, on a paid invoice, with a bad body, or with no Idempotency-Key", async () => {
    const o = await A.signup("Musab"); const { order } = await seedOrder(o);
    const inv = (await make(o, order.id, {})).json();
    expect((await payWith(o, inv.id, { amountMinor: 1_410_001 })).statusCode).toBe(422);
    expect((await payWith(o, inv.id, { amountMinor: 0 })).statusCode).toBe(400);
    expect((await payWith(o, inv.id, { receivedAt: "10/02/2027" })).statusCode).toBe(400);
    expect((await payWith(o, inv.id, {}, null)).statusCode).toBe(400);
    expect((await payWith(o, inv.id, { amountMinor: 1_410_000 })).statusCode).toBe(201);
    expect((await payWith(o, inv.id, { amountMinor: 1 })).statusCode).toBe(409);
    expect((await A.call("POST", `/v1/invoices/${inv.id}/send`, { ...as(o), body: {} })).statusCode).toBe(409);
    expect((await A.call("POST", `/v1/invoices/${inv.id}/receipts/reverse`, { ...as(o), body: {} })).statusCode).toBe(200);
    expect((await A.call("POST", `/v1/invoices/${inv.id}/receipts/reverse`, { ...as(o), body: {} })).statusCode).toBe(409);
  });

  it("counts a retried payment once, and refuses the same key on another invoice", async () => {
    const o = await A.signup("Musab"); const { order } = await seedOrder(o);
    const a = (await make(o, order.id, {})).json(), b = (await make(o, order.id, { label: "Balance", amountMinor: 3_290_000 })).json();
    const k = key();
    await payWith(o, a.id, { amountMinor: 400_000 }, k);
    const again = await payWith(o, a.id, { amountMinor: 400_000 }, k);
    expect(again.json().paidMinor).toBe(400_000);
    expect(await prisma.invoiceReceipt.count({ where: { invoiceId: a.id } })).toBe(1);
    expect((await payWith(o, b.id, { amountMinor: 400_000 }, k)).statusCode).toBe(409);
  });

  it("never lets payments arriving at the same moment add up to more than the invoice", async () => {
    const o = await A.signup("Musab"); const { order } = await seedOrder(o);
    const inv = (await make(o, order.id, { amountMinor: 1_000_000 })).json();
    const res = await Promise.all(Array.from({ length: 6 }, () => payWith(o, inv.id, { amountMinor: 400_000 })));
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(2);
    expect((await A.call("GET", `/v1/invoices/${inv.id}`, as(o))).json().paidMinor).toBe(800_000);
  });

  it("keeps companies apart and checks permissions", async () => {
    const o = await A.signup("Musab"), other = await A.signup("Rival"); const { order } = await seedOrder(o);
    const inv = (await make(o, order.id, {})).json();
    expect((await A.call("GET", `/v1/invoices/${inv.id}`, as(other))).statusCode).toBe(404);
    expect((await A.call("GET", "/v1/invoices", as(other))).json().items).toEqual([]);
    expect((await A.call("POST", `/v1/invoices/${inv.id}/send`, { ...as(other), body: {} })).statusCode).toBe(404);
    expect((await payWith(other, inv.id, {})).statusCode).toBe(404);
    expect((await A.call("POST", `/v1/invoices/${inv.id}/receipts/reverse`, { ...as(other), body: {} })).statusCode).toBe(404);
    const sup = await A.addMember(o, "supervisor", "Sana");
    expect((await A.call("GET", "/v1/invoices", as(sup))).statusCode).toBe(403);
    expect((await A.call("POST", `/v1/invoices/${inv.id}/send`, { ...as(sup), body: {} })).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/invoices")).statusCode).toBe(401);
  });

  it("writes an audit entry for sends, payments and voids", async () => {
    const o = await A.signup("Musab"); const { order } = await seedOrder(o);
    const inv = (await make(o, order.id, {})).json();
    await A.call("POST", `/v1/invoices/${inv.id}/send`, { ...as(o), body: { reminder: true } });
    await payWith(o, inv.id, { amountMinor: 100_000 });
    await A.call("POST", `/v1/invoices/${inv.id}/receipts/reverse`, { ...as(o), body: {} });
    const actions = (await prisma.auditLog.findMany({ where: { entityId: inv.id }, orderBy: { at: "asc" } })).map((l) => l.action);
    expect(actions).toEqual(["invoice.created", "invoice.reminder", "invoice.payment_recorded", "invoice.payment_voided"]);
  });
});
