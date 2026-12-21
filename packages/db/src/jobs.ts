import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "./generated/client";

/**
 * Database support for the job queue: atomic claim, fenced completion and lease recovery. This is the storage
 * contract only; the worker loop that calls it comes with the execution engine.
 *
 * Claim is one statement. `FOR UPDATE SKIP LOCKED` lets many workers pick different rows at the same moment
 * without waiting on each other and without ever picking the same row twice. Jobs that share a serialization key
 * are not run at the same time.
 */
export interface ClaimedJob { id: string; orgId: string; executionId: string; nodeExecutionId: string | null; kind: string; payload: unknown; attempts: number; maxAttempts: number; leaseToken: string }

export async function claimJobs(prisma: PrismaClient, opts: { workerId: string; limit?: number; leaseMs?: number; queue?: string; /** Only claim these kinds of job. A worker must never take a job it has no handler for. */ kinds?: readonly string[] }): Promise<ClaimedJob[]> {
  const token = randomUUID();
  type Row = { id: string; org_id: string; execution_id: string; node_execution_id: string | null; kind: string; payload: unknown; attempts: number; max_attempts: number };
  let rows: Row[];
  try {
    rows = await prisma.$queryRaw<Row[]>`
      UPDATE automation_jobs j SET status = 'RUNNING', lease_token = ${token}::uuid, leased_by = ${opts.workerId},
             leased_until = now() + (${opts.leaseMs ?? 60_000} * interval '1 millisecond'), attempts = j.attempts + 1,
             started_at = COALESCE(j.started_at, now()), updated_at = now()
      WHERE j.id IN (
        SELECT id FROM (
          SELECT c.id, c.serialization_key,
                 row_number() OVER (PARTITION BY c.org_id, c.serialization_key ORDER BY c.priority DESC, c.available_at, c.created_at) AS rn
          FROM (
            SELECT * FROM automation_jobs c
            WHERE c.queue = ${opts.queue ?? "flow"} ${opts.kinds ? Prisma.sql`AND c.kind = ANY(${[...opts.kinds]}::text[])` : Prisma.empty} AND c.status IN ('QUEUED','RETRYING') AND c.available_at <= now() AND c.attempts < c.max_attempts
              AND (c.serialization_key IS NULL OR NOT EXISTS (SELECT 1 FROM automation_jobs r WHERE r.org_id = c.org_id AND r.serialization_key = c.serialization_key AND r.status = 'RUNNING'))
            ORDER BY c.priority DESC, c.available_at, c.created_at
            LIMIT ${opts.limit ?? 1}
            FOR UPDATE SKIP LOCKED
          ) c
        ) picked WHERE serialization_key IS NULL OR rn = 1)
      RETURNING j.id, j.org_id, j.execution_id, j.node_execution_id, j.kind, j.payload, j.attempts, j.max_attempts`;
  } catch (e) {
    // Another worker took the same serialization key a moment earlier (unique index). Nothing claimed; poll again.
    if (String((e as Error).message).includes("automation_jobs_one_running_per_key")) return [];
    throw e;
  }
  return rows.map((r) => ({ id: r.id, orgId: r.org_id, executionId: r.execution_id, nodeExecutionId: r.node_execution_id, kind: r.kind, payload: r.payload, attempts: r.attempts, maxAttempts: r.max_attempts, leaseToken: token }));
}

/** Marks a job done, but only for the worker that still holds the lease (fencing). Returns false for a stale holder. */
export async function completeJob(prisma: PrismaClient, jobId: string, leaseToken: string): Promise<boolean> {
  const n = await prisma.$executeRaw`UPDATE automation_jobs SET status = 'COMPLETED', completed_at = now(), updated_at = now()
    WHERE id = ${jobId}::uuid AND status = 'RUNNING' AND lease_token = ${leaseToken}::uuid AND leased_until > now()`;
  return n === 1;
}

/** Puts jobs whose lease ran out back in the queue. It does not count as a failed attempt; the attempt that was lost stays counted. */
export async function reapExpiredLeases(prisma: PrismaClient): Promise<number> {
  return prisma.$executeRaw`UPDATE automation_jobs SET status = 'QUEUED', lease_token = NULL, leased_by = NULL, leased_until = NULL, updated_at = now()
    WHERE id IN (SELECT id FROM automation_jobs WHERE status = 'RUNNING' AND leased_until < now() FOR UPDATE SKIP LOCKED)`;
}
