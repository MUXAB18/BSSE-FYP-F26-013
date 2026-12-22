import { type OrderSpec, type Workshop, type World } from "./model";
import { learn } from "./learn";
import { mulberry32, normal } from "./rng";
import { fitBackground, runSample, simulate } from "./simulate";

/**
 * A synthetic Sialkot: several exporters sharing a set of workshops, with workshops that really run slower
 * than they say, vary day to day and sometimes stop. The same machinery that makes forecasts also plays the
 * "true" future, but with a hidden, fixed speed per workshop, so the forecaster must learn it from taps.
 * Used for the defence figures before any pilot data exists, and for regression tests.
 */
export interface BacktestConfig {
  seed: number;
  workshops: number;
  exporters: number;
  /** Orders to quote, in arrival order. */
  orders: number;
  /** Mean working days between order arrivals (all exporters together). */
  arrivalGap: number;
  /** Working days of history the forecaster has before the first quote, with a few warm-up orders. */
  warmup: number;
  alpha: number;
  samples: number;
  /** How slow workshops really are, as a multiple of their declared capacity (median). */
  truthSlowness: number;
  stages: string[];
  /** Ablation: give the engine the true speeds (shows what is lost to learning). */
  oracle?: boolean;
  /** Ablation: ignore orders that have not been booked yet. */
  noBackground?: boolean;
}

export const DEFAULTS: BacktestConfig = { seed: 7, workshops: 6, exporters: 3, orders: 40, arrivalGap: 8, warmup: 30, alpha: 0.9, samples: 200, truthSlowness: 0.75, stages: ["cut", "stitch", "pack"] };

export type Method = "exporter-guess" | "template" | "engine-alone" | "engine-shared";
export const METHODS: Method[] = ["exporter-guess", "template", "engine-alone", "engine-shared"];

export interface MethodResult {
  method: Method;
  /** Orders where the promised date was met. */
  met: number;
  orders: number;
  /** met / orders. The engine is *calibrated* when this is close to alpha. */
  hitRate: number;
  /** Average days between the order being quoted and the date promised. Smaller is sharper. */
  meanLead: number;
  /** Average days late, over the orders that were late. */
  meanDaysLate: number;
  /** Mean absolute error of the median forecast, in days (engine methods only). */
  maeMedian?: number;
}

export interface OrderDetail { id: string; quoted: number; start: number; actual: number; guess: number; p50: number; p90: number }
export interface BacktestResult { config: BacktestConfig; results: MethodResult[]; reliability: { alpha: number; hit: number; n: number }[]; detail: OrderDetail[] }

const rand = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r();

export function makeTruth(c: BacktestConfig): { truth: World; declared: World } {
  const r = mulberry32(c.seed);
  const declared: Workshop[] = [], truth: Workshop[] = [];
  for (let i = 0; i < c.workshops; i++) {
    const capacity = Object.fromEntries(c.stages.map((s) => [s, Math.round(rand(r, 150, 450))]));
    const id = `w${i + 1}`;
    declared.push({ id, capacity, speed: {}, dailySigma: 0.3, downProb: 0.05 });
    // Hidden truth: each workshop-stage has its own fixed slowness around the global median.
    truth.push({ id, capacity, speed: Object.fromEntries(c.stages.map((s) => [s, { mu: Math.log(c.truthSlowness) + 0.25 * normal(r), sigma: 0 }])), dailySigma: 0.3, downProb: 0.05 });
  }
  const handoff = { handoffMedian: 1, handoffSigma: 0.4 };
  return { truth: { workshops: truth, ...handoff }, declared: { workshops: declared, ...handoff } };
}

/** Days the exporter would quote by gut feeling: quantity over the slowest declared stage, a day per hand-off, and a flat 20% cushion. */
const guess = (o: OrderSpec, declared: World) => Math.ceil((Math.max(...o.stages.map((s) => o.qty / declared.workshops.find((w) => w.id === o.plan[s])!.capacity[s]!)) + o.stages.length) * 1.2);
/** The template answer: same arithmetic without the cushion, from declared capacity only. */
const template = (o: OrderSpec, declared: World) => Math.ceil(Math.max(...o.stages.map((s) => o.qty / declared.workshops.find((w) => w.id === o.plan[s])!.capacity[s]!)) + o.stages.length - 1);

