import { type OrderSpec, type World, speedOf } from "./model";
import { learn } from "./learn";
import { mulberry32 } from "./rng";
import { type Distribution, type Observation, fitBackground, runSample, simulate } from "./simulate";
import { DEFAULTS, makeTruth, type BacktestConfig } from "./backtest";

/**
 * The research evaluation of the Delivery Promise Engine against the baselines a Sialkot exporter really has (docs/DELIVERY_PROMISE_ENGINE.md section 10.9).
 *
 *   exporter-quote       the exporter's own quote: quantity over the slowest declared stage, a day per hand-off, a flat 20% cushion
 *   fixed-lead           one standard lead time for every order, learned from the orders already finished (the "we always say 45 days" quote)
 *   deterministic-plan   a finite-capacity plan from declared capacities and the exporter's own open orders: one number per stage, no uncertainty, no learning
 *   deterministic-learned  (an extra, harder baseline) the same plan, but run at the MEDIAN speeds measured from finished work: it isolates what treating
 *                        uncertainty as a distribution adds over a single planned number once speeds are measured
 *   engine-no-load       the engine with learned workshop speeds but NO workload information: it knows the order and the workshops, not who else is waiting there
 *   engine-alone         the engine with the exporter's own open orders and bookings (their own load at the workshops), nothing from anyone else
 *   engine-shared        the engine with the load of every exporter at the shared workshops (what the pooled, anonymous totals add)
 *
 * IMPORTANT: this runs on a SYNTHETIC world (the same generator as backtest.ts). It measures how the methods behave when the model's own assumptions
 * hold; it is NOT evidence about real Sialkot workshops. Real history replaces it by passing real taps to the same code (see docs section 10.9).
 * Nothing in this file is a result: it is the instrument. Numbers come only from running it.
 */
export type EvalMethod = "exporter-quote" | "fixed-lead" | "deterministic-plan" | "deterministic-learned" | "engine-no-load" | "engine-alone" | "engine-shared";
export const EVAL_METHODS: EvalMethod[] = ["exporter-quote", "fixed-lead", "deterministic-plan", "deterministic-learned", "engine-no-load", "engine-alone", "engine-shared"];
const ENGINE: EvalMethod[] = ["engine-no-load", "engine-alone", "engine-shared"];
export const isEngine = (m: EvalMethod) => ENGINE.includes(m);

export interface EvalConfig extends BacktestConfig {
  /** Share of the observed working days the forecaster is allowed to see (1 = all). Models incomplete history: taps nobody recorded. */
  observationRate: number;
  /** A fixed lead time (working days) used until enough orders have finished to learn one. */
  fixedLeadDefault: number;
}
export const EVAL_DEFAULTS: EvalConfig = { ...DEFAULTS, observationRate: 1, fixedLeadDefault: 30 };

/** Levels at which promises are checked: "promised at q, did it come true at least q of the time". */
export const LEVELS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
const BIN_EDGES = [0, 0.2, 0.4, 0.6, 0.8, 1.0000001];

export interface Sample { method: EvalMethod; actual: number; quoted: number; promised: number; start: number; median?: number }

export interface Coverage {
  quotes: number;
  /** Quotes where the engine could name a date at all (the horizon was long enough). */
  answered: number;
  /** Of the workshop-stages an order uses, the share with at least `minDays` measured working days at quote time. */
  measuredShare: number;
  /** Mean measured working days per workshop-stage used. */
  meanObservedDays: number;
  /** Quotes where another exporter had open work at one of the workshops the order uses. */
  sharedLoadShare: number;
  /** Mean working days of history before the quote. */
  meanHistoryDays: number;
}

export interface EvalMethodResult {
  method: EvalMethod;
  orders: number;
  /** Quotes that came true (finished by the promised date) and the share. */
  met: number; hitRate: number;
  /** Mean working days from quote to promised date: smaller is sharper. */
  meanLead: number;
  /** Mean days late over the orders that were late. */
  meanDaysLate: number;
  /** Error of the point forecast in working days: the median for engine methods, the quoted date for the others. */
  mae: number; rmse: number;
  /** Mean signed error, forecast minus actual: positive = too pessimistic. */
  bias: number;
  /** Distribution score in days (engine methods): lower is better; for a point forecast it is the absolute error. */
  crps: number;
  /** Engine methods: share of orders whose actual finish fell inside the central 80% interval (nominal 0.8). */
  coverage80?: number;
  /** Engine methods: promised at q -> came true; and the mean absolute gap between them over the levels (expected calibration error). */
  reliability?: { level: number; hit: number; n: number }[];
  ece?: number;
  /** Engine methods: Brier score of P(done by the exporter's own quoted date), the probability the engine would state for the date the exporter promised. */
  brier?: number;
  /** Engine methods: that probability binned, with how often it came true. A calibrated forecast lies on the diagonal. */
  probabilityBins?: { from: number; to: number; meanP: number; freq: number; n: number }[];
}

