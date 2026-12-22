import type { PrismaClient } from "@exora/db";

/**
 * Fixed-window rate limiting kept in Postgres. Every API process shares the same counters and a restart does not reset them.
 * One atomic upsert per request; no read-then-write race. A window is `windowMs` long and starts on a multiple of it.
 */
export interface RateResult { allowed: boolean; count: number; limit: number; retryAfterSec: number }

export async function rateLimit(prisma: PrismaClient, key: string, limit: number, windowMs: number, now: Date = new Date()): Promise<RateResult> {
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const rows = await prisma.$queryRaw<{ count: number }[]>`INSERT INTO rate_limit_windows (key, window_start, count) VALUES (${key.slice(0, 200)}, ${start}, 1)
    ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_windows.count + 1 RETURNING count`;
  const count = rows[0].count;
  return { allowed: count <= limit, count, limit, retryAfterSec: Math.max(1, Math.ceil((start.getTime() + windowMs - now.getTime()) / 1000)) };
}

/** Deletes counters of windows that ended before `before`. Run it now and then (the trigger runtime does). */
export async function pruneRateLimits(prisma: PrismaClient, before: Date): Promise<number> {
  return prisma.$executeRaw`DELETE FROM rate_limit_windows WHERE window_start < ${before}`;
}
