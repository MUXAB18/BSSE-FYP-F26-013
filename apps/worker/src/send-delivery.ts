import { messageFor } from "@exora/domain";
import type { PrismaClient } from "@exora/db";
import { canMoveDelivery, TOPICS, type Channel } from "@exora/shared";
import { randomUUID } from "node:crypto";
import type { Providers } from "./providers/types";
import type { JobContext } from "./queue/types";

export interface WorkerConfig { trackingBaseUrl: string; /** base64, 32 bytes. Needed once connectors are used. */ encryptionKey?: string; }
const NOUN: Record<Channel, string> = { email: "email address", whatsapp: "phone number", sms: "phone number", portal: "portal" };

/**
 * Job `send-delivery`. Idempotent: a delivery that is no longer queued is skipped, the provider call
 * carries the delivery id as its idempotency key, and the status moves only along the allowed transitions.
 * A thrown error means "retry"; after the last attempt the delivery is failed and may fall back to email.
 */
export async function sendDelivery(prisma: PrismaClient, providers: Providers, cfg: WorkerConfig, job: JobContext): Promise<"sent" | "skipped" | "failed" | "retry"> {
  const id = String(job.data.deliveryId);
  const d = await prisma.reportDelivery.findUnique({ where: { id } });
  if (!d || d.status !== "queued") return "skipped";
  if (!d.recipient) { await fail(prisma, cfg, d.id, `No ${NOUN[d.channel]} on file`, d.attempts + 1); return "failed"; }

  try {
    const { id: providerId } = await providers[d.channel].send({ channel: d.channel, to: d.recipient, text: d.text, idempotencyKey: d.id, orgId: d.orgId });
    const r = await prisma.reportDelivery.updateMany({ where: { id, status: "queued" }, data: { status: "sent", attempts: { increment: 1 }, providerMessageId: providerId, sentAt: new Date(), error: null } });
    return r.count ? "sent" : "skipped";
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await prisma.reportDelivery.update({ where: { id }, data: { attempts: { increment: 1 }, error: message } });
    if (job.attempt < job.maxAttempts && !(e as { permanent?: boolean }).permanent) throw e;   // a permanent failure (no account connected) is not retried
    await fail(prisma, cfg, id, message, undefined);
    return "failed";
  }
}

/**
 * The provider says it arrived: a webhook in production, the fake provider's callback here. It carries
 * the provider's own message id. If that id is not stored yet (the receipt beat our write) the job throws and is retried.
 */
export async function markDelivered(prisma: PrismaClient, job: JobContext): Promise<void> {
  const providerMessageId = String(job.data.providerMessageId);
  const d = await prisma.reportDelivery.findFirst({ where: { providerMessageId } });
  if (!d) throw new Error(`No delivery has provider id ${providerMessageId} yet`);
  if (!canMoveDelivery(d.status, "delivered")) return;
  await prisma.$transaction(async (tx) => {
    const r = await tx.reportDelivery.updateMany({ where: { id: d.id, status: d.status }, data: { status: "delivered" } });
    if (r.count) await tx.outbox.create({ data: { orgId: d.orgId, topic: TOPICS.deliveryDelivered, aggregateId: d.id, payload: { channel: d.channel } } });
  });
}

async function fail(prisma: PrismaClient, cfg: WorkerConfig, id: string, error: string, attempts: number | undefined) {
  await prisma.$transaction(async (tx) => {
    const moved = await tx.reportDelivery.updateMany({ where: { id, status: { in: ["queued", "sent"] } }, data: { status: "failed", error, ...(attempts ? { attempts } : {}) } });
    if (!moved.count) return;
    const d = (await tx.reportDelivery.findUnique({ where: { id } }))!;
    await tx.outbox.create({ data: { orgId: d.orgId, topic: TOPICS.deliveryFailed, aggregateId: d.id, payload: { channel: d.channel } } });
    // F-NTF-04: a failed WhatsApp or SMS falls back to email, once (the unique key stops a second one).
    if (d.channel !== "whatsapp" && d.channel !== "sms") return;
    const [report, customer] = await Promise.all([tx.report.findUnique({ where: { id: d.reportId } }), tx.customer.findUnique({ where: { id: d.customerId } })]);
    if (!report || !customer?.email) return;
    const m = messageFor("email", report.template, report.facts as Record<string, string>, `${cfg.trackingBaseUrl}/${report.trackingToken}`, []);
    if ("error" in m) return;
    const has = await tx.reportDelivery.findUnique({ where: { reportId_channel: { reportId: d.reportId, channel: "email" } } });
    if (has) return;
    const email = await tx.reportDelivery.create({ data: { id: randomUUID(), orgId: d.orgId, reportId: d.reportId, customerId: d.customerId, channel: "email", recipient: customer.email, text: m.text, fallbackFor: d.channel } });
    await tx.outbox.create({ data: { orgId: d.orgId, topic: TOPICS.deliveryQueued, aggregateId: email.id, payload: { deliveryId: email.id, channel: "email", fallbackFor: d.channel } } });
  });
}