export interface EvalResult { config: EvalConfig; results: EvalMethodResult[]; coverage: Coverage; samples: Sample[] }

const rand = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r();
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** The exporter's gut quote and the plain arithmetic, from declared capacity only (same as backtest.ts). */
const guessDays = (o: OrderSpec, declared: World) => Math.ceil((Math.max(...o.stages.map((s) => o.qty / declared.workshops.find((w) => w.id === o.plan[s])!.capacity[s]!)) + o.stages.length) * 1.2);

/** Continuous ranked probability score of a forecast distribution against what happened, in days. Exact for a set of samples. */
export function crps(d: Distribution, actual: number): number {
  const xs = d.sorted, n = xs.length;
  let abs = 0, pair = 0;
  for (let i = 0; i < n; i++) { abs += Math.abs(xs[i]! - actual); pair += (2 * (i + 1) - n - 1) * xs[i]!; }
  return abs / n - pair / (n * n);
}

/**
 * A deterministic finite-capacity plan: the day the new order finishes if every workshop runs at its DECLARED capacity every working day, with no
 * variation and no learning, serving the orders it knows about first come first served, pieces flowing from stage to stage with a one-day hand-off
 * between different workshops. This is what a spreadsheet or a planning tool gives: one date, no probability.
 */
export function deterministicPlan(declared: World, orders: OrderSpec[], target: string, now: number): number {
  const free = new Map<string, number>();                                  // "workshop|stage" -> first day it is free
  const sorted = [...orders].sort((a, b) => a.startDay - b.startDay || (a.id < b.id ? -1 : 1));
  let finish = now + 1;
  for (const o of sorted) {
    let prevStart = Math.max(o.startDay, now + 1), prevDone = prevStart - 1;
    o.stages.forEach((s, k) => {
      const wid = o.plan[s]!, w = declared.workshops.find((x) => x.id === wid)!, cap = w.capacity[s]!;
      const remaining = Math.max(0, o.qty - (o.progress?.[k] ?? 0));
      const key = `${wid}\u0000${s}`;
      const hand = k > 0 && o.plan[o.stages[k - 1]!] !== wid ? Math.max(1, Math.round(declared.handoffMedian)) : 0;
      if (remaining <= 0) { prevDone = Math.max(prevDone, prevStart - 1); return; }
      const start = Math.max(k === 0 ? prevStart : prevStart + hand, free.get(key) ?? 0);
      const done = Math.max(start + Math.ceil(remaining / cap) - 1, k === 0 ? 0 : prevDone + 1);
      free.set(key, done + 1); prevStart = start; prevDone = done;
    });
    if (o.id === target) { finish = prevDone; break; }                       // orders after the target do not matter to it
  }
  return finish;
}

const bins = (pairs: { p: number; y: number }[]) => BIN_EDGES.slice(0, -1).map((lo, i) => {
  const hi = BIN_EDGES[i + 1]!, rows = pairs.filter((x) => x.p >= lo && x.p < hi);
  return { from: lo, to: Math.min(1, hi), meanP: mean(rows.map((x) => x.p)), freq: mean(rows.map((x) => x.y)), n: rows.length };
});

