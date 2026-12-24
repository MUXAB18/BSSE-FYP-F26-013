import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type PrismaClient, tenantClient } from "@exora/db";
import type { Role } from "@exora/shared";
import type { AuthContext } from "./auth.guard";
import { PRISMA } from "./tokens";

type Actor = AuthContext & { orgId: string; role: Role };
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const ACTIVE = ["confirmed", "in_production", "ready_to_ship"] as const;
/** What a buyer may ever see of an order (docs/TRACEABILITY_PRIVACY.md): these statuses and nothing earlier. */
const BUYER_VISIBLE = ["confirmed", "in_production", "ready_to_ship", "shipped", "closed"] as const;

interface StageRow { status: string; qtyDone: number; lot: { quantity: number } }
/** 0..1 for one stage across its lots: a finished lot-stage counts fully, a running one by pieces done. */
export function stageFraction(rows: StageRow[]): number {
  const total = rows.reduce((t, r) => t + r.lot.quantity, 0);
  if (!total) return 0;
  return rows.reduce((t, r) => t + (r.status === "done" ? r.lot.quantity : Math.min(r.qtyDone, r.lot.quantity)), 0) / total;
}
export const percent = (f: number) => Math.round(f * 100);

/** Read-only views for the exporter and client apps. The client view is an allow-list built field by field (AGENTS.md rule 2). */
@Injectable()
export class MobileViewsService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  private async loadOrders(orgId: string, where: object, take = 100) {
    return this.db(orgId).order.findMany({
      where: where as never, orderBy: [{ promisedShipDate: "asc" }, { createdAt: "desc" }], take,
      include: { customer: true, lines: { include: { stages: { orderBy: { seq: "asc" }, include: { lotStages: { include: { lot: true } } } } } } },
    });
  }
  private overall(o: Awaited<ReturnType<MobileViewsService["loadOrders"]>>[number]) {
    const stages = o.lines.flatMap((l) => l.stages);
    if (!stages.length) return 0;
    return percent(stages.reduce((t, s) => t + stageFraction(s.lotStages as never), 0) / stages.length);
  }
  private async risks(orgId: string, ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const rows = await this.db(orgId).deliveryPrediction.findMany({ where: { orderId: { in: ids }, status: "ok" } as never, orderBy: { predictedAt: "desc" }, distinct: ["orderId"] });
    return new Map(rows.map((r) => [r.orderId, r.risk ?? "no_commitment"]));
  }

  /* ---------- Exporter ---------- */
  async orders(a: Actor, status?: string) {
    const rows = await this.loadOrders(a.orgId, status ? { status } : { status: { not: "draft" } });
    const risk = await this.risks(a.orgId, rows.map((o) => o.id));
    return rows.map((o) => ({
      id: o.id, code: o.code, status: o.status, customerName: o.customer.name, shipBy: day(o.promisedShipDate ?? o.requestedShipDate),
      pieces: o.lines.reduce((t, l) => t + l.quantity, 0), progress: this.overall(o), risk: risk.get(o.id) ?? "no_commitment",
    }));
  }

  async order(a: Actor, id: string) {
    const [o] = await this.loadOrders(a.orgId, { id }, 1);
    if (!o) throw new NotFoundException("Order not found");
    const risk = (await this.risks(a.orgId, [o.id])).get(o.id) ?? "no_commitment";
    const openIssues = await this.db(a.orgId).issue.count({ where: { status: "open", lotStage: { lot: { orderLine: { orderId: o.id } } } } as never });
    return {
      id: o.id, code: o.code, status: o.status, customerName: o.customer.name, buyerPoNo: o.buyerPoNo, shipBy: day(o.promisedShipDate ?? o.requestedShipDate), progress: this.overall(o), risk, openIssues,
      lines: o.lines.map((l) => ({
        id: l.id, description: l.description, sku: l.sku, quantity: l.quantity,
        stages: l.stages.map((s) => ({ code: s.code, nameEn: s.nameEn, nameUr: s.nameUr, percent: percent(stageFraction(s.lotStages as never)), status: stageStatus(s.lotStages.map((x) => x.status)) })),
      })),
    };
  }

  /** F-DSH-01 in small: the four numbers an exporter checks first thing. */
  async dashboard(a: Actor) {
    const rows = await this.loadOrders(a.orgId, { status: { in: [...ACTIVE] } }, 200);
    const risk = await this.risks(a.orgId, rows.map((o) => o.id));
    const count = (r: string) => rows.filter((o) => risk.get(o.id) === r).length;
    const openIssues = await this.db(a.orgId).issue.count({ where: { status: "open" } as never });
    const due = rows.filter((o) => o.promisedShipDate).sort((x, y) => +x.promisedShipDate! - +y.promisedShipDate!).slice(0, 5)
      .map((o) => ({ id: o.id, code: o.code, customerName: o.customer.name, shipBy: day(o.promisedShipDate), progress: this.overall(o), risk: risk.get(o.id) ?? "no_commitment" }));
    return { activeOrders: rows.length, onTrack: count("on_track"), atRisk: count("at_risk"), late: count("late"), openIssues, nextDue: due };
  }

  /* ---------- Client (buyer) ---------- */
  private async customerOf(a: Actor): Promise<string> {
    const m = await this.prisma.membership.findUnique({ where: { orgId_userId: { orgId: a.orgId, userId: a.userId } } });
    if (!m?.customerId) throw new ForbiddenException("This account is not linked to a customer yet");
    return m.customerId;
  }

  async buyerOrders(a: Actor) {
    const customerId = await this.customerOf(a);
    const rows = await this.loadOrders(a.orgId, { customerId, status: { in: [...BUYER_VISIBLE] } });
    return rows.map((o) => ({ id: o.id, code: o.code, buyerPoNo: o.buyerPoNo, status: o.status, shipBy: day(o.promisedShipDate), pieces: o.lines.reduce((t, l) => t + l.quantity, 0), progress: this.overall(o) }));
  }

  async buyerOrder(a: Actor, id: string) {
    const customerId = await this.customerOf(a);
    const [o] = await this.loadOrders(a.orgId, { id, customerId, status: { in: [...BUYER_VISIBLE] } }, 1);
    if (!o) throw new NotFoundException("Order not found");
    // Allow-list: no vendor, section, worker, lot or photo field exists in this object, so none can leak.
    return {
      id: o.id, code: o.code, buyerPoNo: o.buyerPoNo, status: o.status, shipBy: day(o.promisedShipDate), progress: this.overall(o),
      lines: o.lines.map((l) => ({
        description: l.description, sku: l.sku, quantity: l.quantity,
        stages: l.stages.map((s) => ({ nameEn: s.nameEn, nameUr: s.nameUr, percent: percent(stageFraction(s.lotStages as never)), status: stageStatus(s.lotStages.map((x) => x.status)) })),
      })),
    };
  }
}

export function stageStatus(statuses: string[]): "pending" | "in_progress" | "done" {
  if (!statuses.length || statuses.every((s) => s === "pending")) return "pending";
  return statuses.every((s) => s === "done" || s === "skipped") ? "done" : "in_progress";
}
