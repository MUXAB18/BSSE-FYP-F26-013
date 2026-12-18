import type { Lot, LotStage, Order, OrderStatus } from "../types";

/** docs/DATA_MODEL.md §4 */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  draft: ["confirmed", "cancelled"],
  confirmed: ["in_production", "on_hold", "cancelled"],
  in_production: ["ready_to_ship", "on_hold"],
  ready_to_ship: ["shipped"],
  shipped: ["closed"],
  closed: [],
  on_hold: ["in_production"],
  cancelled: [],
};
export const canTransition = (from: OrderStatus, to: OrderStatus) =>
  ORDER_TRANSITIONS[from].includes(to);

export const ACTIVE: OrderStatus[] = ["confirmed", "in_production", "ready_to_ship", "on_hold"];
export const isActive = (o: Order) => ACTIVE.includes(o.status);

/** Lot sizes always add up to the line quantity; the last lot takes the remainder. */
export function splitIntoLots(quantity: number, lotSize: number): number[] {
  if (!Number.isInteger(quantity) || !Number.isInteger(lotSize) || quantity < 1 || lotSize < 1) return [];
  const full = Math.floor(quantity / lotSize);
  const rest = quantity % lotSize;
  return [...Array<number>(full).fill(lotSize), ...(rest ? [rest] : [])];
}

export const remaining = (s: LotStage) => Math.max(0, s.qtyIn - s.qtyDone - s.qtyRejected);

/** Index of the first stage that is not finished, or -1 when the lot is complete. */
export const currentStageIndex = (lot: Lot) => lot.stages.findIndex((s) => s.status !== "done");

/**
 * Records progress on one lot-stage. Returns a new lot, or an error message.
 * Invariant: done + rejected <= in. Good pieces flow into the next stage when a stage completes.
 */
export function applyProgress(
  lot: Lot, code: string, done: number, rejected: number,
): { lot: Lot; completed: boolean } | { error: string } {
  const i = lot.stages.findIndex((s) => s.code === code);
  if (i < 0) return { error: "Unknown stage." };
  if (![done, rejected].every((n) => Number.isInteger(n) && n >= 0)) return { error: "Enter whole numbers, zero or more." };
  if (done + rejected === 0) return { error: "Enter at least one piece." };
  if (i !== currentStageIndex(lot)) return { error: "This lot is not at this stage." };
  const s = lot.stages[i];
  if (done + rejected > remaining(s)) return { error: `Only ${remaining(s)} pieces are left at this stage.` };
  const qtyDone = s.qtyDone + done;
  const qtyRejected = s.qtyRejected + rejected;
  const completed = qtyDone + qtyRejected === s.qtyIn;
  const stages = lot.stages.map((x, j): LotStage => {
    if (j === i) return { ...x, qtyDone, qtyRejected, status: completed ? "done" : "in_progress" };
    if (completed && j > i) return { ...x, qtyIn: qtyDone, ...(qtyDone === 0 ? { status: "done" as const } : {}) };
    return x;
  });
  return { lot: { ...lot, stages }, completed };
}

/** Share of all planned stage work that is finished, 0–100. */
export function producedPct(o: Order): number {
  let done = 0, total = 0;
  for (const lot of o.lots)
    for (const s of lot.stages) {
      total += lot.quantity;
      done += s.status === "done" ? lot.quantity
        : s.qtyIn ? lot.quantity * ((s.qtyDone + s.qtyRejected) / s.qtyIn) : 0;
    }
  return total ? Math.floor((done / total) * 100) : 0;
}

export const allLotsDone = (o: Order) =>
  o.lots.length > 0 && o.lots.every((l) => currentStageIndex(l) === -1);
