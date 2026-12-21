import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelJob, claimJobs, completeJob, failJob, listJobs, listWorkers, markCrashedWorkers, queueOverview, registerWorker, requeueDeadJob, submitJob, createClient, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import { PermanentError } from "../handler";
import { PrismaStore } from "../prisma-store";
import { WorkflowVersioning } from "../versions";
import { edge, end, node } from "../testkit";
import { DbPermissions, ExecutionEngine, WorkerRuntime, type JobKind, type RuntimeOptions } from "./index";
import { probe, resetProbe, runtimeRegistry } from "./testkit";

const { defs, impls } = runtimeRegistry();
let prisma: PrismaClient, A: string, owner: string, exec: string;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const Q = "q2";   // generic jobs use their own queue, so the engine's own run_node jobs are never mixed in

beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(async () => {
  resetProbe();
  await resetDb(prisma);
  A = (await seedOrg(prisma, "Alpha")).org.id;
  owner = (await prisma.user.create({ data: { name: "Owner", email: `${randomUUID()}@x.test` } })).id;
  await prisma.membership.create({ data: { orgId: A, userId: owner, role: "owner" } });
  const s = new WorkflowVersioning(new PrismaStore(prisma), defs);
  const wf = await s.createWorkflow(A, { name: "host", ownerId: owner });
  await s.saveDraft(A, wf.id, { nodes: [node("start", "trigger.manual"), end("done")], edges: [edge("start", "done")] });
  await s.publish(A, wf.id, { publishedBy: owner });
  exec = (await engineWith().start(A, { workflowId: wf.id, triggerKind: "MANUAL", payload: {}, idempotencyKey: "host", startedBy: owner })).executionId;
  await prisma.automationJob.updateMany({ where: { executionId: exec }, data: { status: "CANCELLED", completedAt: new Date() } });   // the host execution's own job is not part of these tests
});

const engineWith = (leaseMs = 400) => new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma), leaseMs, heartbeatMs: 40 });
const runtime = (id: string, o: RuntimeOptions = {}, engine = engineWith()) => new WorkerRuntime(prisma, engine, { workerId: id, queue: Q, pollMs: 15, workerBeatMs: 50, sweepMs: 60, errorBackoffMs: 10, concurrency: 4, ...o });
const job = (key: string, o: Partial<Parameters<typeof submitJob>[1]> = {}) => submitJob(prisma, { orgId: A, executionId: exec, kind: "test.work", idempotencyKey: key, queue: Q, ...o });
const kind = (handle: JobKind["handle"], o: Partial<JobKind> = {}): JobKind => ({ kind: "test.work", retry: { initialMs: 10, maxMs: 10 }, timeoutMs: 2_000, handle, ...o });
const get = (id: string) => prisma.automationJob.findFirstOrThrow({ where: { id } });
async function until(cond: () => Promise<boolean>, ms = 8_000) { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return; await sleep(20); } throw new Error("condition not reached in time"); }
const allIn = (status: string, n: number) => async () => (await prisma.automationJob.count({ where: { queue: Q, status: status as never } })) === n;

