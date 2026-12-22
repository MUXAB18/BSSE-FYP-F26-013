import { randomUUID } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { loadRegistries, WorkflowVersioning } from "@exora/workflow";
import { PrismaStore } from "@exora/workflow/prisma";
import { DbPermissions, ExecutionEngine, WorkflowWorker } from "@exora/workflow/runtime";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createBusinessPorts } from "../src/business/ports";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

/** A published workflow run by the real engine and worker loop, calling the real invoice service: nothing in between is faked. */
let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, engine: ExecutionEngine, worker: WorkflowWorker, svc: WorkflowVersioning;
beforeAll(async () => {
  rig = await startRig(); prisma = rig.prisma; A = api(rig);
  const { defs, impls } = await loadRegistries([], undefined, createBusinessPorts(prisma));
  engine = new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma) });
  worker = new WorkflowWorker(prisma, engine, { workerId: "w1", concurrency: 4 });
  svc = new WorkflowVersioning(new PrismaStore(prisma), defs);
});
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));

const node = (id: string, type: string, extra: object = {}) => ({ id, type, version: 1, name: id, config: {}, inputs: {}, position: { x: 0, y: 0 }, enabled: true, ...extra });
const edge = (from: string, to: string, fromHandle = "default") => ({ from, fromHandle, to, toHandle: "in" });
const status = async (id: string) => (await prisma.workflowExecution.findFirstOrThrow({ where: { id } })).status;
const settle = async (id: string, until: string[]) => { await worker.runUntil(async () => until.includes(await status(id))); return status(id); };
const nodesOf = async (id: string) => Object.fromEntries((await prisma.nodeExecution.findMany({ where: { executionId: id } })).map((n) => [n.nodeKey, n]));

