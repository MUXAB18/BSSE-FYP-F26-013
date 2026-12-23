/**
 * Chunk 18 performance measurement. Measures, never estimates. Run on a throw-away local database:
 *   TEST_DATABASE_URL=postgresql://exora@127.0.0.1:5433/exora_perf npx tsx scripts/perf.ts [--history 50000] [--runs 600] [--concurrency 4]
 * Everything runs in ONE process on one machine (API in-process through Fastify inject: no network, no TLS, no proxy), so the numbers are
 * a floor for server work, not what a user in another country sees. The rate limiter is off here (as in the test rig).
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { tenantClient } from "@exora/db";
import { loadRegistries, WorkflowVersioning } from "@exora/workflow";
import { PrismaStore } from "@exora/workflow/prisma";
import { DbPermissions, ExecutionEngine, WorkerRuntime } from "@exora/workflow/runtime";
import { createBusinessPorts } from "../src/business/ports";
import { api, startRig, stopRig } from "../test/helpers";

const arg = (n: string, d: number) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const HISTORY = arg("history", 50_000), RUNS = arg("runs", 600), CONC = arg("concurrency", 4), REPS = arg("reps", 200);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!; };
const ms = (n: number) => Math.round(n * 100) / 100;
const stat = (xs: number[]) => ({ n: xs.length, p50: ms(pct(xs, 50)), p95: ms(pct(xs, 95)), p99: ms(pct(xs, 99)), max: ms(Math.max(...xs)) });
const out: Record<string, unknown> = { when: new Date().toISOString(), node: process.version, history: HISTORY, runs: RUNS, concurrency: CONC, reps: REPS };

const nd = (id: string, type: string, config: object = {}) => ({ id, type, version: 1, name: id, config, inputs: {}, position: { x: 0, y: 0 }, enabled: true });
const ed = (from: string, to: string) => ({ from, fromHandle: "default", to, toHandle: "in" });
const graph = { nodes: [nd("start", "trigger.manual"), nd("a", "data.set_fields", { values: { x: 1 } }), nd("b", "data.set_fields", { values: { y: "two" } }), nd("done", "control.end")], edges: [ed("start", "a"), ed("a", "b"), ed("b", "done")] };

async function main() {
  // This script writes tens of thousands of rows: only ever into a database on this machine.
  const host = new URL(process.env.TEST_DATABASE_URL ?? "postgresql://unset.invalid/x").hostname;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) throw new Error("perf.ts needs TEST_DATABASE_URL pointing at a local throw-away database");
  const rig = await startRig(); const prisma = rig.prisma, A = api(rig);
  try {
    const tag = Date.now().toString(36);
    const owner = await A.signup("Perf", `perf-${tag}@example.test`, `Perf ${tag}`);
    const { defs, impls } = await loadRegistries([], undefined, createBusinessPorts(prisma));
    const engine = new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma) });
    const wf = new WorkflowVersioning(new PrismaStore(prisma), defs);
    const w = await wf.createWorkflow(owner.orgId, { name: "perf", ownerId: owner.userId });
    await wf.saveDraft(owner.orgId, w.id, graph as never); await wf.publish(owner.orgId, w.id, { publishedBy: owner.userId });
    const H = { token: owner.token, org: owner.orgId };

    // ---- 1. execution throughput, queue latency and worker utilisation: the production worker runtime (WorkerRuntime, as apps/worker/src/flow-main.ts runs it) ----
    const startRun = async () => (await engine.start(owner.orgId, { workflowId: w.id, triggerKind: "MANUAL", payload: {}, idempotencyKey: randomUUID(), startedBy: owner.userId } as never)).executionId;
    const finished = (ids: string[]) => prisma.workflowExecution.count({ where: { orgId: owner.orgId, id: { in: ids }, status: { in: ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"] } } });
    const waitAll = async (ids: string[], limitMs: number) => { const end = Date.now() + limitMs; while (Date.now() < end) { if ((await finished(ids)) >= ids.length) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
    const collect = async (ids: string[], jobsSince: Date, wallMs: number) => {
      const ex = await prisma.workflowExecution.findMany({ where: { orgId: owner.orgId, id: { in: ids } }, select: { status: true, createdAt: true, finishedAt: true } });
      const jobs = await prisma.automationJob.findMany({ where: { orgId: owner.orgId, createdAt: { gte: jobsSince } }, select: { availableAt: true, startedAt: true, completedAt: true } });
      const wait = jobs.filter((j) => j.startedAt).map((j) => j.startedAt!.getTime() - j.availableAt.getTime());
      const total = ex.filter((e) => e.finishedAt).map((e) => e.finishedAt!.getTime() - e.createdAt.getTime());
      const busy = jobs.filter((j) => j.startedAt && j.completedAt).reduce((a, j) => a + (j.completedAt!.getTime() - j.startedAt!.getTime()), 0);
      return { executions: ids.length, completed: ex.filter((e) => e.status === "COMPLETED").length, notCompleted: ex.filter((e) => e.status !== "COMPLETED").length, jobs: jobs.length,
        jobQueueWaitMs: wait.length ? stat(wait) : null, executionStartToEndMs: total.length ? stat(total) : null, workerSlotBusyPct: ms((busy / (wallMs * CONC)) * 100) };
    };
    const runtime = new WorkerRuntime(prisma, engine, { workerId: "perf", concurrency: CONC, version: "perf" });

    // A. steady state: the worker is already running, runs arrive about 20 a second. This is the latency a person sees on a quiet system.
    await runtime.start();
    const steadyIds: string[] = []; const sA = new Date(); const tA = performance.now();
    for (let i = 0; i < Math.min(RUNS, 200); i++) { steadyIds.push(await startRun()); await new Promise((r) => setTimeout(r, 50)); }
    const okA = await waitAll(steadyIds, 60_000); const wallA = performance.now() - tA;
    out.steadyState = { arrivalIntervalMs: 50, allFinished: okA, wallSeconds: ms(wallA / 1000), ...(await collect(steadyIds, sA, wallA)) };
    await runtime.stop({ timeoutMs: 10_000 });

    // B. a backlog: RUNS executions are queued first with no worker, then one worker (CONC slots) drains them. This is throughput, and the waits are the backlog, not latency.
    const sB = new Date(); const tEnq = performance.now(); const backlogIds: string[] = [];
    for (let i = 0; i < RUNS; i++) backlogIds.push(await startRun());
    const enqMs = performance.now() - tEnq;
    const runtimeB = new WorkerRuntime(prisma, engine, { workerId: "perf-b", concurrency: CONC, version: "perf" });
    const tB = performance.now(); await runtimeB.start();
    const okB = await waitAll(backlogIds, 300_000); const wallB = performance.now() - tB;
    await runtimeB.stop({ timeoutMs: 10_000 });
    out.backlogDrain = { enqueueSeconds: ms(enqMs / 1000), enqueuePerSecond: ms(RUNS / (enqMs / 1000)), allFinished: okB, drainSeconds: ms(wallB / 1000), executionsPerSecond: ms(RUNS / (wallB / 1000)), nodesPerExecution: 4,
      ...(await collect(backlogIds, sB, wallB)), note: "worker slot busy % = summed job run time / (wall time x slots); with 2 to 20 ms of node work per job the rest is claim/commit round trips to Postgres and the poll interval" };

    // ---- 2. a large execution history, seeded in SQL (tenant rows only), then paginated ----
    const ver = await prisma.workflowVersion.findFirstOrThrow({ where: { workflowId: w.id }, orderBy: { versionNo: "desc" } });
    const t2 = performance.now();
    await prisma.$executeRaw`INSERT INTO workflow_executions (id, org_id, workflow_id, version_id, status, trigger_kind, idempotency_key, input, created_at, queued_at, started_at, finished_at)
      SELECT gen_random_uuid(), ${owner.orgId}::uuid, ${w.id}::uuid, ${ver.id}::uuid, (CASE WHEN g % 20 = 0 THEN 'FAILED' ELSE 'COMPLETED' END)::"ExecutionStatus", 'MANUAL'::"TriggerKind", 'seed-' || g, '{}'::jsonb,
             now() - (g || ' seconds')::interval, now() - (g || ' seconds')::interval, now() - (g || ' seconds')::interval, now() - (g || ' seconds')::interval + interval '40 milliseconds'
      FROM generate_series(1, ${HISTORY}) g`;
    const seedMs = performance.now() - t2;
    await prisma.$executeRawUnsafe("ANALYZE workflow_executions");
    const total = await prisma.workflowExecution.count({ where: { orgId: owner.orgId } });
    out.history_seed = { rows: total, seedSeconds: ms(seedMs / 1000) };

    const timed = async (label: string, reps: number, fn: () => Promise<number>) => { const xs: number[] = []; let code = 0; for (let i = 0; i < reps; i++) { const s = performance.now(); code = await fn(); xs.push(performance.now() - s); } return { label, status: code, ...stat(xs) }; };
    const get = (url: string) => async () => (await A.call("GET", url, H)).statusCode;
    // walk the history by cursor: first page, a middle page, a deep page (offset-style cost would show up here)
    let cursor: string | null = null, page = 0; const walk: number[] = [];
    while (page < 40) {
      const s = performance.now(); const r = await A.call("GET", `/v1/executions?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, H); walk.push(performance.now() - s);
      const b = r.json() as { items: unknown[]; nextCursor?: string | null }; if (r.statusCode !== 200) throw new Error(`executions list ${r.statusCode}: ${r.body.slice(0, 200)}`);
      cursor = b.nextCursor ?? null; page++; if (!cursor) break;
    }
    out.pagination = { rowsInHistory: total, pageSize: 50, pagesWalked: page, firstPageMs: ms(walk[0]!), lastPageMs: ms(walk[walk.length - 1]!), allPages: stat(walk), supportsDeepCursor: Boolean(cursor) };

    // ---- 3. API latency on that dataset (in-process; sequential; includes auth, tenant scoping, DB, JSON) ----
    const routes: [string, string][] = [
      ["GET /v1/health", "/v1/health"], ["GET /v1/health/ready", "/v1/health/ready"], ["GET /v1/workflows", "/v1/workflows"], ["GET /v1/executions?limit=50", "/v1/executions?limit=50"],
      [`GET /v1/workflows/:id/executions`, `/v1/workflows/${w.id}/executions?limit=50`], ["GET /v1/queue", "/v1/queue"], ["GET /v1/automation-analytics", "/v1/automation-analytics"],
      ["GET /v1/analytics/dashboards/automation", "/v1/analytics/dashboards/automation"], ["GET /v1/ops/health", "/v1/ops/health"], ["GET /v1/node-types", "/v1/node-types"], ["GET /v1/audit-logs", "/v1/audit-logs?limit=50"],
    ];
    const lat: unknown[] = [];
    for (const [label, url] of routes) lat.push(await timed(label, REPS, get(url)));
    lat.push(await timed("POST /v1/workflows/:id/executions (start)", Math.min(REPS, 100), async () => (await A.call("POST", `/v1/workflows/${w.id}/executions`, { ...H, body: {}, headers: { "idempotency-key": randomUUID() } } as never)).statusCode));
    out.apiLatencyMs = lat;
    // the analytics rollup is a background job: time one full refresh over the seeded history
    const rs = performance.now(); const rr = await A.call("POST", "/v1/analytics/refresh", { ...H, body: { days: 30 } }); out.analyticsRefresh = { status: rr.statusCode, ms: ms(performance.now() - rs) };
    const dash = await timed("GET /v1/analytics/dashboards/automation (after rollup)", 50, get("/v1/analytics/dashboards/automation")); out.dashboardAfterRollup = dash;

    // ---- 4. query plans of the hot queries (is the index used on a big table?) ----
    const plan = async (label: string, sql: string) => { const rows = (await prisma.$queryRawUnsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`)) as { "QUERY PLAN": string }[]; const t = rows.map((r) => r["QUERY PLAN"]); return { label, executionTime: t.find((l) => /Execution Time/.test(l))?.trim(), top: t.slice(0, 3).map((l) => l.trim().slice(0, 140)), usesIndex: t.some((l) => /Index (Only )?Scan|Bitmap Index/.test(l)), seqScan: t.some((l) => /Seq Scan/.test(l)) }; };
    out.plans = [
      await plan("execution list, newest 50 for a company", `SELECT id FROM workflow_executions WHERE org_id = '${owner.orgId}' ORDER BY created_at DESC, id DESC LIMIT 50`),
      await plan("executions of one workflow, newest 50", `SELECT id FROM workflow_executions WHERE org_id = '${owner.orgId}' AND workflow_id = '${w.id}' ORDER BY created_at DESC LIMIT 50`),
      await plan("failed executions in the last day", `SELECT count(*) FROM workflow_executions WHERE org_id = '${owner.orgId}' AND status = 'FAILED' AND created_at > now() - interval '1 day'`),
      await plan("queue: next claimable job", `SELECT id FROM automation_jobs WHERE status = 'QUEUED' AND available_at <= now() ORDER BY priority DESC, available_at LIMIT 1 FOR UPDATE SKIP LOCKED`),
    ];
    const sizes = (await prisma.$queryRawUnsafe(`SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) AS size, n_live_tup FROM pg_stat_user_tables WHERE relname IN ('workflow_executions','node_executions','automation_jobs','audit_log','analytics_daily') ORDER BY pg_total_relation_size(relid) DESC`)) as unknown[];
    out.tableSizes = JSON.parse(JSON.stringify(sizes, (_k, v) => (typeof v === "bigint" ? Number(v) : v)));

    // clean up what this run made (the perf database is throw-away, but leave it tidy)
    await tenantClient(prisma, owner.orgId).workflowExecution.deleteMany({ where: {} }).catch(() => undefined);
  } finally { await stopRig(rig); }
  const file = process.env.PERF_OUT ?? "perf-result.json"; writeFileSync(file, JSON.stringify(out, null, 2)); console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