describe("submission, priority and scheduling", () => {
  it("runs higher priority first, and never before a job's scheduled time", async () => {
    await job("low", { priority: -5 }); await job("mid", { priority: 0 }); await job("high", { priority: 50 });
    const later = await job("later", { priority: 100, availableAt: new Date(Date.now() + 600) });
    const seen: string[] = []; const byId = new Map<string, string>();
    for (const k of ["low", "mid", "high", "later"]) byId.set((await prisma.automationJob.findFirstOrThrow({ where: { idempotencyKey: k } })).id, k);
    const r2 = runtime("w2", { concurrency: 1 }).register(kind((j) => { seen.push(byId.get(j.id)!); }));
    for (let i = 0; i < 3; i++) await r2.runOnce();
    expect(seen).toEqual(["high", "mid", "low"]);                         // priority order
    expect((await get(later.id)).status).toBe("QUEUED");                   // not yet available
    await sleep(650);
    await r2.runOnce();
    expect(seen).toEqual(["high", "mid", "low", "later"]);
  });

  it("treats a second submit with the same key as the same job", async () => {
    const a = await job("same"), b = await job("same");
    expect(b).toEqual({ id: a.id, duplicate: true });
    expect(await prisma.automationJob.count({ where: { queue: Q } })).toBe(1);
    let runs = 0;
    await runtime("w1").register(kind(() => { runs++; })).runOnce();
    await runtime("w1b").register(kind(() => { runs++; })).runOnce();
    expect(runs).toBe(1);
  });

  it("rejects malformed submissions", async () => {
    await expect(job("k", { kind: "Bad Kind" })).rejects.toMatchObject({ code: "invalid" });
    await expect(job("k", { priority: 500 })).rejects.toMatchObject({ code: "invalid" });
    await expect(job("")).rejects.toMatchObject({ code: "invalid" });
    await expect(job("k", { maxAttempts: 0 })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("competing workers", () => {
  it("lets 8 workers share 120 jobs with every job handled exactly once", async () => {
    for (let i = 0; i < 120; i++) await job(`j${i}`);
    const handled: string[] = [];
    const rts = Array.from({ length: 8 }, (_, i) => runtime(`w${i}`, { concurrency: 3 }).register(kind(async (j) => { handled.push(j.id); await sleep(5); })));
    for (const r of rts) await r.start();
    await until(allIn("COMPLETED", 120), 20_000);
    for (const r of rts) await r.stop();
    expect(handled.length).toBe(120);
    expect(new Set(handled).size).toBe(120);
    const used = new Set((await prisma.jobAttempt.findMany({ where: { jobId: { in: handled } } })).map((a) => a.workerId));
    expect(used.size).toBeGreaterThan(1);                                  // the work really was shared
    expect((await prisma.jobAttempt.count({ where: { attemptNo: { gt: 1 } } }))).toBe(0);
  });

  it("never gives one job to two claimers, even when they claim at the same instant", async () => {
    for (let i = 0; i < 40; i++) await job(`c${i}`);
    const batches = await Promise.all(Array.from({ length: 10 }, (_, i) => claimJobs(prisma, { workerId: `c${i}`, limit: 10, leaseMs: 5_000, queue: Q })));
    const ids = batches.flat().map((j) => j.id);
    expect(ids.length).toBe(40);
    expect(new Set(ids).size).toBe(40);
  });

  it("respects the concurrency limit", async () => {
    for (let i = 0; i < 12; i++) await job(`p${i}`);
    let now = 0, peak = 0;
    const r = runtime("w1", { concurrency: 3 }).register(kind(async () => { now++; peak = Math.max(peak, now); await sleep(40); now--; }));
    await r.start(); await until(allIn("COMPLETED", 12)); await r.stop();
    expect(peak).toBe(3);
  });

  it("only claims job kinds it has a handler for", async () => {
    await job("a"); await job("b", { kind: "test.other" });
    const r = runtime("w1").register(kind(() => undefined));
    expect(await r.runOnce()).toBe(1);
    expect((await prisma.automationJob.findFirstOrThrow({ where: { idempotencyKey: "b" } })).status).toBe("QUEUED");
    expect(await claimJobs(prisma, { workerId: "x", queue: Q, kinds: ["nothing"] })).toEqual([]);
  });
});

describe("leases, crashes and duplicate delivery", () => {
  it("returns a dead worker's job to the queue and ignores that worker's late result", async () => {
    const { id } = await job("lease");
    const [stale] = await claimJobs(prisma, { workerId: "dead-worker", leaseMs: 60, queue: Q });
    expect(stale.id).toBe(id);
    expect(await claimJobs(prisma, { workerId: "other", queue: Q })).toEqual([]);                    // leased: nobody else may take it
    await sleep(120);
    const r = runtime("w2"); r.register(kind(() => undefined));
    expect((await engineWith().sweep()).requeued).toBe(1);
    expect(await r.runOnce()).toBe(1);
    const row = await get(id);
    expect(row.status).toBe("COMPLETED"); expect(row.attempts).toBe(2);
    // the first worker wakes up and tries to report: both of its reports are refused
    expect(await completeJob(prisma, id, stale.leaseToken)).toBe(false);
    expect(await failJob(prisma, stale, { error: "late", retryInMs: 10 })).toBe("stale");
    expect((await get(id)).status).toBe("COMPLETED");
  });

  it("recovers an expired job on its own: a running worker's sweep requeues it and the worker runs it", async () => {
    const { id } = await job("takeover");
    await claimJobs(prisma, { workerId: "dead", leaseMs: 50, queue: Q });
    await sleep(100);
    const r = runtime("w2", { sweepMs: 40 }).register(kind(() => undefined));
    await r.start(); await until(allIn("COMPLETED", 1)); await r.stop();
    expect((await get(id)).attempts).toBe(2);
  });

  it("delivers at least once: a handler that is run twice for one job sees the same idempotency key", async () => {
    const { id } = await job("dup", { maxAttempts: 4 });
    const keys: string[] = [];
    const r = runtime("w1").register(kind((_, ctx) => { keys.push(ctx.idempotencyKey); if (keys.length === 1) throw new Error("connection reset"); }));
    await r.start(); await until(allIn("COMPLETED", 1)); await r.stop();
    expect(keys).toEqual([id, id]);
  });

  it("stops a running handler when its job is cancelled, and drops the result", async () => {
    const { id } = await job("cancel-running");
    let aborted = false, finished = false;
    const rt = runtime("w1b", {}, engineWith(120));
    rt.register(kind(async (_, ctx) => { await new Promise<void>((res) => ctx.signal.addEventListener("abort", () => { aborted = true; res(); })); finished = true; }));
    await rt.start();
    await until(async () => (await get(id)).status === "RUNNING");
    expect(await cancelJob(prisma, A, id)).toBe(true);
    await until(async () => aborted);
    await sleep(60);
    expect(finished).toBe(true);
    expect((await get(id)).status).toBe("CANCELLED");                                              // the cancelled job was not resurrected
    await rt.stop();
  });
});

describe("failure handling", () => {
  it("retries with a delay, then dead-letters when attempts run out", async () => {
    const { id } = await job("always-fails", { maxAttempts: 3 });
    let calls = 0;
    const r = runtime("w1").register(kind(() => { calls++; throw new Error("provider down"); }));
    await r.start(); await until(allIn("DEAD", 1)); await r.stop();
    const row = await get(id);
    expect(calls).toBe(3); expect(row.attempts).toBe(3); expect(row.lastError).toContain("provider down");
    const dl = await prisma.deadLetterJob.findFirstOrThrow({ where: { jobId: id } });
    expect(dl.reason).toBe("attempts_exhausted"); expect(dl.resolvedAt).toBeNull();
    expect((await prisma.jobAttempt.findMany({ where: { jobId: id }, orderBy: { attemptNo: "asc" } })).map((a) => a.outcome)).toEqual(["RETRYABLE_ERROR", "RETRYABLE_ERROR", "RETRYABLE_ERROR"]);
  });

  it("does not retry a permanent failure", async () => {
    const { id } = await job("permanent", { maxAttempts: 5 });
    const r = runtime("w1").register(kind(() => { throw new PermanentError("bad data"); }));
    await r.start(); await until(allIn("DEAD", 1)); await r.stop();
    expect((await get(id)).attempts).toBe(1);
    expect((await prisma.deadLetterJob.findFirstOrThrow({ where: { jobId: id } })).reason).toBe("permanent");
  });

  it("stops a handler that runs too long and counts it as a failed try", async () => {
    const { id } = await job("slow", { maxAttempts: 1 });
    let aborted = false;
    const r = runtime("w1").register(kind((_, ctx) => new Promise(() => { ctx.signal.addEventListener("abort", () => { aborted = true; }); }), { timeoutMs: 80 }));
    await r.start(); await until(allIn("DEAD", 1)); await r.stop();
    expect((await get(id)).lastError).toContain("Timed out"); expect(aborted).toBe(true);
  });

  it("fails a job whose kind this worker has no handler for, instead of looping on it", async () => {
    const { id } = await job("nohandler");
    const r = runtime("w1").register(kind(() => undefined));
    r["kinds"].delete("test.work");                                  // simulate a handler removed after the claim filter was built
    const [c] = await claimJobs(prisma, { workerId: "w1", queue: Q });
    await (r as unknown as { process(j: typeof c): Promise<void> }).process(c);
    expect((await get(id)).status).toBe("DEAD");
  });

  it("puts a dead job back as a new job and resolves the dead letter", async () => {
    const { id } = await job("revive", { maxAttempts: 1 });
    let healthy = false, calls = 0;
    const r = runtime("w1").register(kind(() => { calls++; if (!healthy) throw new Error("down"); }));
    await r.start(); await until(allIn("DEAD", 1));
    const dl = await prisma.deadLetterJob.findFirstOrThrow({ where: { jobId: id } });
    healthy = true;
    const { jobId } = await requeueDeadJob(prisma, A, dl.id, "tester");
    await until(async () => (await get(jobId)).status === "COMPLETED"); await r.stop();
    expect(jobId).not.toBe(id); expect((await get(id)).status).toBe("DEAD");                       // history is kept
    expect((await prisma.deadLetterJob.findFirstOrThrow({ where: { id: dl.id } })).resolvedAt).not.toBeNull();
    await expect(requeueDeadJob(prisma, A, dl.id, "tester")).rejects.toMatchObject({ code: "conflict" });
    expect(calls).toBe(2);
  });

  it("keeps working through a database outage and recovers by itself", async () => {
    await job("outage");
    let failing = 4, tries = 0;
    const flaky: typeof claimJobs = (p, o) => { tries++; if (failing-- > 0) throw new Error("connection terminated"); return claimJobs(p, o); };
    const r = runtime("w1", { claim: flaky }).register(kind(() => undefined));
    await r.start();
    await until(async () => r.health().db === "degraded");
    expect(r.health().lastError).toContain("connection terminated");
    await until(allIn("COMPLETED", 1));
    expect(r.health().db).toBe("ok"); expect(tries).toBeGreaterThan(4);
    await r.stop();
  });

  it("waits for a database that is down at startup instead of crashing", async () => {
    let n = 0;
    const real = prisma.automationWorker.upsert.bind(prisma.automationWorker);
    const flaky = new Proxy(prisma, { get(t, p, rcv) { if (p === "automationWorker") return { ...prisma.automationWorker, upsert: (a: never) => { if (n++ < 2) throw new Error("ECONNREFUSED"); return real(a); } }; return Reflect.get(t, p, rcv); } }) as PrismaClient;
    const r = new WorkerRuntime(flaky, engineWith(), { workerId: "w-late", queue: Q, errorBackoffMs: 5, pollMs: 15 }).register(kind(() => undefined));
    await r.start();
    expect(n).toBe(3);
    expect((await listWorkers(prisma)).map((w) => w.id)).toContain("w-late");
    await r.stop();
  });
});

describe("worker lifecycle and health", () => {
  it("shuts down gracefully: finishes running jobs, takes no new ones, reports STOPPED", async () => {
    const { id } = await job("g1");
    let done = false;
    const r = runtime("w1").register(kind(async () => { await sleep(250); done = true; }));
    await r.start();
    await until(async () => (await get(id)).status === "RUNNING");
    expect((await listWorkers(prisma))[0]).toMatchObject({ id: "w1", status: expect.stringMatching(/RUNNING/), health: "healthy" });
    const later = await job("g2");                                                              // arrives while we are shutting down
    const res = await r.stop({ timeoutMs: 5_000 });
    expect(res).toEqual({ drained: true, abandoned: 0 });
    expect(done).toBe(true);
    expect((await get(id)).status).toBe("COMPLETED");
    expect((await get(later.id)).status).toBe("QUEUED");                                       // left for another worker
    const w = (await listWorkers(prisma, { includeStopped: true }))[0];
    expect(w).toMatchObject({ status: "STOPPED", health: "stopped", succeeded: 1, inFlight: 0 }); expect(w.stoppedAt).not.toBeNull();
    expect(r.health().state).toBe("stopped");
    await expect(r.start()).rejects.toThrow();
  });

  it("reports what it abandoned when the drain time runs out, and its job is recovered by lease expiry", async () => {
    const { id } = await job("g3");
    const hung = runtime("w1", {}, engineWith(150)).register(kind(() => new Promise(() => undefined), { timeoutMs: 60_000 }));
    await hung.start(); await until(async () => (await get(id)).status === "RUNNING");
    const res = await hung.stop({ timeoutMs: 100 });
    expect(res).toMatchObject({ drained: false, abandoned: 1 });
    expect((await prisma.automationWorker.findFirstOrThrow({ where: { id: "w1" } })).lastError).toContain("1 job(s) still running");
  });

  it("marks a worker whose heartbeat stopped as unresponsive, then crashed, without touching its jobs", async () => {
    await registerWorker(prisma, { id: "ghost", host: "h", pid: 1, concurrency: 2, kinds: ["run_node"] });
    await job("ghost-job");
    await claimJobs(prisma, { workerId: "ghost", leaseMs: 60_000, queue: Q });
    await prisma.$executeRaw`UPDATE automation_workers SET last_heartbeat_at = now() - interval '1 minute' WHERE id = 'ghost'`;
    expect((await listWorkers(prisma, { staleMs: 15_000 }))[0]).toMatchObject({ id: "ghost", health: "unresponsive", runningJobs: 1 });
    expect(await markCrashedWorkers(prisma, 15_000)).toEqual(["ghost"]);
    expect((await listWorkers(prisma))[0]).toMatchObject({ health: "crashed", status: "CRASHED" });
    expect(await markCrashedWorkers(prisma, 15_000)).toEqual([]);
    expect((await prisma.automationJob.findFirstOrThrow({ where: { idempotencyKey: "ghost-job" } })).status).toBe("RUNNING");   // the lease, not the worker row, owns the job
  });

  it("detects a crashed peer while running", async () => {
    await registerWorker(prisma, { id: "ghost", host: "h", pid: 1, concurrency: 1, kinds: [] });
    await prisma.$executeRaw`UPDATE automation_workers SET last_heartbeat_at = now() - interval '1 minute' WHERE id = 'ghost'`;
    const r = runtime("w1", { staleWorkerMs: 1_000 }).register(kind(() => undefined));
    await r.start(); await until(async () => (await prisma.automationWorker.findFirstOrThrow({ where: { id: "ghost" } })).status === "CRASHED"); await r.stop();
  });

  it("stops taking new jobs while the process uses too much memory", async () => {
    await job("rss");
    const r = runtime("w1", { maxRssMb: 1 }).register(kind(() => undefined));
    await r.start(); await sleep(200);
    expect(r.health()).toMatchObject({ throttled: true, inFlight: 0 });
    expect((await prisma.automationJob.findFirstOrThrow({ where: { idempotencyKey: "rss" } })).status).toBe("QUEUED");
    await r.stop();
  });

  it("refuses bad configuration and late registration", async () => {
    expect(() => runtime("x", { concurrency: 0 })).toThrow();
    expect(() => runtime("x").register(kind(() => undefined, { kind: "run_node" }))).toThrow(/execution engine/);
    const r = runtime("x").register(kind(() => undefined));
    expect(() => r.register(kind(() => undefined))).toThrow(/already registered/);
    await r.start();
    expect(() => r.register(kind(() => undefined, { kind: "test.more" }))).toThrow(/before starting/);
    await r.stop();
  });
});

describe("administration", () => {
  it("shows queued, scheduled, running, retrying, failed and dead-letter jobs, latency and retry counts", async () => {
    const run = await job("run"); const [c] = await claimJobs(prisma, { workerId: "w9", leaseMs: 60_000, queue: Q, limit: 1 });
    expect(c.id).toBe(run.id);                                                                    // the oldest ready job
    const dead = await job("dead", { maxAttempts: 1 }); const [d] = await claimJobs(prisma, { workerId: "w9", leaseMs: 60_000, queue: Q, limit: 1 });
    expect(d.id).toBe(dead.id);
    expect(await failJob(prisma, d, { error: "boom", retryInMs: null })).toBe("DEAD");
    const retry = await job("retry", { maxAttempts: 3 }); const [e] = await claimJobs(prisma, { workerId: "w9", leaseMs: 60_000, queue: Q, limit: 1 });
    expect(e.id).toBe(retry.id);
    expect(await failJob(prisma, e, { error: "flaky", retryInMs: 60_000 })).toBe("RETRYING");
    await job("q1"); await job("q2k", { kind: "test.other" });
    await job("sched", { availableAt: new Date(Date.now() + 60_000) });

    const ids = async (view: "queued" | "scheduled" | "running" | "retrying" | "failed" | "dead_letter") => (await listJobs(prisma, { view, queue: Q })).jobs.map((j) => j.id);
    expect((await ids("queued")).length).toBe(2);
    expect(await ids("scheduled")).toContain((await prisma.automationJob.findFirstOrThrow({ where: { idempotencyKey: "sched" } })).id);
    expect(await ids("running")).toEqual([run.id]);
    expect(await ids("retrying")).toEqual([retry.id]);
    expect(await ids("failed")).toEqual([dead.id]);
    expect(await ids("dead_letter")).toEqual([dead.id]);

    const o = await queueOverview(prisma, { queue: Q });
    expect(o.counts).toMatchObject({ QUEUED: 3, RUNNING: 1, DEAD: 1, RETRYING: 1 });
    expect(o.ready.count).toBe(2); expect(o.scheduled).toBe(2); expect(o.stuck).toBe(0);
    expect(o.deadLetters.unresolved).toBe(1);
    expect(o.latencyMs.samples).toBe(3); expect(o.latencyMs.p95).toBeGreaterThanOrEqual(0);
    expect(o.retries.histogram).toMatchObject({ "1": 3 }); expect(o.byKind.find((k) => k.kind === "test.work")).toMatchObject({ dead: 1, running: 1 });
  });

  it("flags running jobs whose lease ran out as stuck", async () => {
    await job("stuck"); await claimJobs(prisma, { workerId: "w9", leaseMs: 30, queue: Q });
    await sleep(80);
    expect((await queueOverview(prisma, { queue: Q })).stuck).toBe(1);
    expect((await listJobs(prisma, { view: "running", queue: Q })).jobs[0].leaseExpired).toBe(true);
  });

  it("pages through jobs and scopes everything to one organisation", async () => {
    for (let i = 0; i < 5; i++) await job(`pg${i}`);
    const p1 = await listJobs(prisma, { queue: Q, limit: 2 });
    expect(p1.jobs.length).toBe(2); expect(p1.nextCursor).not.toBeNull();
    const p2 = await listJobs(prisma, { queue: Q, limit: 2, cursor: p1.nextCursor! });
    expect(p2.jobs.map((j) => j.id)).not.toContain(p1.jobs[0].id);
    const other = (await seedOrg(prisma, "Beta")).org.id;
    expect((await listJobs(prisma, { queue: Q, orgId: other })).jobs).toEqual([]);
    expect((await queueOverview(prisma, { queue: Q, orgId: other })).counts).toEqual({});
  });

  it("cancels queued jobs, and refuses to cancel another organisation's job", async () => {
    const { id } = await job("c1");
    const other = (await seedOrg(prisma, "Beta")).org.id;
    expect(await cancelJob(prisma, other, id)).toBe(false);
    expect(await cancelJob(prisma, A, id)).toBe(true);
    expect(await cancelJob(prisma, A, id)).toBe(false);
    expect(await claimJobs(prisma, { workerId: "w", queue: Q })).toEqual([]);
  });
});

describe("running real workflows through the runtime", () => {
  it("runs a persisted workflow end to end, calling the execution engine", async () => {
    const s = new WorkflowVersioning(new PrismaStore(prisma), defs);
    const wf = await s.createWorkflow(A, { name: "e2e", ownerId: owner });
    await s.saveDraft(A, wf.id, { nodes: [node("start", "trigger.manual"), node("a", "rt.step", { inputs: { n: "trigger.n" } }), node("b", "rt.step", { inputs: { n: "nodes.a.output.value" } }), end("done")], edges: [edge("start", "a"), edge("a", "b"), edge("b", "done")] });
    await s.publish(A, wf.id, { publishedBy: owner });
    const engine = engineWith();
    const started = await engine.start(A, { workflowId: wf.id, triggerKind: "MANUAL", payload: { n: 1 }, idempotencyKey: "e2e", startedBy: owner });
    const rts = [new WorkerRuntime(prisma, engine, { workerId: "e1", pollMs: 15, sweepMs: 60 }), new WorkerRuntime(prisma, engine, { workerId: "e2", pollMs: 15, sweepMs: 60 })];
    for (const r of rts) await r.start();
    await until(async () => (await prisma.workflowExecution.findFirstOrThrow({ where: { id: started.executionId } })).status === "COMPLETED");
    for (const r of rts) await r.stop();
    expect(probe.calls.map((c) => c.node)).toEqual(["a", "b"]);                                     // each step ran once
    const rows = await prisma.nodeExecution.findMany({ where: { executionId: started.executionId, nodeKey: { in: ["a", "b"] } }, orderBy: { nodeKey: "asc" } });
    expect(rows.map((r) => (r.output as { value: number }).value)).toEqual([2, 3]);
  });

  it("finishes a queued workflow after the whole application restarts, on a different worker", async () => {
    const s = new WorkflowVersioning(new PrismaStore(prisma), defs);
    const wf = await s.createWorkflow(A, { name: "restart", ownerId: owner });
    await s.saveDraft(A, wf.id, { nodes: [node("start", "trigger.manual"), node("a", "rt.step", { inputs: { n: "trigger.n" } }), end("done")], edges: [edge("start", "a"), edge("a", "done")] });
    await s.publish(A, wf.id, { publishedBy: owner });
    const started = await engineWith().start(A, { workflowId: wf.id, triggerKind: "MANUAL", payload: { n: 5 }, idempotencyKey: "restart", startedBy: owner });
    // "the application restarts": every in-memory object is gone, only the database remains
    const fresh = createClient(TEST_DATABASE_URL);
    const engine2 = new ExecutionEngine(fresh, defs, impls, { permissions: new DbPermissions(fresh), leaseMs: 400 });
    expect(await fresh.automationJob.count({ where: { executionId: started.executionId, status: "QUEUED" } })).toBe(1);
    const r = new WorkerRuntime(fresh, engine2, { workerId: "after-restart", pollMs: 15 });
    await r.start();
    await until(async () => (await fresh.workflowExecution.findFirstOrThrow({ where: { id: started.executionId } })).status === "COMPLETED");
    await r.stop(); await fresh.$disconnect();
  });
});
