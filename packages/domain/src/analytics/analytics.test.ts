import { describe, expect, it } from "vitest";
import { ANALYTICS_RULES } from "@exora/shared";
import {
  addDays, automationMetrics, bottleneck, cycleHours, dayRange, dayStart, delayedStageInsights, emptyAutomationCounts, histogram, histogramQuantile, localDay, manualInterventionInsights,
  mean, median, mergeHistograms, orderChangeInsights, paymentState, percentile, periodWindow, rate, repeatedFailureInsights, shippedOnTime, slaMetric, stageDelay, vendorOverdueInsights, type TimedStage,
} from "./index";

const d = (s: string) => new Date(s);
const P = { from: "2027-03-01", to: "2027-03-31" };

describe("basic formulas", () => {
  it("a rate over nothing is empty, not zero", () => { expect(rate(0, 0)).toBeNull(); expect(rate(0, 5)).toBe(0); expect(rate(3, 4)).toBe(0.75); });
  it("mean and median of known values", () => {
    expect(mean([])).toBeNull(); expect(mean([2, 4, 9])).toBe(5);
    expect(median([5])).toBe(5); expect(median([1, 2, 3, 4])).toBe(2.5); expect(median([9, 1, 5])).toBe(5); expect(median([])).toBeNull();
  });
  it("percentile interpolates between ranks as SQL percentile_cont does", () => {
    expect(percentile([1, 2, 3, 4], 0.95)).toBeCloseTo(3.85, 10);
    expect(percentile([10, 20], 0.25)).toBe(12.5); expect(percentile([7], 0.99)).toBe(7);
  });
});

describe("histogram estimate of a quantile", () => {
  /** The honest bound: the estimate is within 19% of an observed value at the neighbouring ranks (not of an interpolated point between two far-apart values). */
  const near = (est: number | null, xs: number[], p: number) => {
    expect(est).not.toBeNull(); const s = [...xs].sort((a, b) => a - b), r = (s.length - 1) * p, lo = s[Math.floor(r)]!, hi = s[Math.ceil(r)]!;
    expect(est!).toBeGreaterThanOrEqual(lo / 1.19); expect(est!).toBeLessThanOrEqual(hi * 1.19);
  };
  const within = (est: number | null, exact: number) => { expect(est).not.toBeNull(); expect(Math.abs(est! - exact) / exact).toBeLessThanOrEqual(0.19); };
  it("stays within one bucket (19%) of the observed values at that rank on different shapes", () => {
    const shapes = [Array.from({ length: 1000 }, (_, i) => 100 + i * 7), Array.from({ length: 999 }, (_, i) => Math.exp(3 + i / 80)), [5000, 5000, 5000, 120_000, 130_000], Array.from({ length: 51 }, (_, i) => 2 ** (i % 17) * 10)];
    for (const xs of shapes) for (const p of [0.5, 0.9, 0.95]) near(histogramQuantile(histogram(xs), p), xs, p);
  });
  it("is close to the exact percentile when the data is dense", () => { const xs = Array.from({ length: 5000 }, (_, i) => 1000 + i); for (const p of [0.5, 0.95]) within(histogramQuantile(histogram(xs), p), percentile(xs, p)!); });
  it("a single value is recovered within the bound", () => { within(histogramQuantile(histogram([3_600_000]), 0.5), 3_600_000); });
  it("merging daily histograms equals the histogram of everything", () => {
    const a = [10, 20, 400, 8000], b = [15, 15, 9000, 1e6, 3];
    expect(mergeHistograms([histogram(a), histogram(b), null, undefined])).toEqual(histogram([...a, ...b]));
  });
  it("is empty for no data", () => { expect(histogramQuantile({}, 0.5)).toBeNull(); });
});

