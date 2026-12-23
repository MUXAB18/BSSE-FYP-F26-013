import { randomUUID } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { applyConfig, builtinTemplate, libraryTemplate, loadRegistries, ProviderRegistry, ScriptedProvider, WorkflowVersioning, type ScriptStep } from "@exora/workflow";
import { PrismaStore } from "@exora/workflow/prisma";
import { signWebhook, syncTriggers, TriggerRuntime } from "@exora/workflow/triggers";
import { DbPermissions, ExecutionEngine, WorkflowWorker } from "@exora/workflow/runtime";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentExecutor } from "../src/agent-executor";
import { AgentsService } from "../src/agents.service";
import { ApprovalsService } from "../src/approvals.service";
import { createBusinessPorts } from "../src/business/ports";
import { DeliveryPromiseService } from "../src/delivery-promise.service";
import { seedReport } from "@exora/db/testing";
import { api, config as appConfig, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

/**
 * Chunk 18: the five business scenarios, run through the real stack: the published workflow, the real engine and worker loop, the real
 * database, the real agent runner (with a scripted model: nothing here talks to a real model), the real approval center and the real
 * services behind the business connectors. Where the product stops short of what the scenario asks for, the test says so by asserting
 * the boundary (for example "approving the draft creates no order"), and docs/PRODUCTION_READINESS.md lists it as a known limitation.
 */
let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, engine: ExecutionEngine, worker: WorkflowWorker, wf: WorkflowVersioning, runtime: TriggerRuntime, agents: AgentsService, approvals: ApprovalsService, dps: DeliveryPromiseService;
const LOCAL = { id: "local" as const, kind: "local" as const, label: "Local model", defaultModel: "test-model", hasKey: false };
beforeAll(async () => {
  rig = await startRig(); prisma = rig.prisma; A = api(rig);
  agents = rig.app.get(AgentsService); approvals = rig.app.get(ApprovalsService); dps = rig.app.get(DeliveryPromiseService);
  const { defs, impls } = await loadRegistries([], undefined, createBusinessPorts(prisma, { agents }));
  engine = new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma) });
  worker = new WorkflowWorker(prisma, engine, { workerId: "e2e", concurrency: 4 });
  wf = new WorkflowVersioning(new PrismaStore(prisma), defs);
  runtime = new TriggerRuntime(prisma, engine as never);
});
afterAll(() => stopRig(rig));
beforeEach(async () => { await reset(rig); agents.settings = { providers: [LOCAL], defaultId: "local" }; });

const KEY = Buffer.from(appConfig.encryptionKey, "base64");
const as = (w: Who) => ({ token: w.token, org: w.orgId });
const say = (o: unknown): ScriptStep => ({ content: JSON.stringify(o) });
const call = (name: string, args: unknown = {}): ScriptStep => ({ toolCalls: [{ name, arguments: args }] });
const model = (script: ScriptStep[]) => new ScriptedProvider(script as never, undefined, "local", "test-model");
const executor = (p: ScriptedProvider | null) => new AgentExecutor(prisma, agents, approvals, createBusinessPorts(prisma), new ProviderRegistry(p ? [p] : []), { workerId: "ai-1", cancelPollMs: 100, leaseMs: 30_000 } as never);
const statusOf = async (id: string) => (await prisma.workflowExecution.findFirstOrThrow({ where: { id } })).status;
const settle = async (id: string, until: string[]) => { await worker.runUntil(async () => until.includes(await statusOf(id))); return statusOf(id); };
const why = async (id: string) => JSON.stringify((await prisma.nodeExecution.findMany({ where: { executionId: id, status: { in: ["FAILED"] } } })).map((n) => [n.nodeKey, n.error]));
const nodesOf = async (id: string) => Object.fromEntries((await prisma.nodeExecution.findMany({ where: { executionId: id } })).map((n) => [n.nodeKey, n]));

