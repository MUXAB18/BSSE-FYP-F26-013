import { describe, expect, it } from "vitest";
import { type Calendar, type OrderSpec, type Workshop, type World, allocate, dateOf, dayOf, learn, quote, runSample, mulberry32, simulate } from "./index";

/** A workshop with no randomness at all, so answers can be worked out by hand. */
const exact = (id: string, cap: number, stages = ["cut", "stitch"]): Workshop => ({ id, capacity: Object.fromEntries(stages.map((s) => [s, cap])), speed: Object.fromEntries(stages.map((s) => [s, { mu: 0, sigma: 0 }])), dailySigma: 0, downProb: 0 });
const world = (...workshops: Workshop[]): World => ({ workshops, handoffMedian: 1, handoffSigma: 0 });
const order = (id: string, qty: number, plan: Record<string, string>, over: Partial<OrderSpec> = {}): OrderSpec => ({ id, exporterId: "e1", qty, stages: Object.keys(plan), plan, startDay: 1, ...over });
const days = (w: World, o: OrderSpec[], id: string) => simulate(w, o, { now: 0, samples: 20 }).get(id)!;

describe("calendar", () => {
  const cal: Calendar = { origin: "2027-03-01", holidays: new Set(["2027-03-03"]) };   // a Monday, with a Wednesday off
  it("skips Sundays and holidays, and dayOf reverses dateOf", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => dateOf(cal, n))).toEqual(["2027-03-01", "2027-03-02", "2027-03-04", "2027-03-05", "2027-03-06", "2027-03-08", "2027-03-09"]);
    for (let n = 1; n <= 40; n++) expect(dayOf(cal, dateOf(cal, n))).toBe(n);
    expect(dayOf(cal, "2027-03-07")).toBe(5);      // a Sunday counts the working days before it
  });
});

describe("the simulator, worked by hand", () => {
  it("one stage: 500 pieces at 100 a day finish on day 5", () => {
    expect(days(world(exact("a", 100)), [order("o", 500, { cut: "a" })], "o").sorted.every((d) => d === 5)).toBe(true);
  });
  it("two stages in one workshop flow one day apart: day 6", () => {
    expect(days(world(exact("a", 100)), [order("o", 500, { cut: "a", stitch: "a" })], "o").quantile(0.5)).toBe(6);
  });
  it("a different workshop for the second stage adds the handoff day: day 7", () => {
    expect(days(world(exact("a", 100), exact("b", 100)), [order("o", 500, { cut: "a", stitch: "b" })], "o").quantile(0.5)).toBe(7);
  });
  it("two orders sharing a workshop split its capacity: both take twice as long", () => {
    const w = world(exact("a", 100, ["cut"]));
    const d = simulate(w, [order("x", 500, { cut: "a" }), order("y", 500, { cut: "a" })], { now: 0, samples: 5 });
    expect(d.get("x")!.quantile(0.5)).toBe(10);
    expect(d.get("y")!.quantile(0.5)).toBe(10);
  });
  it("a small order next to a big one is not stuck behind it", () => {
    const w = world(exact("a", 100, ["cut"]));
    const d = simulate(w, [order("big", 1000, { cut: "a" }), order("small", 100, { cut: "a" })], { now: 0, samples: 5 });
    expect(d.get("small")!.quantile(0.5)).toBe(2);        // gets half of day 1 and half of day 2
    expect(d.get("big")!.quantile(0.5)).toBe(11);
  });
  it("waits for the start day and respects work already done", () => {
    const w = world(exact("a", 100, ["cut"]));
    expect(simulate(w, [order("o", 500, { cut: "a" }, { startDay: 4 })], { now: 0, samples: 3 }).get("o")!.quantile(0.5)).toBe(8);
    expect(simulate(w, [order("o", 500, { cut: "a" }, { progress: [300] })], { now: 10, samples: 3 }).get("o")!.quantile(0.5)).toBe(12);
  });
  it("a finished order is done now, and impossible plans are refused with a reason", () => {
    const w = world(exact("a", 100, ["cut"]));
    expect(simulate(w, [order("o", 500, { cut: "a" }, { progress: [500] })], { now: 7, samples: 2 }).get("o")!.quantile(0.5)).toBe(7);
    expect(() => simulate(w, [order("o", 5, { cut: "zzz" })], { now: 0 })).toThrow(/no workshop planned/);
    expect(() => simulate(w, [order("o", 5, { print: "a" })], { now: 0 })).toThrow(/cannot do/);
  });
  it("reports an order that cannot finish inside the horizon as unknown, not as a date", () => {
    const w = world(exact("a", 1, ["cut"]));
    expect(simulate(w, [order("o", 10_000, { cut: "a" })], { now: 0, samples: 3, horizon: 30 }).get("o")!.quantile(0.9)).toBe(Infinity);
  });
});

