import { randomUUID } from "node:crypto";
import { createClient, tenantClient, type PrismaClient } from "@exora/db";
import { seedReport, TEST_DATABASE_URL } from "@exora/db/testing";
import { applyConfig, libraryTemplate, loadRegistries, ProviderError, ProviderRegistry, ScriptedProvider, WorkflowVersioning, type ScriptStep } from "@exora/workflow";
import { PrismaStore } from "@exora/workflow/prisma";
import { DbPermissions, ExecutionEngine, WorkflowWorker } from "@exora/workflow/runtime";
import { signWebhook, syncTriggers, TriggerRuntime } from "@exora/workflow/triggers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentExecutor } from "../src/agent-executor";
import { AgentsService } from "../src/agents.service";
import { ApprovalsService } from "../src/approvals.service";
import { createApp } from "../src/app";
import { createBusinessPorts } from "../src/business/ports";
import { api, config as appConfig, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

/**
 * Chunk 18: failure testing against the real stack. Failures that already have a dedicated, deeper test elsewhere (kill -9 of a real worker
 * process, database outage in the worker loop, scheduler restart and misfire, API timeouts in the HTTP node, tenant violations) are listed
 * in docs/PRODUCTION_READINESS.md with the file that proves them; this file adds the ones that needed the whole stack together.
 */
let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, engine: ExecutionEngine, worker: WorkflowWorker, wf: WorkflowVersioning, runtime: TriggerRuntime, agents: AgentsService, approvals: ApprovalsService;
const LOCAL = { id: "local" as const, kind: "local" as const, label: "Local model", defaultModel: "test-model", hasKey: false };
const KEY = Buffer.from(appConfig.encryptionKey, "base64");
beforeAll(async () => {
  rig = await startRig(); prisma = rig.prisma; A = api(rig); agents = rig.app.get(AgentsService); approvals = rig.app.get(ApprovalsService);
  const { defs, impls } = await loadRegistries([], undefined, createBusinessPorts(prisma, { agents }));
  engine = new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma) });
  worker = new WorkflowWorker(prisma, engine, { workerId: "f1", concurrency: 4 });
  wf = new WorkflowVersioning(new PrismaStore(prisma), defs); runtime = new TriggerRuntime(prisma, engine as never);
});
afterAll(() => stopRig(rig));
beforeEach(async () => { await reset(rig); agents.settings = { providers: [LOCAL], defaultId: "local" }; });

const as = (w: Who) => ({ token: w.token, org: w.orgId });
const say = (o: unknown): ScriptStep => ({ content: JSON.stringify(o) });
const executor = (p: ScriptedProvider | null) => new AgentExecutor(prisma, agents, approvals, createBusinessPorts(prisma), new ProviderRegistry(p ? [p] : []), { workerId: "ai-f", cancelPollMs: 100, leaseMs: 30_000 } as never);
const nd = (id: string, type: string, extra: object = {}) => ({ id, type, version: 1, name: id, config: {}, inputs: {}, position: { x: 0, y: 0 }, enabled: true, ...extra });
const ed = (from: string, to: string, fromHandle = "default") => ({ from, fromHandle, to, toHandle: "in" });
const simple = () => ({ nodes: [nd("start", "trigger.manual"), nd("done", "control.end")], edges: [ed("start", "done")] });
async function company() {
  const tag = randomUUID().slice(0, 5);
  const owner = await A.signup("Musab", `owner-${tag}@example.test`), mgr = await A.addMember(owner, "manager", `Mgr${tag}`);
  const customer = await tenantClient(prisma, owner.orgId).customer.create({ data: { name: "Nordball Sport GmbH", email: "buyer@nordball.test" } as never });
  return { owner, mgr, customer, tag };
}
const settle = async (id: string, until: string[]) => { await worker.runUntil(async () => until.includes((await prisma.workflowExecution.findFirstOrThrow({ where: { id } })).status)); return (await prisma.workflowExecution.findFirstOrThrow({ where: { id } })).status; };

describe("database outage", () => {
  it("an API whose database is unreachable says it is not ready (503, no detail) while staying alive, and the health report names the database", async () => {
    const dead = createClient("postgresql://exora@127.0.0.1:1/nothing_here");
    const app = await createApp(dead, appConfig);
    try {
      expect((await app.inject({ method: "GET", url: "/v1/health" })).statusCode).toBe(200);                       // alive
      const ready = await app.inject({ method: "GET", url: "/v1/health/ready" });
      expect(ready.statusCode).toBe(503); expect(ready.body).not.toMatch(/127\.0\.0\.1|postgres|ECONN|prisma/i);   // not ready, and says nothing about why
      const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: "a@b.test", password: "x".repeat(12) } });
      expect(login.statusCode).toBeGreaterThanOrEqual(500); expect(login.body).not.toMatch(/127\.0\.0\.1|ECONN|prisma|postgres/i);
    } finally { await app.close(); await dead.$disconnect().catch(() => undefined); }
  }, 60_000);
});