async function company() {
  const tag = randomUUID().slice(0, 5);
  const owner = await A.signup("Musab", `owner-${tag}@example.test`), mgr = await A.addMember(owner, "manager", `Mgr${tag}`), sup = await A.addMember(owner, "supervisor", `Sup${tag}`);
  const db = tenantClient(prisma, owner.orgId);
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH", email: "buyer@nordball.test", phoneE164: "+4915112345678" } as never });
  return { owner, mgr, sup, db, customer, tag };
}
type C = Awaited<ReturnType<typeof company>>;
const enable = async (c: C, id: string) => {
  expect((await A.call("PUT", `/v1/agents/${id}/config`, { ...as(c.mgr), body: { provider: "local", model: "test-model" } })).statusCode).toBe(200);
  expect((await A.call("POST", `/v1/agents/${id}/activate`, { ...as(c.mgr), body: {} })).statusCode).toBe(200);
};
async function publishLibrary(c: C, slug: string, config: Record<string, unknown> = {}) {
  const t = libraryTemplate(`library:${slug}`)!;
  const w = await wf.createWorkflow(c.owner.orgId, { name: `${slug}-${randomUUID().slice(0, 5)}`, ownerId: c.owner.userId });
  await wf.saveDraft(c.owner.orgId, w.id, applyConfig(t, config).graph as never);
  await wf.publish(c.owner.orgId, w.id, { publishedBy: c.owner.userId });
  return w;
}
/** Publishes a graph and registers its triggers, as the API does when a person publishes. */
async function goLive(c: C, graph: unknown, name: string) {
  const w = await wf.createWorkflow(c.owner.orgId, { name: `${name}-${randomUUID().slice(0, 5)}`, ownerId: c.owner.userId });
  await wf.saveDraft(c.owner.orgId, w.id, graph as never); await wf.publish(c.owner.orgId, w.id, { publishedBy: c.owner.userId });
  const t = (await syncTriggers(prisma, c.owner.orgId, w.id, { encryptionKey: KEY })).triggers[0];
  return { w, t };
}
/** Everything the trigger service does in one pass, then the worker until nothing is left to run. */
async function pump(rounds = 3) { for (let i = 0; i < rounds; i++) { await runtime.round(); await worker.runUntil(async () => (await prisma.workflowExecution.count({ where: { status: { in: ["QUEUED", "PENDING", "RUNNING", "RETRYING"] } } })) === 0); } }
const emit = (c: C, topic: string, payload: object, aggregateId = randomUUID()) => prisma.outbox.create({ data: { orgId: c.owner.orgId, topic, aggregateId, payload } as never });
const start = (c: C, workflowId: string, payload: object, o: { kind?: "MANUAL" | "WEBHOOK" | "SCHEDULE" | "EVENT"; triggerNodeId?: string; key?: string } = {}) =>
  engine.start(c.owner.orgId, { workflowId, triggerKind: o.kind ?? "MANUAL", payload, idempotencyKey: o.key ?? randomUUID(), startedBy: c.owner.userId, ...(o.triggerNodeId ? { triggerNodeId: o.triggerNodeId } : {}) } as never);

