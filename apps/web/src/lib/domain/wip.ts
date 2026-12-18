import type { AppData, Assignee, Order } from "../types";
import { assigneeKey } from "./dpe";
import { currentStageIndex, remaining } from "./orders";

export interface StageLoad {
  code: string;
  inHouse: number;
  vendor: number;
  total: number;
  lots: number;
  /** Working days the slowest assignee needs to clear its queue at full capacity. */
  daysToClear: number;
  by: { assignee: Assignee; qty: number; days: number }[];
}

/** Work in progress: pieces waiting at each lot's current stage (F-DSH-03). Most blocked first. */
export function stageLoads(orders: Order[], ctx: Pick<AppData, "vendors" | "sections">): StageLoad[] {
  const map = new Map<string, StageLoad>();
  for (const o of orders) {
    if (o.status !== "in_production" && o.status !== "confirmed") continue;
    for (const lot of o.lots) {
      const s = lot.stages[currentStageIndex(lot)];
      if (!s) continue;
      const qty = remaining(s);
      const row = map.get(s.code) ?? { code: s.code, inHouse: 0, vendor: 0, total: 0, lots: 0, daysToClear: 0, by: [] };
      row.total += qty;
      row.lots += 1;
      if (s.assignee.type === "vendor") row.vendor += qty; else row.inHouse += qty;
      const who = row.by.find((b) => assigneeKey(b.assignee) === assigneeKey(s.assignee));
      if (who) who.qty += qty; else row.by.push({ assignee: s.assignee, qty, days: 0 });
      map.set(s.code, row);
    }
  }
  for (const row of map.values()) {
    for (const b of row.by) {
      const v = b.assignee.type === "vendor" ? ctx.vendors.find((x) => x.id === b.assignee.id) : undefined;
      const cap = v ? v.capacityPerDay * v.rateRatio : ctx.sections.find((x) => x.id === b.assignee.id)?.capacityPerDay ?? 1;
      b.days = b.qty / cap;
    }
    row.by.sort((a, b) => b.days - a.days);
    row.daysToClear = row.by[0].days;
  }
  return [...map.values()].sort((a, b) => b.daysToClear - a.daysToClear);
}
