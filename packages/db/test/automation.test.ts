import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { APPROVAL_STATUSES, APPROVAL_TRANSITIONS, EXECUTION_STATUSES, EXECUTION_TRANSITIONS, JOB_STATUSES, JOB_TRANSITIONS } from "@exora/shared";
import { claimJobs, completeJob, createClient, reapExpiredLeases, tenantClient, type PrismaClient } from "../src";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "../src/testing";

let prisma: PrismaClient;
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

/** A company with one owner, a workflow, a draft version (trigger -> act) and an execution on it. */
async function seed(name = "A") {
  const { org } = await seedOrg(prisma, name);
  const user = await prisma.user.create({ data: { name: "Owner", email: `${randomUUID()}@x.test` } });
  const wf = await prisma.workflow.create({ data: { orgId: org.id, name: "Stage report", ownerId: user.id } });
  const ver = await prisma.workflowVersion.create({ data: { orgId: org.id, workflowId: wf.id, versionNo: 1 } });
  await prisma.workflowNode.createMany({ data: [{ orgId: org.id, versionId: ver.id, nodeKey: "trigger", type: "trigger" }, { orgId: org.id, versionId: ver.id, nodeKey: "act", type: "report.send" }] });
  await prisma.workflowConnection.create({ data: { orgId: org.id, versionId: ver.id, fromKey: "trigger", toKey: "act" } });
  const publish = () => prisma.workflowVersion.update({ where: { id: ver.id }, data: { status: "PUBLISHED", publishedAt: new Date(), plan: {}, planHash: "h", publishedBy: user.id, runAsUserId: user.id } });
  const execution = (key = "k1", wfId = wf.id, verId = ver.id) => prisma.workflowExecution.create({ data: { orgId: org.id, workflowId: wfId, versionId: verId, triggerKind: "EVENT", idempotencyKey: key } });
  return { org, user, wf, ver, publish, execution };
}
const job = (orgId: string, executionId: string, over: Record<string, unknown> = {}) =>
  prisma.automationJob.create({ data: { orgId, executionId, idempotencyKey: randomUUID(), ...over } });

/** Splits a script at semicolons that end a statement, leaving $$ function bodies whole. */
function splitSql(text: string): string[] {
  const out: string[] = []; let cur = "", inBody = false;
  for (const line of text.split("\n")) {
    if (!inBody && line.trimStart().startsWith("--")) continue;
    cur += line + "\n";
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inBody = !inBody;
    if (!inBody && line.trimEnd().endsWith(";")) { out.push(cur.trim().replace(/;$/, "")); cur = ""; }
  }
  if (cur.trim()) out.push(cur.trim().replace(/;$/, ""));
  return out.filter(Boolean);
}

