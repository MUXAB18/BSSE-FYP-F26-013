import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { type PrismaClient, tenantClient } from "@exora/db";
import { agingBucket, invoiceStatus, owedMinor, paidMinor, type InvoiceDto, type InvoiceFacts, type Role } from "@exora/shared";
import type { z } from "zod";
import type { createInvoiceBody, invoiceListQuery, recordReceiptBody } from "@exora/shared";
import { audit } from "./audit";
import type { AuthContext } from "./auth.guard";
import { PRISMA } from "./tokens";

type Actor = AuthContext & { orgId: string; role: Role };
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
const day = (d: Date) => d.toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Invoices are one payment of an order (F-PAY-01). Money moves only inside a transaction that locks the invoice row,
 * so two payments arriving together cannot add up to more than the invoice. Receipts are never deleted: a payment taken
 * back is voided and stays on the record. Exora sends nothing itself; "send" only notes that the invoice was prepared.
 */
@Injectable()
export class InvoicesService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }
  /** A transaction that tells Postgres which organisation this is, so row-level security applies inside it. */
  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); });
  }
  today() { return day(new Date()); }

  private include = { order: { include: { customer: true } }, receipts: { orderBy: { createdAt: "asc" as const } }, sends: { orderBy: { sentAt: "asc" as const } } };

  private facts(i: { amountMinor: bigint; dueDate: Date | null; receipts: { amountMinor: bigint; voidedAt: Date | null }[]; sends: { reminder: boolean; sentAt: Date }[] }): InvoiceFacts {
    return {
      amountMinor: Number(i.amountMinor), dueDate: i.dueDate ? day(i.dueDate) : null,
      sentAt: i.sends.find((s) => !s.reminder)?.sentAt.toISOString() ?? null,
      reminders: i.sends.filter((s) => s.reminder).map((s) => s.sentAt.toISOString()),
      receipts: i.receipts.filter((r) => !r.voidedAt).map((r) => ({ amountMinor: Number(r.amountMinor) })),
    };
  }

  private dto(i: Awaited<ReturnType<InvoicesService["load"]>> & object): InvoiceDto {
    const f = this.facts(i), st = invoiceStatus(f, this.today());
    return {
      id: i.id, number: `INV-${i.order.code.replace(/^EX-/, "")}-${pad(i.seq)}`, orderId: i.orderId, orderCode: i.order.code,
      customerId: i.order.customerId, customerName: i.order.customer.name, label: i.label, currency: i.currency,
      amountMinor: f.amountMinor, paidMinor: paidMinor(f), owedMinor: owedMinor(f), issuedOn: day(i.issuedOn), dueDate: f.dueDate,
      beforeShipment: i.beforeShipment, sentAt: f.sentAt ?? null, reminders: f.reminders ?? [], status: st.status, daysLate: st.days,
      receipts: i.receipts.map((r) => ({ id: r.id, amountMinor: Number(r.amountMinor), receivedAt: day(r.receivedAt), method: r.method, reference: r.reference, voided: !!r.voidedAt })),
    };
  }

  private load(db: Pick<Tx, "invoice">, orgId: string, id: string) {
    return db.invoice.findFirst({ where: { id, orgId }, include: this.include });
  }

  async list(orgId: string, q: z.infer<typeof invoiceListQuery>) {
    const rows = await this.db(orgId).invoice.findMany({
      where: { ...(q.customerId ? { order: { customerId: q.customerId } } : {}), ...(q.orderId ? { orderId: q.orderId } : {}) },
      include: this.include, orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }], take: 500,
    } as never) as unknown as NonNullable<Awaited<ReturnType<InvoicesService["load"]>>>[];
    const items = rows.map((r) => this.dto(r)).filter((d) => !q.status || d.status === q.status).slice(0, q.limit);
    return { items };
  }

  async get(orgId: string, id: string) {
    const i = await this.load(this.db(orgId) as never, orgId, id);
    if (!i) throw new NotFoundException("Invoice not found");
    return this.dto(i);
  }

  /** The invoice an earlier call with the same idempotency key made, if any. Callers hold the row lock the work needs, so two calls with one key cannot both pass. */
  private async priorByKey(tx: Tx, orgId: string, action: string, key: string) {
    return tx.auditLog.findFirst({ where: { orgId, action, entity: "invoice", meta: { path: ["idempotencyKey"], equals: key } }, select: { entityId: true } });
  }

  /** `opts.idempotencyKey` is optional: automation passes its per-step key so a retried step returns the first invoice instead of a second one. */
  async create(a: Actor, b: z.infer<typeof createInvoiceBody>, opts: { idempotencyKey?: string } = {}) {
    return this.tx(a.orgId, async (tx) => {
      // Lock the order so two invoices created together get different numbers.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM orders WHERE id = ${b.orderId}::uuid AND org_id = ${a.orgId}::uuid FOR UPDATE`;
      if (!locked.length) throw new NotFoundException("Order not found");
      if (opts.idempotencyKey) { const prior = await this.priorByKey(tx, a.orgId, "invoice.created", opts.idempotencyKey); if (prior) return this.dto((await this.load(tx, a.orgId, prior.entityId))!); }
      const order = await tx.order.findFirstOrThrow({ where: { id: b.orderId, orgId: a.orgId } });
      const existing = await tx.invoice.findMany({ where: { orderId: order.id, orgId: a.orgId }, select: { seq: true, amountMinor: true } });
      const planned = existing.reduce((t, x) => t + x.amountMinor, 0n) + BigInt(b.amountMinor);
      if (order.totalAmountMinor > 0n && planned > order.totalAmountMinor) throw new UnprocessableEntityException("The invoices of this order would add up to more than the order value");
      const seq = existing.reduce((m, x) => Math.max(m, x.seq), 0) + 1;
      const row = await tx.invoice.create({ data: { orgId: a.orgId, orderId: order.id, seq, label: b.label, amountMinor: BigInt(b.amountMinor), currency: order.currency, dueDate: b.dueDate ? new Date(`${b.dueDate}T00:00:00Z`) : null, beforeShipment: b.beforeShipment } });
      await audit(tx, { orgId: a.orgId, actorUserId: a.userId, action: "invoice.created", entity: "invoice", entityId: row.id, meta: { orderId: order.id, seq, ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) } });
      return this.dto((await this.load(tx, a.orgId, row.id))!);
    });
  }

  /** Notes that the invoice, or a reminder for it, was prepared. A paid invoice needs neither. */
  async send(a: Actor, id: string, reminder: boolean, opts: { idempotencyKey?: string } = {}) {
    return this.tx(a.orgId, async (tx) => {
      if (opts.idempotencyKey) {
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM invoices WHERE id = ${id}::uuid AND org_id = ${a.orgId}::uuid FOR UPDATE`;
        if (!locked.length) throw new NotFoundException("Invoice not found");
        if (await this.priorByKey(tx, a.orgId, reminder ? "invoice.reminder" : "invoice.sent", opts.idempotencyKey)) return this.dto((await this.load(tx, a.orgId, id))!);
      }
      const i = await this.load(tx, a.orgId, id);
      if (!i) throw new NotFoundException("Invoice not found");
      if (owedMinor(this.facts(i)) === 0) throw new ConflictException("This invoice is already paid");
      await tx.invoiceSend.create({ data: { orgId: a.orgId, invoiceId: id, reminder, sentBy: a.userId } });
      await audit(tx, { orgId: a.orgId, actorUserId: a.userId, action: reminder ? "invoice.reminder" : "invoice.sent", entity: "invoice", entityId: id, ...(opts.idempotencyKey ? { meta: { idempotencyKey: opts.idempotencyKey } } : {}) });
      return this.dto((await this.load(tx, a.orgId, id))!);
    });
  }

  /** Same key twice returns the first payment, so a retry after a dropped connection cannot count the money twice. */
  async recordReceipt(a: Actor, id: string, b: z.infer<typeof recordReceiptBody>, key: string) {
    return this.tx(a.orgId, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM invoices WHERE id = ${id}::uuid AND org_id = ${a.orgId}::uuid FOR UPDATE`;
      if (!locked.length) throw new NotFoundException("Invoice not found");
      const again = await tx.invoiceReceipt.findFirst({ where: { orgId: a.orgId, idempotencyKey: key } });
      if (again) {
        if (again.invoiceId !== id) throw new ConflictException("That Idempotency-Key was used for a different invoice");
        return this.dto((await this.load(tx, a.orgId, id))!);
      }
      const i = (await this.load(tx, a.orgId, id))!, owed = owedMinor(this.facts(i));
      if (owed === 0) throw new ConflictException("This invoice is already paid");
      if (b.amountMinor > owed) throw new UnprocessableEntityException(`That is more than the ${owed} still owed`);
      const r = await tx.invoiceReceipt.create({ data: { orgId: a.orgId, invoiceId: id, amountMinor: BigInt(b.amountMinor), receivedAt: new Date(`${b.receivedAt}T00:00:00Z`), method: b.method, reference: b.reference, idempotencyKey: key, recordedBy: a.userId } });
      await audit(tx, { orgId: a.orgId, actorUserId: a.userId, action: "invoice.payment_recorded", entity: "invoice", entityId: id, meta: { receiptId: r.id, amountMinor: b.amountMinor } });
      return this.dto((await this.load(tx, a.orgId, id))!);
    });
  }

  /** "Mark as unpaid": the latest payment is voided with a reason. The row stays, so the history is complete. */
  async reverseLastReceipt(a: Actor, id: string, reason: string) {
    return this.tx(a.orgId, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM invoices WHERE id = ${id}::uuid AND org_id = ${a.orgId}::uuid FOR UPDATE`;
      if (!locked.length) throw new NotFoundException("Invoice not found");
      const last = await tx.invoiceReceipt.findFirst({ where: { orgId: a.orgId, invoiceId: id, voidedAt: null }, orderBy: { createdAt: "desc" } });
      if (!last) throw new ConflictException("There is no payment to take back");
      await tx.invoiceReceipt.update({ where: { id: last.id }, data: { voidedAt: new Date(), voidReason: reason } });
      await audit(tx, { orgId: a.orgId, actorUserId: a.userId, action: "invoice.payment_voided", entity: "invoice", entityId: id, meta: { receiptId: last.id, reason } });
      return this.dto((await this.load(tx, a.orgId, id))!);
    });
  }

  /** Per currency: what is owed, what is late, and how late (never added across currencies). */
  async overview(orgId: string) {
    const { items } = await this.list(orgId, { limit: 200 });
    const today = this.today(), by = new Map<string, { currency: string; openCount: number; outstandingMinor: number; overdueCount: number; overdueMinor: number; agingMinor: [number, number, number, number] }>();
    for (const d of items) {
      if (d.status === "paid") continue;
      const o = by.get(d.currency) ?? { currency: d.currency, openCount: 0, outstandingMinor: 0, overdueCount: 0, overdueMinor: 0, agingMinor: [0, 0, 0, 0] as [number, number, number, number] };
      o.openCount++; o.outstandingMinor += d.owedMinor; o.agingMinor[agingBucket({ amountMinor: d.amountMinor, dueDate: d.dueDate, receipts: [] }, today)] += d.owedMinor;
      if (d.status === "overdue") { o.overdueCount++; o.overdueMinor += d.owedMinor; }
      by.set(d.currency, o);
    }
    return { today, currencies: [...by.values()] };
  }
}