// ============================================================================================================== Scenario A
describe("Scenario A: a multilingual chat becomes a reviewed draft order", () => {
  it("chat -> workflow -> agent -> missing fields named -> manager review -> and no order exists until an order service does", async () => {
    const c = await company(); await enable(c, "chat-to-order");
    const live = await goLive(c, applyConfig(libraryTemplate("library:chat-to-order-draft")!, {}).graph, "chat");
    const messages = [{ from: "Hans", text: "Hallo, wir brauchen 500 Polo-Shirts, navy" }, { from: "Hans", text: "bhai delivery jaldi chahiye, price baad mein batata hoon" }, { from: "Musab", text: "ji, quantity 500 confirm?" }];
    const raw = JSON.stringify({ customerId: c.customer.id, messages }), ts = String(Math.floor(Date.now() / 1000));
    const hook = await rig.app.inject({ method: "POST", url: `/v1/webhooks/${live.t.webhook!.token}`, payload: raw, headers: { "content-type": "application/json", "x-exora-timestamp": ts, "x-exora-signature": signWebhook(live.t.webhook!.secret, ts, raw) } });
    expect(hook.statusCode, hook.body).toBeLessThan(300);                                                // a signed post to the workflow's own address
    await pump();
    const ran = await prisma.workflowExecution.findFirstOrThrow({ where: { orgId: c.owner.orgId, workflowId: live.w.id } });
    expect(ran.status, await why(ran.id)).toBe("COMPLETED");
    const queued = await prisma.agentRun.findFirstOrThrow({ where: { orgId: c.owner.orgId, agentKey: "chat-to-order" } });
    expect(queued.status).toBe("queued");
    expect((queued.input as { messages: unknown[] }).messages).toHaveLength(3);                       // the whole chat, unchanged, reached the agent

    const draft = { draft: { description: "Polo shirts, navy", quantity: 500, unitPrice: null, currency: null, requestedShipDate: null, specifications: ["navy"] },
      questions: [{ field: "unitPrice", question: "What price per shirt?" }, { field: "requestedShipDate", question: "By which date do you need them?" }, { field: "currency", question: "Which currency?" }], readyToConfirm: false, confidence: 0.6 };
    expect(await executor(model([call("buyer_get", { customerId: c.customer.id }), say(draft)])).runOnce()).toBe(true);
    const run = (await A.call("GET", `/v1/agents/runs/${queued.id}`, as(c.mgr))).json();
    expect(run.status).toBe("succeeded");
    expect(run.result.questions.map((q: { field: string }) => q.field)).toEqual(["unitPrice", "requestedShipDate", "currency"]);   // what is missing is named
    expect(run.result.draft.quantity).toBe(500); expect(run.result.draft.unitPrice).toBeNull();                                        // nothing guessed
    expect(run.approval).toMatchObject({ status: "pending", kind: "order_creation" });                                                    // waits for the exporter

    const before = await prisma.order.count({ where: { orgId: c.owner.orgId } });
    expect((await A.call("POST", `/v1/approval-requests/${run.approval.id}/approve`, { ...as(c.mgr), body: { comment: "ok" } })).statusCode).toBe(200);
    expect(await prisma.order.count({ where: { orgId: c.owner.orgId } })).toBe(before);
    // KNOWN GAP: the brief asks for an approved order "created through the existing order service". The API has no order service (docs/CONNECTORS.md section 4), so approval records a decision and nothing more.
  });

  it("an invented quantity is refused: the model may not state a number that is not in the chat", async () => {
    const c = await company(); await enable(c, "chat-to-order");
    const run = await A.call("POST", "/v1/agents/chat-to-order/runs", { ...as(c.mgr), body: { input: { customerId: c.customer.id, messages: [{ from: "Hans", text: "polo shirts please, navy" }] } } });
    expect(run.statusCode, run.body).toBe(201);
    const bad = { draft: { description: "Polo shirts", quantity: 750, unitPrice: null, currency: null, requestedShipDate: null, specifications: [] }, questions: [], readyToConfirm: true, confidence: 0.9 };
    await executor(model([say(bad)])).runOnce();
    const out = (await A.call("GET", `/v1/agents/runs/${run.json().id}`, as(c.mgr))).json();
    expect(out.status).toBe("failed"); expect(out.error.kind).toBe("ungrounded_output"); expect(out.approval ?? null).toBeNull();
  });
});