describe("migration and compatibility", () => {
  it("created every table, and left the existing ones in place", async () => {
    const rows = await prisma.$queryRaw<{ table_name: string }[]>`select table_name from information_schema.tables where table_schema = 'public'`;
    const have = new Set(rows.map((r) => r.table_name));
    for (const t of ["workflows", "workflow_versions", "workflow_nodes", "workflow_connections", "workflow_executions", "node_executions", "execution_logs", "execution_artifacts",
      "automation_jobs", "job_attempts", "dead_letter_jobs", "automation_events", "automation_triggers", "event_deliveries", "event_subscriptions", "automation_schedules",
      "schedule_executions", "automation_approvals", "approval_decisions", "automations", "automation_runs", "connections", "audit_log", "outbox", "reports", "progress_events"]) expect(have.has(t), t).toBe(true);
  });
  it("rollback script is valid and removes only the new objects (rolled back here, nothing is lost)", async () => {
    // Newest first: the trigger and scheduler migration (which depends on objects of this one) is rolled back before this one.
    const stmts = ["20261222120000_workflow_templates", "20261222090000_triggers_scheduler", "20261221170000_automation_foundation"].flatMap((m) => splitSql(readFileSync(new URL(`../prisma/migrations/${m}/down.sql`, import.meta.url), "utf8")));
    class Rollback extends Error {}
    let inside: { w: string | null; r: string | null } | undefined;
    await prisma.$transaction(async (tx) => {
      for (const st of stmts) await tx.$executeRawUnsafe(st);
      const [x] = await tx.$queryRaw<{ w: string | null; r: string | null }[]>`select to_regclass('workflows')::text as w, to_regclass('reports')::text as r`;
      inside = x; throw new Rollback();
    }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
    expect(inside).toEqual({ w: null, r: "reports" });
    const [after] = await prisma.$queryRaw<{ w: string | null }[]>`select to_regclass('workflows')::text as w`;
    expect(after.w).toBe("workflows");
  });
});

describe("time handling", () => {
  it("a date written by the client is the same instant in the database, whatever the server time zone", async () => {
    const s = await seed(); const ex = await s.execution();
    const at = new Date(Date.now() + 3_600_000);
    const j = await job(s.org.id, ex.id, { availableAt: at });
    const [r] = await prisma.$queryRaw<{ ahead: number }[]>`select extract(epoch from (available_at - now()))::float as ahead from automation_jobs where id = ${j.id}::uuid`;
    expect(r.ahead).toBeGreaterThan(3_590); expect(r.ahead).toBeLessThan(3_610);
  });
});

describe("unique constraints", () => {
  it("workflow names, version numbers, node keys and connections", async () => {
    const s = await seed();
    await expect(prisma.workflow.create({ data: { orgId: s.org.id, name: "Stage report", ownerId: s.user.id } })).rejects.toThrow();
    await expect(prisma.workflowVersion.create({ data: { orgId: s.org.id, workflowId: s.wf.id, versionNo: 1 } })).rejects.toThrow();
    await expect(prisma.workflowNode.create({ data: { orgId: s.org.id, versionId: s.ver.id, nodeKey: "act", type: "x" } })).rejects.toThrow();
    await expect(prisma.workflowConnection.create({ data: { orgId: s.org.id, versionId: s.ver.id, fromKey: "trigger", toKey: "act" } })).rejects.toThrow();
    const other = await seedOrg(prisma, "B");  // the same workflow name is fine in another company
    await expect(prisma.workflow.create({ data: { orgId: other.org.id, name: "Stage report", ownerId: s.user.id } })).resolves.toBeTruthy();
  });
  it("one execution per idempotency key, one job per key, one decision per person", async () => {
    const s = await seed();
    await s.execution("same");
    await expect(s.execution("same")).rejects.toThrow();
    const ex = await s.execution("other");
    await prisma.automationJob.create({ data: { orgId: s.org.id, executionId: ex.id, idempotencyKey: "j1" } });
    await expect(prisma.automationJob.create({ data: { orgId: s.org.id, executionId: ex.id, idempotencyKey: "j1" } })).rejects.toThrow();
    const ne = await prisma.nodeExecution.create({ data: { orgId: s.org.id, executionId: ex.id, nodeKey: "act", nodeType: "x" } });
    const ap = await prisma.automationApproval.create({ data: { orgId: s.org.id, executionId: ex.id, nodeExecutionId: ne.id, title: "Send report?", assigneeRole: "manager" } });
    await prisma.approvalDecision.create({ data: { orgId: s.org.id, approvalId: ap.id, decidedBy: s.user.id, outcome: "APPROVED" } });
    await expect(prisma.approvalDecision.create({ data: { orgId: s.org.id, approvalId: ap.id, decidedBy: s.user.id, outcome: "REJECTED" } })).rejects.toThrow();
  });
  it("one schedule firing per tick", async () => {
    const s = await seed();
    const t = await prisma.automationTrigger.create({ data: { orgId: s.org.id, versionId: s.ver.id, kind: "SCHEDULE" } });
    const sch = await prisma.automationSchedule.create({ data: { orgId: s.org.id, workflowId: s.wf.id, triggerId: t.id, cron: "0 8 * * 1-6" } });
    const at = new Date("2026-12-22T03:00:00Z");
    await prisma.scheduleExecution.create({ data: { orgId: s.org.id, scheduleId: sch.id, fireAt: at } });
    await expect(prisma.scheduleExecution.create({ data: { orgId: s.org.id, scheduleId: sch.id, fireAt: at } })).rejects.toThrow();
  });
});

describe("foreign keys and company ownership", () => {
  it("a child cannot point at another company's parent", async () => {
    const a = await seed("A"), b = await seed("B");
    await expect(a.execution("x", b.wf.id, b.ver.id)).rejects.toThrow();                                  // A's execution on B's workflow
    await expect(prisma.workflowNode.create({ data: { orgId: a.org.id, versionId: b.ver.id, nodeKey: "z", type: "x" } })).rejects.toThrow();
    const exB = await b.execution("b1");
    await expect(job(a.org.id, exB.id)).rejects.toThrow();                                                 // A's job on B's execution
    await expect(prisma.nodeExecution.create({ data: { orgId: a.org.id, executionId: exB.id, nodeKey: "n", nodeType: "x" } })).rejects.toThrow();
  });
  it("a connection must join nodes of its own version; a workflow cannot activate someone else's version", async () => {
    const a = await seed("A"), b = await seed("B");
    await expect(prisma.workflowConnection.create({ data: { orgId: a.org.id, versionId: a.ver.id, fromKey: "act", toKey: "missing" } })).rejects.toThrow();
    await expect(prisma.workflow.update({ where: { id: a.wf.id }, data: { activeVersionId: b.ver.id } })).rejects.toThrow();
    await a.publish();
    await expect(prisma.workflow.update({ where: { id: a.wf.id }, data: { activeVersionId: a.ver.id, status: "ACTIVE" } })).resolves.toBeTruthy();
  });
  it("history is protected: an executed version or workflow cannot be deleted", async () => {
    const s = await seed(); await s.execution();
    await expect(prisma.workflowVersion.delete({ where: { id: s.ver.id } })).rejects.toThrow();
    await expect(prisma.workflow.delete({ where: { id: s.wf.id } })).rejects.toThrow();
  });
});

describe("tenant separation", () => {
  it("the tenant client only sees and changes its own company's rows", async () => {
    const a = await seed("A"), b = await seed("B");
    const dbA = tenantClient(prisma, a.org.id);
    expect(await dbA.workflow.findMany()).toHaveLength(1);
    expect(await dbA.workflow.findUnique({ where: { id: b.wf.id } })).toBeNull();
    expect((await dbA.workflow.updateMany({ where: { id: b.wf.id }, data: { name: "hacked" } })).count).toBe(0);
    expect(await prisma.workflow.findUnique({ where: { id: b.wf.id } })).toMatchObject({ name: "Stage report" });
    const w = await dbA.workflow.create({ data: { name: "Second", ownerId: a.user.id } as never });   // orgId is stamped by the client
    expect(w.orgId).toBe(a.org.id);
    expect(await dbA.automationJob.count()).toBe(0);
  });
  it("row-level security hides the other company even when the query forgets to filter (ordinary database role)", async () => {
    const a = await seed("A"), b = await seed("B");
    await a.execution("a1"); await b.execution("b1");
    await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
    await prisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO exora_app_test; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test; GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO exora_app_test`);
    const tables = ["workflows", "workflow_versions", "workflow_nodes", "workflow_connections", "workflow_executions"];
    const count = (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0], t: string) => tx.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${t}`).then((r) => Number(r[0].n));
    class Done extends Error {}
    const seen: Record<string, number[]> = {};
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE exora_app_test");
      seen.none = await Promise.all(tables.map((t) => count(tx, t)));
      await tx.$executeRaw`SELECT set_config('app.org_id', ${a.org.id}, true)`;
      seen.a = await Promise.all(tables.map((t) => count(tx, t)));
      await expect(tx.$executeRaw`INSERT INTO workflows (id, org_id, name, owner_id, updated_at) VALUES (gen_random_uuid(), ${b.org.id}::uuid, 'x', ${a.user.id}::uuid, now())`).rejects.toThrow();
      throw new Done();
    }).catch((e) => { if (!(e instanceof Done)) throw e; });
    expect(seen.none).toEqual([0, 0, 0, 0, 0]);
    expect(seen.a).toEqual([1, 1, 2, 1, 1]);
  });
});

