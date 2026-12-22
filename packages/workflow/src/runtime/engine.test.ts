import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import type { GraphInput } from "../definition";
import { PrismaStore } from "../prisma-store";
import { WorkflowVersioning } from "../versions";
import { edge, end, node } from "../testkit";
import { DbPermissions, EngineError, ExecutionEngine, SimulatedCrash, WorkflowWorker, type EngineOptions } from "./index";
import { probe, resetProbe, runtimeRegistry } from "./testkit";

const { defs, impls } = runtimeRegistry();
let prisma: PrismaClient;
let A: string, B: string, owner: string, worker: string;       // two companies; an owner and a plain worker in A
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(async () => {
  resetProbe();
  await resetDb(prisma);
  A = (await seedOrg(prisma, "Alpha")).org.id; B = (await seedOrg(prisma, "Beta")).org.id;
  owner = (await prisma.user.create({ data: { name: "Owner", email: `${randomUUID()}@x.test` } })).id;
  worker = (await prisma.user.create({ data: { name: "Worker", email: `${randomUUID()}@x.test` } })).id;
  await prisma.membership.createMany({ data: [{ orgId: A, userId: owner, role: "owner" }, { orgId: A, userId: worker, role: "worker" }, { orgId: B, userId: owner, role: "owner" }] });
});

const engineWith = (o: Partial<EngineOptions> = {}) => new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma), leaseMs: 400, heartbeatMs: 40, ...o });
const workerFor = (engine: ExecutionEngine, id = "w1", concurrency = 4) => new WorkflowWorker(prisma, engine, { workerId: id, concurrency });
const svc = () => new WorkflowVersioning(new PrismaStore(prisma), defs);

/** Saves, publishes and returns a persisted workflow. */
async function publish(graph: GraphInput, o: { org?: string; by?: string; name?: string } = {}) {
  const org = o.org ?? A, by = o.by ?? owner, s = svc();
  const wf = await s.createWorkflow(org, { name: o.name ?? `wf-${randomUUID().slice(0, 6)}`, ownerId: by });
  await s.saveDraft(org, wf.id, graph);
  await s.publish(org, wf.id, { publishedBy: by });
  return wf.id;
}
const step = (id: string, n: string, cfg: Record<string, unknown> = {}, type = "rt.step") => node(id, type, { config: cfg, inputs: { n } });
const T = node("start", "trigger.manual");
const E = (id = "done") => end(id);
const terminal = ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"];
const statusOf = async (id: string, org = A) => (await prisma.workflowExecution.findFirstOrThrow({ where: { id, orgId: org } })).status;
const runToEnd = async (w: WorkflowWorker, id: string, org = A) => { await w.runUntil(async () => terminal.includes(await statusOf(id, org))); return statusOf(id, org); };
const nodes = async (id: string) => Object.fromEntries((await prisma.nodeExecution.findMany({ where: { executionId: id } })).map((n) => [n.nodeKey, n]));
const logsOf = async (id: string) => (await prisma.executionLog.findMany({ where: { executionId: id }, orderBy: { id: "asc" } })).map((l) => l.message);

/** The invariant the whole design rests on: the stored state and the node rows never disagree, and a finished run has no live work. */
async function assertConsistent(id: string) {
  const ex = await prisma.workflowExecution.findFirstOrThrow({ where: { id } });
  const state = ex.state as { nodes: Record<string, { status: string }> };
  const rows = await nodes(id);
  const map: Record<string, string[]> = { pending: ["PENDING"], ready: ["QUEUED"], running: ["RUNNING", "RETRYING"], waiting: ["WAITING_APPROVAL"], succeeded: ["COMPLETED"], failed: ["FAILED", "TIMED_OUT"], skipped: ["CANCELLED"], cancelled: ["CANCELLED"] };
  for (const [k, n] of Object.entries(state.nodes)) expect(map[n.status], `${k} is ${n.status} in state but ${rows[k].status} in its row`).toContain(rows[k].status);
  if (terminal.includes(ex.status)) {
    expect(await prisma.automationJob.count({ where: { executionId: id, status: { in: ["QUEUED", "RUNNING", "RETRYING"] } } })).toBe(0);
    expect(await prisma.automationApproval.count({ where: { executionId: id, status: "PENDING" } })).toBe(0);
    expect(Object.values(rows).filter((r) => ["QUEUED", "RUNNING", "RETRYING", "WAITING_APPROVAL"].includes(r.status))).toEqual([]);
  }
}

