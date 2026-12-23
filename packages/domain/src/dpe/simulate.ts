import { type Rand, mulberry32, normal, sampleSeed } from "./rng";
import { type OrderSpec, type World, speedOf, validate } from "./model";

/** One observed working day at one workshop and stage, for learning. `saturated` = there was more work waiting than it could do. */
export interface Observation { day: number; workshopId: string; stage: string; output: number; saturated: boolean }

export interface SampleResult {
  /** Working day on which each order finishes. `now + horizon + 1` means "not within the horizon". */
  completion: number[];
  /** Cumulative pieces done per order and stage at the end of day now, now+1, ... (index 0 is `now`). Only when asked for. */
  history?: number[][][];
  observations?: Observation[];
}

export interface RunOptions {
  now: number; horizon: number; trace?: boolean;
  /** Only the first `watch` orders matter; stop as soon as they are done (the rest are background load). Default: all. */
  watch?: number;
}

/**
 * Work that has not been booked yet but will be: other orders turning up at the shared workshops.
 * Without it every forecast is too optimistic, because a workshop that is quiet today will not stay quiet.
 */
export interface Background {
  /** New orders starting per working day. */
  rate: number;
  /** What new orders look like: sizes and workshop plans, resampled from what has been seen. */
  shapes: { qty: number; stages: string[]; plan: Record<string, string> }[];
  /** First working day a new order can start (earlier days are covered by the orders already known). */
  from: number;
}

/**
 * One possible future. Every workshop-stage gets one persistent speed factor (drawn once), then each day
 * brings its own wobble and a chance of nothing happening. Workshops share their daily capacity equally
 * between the orders waiting at that stage (processor sharing), so one exporter's order slows another's.
 * Pieces flow stage to stage (a lot can be stitching while the next is being cut), with a handoff delay
 * when the next stage is in a different workshop.
 *
 * Random draws are made in a fixed order that does not depend on the orders, so adding an order to the
 * world leaves everyone else's randomness unchanged. That makes "with it" against "without it" a fair comparison.
 */
export function runSample(world: World, orders: OrderSpec[], rnd: Rand, opt: RunOptions): SampleResult {
  const { now, horizon } = opt;
  // Three independent streams, so adding an order only adds to the handoff stream and never shifts the others.
  const seedOf = () => Math.floor(rnd() * 4294967296);
  const rFactor = mulberry32(seedOf()), rLag = mulberry32(seedOf()), rDay = mulberry32(seedOf());
  const keys: { w: number; stage: string }[] = [];
  world.workshops.forEach((w, wi) => { for (const stage of Object.keys(w.capacity)) keys.push({ w: wi, stage }); });
  const factor = keys.map((k) => { const m = speedOf(world.workshops[k.w]!, k.stage); return Math.exp(m.mu + m.sigma * normal(rFactor)); });
  const keyIndex = new Map(keys.map((k, i) => [`${world.workshops[k.w]!.id}\u0000${k.stage}`, i]));

  const lag = orders.map((o) => o.stages.map((s, i) => {
    const z = normal(rLag);
    if (i === 0 || o.plan[s] === o.plan[o.stages[i - 1]!]) return 0;
    return Math.max(1, Math.ceil(world.handoffMedian * Math.exp(world.handoffSigma * z) - 0.5));
  }));

  const done = orders.map((o) => o.stages.map((_, i) => Math.min(o.qty, o.progress?.[i] ?? 0)));
  const hist = orders.map((_, oi) => done[oi]!.map((d) => [d]));
  const completion = orders.map((o, oi) => (done[oi]![o.stages.length - 1]! >= o.qty - 1e-6 ? now : now + horizon + 1));
  const watch = opt.watch ?? orders.length;
  let open = completion.slice(0, watch).filter((c) => c > now + horizon).length;

  const demanders: { oi: number; si: number }[][] = keys.map(() => []);
  orders.forEach((o, oi) => o.stages.forEach((s, si) => { const k = keyIndex.get(`${o.plan[s]}\u0000${s}`); if (k !== undefined) demanders[k]!.push({ oi, si }); }));

  const observations: Observation[] = [];
  for (let t = now + 1; t <= now + horizon && open > 0; t++) {
    for (let k = 0; k < keys.length; k++) {
      const w = world.workshops[keys[k]!.w]!, stage = keys[k]!.stage;
      const z = normal(rDay), u = rDay();
      const cap = u < w.downProb ? 0 : w.capacity[stage]! * factor[k]! * Math.exp(w.dailySigma * z - (w.dailySigma * w.dailySigma) / 2);
      const wants: { oi: number; si: number; need: number }[] = [];
      for (const d of demanders[k]!) {
        const o = orders[d.oi]!;
        if (o.startDay > t) continue;
        const avail = d.si === 0 ? o.qty : hist[d.oi]![d.si - 1]![Math.max(0, t - 1 - lag[d.oi]![d.si]! - now)]!;
        const need = Math.min(avail, o.qty) - done[d.oi]![d.si]!;
        if (need > 1e-9) wants.push({ oi: d.oi, si: d.si, need });
      }
      let left = cap, total = 0;
      wants.sort((a, b) => a.need - b.need);
      wants.forEach((x, i) => {
        total += x.need;
        const take = Math.min(x.need, left / (wants.length - i));
        done[x.oi]![x.si]! += take; left -= take;
      });
      if (opt.trace && wants.length) observations.push({ day: t, workshopId: w.id, stage, output: cap - left, saturated: total >= cap - 1e-9 });
    }
    for (let oi = 0; oi < orders.length; oi++) {
      for (let si = 0; si < orders[oi]!.stages.length; si++) hist[oi]![si]!.push(done[oi]![si]!);
      if (completion[oi]! > now + horizon && done[oi]![orders[oi]!.stages.length - 1]! >= orders[oi]!.qty - 1e-6) { completion[oi] = t; if (oi < watch) open--; }
    }
  }
  return { completion, ...(opt.trace ? { history: hist, observations } : {}) };
}