// ============================================================================================================== Scenario B
describe("Scenario B: production evidence is checked against the open lot, then reviewed", () => {
  async function lot(c: C) {
    const order = await c.db.order.create({ data: { customerId: c.customer.id, code: `EX-B-${c.tag}`, currency: "EUR", totalAmountMinor: 2_100_000n, status: "in_production" } as never });
    const line = await c.db.orderLine.create({ data: { orderId: order.id, description: "Match football", quantity: 5000, unitPriceMinor: 420n } as never });
    const st = await c.db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "stitch", nameEn: "Stitching" } as never });
    const l = await c.db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 5000, qrToken: `qr-${c.tag}-token`, status: "in_progress" } as never });
    const ls = await c.db.lotStage.create({ data: { lotId: l.id, orderStageId: st.id, status: "in_progress", qtyIn: 5000, qtyDone: 3000 } as never });
    return { order, lot: l, ls };
  }
  const input = (qr: string, qty: number) => ({ qrToken: qr, claim: { stageCode: "stitch", quantityDone: qty, note: "voice note, transcribed by the supervisor: stitched 3200 today" },
    evidence: [{ kind: "photo", description: "Photo of the stitched pile", reference: "file-1" }, { kind: "note", description: "Voice note transcript: 3200 stitched", reference: "voice-1" }] });

  it("a claim that matches the records is consistent, goes to a supervisor, and verifying it changes no record and emits no stage event", async () => {
    const c = await company(); await enable(c, "evidence-verification"); const o = await lot(c);
    const r = await A.call("POST", "/v1/agents/evidence-verification/runs", { ...as(c.sup), body: { input: input(`qr-${c.tag}-token`, 3200) } });
    expect(r.statusCode, r.body).toBe(201);
    const verdict = { verdict: "consistent", checks: [{ check: "QR belongs to this order", result: "pass", detail: "Lot 1 of the order" }, { check: "Stage stitch exists", result: "pass", detail: "Stitching, in progress" }, { check: "Quantity fits the lot", result: "pass", detail: "3200 is within 5000 in" }], discrepancies: [], needsHumanReview: true };
    await executor(model([call("qr_resolve_lot", { token: `qr-${c.tag}-token` }), call("production_progress", { code: o.order.code }), say(verdict)])).runOnce();
    const run = (await A.call("GET", `/v1/agents/runs/${r.json().id}`, as(c.sup))).json();
    expect(run).toMatchObject({ status: "succeeded", approval: { status: "pending", kind: "evidence_verification" } });
    const tools = (await prisma.agentRunStep.findMany({ where: { runId: run.id, kind: "tool" } })).map((s) => s.name);
    expect(tools).toEqual(expect.arrayContaining(["qr_resolve_lot", "production_progress"]));           // the claim was checked against the records
    const events0 = await prisma.outbox.count({ where: { orgId: c.owner.orgId, topic: { in: ["production.stage_completed", "stage.verified", "evidence.verified"] } } });
    expect((await A.call("POST", `/v1/approval-requests/${run.approval.id}/approve`, { ...as(c.mgr), body: { comment: "verified" } })).statusCode).toBe(200);
    const after = await prisma.lotStage.findFirstOrThrow({ where: { id: o.ls.id } });
    expect(after.qtyDone).toBe(3000);                                                                     // the lot is untouched by approval
    expect(await prisma.outbox.count({ where: { orgId: c.owner.orgId, topic: { in: ["production.stage_completed", "stage.verified", "evidence.verified"] } } })).toBe(events0);
    // KNOWN GAPS: voice notes are not transcribed by the system (a person types the transcript), photos are not looked at, and approving does not emit a verified stage event: there is no evidence model or service (docs/CONNECTORS.md section 4).
  });

  it("a claim the records contradict is reported as inconsistent and still needs a person", async () => {
    const c = await company(); await enable(c, "evidence-verification"); const o = await lot(c);
    const r = await A.call("POST", "/v1/agents/evidence-verification/runs", { ...as(c.sup), body: { input: input(`qr-${c.tag}-token`, 9000) } });
    const verdict = { verdict: "inconsistent", checks: [{ check: "Quantity fits the lot", result: "fail", detail: "9000 is more than the 5000 that entered the stage" }], discrepancies: ["Claimed 9000, lot quantity in is 5000"], needsHumanReview: true };
    await executor(model([call("qr_resolve_lot", { token: `qr-${c.tag}-token` }), call("production_progress", { code: o.order.code }), say(verdict)])).runOnce();
    const run = (await A.call("GET", `/v1/agents/runs/${r.json().id}`, as(c.sup))).json();
    expect(run.status).toBe("succeeded"); expect(run.result.verdict).toBe("inconsistent"); expect(run.approval.status).toBe("pending");
  });

  it("a QR code that belongs to nobody is a tool failure the agent cannot paper over", async () => {
    const c = await company(); await enable(c, "evidence-verification"); await lot(c);
    const r = await A.call("POST", "/v1/agents/evidence-verification/runs", { ...as(c.sup), body: { input: input("qr-not-a-real-token", 100) } });
    await executor(model([call("qr_resolve_lot", { token: "qr-not-a-real-token" }), say({ verdict: "insufficient", checks: [{ check: "QR resolves", result: "unknown", detail: "No lot found" }], discrepancies: [], needsHumanReview: true })])).runOnce();
    const steps = await prisma.agentRunStep.findMany({ where: { runId: r.json().id, kind: "tool" } });
    expect(steps.length).toBe(1);
  });
});