describe("days in a time zone", () => {
  it("the same instant is a different day in different zones", () => {
    const at = d("2027-03-10T20:00:00Z");
    expect(localDay(at, "UTC")).toBe("2027-03-10"); expect(localDay(at, "Asia/Karachi")).toBe("2027-03-11"); expect(localDay(at, "America/New_York")).toBe("2027-03-10");
  });
  it("the Karachi day changes at 19:00 UTC, to the second", () => {
    expect(localDay(d("2027-03-10T18:59:59Z"), "Asia/Karachi")).toBe("2027-03-10"); expect(localDay(d("2027-03-10T19:00:00Z"), "Asia/Karachi")).toBe("2027-03-11");
    expect(dayStart("2027-03-11", "Asia/Karachi").toISOString()).toBe("2027-03-10T19:00:00.000Z");
  });
  it("a day is 23 hours when clocks go forward and 25 when they go back", () => {
    const len = (day: string) => { const w = periodWindow(day, day, "America/New_York"); return (w.end.getTime() - w.start.getTime()) / 3_600_000; };
    expect(len("2027-03-14")).toBe(23); expect(len("2027-11-07")).toBe(25); expect(len("2027-06-01")).toBe(24);
    expect(dayStart("2027-03-14", "America/New_York").toISOString()).toBe("2027-03-14T05:00:00.000Z");
  });
  it("ranges include both ends and cross month and leap-day boundaries", () => {
    expect(dayRange("2028-02-27", "2028-03-01")).toEqual(["2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01"]); expect(addDays("2027-12-31", 1)).toBe("2028-01-01"); expect(dayRange("2027-03-01", "2027-03-01")).toHaveLength(1);
  });
  it("a record just inside and just outside a Karachi-day window", () => {
    const w = periodWindow("2027-03-11", "2027-03-11", "Asia/Karachi");
    expect(d("2027-03-10T19:00:00Z") >= w.start && d("2027-03-10T19:00:00Z") < w.end).toBe(true);
    expect(d("2027-03-11T19:00:00Z") < w.end).toBe(false); expect(d("2027-03-10T18:59:59Z") >= w.start).toBe(false);
  });
});

describe("stage delay, cycle time and bottleneck", () => {
  it("is delayed only beyond expected + grace; unjudgeable without a rate", () => {
    expect(stageDelay(3.0, 1000, 500, 1)).toEqual({ expectedDays: 2, delayed: false });
    expect(stageDelay(3.01, 1000, 500, 1)).toEqual({ expectedDays: 2, delayed: true });
    expect(stageDelay(9, 1000, null)).toBeNull(); expect(stageDelay(9, 1000, 0)).toBeNull(); expect(stageDelay(9, 0, 500)).toBeNull();
  });
  const st = (code: string, seq: number, a: string | null, b: string | null, status: TimedStage["status"] = "done"): TimedStage => ({ code, seq, startedAt: a ? d(a) : null, completedAt: b ? d(b) : null, status });
  it("cycle time runs from the first start to the last completion", () => {
    const lot = [st("cut", 1, "2027-03-01T08:00:00Z", "2027-03-02T08:00:00Z"), st("stitch", 2, "2027-03-02T10:00:00Z", "2027-03-04T08:00:00Z"), st("qc", 3, null, null, "skipped")];
    expect(cycleHours(lot)).toBe(72);
  });
  it("is empty while any stage is unfinished or nothing was started", () => {
    expect(cycleHours([st("cut", 1, "2027-03-01T08:00:00Z", "2027-03-02T08:00:00Z"), st("pack", 2, null, null, "pending")])).toBeNull();
    expect(cycleHours([st("cut", 1, null, "2027-03-02T08:00:00Z")])).toBeNull(); expect(cycleHours([])).toBeNull();
  });
  it("the bottleneck is the longest stage; ties go to the earlier one; one timed stage is no judgement", () => {
    const base = "2027-03-01T00:00:00Z";
    const mk = (code: string, seq: number, h: number) => st(code, seq, base, new Date(Date.parse(base) + h * 3_600_000).toISOString());
    expect(bottleneck([mk("a", 1, 10), mk("b", 2, 30), mk("c", 3, 30)])).toBe("b");
    expect(bottleneck([mk("a", 1, 10)])).toBeNull();
    expect(bottleneck([mk("a", 1, 10), st("b", 2, null, null, "pending")])).toBeNull();
  });
});

