import { parseKey, type PrismaClient } from "@exora/db";
import { TOPICS } from "@exora/shared";
import { runAutomationsForEvent } from "./automation";
import { checkConnection, exchangeConnection, revokeConnection, sendTestEmail } from "./connection-jobs";
import type { Connectors } from "./connectors/types";
import type { Providers } from "./providers/types";
import type { QueuePort } from "./queue/types";
import { markDelivered, sendDelivery, type WorkerConfig } from "./send-delivery";

/** Registers every job handler. The queue, providers and config are passed in, so tests can swap them. */
export function registerHandlers(prisma: PrismaClient, queue: QueuePort, providers: Providers, cfg: WorkerConfig, connectors?: Connectors) {
  queue.process("notify", async (job) => {
    if (job.name === "send-delivery") await sendDelivery(prisma, providers, cfg, job);
    else if (job.name === "delivery-receipt") await markDelivered(prisma, job);
  });
  // Events from the outbox. Without connectors (the older tests) they are only logged.
  queue.process("events", async (job) => {
    if (!connectors) { console.log(`event ${job.name}`, job.data.aggregateId); return; }
    const key = parseKey(cfg.encryptionKey);
    const orgId = String(job.data.orgId ?? ""), id = String(job.data.aggregateId ?? "");
    if (job.name === TOPICS.connectionCheck) { await checkConnection(prisma, connectors, key, orgId, id); return; }
    if (job.name === TOPICS.connectionTestEmail) { await sendTestEmail(prisma, connectors, key, orgId, id, String(job.data.to ?? ""), Number(job.data.at ?? Date.now())); return; }
    if (job.name === TOPICS.connectionExchange) { await exchangeConnection(prisma, connectors, key, orgId, id); return; }
    if (job.name === TOPICS.connectionRevoke) { await revokeConnection(connectors, key, { connectionId: id, provider: String(job.data.provider ?? ""), secretEnc: String(job.data.secretEnc ?? "") }); return; }
    const { orgId: _o, aggregateId, eventId, ...payload } = job.data;
    await runAutomationsForEvent({ prisma, connectors, key, trackingBaseUrl: cfg.trackingBaseUrl }, { orgId, topic: job.name, eventId: String(eventId), aggregateId: String(aggregateId), payload }, job.attempt >= job.maxAttempts);
  });
}
