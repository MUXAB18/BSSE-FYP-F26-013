import type { Order, OrderStatus, Risk } from "../types";
import { stageName } from "../demo/catalog";
import { isActive, producedPct } from "./orders";

export const STATUS_LABEL: Record<OrderStatus, string> = { draft: "Draft", confirmed: "Confirmed", in_production: "In production", ready_to_ship: "Ready to ship", on_hold: "On hold", shipped: "Shipped", closed: "Closed", cancelled: "Cancelled" };

/** An order a customer can be told about: not a draft and not cancelled. */
export const reportable = (o: Order) => o.status !== "draft" && o.status !== "cancelled";

export interface LotPosition { lotNo: number; quantity: number; /** The first stage with pieces still to pass, or null once every stage is done. */ stage: string | null; madePct: number }

/** Where each lot of an order is now. */
export function lotPositions(o: Order): LotPosition[] {
  return o.lots.map((l) => {
    const cur = l.stages.find((s) => s.qtyDone + s.qtyRejected < l.quantity);
    return { lotNo: l.lotNo, quantity: l.quantity, stage: cur ? stageName(cur.code) : null, madePct: producedPct({ ...o, lots: [l] }) };
  });
}

/** One short phrase for where an order is: "Stitching", "Stitching and Packing", "Ready to ship", "Shipped". */
export function whereNow(o: Order): string {
  if (o.status !== "in_production") return o.status === "confirmed" && producedPct(o) > 0 ? "Production started" : STATUS_LABEL[o.status];
  const names = [...new Set(lotPositions(o).map((p) => p.stage).filter((s): s is string => !!s))];
  if (!names.length) return "All lots finished";
  return names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(" and ");
}

/** The date a customer is told the order ships: the promise if there is one, otherwise the date they asked for. */
export const shipDate = (o: Order) => o.promisedShipDate ?? o.requestedShipDate;

export interface OrderSummary { open: number; late: number; atRisk: number; /** Share of the open orders' pieces that is made, 0 to 100. */ madePct: number; pieces: number; made: number; /** The earliest ship date among open orders. */ next: { date: string; order: Order } | null }

/** How a set of orders (all of one customer's, say) is going. `risk` answers the delivery promise for an order id. */
export function summarise(orders: Order[], risk: (id: string) => Risk | undefined): OrderSummary {
  const open = orders.filter((o) => reportable(o) && isActive(o));
  const pieces = open.reduce((t, o) => t + o.quantity, 0);
  const made = Math.round(open.reduce((t, o) => t + (producedPct(o) / 100) * o.quantity, 0));
  const next = open.map((o) => ({ date: shipDate(o), order: o })).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
  return { open: open.length, late: open.filter((o) => risk(o.id) === "late").length, atRisk: open.filter((o) => risk(o.id) === "at_risk").length, madePct: pieces ? Math.round((made / pieces) * 100) : 0, pieces, made, next };
}

/** Orders that need a look first, then the rest of the open ones, then what has already shipped. */
export function reportOrder(orders: Order[], risk: (id: string) => Risk | undefined): Order[] {
  const rank = (o: Order) => (isActive(o) ? (risk(o.id) === "late" ? 0 : risk(o.id) === "at_risk" ? 1 : 2) : 3);
  return orders.filter(reportable).sort((a, b) => rank(a) - rank(b) || shipDate(a).localeCompare(shipDate(b)));
}