/** One random batch of not-yet-booked orders: Poisson starts, each shaped like a past order. Own random stream, so it never disturbs the others. */
function draw(b: Background, now: number, horizon: number, r: Rand): OrderSpec[] {
  if (!(b.rate > 0) || !b.shapes.length) return [];
  const out: OrderSpec[] = [];
  const last = Math.min(now + horizon, Math.max(now, b.from) + 150);
  for (let d = Math.max(now, b.from) + 1; d <= last && out.length < 150; d++) {
    let u = r(), k = 0, p = Math.exp(-b.rate), cum = p;   // Poisson(rate) by inversion
    while (u > cum && k < 12) { k++; p *= b.rate / k; cum += p; }
    for (let j = 0; j < k; j++) { const sh = b.shapes[Math.floor(r() * b.shapes.length)]!; out.push({ id: `bg${d}-${j}`, exporterId: "other", qty: sh.qty, stages: sh.stages, plan: sh.plan, startDay: d }); }
  }
  return out;
}

/**
 * Learn the background from every order placed so far (finished ones too): how often orders start, and what they look like.
 * `leadDays` is how long after booking an order usually starts: nothing booked tomorrow can start before then.
 */
export function fitBackground(placed: OrderSpec[], now: number, window = 90, leadDays = 0): Background | undefined {
  const recent = placed.filter((o) => o.startDay > now - window);
  if (!recent.length) return undefined;
  const lo = Math.max(now - window, Math.min(...recent.map((o) => o.startDay))), hi = Math.max(now, ...recent.map((o) => o.startDay));
  return { rate: recent.length / Math.max(10, hi - lo + 1), shapes: recent.map((o) => ({ qty: o.qty, stages: o.stages, plan: o.plan })), from: Math.max(hi, now + leadDays) };
}

/** Many futures. Returns, for each order, the sorted completion days. */
export function simulate(world: World, orders: OrderSpec[], o: { now: number; samples?: number; seed?: number; horizon?: number; background?: Background }): Map<string, Distribution> {
  validate(world, orders);
  const n = o.samples ?? 400, horizon = o.horizon ?? 240, seed = o.seed ?? 1;
  const cols = orders.map(() => new Array<number>(n));
  for (let i = 0; i < n; i++) {
    const phantoms = o.background ? draw(o.background, o.now, horizon, mulberry32(sampleSeed(seed ^ 0x51ed, i))) : [];
    const r = runSample(world, [...orders, ...phantoms], mulberry32(sampleSeed(seed, i)), { now: o.now, horizon, watch: orders.length });
    for (let oi = 0; oi < orders.length; oi++) cols[oi]![i] = r.completion[oi]!;
  }
  return new Map(orders.map((ord, oi) => [ord.id, new Distribution(cols[oi]!, o.now + horizon + 1)]));
}

/**
 * The latest finish among several orders that must all be done (the lines of one order), as one distribution. It runs the same futures as
 * `simulate` (same seeds, same random streams), so for a single id the two agree exactly; for several, each future's order-level finish is
 * the latest of its lines, which keeps the correlation between lines that share a workshop.
 */
export function simulateAll(world: World, orders: OrderSpec[], ids: string[], o: { now: number; samples?: number; seed?: number; horizon?: number; background?: Background }): Distribution {
  validate(world, orders);
  const n = o.samples ?? 400, horizon = o.horizon ?? 240, seed = o.seed ?? 1;
  const idx = ids.map((id) => orders.findIndex((x) => x.id === id)).filter((i) => i >= 0);
  if (!idx.length) throw new Error("simulateAll needs at least one order to wait for");
  const col = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const phantoms = o.background ? draw(o.background, o.now, horizon, mulberry32(sampleSeed(seed ^ 0x51ed, i))) : [];
    const r = runSample(world, [...orders, ...phantoms], mulberry32(sampleSeed(seed, i)), { now: o.now, horizon, watch: orders.length });
    col[i] = Math.max(...idx.map((k) => r.completion[k]!));
  }
  return new Distribution(col, o.now + horizon + 1);
}

/** When an order finishes, as a set of possible days. */
export class Distribution {
  readonly sorted: number[];
  constructor(samples: number[], readonly censoredAt: number) { this.sorted = [...samples].sort((a, b) => a - b); }
  /** P(done by the end of working day d). */
  cdf(d: number): number {
    let lo = 0, hi = this.sorted.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.sorted[m]! <= d) lo = m + 1; else hi = m; }
    return lo / this.sorted.length;
  }
  /** The earliest working day by which the order is done with probability at least q. Infinity if the horizon was too short to say. */
  quantile(q: number): number {
    const i = Math.min(this.sorted.length - 1, Math.max(0, Math.ceil(q * this.sorted.length) - 1));
    const v = this.sorted[i]!;
    return v >= this.censoredAt ? Infinity : v;
  }
  mean(): number { return this.sorted.reduce((a, b) => a + b, 0) / this.sorted.length; }
}