describe("uncertainty", () => {
  const noisy = (sigma: number): Workshop => ({ ...exact("a", 100, ["cut"]), speed: { cut: { mu: 0, sigma } }, dailySigma: 0.3, downProb: 0.05 });
  const o = order("o", 1000, { cut: "a" });
  it("the same seed gives the same answer, a different seed a slightly different one", () => {
    const a = simulate(world(noisy(0.3)), [o], { now: 0, seed: 5 }).get("o")!.sorted, b = simulate(world(noisy(0.3)), [o], { now: 0, seed: 5 }).get("o")!.sorted;
    expect(a).toEqual(b);
    expect(simulate(world(noisy(0.3)), [o], { now: 0, seed: 6 }).get("o")!.sorted).not.toEqual(a);
  });
  it("more confidence means a later date, and the curve only goes up", () => {
    const d = simulate(world(noisy(0.3)), [o], { now: 0, samples: 800 }).get("o")!;
    expect(d.quantile(0.5)).toBeLessThanOrEqual(d.quantile(0.85));
    expect(d.quantile(0.85)).toBeLessThanOrEqual(d.quantile(0.95));
    expect(d.quantile(0.95)).toBeGreaterThan(d.quantile(0.5));
    let prev = 0; for (let t = 1; t < 40; t++) { const p = d.cdf(t); expect(p).toBeGreaterThanOrEqual(prev); prev = p; }
    expect(d.cdf(d.quantile(0.85))).toBeGreaterThanOrEqual(0.85);
  });
  it("a less certain workshop pushes the high-confidence date out, but not the median much", () => {
    const sure = simulate(world(noisy(0.05)), [o], { now: 0, samples: 800 }).get("o")!, unsure = simulate(world(noisy(0.5)), [o], { now: 0, samples: 800 }).get("o")!;
    expect(unsure.quantile(0.95) - sure.quantile(0.95)).toBeGreaterThanOrEqual(3);
    expect(Math.abs(unsure.quantile(0.5) - sure.quantile(0.5))).toBeLessThanOrEqual(2);
  });
  it("adding an order does not change the randomness the others see (fair comparison)", () => {
    const w = world(noisy(0.3), { ...noisy(0.3), id: "b" });
    const one = [order("x", 800, { cut: "a" })], two = [...one, order("y", 800, { cut: "b" })];
    expect(simulate(w, two, { now: 0, seed: 3 }).get("x")!.sorted).toEqual(simulate(w, one, { now: 0, seed: 3 }).get("x")!.sorted);
  });
});

describe("learning from taps", () => {
  /** Observations from a workshop whose true speed is 70% of declared, with daily wobble. */
  const observe = (id: string, trueFactor: number, n: number, seed: number) => {
    const w: Workshop = { ...exact(id, 100, ["cut"]), speed: { cut: { mu: Math.log(trueFactor), sigma: 0 } }, dailySigma: 0.25, downProb: 0.04 };
    const r = runSample(world(w), [order("o", 1e9, { cut: id })], mulberry32(seed), { now: 0, horizon: n, trace: true });
    return r.observations!;
  };
  const decl = (id: string) => exact(id, 100, ["cut"]);

  it("recovers a workshop that runs slower than it says", () => {
    const m = learn([decl("a")], observe("a", 0.7, 120, 11)).find((w) => w.id === "a")!;
    expect(Math.exp(m.speed.cut!.mu)).toBeGreaterThan(0.62);
    expect(Math.exp(m.speed.cut!.mu)).toBeLessThan(0.78);
    expect(m.dailySigma).toBeGreaterThan(0.18);
    expect(m.dailySigma).toBeLessThan(0.33);
  });
  it("is unsure with little data and sure with a lot", () => {
    const few = learn([decl("a")], observe("a", 0.7, 6, 2))[0]!.speed.cut!.sigma, many = learn([decl("a")], observe("a", 0.7, 150, 2))[0]!.speed.cut!.sigma;
    expect(many).toBeLessThan(few / 2);
    expect(learn([decl("a")], [])[0]!.speed.cut!.sigma).toBeCloseTo(0.4, 5);   // no data: the cold-start width
  });
  it("a new workshop borrows from the others instead of assuming it is perfect", () => {
    const fleet = ["a", "b", "c", "d"].flatMap((id, i) => observe(id, 0.7, 80, 20 + i));
    const m = learn([...["a", "b", "c", "d"].map(decl), decl("new")], fleet).find((w) => w.id === "new")!;
    expect(Math.exp(m.speed.cut!.mu)).toBeLessThan(0.85);       // pulled toward the group's 0.7, not left at 1.0
  });
  it("ignores days that were not saturated (they show how much work arrived, not how fast the workshop is)", () => {
    const obs = observe("a", 0.7, 100, 5).map((o) => ({ ...o, output: o.output * 0.3, saturated: false }));
    expect(learn([decl("a")], obs)[0]!.speed.cut!.sigma).toBeCloseTo(0.4, 5);
  });
});