export function backtest(partial: Partial<BacktestConfig> = {}): BacktestResult {
  const c = { ...DEFAULTS, ...partial }, r = mulberry32(c.seed ^ 0xabcdef);
  const { truth, declared } = makeTruth(c);

  // Orders arrive over time; each exporter always uses the same two favourite workshops (so exporters really share).
  const total = c.orders + 6, orders: OrderSpec[] = [];
  let t = 1;
  for (let i = 0; i < total; i++) {
    t += Math.max(0, Math.round(rand(r, 0, 2 * c.arrivalGap)));
    const e = i % c.exporters, fav = [e % c.workshops, (e + 1 + Math.floor(r() * 2)) % c.workshops];
    const plan = Object.fromEntries(c.stages.map((s, k) => [s, `w${fav[k % 2]! + 1}`]));
    orders.push({ id: `o${i}`, exporterId: `e${e}`, qty: Math.round(rand(r, 600, 2400)), stages: c.stages, plan, startDay: i < 6 ? 1 + i * c.arrivalGap : t + c.warmup });
  }
  // Truth: what really happens, with the hidden speeds. One future, played out once.
  const horizon = Math.max(...orders.map((o) => o.startDay)) + 400;
  const real = runSample(truth, orders, mulberry32(c.seed * 31 + 5), { now: 0, horizon, trace: true });
  const actual = new Map(orders.map((o, i) => [o.id, real.completion[i]!]));
  const obsAll = real.observations!;

  const acc = new Map<Method, { met: number; n: number; lead: number; late: number[]; absErr: number[] }>(METHODS.map((m) => [m, { met: 0, n: 0, lead: 0, late: [], absErr: [] }]));
  const detail: OrderDetail[] = [];
  const rel = new Map<number, { hit: number; n: number }>([0.5, 0.7, 0.9, 0.95].map((a) => [a, { hit: 0, n: 0 }]));
  const record = (m: Method, o: OrderSpec, promised: number, now: number) => {
    const a = acc.get(m)!, done = actual.get(o.id)!;
    a.n++; a.lead += promised - now;
    if (done <= promised) a.met++; else a.late.push(done - promised);
  };

  for (const o of orders.slice(6)) {
    const now = o.startDay - c.warmup;        // quoted `warmup` days before work starts, so the quote is not hindsight
    const seen = obsAll.filter((x) => x.day <= now);
    const learned: World = c.oracle ? truth : { ...declared, workshops: learn(declared.workshops, seen) };
    // Open orders as the forecaster would see them at `now`: only what has been reported by then.
    // Known by `now`: placed already (work starts at most `warmup` days after placing). Open = placed and not finished.
    const placed = (own?: string) => orders.filter((x) => x.id !== o.id && x.startDay <= now + c.warmup && (own === undefined || x.exporterId === own));
    const open = (own?: string) => placed(own).filter((x) => actual.get(x.id)! > now)
      .map((x) => ({ ...x, progress: x.stages.map((_, k) => { const h = real.history![orders.indexOf(x)]![k]!; return h[Math.min(now, h.length - 1)]!; }) }));
    const run = (own?: string) => simulate(learned, [...open(own), o], { now, samples: c.samples, seed: c.seed + 11, horizon: 300, background: c.noBackground ? undefined : fitBackground(placed(own), now, 90, c.warmup) });

    record("exporter-guess", o, o.startDay + guess(o, declared) - 1, now);
    record("template", o, o.startDay + template(o, declared) - 1, now);
    const dShared = run().get(o.id)!, dAlone = run(o.exporterId).get(o.id)!;
    const ps = dShared.quantile(c.alpha), pa = dAlone.quantile(c.alpha);
    if (Number.isFinite(ps)) record("engine-shared", o, ps, now);
    if (Number.isFinite(pa)) record("engine-alone", o, pa, now);
    const done = actual.get(o.id)!;
    detail.push({ id: o.id, quoted: now, start: o.startDay, actual: done, guess: o.startDay + guess(o, declared) - 1, p50: dShared.quantile(0.5), p90: ps });
    acc.get("engine-shared")!.absErr.push(Math.abs(dShared.quantile(0.5) - done));
    acc.get("engine-alone")!.absErr.push(Math.abs(dAlone.quantile(0.5) - done));
    for (const [a, x] of rel) { const q = dShared.quantile(a); if (Number.isFinite(q)) { x.n++; if (done <= q) x.hit++; } }
  }

  const results = METHODS.map((m): MethodResult => {
    const a = acc.get(m)!;
    const mean = (xs: number[]) => (xs.length ? xs.reduce((p, q) => p + q, 0) / xs.length : 0);
    return { method: m, met: a.met, orders: a.n, hitRate: a.n ? a.met / a.n : 0, meanLead: a.n ? a.lead / a.n : 0, meanDaysLate: mean(a.late), ...(a.absErr.length ? { maeMedian: mean(a.absErr) } : {}) };
  });
  return { config: c, results, reliability: [...rel].map(([alpha, x]) => ({ alpha, hit: x.n ? x.hit / x.n : 0, n: x.n })), detail };
}

