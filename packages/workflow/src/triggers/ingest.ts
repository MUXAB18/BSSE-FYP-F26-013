import type { PrismaClient } from "@exora/db";
import { businessEvent, projectPayload } from "./events";
import { errText, noLog, type Log, type Tx } from "./db";

/**
 * Step 1 of the event path: copy new outbox rows into `automation_events`.
 *
 * The outbox row is written in the same transaction as the business change (an API service, the worker, or a database trigger),
 * so it exists if and only if the change committed. This step then
 *   - claims unseen rows with FOR UPDATE SKIP LOCKED (any number of ingesters can run; each row goes to exactly one),
 *   - keeps only topics that are business events, and only their allow-listed fields,
 *   - writes the event with the dedupe key `outbox:<id>` (a second copy of the same fact is dropped by a unique index),
 *   - marks the outbox row ingested, in the same transaction as the copy.
 * A crash anywhere in that transaction leaves the row unseen, and the next run does it again.
 * The older relay (relayOutbox) keeps using `published_at`; the two never interfere because this step uses its own column.
 */
export interface IngestResult { seen: number; ingested: number; skipped: number }
interface Row { id: bigint; org_id: string; topic: string; aggregate_id: string; payload: unknown; created_at: Date }

export async function ingestOutbox(prisma: PrismaClient, o: { batch?: number; log?: Log } = {}): Promise<IngestResult> {
  const log = o.log ?? noLog;
  return prisma.$transaction(async (tx: Tx) => {
    const rows = await tx.$queryRaw<Row[]>`SELECT id, org_id, topic, aggregate_id, payload, created_at FROM outbox WHERE ingested_at IS NULL ORDER BY id LIMIT ${o.batch ?? 100} FOR UPDATE SKIP LOCKED`;
    let ingested = 0, skipped = 0;
    for (const r of rows) {
      const ev = businessEvent(r.topic);
      if (!ev) { skipped++; continue; }
      const payload = projectPayload(r.topic, r.payload);
      const correlation = typeof payload.orderId === "string" ? payload.orderId : typeof payload.reportId === "string" ? payload.reportId : null;
      await tx.$executeRaw`SELECT set_config('app.org_id', ${r.org_id}, true)`;
      // A row that can never be stored (its company was deleted, say) must not block the rows behind it: undo just that insert, log it, move on.
      await tx.$executeRawUnsafe("SAVEPOINT ingest_row");
      try {
        const n = await tx.$executeRaw`INSERT INTO automation_events (id, org_id, event_type, source_entity, source_entity_id, payload, correlation_id, dedupe_key, outbox_id, occurred_at)
          VALUES (gen_random_uuid(), ${r.org_id}::uuid, ${r.topic}, ${ev.entity}, ${r.aggregate_id}, ${JSON.stringify(payload)}::jsonb, ${correlation}, ${`outbox:${r.id}`}, ${r.id}, ${r.created_at})
          ON CONFLICT DO NOTHING`;
        await tx.$executeRawUnsafe("RELEASE SAVEPOINT ingest_row");
        if (n === 1) ingested++;
      } catch (e) {
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT ingest_row");
        skipped++;
        log("error", "outbox row could not be ingested and was skipped", { outboxId: String(r.id), topic: r.topic, error: errText(e) });
      }
    }
    if (rows.length) await tx.$executeRaw`UPDATE outbox SET ingested_at = now() WHERE id = ANY(${rows.map((r) => r.id)}::bigint[])`;
    return { seen: rows.length, ingested, skipped };
  }, { timeout: 30_000 });
}
