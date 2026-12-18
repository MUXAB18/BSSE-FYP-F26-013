import { addDays, diffDays } from "../format";
import type { Milestone, MilestoneStatus, Order } from "../types";

export const received = (m: Milestone) => m.receipts.reduce((t, r) => t + r.amountMinor, 0);
export const outstanding = (m: Milestone) => Math.max(0, m.amountMinor - received(m));
export const orderTotal = (o: Order) => o.milestones.reduce((t, m) => t + m.amountMinor, 0);

export function milestoneStatus(m: Milestone, today: string): MilestoneStatus {
  if (outstanding(m) === 0) return "paid";
  if (m.dueDate && m.dueDate < today) return "overdue";
  if (received(m) > 0) return "partially_paid";
  if (m.dueDate && diffDays(today, m.dueDate) <= 7) return "due";
  return "pending";
}

export function paidPct(o: Order): number {
  const total = orderTotal(o);
  return total ? Math.floor((o.milestones.reduce((t, m) => t + received(m), 0) / total) * 100) : 0;
}

/** Money that had to arrive before the goods leave and has not. */
export const unpaidBeforeShipment = (o: Order) =>
  o.milestones.filter((m) => m.beforeShipment).reduce((t, m) => t + outstanding(m), 0);

type Term = { label: string; pct: number; when: "confirm" | "ship" | "after"; days?: number };
export const PAYMENT_TERMS: Record<string, Term[]> = {
  "TT 30/70": [{ label: "Advance 30%", pct: 30, when: "confirm" }, { label: "Balance 70%", pct: 70, when: "ship" }],
  "TT 50/50": [{ label: "Advance 50%", pct: 50, when: "confirm" }, { label: "Balance 50%", pct: 50, when: "ship" }],
  "100% advance": [{ label: "Advance 100%", pct: 100, when: "confirm" }],
  "LC at sight": [{ label: "LC at sight", pct: 100, when: "after", days: 10 }],
  "LC 60 days": [{ label: "LC 60 days", pct: 100, when: "after", days: 60 }],
};

/** Milestone amounts always sum to the order total. */
export function buildMilestones(terms: string, totalMinor: number, confirmDate: string, shipDate: string, id: string): Milestone[] {
  const parts = PAYMENT_TERMS[terms] ?? PAYMENT_TERMS["TT 30/70"];
  let left = totalMinor;
  return parts.map((p, i) => {
    const amountMinor = i === parts.length - 1 ? left : Math.round((totalMinor * p.pct) / 100);
    left -= amountMinor;
    return {
      id: `${id}-m${i + 1}`, label: p.label, amountMinor, beforeShipment: p.when !== "after",
      dueDate: p.when === "confirm" ? addDays(confirmDate, 7) : p.when === "ship" ? shipDate : addDays(shipDate, p.days ?? 0),
      receipts: [],
    };
  });
}