describe("choosing workshops and protecting promises", () => {
  const slow: Workshop = { ...exact("slow", 40, ["cut"]) }, fast = exact("fast", 100, ["cut"]);
  const w = world(slow, fast);

  it("picks the faster workshop for the stage", () => {
    const r = allocate(w, [], order("n", 600, { cut: "slow" }), { cut: ["slow", "fast"] }, { now: 0, alpha: 0.9, samples: 20 });
    expect(r.plan.cut).toBe("fast");
    expect(r.day).toBe(6);
  });
  it("uses the slower workshop when the fast one is swamped by other exporters' orders", () => {
    const busy = [1, 2, 3, 4].map((i) => order(`busy${i}`, 5000, { cut: "fast" }, { exporterId: "e2" }));
    const r = allocate(w, busy, order("n", 400, { cut: "slow" }), { cut: ["slow", "fast"] }, { now: 0, alpha: 0.9, samples: 20 });
    expect(r.plan.cut).toBe("slow");          // 400 at 40 a day = 10 days; one fifth of the fast shop is 20 a day = 20 days
  });
  it("still uses the fast one when only one other order is there (a small order is not stuck behind a big one)", () => {
    const busy = order("busy", 5000, { cut: "fast" }, { exporterId: "e2" });
    expect(allocate(w, [busy], order("n", 400, { cut: "slow" }), { cut: ["slow", "fast"] }, { now: 0, alpha: 0.9, samples: 20 }).plan.cut).toBe("fast");   // half of 100 = 50 a day = 8 days
  });
  it("holds a new order back when it would break an earlier promise, then says when", () => {
    const only = world(exact("a", 100, ["cut"]));
    const early = order("early", 500, { cut: "a" }, { exporterId: "e2" });            // done on day 5 alone
    const promise = [{ orderId: "early", day: 6, alpha: 0.9 }];
    const q = quote(only, [early], promise, order("new", 500, { cut: "a" }), { cut: ["a"] }, { now: 0, alpha: 0.9, samples: 50 });
    expect(q.protection.every((p) => p.ok)).toBe(true);
    expect(q.delayedStart).toBeGreaterThan(0);                 // had to wait for the early order to clear
    expect(q.protection[0]!.after).toBeGreaterThanOrEqual(0.9);
    expect(q.day).toBe(10);                                    // 1000 pieces in all at 100 a day, so the last one is done on day 10 either way
    const unprotected = quote(only, [early], [], order("new", 500, { cut: "a" }), { cut: ["a"] }, { now: 0, alpha: 0.9, samples: 50 });
    expect(unprotected.delayedStart).toBe(0);
    expect(unprotected.day).toBe(10);
    // ...but without protection the earlier promise would have been missed: the early order finishes on day 10, not by day 6
    const both = simulate(only, [early, order("new", 500, { cut: "a" })], { now: 0, samples: 20 });
    expect(both.get("early")!.cdf(6)).toBe(0);
  });
  it("reports that the earlier promise was already shaky instead of blaming the newcomer", () => {
    const only = world(exact("a", 100, ["cut"]));
    const early = order("early", 500, { cut: "a" }, { exporterId: "e2" });
    const hopeless = [{ orderId: "early", day: 3, alpha: 0.9 }];            // could never be met
    const q = quote(only, [early], hopeless, order("new", 100, { cut: "a" }), { cut: ["a"] }, { now: 0, alpha: 0.9, samples: 20 });
    expect(q.protection[0]).toMatchObject({ before: 0, after: 0, ok: true });
    expect(q.delayedStart).toBe(0);
  });
  it("gives the whole curve, ending at the confidence asked for", () => {
    const q = quote(only1(), [], [], order("n", 500, { cut: "a" }), { cut: ["a"] }, { now: 0, alpha: 0.9, samples: 100 });
    expect(q.feasible).toBe(true);
    const at = q.curve.find((c) => c.day === q.day)!;
    expect(at.p).toBeGreaterThanOrEqual(0.9);
    for (let i = 1; i < q.curve.length; i++) expect(q.curve[i]!.p).toBeGreaterThanOrEqual(q.curve[i - 1]!.p);
  });
});
function only1() { return world({ ...exact("a", 100, ["cut"]), speed: { cut: { mu: 0, sigma: 0.2 } }, dailySigma: 0.25, downProb: 0.05 }); }
