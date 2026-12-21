import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "./generated/client";
import type { ClaimedJob } from "./jobs";

/**
 * The job queue's storage operations, all on the existing `automation_jobs` family of tables (the database is the only
 * source of truth: no broker, no in-memory queue). Delivery is AT LEAST ONCE: a job whose worker dies is handed to another
 * worker, so handlers must be idempotent. What is guaranteed is that at any moment at most one worker holds a job's lease,
 * and that only the lease holder's result is accepted (`status = 'RUNNING' AND lease_token = mine AND leased_until > now()`
 * is part of every write below).
 */
export class QueueError extends Error { constructor(message: string, readonly code: "not_found" | "invalid" | "conflict") { super(message); this.name = "QueueError"; } }

export interface SubmitJob {
  orgId: string; executionId: string; kind: string; payload?: unknown;
  /** -100..100, higher runs first. */
  priority?: number;
  /** Not claimable before this time (a scheduled job). */
  availableAt?: Date;
  /** Total tries allowed, including the first. */
  maxAttempts?: number;
  /** The same key for the same cause makes submitting twice harmless. */
  idempotencyKey: string;
  /** Jobs sharing a key never run at the same time. */
  serializationKey?: string;
  nodeExecutionId?: string; queue?: string;
}

export async function submitJob(prisma: PrismaClient, j: SubmitJob): Promise<{ id: string; duplicate: boolean }> {
  if (!/^[a-z][a-z0-9_.]*$/.test(j.kind) || j.kind.length > 80) throw new QueueError("Job kind must be lowercase words", "invalid");
  if ((j.priority ?? 0) < -100 || (j.priority ?? 0) > 100) throw new QueueError("Priority is -100 to 100", "invalid");
  if ((j.maxAttempts ?? 5) < 1 || (j.maxAttempts ?? 5) > 50) throw new QueueError("maxAttempts is 1 to 50", "invalid");
  if (!j.idempotencyKey || j.idempotencyKey.length > 200) throw new QueueError("An idempotency key of 1 to 200 characters is required", "invalid");
  const r = await prisma.automationJob.createMany({ skipDuplicates: true, data: [{
    orgId: j.orgId, executionId: j.executionId, nodeExecutionId: j.nodeExecutionId ?? null, queue: j.queue ?? "flow", kind: j.kind, payload: (j.payload ?? {}) as never,
    priority: j.priority ?? 0, availableAt: j.availableAt ?? new Date(), maxAttempts: j.maxAttempts ?? 5, idempotencyKey: j.idempotencyKey, serializationKey: j.serializationKey ?? null,
  }] });
  const row = await prisma.automationJob.findFirstOrThrow({ where: { orgId: j.orgId, idempotencyKey: j.idempotencyKey }, select: { id: true } });
  return { id: row.id, duplicate: r.count === 0 };
}

/** Extends the lease. "cancelled": the job was cancelled; "lost": someone else has it (or the lease already ran out). */
export async function heartbeatJob(prisma: PrismaClient, job: Pick<ClaimedJob, "id" | "leaseToken">, leaseMs: number): Promise<"ok" | "cancelled" | "lost"> {
  const n = await prisma.$executeRaw`UPDATE automation_jobs SET leased_until = now() + (${leaseMs} * interval '1 millisecond'), updated_at = now()
    WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND lease_token = ${job.leaseToken}::uuid AND leased_until > now()`;
  if (n === 1) return "ok";
  const j = await prisma.automationJob.findUnique({ where: { id: job.id }, select: { status: true } });
  return j?.status === "CANCELLED" ? "cancelled" : "lost";
}

/**
 * Records a failed try. With attempts left (and a delay given) the job goes to RETRYING and becomes claimable after the delay;
 * otherwise it is DEAD and gets a dead-letter row. Returns "stale" when this worker no longer holds the lease (nothing changed).
 */