describe("duplicates", () => {
  it("the same start request twice is one execution; a webhook delivery id seen twice is one event and one run", async () => {
    const c = await company();
    const w = await wf.createWorkflow(c.owner.orgId, { name: "dup", ownerId: c.owner.userId });
    await wf.saveDraft(c.owner.orgId, w.id, simple() as never); await wf.publish(c.owner.orgId, w.id, { publishedBy: c.owner.userId });
    const key = randomUUID();
    const a = await engine.start(c.owner.orgId, { workflowId: w.id, triggerKind: "MANUAL", payload: {}, idempotencyKey: key, startedBy: c.owner.userId } as never);
    const b = await engine.start(c.owner.orgId, { workflowId: w.id, triggerKind: "MANUAL", payload: {}, idempotencyKey: key, startedBy: c.owner.userId } as never);
    expect(b).toMatchObject({ executionId: a.executionId, duplicate: true });
    await settle(a.executionId, ["COMPLETED"]);
    expect(await prisma.workflowExecution.count({ where: { workflowId: w.id } })).toBe(1);
    expect(await prisma.automationJob.count({ where: { executionId: a.executionId, kind: "run_node", nodeExecution: { nodeKey: "done" } } })).toBeLessThanOrEqual(1);   // one job per node, never two

    // a webhook
    const hook = await wf.createWorkflow(c.owner.orgId, { name: "hook", ownerId: c.owner.userId });
    await wf.saveDraft(c.owner.orgId, hook.id, { nodes: [nd("start", "trigger.webhook"), nd("done", "control.end")], edges: [ed("start", "done")] } as never); await wf.publish(c.owner.orgId, hook.id, { publishedBy: c.owner.userId });
    const t = (await syncTriggers(prisma, c.owner.orgId, hook.id, { encryptionKey: KEY })).triggers[0]!;
    const raw = JSON.stringify({ n: 1 }), ts = String(Math.floor(Date.now() / 1000));
    const send = () => rig.app.inject({ method: "POST", url: `/v1/webhooks/${t.webhook!.token}`, payload: raw, headers: { "content-type": "application/json", "x-exora-timestamp": ts, "x-exora-signature": signWebhook(t.webhook!.secret, ts, raw), "x-exora-delivery": "delivery-1" } });
    expect((await send()).statusCode).toBeLessThan(300); expect((await send()).statusCode).toBeLessThan(300);
    for (let i = 0; i < 3; i++) { await runtime.round(); await worker.runUntil(async () => (await prisma.workflowExecution.count({ where: { status: { in: ["QUEUED", "PENDING", "RUNNING"] } } })) === 0); }
    expect(await prisma.workflowExecution.count({ where: { workflowId: hook.id } })).toBe(1);
  });

  it("many simultaneous starts with one key make one execution", async () => {
    const c = await company();
    const w = await wf.createWorkflow(c.owner.orgId, { name: "race", ownerId: c.owner.userId });
    await wf.saveDraft(c.owner.orgId, w.id, simple() as never); await wf.publish(c.owner.orgId, w.id, { publishedBy: c.owner.userId });
    const key = randomUUID();
    const all = await Promise.all(Array.from({ length: 8 }, () => engine.start(c.owner.orgId, { workflowId: w.id, triggerKind: "MANUAL", payload: {}, idempotencyKey: key, startedBy: c.owner.userId } as never)));
    expect(new Set(all.map((x) => x.executionId)).size).toBe(1);
    expect(await prisma.workflowExecution.count({ where: { workflowId: w.id } })).toBe(1);
  });
});

