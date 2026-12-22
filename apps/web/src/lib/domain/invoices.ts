import { diffDays } from "../format";
import type { Milestone, Order } from "../types";
import { outstanding, received } from "./payments";

/**
 * An invoice is one payment milestone of an order. There is no separate invoice table: the number is derived
 * from the order, and "sent" and "reminders" are recorded on the milestone.
 */
export type InvoiceStatus = "draft" | "sent" | "due_today" | "overdue" | "partially_paid" | "paid";

export const invoiceCode = (o: Order, m: Milestone) => `INV-${o.code.replace("EX-", "")}-${String(o.milestones.indexOf(m) + 1).padStart(2, "0")}`;
export const issuedOn = (o: Order) => o.events[0]?.at.slice(0, 10) ?? null;

/** Late beats everything but paid; a part-payment beats "due today" and "sent". Days is how late (overdue only). */
export function invoiceStatus(m: Milestone, today: string): { status: InvoiceStatus; days: number } {
  if (outstanding(m) === 0) return { status: "paid", days: 0 };
  const late = m.dueDate ? diffDays(m.dueDate, today) : 0;
  if (m.dueDate && late > 0) return { status: "overdue", days: late };
  if (received(m) > 0) return { status: "partially_paid", days: 0 };
  if (m.dueDate === today) return { status: "due_today", days: 0 };
  return { status: m.sentAt ? "sent" : "draft", days: 0 };
}

/** Days from the invoice being issued to the last payment arriving. Null while unpaid. */
export function daysToPay(o: Order, m: Milestone): number | null {
  const last = m.receipts.at(-1), from = issuedOn(o);
  return outstanding(m) === 0 && last && from ? Math.max(0, diffDays(from, last.receivedAt)) : null;
}

/** A reminder is worth sending when it is late or due today and none went out in the last 7 days. */
export function reminderDue(m: Milestone, today: string): boolean {
  const { status } = invoiceStatus(m, today);
  if (status !== "overdue" && status !== "due_today" && status !== "partially_paid") return false;
  const last = [...(m.reminders ?? []), ...(m.sentAt ? [m.sentAt] : [])].sort().at(-1);
  return !last || diffDays(last.slice(0, 10), today) >= 7;
}

/** 0 not yet late, 1 for 1–30 days late, 2 for 31–60, 3 for over 60. */
export const agingBucket = (m: Milestone, today: string): 0 | 1 | 2 | 3 => {
  const d = m.dueDate ? diffDays(m.dueDate, today) : 0;
  return d <= 0 ? 0 : d <= 30 ? 1 : d <= 60 ? 2 : 3;
};

/** The e-mail that opens in the person's own mail app. Nothing is sent from Exora. */
export function invoiceMail(o: Order, m: Milestone, to: string, from: string, reminder: boolean, fmt: (minor: number) => string, dueText: string) {
  const code = invoiceCode(o, m);
  const subject = reminder ? `Reminder: invoice ${code} is due` : `Invoice ${code} from ${from}`;
  const body = `${reminder ? "This is a friendly reminder about" : "Please find"} invoice ${code} for order ${o.code} (${o.buyerPoNo}).\n\nAmount due: ${fmt(outstanding(m))}\nDue: ${dueText}\nPayment: bank transfer, quoting ${code}\n\nKind regards,\n${from}`;
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