describe("status model", () => {
  const pairs = <T extends string>(all: readonly T[]) => all.flatMap((f) => all.map((t) => [f, t] as const));

  async function tryExec(from: string, to: string) {
    const s = await seed(); const ex = await s.execution(randomUUID());
    // walk the row to `from` by direct insert of the state (no trigger on INSERT), then try the move
    const e2 = await prisma.workflowExecution.create({ data: { orgId: s.org.id, workflowId: s.wf.id, versionId: s.ver.id, triggerKind: "EVENT", idempotencyKey: randomUUID(), status: from as never, finishedAt: ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(from) ? new Date() : null } });
    void ex;
    const fin = ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(to) ? new Date() : null;
    try { await prisma.workflowExecution.update({ where: { id: e2.id }, data: { status: to as never, ...(fin ? { finishedAt: fin } : {}) } }); return true; } catch { return false; }
  }
  it("the database accepts exactly the execution moves the shared table lists", async () => {
    for (const [f, t] of pairs(EXECUTION_STATUSES)) {
      if (f === t) continue;
      expect(await tryExec(f, t), `${f} -> ${t}`).toBe(EXECUTION_TRANSITIONS[f].includes(t));
    }
  }, 120_000);
  it("job and approval moves match too", async () => {
    const s = await seed(); const ex = await s.execution();
    for (const [f, t] of pairs(JOB_STATUSES)) {
      if (f === t) continue;
      const lease = f === "RUNNING" ? { leaseToken: randomUUID(), leasedUntil: new Date(Date.now() + 60_000), leasedBy: "w" } : {};
      const j = await job(s.org.id, ex.id, { status: f, ...lease, ...(f === "COMPLETED" ? { completedAt: new Date() } : {}) });
      const patch = t === "RUNNING" ? { leaseToken: randomUUID(), leasedUntil: new Date(Date.now() + 60_000), leasedBy: "w" } : t === "COMPLETED" ? { completedAt: new Date() } : {};
      const ok = await prisma.automationJob.update({ where: { id: j.id }, data: { status: t, ...patch } }).then(() => true, () => false);
      expect(ok, `job ${f} -> ${t}`).toBe(JOB_TRANSITIONS[f].includes(t));
    }
    for (const [f, t] of pairs(APPROVAL_STATUSES)) {
      if (f === t) continue;
      const ne = await prisma.nodeExecution.create({ data: { orgId: s.org.id, executionId: ex.id, nodeKey: `n_${f}_${t}`.toLowerCase(), nodeType: "approval" } });
      const ap = await prisma.automationApproval.create({ data: { orgId: s.org.id, executionId: ex.id, nodeExecutionId: ne.id, title: "t", assigneeRole: "manager", status: f, ...(f !== "PENDING" ? { decidedAt: new Date() } : {}) } });
      const ok = await prisma.automationApproval.update({ where: { id: ap.id }, data: { status: t, decidedAt: new Date() } }).then(() => true, () => false);
      expect(ok, `approval ${f} -> ${t}`).toBe(APPROVAL_TRANSITIONS[f].includes(t));
    }
  }, 120_000);
  it("an execution cannot be moved to another version or given a new idempotency key", async () => {
    const s = await seed(); const ex = await s.execution();
    await expect(prisma.workflowExecution.update({ where: { id: ex.id }, data: { idempotencyKey: "changed" } })).rejects.toThrow();
    const v2 = await prisma.workflowVersion.create({ data: { orgId: s.org.id, workflowId: s.wf.id, versionNo: 2 } });
    await expect(prisma.workflowExecution.update({ where: { id: ex.id }, data: { versionId: v2.id } })).rejects.toThrow();
  });
  it("a finished execution must say when it finished", async () => {
    const s = await seed(); const ex = await s.execution();
    await prisma.workflowExecution.update({ where: { id: ex.id }, data: { status: "QUEUED" } });
    await prisma.workflowExecution.update({ where: { id: ex.id }, data: { status: "RUNNING" } });
    await expect(prisma.workflowExecution.update({ where: { id: ex.id }, data: { status: "COMPLETED" } })).rejects.toThrow();
    await expect(prisma.workflowExecution.update({ where: { id: ex.id }, data: { status: "COMPLETED", finishedAt: new Date() } })).resolves.toBeTruthy();
  });
});

