import { TOPICS } from "@exora/shared";
import type { PrismaClient } from "@exora/db";

export interface HealthOptions {
  now?: Date;
  /** A working mailbox is looked at again when it was last checked longer ago than this. */
  staleMs?: number;
  /** At most this many a round, so one busy hour does not turn into a wall of provider calls. */
  batch?: number;
}

/**
 * Asks for a check of every working mailbox that has not been looked at lately, so a sign-in that was revoked, or a password that was
 * changed, is noticed by the next scheduled check and shown as "needs reconnecting" rather than found out when someone's email fails.
 * It only queues the checks (the same `connection.check` job the Check button uses); the checks themselves refresh tokens as a side effect.
 *
 * The scan across companies is a plain read of `connections` (that table is not behind row-level security; company isolation there is
 * the tenant client's job, and this read selects only ids); each job is written inside its company's own transaction. A mailbox that
 * already has a check waiting is skipped, so a slow queue does not collect duplicates.
 */
export async function scheduleHealthChecks(prisma: PrismaClient, o: HealthOptions = {}): Promise<number> {
  const at = o.now ?? new Date(), cutoff = new Date(at.getTime() - (o.staleMs ?? 6 * 3_600_000)), batch = o.batch ?? 50;
  const due = await prisma.$queryRaw<{ id: string; org_id: string }[]>`
    SELECT id, org_id FROM connections
    WHERE status = 'connected' AND provider::text IN ('gmail', 'outlook', 'email_smtp') AND external_id NOT LIKE 'pending-%'
      AND (last_checked_at IS NULL OR last_checked_at < ${cutoff}::timestamptz)
    ORDER BY last_checked_at ASC NULLS FIRST, id LIMIT ${batch}`;
  let queued = 0;
  for (const c of due) {
    queued += await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${c.org_id}, true)`;
      const waiting = await tx.outbox.count({ where: { orgId: c.org_id, topic: TOPICS.connectionCheck, aggregateId: c.id, publishedAt: null } });
      if (waiting) return 0;
      await tx.outbox.create({ data: { orgId: c.org_id, topic: TOPICS.connectionCheck, aggregateId: c.id, payload: { connectionId: c.id, at: at.getTime(), scheduled: true } } });
      return 1;
    });
  }
  return queued;
}
