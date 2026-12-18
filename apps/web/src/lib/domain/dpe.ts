import { addDays, isSunday } from "../format";
import type { AppData, Assignee, Order, ProductTemplate, Risk } from "../types";
import { currentStageIndex, remaining } from "./orders";

/**
 * Delivery Promise Engine v1 (docs/DELIVERY_PROMISE_ENGINE.md §3), deterministic.
 * Lots queue at each stage's assignee and the order finishes with its slowest lot.
 * P85 is P50 plus a fixed buffer until the v2 Monte Carlo exists.
 */
export interface Promise_ {
  p50: string;
  p85: string;
  risk: Risk;
  critical: { stageCode: string; stageName: string; assignee: Assignee; rateRatio: number } | null;
  issueDelayDays: number;
}

const P85_FACTOR = 0.15;

export function classifyRisk(p50: string, p85: string, promised: string, today: string): Risk {
  if (promised < today || promised < p50) return "late";
  return p85 <= promised ? "on_track" : "at_risk";
}

/** Adds working days; Sundays are off. */
export function addWorkingDays(from: string, days: number): string {
  let d = from;
  for (let left = Math.ceil(days); left > 0; ) {
    d = addDays(d, 1);
    if (!isSunday(d)) left--;
  }
  return d;
}

export const assigneeKey = (a: Assignee) => `${a.type}:${a.id}`;

/** How many running orders each assignee is working on now. */
export function activeLoad(orders: Order[]): Map<string, number> {
  const load = new Map<string, number>();
  for (const o of orders) {
    if (o.status !== "in_production") continue;
    const here = new Set<string>();
    for (const lot of o.lots) {
      const s = lot.stages[currentStageIndex(lot)];
      if (s) here.add(assigneeKey(s.assignee));
    }
    for (const k of here) load.set(k, (load.get(k) ?? 0) + 1);
  }
  return load;
}

export function computePromise(
  order: Order, template: ProductTemplate,
  ctx: Pick<AppData, "vendors" | "sections" | "issues"> & { load: Map<string, number>; today: string },
): Promise_ {
  const free = new Map<string, { at: number; from: string | null }>();
  const jobs = new Map<string, { end: number; from: string | null; stage: number; assignee: Assignee; ratio: number }>();

  template.stages.forEach((tpl, si) => {
    for (const lot of order.lots) {
      const s = lot.stages[si];
      if (!s || s.status === "done") continue;
      const vendor = s.assignee.type === "vendor" ? ctx.vendors.find((v) => v.id === s.assignee.id) : undefined;
      const section = s.assignee.type === "section" ? ctx.sections.find((v) => v.id === s.assignee.id) : undefined;
      const ratio = vendor?.rateRatio ?? 1;
      const capacity = vendor?.capacityPerDay ?? section?.capacityPerDay ?? tpl.ratePerDay;
      const share = capacity / Math.max(1, ctx.load.get(assigneeKey(s.assignee)) ?? 1);
      const rate = Math.max(1, Math.min(tpl.ratePerDay, share) * ratio);
      const qty = s.status === "in_progress" ? remaining(s) : s.qtyIn || lot.quantity;

      const prevKey = `${lot.id}/${si - 1}`;
      const prev = jobs.get(prevKey);
      const slotKey = `${si}/${assigneeKey(s.assignee)}`;
      const slot = free.get(slotKey);
      const transfer = vendor && s.status === "pending" ? 1 : 0; // dispatch to the vendor
      const ready = (prev?.end ?? 0) + transfer;
      const queued = slot && slot.at > ready;
      const start = queued ? slot.at : ready;
      const key = `${lot.id}/${si}`;
      const end = start + qty / rate;
      jobs.set(key, { end, from: queued ? slot.from : prev ? prevKey : null, stage: si, assignee: s.assignee, ratio });
      free.set(slotKey, { at: end, from: key });
    }
  });

  let last: string | null = null;
  for (const [k, j] of jobs) if (!last || j.end > jobs.get(last)!.end) last = k;

  // Walk the critical path and blame the stage that takes the most time on it.
  const onPath = new Map<string, { days: number; job: string }>();
  for (let k = last; k; ) {
    const j = jobs.get(k)!;
    const before = j.from ? jobs.get(j.from)!.end : 0;
    const who = `${j.stage}/${assigneeKey(j.assignee)}`;
    onPath.set(who, { days: (onPath.get(who)?.days ?? 0) + (j.end - before), job: k });
    k = j.from;
  }
  const worst = [...onPath.values()].sort((a, b) => b.days - a.days)[0];
  const worstJob = worst && jobs.get(worst.job);

  const issueDelayDays = ctx.issues
    .filter((i) => i.orderId === order.id && i.status === "open")
    .reduce((t, i) => t + i.delayDays, 0);
  const days = (last ? jobs.get(last)!.end : 0) + issueDelayDays + 1; // +1 dispatch day
  const p50 = addWorkingDays(ctx.today, days);
  const p85 = addWorkingDays(ctx.today, days * (1 + P85_FACTOR) + (last ? 1 : 0));

  return {
    p50, p85, issueDelayDays,
    risk: classifyRisk(p50, p85, order.promisedShipDate ?? order.requestedShipDate, ctx.today),
    critical: worstJob
      ? { stageCode: template.stages[worstJob.stage].code, stageName: template.stages[worstJob.stage].name, assignee: worstJob.assignee, rateRatio: worstJob.ratio }
      : null,
  };
}