describe("versions are frozen once published", () => {
  it("a draft can change; a published version cannot, except to be archived", async () => {
    const s = await seed();
    await prisma.workflowNode.update({ where: { versionId_nodeKey: { versionId: s.ver.id, nodeKey: "act" } }, data: { name: "Send" } });
    await s.publish();
    await expect(prisma.workflowNode.create({ data: { orgId: s.org.id, versionId: s.ver.id, nodeKey: "late", type: "x" } })).rejects.toThrow();
    await expect(prisma.workflowNode.deleteMany({ where: { versionId: s.ver.id } })).rejects.toThrow();
    await expect(prisma.workflowConnection.deleteMany({ where: { versionId: s.ver.id } })).rejects.toThrow();
    await expect(prisma.workflowVersion.update({ where: { id: s.ver.id }, data: { plan: { changed: true } } })).rejects.toThrow();
    await expect(prisma.workflowVersion.update({ where: { id: s.ver.id }, data: { status: "DRAFT" } })).rejects.toThrow();
    await expect(prisma.workflowVersion.update({ where: { id: s.ver.id }, data: { status: "ARCHIVED" } })).resolves.toBeTruthy();
    await expect(prisma.workflowVersion.update({ where: { id: s.ver.id }, data: { changeNote: "x" } })).rejects.toThrow();
  });
  it("cannot be published without a plan", async () => {
    const s = await seed();
    await expect(prisma.workflowVersion.update({ where: { id: s.ver.id }, data: { status: "PUBLISHED", publishedAt: new Date() } })).rejects.toThrow();
  });
});