describe("milestone payments and on-time delivery", () => {
  const inv = { amountMinor: 1000n, dueDate: "2027-03-10" };
  it("paid in full by the due date is on time, even in two parts", () => {
    expect(paymentState(inv, [{ day: "2027-03-08", amountMinor: 600n }, { day: "2027-03-10", amountMinor: 400n }], "2027-03-20")).toEqual({ state: "paid_on_time", paidOn: "2027-03-10", daysLate: 0 });
  });
  it("paid after the due date is late by the whole days", () => { expect(paymentState(inv, [{ day: "2027-03-08", amountMinor: 600n }, { day: "2027-03-12", amountMinor: 400n }], "2027-03-20")).toEqual({ state: "paid_late", paidOn: "2027-03-12", daysLate: 2 }); });
  it("a voided receipt does not pay anything", () => { expect(paymentState(inv, [{ day: "2027-03-09", amountMinor: 1000n, voided: true }], "2027-03-15")).toEqual({ state: "overdue", paidOn: null, daysLate: 5 }); });
  it("part payment is not payment; before the due date it is simply open", () => {
    expect(paymentState(inv, [{ day: "2027-03-09", amountMinor: 999n }], "2027-03-10").state).toBe("open");
    expect(paymentState(inv, [{ day: "2027-03-09", amountMinor: 999n }], "2027-03-11").state).toBe("overdue");
  });
  it("an invoice with no due date cannot be late", () => { expect(paymentState({ amountMinor: 5n, dueDate: null }, [], "2030-01-01").state).toBe("no_due_date"); });
  it("shipping on the promised day is on time; nothing promised is not judged", () => {
    expect(shippedOnTime("2027-03-10", "2027-03-10")).toBe(true); expect(shippedOnTime("2027-03-11", "2027-03-10")).toBe(false); expect(shippedOnTime("2027-03-11", null)).toBeNull();
  });
});

describe("automation metrics on a known dataset", () => {
  const c = { ...emptyAutomationCounts(), total: 10, completed: 6, failed: 2, cancelled: 1, inflight: 1, retried: 3, retriedDone: 2, retriedOk: 1, manual: 4,
    durN: 8, durSum: 8000, durHist: histogram([500, 800, 900, 1000, 1000, 1100, 1200, 1500]), waitN: 4, waitSum: 2000, apprN: 2, apprSum: 7_200_000, apprExpired: 1, slaMet: 3, slaTotal: 4 };
  const m = Object.fromEntries(automationMetrics(c).map((x) => [x.id, x]));
  it("applies every formula", () => {
    expect(m["auto.total"]!.value).toBe(10); expect(m["auto.successful"]!.value).toBe(6); expect(m["auto.failed"]!.value).toBe(2);
    expect(m["auto.success_rate"]!.value).toBe(0.75); expect(m["auto.failure_rate"]!.value).toBe(0.25);       // 6/8 and 2/8: cancelled and running are not in the denominator
    expect(m["auto.retry_rate"]!.value).toBe(0.3); expect(m["auto.recovery_rate"]!.value).toBe(0.5); expect(m["auto.manual_rate"]!.value).toBe(0.4);
    expect(m["auto.duration_avg"]!.value).toBe(1000); expect(m["auto.queue_wait"]!.value).toBe(500); expect(m["auto.approval_turnaround"]!.value).toBe(3_600_000); expect(slaMetric(3, 4).value).toBe(0.75); expect(slaMetric(0, 0).value).toBeNull(); expect(m["proc.sla"]).toBeUndefined();   // SLA is a process metric, kept off the automation list
  });
  it("success + failure = 1", () => { expect(m["auto.success_rate"]!.value! + m["auto.failure_rate"]!.value!).toBe(1); });
  it("labels the histogram median as estimated, close to the exact median, and an exact one as exact", () => {
    expect(m["auto.duration_median"]).toMatchObject({ basis: "estimated" });
    expect(Math.abs(m["auto.duration_median"]!.value! - 1000) / 1000).toBeLessThanOrEqual(0.19);
    const e = automationMetrics(c, { duration: 1000, wait: 400 }).find((x) => x.id === "auto.duration_median")!;
    expect(e).toMatchObject({ basis: "exact", value: 1000 });
  });
  it("an empty period gives empty values, not zeros or NaN", () => {
    for (const x of automationMetrics(emptyAutomationCounts())) { if (x.unit === "count") expect(x.value).toBe(0); else expect(x.value, x.id).toBeNull(); }
  });
});