export async function failJob(prisma: PrismaClient, job: ClaimedJob, o: { error: string; retryInMs: number | null; reason?: string }): Promise<"RETRYING" | "DEAD" | "stale"> {
  const retry = o.retryInMs !== null && job.attempts < job.maxAttempts;
  const error = o.error.slice(0, 2000);
  return prisma.$transaction(async (tx) => {
    const n = retry
      ? await tx.$executeRaw`UPDATE automation_jobs SET status = 'RETRYING', lease_token = NULL, leased_by = NULL, leased_until = NULL, last_error = ${error},
          available_at = now() + (${Math.max(0, o.retryInMs!)} * interval '1 millisecond'), updated_at = now()
          WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND lease_token = ${job.leaseToken}::uuid AND leased_until > now()`
      : await tx.$executeRaw`UPDATE automation_jobs SET status = 'DEAD', last_error = ${error}, completed_at = now(), updated_at = now()
          WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND lease_token = ${job.leaseToken}::uuid AND leased_until > now()`;
    if (n !== 1) return "stale" as const;
    if (retry) return "RETRYING" as const;
    await tx.deadLetterJob.createMany({ skipDuplicates: true, data: [{ orgId: job.orgId, jobId: job.id, executionId: job.executionId, reason: o.reason ?? (job.attempts >= job.maxAttempts ? "attempts_exhausted" : "permanent"), error,
      snapshot: { jobId: job.id, kind: job.kind, attempts: job.attempts, maxAttempts: job.maxAttempts, payload: job.payload } as never }] });
    return "DEAD" as const;
  });
}

/** Hands back a job this worker claimed but never started (for example during shutdown). It does not count as a try. */
export async function releaseJob(prisma: PrismaClient, job: ClaimedJob, delayMs = 0): Promise<boolean> {
  const n = await prisma.$executeRaw`UPDATE automation_jobs SET status = 'QUEUED', lease_token = NULL, leased_by = NULL, leased_until = NULL, attempts = attempts - 1,
    available_at = now() + (${delayMs} * interval '1 millisecond'), updated_at = now()
    WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND lease_token = ${job.leaseToken}::uuid AND attempts > 0`;
  return n === 1;
}

export async function startAttempt(prisma: PrismaClient, job: ClaimedJob, workerId: string) {
  await prisma.jobAttempt.createMany({ skipDuplicates: true, data: [{ orgId: job.orgId, jobId: job.id, attemptNo: job.attempts, workerId }] });
  await prisma.jobAttempt.updateMany({ where: { orgId: job.orgId, jobId: job.id, outcome: null, attemptNo: { lt: job.attempts } }, data: { outcome: "LEASE_EXPIRED", finishedAt: new Date() } });
}
export async function finishAttempt(prisma: PrismaClient, job: ClaimedJob, outcome: "SUCCESS" | "RETRYABLE_ERROR" | "PERMANENT_ERROR" | "AMBIGUOUS", error?: string) {
  await prisma.jobAttempt.updateMany({ where: { orgId: job.orgId, jobId: job.id, attemptNo: job.attempts }, data: { outcome, error: error?.slice(0, 2000) ?? null, finishedAt: new Date() } });
}

/** Cancels a job that has not finished. A running job's holder finds out at its next heartbeat and drops its result. */
export async function cancelJob(prisma: PrismaClient, orgId: string, jobId: string): Promise<boolean> {
  const n = await prisma.$executeRaw`UPDATE automation_jobs SET status = 'CANCELLED', completed_at = now(), updated_at = now()
    WHERE id = ${jobId}::uuid AND org_id = ${orgId}::uuid AND status IN ('QUEUED','RETRYING','RUNNING')`;
  return n === 1;
}