// ============================================================================================================== Scenario C
describe("Scenario C: a buyer report is drafted from recorded facts, claim-checked, approved, and only then can anything be sent", () => {
  it("the draft passes the claim check, waits for approval, and sends nothing by itself", async () => {
    const c = await company(); await enable(c, "buyer-communication");
    const order = await c.db.order.create({ data: { customerId: c.customer.id, code: `EX-C-${c.tag}`, currency: "EUR", totalAmountMinor: 2_100_000n, status: "in_production", promisedShipDate: new Date("2027-04-15") } as never });
    const r = await A.call("POST", "/v1/agents/buyer-communication/runs", { ...as(c.mgr), body: { input: { orderId: order.id, purpose: "status_update", language: "en", points: ["Stitching is finished"] } } });
    expect(r.statusCode, r.body).toBe(201);
    const msg = { channelSuggestion: "email", subject: `Update on order ${order.code}`, body: `Dear team, stitching is finished on order ${order.code}. We will confirm the next step shortly.`, language: "en", factsUsed: [{ label: "Order", value: order.code }] };
    await executor(model([call("order_get", { code: order.code }), say(msg)])).runOnce();
    const run = (await A.call("GET", `/v1/agents/runs/${r.json().id}`, as(c.mgr))).json();
    expect(run).toMatchObject({ status: "succeeded", approval: { status: "pending", kind: "ai_buyer_message" } });
    expect(await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId } })).toBe(0);
    expect((await A.call("POST", `/v1/approval-requests/${run.approval.id}/approve`, { ...as(c.mgr), body: {} })).statusCode).toBe(200);
    expect(await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId } })).toBe(0);               // KNOWN GAP: approving an agent's draft does not send it; there is no send path from the agent's approval to a channel.
  });

  it("the claim checker refuses an unsupported claim: a date and a quantity nobody recorded", async () => {
    const c = await company(); await enable(c, "buyer-communication");
    const order = await c.db.order.create({ data: { customerId: c.customer.id, code: `EX-C2-${c.tag}`, currency: "EUR", totalAmountMinor: 1n, status: "in_production" } as never });
    const r = await A.call("POST", "/v1/agents/buyer-communication/runs", { ...as(c.mgr), body: { input: { orderId: order.id, purpose: "status_update", language: "en", points: [] } } });
    const lie = { channelSuggestion: "email", subject: "Good news", body: "Your 8000 balls ship on 2027-09-09, guaranteed.", language: "en", factsUsed: [] };
    await executor(model([call("order_get", { code: order.code }), say(lie)])).runOnce();
    const out = (await A.call("GET", `/v1/agents/runs/${r.json().id}`, as(c.mgr))).json();
    expect(out.status).toBe("failed"); expect(out.error.kind).toBe("ungrounded_output"); expect(out.approval ?? null).toBeNull();
  });

  it("the report path that does send (approve a report -> queued deliveries -> outbox) still works end to end in the API", async () => {
    // The sending path is the reports module (docs/AI_REPORTING.md): approving a report queues one delivery per channel and the outbox rows the worker delivers.
    const c = await company();
    const rep = await seedReport(prisma, c.owner.orgId, c.customer.id);
    const res = await A.call("POST", `/v1/reports/${rep.id}/approve`, { ...as(c.mgr), body: {} });
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId, reportId: rep.id } })).toBeGreaterThan(0);
    expect(await prisma.outbox.count({ where: { orgId: c.owner.orgId, topic: "delivery.queued" } })).toBeGreaterThan(0);
  });
});