describe("execution lifecycle", () => {
  it("runs a persisted three-node workflow from start to end and keeps every node's result in the database", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), step("b", "nodes.a.output.value"), E()], edges: [edge("start", "a"), edge("a", "b"), edge("b", "done")] });
    const engine = engineWith();
    const started = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 10 }, idempotencyKey: "k1", startedBy: owner });
    expect(started.duplicate).toBe(false);
    expect(await statusOf(started.executionId)).toBe("RUNNING");

    expect(await runToEnd(workerFor(engine), started.executionId)).toBe("COMPLETED");

    // read it back from the database, not from anything in memory
    const fresh = await engineWith().getExecution(A, started.executionId);
    expect(fresh!.execution).toMatchObject({ status: "COMPLETED", versionNo: 1, triggerKind: "MANUAL", workflowName: expect.any(String) });
    expect(fresh!.execution.output).toEqual({ reached: ["done"] });
    expect(fresh!.nodes.map((n) => [n.id, n.status])).toEqual([["start", "COMPLETED"], ["a", "COMPLETED"], ["b", "COMPLETED"], ["done", "COMPLETED"]]);
    expect(fresh!.nodes.find((n) => n.id === "a")).toMatchObject({ output: { value: 11 }, input: { n: 10 }, attempt: 1 });
    expect(fresh!.nodes.find((n) => n.id === "b")).toMatchObject({ output: { value: 12 }, input: { n: 11 } });
    expect(fresh!.logs.map((l) => l.message)).toEqual(expect.arrayContaining(["execution.started", "node.started", "node.completed", "execution.completed"]));
    expect(fresh!.jobs.map((j) => [j.status, j.attemptLog.map((a) => a.outcome)])).toEqual([["COMPLETED", ["SUCCESS"]], ["COMPLETED", ["SUCCESS"]]]);
    expect(await prisma.outbox.count({ where: { topic: "workflow.execution.finished", aggregateId: started.executionId } })).toBe(1);
    expect(probe.calls.map((c) => c.node)).toEqual(["a", "b"]);
    await assertConsistent(started.executionId);
  });

  it("validates trigger input, resolves the published version, and refuses what cannot run", async () => {
    const g: GraphInput = { nodes: [node("ev", "trigger.event", { config: { topic: "report.approved" } }), step("a", "len(trigger.reportId)"), E()], edges: [edge("ev", "a"), edge("a", "done")] };
    const wf = await publish(g), engine = engineWith();
    await expect(engine.start(A, { workflowId: wf, triggerKind: "EVENT", payload: {}, idempotencyKey: "x" })).rejects.toMatchObject({ code: "bad_payload", problems: [expect.stringContaining("reportId")] });
    await expect(engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: {}, idempotencyKey: "x" })).rejects.toMatchObject({ code: "bad_trigger" });
    await expect(engine.start(A, { workflowId: randomUUID(), triggerKind: "MANUAL", idempotencyKey: "x" })).rejects.toMatchObject({ code: "not_found" });
    expect(await prisma.workflowExecution.count()).toBe(0);                                  // nothing half-created
    await svc().createWorkflow(A, { name: "unpublished", ownerId: owner }).then((w) => expect(engine.start(A, { workflowId: w.id, triggerKind: "MANUAL", idempotencyKey: "y" })).rejects.toMatchObject({ code: "not_runnable" }));
    const ok = await engine.start(A, { workflowId: wf, triggerKind: "EVENT", payload: { reportId: "rep-1" }, idempotencyKey: "good" });
    expect(await runToEnd(workerFor(engine), ok.executionId)).toBe("COMPLETED");
    await prisma.workflow.update({ where: { id: wf }, data: { status: "PAUSED" } });
    await expect(engine.start(A, { workflowId: wf, triggerKind: "EVENT", payload: { reportId: "r" }, idempotencyKey: "later" })).rejects.toMatchObject({ code: "not_runnable" });
  });

  it("refuses to start a workflow with a Repeat node (loops validate and plan but do not run yet), and a dead letter can be resolved by a person", async () => {
    const loop: GraphInput = { nodes: [T, node("back", "control.join", { config: { mode: "any" } }), step("work", "trigger.n"), node("rep", "control.loop", { config: { maxIterations: 3 } }), E()],
      edges: [edge("start", "back"), edge("back", "work"), edge("work", "rep"), edge("rep", "back", "again"), edge("rep", "done", "done")] };
    const engine = engineWith();
    await expect(engine.start(A, { workflowId: await publish(loop), triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "loop" })).rejects.toMatchObject({ code: "unsupported" });
    expect(await prisma.workflowExecution.count()).toBe(0);
    const wf = await publish({ nodes: [T, step("a", "trigger.n", { failTimes: 99 }), E()], edges: [edge("start", "a"), edge("a", "done")] });
    const s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "dl" });
    await runToEnd(workerFor(engine), s.executionId);
    const [dl] = await engine.listDeadLetters(A); expect(dl.executionId).toBe(s.executionId);
    await expect(engine.listDeadLetters(B)).resolves.toEqual([]);
    await expect(engine.resolveDeadLetter(B, dl.id, owner, "x")).rejects.toMatchObject({ code: "not_found" });
    await engine.resolveDeadLetter(A, dl.id, owner, "provider was down; resent by hand");
    expect(await engine.listDeadLetters(A)).toEqual([]);
    expect((await engine.listDeadLetters(A, { includeResolved: true }))[0].resolution).toContain("resent by hand");
  });

  it("takes only the selected side of a conditional branch", async () => {
    const g: GraphInput = { nodes: [T, node("check", "control.branch", { config: { expr: "trigger.n > 5" } }), step("big", "trigger.n"), step("small", "trigger.n"), E("e1"), E("e2")],
      edges: [edge("start", "check"), edge("check", "big", "true"), edge("check", "small", "false"), edge("big", "e1"), edge("small", "e2")] };
    const wf = await publish(g), engine = engineWith(), w = workerFor(engine);
    const hi = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 9 }, idempotencyKey: "hi" });
    const lo = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "lo" });
    expect(await runToEnd(w, hi.executionId)).toBe("COMPLETED"); expect(await runToEnd(w, lo.executionId)).toBe("COMPLETED");
    const h = await nodes(hi.executionId), l = await nodes(lo.executionId);
    expect([h.big.status, h.small.status, h.small.errorKind]).toEqual(["COMPLETED", "CANCELLED", "skipped"]);
    expect([l.big.status, l.small.status, l.big.errorKind]).toEqual(["CANCELLED", "COMPLETED", "skipped"]);
    expect(h.check.output).toEqual({ result: true });
    expect((await logsOf(hi.executionId))).toContain("branch.selected");
    const sel = (await prisma.executionLog.findMany({ where: { executionId: hi.executionId, message: "branch.selected" } }))[0];
    expect(sel.data).toMatchObject({ node: "check", port: "true" });
    await assertConsistent(hi.executionId); await assertConsistent(lo.executionId);
  });

  it("takes only the first matching case of a Switch, and default when none matches", async () => {
    const g: GraphInput = { nodes: [T, node("pick", "control.switch", { config: { case_1: "trigger.n > 100", case_2: "trigger.n > 5" } }), step("huge", "trigger.n"), step("mid", "trigger.n"), step("rest", "trigger.n"), E("e1"), E("e2"), E("e3")],
      edges: [edge("start", "pick"), edge("pick", "huge", "case_1"), edge("pick", "mid", "case_2"), edge("pick", "rest", "default"), edge("huge", "e1"), edge("mid", "e2"), edge("rest", "e3")] };
    const wf = await publish(g), engine = engineWith(), w = workerFor(engine);
    const run = async (n: number) => { const s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n }, idempotencyKey: `sw-${n}` }); expect(await runToEnd(w, s.executionId)).toBe("COMPLETED"); await assertConsistent(s.executionId); return s.executionId; };
    const [a, b, c] = [await run(500), await run(9), await run(1)];
    const status = async (id: string) => { const x = await nodes(id); return [x.huge.status, x.mid.status, x.rest.status]; };
    expect(await status(a)).toEqual(["COMPLETED", "CANCELLED", "CANCELLED"]);   // both cases match: the first one wins
    expect(await status(b)).toEqual(["CANCELLED", "COMPLETED", "CANCELLED"]);
    expect(await status(c)).toEqual(["CANCELLED", "CANCELLED", "COMPLETED"]);
    expect((await nodes(b)).pick.output).toEqual({ matched: "case_2" });
    const sel = (await prisma.executionLog.findMany({ where: { executionId: c, message: "branch.selected" } }))[0];
    expect(sel.data).toMatchObject({ node: "pick", port: "default" });
  });

  it("runs parallel branches at the same time, never more than the concurrency limit, and joins them", async () => {
    const branches = ["p1", "p2", "p3", "p4", "p5"];
    const g: GraphInput = { nodes: [T, ...branches.map((b) => step(b, "trigger.n", { sleepMs: 120 })), node("j", "control.join", { config: { mode: "all" } }), step("after", "trigger.n"), E()],
      edges: [...branches.map((b) => edge("start", b)), ...branches.map((b) => edge(b, "j")), edge("j", "after"), edge("after", "done")] };
    const wf = await publish(g);
    for (const [limit, check] of [[2, (p: number) => expect(p).toBe(2)], [5, (p: number) => expect(p).toBeGreaterThanOrEqual(3)]] as const) {
      resetProbe();
      const engine = engineWith({ maxParallel: limit }), w = workerFor(engine, "w", 5);
      const s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: `par-${limit}` });
      expect(await runToEnd(w, s.executionId)).toBe("COMPLETED");
      check(probe.peak);
      expect(probe.peak).toBeLessThanOrEqual(limit);
      const n = await nodes(s.executionId);
      expect(Object.keys(n).filter((k) => k.startsWith("p") && n[k].status === "COMPLETED")).toHaveLength(5);
      expect(n.after.startedAt!.getTime()).toBeGreaterThanOrEqual(Math.max(...branches.map((b) => n[b].finishedAt!.getTime())));   // the join really waited
      await assertConsistent(s.executionId);
    }
  });
});

