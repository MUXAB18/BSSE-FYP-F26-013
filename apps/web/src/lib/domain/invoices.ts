import { diffDays } from "../format";
import type { Milestone, Order } from "../types";
import { outstanding } from "./payments";

/**
 * An invoice is one payment milestone of an order. There is no separate invoice table: the number is derived
 * from the order, and "sent" and "reminders" are recorded on the milestone.
 */
// The status rules are shared with the API so both always agree.
export { agingBucket, invoiceStatus, reminderDue, type InvoiceStatus } from "@exora/shared";

export const invoiceCode = (o: Order, m: Milestone) => `INV-${o.code.replace("EX-", "")}-${String(o.milestones.indexOf(m) + 1).padStart(2, "0")}`;
export const issuedOn = (o: Order) => o.events[0]?.at.slice(0, 10) ?? null;

/** Days from the invoice being issued to the last payment arriving. Null while unpaid. */
export function daysToPay(o: Order, m: Milestone): number | null {
  const last = m.receipts.at(-1), from = issuedOn(o);
  return outstanding(m) === 0 && last && from ? Math.max(0, diffDays(from, last.receivedAt)) : null;
}

/** The e-mail that opens in the person's own mail app. Nothing is sent from Exora. */
export function invoiceMail(o: Order, m: Milestone, to: string, from: string, reminder: boolean, fmt: (minor: number) => string, dueText: string) {
  const code = invoiceCode(o, m);
  const subject = reminder ? `Reminder: invoice ${code} is due` : `Invoice ${code} from ${from}`;
  const body = `${reminder ? "This is a friendly reminder about" : "Please find"} invoice ${code} for order ${o.code} (${o.buyerPoNo}).\n\nAmount due: ${fmt(outstanding(m))}\nDue: ${dueText}\nPayment: bank transfer, quoting ${code}\n\nKind regards,\n${from}`;
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** The words of a payment receipt for the buyer: the order, what has been received and what is still owed. Null until something is paid. */
export function receiptMessage(o: { code: string; buyerPoNo?: string; description: string }, m: { label: string; receipts: { amountMinor: number; receivedAt: string; reference?: string }[] },
  p: { code: string; from: string; contact?: string; owedMinor: number; money: (minor: number) => string; date: (iso: string) => string }): { subject: string; body: string } | null {
  if (!m.receipts.length) return null;
  const total = m.receipts.reduce((n, r) => n + r.amountMinor, 0);
  const lines = m.receipts.map((r) => `- ${p.money(r.amountMinor)} on ${p.date(r.receivedAt)}${r.reference && r.reference !== "Marked as paid" ? `, ref ${r.reference}` : ""}`);
  return {
    subject: `Payment receipt ${p.code}, ${p.from}`,
    body: [
      `Dear ${p.contact || "Customer"},`, "",
      `We confirm that we have received your payment for order ${o.code}${o.buyerPoNo ? ` (your PO ${o.buyerPoNo})` : ""}: ${o.description}.`, "",
      `Invoice: ${p.code} (${m.label})`, "Received:", ...lines,
      `Total received: ${p.money(total)}`,
      p.owedMinor > 0 ? `Still due on this invoice: ${p.money(p.owedMinor)}` : "This invoice is paid in full.", "",
      "Thank you,", p.from,
    ].join("\n"),
  };
}
