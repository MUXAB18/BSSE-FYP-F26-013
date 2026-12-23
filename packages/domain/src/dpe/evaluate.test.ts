import { describe, expect, it } from "vitest";
import { Distribution } from "./simulate";
import { backtest } from "./backtest";
import { EVAL_METHODS, crps, deterministicPlan, evaluate, evaluateMany, evaluationReport, isEngine } from "./evaluate";
import type { OrderSpec, World } from "./model";

const world = (cap = 100): World => ({ workshops: [{ id: "w1", capacity: { cut: cap, sew: cap }, speed: {}, dailySigma: 0.3, downProb: 0 }, { id: "w2", capacity: { cut: cap, sew: cap }, speed: {}, dailySigma: 0.3, downProb: 0 }], handoffMedian: 1, handoffSigma: 0 });
const order = (id: string, qty: number, startDay: number, plan: Record<string, string> = { cut: "w1", sew: "w1" }, progress?: number[]): OrderSpec => ({ id, exporterId: "e", qty, stages: ["cut", "sew"], plan, startDay, progress });

describe("the scoring rules", () => {
  it("CRPS of a certain forecast is its absolute error, and a spread-out forecast scores worse than a sharp one that is right", () => {
    expect(crps(new Distribution([10, 10, 10, 10], 999), 10)).toBe(0);
    expect(crps(new Distribution([10, 10, 10, 10], 999), 13)).toBe(3);
    const sharp = crps(new Distribution([10, 10, 11, 11], 999), 10), wide = crps(new Distribution([5, 8, 12, 20], 999), 10);
    expect(sharp).toBeLessThan(wide);
  });
  it("CRPS matches a direct double sum on an uneven sample", () => {
    const xs = [3, 5, 5, 9, 14], y = 7, n = xs.length;
    const direct = xs.reduce((a, x) => a + Math.abs(x - y), 0) / n - xs.reduce((a, x) => a + xs.reduce((b, z) => b + Math.abs(x - z), 0), 0) / (2 * n * n);
    expect(crps(new Distribution(xs, 999), y)).toBeCloseTo(direct, 10);
  });
});

describe("the deterministic planning baseline", () => {
  it("is plain arithmetic for one order: pieces over capacity, pipelined, with the hand-off", () => {
    // 300 pieces at 100/day: cut days 2-4 (start 2 = now+1), sew starts a day after cut starts (same workshop: no hand-off), ends day 5 at the earliest after cut ends
    const d = deterministicPlan(world(), [order("a", 300, 2)], "a", 1);
    expect(d).toBe(5);
    // a different workshop for sewing adds the hand-off day
    expect(deterministicPlan(world(), [order("a", 300, 2, { cut: "w1", sew: "w2" })], "a", 1)).toBeGreaterThanOrEqual(d);
  });
  it("queues behind an order that arrived first at the same workshop", () => {
    const alone = deterministicPlan(world(), [order("b", 200, 2)], "b", 1);
    const behind = deterministicPlan(world(), [order("a", 600, 1), order("b", 200, 2)], "b", 1);
    expect(behind).toBeGreaterThan(alone);
    // a different workshop is not affected
    const other = deterministicPlan(world(), [order("a", 600, 1, { cut: "w2", sew: "w2" }), order("b", 200, 2)], "b", 1);
    expect(other).toBe(alone);
  });
  it("does not count work that is already done", () => {
    const fresh = deterministicPlan(world(), [order("a", 400, 2)], "a", 1);
    const half = deterministicPlan(world(), [order("a", 400, 2, undefined, [400, 200])], "a", 1);
    expect(half).toBeLessThan(fresh);
  });
  it("is deterministic: the same inputs give the same date, with no randomness", () => {
    const a = deterministicPlan(world(), [order("x", 777, 3)], "x", 2), b = deterministicPlan(world(), [order("x", 777, 3)], "x", 2);
    expect(a).toBe(b);
  });
});