describe("check constraints", () => {
  it("rejects bad node keys, pasted credentials, self connections, and bad shapes", async () => {
    const s = await seed();
    const node = (nodeKey: string, config: object = {}) => prisma.workflowNode.create({ data: { orgId: s.org.id, versionId: s.ver.id, nodeKey, type: "x", config } });
    await expect(node("Bad Key")).rejects.toThrow();
    await expect(node("n1", { apiKey: "sk-live-123" })).rejects.toThrow();
    await expect(node("n2", { connectionId: randomUUID(), to: "{{customer.email}}" })).resolves.toBeTruthy();
    await expect(prisma.workflowConnection.create({ data: { orgId: s.org.id, versionId: s.ver.id, fromKey: "act", toKey: "act" } })).rejects.toThrow();
    await expect(prisma.automationEvent.create({ data: { orgId: s.org.id, eventType: "Bad Type", sourceEntity: "lot", sourceEntityId: "1", dedupeKey: "d" } })).rejects.toThrow();
    await expect(prisma.automationTrigger.create({ data: { orgId: s.org.id, versionId: s.ver.id, kind: "WEBHOOK" } })).rejects.toThrow();
    const ex = await s.execution();
    await expect(prisma.executionArtifact.create({ data: { orgId: s.org.id, executionId: ex.id, key: "big", value: {}, sizeBytes: 5_000_000 } })).rejects.toThrow();
    await expect(prisma.automationApproval.create({ data: { orgId: s.org.id, executionId: ex.id, nodeExecutionId: (await prisma.nodeExecution.create({ data: { orgId: s.org.id, executionId: ex.id, nodeKey: "ap", nodeType: "approval" } })).id, title: "t" } })).rejects.toThrow(); // nobody assigned
  });
  it("job counters and lease fields", async () => {
    const s = await seed(); const ex = await s.execution();
    await expect(job(s.org.id, ex.id, { attempts: 6, maxAttempts: 5 })).rejects.toThrow();
    await expect(job(s.org.id, ex.id, { maxAttempts: 0 })).rejects.toThrow();
    await expect(job(s.org.id, ex.id, { priority: 1000 })).rejects.toThrow();
    await expect(job(s.org.id, ex.id, { status: "RUNNING" })).rejects.toThrow();            // running needs a lease
    await expect(job(s.org.id, ex.id, { status: "COMPLETED" })).rejects.toThrow();          // completed needs a time
  });
});

