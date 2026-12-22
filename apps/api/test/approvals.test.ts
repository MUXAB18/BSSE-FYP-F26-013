import { randomUUID } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApprovalsService } from "../src/approvals.service";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, svc: ApprovalsService;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); svc = new ApprovalsService(prisma); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));

const as = (w: Who) => ({ token: w.token, org: w.orgId });
const T0 = Date.parse("2027-03-10T09:00:00Z");
const at = (h: number) => () => new Date(T0 + h * 3_600_000);

/** A company with an owner, two managers, two supervisors and a worker, and one order, one customer, one stage with an evidence entry. */
async function team() {
  const owner = await A.signup("Musab", `owner-${randomUUID().slice(0, 6)}@example.test`);
  const tag = randomUUID().slice(0, 5);
  const mgr = await A.addMember(owner, "manager", `Mgr${tag}`), mgr2 = await A.addMember(owner, "manager", `MgrTwo${tag}`);
  const sup = await A.addMember(owner, "supervisor", `Sup${tag}`), sup2 = await A.addMember(owner, "supervisor", `SupTwo${tag}`);
  const worker = await A.addMember(owner, "worker", `Wrk${tag}`);
  const db = tenantClient(prisma, owner.orgId);
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH" } as never });
  const order = await db.order.create({ data: { customerId: customer.id, code: `EX-${tag}`, currency: "EUR", totalAmountMinor: 4_700_000n, status: "confirmed" } as never });
  const line = await db.orderLine.create({ data: { orderId: order.id, description: "Ball", quantity: 100, unitPriceMinor: 100n } as never });
  const st = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "stitch", nameEn: "Stitching" } as never });
  const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 100, qrToken: `qr-${tag}`, status: "in_progress" } as never });
  const lotStage = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: st.id, status: "in_progress", qtyIn: 100 } as never });
  return { owner, mgr, mgr2, sup, sup2, worker, customer, order, lotStage };
}
type T = Awaited<ReturnType<typeof team>>;
const ask = (w: Who, body: object) => A.call("POST", "/v1/approval-requests", { ...as(w), body });
const orderChange = (t: T, over: object = {}) => ({ kind: "order_change", entityType: "order", entityId: t.order.id, action: "Change the quantity to 1200", title: "Change order quantity", ...over });
const verb = (w: Who, id: string, v: string, body: object = {}) => A.call("POST", `/v1/approval-requests/${id}/${v}`, { ...as(w), body });
const get = (w: Who, id: string) => A.call("GET", `/v1/approval-requests/${id}`, as(w));
const events = async (id: string) => (await prisma.approvalEvent.findMany({ where: { approvalId: id }, orderBy: { at: "asc" } })).map((e) => e.action);

