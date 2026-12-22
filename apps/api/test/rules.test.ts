import { randomUUID } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { rules as R } from "@exora/domain";
import { BUSINESS_EVENTS } from "@exora/workflow";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApprovalsService } from "../src/approvals.service";
import { InvoicesService } from "../src/invoices.service";
import { RulesService } from "../src/rules.service";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, approvals: ApprovalsService, invoices: InvoicesService, svc: RulesService, apiRules: RulesService;
const NOW = new Date("2027-03-10T12:00:00Z");
beforeAll(async () => {
  rig = await startRig(); prisma = rig.prisma; A = api(rig);
  approvals = new ApprovalsService(prisma); invoices = new InvoicesService(prisma); svc = new RulesService(prisma, approvals, invoices);
  apiRules = rig.app.get(RulesService);
});
afterAll(() => stopRig(rig));
beforeEach(() => { svc.now = () => NOW; apiRules.now = () => NOW; return reset(rig); });
const as = (w: Who) => ({ token: w.token, org: w.orgId });

async function world() {
  const tag = randomUUID().slice(0, 5);
  const owner = await A.signup("Musab", `owner-${tag}@example.test`);
  const mgr = await A.addMember(owner, "manager", `Mgr${tag}`), sup = await A.addMember(owner, "supervisor", `Sup${tag}`), sup2 = await A.addMember(owner, "supervisor", `SupTwo${tag}`);
  const db = tenantClient(prisma, owner.orgId);
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH" } as never });
  const order = await db.order.create({ data: { customerId: customer.id, code: `EX-${tag}`, currency: "EUR", totalAmountMinor: 4_700_000n, status: "in_production", promisedShipDate: new Date("2027-03-08") } as never });
  const line = await db.orderLine.create({ data: { orderId: order.id, description: "Ball", quantity: 100, unitPriceMinor: 100n } as never });
  const s1 = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "cut", nameEn: "Cutting" } as never });
  const s2 = await db.orderStage.create({ data: { orderLineId: line.id, seq: 2, code: "stitch", nameEn: "Stitching" } as never });
  const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 100, qrToken: `qr-${tag}`, status: "in_progress" } as never });
  const doneStage = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: s1.id, status: "done", qtyIn: 100, qtyDone: 100, startedAt: new Date("2027-02-20T08:00:00Z"), completedAt: new Date("2027-03-01T08:00:00Z") } as never });
  const stage = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: s2.id, status: "in_progress", qtyIn: 100, qtyDone: 40, startedAt: new Date("2027-03-01T08:00:00Z") } as never });
  return { owner, mgr, sup, sup2, customer, order, stage, doneStage, tag };
}
type W = Awaited<ReturnType<typeof world>>;
const memberWho = (w: Who, role: "owner" | "manager" | "supervisor") => ({ orgId: w.orgId, userId: w.userId, role });

const RISK = {
  when: { all: [{ fact: "stage.status", op: "ne", value: "done" }, { fact: "order.shipped", op: "eq", value: false }, { fact: "order.daysToShip", op: "lt", value: 0 }] },
  then: [{ type: "raise_event", topic: "delivery.risk_detected", severity: "high", message: "{{order.code}}: {{stage.name}} is {{order.daysToShip}} days past the ship date" }],
};
const EVIDENCE_AND_ROOM = [{ fact: "evidence.verifiedCount", op: "gte", value: 1 }, { fact: "order.uninvoicedMinor", op: "gt", value: 0 }];
const ORDER_ALERT = [{ type: "raise_event", topic: "delivery.risk_detected", severity: "low", message: "{{order.code}} needs a look" }];
const INV_AUTO = {
  when: { all: [...EVIDENCE_AND_ROOM, { fact: "customer.invoiceMode", op: "eq", value: "auto_draft" }] },
  then: [{ type: "create_invoice_draft", label: "Milestone {{order.code}}", amount: { fromFact: "order.uninvoicedMinor", percent: 30 }, beforeShipment: true }],
};
const INV_ASK = {
  when: { all: [...EVIDENCE_AND_ROOM, { fact: "customer.invoiceMode", op: "eq", value: "approve_first" }] },
  then: [{ type: "request_approval", kind: "invoice_generation", entity: "self", action: "Invoice 30% of {{order.code}}", title: "Invoice milestone", assigneeRole: "manager", expiresInHours: 48 }],
};