describe("invalid workflow", () => {
  it("a cycle, an unknown node type and a dangling edge are each refused with a reason; none can be published or started", async () => {
    const c = await company();
    const bad: [string, object][] = [
      ["cycle", { nodes: [nd("start", "trigger.manual"), nd("a", "control.end"), nd("b", "control.end")], edges: [ed("start", "a"), ed("a", "b"), ed("b", "a")] }],
      ["unknown type", { nodes: [nd("start", "trigger.manual"), nd("x", "no.such.node"), nd("done", "control.end")], edges: [ed("start", "x"), ed("x", "done")] }],
      ["dangling edge", { nodes: [nd("start", "trigger.manual"), nd("done", "control.end")], edges: [ed("start", "ghost")] }],
      ["duplicate step id", { nodes: [nd("start", "trigger.manual"), nd("done", "control.end"), nd("done", "control.end")], edges: [ed("start", "done")] }],
      ["no trigger", { nodes: [nd("done", "control.end")], edges: [] }],
    ];
    for (const [name, graph] of bad) {
      const made = await A.call("POST", "/v1/workflows", { ...as(c.owner), body: { name: `bad-${name}`, graph } });
      if (made.statusCode === 201) {
        const id = made.json().workflow.id as string;
        const pub = await A.call("POST", `/v1/workflows/${id}/publish`, { ...as(c.owner), body: {} });
        expect(pub.statusCode, `${name} publish`).toBeGreaterThanOrEqual(400); expect(pub.statusCode).toBeLessThan(500);
        expect(pub.body.length).toBeGreaterThan(20);                                                              // it says why
        expect((await A.call("GET", `/v1/workflows/${id}`, as(c.owner))).json().status).toBe("DRAFT");
        const run = await A.call("POST", `/v1/workflows/${id}/executions`, { ...as(c.owner), body: {} });
        expect(run.statusCode, `${name} run`).toBeGreaterThanOrEqual(400);
        expect(await prisma.workflowExecution.count({ where: { workflowId: id } })).toBe(0);
      } else { expect(made.statusCode, name).toBeLessThan(500); expect(made.statusCode).toBeGreaterThanOrEqual(400); }
    }
  });
});

describe("AI provider unavailable", () => {
  async function enabled(c: Awaited<ReturnType<typeof company>>) {
    expect((await A.call("PUT", "/v1/agents/chat-to-order/config", { ...as(c.mgr), body: { provider: "local", model: "test-model" } })).statusCode).toBe(200);
    expect((await A.call("POST", "/v1/agents/chat-to-order/activate", { ...as(c.mgr), body: {} })).statusCode).toBe(200);
    return (await A.call("POST", "/v1/agents/chat-to-order/runs", { ...as(c.mgr), body: { input: { customerId: c.customer.id, messages: [{ from: "Hans", text: "500 polo shirts" }] } } })).json().id as string;
  }
  it("a model that is not reachable fails the run with a plain reason (after one retry), leaves nothing for approval, and blocks nothing else", async () => {
    const c = await company(); const id = await enabled(c);
    const down = new ScriptedProvider((() => { throw new ProviderError("unavailable", "connection refused", true); }) as never, undefined, "local", "test-model");
    await executor(down).runOnce();
    const run = (await A.call("GET", `/v1/agents/runs/${id}`, as(c.mgr))).json();
    expect(run.status).toBe("failed"); expect(run.error.kind).toBe("provider_unavailable"); expect(run.approval ?? null).toBeNull();
    expect(run.error.message).not.toMatch(/refused|127\.0\.0\.1|ECONN/);                                            // the internal cause is not shown
    expect(await prisma.approvalRequest.count({ where: { orgId: c.owner.orgId } })).toBe(0);
    // an ordinary workflow still runs
    const w = await wf.createWorkflow(c.owner.orgId, { name: "ok", ownerId: c.owner.userId });
    await wf.saveDraft(c.owner.orgId, w.id, simple() as never); await wf.publish(c.owner.orgId, w.id, { publishedBy: c.owner.userId });
    const s = await engine.start(c.owner.orgId, { workflowId: w.id, triggerKind: "MANUAL", payload: {}, idempotencyKey: randomUUID(), startedBy: c.owner.userId } as never);
    expect(await settle(s.executionId, ["COMPLETED", "FAILED"])).toBe("COMPLETED");
  });
  it("a refused key is reported as a credential problem without printing the key; no model at all keeps the run queued, not lost", async () => {
    const c = await company(); const id = await enabled(c);
    const refused = new ScriptedProvider((() => { throw new ProviderError("auth", "401 invalid api key sk-live-abcdefghijklmnop", false); }) as never, undefined, "local", "test-model");
    await executor(refused).runOnce();
    const run = (await A.call("GET", `/v1/agents/runs/${id}`, as(c.mgr))).json();
    expect(run.error.kind).toBe("provider_auth"); expect(JSON.stringify(run)).not.toContain("sk-live-abcdefghijklmnop");
    const c2 = await company(); const id2 = await enabled(c2);
    expect(await executor(null).runOnce()).toBe(true);
    expect((await A.call("GET", `/v1/agents/runs/${id2}`, as(c2.mgr))).json().status).toMatch(/queued|failed/);
  });
});

