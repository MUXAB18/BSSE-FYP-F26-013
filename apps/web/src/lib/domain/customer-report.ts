import { fmtDate, money } from "../format";
import type { Currency, Order, OrderStatus } from "../types";
import { producedPct } from "./orders";
import { milestoneStatus, outstanding, received } from "./payments";

const STATUS: Record<OrderStatus, string> = { draft: "Draft", confirmed: "Confirmed", in_production: "In production", ready_to_ship: "Ready to ship", shipped: "Shipped", closed: "Closed", on_hold: "On hold", cancelled: "Cancelled" };

/**
 * A ready-made update for one customer, from their orders.
 * Buyer projection only (AGENTS rule 2): order, quantity, status, progress, ship date and payments.
 * Vendor names, workers, internal notes and risk scores are never read here.
 * Every number comes from order data; no text is written by a model.
 */
export function buildCustomerReport(a: { company: string; contact?: string; from: string; today: string; orders: Order[] }): { subject: string; body: string } {
  const orders = a.orders.filter((o) => o.status !== "draft" && o.status !== "cancelled");
  const one = orders.length === 1 ? orders[0] : null;
  const subject = one ? `${one.code}: order update, PO ${one.buyerPoNo}` : `Order update for ${a.company}, ${fmtDate(a.today)}`;
  const hello = `Hello ${a.contact?.split(" ")[0] ?? `${a.company} team`},`;
  if (!orders.length) return { subject, body: `${hello}\n\nThere are no open orders to report on right now.\n\nKind regards,\n${a.from}` };
  const blocks = orders.map((o) => {
    const pay = o.milestones.map((m) => {
      const st = milestoneStatus(m, a.today);
      const when = st === "paid" ? `paid${m.receipts.at(-1) ? ` on ${fmtDate(m.receipts.at(-1)!.receivedAt)}` : ""}` : `${received(m) ? `${money(outstanding(m), o.currency)} still` : "not yet"} to pay${m.dueDate ? `, due ${fmtDate(m.dueDate)}` : ""}${st === "overdue" ? " (overdue)" : ""}`;
      return `   - ${m.label}, ${money(m.amountMinor, o.currency)}: ${when}`;
    });
    const made = o.status === "in_production" || o.status === "ready_to_ship" ? `, ${producedPct(o)}% made` : "";
    return [`${o.code} (your PO ${o.buyerPoNo})`, `   ${o.description}, ${o.quantity.toLocaleString("en")} pieces`, `   Status: ${STATUS[o.status]}${made}`, `   Ship date: ${fmtDate(o.promisedShipDate ?? o.requestedShipDate)}`, ...(pay.length ? ["   Payments:", ...pay] : [])].join("\n");
  });
  const owed = new Map<Currency, number>();
  for (const o of orders) for (const m of o.milestones) if (outstanding(m)) owed.set(o.currency, (owed.get(o.currency) ?? 0) + outstanding(m));
  const total = [...owed].map(([c, v]) => money(v, c)).join(" and ");
  const paid = orders.some((o) => o.milestones.some((m) => received(m) > 0));
  return { subject, body: [hello, `Here is the latest on ${one ? "your order" : "your orders"} as of ${fmtDate(a.today)}.`, blocks.join("\n\n"), total ? `Still to pay: ${total}.` : paid ? "All payments are received. Thank you." : "", `Please reply here if anything needs to change.\n\nKind regards,\n${a.from}`].filter(Boolean).join("\n\n") };
}