/** Puts a dead job back in the queue as a NEW job (a dead job itself never changes), and marks the dead letter resolved. */
export async function requeueDeadJob(prisma: PrismaClient, orgId: string, deadLetterId: string, by: string): Promise<{ jobId: string }> {
  return prisma.$transaction(async (tx) => {
    const dl = await tx.deadLetterJob.findFirst({ where: { id: deadLetterId, orgId }, include: { job: true, execution: { select: { status: true } } } });
    if (!dl) throw new QueueError("Dead letter not found", "not_found");
    if (dl.resolvedAt) throw new QueueError("This dead letter was already resolved", "conflict");
    if (["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(dl.execution.status) && dl.job.kind === "run_node") throw new QueueError("This job belongs to a finished execution. Start a new execution instead", "conflict");
    const key = `${dl.job.idempotencyKey.slice(0, 180)}:requeue:${randomUUID().slice(0, 8)}`;
    const job = await tx.automationJob.create({ data: { orgId, executionId: dl.executionId, nodeExecutionId: dl.job.nodeExecutionId, queue: dl.job.queue, kind: dl.job.kind, payload: dl.job.payload as never, priority: dl.job.priority, maxAttempts: dl.job.maxAttempts, idempotencyKey: key, serializationKey: dl.job.serializationKey } });
    await tx.deadLetterJob.update({ where: { id: dl.id }, data: { resolvedAt: new Date(), resolution: `requeued as ${job.id} by ${by}` } });
    return { jobId: job.id };
  });
}

// ------------------------------------------------------------------------------------------------ workers

export interface WorkerBeat { status?: "STARTING" | "RUNNING" | "DRAINING"; inFlight: number; claimed: number; succeeded: number; failed: number; lastError?: string | null }

export async function registerWorker(prisma: PrismaClient, w: { id: string; host: string; pid: number; concurrency: number; kinds: readonly string[]; version?: string }) {
  const data = { host: w.host, pid: w.pid, status: "STARTING", concurrency: w.concurrency, kinds: [...w.kinds], version: w.version ?? null, inFlight: 0, claimedTotal: 0n, succeededTotal: 0n, failedTotal: 0n, startedAt: new Date(), lastHeartbeatAt: new Date(), stoppedAt: null, lastError: null };
  await prisma.automationWorker.upsert({ where: { id: w.id }, create: { id: w.id, ...data }, update: data });
}
export async function workerBeat(prisma: PrismaClient, id: string, b: WorkerBeat) {
  await prisma.automationWorker.updateMany({ where: { id, status: { in: ["STARTING", "RUNNING", "DRAINING"] } }, data: { status: b.status ?? "RUNNING", inFlight: b.inFlight, claimedTotal: BigInt(b.claimed), succeededTotal: BigInt(b.succeeded), failedTotal: BigInt(b.failed), lastHeartbeatAt: new Date(), ...(b.lastError !== undefined ? { lastError: b.lastError?.slice(0, 500) ?? null } : {}) } });
}
export async function stopWorker(prisma: PrismaClient, id: string, lastError?: string) {
  await prisma.automationWorker.updateMany({ where: { id }, data: { status: "STOPPED", inFlight: 0, stoppedAt: new Date(), lastHeartbeatAt: new Date(), ...(lastError ? { lastError: lastError.slice(0, 500) } : {}) } });
}
/** Marks workers whose heartbeat stopped as CRASHED. Their jobs are not touched here: the lease is what returns them to the queue. */
export async function markCrashedWorkers(prisma: PrismaClient, staleMs: number): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`UPDATE automation_workers SET status = 'CRASHED', stopped_at = now(), last_error = COALESCE(last_error, 'heartbeat lost')
    WHERE status IN ('STARTING','RUNNING','DRAINING') AND last_heartbeat_at < now() - (${staleMs} * interval '1 millisecond') RETURNING id`;
  return rows.map((r) => r.id);
}

export type WorkerHealth = "healthy" | "draining" | "unresponsive" | "crashed" | "stopped";
export interface WorkerInfo { id: string; host: string; pid: number; status: string; health: WorkerHealth; concurrency: number; inFlight: number; runningJobs: number; claimed: number; succeeded: number; failed: number; kinds: string[]; startedAt: Date; lastHeartbeatAt: Date; heartbeatAgeMs: number; stoppedAt: Date | null; lastError: string | null }

export async function listWorkers(prisma: PrismaClient, o: { staleMs?: number; includeStopped?: boolean } = {}): Promise<WorkerInfo[]> {
  const stale = o.staleMs ?? 15_000;
  const rows = await prisma.$queryRaw<(Record<string, unknown> & { age_ms: number; running: bigint })[]>`
    SELECT w.*, (extract(epoch FROM (now() - w.last_heartbeat_at)) * 1000)::float8 AS age_ms,
           (SELECT count(*) FROM automation_jobs j WHERE j.status = 'RUNNING' AND j.leased_by = w.id) AS running
    FROM automation_workers w ORDER BY w.started_at DESC LIMIT 500`;
  return rows.filter((r) => o.includeStopped || !["STOPPED"].includes(String(r.status))).map((r) => {
    const live = ["STARTING", "RUNNING", "DRAINING"].includes(String(r.status)), age = Number(r.age_ms);
    const health: WorkerHealth = r.status === "STOPPED" ? "stopped" : r.status === "CRASHED" ? "crashed" : live && age > stale ? "unresponsive" : r.status === "DRAINING" ? "draining" : "healthy";
    return { id: String(r.id), host: String(r.host), pid: Number(r.pid), status: String(r.status), health, concurrency: Number(r.concurrency), inFlight: Number(r.in_flight), runningJobs: Number(r.running), claimed: Number(r.claimed_total), succeeded: Number(r.succeeded_total), failed: Number(r.failed_total), kinds: r.kinds as string[], startedAt: r.started_at as Date, lastHeartbeatAt: r.last_heartbeat_at as Date, heartbeatAgeMs: age, stoppedAt: (r.stopped_at as Date) ?? null, lastError: (r.last_error as string) ?? null };
  });
}

// ------------------------------------------------------------------------------------------------ inspection

export type JobView = "queued" | "scheduled" | "running" | "retrying" | "failed" | "dead_letter" | "cancelled" | "completed";
export interface JobSummary { id: string; orgId: string; executionId: string; nodeExecutionId: string | null; kind: string; status: string; priority: number; availableAt: Date; attempts: number; maxAttempts: number; leasedBy: string | null; leasedUntil: Date | null; leaseExpired: boolean; lastError: string | null; createdAt: Date; startedAt: Date | null; completedAt: Date | null; waitingMs: number | null }

export async function listJobs(prisma: PrismaClient, o: { view?: JobView; orgId?: string; kind?: string; executionId?: string; queue?: string; limit?: number; cursor?: string } = {}): Promise<{ jobs: JobSummary[]; nextCursor: string | null }> {
  const now = new Date(), where: Prisma.AutomationJobWhereInput = { queue: o.queue ?? "flow", ...(o.orgId ? { orgId: o.orgId } : {}), ...(o.kind ? { kind: o.kind } : {}), ...(o.executionId ? { executionId: o.executionId } : {}) };
  switch (o.view) {
    case "queued": Object.assign(where, { status: "QUEUED", availableAt: { lte: now } }); break;
    case "scheduled": Object.assign(where, { status: { in: ["QUEUED", "RETRYING"] }, availableAt: { gt: now } }); break;
    case "running": where.status = "RUNNING"; break;
    case "retrying": where.status = "RETRYING"; break;
    case "failed": where.OR = [{ status: "DEAD" }, { status: "COMPLETED", lastError: { not: null } }]; break;
    case "dead_letter": where.deadLetter = { is: { resolvedAt: null } }; break;
    case "cancelled": where.status = "CANCELLED"; break;
    case "completed": where.status = "COMPLETED"; break;
  }
  const limit = Math.min(o.limit ?? 50, 200);
  const rows = await prisma.automationJob.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit + 1, ...(o.cursor ? { cursor: { id: o.cursor }, skip: 1 } : {}) });
  const page = rows.slice(0, limit);
  return {
    nextCursor: rows.length > limit ? rows[limit].id : null,
    jobs: page.map((j) => ({ id: j.id, orgId: j.orgId, executionId: j.executionId, nodeExecutionId: j.nodeExecutionId, kind: j.kind, status: j.status, priority: j.priority, availableAt: j.availableAt, attempts: j.attempts, maxAttempts: j.maxAttempts,
      leasedBy: j.leasedBy, leasedUntil: j.leasedUntil, leaseExpired: j.status === "RUNNING" && !!j.leasedUntil && j.leasedUntil < now, lastError: j.lastError, createdAt: j.createdAt, startedAt: j.startedAt, completedAt: j.completedAt,
      waitingMs: ["QUEUED", "RETRYING"].includes(j.status) && j.availableAt <= now ? now.getTime() - j.availableAt.getTime() : null })),
  };
}

