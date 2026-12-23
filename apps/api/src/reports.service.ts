import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { addressFor, messageFor } from "@exora/domain";
import { type PrismaClient, tenantClient } from "@exora/db";
import { channelSchema, TOPICS, type Channel } from "@exora/shared";
import { randomUUID } from "node:crypto";
import { audit } from "./audit";
import { CONFIG, PRISMA, type ApiConfig } from "./tokens";

const DEFAULT_CHANNELS: Channel[] = ["email"];

@Injectable()
export class ReportsService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  list(orgId: string, status?: string) {
    return this.db(orgId).report.findMany({ where: status ? { status: status as never } : {}, orderBy: { createdAt: "desc" }, take: 100 });
  }

  /**
   * Approve a report and queue its messages. One transaction writes the status, one delivery per
   * channel and the outbox rows, so a crash cannot leave a report approved with nothing queued.
   * Calling it again returns the same deliveries.
   */
  async approve(orgId: string, userId: string | null, reportId: string, edited?: string) {
    return this.db(orgId).$transaction(async (tx) => {
      const report = await tx.report.findUnique({ where: { id: reportId } });
      if (!report) throw new NotFoundException("Report not found");
      if (report.status === "rejected") throw new ConflictException("This report was rejected");
      if (report.status === "approved") return { report, deliveries: await tx.reportDelivery.findMany({ where: { reportId } }), replay: true };

      const customer = await tx.customer.findUnique({ where: { id: report.customerId } });
      if (!customer) throw new NotFoundException("Customer not found");
      const template = edited ?? report.template;
      const facts = report.facts as Record<string, string>;
      const prefs = await tx.channelPreference.findMany({ where: { customerId: customer.id, enabled: true } });
      const channels = prefs.length ? prefs.map((p) => channelSchema.parse(p.channel)) : DEFAULT_CHANNELS;
      const link = `${this.config.trackingBaseUrl}/${report.trackingToken}`;
      // Vendor names join the check when the vendors module exists; today there are none to leak.
      const built = channels.map((channel) => ({ channel, m: messageFor(channel, template, facts, link, []) }));
      const bad = built.find((b) => "error" in b.m);
      if (edited && bad && "error" in bad.m) throw Object.assign(new UnprocessableEntityException("The edited report is not allowed"), { response: { errors: [bad.m.error] } });

      const won = await tx.report.updateMany({ where: { id: reportId, status: "pending_approval" }, data: { status: "approved", template, approvedBy: userId, approvedAt: new Date() } });
      if (won.count === 0) return { report: (await tx.report.findUnique({ where: { id: reportId } }))!, deliveries: await tx.reportDelivery.findMany({ where: { reportId } }), replay: true };

      const rows = built.map(({ channel, m }) => ({
        id: randomUUID(), reportId, customerId: customer.id, channel, recipient: addressFor(channel, { email: customer.email, phoneE164: customer.phoneE164 }),
        status: "error" in m ? ("failed" as const) : ("queued" as const), text: "error" in m ? "" : m.text, error: "error" in m ? `Held back: ${m.error}` : null,
      }));
      await tx.reportDelivery.createMany({ data: rows as never });
      await audit(tx as never, { orgId, actorUserId: userId, action: "report.approved", entity: "report", entityId: reportId, meta: { channels: channels.length, edited: !!edited } });
      await tx.outbox.createMany({ data: [
        { topic: TOPICS.reportApproved, aggregateId: reportId, payload: { reportId } },
        ...rows.filter((r) => r.status === "queued").map((r) => ({ topic: TOPICS.deliveryQueued, aggregateId: r.id, payload: { deliveryId: r.id, channel: r.channel } })),
      ] as never });
      return { report: (await tx.report.findUnique({ where: { id: reportId } }))!, deliveries: await tx.reportDelivery.findMany({ where: { reportId } }), replay: false };
    });
  }

  async reject(orgId: string, reportId: string, reason: string, userId: string | null = null) {
    const r = await this.db(orgId).report.updateMany({ where: { id: reportId, status: "pending_approval" }, data: { status: "rejected", rejectReason: reason } });
    if (r.count === 0) {
      const existing = await this.db(orgId).report.findUnique({ where: { id: reportId } });
      if (!existing) throw new NotFoundException("Report not found");
      throw new ConflictException(`Report is already ${existing.status}`);
    }
    await audit(this.prisma, { orgId, actorUserId: userId, action: "report.rejected", entity: "report", entityId: reportId, meta: { reason: reason.slice(0, 200) } });
    return this.db(orgId).report.findUnique({ where: { id: reportId } });
  }

  deliveries(orgId: string, status?: string) {
    return this.db(orgId).reportDelivery.findMany({ where: status ? { status: status as never } : {}, orderBy: { createdAt: "desc" }, take: 200 });
  }

  /** Put a failed delivery back in the queue. Only failed ones with an address can be retried. */
  async retry(orgId: string, deliveryId: string, userId: string | null = null) {
    return this.db(orgId).$transaction(async (tx) => {
      const d = await tx.reportDelivery.findUnique({ where: { id: deliveryId } });
      if (!d) throw new NotFoundException("Delivery not found");
      if (d.status !== "failed" || !d.recipient || !d.text) throw new ConflictException("Only a failed delivery with an address and text can be retried");
      const moved = await tx.reportDelivery.updateMany({ where: { id: deliveryId, status: "failed" }, data: { status: "queued", error: null } });
      if (moved.count) await audit(tx as never, { orgId, actorUserId: userId, action: "delivery.retried", entity: "report_delivery", entityId: deliveryId, meta: { channel: d.channel } });
      if (moved.count) await tx.outbox.create({ data: { topic: TOPICS.deliveryQueued, aggregateId: d.id, payload: { deliveryId: d.id, channel: d.channel, retry: d.attempts } } as never });
      return tx.reportDelivery.findUnique({ where: { id: deliveryId } });
    });
  }

  async setChannels(orgId: string, customerId: string, channels: Channel[]) {
    const db = this.db(orgId);
    if (!(await db.customer.findUnique({ where: { id: customerId } }))) throw new NotFoundException("Customer not found");
    await db.$transaction(async (tx) => {
      for (const channel of channelSchema.options) {
        await tx.channelPreference.upsert({ where: { customerId_channel: { customerId, channel } } as never, create: { customerId, channel, enabled: channels.includes(channel) } as never, update: { enabled: channels.includes(channel) } });
      }
    });
    return { customerId, channels };
  }
}