export function report(b: BacktestResult): string {
  const pad = (s: string | number, n: number) => String(s).padEnd(n);
  const lines = [`Backtest: ${b.config.orders} orders, ${b.config.workshops} workshops, ${b.config.exporters} exporters, quoted at confidence ${b.config.alpha}`, "",
    pad("method", 16) + pad("met", 10) + pad("hit rate", 10) + pad("mean lead (days)", 18) + pad("mean days late", 16) + "MAE median (days)"];
  for (const m of b.results) lines.push(pad(m.method, 16) + pad(`${m.met}/${m.orders}`, 10) + pad((m.hitRate * 100).toFixed(0) + "%", 10) + pad(m.meanLead.toFixed(1), 18) + pad(m.meanDaysLate.toFixed(1), 16) + (m.maeMedian === undefined ? "-" : m.maeMedian.toFixed(1)));
  // Fairest possible baseline: the exporter's own guess, padded with the single buffer that (in hindsight) would have made it come true 90% of the time.
  const res = b.detail.map((d) => d.actual - d.guess).sort((x, y) => x - y);
  if (res.length) {
    const k = Math.max(0, res[Math.min(res.length - 1, Math.ceil(0.9 * res.length) - 1)]!), g = b.results.find((m) => m.method === "exporter-guess")!, e = b.results.find((m) => m.method === "engine-shared")!;
    lines.push("", `Exporter's guess padded by ${k} days (chosen with hindsight so it comes true 90% of the time): mean lead ${(g.meanLead + k).toFixed(1)} days, against ${e.meanLead.toFixed(1)} for the shared engine.`);
  }
  lines.push("", "Calibration of the shared engine (a calibrated engine's hit rate matches its confidence):");
  for (const x of b.reliability) lines.push(`  promised at ${(x.alpha * 100).toFixed(0)}%  ->  came true ${(x.hit * 100).toFixed(0)}% of the time  (n=${x.n})`);
  return lines.join("\n");
}

/**
 * One synthetic world is one possible history, and orders inside it share their luck (a bad week hurts them all),
 * so hit rates from a single world are not independent. Calibration is judged across several independent worlds.
 */
export function backtestMany(seeds: number[], partial: Partial<BacktestConfig> = {}): BacktestResult {
  const runs = seeds.map((seed) => backtest({ ...partial, seed }));
  const first = runs[0]!;
  const results = METHODS.map((m): MethodResult => {
    const rs = runs.map((r) => r.results.find((x) => x.method === m)!), orders = rs.reduce((a, x) => a + x.orders, 0);
    const w = (f: (x: MethodResult) => number) => (orders ? rs.reduce((a, x) => a + f(x) * x.orders, 0) / orders : 0);
    const late = rs.reduce((a, x) => a + (x.orders - x.met), 0);
    const maes = rs.filter((x) => x.maeMedian !== undefined);
    return { method: m, met: rs.reduce((a, x) => a + x.met, 0), orders, hitRate: orders ? rs.reduce((a, x) => a + x.met, 0) / orders : 0, meanLead: w((x) => x.meanLead),
      meanDaysLate: late ? rs.reduce((a, x) => a + x.meanDaysLate * (x.orders - x.met), 0) / late : 0, ...(maes.length ? { maeMedian: maes.reduce((a, x) => a + x.maeMedian! * x.orders, 0) / maes.reduce((a, x) => a + x.orders, 0) } : {}) };
  });
  const reliability = first.reliability.map((r, i) => { const n = runs.reduce((a, x) => a + x.reliability[i]!.n, 0); return { alpha: r.alpha, n, hit: n ? runs.reduce((a, x) => a + x.reliability[i]!.hit * x.reliability[i]!.n, 0) / n : 0 }; });
  return { config: { ...first.config, seed: seeds[0]! }, results, reliability, detail: runs.flatMap((r) => r.detail) };
}
