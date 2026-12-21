import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import { createDefaultRegistry, ImplementationRegistry, WorkflowVersioning, registerQualityNodes } from "@exora/workflow";
import { PrismaStore } from "@exora/workflow/prisma";
import { DbPermissions, ExecutionEngine } from "@exora/workflow/runtime";
import register from "./fixtures/proc-nodes";

/**
 * These tests start the real worker program (`src/flow-main.ts`) as separate operating-system processes, kill them, and check that
 * the work survives in the database and another process finishes it. Nothing is simulated.
 */
const FIXTURE = resolve(__dirname, "fixtures/proc-nodes.ts");
const defs = createDefaultRegistry(), impls = new ImplementationRegistry();
registerQualityNodes(defs, impls); register(defs, impls);

let prisma: PrismaClient, A: string, owner: string, markers: string;
const procs: ChildProcess[] = [];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => Promise<boolean> | boolean, ms = 25_000) { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return; await sleep(50); } throw new Error("condition not reached in time"); }

beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(async () => {
  await resetDb(prisma);
  markers = mkdtempSync(join(tmpdir(), "exora-flow-"));
  A = (await seedOrg(prisma, "Alpha")).org.id;
  owner = (await prisma.user.create({ data: { name: "Owner", email: `${randomUUID()}@x.test` } })).id;
  await prisma.membership.create({ data: { orgId: A, userId: owner, role: "owner" } });
});
afterEach(() => { for (const p of procs.splice(0)) if (p.exitCode === null) p.kill("SIGKILL"); rmSync(markers, { recursive: true, force: true }); });

/** Starts a worker process and resolves once it says it is ready. */
function startWorker(id: string, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/flow-main.ts"], {
    cwd: resolve(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, FLOW_WORKER_ID: id, FLOW_NODE_MODULES: FIXTURE, FLOW_TEST_MARKER_DIR: markers, FLOW_POLL_MS: "50", FLOW_SWEEP_MS: "300", FLOW_LEASE_MS: "1500", FLOW_CONCURRENCY: "2", ...env },
  });
  procs.push(child);
  let out = "";
  child.stdout!.on("data", (d) => { out += d; }); child.stderr!.on("data", (d) => { out += d; });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => child.on("exit", (code, signal) => res({ code, signal })));
  const ready = until(() => out.includes("flow worker ready"), 20_000).catch((e) => { throw new Error(`${e.message}\n${out}`); });
  return { child, exited, ready, output: () => out };
}

async function queueWorkflow(sleepMs: number) {
  const s = new WorkflowVersioning(new PrismaStore(prisma), defs);
  const wf = await s.createWorkflow(A, { name: `proc-${randomUUID().slice(0, 6)}`, ownerId: owner });
  const node = (id: string, type: string, extra: object = {}) => ({ id, type, version: 1, name: id, config: {}, inputs: {}, position: { x: 0, y: 0 }, enabled: true, ...extra });
  await s.saveDraft(A, wf.id, { nodes: [{ ...node("start", "trigger.manual"), version: 1 }, node("a", "proc.slow", { config: { sleepMs }, inputs: { n: "trigger.n" } }), node("done", "control.end")] as never,
    edges: [{ from: "start", fromHandle: "default", to: "a", toHandle: "in" }, { from: "a", fromHandle: "default", to: "done", toHandle: "in" }] });
  await s.publish(A, wf.id, { publishedBy: owner });
  const engine = new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma) });
  return engine.start(A, { workflowId: wf.id, triggerKind: "MANUAL", payload: { n: 41 }, idempotencyKey: randomUUID(), startedBy: owner });
}
const statusOf = async (id: string) => (await prisma.workflowExecution.findFirstOrThrow({ where: { id } })).status;
const jobOf = (executionId: string) => prisma.automationJob.findFirstOrThrow({ where: { executionId, kind: "run_node" }, orderBy: { createdAt: "asc" } });

