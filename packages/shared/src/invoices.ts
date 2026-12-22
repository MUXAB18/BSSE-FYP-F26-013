import { z } from "zod";

/**
 * Invoices. An invoice is one payment milestone of an order: the number is derived (INV-<order>-NN) and the
 * status is derived from the dates and payments, never stored. These rules are shared by the API and the web app.
 */
export type InvoiceStatus = "draft" | "sent" | "due_today" | "overdue" | "partially_paid" | "paid";

/** Structural, so a database row and a web demo milestone both fit. Dates are YYYY-MM-DD or ISO date-times. */
export interface InvoiceFacts { amountMinor: number; dueDate: string | null; sentAt?: string | null; reminders?: string[]; receipts: { amountMinor: number }[] }

const day = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
/** Whole days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: string, to: string) => Math.round((day(to) - day(from)) / 86_400_000);

export const paidMinor = (m: InvoiceFacts) => m.receipts.reduce((t, r) => t + r.amountMinor, 0);
export const owedMinor = (m: InvoiceFacts) => Math.max(0, m.amountMinor - paidMinor(m));

/** Late beats everything but paid; a part-payment beats "due today" and "sent". `days` is how late (overdue only). */
export function invoiceStatus(m: InvoiceFacts, today: string): { status: InvoiceStatus; days: number } {
  if (owedMinor(m) === 0) return { status: "paid", days: 0 };
  const late = m.dueDate ? daysBetween(m.dueDate, today) : 0;
  if (m.dueDate && late > 0) return { status: "overdue", days: late };
  if (paidMinor(m) > 0) return { status: "partially_paid", days: 0 };
  if (m.dueDate === today) return { status: "due_today", days: 0 };
  return { status: m.sentAt ? "sent" : "draft", days: 0 };
}

/** A reminder is worth sending when it is late, due today or part-paid, and nothing went out in the last 7 days. */
export function reminderDue(m: InvoiceFacts, today: string): boolean {
  const { status } = invoiceStatus(m, today);
  if (status !== "overdue" && status !== "due_today" && status !== "partially_paid") return false;
  const last = [...(m.reminders ?? []), ...(m.sentAt ? [m.sentAt] : [])].sort().at(-1);
  return !last || daysBetween(last.slice(0, 10), today) >= 7;
}

/** 0 not yet late, 1 for 1–30 days late, 2 for 31–60, 3 for over 60. */
export const agingBucket = (m: InvoiceFacts, today: string): 0 | 1 | 2 | 3 => {
  const d = m.dueDate ? daysBetween(m.dueDate, today) : 0;
  return d <= 0 ? 0 : d <= 30 ? 1 : d <= 60 ? 2 : 3;
};

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-02-10");
export const invoiceStatusSchema = z.enum(["draft", "sent", "due_today", "overdue", "partially_paid", "paid"]);
export const receiptMethodSchema = z.enum(["TT", "LC", "cash", "cheque", "other"]);

/** POST /v1/invoices/{id}/receipts. Also needs an Idempotency-Key header (see API.md). */
export const recordReceiptBody = z.object({
  amountMinor: z.number().int().positive().max(9_000_000_000_000),
  receivedAt: isoDay,
  method: receiptMethodSchema.default("TT"),
  reference: z.string().trim().max(120).default(""),
}).strict();
/** POST /v1/invoices/{id}/send. `reminder` marks it as a reminder instead of the first send. */
export const sendInvoiceBody = z.object({ reminder: z.boolean().default(false) }).strict();
/** POST /v1/invoices/{id}/receipts/reverse. The last payment is voided, never deleted. */
export const reverseReceiptBody = z.object({ reason: z.string().trim().min(1).max(300).default("Marked as unpaid") }).strict();
/** POST /v1/invoices. The currency comes from the order; the number is made from the order code and the next free seq. */
export const createInvoiceBody = z.object({
  orderId: z.string().uuid(),
  label: z.string().trim().min(1).max(80),
  amountMinor: z.number().int().positive().max(9_000_000_000_000),
  dueDate: isoDay.nullable().default(null),
  beforeShipment: z.boolean().default(false),
}).strict();
export const idempotencyKeySchema = z.string().trim().min(8).max(100);
export const invoiceListQuery = z.object({
  status: invoiceStatusSchema.optional(),
  customerId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
}).strict();

export interface ReceiptDto { id: string; amountMinor: number; receivedAt: string; method: string; reference: string; voided: boolean }
export interface InvoiceDto {
  id: string;
  /** INV-2027-0031-02 */
  number: string;
  orderId: string;
  orderCode: string;
  customerId: string;
  customerName: string;
  label: string;
  currency: string;
  amountMinor: number;
  paidMinor: number;
  owedMinor: number;
  issuedOn: string;
  dueDate: string | null;
  beforeShipment: boolean;
  sentAt: string | null;
  reminders: string[];
  status: InvoiceStatus;
  daysLate: number;
  receipts: ReceiptDto[];
}