export function evaluate(partial: Partial<EvalConfig> = {}): EvalResult {
  const c: EvalConfig = { ...EVAL_DEFAULTS, ...partial }, r = mulberry32(c.seed ^ 0xabcdef);
  const { truth, declared } = makeTruth(c);
  // The same arrival process as backtest.ts, so the same seed gives the same synthetic history.
  const total = c.orders + 6, orders: OrderSpec[] = [];
  let t = 1;
  for (let i = 0; i < total; i++) {
    t += Math.max(0, Math.round(rand(r, 0, 2 * c.arrivalGap)));
    const e = i % c.exporters, fav = [e % c.workshops, (e + 1 + Math.floor(r() * 2)) % c.workshops];
    const plan = Object.fromEntries(c.stages.map((s, k) => [s, `w${fav[k % 2]! + 1}`]));
    orders.push({ id: `o${i}`, exporterId: `e${e}`, qty: Math.round(rand(r, 600, 2400)), stages: c.stages, plan, startDay: i < 6 ? 1 + i * c.arrivalGap : t + c.warmup });
  }
  const horizon = Math.max(...orders.map((o) => o.startDay)) + 400;
  const real = runSample(truth, orders, mulberry32(c.seed * 31 + 5), { now: 0, horizon, trace: true });
  const actual = new Map(orders.map((o, i) => [o.id, real.completion[i]!]));
  // Incomplete history: each observed day is kept with probability observationRate, decided once with its own stream (independent of everything above).
  const keepRng = mulberry32(c.seed ^ 0x5eed);
  const obsAll: Observation[] = real.observations!.filter(() => c.observationRate >= 1 || keepRng() < c.observationRate);

  const samples: Sample[] = [], crpsOf = new Map<EvalMethod, number[]>(EVAL_METHODS.map((m) => [m, []]));
  const dists = new Map<EvalMethod, { d: Distribution; actual: number; quote: number }[]>(ENGINE.map((m) => [m, []]));
  const cov = { quotes: 0, answered: 0, measured: 0, pairs: 0, obsDays: 0, shared: 0, history: 0 };

  for (const o of orders.slice(6)) {
    const now = o.startDay - c.warmup, done = actual.get(o.id)!;
    const seen = obsAll.filter((x) => x.day <= now);
    const learned: World = { ...declared, workshops: learn(declared.workshops, seen) };
    const placed = (own?: string) => orders.filter((x) => x.id !== o.id && x.startDay <= now + c.warmup && (own === undefined || x.exporterId === own));
    const open = (own?: string) => placed(own).filter((x) => actual.get(x.id)! > now)
      .map((x) => ({ ...x, progress: x.stages.map((_, k) => { const h = real.history![orders.indexOf(x)]![k]!; return h[Math.min(now, h.length - 1)]!; }) }));
    const run = (w: World, others: OrderSpec[], own?: string, noBackground = false) =>
      simulate(w, [...others, o], { now, samples: c.samples, seed: c.seed + 11, horizon: 300, background: noBackground ? undefined : fitBackground(placed(own), now, 90, c.warmup) }).get(o.id)!;

    // ---- the baselines ----
    const quoteDate = o.startDay + guessDays(o, declared) - 1;
    // fixed lead time: the 90th percentile of (finish - start + 1) over orders that had finished by `now` (only what was known then)
    const finished = orders.slice(0, orders.indexOf(o)).filter((x) => actual.get(x.id)! <= now).map((x) => actual.get(x.id)! - x.startDay + 1).sort((a, b) => a - b);
    const lead = finished.length >= 3 ? finished[Math.min(finished.length - 1, Math.ceil(0.9 * finished.length) - 1)]! : c.fixedLeadDefault;
    const fixedDate = o.startDay + lead - 1;
    const planDate = deterministicPlan(declared, [...open(o.exporterId), o], o.id, now);
    // the same plan at the median measured speed of each workshop-stage (declared capacity times the median speed factor), still one number
    const measured: World = { ...learned, workshops: learned.workshops.map((w) => ({ ...w, capacity: Object.fromEntries(Object.entries(w.capacity).map(([s, cap]) => [s, cap * Math.exp(speedOf(w, s).mu)])) })) };
    const measuredDate = deterministicPlan(measured, [...open(o.exporterId), o], o.id, now);

    // ---- the engine, three amounts of workload information ----
    const dNo = run(learned, [], undefined, true), dAlone = run(learned, open(o.exporterId), o.exporterId), dShared = run(learned, open());
    const sub: [EvalMethod, Distribution][] = [["engine-no-load", dNo], ["engine-alone", dAlone], ["engine-shared", dShared]];

    const add = (m: EvalMethod, promised: number, point: number, d?: Distribution) => {
      samples.push({ method: m, actual: done, quoted: now, promised, start: o.startDay, median: point });
      crpsOf.get(m)!.push(d ? crps(d, done) : Math.abs(point - done));
    };
    add("exporter-quote", quoteDate, quoteDate); add("fixed-lead", fixedDate, fixedDate); add("deterministic-plan", planDate, planDate); add("deterministic-learned", measuredDate, measuredDate);
    for (const [m, d] of sub) {
      const p = d.quantile(c.alpha), med = d.quantile(0.5);
      if (Number.isFinite(p) && Number.isFinite(med)) add(m, p, med, d);
      dists.get(m)!.push({ d, actual: done, quote: quoteDate });
    }

    // ---- data coverage at this quote ----
    cov.quotes++; cov.history += now; if (Number.isFinite(dShared.quantile(c.alpha))) cov.answered++;
    const pairs = new Set(o.stages.map((s) => `${o.plan[s]}|${s}`));
    for (const key of pairs) { const [w, s] = key.split("|"); const days = seen.filter((x) => x.saturated && x.workshopId === w && x.stage === s).length; cov.pairs++; cov.obsDays += days; if (days >= 3) cov.measured++; }
    if (open().some((x) => x.exporterId !== o.exporterId && o.stages.some((s) => x.stages.some((s2) => x.plan[s2] === o.plan[s])))) cov.shared++;
  }

  const results = EVAL_METHODS.map((m): EvalMethodResult => {
    const rows = samples.filter((s) => s.method === m), err = rows.map((s) => (s.median ?? s.promised) - s.actual);
    const late = rows.filter((s) => s.actual > s.promised).map((s) => s.actual - s.promised), met = rows.length - late.length;
    const out: EvalMethodResult = {
      method: m, orders: rows.length, met, hitRate: rows.length ? met / rows.length : 0, meanLead: mean(rows.map((s) => s.promised - s.quoted)), meanDaysLate: mean(late),
      mae: mean(err.map(Math.abs)), rmse: Math.sqrt(mean(err.map((e) => e * e))), bias: mean(err), crps: mean(crpsOf.get(m)!),
    };
    if (isEngine(m)) {
      const ds = dists.get(m)!.filter((x) => Number.isFinite(x.d.quantile(0.5)));
      const rel = LEVELS.map((level) => { const ok = ds.filter((x) => Number.isFinite(x.d.quantile(level))); return { level, n: ok.length, hit: ok.length ? ok.filter((x) => x.actual <= x.d.quantile(level)).length / ok.length : 0 }; });
      out.reliability = rel; out.ece = mean(rel.filter((x) => x.n).map((x) => Math.abs(x.hit - x.level)));
      const inside = ds.filter((x) => Number.isFinite(x.d.quantile(0.9)));
      out.coverage80 = inside.length ? inside.filter((x) => x.actual >= x.d.quantile(0.1) && x.actual <= x.d.quantile(0.9)).length / inside.length : 0;
      const pairs = ds.map((x) => ({ p: x.d.cdf(x.quote), y: x.actual <= x.quote ? 1 : 0 }));
      out.brier = mean(pairs.map((x) => (x.p - x.y) ** 2)); out.probabilityBins = bins(pairs);
    }
    return out;
  });
  const coverage: Coverage = { quotes: cov.quotes, answered: cov.answered, measuredShare: cov.pairs ? cov.measured / cov.pairs : 0, meanObservedDays: cov.pairs ? cov.obsDays / cov.pairs : 0, sharedLoadShare: cov.quotes ? cov.shared / cov.quotes : 0, meanHistoryDays: cov.quotes ? cov.history / cov.quotes : 0 };
  return { config: c, results, coverage, samples };
}

