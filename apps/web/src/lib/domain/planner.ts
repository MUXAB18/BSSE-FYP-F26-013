import { makeLots } from "../demo/data";
import { templateById } from "../demo/catalog";
import type { AppData, Order } from "../types";
import { activeLoad, computePromise, type Promise_ } from "./dpe";
import { splitIntoLots } from "./orders";

export type PlanKey = "own" | "mix" | "vendors";
export interface Plan { key: PlanKey; promise: Promise_; /** Vendors used, by stage code. */ vendors: Record<string, string[]>; }
type Ctx = Pick<AppData, "orders" | "vendors" | "sections" | "issues"> & { today: string };

/** Big orders get bigger lots, so there are never more than 60. */
export const lotSizeFor = (quantity: number) => Math.max(500, Math.ceil(quantity / 60));

/** F-DPE-07: when would this order be ready, next to the work already running? One plan per way of sharing the work. */
export function quotePlans(q: { templateId: string; quantity: number; shipDate: string }, ctx: Ctx): Plan[] {
  const tpl = templateById(q.templateId);
  const load = activeLoad(ctx.orders);
  const sizes = splitIntoLots(q.quantity, lotSizeFor(q.quantity));
  const able = Object.fromEntries(tpl.stages.filter((s) => s.outsourceable)
    .map((s) => [s.code, ctx.vendors.filter((v) => v.capabilities.includes(s.code) && v.rateRatio >= 0.8).map((v) => v.id)])
    .filter(([, ids]) => ids.length)) as Record<string, string[]>;
  const plan = (key: PlanKey, vendors: Record<string, string[]>): Plan => {
    const order = { id: "quote", lots: makeLots("quote", q.templateId, sizes, { front: 0, spread: 0, vendors }), promisedShipDate: null, requestedShipDate: q.shipDate } as unknown as Order;
    return { key, vendors: Object.fromEntries(Object.entries(vendors).map(([c, ids]) => [c, ids.filter((x) => x.startsWith("v-"))])), promise: computePromise(order, tpl, { ...ctx, load }) };
  };
  if (!sizes.length) return [];
  const plans = [plan("own", {})];
  if (Object.keys(able).length) {
    const own = (code: string) => ctx.sections.find((s) => s.stageCodes.includes(code))?.id;
    plans.push(plan("mix", Object.fromEntries(Object.entries(able).map(([c, ids]) => [c, [own(c), ...ids].filter((x): x is string => !!x)]))), plan("vendors", able));
  }
  return plans.sort((a, b) => a.promise.p85.localeCompare(b.promise.p85) || a.promise.p50.localeCompare(b.promise.p50));
}

/** Largest quantity, in steps of 500, that the quickest plan has ready by the date (85% sure). 0 = none. */
export function mostBy(templateId: string, shipDate: string, ctx: Ctx): number {
  const fits = (n: number) => quotePlans({ templateId, quantity: n * 500, shipDate }, ctx)[0].promise.p85 <= shipDate;
  let lo = 0, hi = 200;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(mid)) lo = mid; else hi = mid - 1; }
  return lo * 500;
}
