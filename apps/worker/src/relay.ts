import type { PrismaClient } from "@exora/db";
import { TOPICS } from "@exora/shared";
import type { QueuePort } from "./queue/types";

/**
 * Outbox relay (ARCHITECTURE.md §5). Claims unpublished rows with FOR UPDATE SKIP LOCKED, so any
 * number of relays can run at once and each row is claimed by exactly one. A row is marked published
 * in the same transaction that enqueued it; if the process dies first the row is claimed again, and the
 * job id (`outbox-<id>`) makes the second enqueue a no-op.
 */
export async function relayOutbox(prisma: PrismaClient, queue: QueuePort, batch = 50): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: bigint; org_id: string; topic: string; aggregate_id: string; payload: Record<string, unknown> }[]>`
      SELECT id, org_id, topic, aggregate_id, payload FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT ${batch} FOR UPDATE SKIP LOCKED`;
    for (const r of rows) {
      const jobId = `outbox-${r.id}`;
      if (r.topic === TOPICS.deliveryQueued) await queue.add({ queue: "notify", name: "send-delivery", data: { deliveryId: r.aggregate_id }, jobId });
      // System fields come last so a payload can never overwrite who the event belongs to.
      else await queue.add({ queue: "events", name: r.topic, data: { ...r.payload, aggregateId: r.aggregate_id, orgId: r.org_id, eventId: jobId }, jobId });
    }
    if (rows.length) await tx.$executeRaw`UPDATE outbox SET published_at = now() WHERE id = ANY(${rows.map((r) => r.id)}::bigint[])`;
    return rows.length;
  }, { timeout: 15_000 });
}