describe("asking for an approval", () => {
  it("records everything the request needs: record, kind, action, requester, reviewer, status, evidence, times", async () => {
    const t = await team();
    const res = await ask(t.sup, { kind: "evidence_verification", entityType: "lot_stage", entityId: t.lotStage.id, action: "Confirm 300 pieces were stitched", title: "Verify stitching evidence",
      summary: "Photos from the line", evidence: [{ kind: "file", label: "Photo 1", ref: "file_123" }], assigneeUserId: t.sup2.userId, expiresInHours: 48 });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    expect(r).toMatchObject({ kind: "evidence_verification", entityType: "lot_stage", entityId: t.lotStage.id, action: "Confirm 300 pieces were stitched", status: "pending", requesterUserId: t.sup.userId,
      assigneeUserId: t.sup2.userId, source: "user", decidedAt: null, evidence: [{ kind: "file", label: "Photo 1", ref: "file_123" }], escalationLevel: 0 });
    expect(Date.parse(r.expiresAt) - Date.parse(r.createdAt)).toBeCloseTo(48 * 3_600_000, -4);
    expect(await events(r.id)).toEqual(["created"]);
  });

  it("supports every kind of approval the business needs, each about the right kind of record", async () => {
    const t = await team();
    const db = tenantClient(prisma, t.owner.orgId);
    const report = await db.report.create({ data: { customerId: t.customer.id, kind: "stage", trigger: "x", template: "Hello", facts: {}, status: "pending_approval" } as never }).catch(() => null);
    const cases: [string, string, string][] = [
      ["order_creation", "order", t.order.id], ["order_change", "order", t.order.id], ["delivery_date_change", "order", t.order.id], ["buyer_approval", "customer", t.customer.id],
      ["evidence_verification", "lot_stage", t.lotStage.id], ["invoice_generation", "order", t.order.id], ["high_risk_action", "customer", t.customer.id],
      ...(report ? [["generated_report", "report", report.id], ["ai_buyer_message", "report", report.id]] as [string, string, string][] : []),
    ];
    for (const [kind, entityType, entityId] of cases) {
      const r = await ask(t.owner, { kind, entityType, entityId, action: `Do the ${kind}`, title: kind });
      expect(r.statusCode, `${kind}: ${r.body}`).toBe(201);
    }
    expect(report, "report fixture").not.toBeNull();
  });

  it("refuses a kind that is not about that kind of record, and a record from another company", async () => {
    const t = await team(), other = await team();
    expect((await ask(t.owner, { kind: "invoice_generation", entityType: "lot_stage", entityId: t.lotStage.id, action: "x", title: "x" })).statusCode).toBe(400);
    const foreign = await ask(t.owner, orderChange(t, { entityId: other.order.id }));
    expect(foreign.statusCode).toBe(404);
    expect((await ask(t.owner, orderChange(t, { entityId: randomUUID() }))).statusCode).toBe(404);
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it("needs approvals.request: a worker cannot ask; unknown fields are refused", async () => {
    const t = await team();
    expect((await ask(t.worker, orderChange(t))).statusCode).toBe(403);
    expect((await ask(t.owner, orderChange(t, { status: "approved" }))).statusCode).toBe(400);
    expect((await ask(t.owner, orderChange(t, { assigneeUserId: t.sup.userId, assigneeRole: "manager" }))).statusCode).toBe(400);
  });

  it("will not name a reviewer who could not decide it, or the person asking, or a stranger", async () => {
    const t = await team(), other = await team();
    const a = await ask(t.mgr, orderChange(t, { assigneeRole: "supervisor" }));
    expect(a.statusCode).toBe(422); expect(a.json().detail ?? a.body).toMatch(/cannot approve order change/i);
    expect((await ask(t.mgr, orderChange(t, { assigneeUserId: t.sup.userId }))).statusCode).toBe(422);        // a supervisor holds no orders.write
    expect((await ask(t.mgr, orderChange(t, { assigneeUserId: t.mgr.userId }))).statusCode).toBe(422);          // not yourself
    expect((await ask(t.mgr, orderChange(t, { assigneeUserId: other.mgr.userId }))).statusCode).toBe(422);     // not someone from another company
  });

  it("allows one open request per kind and record, and an idempotency key returns the first", async () => {
    const t = await team();
    const first = await ask(t.mgr, orderChange(t, { idempotencyKey: "k-1" }));
    expect(first.statusCode).toBe(201);
    const again = await ask(t.mgr, orderChange(t, { idempotencyKey: "k-1" }));
    expect(again.json().id).toBe(first.json().id);
    expect((await ask(t.mgr, orderChange(t))).statusCode).toBe(409);
    const [x, y, z] = await Promise.all([1, 2, 3].map(() => ask(t.owner, orderChange(t, { kind: "delivery_date_change", action: "Move the date" }))));
    expect([x, y, z].map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
  });

  it("writes an event other automation can start from, with no free text in it", async () => {
    const t = await team();
    const r = (await ask(t.mgr, orderChange(t, { summary: "private words about the buyer" }))).json();
    const row = await prisma.outbox.findFirstOrThrow({ where: { topic: "approval.requested", aggregateId: r.id } });
    expect(row.payload).toEqual({ approvalId: r.id, kind: "order_change", entityType: "order", entityId: t.order.id, source: "user", assigneeRole: "manager" });
  });
});

describe("who can decide", () => {
  it("the assigned role can approve, and the decision is recorded with who and when", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { kind: "evidence_verification", entityType: "lot_stage", entityId: t.lotStage.id, action: "Verify" }))).json().id;
    const res = await verb(t.sup2, id, "approve", { comment: "Looks right" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "approved", decidedBy: t.sup2.userId, decisionComment: "Looks right" });
    expect(res.json().decidedAt).toBeTruthy();
    expect(await events(id)).toEqual(["created", "approved"]);
    const out = await prisma.outbox.findFirstOrThrow({ where: { topic: "approval.decided", aggregateId: id } });
    expect(out.payload).toMatchObject({ outcome: "approved", kind: "evidence_verification" });
  });

  it("nobody approves their own request, even an owner", async () => {
    const t = await team();
    const id = (await ask(t.mgr, orderChange(t))).json().id;
    const own = await verb(t.mgr, id, "approve");
    expect(own.statusCode).toBe(403); expect(own.body).toMatch(/yourself/);
    const ownerOwn = (await ask(t.owner, { kind: "high_risk_action", entityType: "customer", entityId: t.customer.id, action: "x", title: "x" })).json().id;
    expect((await verb(t.owner, ownerOwn, "approve")).statusCode).toBe(403);
    expect((await get(t.owner, id)).json().status).toBe("pending");
  });

  it("a role that cannot do the thing cannot approve it; one that cannot see it gets a 404", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;     // supervisors may ask, and the manager is the reviewer
    expect((await get(t.sup2, id)).statusCode).toBe(404);
    expect((await verb(t.sup2, id, "approve")).statusCode).toBe(404);
    expect((await get(t.sup, id)).statusCode).toBe(200);                                          // the requester sees their own
    expect((await verb(t.worker, id, "approve")).statusCode).toBe(403);                           // no approvals.decide at all
    expect((await verb(t.mgr, id, "approve")).statusCode).toBe(200);
  });

  it("a user-assigned request belongs to that person; a peer cannot decide it, a more senior manager can step in", async () => {
    const t = await team();
    const id = (await ask(t.owner, orderChange(t, { assigneeUserId: t.mgr.userId }))).json().id;
    expect((await verb(t.mgr2, id, "approve")).statusCode).toBe(403);                              // a peer: managers can see it, but it is not theirs to decide
    expect((await get(t.mgr, id)).json().can).toMatchObject({ decide: true });
    expect((await verb(t.mgr, id, "approve")).statusCode).toBe(200);
    const id2 = (await ask(t.sup, orderChange(t, { kind: "delivery_date_change", action: "Move the date", assigneeUserId: t.mgr.userId }))).json().id;
    const asOwner = await verb(t.owner, id2, "approve");                                           // an owner may step in for a manager, and the history says so
    expect(asOwner.statusCode).toBe(200); expect(asOwner.json().decidedBy).toBe(t.owner.userId);
  });

  it("a manager cannot step in for an owner-level request, and high-risk actions go to an owner", async () => {
    const t = await team();
    const id = (await ask(t.sup, { kind: "high_risk_action", entityType: "customer", entityId: t.customer.id, action: "Send 500 messages", title: "Bulk send" })).json().id;
    expect((await get(t.sup, id)).json().assigneeRole).toBe("owner");
    expect((await verb(t.mgr, id, "approve")).statusCode).toBe(403);                              // managers see it, an owner-level decision is not theirs
    expect((await verb(t.owner, id, "approve")).statusCode).toBe(200);
  });

  it("reject and request-changes need a reason, and a decided request cannot be decided again", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    expect((await verb(t.mgr, id, "reject")).statusCode).toBe(400);
    expect((await verb(t.mgr, id, "reject", { comment: "no" })).statusCode).toBe(400);
    expect((await verb(t.mgr, id, "reject", { comment: "Wrong quantity" })).json()).toMatchObject({ status: "rejected", decisionComment: "Wrong quantity" });
    for (const v of ["approve", "reject", "request-changes"]) {
      const again = await verb(t.mgr2, id, v, { comment: "Second thoughts" });
      expect(again.statusCode, v).toBe(409); expect(again.body).toMatch(/already rejected/);
    }
    expect(await events(id)).toEqual(["created", "rejected"]);
  });

  it("request changes, fix and resubmit, then decide", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager", payload: { quantity: 1200 } }))).json().id;
    const sent = await verb(t.mgr, id, "request-changes", { comment: "Make it 1100" });
    expect(sent.json()).toMatchObject({ status: "changes_requested", decisionComment: "Make it 1100" });
    expect((await verb(t.mgr, id, "approve")).statusCode).toBe(409);                              // must be resubmitted first
    expect((await verb(t.sup2, id, "resubmit", {})).statusCode).toBe(404);                        // only the requester (or a manager) can
    const again = await verb(t.sup, id, "resubmit", { comment: "Done", payload: { quantity: 1100 }, extendHours: 24 });
    expect(again.json()).toMatchObject({ status: "pending", decidedAt: null, decidedBy: null, payload: { quantity: 1100 } });
    expect((await verb(t.mgr, id, "approve")).statusCode).toBe(200);
    expect(await events(id)).toEqual(["created", "changes_requested", "resubmitted", "approved"]);
  });

  it("reassign: only the reviewer or someone above can; the new reviewer must be able to decide", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    expect((await verb(t.sup2, id, "reassign", { assigneeUserId: t.mgr2.userId })).statusCode).toBe(404);
    expect((await verb(t.mgr, id, "reassign", { assigneeUserId: t.sup2.userId })).statusCode).toBe(422);   // a supervisor cannot approve an order change
    expect((await verb(t.mgr, id, "reassign", {})).statusCode).toBe(400);
    const moved = await verb(t.mgr, id, "reassign", { assigneeUserId: t.mgr2.userId, comment: "On leave" });
    expect(moved.json()).toMatchObject({ assigneeUserId: t.mgr2.userId, assigneeRole: null });
    expect((await verb(t.mgr, id, "approve")).statusCode).toBe(403);                              // the first manager still sees it (managers see everything) but it is no longer theirs to decide
    expect((await verb(t.mgr2, id, "approve")).statusCode).toBe(200);
    const h = (await get(t.owner, id)).json().history;
    expect(h.map((e: { action: string }) => e.action)).toEqual(["created", "reassigned", "approved"]);
    expect(h[1]).toMatchObject({ comment: "On leave", meta: { from: "manager", to: t.mgr2.userId } });
  });

  it("escalate moves it up one level at a time, extends the deadline, and stops at the top", async () => {
    const t = await team();
    const id = (await ask(t.sup, { kind: "evidence_verification", entityType: "lot_stage", entityId: t.lotStage.id, action: "Verify", title: "Verify", expiresInHours: 2 })).json().id;
    expect((await get(t.sup, id)).json().assigneeRole).toBe("supervisor");
    expect((await verb(t.sup2, id, "escalate", { comment: "Needs a manager" })).json()).toMatchObject({ assigneeRole: "manager", escalationLevel: 1 });
    expect((await verb(t.sup2, id, "approve")).statusCode).toBe(404);                              // a supervisor can no longer decide it
    expect((await verb(t.mgr, id, "escalate")).json()).toMatchObject({ assigneeRole: "owner", escalationLevel: 2 });
    const top = await verb(t.owner, id, "escalate");
    expect(top.statusCode).toBe(409); expect(top.body).toMatch(/most senior/);
    expect((await get(t.owner, id)).json().history.filter((e: { action: string }) => e.action === "escalated")).toHaveLength(2);
  });

  it("cancel: the requester or a manager, only while open", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    expect((await verb(t.mgr2, id, "cancel")).statusCode).toBe(200);                              // managers hold approvals.manage
    expect((await verb(t.sup, id, "cancel")).statusCode).toBe(409);
    const id2 = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    expect((await verb(t.sup2, id2, "cancel")).statusCode).toBe(404);
    expect((await verb(t.sup, id2, "cancel", { comment: "Mistake" })).json()).toMatchObject({ status: "cancelled", decisionComment: "Mistake" });
  });

  it("comments are history, on open requests only", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    expect((await verb(t.mgr, id, "comments", { comment: "Is this from the buyer's PO?" })).statusCode).toBe(200);
    expect((await verb(t.mgr, id, "comments", {})).statusCode).toBe(400);
    await verb(t.mgr, id, "approve");
    expect((await verb(t.mgr, id, "comments", { comment: "late" })).statusCode).toBe(409);
    expect(await events(id)).toEqual(["created", "commented", "approved"]);
  });
});