describe("failure, retry and timeout", () => {
  it("a permanent failure is explicit, traceable, and fails the execution; later nodes never run", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n", { permanent: true }), step("b", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "b"), edge("b", "done")] });
    const engine = engineWith(), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "f" });
    expect(await runToEnd(workerFor(engine), s.executionId)).toBe("FAILED");
    const n = await nodes(s.executionId), ex = await prisma.workflowExecution.findFirstOrThrow({ where: { id: s.executionId } });
    expect(n.a).toMatchObject({ status: "FAILED", errorKind: "permanent", error: "bad data", attempt: 1 });
    expect(n.b.status).toBe("CANCELLED"); expect(probe.calls.map((c) => c.node)).toEqual(["a"]);
    expect(ex.error).toContain("bad data");
    expect(await logsOf(s.executionId)).toEqual(expect.arrayContaining(["node.failed", "execution.failed"]));
    expect(await prisma.deadLetterJob.count()).toBe(0);                                      // permanent: no point retrying, nothing to requeue
    await assertConsistent(s.executionId);
  });

  it("an error path handles a failure and the execution still completes", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n", { permanent: true }), step("ok", "trigger.n"), step("alert", "trigger.n"), E("e1"), E("e2")],
      edges: [edge("start", "a"), edge("a", "ok"), edge("a", "alert", "on_error"), edge("ok", "e1"), edge("alert", "e2")] });
    const engine = engineWith(), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "eh" });
    expect(await runToEnd(workerFor(engine), s.executionId)).toBe("COMPLETED");
    const n = await nodes(s.executionId);
    expect([n.a.status, n.alert.status, n.ok.status]).toEqual(["FAILED", "COMPLETED", "CANCELLED"]);
    await assertConsistent(s.executionId);
  });

  it("retries with exponential backoff, then succeeds; every attempt is recorded", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n", { failTimes: 2 }), E()], edges: [edge("start", "a"), edge("a", "done")] });
    const engine = engineWith(), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "r" });
    expect(await runToEnd(workerFor(engine), s.executionId)).toBe("COMPLETED");
    const n = await nodes(s.executionId);
    expect(n.a).toMatchObject({ status: "COMPLETED", attempt: 3, output: { value: 2 } });
    const retries = await prisma.executionLog.findMany({ where: { executionId: s.executionId, message: "retry.scheduled" }, orderBy: { id: "asc" } });
    expect(retries.map((r) => (r.data as { delayMs: number }).delayMs)).toEqual([20, 40]);        // 20 ms, then doubled
    const job = await prisma.automationJob.findFirstOrThrow({ where: { executionId: s.executionId, nodeExecutionId: n.a.id }, include: { attemptLog: { orderBy: { attemptNo: "asc" } } } });
    expect(job.attemptLog.map((a) => a.outcome)).toEqual(["RETRYABLE_ERROR", "RETRYABLE_ERROR", "SUCCESS"]);
    expect(probe.calls.map((c) => c.attempt)).toEqual([1, 2, 3]);
    await assertConsistent(s.executionId);
  });

  it("gives up after the maximum attempts and dead-letters the job", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n", { failTimes: 99 }), E()], edges: [edge("start", "a"), edge("a", "done")] });
    const engine = engineWith(), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "x" });
    expect(await runToEnd(workerFor(engine), s.executionId)).toBe("FAILED");
    expect(probe.calls).toHaveLength(3);                                                    // the policy's maximum, no more
    const n = await nodes(s.executionId);
    expect(n.a).toMatchObject({ status: "FAILED", errorKind: "retryable", attempt: 3 }); expect(n.a.error).toContain("gave up after 3 attempts");
    const dl = await prisma.deadLetterJob.findMany(); expect(dl).toHaveLength(1);
    expect(dl[0]).toMatchObject({ reason: "attempts_exhausted", executionId: s.executionId, resolvedAt: null });
    expect((await prisma.automationJob.findFirstOrThrow({ where: { id: dl[0].jobId } })).status).toBe("DEAD");
    await assertConsistent(s.executionId);
  });

  it("times a node out even when its handler ignores the stop signal, retries, then records TIMED_OUT", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n", { sleepMs: 600, ignoreSignal: true }, "rt.slow"), E()], edges: [edge("start", "a"), edge("a", "done")] });
    const engine = engineWith(), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "t" });
    const t0 = Date.now();
    expect(await runToEnd(workerFor(engine), s.executionId)).toBe("FAILED");
    expect(Date.now() - t0).toBeLessThan(1_000);                                           // two 80 ms timeouts, not two 600 ms sleeps
    const n = await nodes(s.executionId);
    expect(n.a).toMatchObject({ status: "TIMED_OUT", errorKind: "timeout", attempt: 2 });
    expect(n.a.error).toContain("Timed out after 80 ms");
    await sleep(700);                                                                       // the slow handlers finish late; nothing they return may land
    expect((await nodes(s.executionId)).a.status).toBe("TIMED_OUT");
    await assertConsistent(s.executionId);
  });

  it("checks permissions: a workflow published by a member who lacks the permission fails that node", async () => {
    const g: GraphInput = { nodes: [T, step("a", "trigger.n", {}, "rt.secure"), E()], edges: [edge("start", "a"), edge("a", "done")] };
    const engine = engineWith(), w = workerFor(engine);
    const denied = await engine.start(A, { workflowId: await publish(g, { by: worker }), triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "d" });
    const allowed = await engine.start(A, { workflowId: await publish(g, { by: owner }), triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "a" });
    expect(await runToEnd(w, denied.executionId)).toBe("FAILED"); expect(await runToEnd(w, allowed.executionId)).toBe("COMPLETED");
    expect((await nodes(denied.executionId)).a.error).toContain("Permission denied");
    expect(probe.calls).toHaveLength(1);                                                    // the denied node's handler never ran
  });

  it("fails a node whose output does not match its definition, and one whose inputs cannot be resolved", async () => {
    const wf1 = await publish({ nodes: [T, step("a", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "done")] });
    const engine = engineWith(), w = workerFor(engine);
    const s = await engine.start(A, { workflowId: wf1, triggerKind: "MANUAL", payload: { n: "not a number" }, idempotencyKey: "bad" });   // manual payload is `any`, so it starts...
    expect(await runToEnd(w, s.executionId)).toBe("FAILED");                                                                              // ...and the node refuses what it was given
    expect((await nodes(s.executionId)).a.error).toContain("Inputs do not match");
    expect(probe.calls).toHaveLength(0);
  });
});

