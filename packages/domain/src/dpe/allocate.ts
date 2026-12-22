import { type OrderSpec, type World } from "./model";
import { simulate } from "./simulate";

export interface AllocateOptions { now: number; alpha: number; samples?: number; seed?: number; horizon?: number }

/**
 * Choose a workshop for each stage of `order` from the allowed ones, to make the finish day at confidence
 * `alpha` as early as possible given everyone else's work (`others`).
 *
 * This is a greedy sweep, stage by stage, repeated until nothing improves. The full problem is a flexible
 * job shop (NP-hard); the sweep is a fast heuristic, and every candidate is scored by the same Monte Carlo
 * futures (same seed), so the comparison is fair. An exact CP-SAT model is the planned upgrade.
 */
export function allocate(world: World, others: OrderSpec[], order: OrderSpec, allowed: Record<string, string[]>, opt: AllocateOptions): { plan: Record<string, string>; day: number } {
  const score = (plan: Record<string, string>) => simulate(world, [...others, { ...order, plan }], { ...opt, samples: opt.samples ?? 150 }).get(order.id)!.quantile(opt.alpha);
  let plan = { ...order.plan }, best = score(plan);
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const stage of order.stages) {
      for (const cand of allowed[stage] ?? []) {
        if (cand === plan[stage]) continue;
        const trial = { ...plan, [stage]: cand }, d = score(trial);
        if (d < best) { best = d; plan = trial; changed = true; }
      }
    }
    if (!changed) break;
  }
  return { plan, day: best };
}