describe("lists and the walls between people and companies", () => {
  it("a supervisor sees what they asked, what is theirs and what is for their role; a manager sees everything", async () => {
    const t = await team();
    await ask(t.sup, orderChange(t, { assigneeRole: "manager" }));
    await ask(t.mgr, { kind: "evidence_verification", entityType: "lot_stage", entityId: t.lotStage.id, action: "Verify", title: "Verify" });                   // for supervisors
    await ask(t.mgr, { kind: "high_risk_action", entityType: "customer", entityId: t.customer.id, action: "x", title: "x" });                                      // for the owner
    const sees = async (w: Who, q = "") => (await A.call("GET", `/v1/approval-requests${q}`, as(w))).json().items.map((i: { kind: string }) => i.kind).sort();
    expect(await sees(t.sup)).toEqual(["evidence_verification", "order_change"]);
    expect(await sees(t.sup2)).toEqual(["evidence_verification"]);
    expect(await sees(t.mgr2)).toEqual(["evidence_verification", "high_risk_action", "order_change"]);
    expect(await sees(t.sup, "?scope=mine")).toEqual(["evidence_verification"]);
    expect(await sees(t.mgr, "?scope=requested")).toEqual(["evidence_verification", "high_risk_action"]);
    expect(await sees(t.owner, "?status=pending&kind=high_risk_action")).toEqual(["high_risk_action"]);
    expect((await A.call("GET", "/v1/approval-requests", as(t.worker))).statusCode).toBe(403);
  });

  it("pages with a cursor, newest first", async () => {
    const t = await team();
    for (const kind of ["order_change", "delivery_date_change", "order_creation"]) await ask(t.mgr, orderChange(t, { kind }));
    const p1 = (await A.call("GET", "/v1/approval-requests?limit=2", as(t.owner))).json();
    expect(p1.items).toHaveLength(2); expect(p1.nextCursor).toBeTruthy();
    const p2 = (await A.call("GET", `/v1/approval-requests?limit=2&cursor=${p1.nextCursor}`, as(t.owner))).json();
    expect(p2.items).toHaveLength(1); expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items].map((i: { id: string }) => i.id)).size).toBe(3);
  });

  it("another company sees nothing and can change nothing", async () => {
    const a = await team(), b = await team();
    const id = (await ask(a.mgr, orderChange(a))).json().id;
    expect((await get(b.owner, id)).statusCode).toBe(404);
    const bodies: Record<string, object> = { approve: {}, reject: { comment: "hello" }, escalate: {}, cancel: {}, reassign: { assigneeRole: "manager" }, comments: { comment: "hello" } };
    for (const [v, body] of Object.entries(bodies)) expect((await verb(b.owner, id, v, body)).statusCode, v).toBe(404);
    expect((await A.call("GET", "/v1/approval-requests", as(b.owner))).json().items).toEqual([]);
    expect((await get(a.owner, id)).json().status).toBe("pending");
    // the same request id with the other company's header is no use either
    expect((await A.call("GET", `/v1/approval-requests/${id}`, { token: b.owner.token, org: a.owner.orgId })).statusCode).toBeGreaterThanOrEqual(403);
  });

  it("is also fenced by row-level security", async () => {
    const a = await team(), b = await team();
    await ask(a.mgr, orderChange(a)); await ask(b.mgr, orderChange(b));
    await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
    await prisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test`);
    const asApp = <R>(orgId: string | null, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<R>) => prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE exora_app_test`); if (orgId) await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx);
    });
    expect(await asApp(null, (tx) => tx.approvalRequest.count())).toBe(0);
    expect(await asApp(null, (tx) => tx.approvalEvent.count())).toBe(0);
    expect(await asApp(a.owner.orgId, (tx) => tx.approvalRequest.count())).toBe(1);
    expect(await asApp(a.owner.orgId, (tx) => tx.approvalEvent.count())).toBe(1);
    await expect(asApp(a.owner.orgId, (tx) => tx.approvalRequest.create({ data: { orgId: b.owner.orgId, kind: "order_change", entityType: "order", entityId: b.order.id, action: "x", title: "x", expiresAt: new Date() } }))).rejects.toThrow();
  });

  it("history cannot be edited or removed", async () => {
    const t = await team();
    const id = (await ask(t.mgr, orderChange(t))).json().id;
    await expect(prisma.$executeRaw`UPDATE approval_events SET comment = 'edited' WHERE approval_id = ${id}::uuid`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM approval_events WHERE approval_id = ${id}::uuid`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`UPDATE approval_requests SET status = 'approved' WHERE id = ${id}::uuid`).rejects.toThrow();   // decided_at is required with a decision
  });
});

describe("two people deciding at once", () => {
  it("exactly one decision wins, the other is told it is already decided", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    const [a, b] = await Promise.all([verb(t.mgr, id, "approve"), verb(t.mgr2, id, "reject", { comment: "No thanks" })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const final = (await get(t.owner, id)).json();
    expect(["approved", "rejected"]).toContain(final.status);
    expect(final.history.map((e: { action: string }) => e.action).filter((x: string) => x !== "created")).toEqual([final.status]);
    expect(await prisma.outbox.count({ where: { topic: "approval.decided", aggregateId: id } })).toBe(1);
  });

  it("ten at once is still one decision", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => verb(i % 2 ? t.mgr : t.mgr2, id, "approve")));
    expect(res.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(res.filter((r) => r.statusCode === 409)).toHaveLength(9);
    expect(await events(id)).toEqual(["created", "approved"]);
  });

  it("a decision and a cancel racing: one wins; an escalate and an approve racing: both are consistent", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager" }))).json().id;
    const [a, c] = await Promise.all([verb(t.mgr, id, "approve"), verb(t.sup, id, "cancel")]);
    expect([a.statusCode, c.statusCode].sort()).toEqual([200, 409]);
    const id2 = (await ask(t.sup, orderChange(t, { kind: "delivery_date_change", action: "Move", assigneeRole: "manager" }))).json().id;
    const [x, y] = await Promise.all([verb(t.mgr, id2, "escalate"), verb(t.mgr2, id2, "approve")]);
    const row = await prisma.approvalRequest.findFirstOrThrow({ where: { id: id2 } });
    const hist = await events(id2);
    if (row.status === "approved") expect(hist).toEqual(expect.arrayContaining(["created", "approved"])); else expect(row.assigneeRole).toBe("owner");
    expect(hist.filter((h) => h === "approved").length).toBeLessThanOrEqual(1);
    expect([x.statusCode, y.statusCode].every((s) => [200, 403, 404, 409].includes(s))).toBe(true);
  });
});

describe("expiry", () => {
  const raw = (id: string, hoursAgo: number) => prisma.$executeRaw`UPDATE approval_requests SET expires_at = now() - make_interval(hours => ${hoursAgo}) WHERE id = ${id}::uuid`;

  it("a request nobody decided in time expires, with a record and an event, and cannot be decided afterwards", async () => {
    const t = await team();
    svc.now = at(0);
    const r = await svc.create({ orgId: t.owner.orgId, userId: t.sup.userId, role: "supervisor" }, { kind: "order_change", entityType: "order", entityId: t.order.id, action: "x", title: "x", payload: {}, evidence: [], assigneeRole: "manager", expiresInHours: 4, onExpiry: "expire" });
    svc.now = at(3); expect(await svc.expireDue()).toEqual({ expired: 0, escalated: 0 });
    svc.now = at(5); expect(await svc.expireDue()).toEqual({ expired: 1, escalated: 0 });
    const row = await prisma.approvalRequest.findFirstOrThrow({ where: { id: r.id } });
    expect(row).toMatchObject({ status: "expired", decidedBy: null }); expect(row.decidedAt).toEqual(at(5)());
    expect(await events(r.id)).toEqual(["created", "expired"]);
    expect(await prisma.outbox.findFirst({ where: { topic: "approval.decided", aggregateId: r.id } }).then((o) => o?.payload)).toMatchObject({ outcome: "expired" });
    expect(await svc.expireDue()).toEqual({ expired: 0, escalated: 0 });                              // running it again does nothing
    await expect(svc.decide({ orgId: t.owner.orgId, userId: t.mgr.userId, role: "manager" }, r.id, "approved")).rejects.toThrow(/already expired/);
  });

  it("is enforced the moment someone looks, even if the job has not run", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager", expiresInHours: 1 }))).json().id;
    await raw(id, 2);
    const late = await verb(t.mgr, id, "approve");
    expect(late.statusCode).toBe(409); expect(late.body).toMatch(/already expired/);
    expect((await get(t.mgr, id)).json()).toMatchObject({ status: "expired" });
    expect(await events(id)).toEqual(["created", "expired"]);
  });

  it("listing settles expired requests too", async () => {
    const t = await team();
    const id = (await ask(t.sup, orderChange(t, { assigneeRole: "manager", expiresInHours: 1 }))).json().id;
    await raw(id, 3);
    const items = (await A.call("GET", "/v1/approval-requests?status=pending", as(t.owner))).json().items;
    expect(items).toEqual([]);
    expect((await A.call("GET", "/v1/approval-requests?status=expired", as(t.owner))).json().items.map((i: { id: string }) => i.id)).toEqual([id]);
  });

  it("with 'escalate on expiry' it moves up a level each time, then expires at the top", async () => {
    const t = await team();
    svc.now = at(0);
    const who = { orgId: t.owner.orgId, userId: t.sup.userId, role: "supervisor" as const };
    const r = await svc.create(who, { kind: "evidence_verification", entityType: "lot_stage", entityId: t.lotStage.id, action: "Verify", title: "Verify", payload: {}, evidence: [], expiresInHours: 2, onExpiry: "escalate" });
    expect(r.assigneeRole).toBe("supervisor");
    svc.now = at(3); expect(await svc.expireDue()).toEqual({ expired: 0, escalated: 1 });
    expect(await prisma.approvalRequest.findFirstOrThrow({ where: { id: r.id } })).toMatchObject({ status: "pending", assigneeRole: "manager", escalationLevel: 1 });
    svc.now = at(3 + 25); expect(await svc.expireDue()).toEqual({ expired: 0, escalated: 1 });
    expect(await prisma.approvalRequest.findFirstOrThrow({ where: { id: r.id } })).toMatchObject({ assigneeRole: "owner", escalationLevel: 2 });
    svc.now = at(3 + 25 + 25); expect(await svc.expireDue()).toEqual({ expired: 1, escalated: 0 });
    expect(await events(r.id)).toEqual(["created", "escalated", "escalated", "expired"]);
    const esc = await prisma.approvalEvent.findMany({ where: { approvalId: r.id, action: "escalated" }, orderBy: { at: "asc" } });
    expect(esc.map((e) => e.meta)).toMatchObject([{ from: "supervisor", to: "manager", auto: true, level: 1 }, { from: "manager", to: "owner", auto: true, level: 2 }]);
  });

  it("two expiry jobs at once handle each request once", async () => {
    const t = await team();
    svc.now = at(0);
    const who = { orgId: t.owner.orgId, userId: t.sup.userId, role: "supervisor" as const };
    const r = await svc.create(who, { kind: "order_change", entityType: "order", entityId: t.order.id, action: "x", title: "x", payload: {}, evidence: [], assigneeRole: "manager", expiresInHours: 1, onExpiry: "expire" });
    svc.now = at(2);
    const runs = await Promise.all([svc.expireDue(), svc.expireDue(), svc.expireDue()]);
    expect(runs.reduce((n, x) => n + x.expired, 0)).toBe(1);
    expect(await events(r.id)).toEqual(["created", "expired"]);
    expect(await prisma.outbox.count({ where: { topic: "approval.decided", aggregateId: r.id } })).toBe(1);
  });

  it("the job works across companies, or for one company only", async () => {
    const a = await team(), b = await team();
    svc.now = at(0);
    const mk = (t: T) => svc.create({ orgId: t.owner.orgId, userId: t.sup.userId, role: "supervisor" }, { kind: "order_change", entityType: "order", entityId: t.order.id, action: "x", title: "x", payload: {}, evidence: [], assigneeRole: "manager", expiresInHours: 1, onExpiry: "expire" });
    const ra = await mk(a), rb = await mk(b);
    svc.now = at(2);
    expect(await svc.expireDue({ orgId: a.owner.orgId })).toEqual({ expired: 1, escalated: 0 });
    expect((await prisma.approvalRequest.findFirstOrThrow({ where: { id: rb.id } })).status).toBe("pending");
    expect(await svc.expireDue()).toEqual({ expired: 1, escalated: 0 });
    expect((await prisma.approvalRequest.findFirstOrThrow({ where: { id: ra.id } })).status).toBe("expired");
  });

  it("resubmitting after changes were requested gives a fresh deadline; a request waiting for changes does not expire", async () => {
    const t = await team();
    svc.now = at(0);
    const who = { orgId: t.owner.orgId, userId: t.sup.userId, role: "supervisor" as const };
    const r = await svc.create(who, { kind: "order_change", entityType: "order", entityId: t.order.id, action: "x", title: "x", payload: {}, evidence: [], assigneeRole: "manager", expiresInHours: 1, onExpiry: "expire" });
    await svc.decide({ orgId: t.owner.orgId, userId: t.mgr.userId, role: "manager" }, r.id, "changes_requested", "Fix it");
    svc.now = at(100); expect(await svc.expireDue()).toEqual({ expired: 0, escalated: 0 });
    const again = await svc.resubmit(who, r.id, { extendHours: 6 });
    expect(Date.parse(again.expiresAt)).toBe(at(106)().getTime());
  });
});