export interface QueueOverview {
  counts: Record<string, number>;
  /** Jobs ready to run right now, and how long the oldest has been waiting. */
  ready: { count: number; oldestWaitMs: number };
  scheduled: number;
  /** Running jobs whose lease already ran out: their worker is gone and the next sweep will requeue them. */
  stuck: number;
  byKind: { kind: string; queued: number; running: number; dead: number }[];
  /** How long recent jobs waited between becoming available and starting (last 500 started). */
  latencyMs: { samples: number; p50: number; p95: number; max: number };
  retries: { jobsRetried: number; totalAttempts: number; averageAttempts: number; histogram: Record<string, number> };
  deadLetters: { unresolved: number };
}

export async function queueOverview(prisma: PrismaClient, o: { orgId?: string; queue?: string } = {}): Promise<QueueOverview> {
  const queue = o.queue ?? "flow", org = o.orgId ?? null;
  const [counts, ready, kinds, lat, retries, dead] = await Promise.all([
    prisma.$queryRaw<{ status: string; n: bigint }[]>`SELECT status::text, count(*) n FROM automation_jobs WHERE queue = ${queue} AND (${org}::uuid IS NULL OR org_id = ${org}::uuid) GROUP BY status`,
    prisma.$queryRaw<{ ready: bigint; oldest: number | null; scheduled: bigint; stuck: bigint }[]>`SELECT
        count(*) FILTER (WHERE status IN ('QUEUED','RETRYING') AND available_at <= now()) ready,
        max(extract(epoch FROM (now() - available_at)) * 1000) FILTER (WHERE status IN ('QUEUED','RETRYING') AND available_at <= now())::float8 oldest,
        count(*) FILTER (WHERE status IN ('QUEUED','RETRYING') AND available_at > now()) scheduled,
        count(*) FILTER (WHERE status = 'RUNNING' AND leased_until < now()) stuck
      FROM automation_jobs WHERE queue = ${queue} AND (${org}::uuid IS NULL OR org_id = ${org}::uuid)`,
    prisma.$queryRaw<{ kind: string; queued: bigint; running: bigint; dead: bigint }[]>`SELECT kind, count(*) FILTER (WHERE status IN ('QUEUED','RETRYING')) queued, count(*) FILTER (WHERE status = 'RUNNING') running, count(*) FILTER (WHERE status = 'DEAD') dead
      FROM automation_jobs WHERE queue = ${queue} AND (${org}::uuid IS NULL OR org_id = ${org}::uuid) GROUP BY kind ORDER BY kind`,
    prisma.$queryRaw<{ n: bigint; p50: number | null; p95: number | null; max: number | null }[]>`SELECT count(*) n,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY w)::float8 p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY w)::float8 p95, max(w)::float8 max
      FROM (SELECT GREATEST(0, extract(epoch FROM (started_at - available_at)) * 1000) w FROM automation_jobs
            WHERE queue = ${queue} AND started_at IS NOT NULL AND (${org}::uuid IS NULL OR org_id = ${org}::uuid) ORDER BY started_at DESC LIMIT 500) s`,
    prisma.$queryRaw<{ bucket: string; n: bigint; total: bigint }[]>`SELECT CASE WHEN attempts >= 4 THEN '4+' ELSE attempts::text END bucket, count(*) n, sum(attempts) total
      FROM automation_jobs WHERE queue = ${queue} AND attempts > 0 AND (${org}::uuid IS NULL OR org_id = ${org}::uuid) GROUP BY 1`,
    prisma.deadLetterJob.count({ where: { resolvedAt: null, ...(o.orgId ? { orgId: o.orgId } : {}) } }),
  ]);
  const hist: Record<string, number> = {}; let jobs = 0, total = 0, retried = 0;
  for (const r of retries) { hist[r.bucket] = Number(r.n); jobs += Number(r.n); total += Number(r.total); if (r.bucket !== "1") retried += Number(r.n); }
  return {
    counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    ready: { count: Number(ready[0].ready), oldestWaitMs: Math.round(ready[0].oldest ?? 0) }, scheduled: Number(ready[0].scheduled), stuck: Number(ready[0].stuck),
    byKind: kinds.map((k) => ({ kind: k.kind, queued: Number(k.queued), running: Number(k.running), dead: Number(k.dead) })),
    latencyMs: { samples: Number(lat[0].n), p50: Math.round(lat[0].p50 ?? 0), p95: Math.round(lat[0].p95 ?? 0), max: Math.round(lat[0].max ?? 0) },
    retries: { jobsRetried: retried, totalAttempts: total, averageAttempts: jobs ? Math.round((total / jobs) * 100) / 100 : 0, histogram: hist },
    deadLetters: { unresolved: dead },
  };
}