async function setup(w: Who) {
  const db = tenantClient(prisma, w.orgId);
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH" } as never });
  const order = await db.order.create({ data: { customerId: customer.id, code: "EX-2027-0031", currency: "EUR", totalAmountMinor: 4_700_000n } as never });
  const wf = await svc.createWorkflow(w.orgId, { name: `remind-${randomUUID().slice(0, 6)}`, ownerId: w.userId });
  await svc.saveDraft(w.orgId, wf.id, {
    nodes: [
      node("start", "trigger.manual"),
      node("get", "sialtrace.order.get", { inputs: { code: "trigger.code" } }),
      node("draft", "sialtrace.invoice.create_draft", { inputs: { orderId: "nodes.get.output.order.id", label: '"Advance 30%"', amountMinor: "trigger.amount" } }),
      node("ask", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Remind the buyer?"' } }),
      node("remind", "sialtrace.invoice.record_reminder", { inputs: { invoiceId: "nodes.draft.output.invoice.id" } }),
      node("done", "control.end"), node("stopped", "control.end"), node("late", "control.end"),
    ] as never,
    edges: [edge("start", "get"), edge("get", "draft"), edge("draft", "ask"), edge("ask", "remind", "approved"), edge("ask", "stopped", "rejected"), edge("ask", "late", "timeout"), edge("remind", "done")],
  });
  await svc.publish(w.orgId, wf.id, { publishedBy: w.userId });
  return { wf, order, customer };
}
const start = (w: Who, workflowId: string, payload: object, o: { shadow?: boolean; startedBy?: string } = {}) =>
  engine.start(w.orgId, { workflowId, triggerKind: "MANUAL", payload, idempotencyKey: randomUUID(), startedBy: o.startedBy ?? w.userId, shadow: o.shadow } as never);

describe("a published workflow that uses the business connectors", () => {
  it("reads the order, drafts the invoice through the invoice service, waits for approval, then records the reminder", async () => {
    const w = await A.signup("Musab"); const { wf, order } = await setup(w);
    const s = await start(w, wf.id, { code: "EX-2027-0031", amount: 1_410_000 });
    expect(await settle(s.executionId, ["WAITING_APPROVAL", "COMPLETED", "FAILED"])).toBe("WAITING_APPROVAL");
    const mid = await nodesOf(s.executionId);
    expect(mid.get.output).toMatchObject({ order: { code: "EX-2027-0031", id: order.id } });
    expect(mid.draft.output).toMatchObject({ dryRun: false, invoice: { number: "INV-2027-0031-01", status: "draft", owedMinor: 1_410_000 } });
    expect(await prisma.invoiceSend.count()).toBe(0);                                  // nothing is recorded before the person decides

    const ap = await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } });
    await engine.decideApproval(w.orgId, ap.id, w.userId, "APPROVED", "go");
    expect(await settle(s.executionId, ["COMPLETED", "FAILED"])).toBe("COMPLETED");
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.invoiceSend.count()).toBe(1);
    expect((await nodesOf(s.executionId)).remind.output).toMatchObject({ dryRun: false, invoice: { reminders: [expect.any(String)] } });
    expect(await prisma.auditLog.count({ where: { action: "invoice.reminder", actorUserId: w.userId } })).toBe(1);
  });

  it("records nothing when the person rejects", async () => {
    const w = await A.signup("Musab"); const { wf } = await setup(w);
    const s = await start(w, wf.id, { code: "EX-2027-0031", amount: 1_410_000 });
    await settle(s.executionId, ["WAITING_APPROVAL"]);
    const ap = await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } });
    await engine.decideApproval(w.orgId, ap.id, w.userId, "REJECTED", "not now");
    expect(await settle(s.executionId, ["COMPLETED", "FAILED"])).toBe("COMPLETED");
    expect(await prisma.invoiceSend.count()).toBe(0);
    expect((await nodesOf(s.executionId)).remind.status).toBe("CANCELLED");
  });

  it("a rehearsal creates and records nothing", async () => {
    const w = await A.signup("Musab"); const { wf } = await setup(w);
    const s = await start(w, wf.id, { code: "EX-2027-0031", amount: 1_410_000 }, { shadow: true });
    await settle(s.executionId, ["WAITING_APPROVAL", "COMPLETED", "FAILED"]);
    const ap = await prisma.automationApproval.findFirst({ where: { executionId: s.executionId } });
    if (ap) await engine.decideApproval(w.orgId, ap.id, w.userId, "APPROVED");
    await settle(s.executionId, ["COMPLETED", "FAILED"]);
    expect(await prisma.invoice.count()).toBe(0); expect(await prisma.invoiceSend.count()).toBe(0);
  });

  it("fails the step, with a plain reason, when the publisher's role no longer allows it, or the record is missing", async () => {
    const w = await A.signup("Musab"); const { wf } = await setup(w);
    // Runs act as the person who published. Demote them after publishing: the next run is refused by the engine, before any service is called.
    await prisma.membership.updateMany({ where: { orgId: w.orgId, userId: w.userId }, data: { role: "supervisor" } });
    const denied = await start(w, wf.id, { code: "EX-2027-0031", amount: 1_410_000 });
    await settle(denied.executionId, ["COMPLETED", "FAILED"]);
    const d = await nodesOf(denied.executionId);
    expect(d.get.status).toBe("COMPLETED");                                           // a supervisor may read orders
    expect(d.draft.status).toBe("FAILED"); expect(d.draft.error).toMatch(/Permission denied.*orders\.write/);
    expect(await prisma.invoice.count()).toBe(0);
    await prisma.membership.updateMany({ where: { orgId: w.orgId, userId: w.userId }, data: { role: "owner" } });
    const missing = await start(w, wf.id, { code: "EX-NOPE", amount: 1 });
    expect(await settle(missing.executionId, ["COMPLETED", "FAILED"])).toBe("FAILED");
    expect((await nodesOf(missing.executionId)).get).toMatchObject({ status: "FAILED", error: expect.stringMatching(/Order not found/) });
    expect(await prisma.invoice.count()).toBe(0);
  });
});