describe("real worker processes", () => {
  it("runs a workflow that was queued before any worker existed, then stops cleanly on SIGTERM", async () => {
    const { executionId } = await queueWorkflow(0);
    expect(await statusOf(executionId)).toBe("RUNNING");
    expect((await jobOf(executionId)).status).toBe("QUEUED");                         // it sits in the database, waiting
    const w = startWorker("proc-1");
    await w.ready;
    await until(async () => (await statusOf(executionId)) === "COMPLETED");
    const node = await prisma.nodeExecution.findFirstOrThrow({ where: { executionId, nodeKey: "a" } });
    expect((node.output as { value: number }).value).toBe(42);
    expect((await prisma.automationWorker.findFirstOrThrow({ where: { id: "proc-1" } })).status).toBe("RUNNING");
    w.child.kill("SIGTERM");
    expect((await w.exited).code).toBe(0);
    expect((await prisma.automationWorker.findFirstOrThrow({ where: { id: "proc-1" } })).status).toBe("STOPPED");
  }, 60_000);

  it("survives kill -9 mid-step: the work stays in the database and a different worker process finishes it", async () => {
    const { executionId } = await queueWorkflow(30_000);                               // the first run would take 30 s
    const w1 = startWorker("proc-1");
    await w1.ready;
    const marker = join(markers, `${executionId}.a.started`);
    await until(() => existsSync(marker));                                             // the step is running inside w1
    expect((await jobOf(executionId))).toMatchObject({ status: "RUNNING", leasedBy: "proc-1" });
    w1.child.kill("SIGKILL");                                                          // no cleanup of any kind
    expect((await w1.exited).signal).toBe("SIGKILL");
    expect(await statusOf(executionId)).toBe("RUNNING");                               // nothing was lost, nothing was finished
    expect((await jobOf(executionId)).leasedBy).toBe("proc-1");                        // the dead worker still "holds" it until the lease runs out

    const w2 = startWorker("proc-2");
    await w2.ready;
    await until(async () => (await statusOf(executionId)) === "COMPLETED");
    const job = await jobOf(executionId);
    expect(job.status).toBe("COMPLETED"); expect(job.attempts).toBeGreaterThanOrEqual(2);
    expect(job.leasedBy).toBe("proc-2");
    const node = await prisma.nodeExecution.findFirstOrThrow({ where: { executionId, nodeKey: "a" } });
    expect((node.output as { value: number }).value).toBe(42);
    w2.child.kill("SIGTERM"); expect((await w2.exited).code).toBe(0);
  }, 90_000);

  it("finishes the step it is running when told to stop, then exits 0 and takes nothing new", async () => {
    const { executionId } = await queueWorkflow(1_200);
    const w = startWorker("proc-1");
    await w.ready;
    await until(() => existsSync(join(markers, `${executionId}.a.started`)));
    w.child.kill("SIGTERM");                                                           // asked to stop while the step is running
    const { code } = await w.exited;
    expect(code).toBe(0);
    expect(await statusOf(executionId)).toBe("COMPLETED");                             // it was allowed to finish
    expect((await jobOf(executionId)).attempts).toBe(1);                               // and not run twice
    const row = await prisma.automationWorker.findFirstOrThrow({ where: { id: "proc-1" } });
    expect(row.status).toBe("STOPPED"); expect(Number(row.succeededTotal)).toBe(1);
    expect(w.output()).toContain("SIGTERM received");
  }, 60_000);

  it("lets two worker processes share the queue without running a job twice", async () => {
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push((await queueWorkflow(0)).executionId);
    const [a, b] = [startWorker("proc-a"), startWorker("proc-b")];
    await Promise.all([a.ready, b.ready]);
    await until(async () => (await Promise.all(ids.map(statusOf))).every((s) => s === "COMPLETED"));
    const jobs = await prisma.automationJob.findMany({ where: { executionId: { in: ids }, kind: "run_node" } });
    expect(jobs.every((j) => j.attempts === 1)).toBe(true);
    for (const w of [a, b]) { w.child.kill("SIGTERM"); expect((await w.exited).code).toBe(0); }
  }, 90_000);
});
