import { type OrderSpec, type World } from "./model";
import { allocate } from "./allocate";
import { type Distribution, simulate } from "./simulate";

/** A date already promised to a buyer, at the confidence it was promised with. */
export interface Promised { orderId: string; day: number; alpha: number }

export interface ProtectionCheck { orderId: string; alpha: number; before: number; after: number; ok: boolean }

export interface Quote {
  feasible: boolean;
  /** Earliest day the new order is done with probability >= alpha. */
  day: number;
  /** P(done by day d) for the days around the answer. */
  curve: { day: number; p: number }[];
  plan: Record<string, string>;
  /** How many days the start had to wait so that earlier promises still hold. */
  delayedStart: number;
  protection: ProtectionCheck[];
  distribution: Distribution;
}

export interface QuoteOptions { now: number; alpha: number; samples?: number; seed?: number; horizon?: number; tolerance?: number; maxDelay?: number }

/**
 * "Can we take this order, and by when, at confidence alpha?"
 *
 * 1. How likely is each earlier promise to hold today (without the new order)?
 * 2. Pick the best workshops for the new order.
 * 3. Add it and check again. A promise is *broken by us* if its probability falls below its own alpha minus
 *    a tolerance AND below what it was before. (A promise that was already shaky is not blamed on the newcomer.)
 * 4. If any promise would break, hold the new order back a day at a time until none does, or say it is not feasible.
 */
export function quote(world: World, open: OrderSpec[], promises: Promised[], request: OrderSpec, allowed: Record<string, string[]>, opt: QuoteOptions): Quote {
  const tol = opt.tolerance ?? 0.03, maxDelay = opt.maxDelay ?? 20, samples = opt.samples ?? 400;
  const sim = (orders: OrderSpec[]) => simulate(world, orders, { now: opt.now, samples, seed: opt.seed, horizon: opt.horizon });
  const before = sim(open);
  const p0 = new Map(promises.map((p) => [p.orderId, before.get(p.orderId)?.cdf(p.day) ?? 1]));
  const { plan } = allocate(world, open, request, allowed, { now: opt.now, alpha: opt.alpha, seed: opt.seed, horizon: opt.horizon });

  for (let delay = 0; delay <= maxDelay; delay++) {
    const r: OrderSpec = { ...request, plan, startDay: Math.max(request.startDay, opt.now + 1) + delay };
    const after = sim([...open, r]);
    const protection = promises.map((p) => {
      const b = p0.get(p.orderId)!, a = after.get(p.orderId)?.cdf(p.day) ?? 1;
      return { orderId: p.orderId, alpha: p.alpha, before: b, after: a, ok: !(a < p.alpha - tol && a < b - tol) };
    });
    if (protection.every((x) => x.ok)) {
      const dist = after.get(r.id)!, day = dist.quantile(opt.alpha);
      const from = Number.isFinite(day) ? day : opt.now + 1;
      return { feasible: Number.isFinite(day), day, curve: Array.from({ length: 15 }, (_, i) => from - 7 + i).filter((d) => d > opt.now).map((d) => ({ day: d, p: dist.cdf(d) })), plan, delayedStart: delay, protection, distribution: dist };
    }
  }
  const dist = sim([...open, { ...request, plan }]).get(request.id)!;
  return { feasible: false, day: Infinity, curve: [], plan, delayedStart: maxDelay, protection: [], distribution: dist };
}