const post = (w: Who, url: string, body: object = {}) => A.call("POST", url, { ...as(w), body });
async function addRule(w: Who, ruleSet: string, name: string, definition: object, priority = 100) {
  const r = await post(w, "/v1/rules", { ruleSet, name, definition, priority });
  if (r.statusCode !== 201) throw new Error(`create rule failed: ${r.body}`);
  return r.json() as { id: string; activeVersionNo: number | null };
}
async function switchOn(w: Who, ruleSet: string, name: string, definition: object, priority = 100) {
  const r = await addRule(w, ruleSet, name, definition, priority);
  const a = await post(w, `/v1/rules/${r.id}/activate`);
  if (a.statusCode !== 200) throw new Error(`activate failed: ${a.body}`);
  return r.id;
}
async function verifyEvidence(t: W) {
  const r = await approvals.create(memberWho(t.sup, "supervisor"), { kind: "evidence_verification", entityType: "lot_stage", entityId: t.stage.id, action: "Verify stitching", title: "Verify", payload: {}, evidence: [], expiresInHours: 24, onExpiry: "expire" });
  await approvals.decide(memberWho(t.sup2, "supervisor"), r.id, "approved", "ok");
}
const setMode = (w: Who, customerId: string, mode: string) => A.call("PUT", `/v1/customers/${customerId}/invoice-mode`, { ...as(w), body: { mode } });
const events = (orgId: string, topic = "delivery.risk_detected") => prisma.outbox.findMany({ where: { orgId, topic }, orderBy: { id: "asc" } });

