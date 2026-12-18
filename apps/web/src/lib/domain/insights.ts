import { templateById } from "../demo/catalog";
import type { AppData, Assignee, Currency, Order } from "../types";
import { orderTotal, received } from "./payments";
import { stageLoads } from "./wip";

const live = (o: Order) => o.status !== "draft" && o.status !== "cancelled";

/** Order value and money received per customer, for one currency. Currencies are never added together. */
export function orderBook(orders: Order[], currency: Currency) {
  const map = new Map<string, { buyerId: string; orders: number; value: number; paid: number }>();
  for (const o of orders) {
    if (!live(o) || o.currency !== currency) continue;
    const r = map.get(o.buyerId) ?? { buyerId: o.buyerId, orders: 0, value: 0, paid: 0 };
    r.orders++; r.value += orderTotal(o); r.paid += o.milestones.reduce((t, m) => t + received(m), 0);
    map.set(o.buyerId, r);
  }
  return [...map.values()].sort((a, b) => b.value - a.value);
}

/** Pieces checked and rejected per stage. Stages with no work yet are left out. */
export function rejectsByStage(orders: Order[]) {
  const map = new Map<string, { code: string; checked: number; rejected: number }>();
  for (const o of orders) if (live(o)) for (const l of o.lots) for (const s of l.stages) {
    const n = s.qtyDone + s.qtyRejected;
    if (!n) continue;
    const r = map.get(s.code) ?? { code: s.code, checked: 0, rejected: 0 };
    r.checked += n; r.rejected += s.qtyRejected;
    map.set(s.code, r);
  }
  return [...map.values()].map((r) => ({ ...r, pct: (r.rejected / r.checked) * 100 })).sort((a, b) => b.pct - a.pct);
}

/** Days of work waiting for each department and vendor, longest first. */
export function queues(data: Pick<AppData, "orders" | "vendors" | "sections">) {
  const map = new Map<string, { assignee: Assignee; qty: number; days: number }>();
  for (const l of stageLoads(data.orders, data)) for (const b of l.by) {
    const k = `${b.assignee.type}:${b.assignee.id}`;
    const r = map.get(k) ?? { assignee: b.assignee, qty: 0, days: 0 };
    map.set(k, { ...r, qty: r.qty + b.qty, days: r.days + b.days });
  }
  return [...map.values()].sort((a, b) => b.days - a.days);
}

/** Pieces ordered per product. */
export function productMix(orders: Order[]) {
  const map = new Map<string, number>();
  for (const o of orders) if (live(o)) { const c = templateById(o.templateId).name; map.set(c, (map.get(c) ?? 0) + o.quantity); }
  return [...map].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty);
}

/** Pieces in lots where work has begun. Each piece counts once, however many stages it has passed. */
export const piecesStarted = (orders: Order[]) =>
  orders.filter(live).flatMap((o) => o.lots).filter((l) => l.stages.some((s) => s.qtyDone + s.qtyRejected > 0)).reduce((t, l) => t + l.quantity, 0);