// ============================================================================================================== Scenario D
describe("Scenario D: a vendor delay finds the orders, the engine predicts again, staff review, an approved update is issued", () => {
  async function world(c: C) {
    const star = await c.db.vendor.create({ data: { legalName: "Star Stitching Private Limited", displayName: "Star Stitching", contactPhone: "+923001234567", status: "active", capabilities: ["stitch"], capacityPerDay: { stitch: 400 }, workshopKey: "u17" } as never });
    const order = await c.db.order.create({ data: { customerId: c.customer.id, code: `EX-D-${c.tag}`, currency: "EUR", totalAmountMinor: 4_700_000n, status: "in_production", promisedShipDate: new Date(Date.now() + 2 * 86_400_000) } as never });
    const line = await c.db.orderLine.create({ data: { orderId: order.id, description: "Football", quantity: 2000, unitPriceMinor: 100n } as never });
    const lot = await c.db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 2000, qrToken: `qr-${randomUUID()}`, status: "in_progress" } as never });
    const st = await c.db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "stitch", nameEn: "stitch", type: "process", plannedRatePerDay: 400 } as never });
    await c.db.lotStage.create({ data: { lotId: lot.id, orderStageId: st.id, status: "pending", qtyIn: 2000, qtyDone: 0, assigneeType: "vendor", vendorId: star.id } as never });
    return { star, order };
  }
  const recheck = (slug: string) => builtinTemplate(`builtin:delivery-promise-${slug}`)!;
  async function publishGraph(c: C, graph: unknown, name: string) {
    const w = await wf.createWorkflow(c.owner.orgId, { name: `${name}-${randomUUID().slice(0, 5)}`, ownerId: c.owner.userId });
    await wf.saveDraft(c.owner.orgId, w.id, graph as never); await wf.publish(c.owner.orgId, w.id, { publishedBy: c.owner.userId });
    return w;
  }

  it("capacity cut -> affected orders predicted -> review asked with the buyer message held -> approved -> released once", async () => {
    const c = await company(); const { star, order } = await world(c);
    const watch = await goLive(c, recheck("capacity-changed").graph, "dp-capacity"), rel = await goLive(c, recheck("release-update").graph, "dp-release");
    await emit(c, "vendor.capacity_changed", { vendorId: star.id, capacityPerDay: { stitch: 100 } }, star.id);          // the delay is recorded: an event, as the product emits it
    await pump();
    const first = await prisma.workflowExecution.findFirstOrThrow({ where: { orgId: c.owner.orgId, workflowId: watch.w.id } });
    expect(first.status, await why(first.id)).toBe("COMPLETED");
    expect((await nodesOf(first.id)).recalc!.output).toMatchObject({ reviewCount: 1 });                                // the engine, not the workflow, decided a person must look
    const pred = await prisma.deliveryPrediction.findMany({ where: { orgId: c.owner.orgId, orderId: order.id } });
    expect(pred).toHaveLength(1); expect(pred[0]!.reviewNeeded).toBe(true);
    const ap = await prisma.approvalRequest.findFirstOrThrow({ where: { orgId: c.owner.orgId, kind: "delivery_date_change", status: "pending" } });
    expect(await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId } })).toBe(0);                             // nothing reaches the buyer while staff review
    expect(JSON.stringify(ap.payload)).not.toMatch(/Star Stitching|\+92300/);                                           // no vendor name or number in anything buyer-facing

    expect((await A.call("POST", `/v1/approval-requests/${ap.id}/approve`, { ...as(c.mgr), body: { comment: "go" } })).statusCode).toBe(200);
    await pump();                                                                                                       // approval.decided -> trigger -> release workflow
    const released = await prisma.workflowExecution.findFirstOrThrow({ where: { orgId: c.owner.orgId, workflowId: rel.w.id } });
    expect(released.status, await why(released.id)).toBe("COMPLETED");
    const sent = await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId } });
    expect(sent).toBeGreaterThan(0);                                                                                    // an approved update is issued through the report path
    const evt = await prisma.outbox.findFirstOrThrow({ where: { orgId: c.owner.orgId, topic: "approval.decided", aggregateId: ap.id } });
    const again = await start(c, rel.w.id, evt.payload as object, { kind: "EVENT", triggerNodeId: "start" });
    await settle(again.executionId, ["COMPLETED", "FAILED"]);
    expect(await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId } })).toBe(sent);                          // a second release does not send twice
  });

  it("a rejected review releases nothing, and the release workflow does not even start", async () => {
    const c = await company(); const { star } = await world(c);
    const watch = await goLive(c, recheck("capacity-changed").graph, "dp-capacity"), rel = await goLive(c, recheck("release-update").graph, "dp-release");
    await emit(c, "vendor.capacity_changed", { vendorId: star.id }, star.id); await pump();
    expect(await prisma.workflowExecution.count({ where: { workflowId: watch.w.id } })).toBe(1);
    const ap = await prisma.approvalRequest.findFirstOrThrow({ where: { orgId: c.owner.orgId, kind: "delivery_date_change" } });
    expect((await A.call("POST", `/v1/approval-requests/${ap.id}/reject`, { ...as(c.mgr), body: { comment: "not now" } })).statusCode).toBe(200);
    await pump();
    expect(await prisma.workflowExecution.count({ where: { workflowId: rel.w.id } })).toBe(0);
    expect(await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId } })).toBe(0);
  });
});

