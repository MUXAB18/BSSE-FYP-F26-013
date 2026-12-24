import { randomBytes } from "node:crypto";
import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { type PrismaClient, tenantClient } from "@exora/db";
import {
  ORDER_TRANSITIONS, createCustomerBody, createOrderBody, orderStagesFor,
  type CompanyProfileDto, type CustomerOption, type ExporterType, type OrderDetailDto, type OrderStatusValue, type OrderSummaryDto,
} from "@exora/shared";
import type { z } from "zod";
import { PRISMA } from "./tokens";

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type OrderRow = { id: string; code: string; buyerPoNo: string | null; status: OrderStatusValue; currency: string; totalAmountMinor: bigint; requestedShipDate: Date | null; createdAt: Date; customer: { name: string }; lines: { quantity: number }[] };
const summary = (o: OrderRow): OrderSummaryDto => ({
  id: o.id, code: o.code, buyerPoNo: o.buyerPoNo, status: o.status, customerName: o.customer.name, quantity: o.lines.reduce((n, l) => n + l.quantity, 0),
  currency: o.currency, totalAmountMinor: Number(o.totalAmountMinor), requestedShipDate: day(o.requestedShipDate), createdAt: o.createdAt.toISOString(),
});

/** Orders as the exporter's staff see them (F-ORD-01..03). Events come from the database triggers, so creating or moving an order starts workflows by itself. */
@Injectable()
export class OrdersService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }
  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 20_000 });
  }

  /** The company's own setup answers. Organisation is the tenant itself, so it is read by its id. */
  async profile(orgId: string): Promise<CompanyProfileDto> {
    const o = await this.prisma.organisation.findUniqueOrThrow({ where: { id: orgId }, select: { exporterType: true, usualOrderQty: true, largestOrderQty: true, buyerCount: true, workshopCount: true } });
    return { ...o, exporterType: o.exporterType as ExporterType | null };
  }

  async customers(orgId: string): Promise<CustomerOption[]> {
    return (await this.db(orgId).customer.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 })) as CustomerOption[];
  }
  async createCustomer(orgId: string, b: z.infer<typeof createCustomerBody>): Promise<CustomerOption> {
    const db = this.db(orgId);
    if (await db.customer.findFirst({ where: { name: { equals: b.name, mode: "insensitive" } } as never })) throw new ConflictException("A customer with that name already exists");
    const c = await db.customer.create({ data: { name: b.name, email: b.email ?? null } as never });
    return { id: c.id, name: c.name };
  }

  async list(orgId: string): Promise<OrderSummaryDto[]> {
    const rows = await this.db(orgId).order.findMany({ include: { customer: { select: { name: true } }, lines: { select: { quantity: true } } }, orderBy: { createdAt: "desc" }, take: 200 } as never);
    return (rows as never as OrderRow[]).map(summary);
  }

  async create(orgId: string, b: z.infer<typeof createOrderBody>): Promise<OrderDetailDto> {
    const id = await this.tx(orgId, async (tx) => {
      // One order at a time per company, so two people cannot get the same code or enter the same PO twice.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`orders:${orgId}`}))`;
      if (!(await tx.customer.findFirst({ where: { id: b.customerId, orgId }, select: { id: true } }))) throw new UnprocessableEntityException("That customer does not exist in your company");
      const same = await tx.order.findFirst({ where: { orgId, customerId: b.customerId, buyerPoNo: b.buyerPoNo, status: { not: "cancelled" } }, select: { code: true } });
      if (same) throw new ConflictException(`PO ${b.buyerPoNo} is already entered for this customer as ${same.code}`);
      const prefix = `EX-${new Date().getUTCFullYear()}-`;
      const last = await tx.order.findFirst({ where: { orgId, code: { startsWith: prefix } }, orderBy: { code: "desc" }, select: { code: true } });
      const code = `${prefix}${String((Number(last?.code.slice(prefix.length)) || 0) + 1).padStart(4, "0")}`;
      const total = b.lines.reduce((n, l) => n + BigInt(l.quantity) * BigInt(l.unitPriceMinor), 0n);
      const order = await tx.order.create({ data: {
        orgId, customerId: b.customerId, code, buyerPoNo: b.buyerPoNo, incoterm: b.incoterm ?? null, currency: b.currency, totalAmountMinor: total,
        requestedShipDate: b.requestedShipDate ? new Date(b.requestedShipDate) : null, notes: b.notes ?? null,
      } });
      const own = orderStagesFor((await tx.organisation.findUnique({ where: { id: orgId }, select: { exporterType: true } }))?.exporterType);
      for (const l of b.lines) {
        const line = await tx.orderLine.create({ data: { orgId, orderId: order.id, description: l.description, sku: l.sku ?? null, quantity: l.quantity, unitPriceMinor: BigInt(l.unitPriceMinor) } });
        const stages: { id: string; seq: number }[] = [];
        for (const [i, s] of (l.stages ?? own).entries()) {
          stages.push(await tx.orderStage.create({ data: { orgId, orderLineId: line.id, seq: i + 1, code: s.code, nameEn: s.nameEn, nameUr: s.nameUr ?? null, type: s.type } }));
        }
        // F-ORD-03: the lot quantities add up to the line quantity; the last lot takes what is left.
        const lots = Array.from({ length: Math.ceil(l.quantity / l.lotSize) }, (_, i) => ({
          orgId, orderLineId: line.id, lotNo: i + 1, quantity: Math.min(l.lotSize, l.quantity - i * l.lotSize), qrToken: randomBytes(18).toString("base64url"),
        }));
        const made = await tx.lot.createManyAndReturn({ data: lots, select: { id: true, quantity: true } });
        await tx.lotStage.createMany({ data: made.flatMap((lot) => stages.map((s) => ({ orgId, lotId: lot.id, orderStageId: s.id, qtyIn: s.seq === 1 ? lot.quantity : 0 }))) });
      }
      return order.id;
    });
    return this.get(orgId, id);
  }

  async setStatus(orgId: string, id: string, status: OrderStatusValue): Promise<OrderDetailDto> {
    const cur = await this.db(orgId).order.findFirst({ where: { id } as never, select: { status: true } });
    if (!cur) throw new NotFoundException("Order not found");
    const from = cur.status as OrderStatusValue;
    if (!ORDER_TRANSITIONS[from].includes(status)) throw new ConflictException(`An order that is ${from.replaceAll("_", " ")} cannot become ${status.replaceAll("_", " ")}`);
    const moved = await this.db(orgId).order.updateMany({ where: { id, status: from } as never, data: { status } as never });
    if (moved.count !== 1) throw new ConflictException("Someone else changed this order. Reload and try again");
    return this.get(orgId, id);
  }

  async get(orgId: string, id: string): Promise<OrderDetailDto> {
    return this.tx(orgId, async (tx) => {
      const o = await tx.order.findFirst({ where: { id, orgId }, include: {
        customer: { select: { name: true } },
        lines: { orderBy: { createdAt: "asc" }, include: { stages: { orderBy: { seq: "asc" }, include: { lotStages: true } }, lots: { orderBy: { lotNo: "asc" } } } },
      } });
      if (!o) throw new NotFoundException("Order not found");
      const events = await tx.progressEvent.findMany({
        where: { orgId, lotStage: { lot: { orderLine: { orderId: id } } } }, orderBy: { receivedAt: "desc" }, take: 100,
        include: { lotStage: { include: { lot: { select: { lotNo: true } }, orderStage: { select: { nameEn: true } } } } },
      });
      const checks = await tx.approvalRequest.findMany({ where: { orgId, kind: "evidence_verification", entityType: "progress_event", entityId: { in: events.map((e) => e.id) } }, orderBy: { createdAt: "asc" } });
      const byEvent = new Map(checks.map((c) => [c.entityId, c]));
      return {
        ...summary(o as never as OrderRow), incoterm: o.incoterm, notes: o.notes, nextStatuses: ORDER_TRANSITIONS[o.status as OrderStatusValue],
        lines: o.lines.map((l) => ({
          id: l.id, description: l.description, sku: l.sku, quantity: l.quantity, unitPriceMinor: Number(l.unitPriceMinor),
          stages: l.stages.map((s) => ({ name: s.nameEn, lots: s.lotStages.length, lotsDone: s.lotStages.filter((x) => x.status === "done").length, qtyDone: s.lotStages.reduce((n, x) => n + x.qtyDone, 0), qtyRejected: s.lotStages.reduce((n, x) => n + x.qtyRejected, 0) })),
          lots: l.lots.map((x) => ({ id: x.id, lotNo: x.lotNo, quantity: x.quantity, qrToken: x.qrToken, status: x.status })),
        })),
        progress: events.map((e) => {
          const c = byEvent.get(e.id);
          return {
            id: e.id, kind: e.kind, qty: e.qty, occurredAt: e.occurredAt.toISOString(), note: e.note, lotNo: e.lotStage.lot.lotNo, stageName: e.lotStage.orderStage.nameEn,
            photoFileIds: e.photoFileIds, verification: c ? { approvalId: c.id, status: c.status, comment: c.decisionComment } : null,
          };
        }),
      };
    });
  }

  /** A stored photo, only from the caller's own company. */
  async file(orgId: string, id: string) {
    const f = await this.db(orgId).storedFile.findFirst({ where: { id } as never });
    if (!f) throw new NotFoundException("File not found");
    return { id: f.id, mime: f.mime, base64: Buffer.from(f.data).toString("base64") };
  }
}
