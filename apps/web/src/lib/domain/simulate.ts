import type { Order } from "../types";
import { currentStageIndex, remaining } from "./orders";

/** F-ADM-04: one believable piece of factory progress. Pieces finished so far today pick the lot, so the same state gives the same step. */
export function nextStep(orders: Order[], piecesToday: number) {
  const seed = Math.floor(piecesToday / 20);
  const spots = orders.filter((o) => o.status === "in_production").flatMap((o) => o.lots.flatMap((lot) => {
    const s = lot.stages[currentStageIndex(lot)];
    return s && remaining(s) > 0 ? [{ o, lot, s }] : [];
  }));
  if (!spots.length) return null;
  const { o, lot, s } = spots[(seed * 31 + 7) % spots.length];
  const left = remaining(s);
  const done = Math.min(left, 40 + (seed % 5) * 20);
  return { orderId: o.id, code: o.code, lotId: lot.id, lotNo: lot.lotNo, stage: s.code, done, assignee: s.assignee };
}