describe("queue claiming", () => {
  it("many workers claiming at once never take the same job, and between them take all of them", async () => {
    const s = await seed(); const ex = await s.execution();
    await prisma.automationJob.createMany({ data: Array.from({ length: 60 }, (_, i) => ({ orgId: s.org.id, executionId: ex.id, idempotencyKey: `j${i}` })) });
    const results = await Promise.all(Array.from({ length: 8 }, (_, w) => claimJobs(prisma, { workerId: `w${w}`, limit: 10 })));
    const ids = results.flat().map((j) => j.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(60);
    expect(await prisma.automationJob.count({ where: { status: "RUNNING", attempts: 1 } })).toBe(60);
    expect(await claimJobs(prisma, { workerId: "late" })).toEqual([]);
  }, 60_000);
  it("takes higher priority first, then the oldest; skips jobs that are not due yet", async () => {
    const s = await seed(); const ex = await s.execution();
    const low = await job(s.org.id, ex.id, { priority: 0 }), high = await job(s.org.id, ex.id, { priority: 50 });
    await job(s.org.id, ex.id, { priority: 100, availableAt: new Date(Date.now() + 3_600_000) });
    const first = await claimJobs(prisma, { workerId: "w", limit: 1 });
    expect(first[0].id).toBe(high.id);
    expect((await claimJobs(prisma, { workerId: "w", limit: 5 })).map((j) => j.id)).toEqual([low.id]);
  });
  it("jobs sharing a serialization key run one at a time", async () => {
    const s = await seed(); const ex = await s.execution();
    await job(s.org.id, ex.id, { serializationKey: "lot-1" }); await job(s.org.id, ex.id, { serializationKey: "lot-1" });
    const got = await claimJobs(prisma, { workerId: "w", limit: 5 });
    expect(got).toHaveLength(1);
    expect(await completeJob(prisma, got[0].id, got[0].leaseToken)).toBe(true);
    expect(await claimJobs(prisma, { workerId: "w", limit: 5 })).toHaveLength(1);
  });
  it("the database refuses two running jobs with one serialization key, even when workers race", async () => {
    const s = await seed(); const ex = await s.execution();
    const lease = { status: "RUNNING" as const, leaseToken: randomUUID(), leasedUntil: new Date(Date.now() + 60_000), leasedBy: "w" };
    await job(s.org.id, ex.id, { serializationKey: "k", ...lease });
    await expect(job(s.org.id, ex.id, { serializationKey: "k", ...lease })).rejects.toThrow();
    await job(s.org.id, ex.id, { serializationKey: "other", ...lease });                       // a different key is fine
    for (let round = 0; round < 10; round++) {
      await prisma.automationJob.deleteMany();
      await prisma.automationJob.createMany({ data: Array.from({ length: 6 }, (_, i) => ({ orgId: s.org.id, executionId: ex.id, idempotencyKey: `r${round}-${i}`, serializationKey: "lot-9" })) });
      await Promise.all(Array.from({ length: 6 }, (_, w) => claimJobs(prisma, { workerId: `w${w}`, limit: 3 })));
      expect(await prisma.automationJob.count({ where: { status: "RUNNING" } })).toBeLessThanOrEqual(1);
    }
  }, 60_000);
  it("only the current lease holder can complete a job; an expired lease goes back to the queue", async () => {
    const s = await seed(); const ex = await s.execution(); await job(s.org.id, ex.id);
    const [c] = await claimJobs(prisma, { workerId: "w1", leaseMs: 60_000 });
    expect(await completeJob(prisma, c.id, randomUUID())).toBe(false);
    await prisma.$executeRaw`UPDATE automation_jobs SET leased_until = now() - interval '1 second' WHERE id = ${c.id}::uuid`;
    expect(await completeJob(prisma, c.id, c.leaseToken)).toBe(false);               // too late: the lease ran out
    expect(await reapExpiredLeases(prisma)).toBe(1);
    const [again] = await claimJobs(prisma, { workerId: "w2" });
    expect(again.id).toBe(c.id); expect(again.attempts).toBe(2);
    expect(await completeJob(prisma, c.id, c.leaseToken)).toBe(false);               // the first worker's token is stale
    expect(await completeJob(prisma, again.id, again.leaseToken)).toBe(true);
  });
  it("stops handing out a job that used all its attempts", async () => {
    const s = await seed(); const ex = await s.execution();
    await job(s.org.id, ex.id, { maxAttempts: 1, attempts: 1, status: "RETRYING" });
    expect(await claimJobs(prisma, { workerId: "w" })).toEqual([]);
  });
  it("records attempts and dead letters, which keep a snapshot and need a resolution together with its time", async () => {
    const s = await seed(); const ex = await s.execution(); const j = await job(s.org.id, ex.id);
    await prisma.jobAttempt.create({ data: { orgId: s.org.id, jobId: j.id, attemptNo: 1, workerId: "w", outcome: "RETRYABLE_ERROR", error: "timeout" } });
    await expect(prisma.jobAttempt.create({ data: { orgId: s.org.id, jobId: j.id, attemptNo: 1 } })).rejects.toThrow();
    const dl = await prisma.deadLetterJob.create({ data: { orgId: s.org.id, jobId: j.id, executionId: ex.id, reason: "retries exhausted", snapshot: { kind: "run_node" } } });
    await expect(prisma.deadLetterJob.update({ where: { id: dl.id }, data: { resolvedAt: new Date() } })).rejects.toThrow();
    await expect(prisma.deadLetterJob.update({ where: { id: dl.id }, data: { resolvedAt: new Date(), resolution: "requeued" } })).resolves.toBeTruthy();
  });
});

describe("events and the outbox", () => {
  it("a business change and its outbox row commit together or not at all", async () => {
    const s = await seed();
    class Boom extends Error {}
    await prisma.$transaction(async (tx) => {
      await tx.outbox.create({ data: { orgId: s.org.id, topic: "lot.stage_completed", aggregateId: "lot-1", payload: { qty: 500 } } });
      throw new Boom();
    }).catch(() => undefined);
    expect(await prisma.outbox.count()).toBe(0);
    await prisma.$transaction(async (tx) => { await tx.outbox.create({ data: { orgId: s.org.id, topic: "lot.stage_completed", aggregateId: "lot-1", payload: { qty: 500 } } }); });
    expect(await prisma.outbox.count()).toBe(1);
  });
  it("copying outbox rows into events twice leaves one event, and the content cannot be edited afterwards", async () => {
    const s = await seed();
    const ob = await prisma.outbox.create({ data: { orgId: s.org.id, topic: "lot.stage_completed", aggregateId: "lot-1", payload: { qty: 500 } } });
    const ingest = () => prisma.automationEvent.createMany({ skipDuplicates: true, data: [{ orgId: s.org.id, eventType: ob.topic, sourceEntity: "lot", sourceEntityId: ob.aggregateId, payload: ob.payload as object, dedupeKey: `outbox:${ob.id}`, outboxId: ob.id, correlationId: "c-1" }] });
    expect((await ingest()).count).toBe(1); expect((await ingest()).count).toBe(0);
    const ev = await prisma.automationEvent.findFirstOrThrow();
    await expect(prisma.automationEvent.update({ where: { id: ev.id }, data: { payload: { qty: 1 } } })).rejects.toThrow();
    await expect(prisma.automationEvent.update({ where: { id: ev.id }, data: { status: "MATCHED", attempts: { increment: 1 } } })).resolves.toBeTruthy();
    await expect(prisma.automationEvent.update({ where: { id: ev.id }, data: { status: "PROCESSED" } })).rejects.toThrow();   // needs processed_at
    expect(await prisma.automationEvent.count({ where: { correlationId: "c-1" } })).toBe(1);
  });
  it("matching: subscriptions by topic, and one delivery per (event, trigger) so a replay cannot start a second run", async () => {
    const s = await seed();
    const t = await prisma.automationTrigger.create({ data: { orgId: s.org.id, versionId: s.ver.id, kind: "EVENT", filter: "trigger.qty > 0" } });
    await prisma.eventSubscription.create({ data: { orgId: s.org.id, triggerId: t.id, topic: "lot.stage_completed" } });
    await expect(prisma.eventSubscription.create({ data: { orgId: s.org.id, triggerId: t.id, topic: "lot.stage_completed" } })).rejects.toThrow();
    const subs = await tenantClient(prisma, s.org.id).eventSubscription.findMany({ where: { topic: "lot.stage_completed", active: true } });
    expect(subs).toHaveLength(1);
    const ev = await prisma.automationEvent.create({ data: { orgId: s.org.id, eventType: "lot.stage_completed", sourceEntity: "lot", sourceEntityId: "1", dedupeKey: "d1" } });
    const ex = await s.execution(`event:${ev.id}`);
    await prisma.eventDelivery.create({ data: { orgId: s.org.id, eventId: ev.id, triggerId: t.id, executionId: ex.id, status: "DELIVERED", deliveredAt: new Date() } });
    await expect(prisma.eventDelivery.create({ data: { orgId: s.org.id, eventId: ev.id, triggerId: t.id } })).rejects.toThrow();
    await expect(s.execution(`event:${ev.id}`)).rejects.toThrow();
  });
});

describe("history and retention", () => {
  it("logs and decisions are append-only, but go away with their execution (retention)", async () => {
    const s = await seed(); const ex = await s.execution();
    const log = await prisma.executionLog.create({ data: { orgId: s.org.id, executionId: ex.id, message: "started" } });
    await expect(prisma.executionLog.update({ where: { id: log.id }, data: { message: "edited" } })).rejects.toThrow();
    await expect(prisma.executionLog.delete({ where: { id: log.id } })).rejects.toThrow();
    await expect(prisma.executionLog.create({ data: { orgId: s.org.id, executionId: ex.id, message: "x".repeat(5000) } })).rejects.toThrow();
    const ne = await prisma.nodeExecution.create({ data: { orgId: s.org.id, executionId: ex.id, nodeKey: "ap", nodeType: "approval" } });
    const ap = await prisma.automationApproval.create({ data: { orgId: s.org.id, executionId: ex.id, nodeExecutionId: ne.id, title: "t", assigneeUserId: s.user.id } });
    const d = await prisma.approvalDecision.create({ data: { orgId: s.org.id, approvalId: ap.id, decidedBy: s.user.id, outcome: "APPROVED", comment: "ok" } });
    await expect(prisma.approvalDecision.update({ where: { id: d.id }, data: { outcome: "REJECTED" } })).rejects.toThrow();
    await prisma.executionArtifact.create({ data: { orgId: s.org.id, executionId: ex.id, key: "draft", value: { text: "hi" }, sizeBytes: 12 } });
    await job(s.org.id, ex.id);
    await prisma.workflowExecution.delete({ where: { id: ex.id } });                       // what a retention job does
    for (const t of ["execution_logs", "approval_decisions", "automation_approvals", "execution_artifacts", "node_executions", "automation_jobs"]) {
      const [r] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${t}`);
      expect(Number(r.n), t).toBe(0);
    }
  });
  it("existing audit trail stays append-only and is reused for admin actions", async () => {
    const s = await seed();
    const a = await prisma.auditLog.create({ data: { orgId: s.org.id, actorUserId: s.user.id, action: "workflow.publish", entity: "workflow", entityId: s.wf.id } });
    await expect(prisma.auditLog.update({ where: { id: a.id }, data: { action: "x" } })).rejects.toThrow();
  });
});