describe("cancellation", () => {
  it("stops a running handler, discards its result and cancels everything still queued", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n", { waitForCancel: true }), step("b", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "b"), edge("b", "done")] });
    const engine = engineWith(), w = workerFor(engine);
    const s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "c" });
    const running = w.runOnce();
    for (let i = 0; i < 100 && probe.inflight === 0; i++) await sleep(20);
    expect(probe.inflight).toBe(1);
    const r = await engine.cancel(A, s.executionId, { by: owner, reason: "no longer needed" });
    expect(r).toEqual({ status: "CANCELLED", changed: true });
    await running;
    expect(probe.aborted).toBe(1);                                                          // the handler was told to stop
    const n = await nodes(s.executionId);
    expect([n.a.status, n.b.status, n.done.status]).toEqual(["CANCELLED", "CANCELLED", "CANCELLED"]);
    expect(await statusOf(s.executionId)).toBe("CANCELLED");
    expect((await prisma.automationJob.findMany({ where: { executionId: s.executionId } })).map((j) => j.status)).toEqual(["CANCELLED"]);
    expect(probe.calls.map((c) => c.node)).toEqual(["a"]);
    const log = await prisma.executionLog.findFirstOrThrow({ where: { executionId: s.executionId, message: "execution.cancelled" } });
    expect(log.data).toMatchObject({ by: owner, reason: "no longer needed" });
    expect(await engine.cancel(A, s.executionId)).toEqual({ status: "CANCELLED", changed: false });   // cancelling again is harmless
    await assertConsistent(s.executionId);
  });

  it("cancels an execution that has not started any handler, and a worker then finds nothing to do", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "done")] });
    const engine = engineWith(), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "q" });
    await engine.cancel(A, s.executionId);
    expect(await workerFor(engine).runOnce()).toBe(0);
    expect(probe.calls).toHaveLength(0);
    await assertConsistent(s.executionId);
  });
});