describe("writing and switching on rules", () => {
  it("shows what rules can look at, to those who may write them", async () => {
    const t = await world();
    const r = await A.call("GET", "/v1/rule-sets", as(t.mgr));
    expect(r.statusCode).toBe(200);
    expect(r.json().items.map((s: { name: string }) => s.name)).toEqual(["production_stage", "order"]);
    expect(r.json().items[0].facts.fields.order.fields.daysToShip).toEqual({ t: "number", nullable: true });
    expect(r.json().actions).toEqual(["raise_event", "request_approval", "create_invoice_draft"]);
    expect((await A.call("GET", "/v1/rule-sets", as(t.sup))).statusCode).toBe(403);
  });

  it("validates without saving, and says where the problem is", async () => {
    const t = await world();
    const ok = await post(t.mgr, "/v1/rules/validate", { ruleSet: "production_stage", definition: RISK });
    expect(ok.json()).toEqual({ ok: true, issues: [] });
    const bad = await post(t.mgr, "/v1/rules/validate", { ruleSet: "production_stage", definition: { when: { all: [{ fact: "stage.colour", op: "eq", value: "red" }, { fact: "order.daysToShip", op: "gt", value: "soon" }] }, then: RISK.then } });
    expect(bad.json().ok).toBe(false);
    expect(bad.json().issues).toEqual([
      { path: "when.all[0].fact", message: expect.stringMatching(/Unknown fact "stage.colour"/) },
      { path: "when.all[1].value", message: "Expected a number" },
    ]);
    expect(await prisma.businessRule.count()).toBe(0);
  });

  it("refuses to save a rule with problems, and anything that looks like code is only ever text", async () => {
    const t = await world();
    const bad = await post(t.mgr, "/v1/rules", { ruleSet: "order", name: "Broken", definition: { when: { fact: "order.nope", op: "eq", value: 1 }, then: RISK.then } });
    expect(bad.statusCode).toBe(422); expect(bad.json().issues?.[0]?.path ?? bad.body).toMatch(/when/);
    for (const definition of [
      { when: "order.shipped == false", then: RISK.then },
      { when: { fact: "order.code", op: "eq", value: "x" }, then: [{ type: "run_script", code: "process.exit(1)" }] },
      { when: { fact: "constructor.constructor", op: "eq", value: "x" }, then: RISK.then },
      { when: { fact: "order.code", op: "matches", value: "(a+)+$" }, then: RISK.then },
      { when: { fact: "order.code", op: "eq", value: "x" }, then: RISK.then, onMatch: "require('child_process')" },
    ]) expect((await post(t.mgr, "/v1/rules", { ruleSet: "order", name: `R${randomUUID().slice(0, 6)}`, definition })).statusCode, JSON.stringify(definition)).toBeGreaterThanOrEqual(400);
    expect(await prisma.businessRule.count()).toBe(0);
    const text = await addRule(t.mgr, "order", "Text is text", { when: { fact: "order.code", op: "eq", value: "process.exit(1); //" }, then: ORDER_ALERT });
    expect(text.id).toBeTruthy();
  });

  it("a new rule is off; names are unique in a set; supervisors and workers cannot write rules", async () => {
    const t = await world();
    const r = await addRule(t.mgr, "production_stage", "Delivery risk", RISK);
    expect(r.activeVersionNo).toBeNull();
    expect((await post(t.mgr, "/v1/rules", { ruleSet: "production_stage", name: "Delivery risk", definition: RISK })).statusCode).toBe(409);
    expect((await post(t.sup, "/v1/rules", { ruleSet: "production_stage", name: "Mine", definition: RISK })).statusCode).toBe(403);
    expect((await post(t.sup, `/v1/rules/${r.id}/activate`)).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/rules", as(t.sup))).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/rules", as(t.owner))).json().items).toHaveLength(1);
  });

  it("keeps every version; editing adds one, and the one that is on does not change until you switch", async () => {
    const t = await world();
    const id = await switchOn(t.mgr, "production_stage", "Delivery risk", RISK, 100);
    const v2 = RISK.then.map((a) => ({ ...a, severity: "low" }));
    const added = await post(t.mgr, `/v1/rules/${id}/versions`, { definition: { ...RISK, then: v2 }, note: "Soften it", priority: 50 });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ activeVersionNo: 1, latestVersionNo: 2, priority: 100 });
    expect(added.json().versions.map((v: { versionNo: number }) => v.versionNo)).toEqual([2, 1]);
    const on2 = await post(t.mgr, `/v1/rules/${id}/activate`, { versionNo: 2 });
    expect(on2.json()).toMatchObject({ activeVersionNo: 2, activatedBy: t.mgr.userId, priority: 50 });
    expect((await post(t.mgr, `/v1/rules/${id}/activate`, { versionNo: 1 })).json().activeVersionNo).toBe(1);        // roll back
    expect((await post(t.mgr, `/v1/rules/${id}/activate`, { versionNo: 9 })).statusCode).toBe(404);
    const off = await post(t.mgr, `/v1/rules/${id}/deactivate`);
    expect(off.json()).toMatchObject({ activeVersionNo: null, activatedBy: null });
    await expect(prisma.$executeRaw`UPDATE business_rule_versions SET priority = 1 WHERE rule_id = ${id}::uuid`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM business_rule_versions WHERE rule_id = ${id}::uuid`).rejects.toThrow(/append-only/);
    expect((await prisma.auditLog.findMany({ where: { entity: "business_rule", entityId: id }, orderBy: { id: "asc" } })).map((a) => a.action))
      .toEqual(["rule.created", "rule.activated", "rule.version_added", "rule.activated", "rule.activated", "rule.deactivated"]);
  });

  it("checks a rule again at the moment it is switched on, whatever got into storage", async () => {
    const t = await world();
    const r = await addRule(t.mgr, "order", "Sneaky", { when: { fact: "order.code", op: "eq", value: "x" }, then: ORDER_ALERT });
    await prisma.$executeRaw`INSERT INTO business_rule_versions (id, org_id, rule_id, version_no, priority, definition) VALUES (gen_random_uuid(), ${t.owner.orgId}::uuid, ${r.id}::uuid, 2, 100, '{"when":{"fact":"order.secret","op":"eq","value":1},"then":[{"type":"raise_event","topic":"delivery.risk_detected","severity":"low","message":"m"}]}'::jsonb)`;
    const a = await post(t.mgr, `/v1/rules/${r.id}/activate`, { versionNo: 2 });
    expect(a.statusCode).toBe(422); expect(a.json().errors.join()).toMatch(/Unknown fact "order.secret"/);
    expect((await A.call("GET", `/v1/rules/${r.id}`, as(t.mgr))).json().activeVersionNo).toBeNull();
  });

  it("finds rules that would collide, and lets exclusive ones, or ordered ones, coexist", async () => {
    const t = await world();
    await switchOn(t.mgr, "order", "Draft when auto", INV_AUTO);
    await switchOn(t.mgr, "order", "Ask when approve-first", INV_ASK);                                       // exclusive on the buyer's setting: fine
    const wide = { when: { all: EVIDENCE_AND_ROOM }, then: INV_AUTO.then };
    const clash = await addRule(t.mgr, "order", "Draft always", wide);
    const res = await post(t.mgr, `/v1/rules/${clash.id}/activate`);
    expect(res.statusCode).toBe(409);
    expect(res.json().conflicts.map((c: { name: string }) => c.name).sort()).toEqual(["Ask when approve-first", "Draft when auto"]);
    const first = await addRule(t.mgr, "order", "Draft always, first", { ...wide, stopOnMatch: true }, 10);   // earlier and ends the run: nothing doubles
    expect((await post(t.mgr, `/v1/rules/${first.id}/activate`)).statusCode).toBe(200);
    expect(await prisma.businessRule.count({ where: { activeVersionNo: { not: null } } })).toBe(3);
  });
});

describe("example 1: a late stage on an unshipped order raises a delivery-risk event", () => {
  it("raises it once, with the facts filled in, and only for records that match", async () => {
    const t = await world();
    const id = await switchOn(t.mgr, "production_stage", "Delivery risk", RISK);
    const r = await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id);
    expect(r.matched).toEqual(["Delivery risk"]);
    expect(r.applied).toMatchObject([{ outcome: "done", action: "raise_event" }]);
    const ev = await events(t.owner.orgId);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toEqual({ ruleId: id, ruleName: "Delivery risk", ruleSet: "production_stage", entityType: "lot_stage", entityId: t.stage.id, orderId: t.order.id, orderCode: t.order.code, severity: "high", message: `${t.order.code}: Stitching is -2 days past the ship date` });
    expect((await svc.evaluateEntity(t.owner.orgId, "production_stage", t.doneStage.id)).matched).toEqual([]);           // that stage is finished
    expect((await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id)).applied).toMatchObject([{ outcome: "already" }]);
    expect(await events(t.owner.orgId)).toHaveLength(1);
    const firings = await A.call("GET", `/v1/rules/${id}/firings`, as(t.mgr));
    expect(firings.json().items).toMatchObject([{ outcome: "done", action: "raise_event", entityKey: `lot_stage:${t.stage.id}`, versionNo: 1 }]);
    expect(BUSINESS_EVENTS.map((e) => e.topic)).toContain("delivery.risk_detected");
  });

  it("does nothing once the order has shipped, or while the date is still ahead", async () => {
    const t = await world();
    await switchOn(t.mgr, "production_stage", "Delivery risk", RISK);
    const db = tenantClient(prisma, t.owner.orgId);
    await db.order.updateMany({ where: { id: t.order.id }, data: { promisedShipDate: new Date("2027-03-20") } as never });
    expect((await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id)).matched).toEqual([]);
    await db.order.updateMany({ where: { id: t.order.id }, data: { promisedShipDate: new Date("2027-03-08"), status: "shipped" } as never });
    expect((await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id)).matched).toEqual([]);
    expect(await events(t.owner.orgId)).toHaveLength(0);
  });

  it("'daily' rules act again on a new day, 'once' rules never do", async () => {
    const t = await world();
    await switchOn(t.mgr, "production_stage", "Every day", { ...RISK, dedupe: "daily" });
    await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id);
    await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id);
    expect(await events(t.owner.orgId)).toHaveLength(1);
    await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id, { now: new Date(NOW.getTime() + 86_400_000) });
    expect(await events(t.owner.orgId)).toHaveLength(2);
  });

  it("the sweep finds the records by itself, and a second sweep adds nothing", async () => {
    const t = await world();
    await switchOn(t.mgr, "production_stage", "Delivery risk", RISK);
    const s1 = await svc.sweepAll();
    expect(s1).toMatchObject({ orgs: 1, checked: 1, applied: 1, errors: 0 });       // the finished stage is not looked at
    expect(await svc.sweepAll()).toMatchObject({ checked: 1, applied: 0 });
    expect(await events(t.owner.orgId)).toHaveLength(1);
  });

  it("several sweeps at once still act once", async () => {
    const t = await world();
    await switchOn(t.mgr, "production_stage", "Delivery risk", RISK);
    await Promise.all(Array.from({ length: 5 }, () => svc.sweepOrg(t.owner.orgId)));
    expect(await events(t.owner.orgId)).toHaveLength(1);
    expect(await prisma.ruleFiring.count()).toBe(1);
  });

  it("an earlier rule that stops the run keeps a later one from also acting", async () => {
    const t = await world();
    await switchOn(t.mgr, "production_stage", "First", { ...RISK, stopOnMatch: true }, 10);
    await switchOn(t.mgr, "production_stage", "Second", { ...RISK, then: [{ ...RISK.then[0]!, severity: "low" }] }, 20);
    const r = await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id);
    expect(r.matched).toEqual(["First"]); expect(r.skipped).toEqual(["Second"]);
    expect((await events(t.owner.orgId)).map((e) => (e.payload as { ruleName: string }).ruleName)).toEqual(["First"]);
  });
});

describe("example 2: verified evidence and room to invoice, then draft or ask, by the buyer's setting", () => {
  it("drafts the invoice through the invoice service when the buyer allows it", async () => {
    const t = await world();
    const autoId = await switchOn(t.mgr, "order", "Draft when auto", INV_AUTO);
    await switchOn(t.mgr, "order", "Ask when approve-first", INV_ASK);
    expect((await setMode(t.sup, t.customer.id, "auto_draft")).statusCode).toBe(403);
    expect((await setMode(t.mgr, t.customer.id, "sometimes")).statusCode).toBe(400);
    expect((await setMode(t.mgr, t.customer.id, "auto_draft")).json()).toEqual({ customerId: t.customer.id, invoiceMode: "auto_draft" });

    expect((await svc.evaluateEntity(t.owner.orgId, "order", t.order.id)).matched).toEqual([]);          // no verified evidence yet
    await verifyEvidence(t);
    const r = await svc.evaluateEntity(t.owner.orgId, "order", t.order.id);
    expect(r.matched).toEqual(["Draft when auto"]);
    expect(r.applied).toMatchObject([{ outcome: "done", action: "create_invoice_draft", message: expect.stringMatching(/Drafted INV-/) }]);
    const inv = await prisma.invoice.findMany({ where: { orderId: t.order.id } });
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ label: `Milestone ${t.order.code}`, amountMinor: 1_410_000n, beforeShipment: true, seq: 1 });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "invoice.created", entityId: inv[0]!.id } });
    expect(audit.actorUserId).toBe(t.mgr.userId);                                                          // it acted as the person who switched it on
    expect(audit.meta).toMatchObject({ idempotencyKey: expect.stringContaining(`rule:${autoId}:`) });
    expect(await prisma.approvalRequest.count()).toBe(1);                                                  // only the evidence approval: the ask-rule did not fire
    expect((await svc.evaluateEntity(t.owner.orgId, "order", t.order.id)).applied).toMatchObject([{ outcome: "already" }]);
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("asks a person instead when the buyer wants to approve first", async () => {
    const t = await world();
    const askId = await switchOn(t.mgr, "order", "Ask when approve-first", INV_ASK);
    await switchOn(t.mgr, "order", "Draft when auto", INV_AUTO);
    await verifyEvidence(t);
    const r = await svc.evaluateEntity(t.owner.orgId, "order", t.order.id);
    expect(r.matched).toEqual(["Ask when approve-first"]);
    expect(await prisma.invoice.count()).toBe(0);
    const req = await prisma.approvalRequest.findFirstOrThrow({ where: { kind: "invoice_generation" } });
    expect(req).toMatchObject({ entityType: "order", entityId: t.order.id, source: "rule", sourceRef: askId, requesterUserId: null, assigneeRole: "manager", status: "pending", action: `Invoice 30% of ${t.order.code}` });
    expect(req.payload).toMatchObject({ ruleId: askId, ruleName: "Ask when approve-first", ruleVersion: 1 });
    // a rule is not a person: the manager who switched it on can answer what it asked
    const ok = await post(t.mgr, `/v1/approval-requests/${req.id}/approve`, { comment: "Go ahead" });
    expect(ok.statusCode).toBe(200);
    expect((await svc.evaluateEntity(t.owner.orgId, "order", t.order.id)).applied).toMatchObject([{ outcome: "already" }]);
    expect(await prisma.approvalRequest.count({ where: { kind: "invoice_generation" } })).toBe(1);
    expect(await prisma.outbox.count({ where: { topic: "approval.decided" } })).toBe(2);                   // the evidence one and this one
  });

  it("never gets around the invoice service's own checks", async () => {
    const t = await world();
    await switchOn(t.mgr, "order", "Too big", { when: { all: EVIDENCE_AND_ROOM }, then: [{ type: "create_invoice_draft", label: "Too much", amount: { fixedMinor: 9_000_000 }, beforeShipment: false }] });
    await verifyEvidence(t);
    const first = await svc.evaluateEntity(t.owner.orgId, "order", t.order.id);
    expect(first.applied).toMatchObject([{ outcome: "failed", message: expect.stringMatching(/exceed|order/i) }]);
    expect(await prisma.invoice.count()).toBe(0);
    // it retries a failed action, but only a few times
    for (let i = 0; i < 4; i++) await svc.evaluateEntity(t.owner.orgId, "order", t.order.id);
    const row = await prisma.ruleFiring.findFirstOrThrow({});
    expect(row.outcome).toBe("failed"); expect((row.detail as { attempts: number }).attempts).toBe(3);
    expect(await prisma.invoice.count()).toBe(0);
  });

  it("an amount that works out to nothing drafts nothing", async () => {
    const t = await world();
    await switchOn(t.mgr, "order", "Tiny", { when: { all: EVIDENCE_AND_ROOM }, then: [{ type: "create_invoice_draft", label: "Zero", amount: { fromFact: "order.paidMinor", percent: 50 }, beforeShipment: false }] });
    await verifyEvidence(t);
    expect((await svc.evaluateEntity(t.owner.orgId, "order", t.order.id)).applied).toMatchObject([{ outcome: "skipped" }]);
    expect(await prisma.invoice.count()).toBe(0);
  });

  it("acts only with the permissions of the person who switched it on, and stops if they leave or lose them", async () => {
    const t = await world();
    await switchOn(t.mgr, "order", "Draft when approve-first too", { ...INV_AUTO, when: { all: [...EVIDENCE_AND_ROOM] } });
    await verifyEvidence(t);
    await prisma.membership.updateMany({ where: { orgId: t.owner.orgId, userId: t.mgr.userId }, data: { role: "supervisor" } });
    const lost = await svc.evaluateEntity(t.owner.orgId, "order", t.order.id);
    expect(lost.applied).toMatchObject([{ outcome: "failed", message: expect.stringMatching(/no longer holds "orders.write"/) }]);
    await prisma.membership.updateMany({ where: { orgId: t.owner.orgId, userId: t.mgr.userId }, data: { role: "manager", status: "suspended" } });
    const gone = await svc.evaluateEntity(t.owner.orgId, "order", t.order.id);
    expect(gone.applied).toMatchObject([{ outcome: "failed", message: expect.stringMatching(/no longer on the team/) }]);
    expect(await prisma.invoice.count()).toBe(0);
    await prisma.membership.updateMany({ where: { orgId: t.owner.orgId, userId: t.mgr.userId }, data: { status: "active" } });   // back on the team: the next attempt works
    expect((await svc.evaluateEntity(t.owner.orgId, "order", t.order.id)).applied).toMatchObject([{ outcome: "done" }]);
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("many sweeps at once draft one invoice", async () => {
    const t = await world();
    await switchOn(t.mgr, "order", "Draft", { when: { all: EVIDENCE_AND_ROOM }, then: INV_AUTO.then });
    await verifyEvidence(t);
    await Promise.all(Array.from({ length: 6 }, () => svc.sweepOrg(t.owner.orgId)));
    expect(await prisma.invoice.count()).toBe(1);
  });
});

describe("testing a rule without running it", () => {
  it("shows the facts, the reasoning and what it would do, and changes nothing", async () => {
    const t = await world();
    const r = await addRule(t.mgr, "production_stage", "Delivery risk", RISK);                       // not even switched on
    const res = await post(t.sup, `/v1/rules/${r.id}/test`, { entityId: t.stage.id });
    expect(res.statusCode).toBe(403);                                                                  // supervisors have no rules.read
    const ok = await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: t.stage.id });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ matched: true, versionNo: 1, wouldDo: [{ type: "raise_event", severity: "high", message: `${t.order.code}: Stitching is -2 days past the ship date` }] });
    expect(ok.json().facts.order.daysToShip).toBe(-2);
    expect(ok.json().trace).toMatchObject({ kind: "all", result: true });
    expect(await prisma.outbox.count({ where: { topic: "delivery.risk_detected" } })).toBe(0);
    expect(await prisma.ruleFiring.count()).toBe(0);
    const done = await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: t.doneStage.id });
    expect(done.json()).toMatchObject({ matched: false, wouldDo: [] });
  });

  it("tests an older or newer version, and refuses a record from another company or one that does not exist", async () => {
    const t = await world(), other = await world();
    const r = await addRule(t.mgr, "production_stage", "Delivery risk", RISK);
    await post(t.mgr, `/v1/rules/${r.id}/versions`, { definition: { ...RISK, when: { fact: "stage.status", op: "eq", value: "done" } } });
    expect((await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: t.stage.id, versionNo: 2 })).json().matched).toBe(false);
    expect((await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: t.stage.id, versionNo: 1 })).json().matched).toBe(true);
    expect((await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: other.stage.id })).statusCode).toBe(404);
    expect((await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: randomUUID() })).statusCode).toBe(404);
    expect((await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: t.stage.id, versionNo: 7 })).statusCode).toBe(404);
  });

  it("collection and count conditions work on the real facts", async () => {
    const t = await world();
    const r = await addRule(t.mgr, "order", "Open stage, nothing invoiced", { when: { all: [
      { collection: "stages", quantifier: "any", where: { all: [{ fact: "status", op: "eq", value: "in_progress" }, { fact: "daysSinceStart", op: "gte", value: 5 }] } },
      { collection: "stages", quantifier: "none", where: { fact: "qtyRejected", op: "gt", value: 0 } },
      { count: "invoices", op: "eq", value: 0 }, { fact: "invoices", op: "is_empty" },
    ] }, then: ORDER_ALERT });
    const res = await post(t.mgr, `/v1/rules/${r.id}/test`, { entityId: t.order.id });
    expect(res.json().matched).toBe(true);
    expect(res.json().facts.stages).toHaveLength(2);
  });
});

describe("the facts a rule reads are exactly the facts declared", () => {
  const check = (node: R.FactNode, v: unknown, path: string, problems: string[]) => {
    if (v === null || v === undefined) { if (!("nullable" in node && node.nullable)) problems.push(`${path} is missing`); return; }
    if (node.t === "object") { if (typeof v !== "object" || Array.isArray(v)) return void problems.push(`${path} should be an object`); const o = v as Record<string, unknown>;
      for (const k of Object.keys(node.fields)) check(node.fields[k]!, o[k], `${path}.${k}`, problems); for (const k of Object.keys(o)) if (!(k in node.fields)) problems.push(`${path}.${k} is not declared`); }
    else if (node.t === "array") { if (!Array.isArray(v)) return void problems.push(`${path} should be a list`); v.forEach((x, i) => check(node.of, x, `${path}[${i}]`, problems)); }
    else if (node.t === "number") { if (typeof v !== "number" || !Number.isFinite(v)) problems.push(`${path} should be a number`); }
    else if (node.t === "boolean") { if (typeof v !== "boolean") problems.push(`${path} should be true/false`); }
    else if (node.t === "enum") { if (typeof v !== "string" || !node.values.includes(v)) problems.push(`${path} is ${String(v)}, not one of ${node.values.join("/")}`); }
    else if (typeof v !== "string") problems.push(`${path} should be text`); else if (node.t === "date" && Number.isNaN(Date.parse(v))) problems.push(`${path} is not a date`);
  };
  it("matches the declared schema for both rule sets, with invoices, stages and verified evidence in place", async () => {
    const t = await world();
    await verifyEvidence(t);
    await invoices.create({ userId: t.mgr.userId, sessionId: "", orgId: t.owner.orgId, role: "manager", ip: null, userAgent: null } as never, { orderId: t.order.id, label: "Advance", amountMinor: 1_000_000, dueDate: "2027-03-01", beforeShipment: true });
    const facts = (svc as unknown as { facts: { build: (o: string, s: string, id: string, n: Date) => Promise<Record<string, unknown> | null> } }).facts;
    for (const [set, id] of [["production_stage", t.stage.id], ["order", t.order.id]] as const) {
      const f = await facts.build(t.owner.orgId, set, id, NOW);
      const problems: string[] = []; check(R.FACT_SCHEMAS[set], f, set, problems);
      expect(problems, set).toEqual([]);
    }
    const f = (await facts.build(t.owner.orgId, "order", t.order.id, NOW)) as { order: Record<string, number>; evidence: Record<string, number>; invoices: { status: string; daysLate: number }[] };
    expect(f.order).toMatchObject({ invoiceCount: 1, invoicedMinor: 1_000_000, uninvoicedMinor: 3_700_000, paidMinor: 0 });
    expect(f.evidence).toMatchObject({ verifiedCount: 1, pendingCount: 0 });
    expect(f.invoices[0]!.status).toBeTruthy();
  });
  it("gives nothing for a record of another company", async () => {
    const a = await world(), b = await world();
    const facts = (svc as unknown as { facts: { build: (o: string, s: string, id: string, n: Date) => Promise<unknown> } }).facts;
    expect(await facts.build(a.owner.orgId, "order", b.order.id, NOW)).toBeNull();
    expect(await facts.build(a.owner.orgId, "production_stage", b.stage.id, NOW)).toBeNull();
  });
});

describe("rules and companies", () => {
  it("each company's rules act only on its own records, and a sweep over all companies keeps them apart", async () => {
    const a = await world(), b = await world();
    await switchOn(a.mgr, "production_stage", "Delivery risk", RISK);
    await switchOn(b.mgr, "production_stage", "Delivery risk", RISK);
    expect(await svc.sweepAll()).toMatchObject({ orgs: 2, applied: 2, errors: 0 });
    const ea = await events(a.owner.orgId), eb = await events(b.owner.orgId);
    expect(ea).toHaveLength(1); expect(eb).toHaveLength(1);
    expect((ea[0]!.payload as { orderCode: string }).orderCode).toBe(a.order.code);
    expect((eb[0]!.payload as { orderCode: string }).orderCode).toBe(b.order.code);
    await expect(svc.evaluateEntity(a.owner.orgId, "production_stage", b.stage.id)).rejects.toThrow(/does not exist in your company/);
  });

  it("a company cannot see, test, switch on or read the firings of another's rules", async () => {
    const a = await world(), b = await world();
    const id = await switchOn(a.mgr, "production_stage", "Delivery risk", RISK);
    expect((await A.call("GET", `/v1/rules/${id}`, as(b.mgr))).statusCode).toBe(404);
    expect((await A.call("GET", `/v1/rules/${id}/firings`, as(b.mgr))).statusCode).toBe(404);
    expect((await post(b.mgr, `/v1/rules/${id}/test`, { entityId: b.stage.id })).statusCode).toBe(404);
    expect((await post(b.mgr, `/v1/rules/${id}/activate`)).statusCode).toBe(404);
    expect((await post(b.mgr, `/v1/rules/${id}/deactivate`)).statusCode).toBe(404);
    expect((await post(b.mgr, `/v1/rules/${id}/versions`, { definition: RISK })).statusCode).toBe(404);
    expect((await A.call("GET", "/v1/rules", as(b.owner))).json().items).toEqual([]);
    expect((await A.call("PUT", `/v1/customers/${a.customer.id}/invoice-mode`, { ...as(b.owner), body: { mode: "auto_draft" } })).statusCode).toBe(404);
  });

  it("is fenced by row-level security too, and the sweeps can look across companies only when they say so", async () => {
    const a = await world(), b = await world();
    await switchOn(a.mgr, "production_stage", "Delivery risk", RISK); await switchOn(b.mgr, "production_stage", "Delivery risk", RISK);
    await svc.sweepAll();
    await approvals.create(memberWho(a.sup, "supervisor"), { kind: "order_change", entityType: "order", entityId: a.order.id, action: "x", title: "x", payload: {}, evidence: [], assigneeRole: "manager", expiresInHours: 1, onExpiry: "expire" });
    await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
    await prisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test`);
    const asApp = <T>(set: Record<string, string>, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<T>) => prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE exora_app_test`);
      for (const [k, v] of Object.entries(set)) await tx.$executeRaw`SELECT set_config(${k}, ${v}, true)`;
      return fn(tx);
    });
    for (const m of ["businessRule", "businessRuleVersion", "ruleFiring"] as const) {
      expect(await asApp({}, (tx) => (tx[m] as { count(): Promise<number> }).count()), m).toBe(0);
      expect(await asApp({ "app.org_id": a.owner.orgId }, (tx) => (tx[m] as { count(): Promise<number> }).count()), m).toBeGreaterThan(0);
      expect(await asApp({ "app.org_id": a.owner.orgId }, (tx) => (tx[m] as { findMany(): Promise<{ orgId: string }[]> }).findMany()).then((rows) => rows.every((r) => r.orgId === a.owner.orgId)), m).toBe(true);
    }
    expect(await asApp({ "app.system": "rules-sweep" }, (tx) => tx.businessRule.count())).toBe(2);
    expect(await asApp({ "app.system": "something-else" }, (tx) => tx.businessRule.count())).toBe(0);
    expect(await asApp({ "app.system": "approval-expiry" }, (tx) => tx.approvalRequest.count())).toBe(1);          // the one pending request, nothing else
    await prisma.$executeRaw`UPDATE approval_requests SET status = 'cancelled', decided_at = now()`;
    expect(await asApp({ "app.system": "approval-expiry" }, (tx) => tx.approvalRequest.count())).toBe(0);          // decided ones are not visible this way
    await expect(asApp({ "app.system": "approval-expiry" }, (tx) => tx.approvalRequest.updateMany({ data: { title: "changed" } }))).resolves.toMatchObject({ count: 0 });   // read-only window
  });

  it("lists firings page by page and filters by record", async () => {
    const t = await world();
    const id = await switchOn(t.mgr, "production_stage", "Daily", { ...RISK, dedupe: "daily" });
    for (let d = 0; d < 3; d++) await svc.evaluateEntity(t.owner.orgId, "production_stage", t.stage.id, { now: new Date(NOW.getTime() + d * 86_400_000) });
    const p1 = (await A.call("GET", `/v1/rules/${id}/firings?limit=2`, as(t.mgr))).json();
    expect(p1.items).toHaveLength(2); expect(p1.nextCursor).toBeTruthy();
    const p2 = (await A.call("GET", `/v1/rules/${id}/firings?limit=2&cursor=${p1.nextCursor}`, as(t.mgr))).json();
    expect(p2.items).toHaveLength(1);
    expect((await A.call("GET", `/v1/rules/${id}/firings?entityId=${t.stage.id}`, as(t.mgr))).json().items).toHaveLength(3);
    expect((await A.call("GET", `/v1/rules/${id}/firings?entityId=${randomUUID()}`, as(t.mgr))).json().items).toHaveLength(0);
  });
});