/** Independent synthetic worlds pooled. One world is one possible history and its orders share their luck, so judge calibration across several. */
export function evaluateMany(seeds: number[], partial: Partial<EvalConfig> = {}): EvalResult {
  const runs = seeds.map((seed) => evaluate({ ...partial, seed }));
  const first = runs[0]!;
  const pool = (f: (r: EvalMethodResult, run: EvalResult) => number, m: EvalMethod) => { const rs = runs.map((run) => ({ r: run.results.find((x) => x.method === m)!, run })), n = rs.reduce((a, x) => a + x.r.orders, 0); return n ? rs.reduce((a, x) => a + f(x.r, x.run) * x.r.orders, 0) / n : 0; };
  const results = EVAL_METHODS.map((m): EvalMethodResult => {
    const rs = runs.map((run) => run.results.find((x) => x.method === m)!), orders = rs.reduce((a, x) => a + x.orders, 0), late = rs.reduce((a, x) => a + (x.orders - x.met), 0);
    const out: EvalMethodResult = {
      method: m, orders, met: rs.reduce((a, x) => a + x.met, 0), hitRate: orders ? rs.reduce((a, x) => a + x.met, 0) / orders : 0, meanLead: pool((x) => x.meanLead, m),
      meanDaysLate: late ? rs.reduce((a, x) => a + x.meanDaysLate * (x.orders - x.met), 0) / late : 0, mae: pool((x) => x.mae, m), rmse: Math.sqrt(pool((x) => x.rmse ** 2, m)), bias: pool((x) => x.bias, m), crps: pool((x) => x.crps, m),
    };
    if (isEngine(m)) {
      out.reliability = LEVELS.map((level, i) => { const n = rs.reduce((a, x) => a + x.reliability![i]!.n, 0); return { level, n, hit: n ? rs.reduce((a, x) => a + x.reliability![i]!.hit * x.reliability![i]!.n, 0) / n : 0 }; });
      out.ece = mean(out.reliability.filter((x) => x.n).map((x) => Math.abs(x.hit - x.level)));
      out.coverage80 = pool((x) => x.coverage80 ?? 0, m); out.brier = pool((x) => x.brier ?? 0, m);
      out.probabilityBins = BIN_EDGES.slice(0, -1).map((lo, i) => { const bs = rs.map((x) => x.probabilityBins![i]!), n = bs.reduce((a, b) => a + b.n, 0); const w = (f: (b: (typeof bs)[number]) => number) => (n ? bs.reduce((a, b) => a + f(b) * b.n, 0) / n : 0); return { from: lo, to: Math.min(1, BIN_EDGES[i + 1]!), meanP: w((b) => b.meanP), freq: w((b) => b.freq), n }; });
    }
    return out;
  });
  const q = runs.reduce((a, r) => a + r.coverage.quotes, 0), w = (f: (c: Coverage) => number) => (q ? runs.reduce((a, r) => a + f(r.coverage) * r.coverage.quotes, 0) / q : 0);
  const coverage: Coverage = { quotes: q, answered: runs.reduce((a, r) => a + r.coverage.answered, 0), measuredShare: w((c) => c.measuredShare), meanObservedDays: w((c) => c.meanObservedDays), sharedLoadShare: w((c) => c.sharedLoadShare), meanHistoryDays: w((c) => c.meanHistoryDays) };
  return { config: { ...first.config, seed: seeds[0]! }, results, coverage, samples: runs.flatMap((r) => r.samples) };
}