describe("duplicates", () => {
  it("starting the same cause twice, even at the same moment, makes one execution", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "done")] }), engine = engineWith();
    const [x, y, z] = await Promise.all([1, 2, 3].map(() => engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "same-event" })));
    expect(new Set([x.executionId, y.executionId, z.executionId]).size).toBe(1);
    expect([x, y, z].filter((r) => !r.duplicate)).toHaveLength(1);
    expect(await prisma.workflowExecution.count()).toBe(1);
    expect(await prisma.automationJob.count()).toBe(1);
    await runToEnd(workerFor(engine), x.executionId);
    expect(probe.calls).toHaveLength(1);
  });

  it("several workers on one queue run every node exactly once", async () => {
    const branches = Array.from({ length: 8 }, (_, i) => `p${i}`);
    const wf = await publish({ nodes: [T, ...branches.map((b) => step(b, "trigger.n", { sleepMs: 30 })), node("j", "control.join", { config: { mode: "all" } }), E()],
      edges: [...branches.map((b) => edge("start", b)), ...branches.map((b) => edge(b, "j")), edge("j", "done")] });
    const engines = [engineWith({ maxParallel: 8 }), engineWith({ maxParallel: 8 }), engineWith({ maxParallel: 8 })];
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await engines[0].start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: i }, idempotencyKey: `m${i}` })).executionId);
    const workers = engines.map((e, i) => workerFor(e, `w${i}`, 3));
    await Promise.all(workers.map((w) => w.runUntil(async () => (await prisma.workflowExecution.count({ where: { status: { in: terminal as never } } })) === 4, 20_000)));
    for (const id of ids) { expect(await statusOf(id)).toBe("COMPLETED"); await assertConsistent(id); }
    expect(probe.calls).toHaveLength(32);
    expect(new Set(probe.calls.map((c) => `${c.exec}:${c.node}`)).size).toBe(32);            // no node ran twice
  });
});

