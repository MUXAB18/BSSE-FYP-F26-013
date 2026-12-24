import type { PrismaClient } from "@exora/db";

/** The one row that stands for the short bursts of a host with no always-on worker (see tick.ts). */
export const SHORT_RUN_ID = "short-runs";

/**
 * Remembers the latest burst, so the queue screen can say when work last ran. The row holds that run only: its jobs, how many
 * succeeded or failed, and its first error. It is never "alive", so it adds no capacity and is never reported as crashed.
 */
export async function recordShortRun(prisma: PrismaClient, run: { startedAt: Date; jobs: number; succeeded: number; failed: number; kinds: string[]; error?: string }) {
  const data = {
    host: "serverless", pid: process.pid, status: "STOPPED", concurrency: 4, inFlight: 0, claimedTotal: run.jobs, succeededTotal: run.succeeded, failedTotal: run.failed,
    kinds: run.kinds, version: "flow-1", startedAt: run.startedAt, lastHeartbeatAt: new Date(), stoppedAt: new Date(), lastError: run.error?.slice(0, 500) ?? null,
  };
  await prisma.automationWorker.upsert({ where: { id: SHORT_RUN_ID }, create: { id: SHORT_RUN_ID, ...data }, update: data });
}
