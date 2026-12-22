import { type SpeedModel, type Workshop } from "./model";
import type { Observation } from "./simulate";

export interface LearnOptions {
  /** Spread between workshops assumed before there is enough data to measure it. */
  priorTau?: number;
  /** Daily wobble assumed with too little data. */
  priorDaily?: number;
  /** Fewest saturated days before a stage's numbers are trusted at all. */
  minDays?: number;
}

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

/**
 * Learn how fast each workshop really runs each stage from sparse "done" taps.
 *
 * Only *saturated* days count (there was more work waiting than the workshop could do), because on any other
 * day the output shows how much work arrived, not how fast the workshop is. Output divided by declared
 * capacity is the speed factor for that day.
 *
 * Two layers, so a new or quiet workshop borrows strength from the rest (empirical Bayes):
 *  - a stage-wide prior (mean and spread of the workshops' speed),
 *  - each workshop's own estimate, pulled toward the prior by how little data it has.
 * The leftover uncertainty (sigma) shrinks as data arrives, which is what makes the forecast honest early
 * and sharper later.
 */
export function learn(workshops: Workshop[], obs: Observation[], opt: LearnOptions = {}): Workshop[] {
  const tau0 = opt.priorTau ?? 0.4, d0 = opt.priorDaily ?? 0.3, minDays = opt.minDays ?? 3;
  const group = new Map<string, number[]>();     // "workshop|stage" -> log speed factors on working days
  const downs = new Map<string, [number, number]>(); // workshop -> [zero days, all saturated days]
  for (const o of obs) {
    if (!o.saturated) continue;
    const w = workshops.find((x) => x.id === o.workshopId);
    const cap = w?.capacity[o.stage];
    if (!w || !cap) continue;
    const d = downs.get(w.id) ?? [0, 0];
    d[1]++;
    if (o.output <= 1e-9) d[0]++; else { const k = `${w.id}|${o.stage}`; (group.get(k) ?? group.set(k, []).get(k)!).push(Math.log(o.output / cap)); }
    downs.set(w.id, d);
  }

  // Daily wobble: pooled within-group variance of the log factors.
  let ss = 0, df = 0;
  for (const xs of group.values()) if (xs.length > 1) { const m = mean(xs); ss += xs.reduce((a, x) => a + (x - m) ** 2, 0); df += xs.length - 1; }
  const daily = df >= 5 ? Math.max(0.05, Math.sqrt(ss / df)) : d0;

  // Per stage: each workshop's mean (with the daily offset removed), and the spread between workshops.
  const stages = new Set(workshops.flatMap((w) => Object.keys(w.capacity)));
  const prior = new Map<string, { mu: number; tau: number }>();
  for (const s of stages) {
    const ms: number[] = [], vs: number[] = [];
    for (const w of workshops) { const xs = group.get(`${w.id}|${s}`); if (xs && xs.length >= minDays) { ms.push(mean(xs) + (daily * daily) / 2); vs.push((daily * daily) / xs.length); } }
    if (ms.length < 3) { prior.set(s, { mu: ms.length ? mean(ms) : 0, tau: tau0 }); continue; }
    const mu = mean(ms), between = ms.reduce((a, x) => a + (x - mu) ** 2, 0) / (ms.length - 1) - mean(vs);
    prior.set(s, { mu, tau: Math.max(0.05, Math.sqrt(Math.max(between, 0))) });
  }

  return workshops.map((w) => {
    const speed: Record<string, SpeedModel> = {};
    for (const s of Object.keys(w.capacity)) {
      const p = prior.get(s)!, xs = group.get(`${w.id}|${s}`) ?? [];
      const prec = xs.length / (daily * daily) + 1 / (p.tau * p.tau);
      const xbar = xs.length ? mean(xs) + (daily * daily) / 2 : p.mu;
      speed[s] = { mu: (xs.length * xbar / (daily * daily) + p.mu / (p.tau * p.tau)) / prec, sigma: Math.sqrt(1 / prec) };
    }
    const [z, n] = downs.get(w.id) ?? [0, 0];
    return { ...w, speed, dailySigma: daily, downProb: (z + 0.5) / (n + 10) };   // Beta(0.5, 9.5): about 5% before any data
  });
}