export function evaluationReport(e: EvalResult): string {
  const pad = (s: string | number, n: number) => String(s).padEnd(n), f1 = (x: number | undefined) => (x === undefined ? "-" : x.toFixed(1)), f2 = (x: number | undefined) => (x === undefined ? "-" : x.toFixed(2));
  const L = [
    `SYNTHETIC evaluation (a generated world, not real Sialkot history): ${e.config.orders} orders per world, ${e.config.workshops} workshops, ${e.config.exporters} exporters, quotes at confidence ${e.config.alpha}, history kept ${(e.config.observationRate * 100).toFixed(0)}%`, "",
    pad("method", 22) + pad("n", 6) + pad("hit", 7) + pad("lead", 7) + pad("late", 7) + pad("MAE", 7) + pad("RMSE", 7) + pad("bias", 7) + pad("CRPS", 7) + pad("ECE", 7) + pad("cov80", 7) + "Brier",
  ];
  for (const m of e.results) L.push(pad(m.method, 22) + pad(m.orders, 6) + pad((m.hitRate * 100).toFixed(0) + "%", 7) + pad(f1(m.meanLead), 7) + pad(f1(m.meanDaysLate), 7) + pad(f1(m.mae), 7) + pad(f1(m.rmse), 7) + pad(f1(m.bias), 7) + pad(f1(m.crps), 7) + pad(f2(m.ece), 7) + pad(m.coverage80 === undefined ? "-" : (m.coverage80 * 100).toFixed(0) + "%", 7) + f2(m.brier));
  L.push("", "hit = promises that came true; lead/late/MAE/RMSE/bias/CRPS in working days; ECE = mean |came true - promised| over the levels; cov80 = actual inside the central 80% interval (nominal 80%); Brier = score of P(done by the exporter's own quote).");
  const shared = e.results.find((m) => m.method === "engine-shared");
  if (shared?.reliability) {
    L.push("", "Calibration of engine-shared (promised at q -> came true):");
    L.push("  " + shared.reliability.filter((x) => x.n).map((x) => `${(x.level * 100).toFixed(0)}%->${(x.hit * 100).toFixed(0)}%`).join("  ") + `   (n=${shared.reliability[0]!.n} per level)`);
    L.push("Probability bins of P(done by the exporter's quote), engine-shared (stated -> observed):");
    L.push("  " + shared.probabilityBins!.filter((b) => b.n).map((b) => `${b.meanP.toFixed(2)}->${b.freq.toFixed(2)} (n=${b.n})`).join("  "));
  }
  const c = e.coverage;
  L.push("", `Data coverage: ${c.quotes} quotes; engine could name a date for ${c.answered} (${((c.answered / Math.max(1, c.quotes)) * 100).toFixed(0)}%); ${(c.measuredShare * 100).toFixed(0)}% of the workshop-stages used had measured speeds (3+ saturated days), ${f1(c.meanObservedDays)} measured days on average; another exporter had open work at the same workshops for ${(c.sharedLoadShare * 100).toFixed(0)}% of quotes; ${f1(c.meanHistoryDays)} working days of history on average.`);
  return L.join("\n");
}