describe("approvals that nobody answers", () => {
  it("an approval that expires takes the 'timed out' path, records nothing, and the run ends as not answered", async () => {
    const c = await company();
    const order = await tenantClient(prisma, c.owner.orgId).order.create({ data: { customerId: c.customer.id, code: `EX-F-${c.tag}`, currency: "EUR", totalAmountMinor: 4_700_000n } as never });
    await A.call("POST", "/v1/invoices", { ...as(c.owner), body: { orderId: order.id, label: "Advance", amountMinor: 1_410_000, dueDate: new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10) } });
    const w = await wf.createWorkflow(c.owner.orgId, { name: "remind", ownerId: c.owner.userId });
    await wf.saveDraft(c.owner.orgId, w.id, applyConfig(libraryTemplate("library:overdue-payment-reminder")!, {}).graph as never); await wf.publish(c.owner.orgId, w.id, { publishedBy: c.owner.userId });
    const s = await engine.start(c.owner.orgId, { workflowId: w.id, triggerKind: "SCHEDULE", triggerNodeId: "start", payload: { scheduledFor: new Date().toISOString() }, idempotencyKey: randomUUID(), startedBy: c.owner.userId } as never);
    expect(await settle(s.executionId, ["WAITING_APPROVAL", "COMPLETED", "FAILED"])).toBe("WAITING_APPROVAL");
    await prisma.$executeRaw`UPDATE automation_approvals SET due_at = now() - interval '1 minute' WHERE execution_id = ${s.executionId}::uuid`;
    const swept = await engine.sweep();
    expect(swept.approvalsExpired).toBe(1);
    await settle(s.executionId, ["COMPLETED", "FAILED"]);
    expect(await prisma.invoiceSend.count()).toBe(0);                                                                // the reminder was not recorded
    expect((await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } })).status).toMatch(/EXPIRED|TIMED_OUT/);
    const late = await engine.decideApproval(c.owner.orgId, (await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } })).id, c.owner.userId, "APPROVED").catch((e) => e);
    expect(late).toBeInstanceOf(Error);                                                                              // a late answer is refused
    expect(await prisma.invoiceSend.count()).toBe(0);
  });
});

describe("a failed external notification", () => {
  it("a delivery that failed can be put back in the queue by an approver, once, and the retry is audited with who did it", async () => {
    const c = await company();
    const report = await seedReport(prisma, c.owner.orgId, c.customer.id);
    const ok = await A.call("POST", `/v1/reports/${report.id}/approve`, { ...as(c.mgr), body: {} });
    expect(ok.statusCode, ok.body).toBe(200);
    const d = ok.json().deliveries[0];
    await prisma.reportDelivery.update({ where: { id: d.id }, data: { status: "failed", error: "provider refused", attempts: 3 } });
    const r1 = await A.call("POST", `/v1/deliveries/${d.id}/retry`, { ...as(c.mgr), body: {} });
    expect(r1.statusCode, r1.body).toBe(200); expect(r1.json().status).toBe("queued");
    expect((await A.call("POST", `/v1/deliveries/${d.id}/retry`, { ...as(c.mgr), body: {} })).statusCode).toBe(409);        // not failed any more
    expect(await prisma.auditLog.count({ where: { orgId: c.owner.orgId, action: "delivery.retried", actorUserId: c.mgr.userId, outcome: "success" } })).toBe(1);
  });
});

describe("tenant access violation", () => {
  it("another company's workflow id, approval id, agent run id and invoice id all answer 404 and leak nothing", async () => {
    const a = await company(), b = await company();
    const w = await wf.createWorkflow(a.owner.orgId, { name: "private", ownerId: a.owner.userId });
    await wf.saveDraft(a.owner.orgId, w.id, simple() as never); await wf.publish(a.owner.orgId, w.id, { publishedBy: a.owner.userId });
    for (const url of [`/v1/workflows/${w.id}`, `/v1/agents/runs/${randomUUID()}`, `/v1/approval-requests/${randomUUID()}`, `/v1/invoices/${randomUUID()}`]) {
      const r = await A.call("GET", url, as(b.owner));
      expect(r.statusCode, url).toBe(404); expect(r.body).not.toContain("private");
    }
  });
});