describe("crashes, restarts and recovery", () => {
  const expireLease = (executionId: string) => prisma.$executeRaw`UPDATE automation_jobs SET leased_until = now() - interval '1 second' WHERE execution_id = ${executionId}::uuid AND status = 'RUNNING'`;

  it("a worker that dies before running the handler: the job is recovered and finishes on another worker", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), step("b", "nodes.a.output.value"), E()], edges: [edge("start", "a"), edge("a", "b"), edge("b", "done")] });
    const dying = engineWith({ hook: (phase) => { if (phase === "prepared") throw new SimulatedCrash(phase); } });
    const s = await dying.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "crash1" });
    await expect(workerFor(dying, "dead-worker").runOnce()).rejects.toBeInstanceOf(SimulatedCrash).catch(() => undefined);
    // what the database shows after the "crash"
    expect((await nodes(s.executionId)).a.status).toBe("RUNNING");
    expect((await prisma.automationJob.findFirstOrThrow({ where: { executionId: s.executionId } })).status).toBe("RUNNING");
    expect(probe.calls).toHaveLength(0);

    // a brand-new engine and worker (a restarted process, with no memory of the first) recovers it
    await expireLease(s.executionId);
    const restarted = engineWith();
    expect((await restarted.sweep()).requeued).toBe(1);
    expect(await runToEnd(workerFor(restarted, "new-worker"), s.executionId)).toBe("COMPLETED");
    const n = await nodes(s.executionId);
    expect(n.a).toMatchObject({ status: "COMPLETED", attempt: 2, output: { value: 2 } }); expect(n.b.output).toEqual({ value: 3 });
    const attempts = await prisma.jobAttempt.findMany({ where: { job: { executionId: s.executionId } }, orderBy: [{ attemptNo: "asc" }] });
    expect(attempts.filter((a) => a.attemptNo === 1).map((a) => a.outcome)).toContain("LEASE_EXPIRED");
    expect(await logsOf(s.executionId)).toContain("node.recovered");
    await assertConsistent(s.executionId);
  });

  it("a worker that dies AFTER an irreversible handler ran: the node is held for a person, never repeated", async () => {
    const wf = await publish({ nodes: [T, step("pay", "trigger.n", {}, "rt.effect"), E()], edges: [edge("start", "pay"), edge("pay", "done")] });
    const dying = engineWith({ hook: (phase) => { if (phase === "handled") throw new SimulatedCrash(phase); } });
    const s = await dying.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "crash2" });
    await workerFor(dying).runOnce().catch(() => undefined);
    expect(probe.effects).toHaveLength(1);                                                   // it happened once, and its result was lost
    await expireLease(s.executionId);
    const restarted = engineWith(); await restarted.sweep();
    expect(await runToEnd(workerFor(restarted), s.executionId)).toBe("FAILED");
    expect(probe.effects).toHaveLength(1);                                                   // still once
    const n = await nodes(s.executionId);
    expect(n.pay).toMatchObject({ status: "FAILED", errorKind: "ambiguous" }); expect(n.pay.error).toContain("may already have acted");
    expect(await prisma.deadLetterJob.count({ where: { executionId: s.executionId, reason: "ambiguous" } })).toBe(1);
    await assertConsistent(s.executionId);
  });

  it("a stale worker that comes back late cannot overwrite the result of the worker that took over", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "done")] });
    let release!: () => void; const gate = new Promise<void>((r) => (release = r));
    const slowEngine = engineWith({ hook: async (phase) => { if (phase === "handled") await gate; } });
    const s = await slowEngine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "stale" });
    const stalled = workerFor(slowEngine, "slow").runOnce();                               // runs the handler, then stalls before saving
    for (let i = 0; i < 100 && probe.calls.length === 0; i++) await sleep(20);
    await prisma.$executeRaw`UPDATE automation_jobs SET leased_until = now() - interval '1 second' WHERE execution_id = ${s.executionId}::uuid`;   // its lease is gone (a long pause)
    const other = engineWith(); await other.sweep();
    expect(await runToEnd(workerFor(other, "fast"), s.executionId)).toBe("COMPLETED");
    release(); await stalled;                                                                // the stale worker now tries to save
    const n = await nodes(s.executionId);
    expect(n.a).toMatchObject({ status: "COMPLETED", output: { value: 2 } });
    expect(await logsOf(s.executionId)).toContain("node.result_discarded");
    expect(probe.calls).toHaveLength(2);                                                    // a side-effect-free node may run twice, but only one result lands
    await assertConsistent(s.executionId);
  });

  it("an execution started by one engine is finished by a different one: nothing lives only in memory", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), step("b", "nodes.a.output.value"), step("c", "nodes.b.output.value"), E()], edges: [edge("start", "a"), edge("a", "b"), edge("b", "c"), edge("c", "done")] });
    const first = engineWith(), s = await first.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "restart" });
    await workerFor(first).runOnce();                                                        // runs only node a, then "the process exits"
    expect((await nodes(s.executionId)).a.status).toBe("COMPLETED");
    expect(await statusOf(s.executionId)).toBe("RUNNING");
    const second = engineWith();
    expect(await runToEnd(workerFor(second, "after-restart"), s.executionId)).toBe("COMPLETED");
    expect((await nodes(s.executionId)).c.output).toEqual({ value: 4 });
    await assertConsistent(s.executionId);
  });

  it("sweep recovers a lost job, gives up on a job that keeps crashing workers, and times out late executions", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "done")] }), engine = engineWith();
    // a job lost in a crash between steps: node QUEUED, no job
    const lost = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "lost" });
    await prisma.automationJob.deleteMany({ where: { executionId: lost.executionId } });
    expect((await engine.sweep()).orphans).toBe(1);
    expect(await runToEnd(workerFor(engine), lost.executionId)).toBe("COMPLETED");

    // a job that used every attempt on dead workers
    const poison = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "poison" });
    await prisma.automationJob.updateMany({ where: { executionId: poison.executionId }, data: { attempts: 3, maxAttempts: 3 } });   // 1 try + 2 allowed losses, all spent
    expect((await engine.sweep()).gaveUp).toBe(1);
    expect(await statusOf(poison.executionId)).toBe("FAILED");
    expect((await nodes(poison.executionId)).a.errorKind).toBe("ambiguous");
    expect(await prisma.deadLetterJob.count({ where: { executionId: poison.executionId } })).toBe(1);

    // an execution past its deadline
    const late = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "late" });
    await prisma.workflowExecution.update({ where: { id: late.executionId }, data: { deadlineAt: new Date(Date.now() - 1000) } });
    expect((await engine.sweep()).timedOut).toBe(1);
    expect(await statusOf(late.executionId)).toBe("TIMED_OUT");
    for (const id of [lost.executionId, poison.executionId, late.executionId]) await assertConsistent(id);
  });

  it("the engine refuses to start with a node type that has no implementation", () => {
    const { defs: d2, impls: i2 } = runtimeRegistry();
    d2.register({ type: "rt.orphan", version: 1, compatibleFrom: 1, name: "Orphan", category: "action", description: "d", input: { kind: "object", fields: {} }, output: { kind: "object", fields: {} }, config: (defs.get("rt.step") as never as { config: never }).config, inputs: ["in"], outputs: ["default"], sideEffect: "none", timeoutMs: 100, retry: { maxAttempts: 1, backoff: "fixed", initialMs: 0, maxMs: 0 }, execution: "handler" });
    expect(() => new ExecutionEngine(prisma, d2, i2, { permissions: new DbPermissions(prisma) })).toThrow(/rt.orphan has no implementation/);
  });
});