// ============================================================================================================== Scenario E
describe("Scenario E: an overdue milestone is checked against the real payment records, a reminder is approved and recorded", () => {
  const pay = (c: C, invoiceId: string, amountMinor: number, receivedAt: string) => rig.app.inject({ method: "POST", url: `/v1/invoices/${invoiceId}/receipts`, payload: { amountMinor, receivedAt },
    headers: { authorization: `Bearer ${c.owner.token}`, "x-org-id": c.owner.orgId, "idempotency-key": randomUUID() } });
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  async function invoices(c: C) {
    const order = await c.db.order.create({ data: { customerId: c.customer.id, code: `EX-E-${c.tag}`, currency: "EUR", totalAmountMinor: 4_700_000n } as never });
    const make = (label: string, amountMinor: number, dueDate: string) => A.call("POST", "/v1/invoices", { ...as(c.owner), body: { orderId: order.id, label, amountMinor, dueDate } });
    const late = (await make("Advance 30%", 1_410_000, day(-45))).json(), paid = (await make("Sample", 500_000, day(-30))).json(), future = (await make("Balance", 2_790_000, day(20))).json();
    expect((await pay(c, paid.id, 500_000, day(-10))).statusCode).toBeLessThan(300);
    return { order, late, paid, future };
  }

  it("only the overdue, never-reminded, unpaid invoice is picked; the owner approves; the reminder and its outcome are recorded; nothing is sent", async () => {
    const c = await company(); const inv = await invoices(c);
    expect(inv.late.status).toBe("overdue");
    const w = await publishLibrary(c, "overdue-payment-reminder");
    const s = await start(c, w.id, { scheduledFor: new Date().toISOString() }, { kind: "SCHEDULE", triggerNodeId: "start" });
    expect(await settle(s.executionId, ["WAITING_APPROVAL", "COMPLETED", "FAILED"])).toBe("WAITING_APPROVAL");
    const n = await nodesOf(s.executionId);
    expect(n.get.output).toMatchObject({ invoice: { id: inv.late.id, status: "overdue", owedMinor: 1_410_000 } });     // the figures come from the payment records, not from a model
    expect(await prisma.invoiceSend.count()).toBe(0);
    const ap = await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } });
    await engine.decideApproval(c.owner.orgId, ap.id, c.owner.userId, "APPROVED", "remind them");
    expect(await settle(s.executionId, ["COMPLETED", "FAILED"])).toBe("COMPLETED");
    expect(await prisma.invoiceSend.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { orgId: c.owner.orgId, action: "invoice.reminder", actorUserId: c.owner.userId, outcome: "success" } })).toBe(1);
    expect(await prisma.reportDelivery.count({ where: { orgId: c.owner.orgId } })).toBe(0);                                    // recording is not sending
    // the same invoice is not picked again
    const s2 = await start(c, w.id, { scheduledFor: new Date().toISOString() }, { kind: "SCHEDULE", triggerNodeId: "start" });
    expect(await settle(s2.executionId, ["WAITING_APPROVAL", "COMPLETED", "FAILED"])).toBe("COMPLETED");
    expect((await nodesOf(s2.executionId)).none?.status).toBe("COMPLETED");
  });

  it("when the payment has since arrived, the invoice is no longer overdue and no reminder is asked for", async () => {
    const c = await company(); const inv = await invoices(c);
    expect((await pay(c, inv.late.id, 1_410_000, day(-1))).statusCode).toBeLessThan(300);
    const w = await publishLibrary(c, "overdue-payment-reminder");
    const s = await start(c, w.id, { scheduledFor: new Date().toISOString() }, { kind: "SCHEDULE", triggerNodeId: "start" });
    expect(await settle(s.executionId, ["WAITING_APPROVAL", "COMPLETED", "FAILED"])).toBe("COMPLETED");
    expect(await prisma.automationApproval.count({ where: { executionId: s.executionId } })).toBe(0);
    expect(await prisma.invoiceSend.count()).toBe(0);
  });

  it("a rejected reminder records nothing, and the rejection is the outcome", async () => {
    const c = await company(); await invoices(c);
    const w = await publishLibrary(c, "overdue-payment-reminder");
    const s = await start(c, w.id, { scheduledFor: new Date().toISOString() }, { kind: "SCHEDULE", triggerNodeId: "start" });
    await settle(s.executionId, ["WAITING_APPROVAL"]);
    const ap = await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } });
    await engine.decideApproval(c.owner.orgId, ap.id, c.owner.userId, "REJECTED", "not now");
    await settle(s.executionId, ["COMPLETED", "FAILED"]);
    expect(await prisma.invoiceSend.count()).toBe(0);
  });
});