describe("insights", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
  it("need the minimum evidence and say what was applied", () => {
    expect(delayedStageInsights([{ code: "stitch", name: "Stitching", measurable: 5, delayed: 2, lotStageIds: ids(2) }], P)).toEqual([]);
    expect(delayedStageInsights([{ code: "stitch", name: "Stitching", measurable: 20, delayed: 3, lotStageIds: ids(3) }], P)).toEqual([]);      // 15% is under the share
    const [i] = delayedStageInsights([{ code: "stitch", name: "Stitching", measurable: 8, delayed: 4, lotStageIds: ids(4) }], P);
    expect(i).toMatchObject({ kind: "delayed_stage", count: 4, basis: "derived", subject: { id: "stitch" } }); expect(i!.rule).toContain("3 stages"); expect(i!.finding).toContain("4 of 8");
    expect(i!.evidence).toEqual(ids(4).map((id) => ({ type: "lot_stage", id })));
  });
  it("cap the links at the limit but keep the full count", () => {
    const [i] = repeatedFailureInsights([{ workflowId: "w1", name: "Flow", failed: 80, total: 100, topError: "boom", topErrorCount: 70, executionIds: ids(80) }], P);
    expect(i!.count).toBe(80); expect(i!.evidence).toHaveLength(ANALYTICS_RULES.evidenceMax); expect(i!.finding).toContain("70 with the same error");
  });
  it("cover failures, manual work, vendors and orders, each linked to its own record type", () => {
    expect(repeatedFailureInsights([{ workflowId: "w", name: "F", failed: 2, total: 9, topError: null, topErrorCount: 0, executionIds: ids(2) }], P)).toEqual([]);
    expect(manualInterventionInsights([{ workflowId: "w", name: "F", total: 4, manual: 4, executionIds: ids(4) }], P)).toEqual([]);                  // under the minimum runs
    expect(manualInterventionInsights([{ workflowId: "w", name: "F", total: 6, manual: 3, executionIds: ids(3) }], P)[0]).toMatchObject({ kind: "manual_intervention", evidence: [{ type: "execution" }, { type: "execution" }, { type: "execution" }] });
    expect(vendorOverdueInsights([{ vendorId: "v", name: "Star", measurable: 5, delayed: 3, lotStageIds: ids(3) }], P)[0]).toMatchObject({ kind: "vendor_overdue", subject: { type: "vendor", label: "Star" } });
    expect(orderChangeInsights([{ orderId: "o", code: "EX-1", changes: 3, eventIds: ids(3) }], P)[0]).toMatchObject({ kind: "order_changes", evidence: [{ type: "event" }, { type: "event" }, { type: "event" }] });
    expect(orderChangeInsights([{ orderId: "o", code: "EX-1", changes: 2, eventIds: ids(2) }], P)).toEqual([]);
  });
  it("state findings and never give advice; the same input gives the same ids", () => {
    const all = [...delayedStageInsights([{ code: "s", name: "S", measurable: 4, delayed: 4, lotStageIds: ids(4) }], P), ...vendorOverdueInsights([{ vendorId: "v", name: "V", measurable: 4, delayed: 4, lotStageIds: ids(4) }], P),
      ...orderChangeInsights([{ orderId: "o", code: "C", changes: 5, eventIds: ids(5) }], P), ...repeatedFailureInsights([{ workflowId: "w", name: "W", failed: 5, total: 5, topError: "x", topErrorCount: 5, executionIds: ids(5) }], P)];
    for (const i of all) { expect(i.finding + i.rule).not.toMatch(/\b(should|recommend|consider|must|need to|we suggest)\b/i); expect(i.evidence.length).toBeGreaterThan(0); }
    expect(delayedStageInsights([{ code: "s", name: "S", measurable: 4, delayed: 4, lotStageIds: ids(4) }], P)[0]!.id).toBe("delayed_stage:s:2027-03-01:2027-03-31");
  });
  it("sort the worst first", () => {
    expect(vendorOverdueInsights([{ vendorId: "a", name: "A", measurable: 9, delayed: 3, lotStageIds: ids(3) }, { vendorId: "b", name: "B", measurable: 9, delayed: 6, lotStageIds: ids(6) }], P).map((i) => i.subject.id)).toEqual(["b", "a"]);
  });
});