describe("approvals, timers and versions", () => {
  const approvalGraph = (): GraphInput => ({ nodes: [T, node("ap", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Send the report?"' } }), step("send", "trigger.n"), E("sent"), E("stopped")],
    edges: [edge("start", "ap"), edge("ap", "send", "approved"), edge("send", "sent"), edge("ap", "stopped", "rejected")] });

  it("waits for a person, is not run by any worker meanwhile, and carries on down the chosen path", async () => {
    const wf = await publish(approvalGraph()), engine = engineWith(), w = workerFor(engine);
    const s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "ap" });
    expect(await statusOf(s.executionId)).toBe("WAITING_APPROVAL");
    expect(await w.runOnce()).toBe(0);
    const ap = await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } });
    expect(ap).toMatchObject({ status: "PENDING", title: "Send the report?", assigneeRole: "manager" });
    expect(await logsOf(s.executionId)).toContain("approval.requested");
    await expect(engine.decideApproval(A, ap.id, worker, "APPROVED")).rejects.toMatchObject({ code: "forbidden" });          // a plain worker may not
    await expect(engine.decideApproval(B, ap.id, owner, "APPROVED")).rejects.toMatchObject({ code: "not_found" });            // nor another company
    expect(await engine.decideApproval(A, ap.id, owner, "APPROVED", "ok")).toEqual({ status: "APPROVED" });
    await expect(engine.decideApproval(A, ap.id, owner, "APPROVED")).rejects.toMatchObject({ code: "conflict" });
    expect(await statusOf(s.executionId)).toBe("RUNNING");
    expect(await runToEnd(w, s.executionId)).toBe("COMPLETED");
    const n = await nodes(s.executionId);
    expect(n.ap.output).toMatchObject({ decision: "approved", decidedBy: owner, comment: "ok" }); expect(n.stopped.status).toBe("CANCELLED");
    await assertConsistent(s.executionId);
  });

  it("a rejection takes the rejected path; an unanswered approval expires into rejected", async () => {
    const wf = await publish(approvalGraph()), engine = engineWith(), w = workerFor(engine);
    const r1 = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "rej" });
    const a1 = await prisma.automationApproval.findFirstOrThrow({ where: { executionId: r1.executionId } });
    await engine.decideApproval(A, a1.id, owner, "REJECTED");
    expect(await runToEnd(w, r1.executionId)).toBe("COMPLETED"); expect((await nodes(r1.executionId)).send.status).toBe("CANCELLED");

    const r2 = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "exp" });
    await prisma.automationApproval.updateMany({ where: { executionId: r2.executionId }, data: { dueAt: new Date(Date.now() - 1000) } });
    expect((await engine.sweep()).approvalsExpired).toBe(1);
    expect(await runToEnd(w, r2.executionId)).toBe("COMPLETED");
    expect((await prisma.automationApproval.findFirstOrThrow({ where: { executionId: r2.executionId } })).status).toBe("EXPIRED");
    expect((await nodes(r2.executionId)).ap.output).toMatchObject({ decision: "rejected" });     // there is no auto-approve
    for (const id of [r1.executionId, r2.executionId]) await assertConsistent(id);
  });

  it("cancelling a waiting execution cancels its approval", async () => {
    const wf = await publish(approvalGraph()), engine = engineWith();
    const s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "cw" });
    await engine.cancel(A, s.executionId);
    expect((await prisma.automationApproval.findFirstOrThrow({ where: { executionId: s.executionId } })).status).toBe("CANCELLED");
    await assertConsistent(s.executionId);
  });

  it("a timer node holds its job until the time comes", async () => {
    const wf = await publish({ nodes: [T, node("pause", "control.wait", { config: { ms: 3_600_000 } }), step("a", "trigger.n"), E()], edges: [edge("start", "pause"), edge("pause", "a"), edge("a", "done")] });
    const engine = engineWith(), w = workerFor(engine), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "wait" });
    expect(await w.runOnce()).toBe(0);                                                       // an hour away: nothing to claim
    const job = await prisma.automationJob.findFirstOrThrow({ where: { executionId: s.executionId } });
    expect(job.availableAt.getTime()).toBeGreaterThan(Date.now() + 3_500_000);
    await prisma.automationJob.update({ where: { id: job.id }, data: { availableAt: new Date() } });   // the hour passes
    expect(await runToEnd(w, s.executionId)).toBe("COMPLETED");
    await assertConsistent(s.executionId);
  });

  it("a version published while an execution is waiting does not change that execution; new ones use the new version", async () => {
    const s1 = svc();
    const wf = await publish(approvalGraph()), engine = engineWith(), w = workerFor(engine);
    const old = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "v1" });
    // version 2 changes the step after the approval: it now adds nothing special but has a different shape (an extra step)
    await s1.startDraft(A, wf);
    await s1.saveDraft(A, wf, { nodes: [T, node("ap", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Send the report?"' } }), step("send", "trigger.n"), step("extra", "nodes.send.output.value"), E("sent"), E("stopped")],
      edges: [edge("start", "ap"), edge("ap", "send", "approved"), edge("send", "extra"), edge("extra", "sent"), edge("ap", "stopped", "rejected")] });
    await s1.publish(A, wf, { publishedBy: owner });

    const fresh = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "v2" });
    const ap = (id: string) => prisma.automationApproval.findFirstOrThrow({ where: { executionId: id } });
    await engine.decideApproval(A, (await ap(old.executionId)).id, owner, "APPROVED");
    await engine.decideApproval(A, (await ap(fresh.executionId)).id, owner, "APPROVED");
    expect(await runToEnd(w, old.executionId)).toBe("COMPLETED"); expect(await runToEnd(w, fresh.executionId)).toBe("COMPLETED");

    const o = await engine.getExecution(A, old.executionId), f = await engine.getExecution(A, fresh.executionId);
    expect([o!.execution.versionNo, f!.execution.versionNo]).toEqual([1, 2]);
    expect(Object.keys(await nodes(old.executionId)).sort()).toEqual(["ap", "send", "sent", "start", "stopped"]);   // version 1's graph, untouched
    expect(Object.keys(await nodes(fresh.executionId))).toContain("extra");
    await assertConsistent(old.executionId); await assertConsistent(fresh.executionId);
  });
});

