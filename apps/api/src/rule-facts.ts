import { type PrismaClient, tenantClient } from "@exora/db";
import type { RuleSetName } from "@exora/shared";
import { rules } from "@exora/domain";
import { InvoicesService } from "./invoices.service";

const DAY = 86_400_000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const daysBetween = (fromIso: string, to: Date) => Math.floor((Date.parse(fromIso) - Date.parse(day(to))) / DAY);
const sinceStart = (d: Date | null, now: Date) => (d ? Math.max(0, Math.floor((now.getTime() - d.getTime()) / DAY)) : null);

/**
 * Gathers the facts a rule reads (packages/domain/src/rules/facts.ts is the contract) from the real records. Plain reads of stored columns and
 * simple counts and sums; invoice amounts and statuses come from the invoice service, so no money rule is written twice.
 * Returns null when the record does not exist in this company.
 */
export class RuleFacts {
  constructor(private readonly prisma: PrismaClient, private readonly invoices: InvoicesService) {}

  entityType(set: RuleSetName) { return rules.RULE_SET_ENTITY[set].entityType; }

  async build(orgId: string, set: RuleSetName, entityId: string, now: Date): Promise<Record<string, unknown> | null> {
    return set === "production_stage" ? this.stage(orgId, entityId, now) : this.order(orgId, entityId, now);
  }

  private orderBase(o: { id: string; code: string; status: string; promisedShipDate: Date | null; requestedShipDate: Date | null; totalAmountMinor: bigint; currency: string }, now: Date) {
    return {
      id: o.id, code: o.code, status: o.status, shipped: o.status === "shipped" || o.status === "closed",
      promisedShipDate: o.promisedShipDate ? day(o.promisedShipDate) : null, requestedShipDate: o.requestedShipDate ? day(o.requestedShipDate) : null,
      daysToShip: o.promisedShipDate ? daysBetween(day(o.promisedShipDate), now) : null, totalAmountMinor: Number(o.totalAmountMinor), currency: o.currency,
    };
  }
  private customer(c: { id: string; name: string; invoiceMode: string; reportMode: string }) { return { id: c.id, name: c.name, invoiceMode: c.invoiceMode, reportMode: c.reportMode }; }

  private async stage(orgId: string, id: string, now: Date) {
    const ls = await tenantClient(this.prisma, orgId).lotStage.findFirst({
      where: { id }, include: { orderStage: true, lot: { include: { orderLine: { include: { order: { include: { customer: true } } } } } } },
    } as never) as unknown as null | {
      id: string; status: string; qtyIn: number; qtyDone: number; qtyRejected: number; qtyRework: number; startedAt: Date | null; completedAt: Date | null; vendorId: string | null;
      orderStage: { code: string; nameEn: string }; lot: { id: string; lotNo: number; quantity: number; status: string; orderLine: { order: Parameters<RuleFacts["orderBase"]>[0] & { customer: Parameters<RuleFacts["customer"]>[0] } } };
    };
    if (!ls) return null;
    const order = ls.lot.orderLine.order;
    return {
      now: now.toISOString(),
      stage: { id: ls.id, code: ls.orderStage.code, name: ls.orderStage.nameEn, status: ls.status, qtyIn: ls.qtyIn, qtyDone: ls.qtyDone, qtyRejected: ls.qtyRejected, qtyRework: ls.qtyRework,
        startedAt: ls.startedAt?.toISOString() ?? null, completedAt: ls.completedAt?.toISOString() ?? null, daysSinceStart: sinceStart(ls.startedAt, now), hasVendor: !!ls.vendorId },
      lot: { id: ls.lot.id, lotNo: ls.lot.lotNo, quantity: ls.lot.quantity, status: ls.lot.status },
      order: this.orderBase(order, now), customer: this.customer(order.customer),
    };
  }

  private async order(orgId: string, id: string, now: Date) {
    const db = tenantClient(this.prisma, orgId);
    const o = await db.order.findFirst({ where: { id }, include: { customer: true } } as never) as unknown as null | (Parameters<RuleFacts["orderBase"]>[0] & { customer: Parameters<RuleFacts["customer"]>[0] });
    if (!o) return null;
    const stages = await db.lotStage.findMany({ where: { lot: { orderLine: { orderId: id } } }, include: { orderStage: true }, orderBy: [{ id: "asc" }], take: 200 } as never) as unknown as
      { id: string; status: string; qtyDone: number; qtyRejected: number; qtyRework: number; startedAt: Date | null; orderStage: { code: string; nameEn: string } }[];
    const { items: invs } = await this.invoices.list(orgId, { orderId: id, limit: 200 } as never);
    const invoicedMinor = invs.reduce((s, i) => s + i.amountMinor, 0), paid = invs.reduce((s, i) => s + i.paidMinor, 0);
    const stageIds = stages.map((s) => s.id);
    const events = stageIds.length ? await db.progressEvent.findMany({ where: { lotStageId: { in: stageIds } }, select: { id: true }, take: 5000 } as never) as unknown as { id: string }[] : [];
    const counts = { verified: 0, pending: 0, changes: 0, rejected: 0 };
    const reqs = await db.approvalRequest.findMany({
      where: { kind: "evidence_verification", OR: [{ entityType: "lot_stage", entityId: { in: stageIds } }, { entityType: "progress_event", entityId: { in: events.map((e) => e.id) } }] }, select: { status: true }, take: 5000,
    } as never) as unknown as { status: string }[];
    for (const r of reqs) { if (r.status === "approved") counts.verified++; else if (r.status === "pending") counts.pending++; else if (r.status === "changes_requested") counts.changes++; else if (r.status === "rejected") counts.rejected++; }
    const total = Number(o.totalAmountMinor);
    return {
      now: now.toISOString(),
      order: { ...this.orderBase(o, now), invoiceCount: invs.length, invoicedMinor, uninvoicedMinor: Math.max(0, total - invoicedMinor), paidMinor: paid },
      customer: this.customer(o.customer),
      stages: stages.map((s) => ({ code: s.orderStage.code, name: s.orderStage.nameEn, status: s.status, qtyDone: s.qtyDone, qtyRejected: s.qtyRejected, qtyRework: s.qtyRework, daysSinceStart: sinceStart(s.startedAt, now) })),
      invoices: invs.map((i) => ({ number: i.number, label: i.label, amountMinor: i.amountMinor, paidMinor: i.paidMinor, owedMinor: i.owedMinor, status: i.status, dueDate: i.dueDate, daysLate: i.daysLate })),
      evidence: { verifiedCount: counts.verified, pendingCount: counts.pending, changesRequestedCount: counts.changes, rejectedCount: counts.rejected },
    };
  }

  /** Records a sweep should look at, a bounded slice per run. */
  async candidates(orgId: string, set: RuleSetName, take = 500): Promise<string[]> {
    const db = tenantClient(this.prisma, orgId);
    const rows = set === "production_stage"
      ? await db.lotStage.findMany({ where: { status: { in: ["pending", "in_progress"] }, lot: { status: { in: ["planned", "in_progress"] } } }, select: { id: true }, orderBy: { id: "asc" }, take } as never)
      : await db.order.findMany({ where: { status: { notIn: ["draft", "cancelled", "closed"] } }, select: { id: true }, orderBy: { id: "asc" }, take } as never);
    return (rows as unknown as { id: string }[]).map((r) => r.id);
  }
}