describe("the evaluation harness (structure only: it makes no claim about which method is better)", () => {
  const small = { orders: 6, samples: 40, seed: 3 };
  const run = evaluate(small);
  it("scores the four baselines the brief names (plus one harder deterministic one) and the engine variants, on the same orders", () => {
    expect(run.results.map((r) => r.method)).toEqual(EVAL_METHODS);
    expect(EVAL_METHODS).toEqual(["exporter-quote", "fixed-lead", "deterministic-plan", "deterministic-learned", "engine-no-load", "engine-alone", "engine-shared"]);
    for (const m of run.results.filter((r) => !isEngine(r.method))) expect(m.orders).toBe(6);
    for (const m of run.results) { expect(Number.isFinite(m.mae)).toBe(true); expect(Number.isFinite(m.rmse)).toBe(true); expect(Number.isFinite(m.bias)).toBe(true); expect(Number.isFinite(m.crps)).toBe(true); expect(m.rmse).toBeGreaterThanOrEqual(m.mae - 1e-9); }
  });
  it("gives calibration measures only to the methods that state probabilities", () => {
    for (const m of run.results) {
      expect(m.reliability !== undefined, m.method).toBe(isEngine(m.method));
      if (isEngine(m.method)) {
        expect(m.ece).toBeGreaterThanOrEqual(0); expect(m.brier).toBeGreaterThanOrEqual(0); expect(m.brier).toBeLessThanOrEqual(1);
        expect(m.coverage80).toBeGreaterThanOrEqual(0); expect(m.coverage80).toBeLessThanOrEqual(1);
        const hits = m.reliability!.map((x) => x.hit);
        for (let i = 1; i < hits.length; i++) expect(hits[i]!, `${m.method} reliability must not fall as the level rises`).toBeGreaterThanOrEqual(hits[i - 1]! - 1e-9);
        expect(m.probabilityBins!.reduce((a, b) => a + b.n, 0)).toBeGreaterThan(0);
      }
    }
  });
  it("is reproducible: the same seed gives exactly the same numbers", () => { expect(evaluate(small).results).toEqual(run.results); });
  it("reports data coverage that is a share, not a claim", () => {
    const c = run.coverage;
    expect(c.quotes).toBe(6); expect(c.answered).toBeLessThanOrEqual(6);
    for (const x of [c.measuredShare, c.sharedLoadShare]) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1); }
    expect(c.meanHistoryDays).toBeGreaterThan(0);
  });
  it("a forecaster that is shown none of the history has no measured workshop speeds", () => {
    const blind = evaluate({ ...small, observationRate: 0 });
    expect(blind.coverage.measuredShare).toBe(0); expect(blind.coverage.meanObservedDays).toBe(0);
    expect(run.coverage.measuredShare).toBeGreaterThan(blind.coverage.measuredShare);
  });
  it("reproduces the existing backtest exactly for the methods they share (same worlds, same promises)", () => {
    const b = backtest(small), by = (m: string) => b.results.find((x) => x.method === m)!, mine = (m: string) => run.results.find((x) => x.method === m)!;
    for (const [old, now] of [["exporter-guess", "exporter-quote"], ["engine-alone", "engine-alone"], ["engine-shared", "engine-shared"]] as const) {
      expect(mine(now).met, now).toBe(by(old).met); expect(mine(now).orders, now).toBe(by(old).orders); expect(mine(now).meanLead, now).toBeCloseTo(by(old).meanLead, 9);
    }
    expect(mine("engine-shared").mae).toBeCloseTo(by("engine-shared").maeMedian!, 9);
  });
  it("pools independent worlds and reports the pooled count of orders", () => {
    const many = evaluateMany([1, 2], { orders: 4, samples: 30 });
    expect(many.results.find((m) => m.method === "exporter-quote")!.orders).toBe(8);
    expect(many.coverage.quotes).toBe(8);
  });
  it("the report says it is synthetic and prints every method", () => {
    const text = evaluationReport(run);
    expect(text).toMatch(/SYNTHETIC/); expect(text).toMatch(/not real Sialkot history/);
    for (const m of EVAL_METHODS) expect(text).toContain(m);
  });
});