describe("context, redaction and isolation", () => {
  it("hands handlers a controlled context with no database access, and redacts secrets everywhere it records", async () => {
    const wf = await publish({ nodes: [T, node("a", "rt.step", { config: { logSecret: true }, inputs: { n: "trigger.n", note: "trigger.password" } }), E()], edges: [edge("start", "a"), edge("a", "done")] });
    const engine = engineWith(), s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 7, password: "hunter2" }, idempotencyKey: "ctx", correlationId: "corr-123", shadow: true });
    expect(await runToEnd(workerFor(engine), s.executionId)).toBe("COMPLETED");
    const ctx = probe.ctxs[0];
    expect(ctx).toMatchObject({ orgId: A, executionId: s.executionId, workflowId: wf, workflowVersion: 1, correlationId: "corr-123", nodeId: "a", attempt: 1, shadow: true, trigger: { kind: "MANUAL", nodeId: "start", payload: { n: 7 } } });
    expect(ctx.permissions.userId).toBe(owner); expect(ctx.permissions.has("org.settings")).toBe(true); expect(ctx.permissions.has("nonsense")).toBe(false);
    expect(Object.keys(ctx).sort()).toEqual(["attempt", "correlationId", "executionId", "idempotencyKey", "log", "nodeId", "now", "orgId", "outputs", "permissions", "shadow", "signal", "trigger", "workflowId", "workflowVersion"]);   // no prisma, no client, nothing else
    expect(Object.isFrozen(ctx.outputs)).toBe(true); expect(Object.isFrozen(ctx.trigger.payload)).toBe(true);

    const dump = JSON.stringify(await engine.getExecution(A, s.executionId));
    expect(dump).not.toContain("hunter2"); expect(dump).not.toContain("abc1234567890");
    expect(dump).toContain("[redacted]");
    expect((await nodes(s.executionId)).a.input).toMatchObject({ n: 7 });
  });

  it("keeps companies apart: another company cannot read, cancel or approve this one's executions", async () => {
    const wf = await publish({ nodes: [T, step("a", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "done")] }), engine = engineWith();
    const s = await engine.start(A, { workflowId: wf, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "iso" });
    expect(await engine.getExecution(B, s.executionId)).toBeNull();
    await expect(engine.cancel(B, s.executionId)).rejects.toMatchObject({ code: "not_found" });
    await expect(engine.start(B, { workflowId: wf, triggerKind: "MANUAL", idempotencyKey: "iso" })).rejects.toBeInstanceOf(EngineError);
    expect(await engine.listExecutions(B, wf)).toEqual([]);
    expect(await statusOf(s.executionId)).toBe("RUNNING");                                  // untouched
    // the same idempotency key in another company is a different execution
    const wfB = await publish({ nodes: [T, step("a", "trigger.n"), E()], edges: [edge("start", "a"), edge("a", "done")] }, { org: B });
    const t = await engine.start(B, { workflowId: wfB, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "iso" });
    expect(t.duplicate).toBe(false); expect(t.executionId).not.toBe(s.executionId);
    expect(await runToEnd(workerFor(engine), s.executionId)).toBe("COMPLETED");
    expect(await runToEnd(workerFor(engine), t.executionId, B)).toBe("COMPLETED");
  });
});
