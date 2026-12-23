import { describe, expect, it } from "vitest";
import { buyerDeliveryEstimate, predictionResult, type PredictionOk, type PredictionRequestInput } from "@exora/shared";
import { assess, backgroundFromHistory, buyerEstimate, buyerUpdate, canonical, predictDelivery, releaseSharedLoad, renderBuyerUpdate, sha256 } from "./index";

const NOW = new Date("2027-03-01T08:00:00Z");
const ASOF = "2027-03-01";                      // a Monday; "today" is a day still to work

/** A workshop that is well measured and nearly noiseless, so answers can be reasoned about. */
const shop = (ref: string, cap = 100, over: Record<string, unknown> = {}) => ({
  ref, kind: "vendor" as const, capacity: { cut: cap, stitch: cap }, speed: { cut: { mu: 0, sigma: 0.03 }, stitch: { mu: 0, sigma: 0.03 } }, speedDays: { cut: 30, stitch: 30 },
  dailySigma: 0.03, downProb: 0, shared: false, ...over,
});
const stages = (ws = "w1", done: [number, number] = [0, 0]) => [{ code: "cut", workshopRef: ws, completedQty: done[0] }, { code: "stitch", workshopRef: ws, completedQty: done[1] }];
/** Test shorthand: `stages` and `scope.quantity` describe a one-line order; `lines` (in scope) overrides them. */
type Over = Partial<PredictionRequestInput> & { stages?: ReturnType<typeof stages> };
function req(over: Over = {}, ordered = 1000): PredictionRequestInput {
  const { stages: st, scope, ...rest } = over as Over & { scope?: Record<string, unknown> };
  const { quantity, ...sc } = (scope ?? {}) as { quantity?: number } & Record<string, unknown>;
  return {
    asOf: ASOF, trigger: { kind: "manual" },
    scope: { orderRef: "order-1", orderCode: "EX-1", promisedShipDate: null, requestedShipDate: null, lines: [{ ref: "l1", quantity: quantity ?? ordered, stages: st ?? stages() }], ...sc },
    workshops: [shop("w1")], options: { samples: 120, horizonDays: 120 },
    ...rest,
  } as PredictionRequestInput;
}
const ok = (r: ReturnType<typeof predictDelivery>): PredictionOk => { expect(r.status).toBe("ok"); return r as PredictionOk; };
const q = (r: PredictionOk, level: number) => r.distribution.quantiles.find((x) => x.level === level)!.date!;
const run = (o: Over = {}, qty = 1000) => ok(predictDelivery(req(o, qty), NOW));

describe("hashing", () => {
  it("sha256 matches the published digests (checked against Python's hashlib), for ascii, unicode and block-boundary lengths", () => {
    const cases: [string, string][] = [
      ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
      ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
      ["Sialkot قلم ✓ 𝒳", "f9f1229da80b74ffb21eb1ef53cc057293e69263d13b8db6ff7747a080e40e0e"],
      ["x".repeat(1000), "44f8354494a5ba03ba1792a8d3e9c534c47a9181980fde7a3f44b06ef2ae7c7f"],
      ["a".repeat(55), "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"],
      ["a".repeat(56), "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"],
      ["a".repeat(64), "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"],
    ];
    for (const [text, digest] of cases) expect(sha256(text)).toBe(digest);
  });
  it("canonical text ignores key order and undefined", () => {
    expect(canonical({ b: 1, a: [{ d: 1, c: undefined }] })).toBe(canonical({ a: [{ c: undefined, d: 1 }], b: 1 }));
  });
});

describe("the contract", () => {
  it("returns a result that satisfies its own schema, with a model version, a timestamp, assumptions and provenance", () => {
    const r = run();
    expect(predictionResult.safeParse(r).success).toBe(true);
    expect(r.modelVersion).toMatch(/^exora-dpe\//);
    expect(r.predictedAt).toBe(NOW.toISOString());
    expect(r.assumptions.length).toBeGreaterThan(0);
    expect(r.provenance.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.provenance.engine.name).toBe("exora-dpe");
  });
  it("gives the same answer for the same request, and a different fingerprint for a different one", () => {
    const a = run(), b = run(), c = run({}, 1200);
    expect(b).toEqual(a);
    expect(c.provenance.requestHash).not.toBe(a.provenance.requestHash);
  });
  it("gives a probability distribution: increasing, between 0 and 1, quantiles in order", () => {
    const r = run({ options: { samples: 200, horizonDays: 120, levels: [0.5, 0.7, 0.85, 0.95] } });
    const ps = r.distribution.curve.map((c) => c.p);
    expect(ps).toEqual([...ps].sort((a, b) => a - b));
    expect(ps.every((p) => p >= 0 && p <= 1)).toBe(true);
    const ds = r.distribution.quantiles.map((x) => x.date!);
    expect(ds).toEqual([...ds].sort());
    expect(ps.at(-1)).toBeGreaterThan(0.95);
  });
  it("works out by hand: 1000 pieces at 100 a day, cut then stitch in one workshop, is ready about 11 working days after today", () => {
    const r = run();
    expect(q(r, 0.5) >= "2027-03-11" && q(r, 0.5) <= "2027-03-15").toBe(true);
  });
});

describe("failed predictions are typed, never thrown", () => {
  it("rejects a request that does not match the contract", () => {
    const r = predictDelivery({ asOf: "tomorrow", scope: { orderRef: "o", orderCode: "EX-1" } }, NOW);
    expect(r).toMatchObject({ status: "failed", failure: { kind: "invalid_input" }, order: { code: "EX-1" } });
    expect(predictionResult.safeParse(r).success).toBe(true);
    expect(predictDelivery(null, NOW)).toMatchObject({ status: "failed", failure: { kind: "invalid_input" } });
  });
  it("says what is missing when a stage has no capacity or no workshop", () => {
    const noCap = predictDelivery(req({ workshops: [shop("w1", 100, { capacity: { cut: 100 } })] }), NOW);
    expect(noCap).toMatchObject({ status: "failed", failure: { kind: "insufficient_data" } });
    expect((noCap as { failure: { message: string } }).failure.message).toContain('"stitch"');
    expect(predictDelivery(req({ stages: stages("ghost") }), NOW)).toMatchObject({ status: "failed", failure: { kind: "insufficient_data" } });
  });
  it("rejects duplicate stage codes", () => {
    expect(predictDelivery(req({ stages: [...stages(), { code: "cut", workshopRef: "w1", completedQty: 0 }] }), NOW)).toMatchObject({ status: "failed", failure: { kind: "invalid_input" } });
  });
  it("refuses an identifier field it does not know (a name cannot ride along)", () => {
    const withName = { ...req(), workshops: [{ ...shop("w1"), legalName: "Real Legal Name Ltd" }] };
    expect(predictDelivery(withName, NOW)).toMatchObject({ status: "failed", failure: { kind: "invalid_input" } });
    const sharedName = req({ workload: { own: [], shared: [{ workshopRef: "w1", stage: "cut", orders: 3, pieces: 900, exporters: 4, exporterId: "acme" } as never], sharedWithheld: 0 } });
    expect(predictDelivery(sharedName, NOW)).toMatchObject({ status: "failed", failure: { kind: "invalid_input" } });
  });
});

describe("late production", () => {
  it("a lot that is behind pushes the date out; one that is ahead brings it in", () => {
    const fresh = run(), ahead = run({ stages: stages("w1", [600, 400]) }), same = run({ stages: stages("w1", [0, 0]) });
    expect(q(ahead, 0.5) < q(fresh, 0.5)).toBe(true);
    expect(q(same, 0.5)).toBe(q(fresh, 0.5));
  });
  it("a workshop that has been running slower than declared makes the date later and the range wider", () => {
    const slow = run({ workshops: [shop("w1", 100, { speed: { cut: { mu: -0.4, sigma: 0.2 }, stitch: { mu: -0.4, sigma: 0.2 } } })] });
    expect(q(slow, 0.5) > q(run(), 0.5)).toBe(true);
    expect(q(slow, 0.95) >= q(slow, 0.5)).toBe(true);
  });
  it("an order with every stage already complete is ready at once", () => {
    const r = run({ stages: stages("w1", [1000, 1000]) });
    expect(q(r, 0.95) <= "2027-03-02").toBe(true);
  });
});

describe("vendor capacity and quantity changes", () => {
  it("halving the workshop's capacity roughly doubles the time; doubling the quantity does the same", () => {
    const base = run(), half = run({ workshops: [shop("w1", 50)] }), twice = run({ scope: { orderRef: "order-1", orderCode: "EX-1", quantity: 2000 } as never }, 2000);
    const days = (r: PredictionOk) => (Date.parse(q(r, 0.5)) - Date.parse(ASOF)) / 86_400_000;
    expect(days(half)).toBeGreaterThan(days(base) * 1.6);
    expect(days(twice)).toBeGreaterThan(days(base) * 1.6);
    expect(days(half)).toBeCloseTo(days(twice), -1);
  });
  it("moving a stage to a different workshop adds the handoff delay", () => {
    const split = run({ stages: [{ code: "cut", workshopRef: "w1", completedQty: 0 }, { code: "stitch", workshopRef: "w2", completedQty: 0 }], workshops: [shop("w1"), shop("w2")] });
    expect(q(split, 0.5) > q(run(), 0.5)).toBe(true);
  });
  it("the exporter's own other orders at the same workshop slow this one down", () => {
    const busy = run({ workload: { own: [{ ref: "order-2", quantity: 1000, startDate: null, stages: stages() }], shared: [], sharedWithheld: 0 } });
    expect(q(busy, 0.5) > q(run(), 0.5)).toBe(true);
    expect(busy.provenance.coverage.ownOrdersCompeting).toBe(1);
  });
  it("leaves out an own order it cannot model, and says so", () => {
    const r = run({ workload: { own: [{ ref: "order-9", quantity: 500, startDate: null, stages: [{ code: "cut", workshopRef: "nowhere", completedQty: 0 }] }], shared: [], sharedWithheld: 0 } });
    expect(r.assumptions.some((a) => a.code === "own_order_skipped")).toBe(true);
    expect(r.provenance.coverage.ownOrdersCompeting).toBe(0);
  });
});

describe("an order with several lines", () => {
  const line = (ref: string, quantity: number, ws = "w1") => ({ ref, quantity, stages: stages(ws) });
  const multi = (lines: ReturnType<typeof line>[], workshops = [shop("w1")]) => run({ scope: { orderRef: "order-1", orderCode: "EX-1", promisedShipDate: null, requestedShipDate: null, lines } as never, workshops });
  it("is ready when the last line is: two lines at one workshop take as long as their total", () => {
    const one = multi([line("a", 1000)]), two = multi([line("a", 1000), line("b", 1000)]), big = run({}, 2000);
    expect(q(two, 0.5) > q(one, 0.5)).toBe(true);
    expect(Math.abs(Date.parse(q(two, 0.5)) - Date.parse(q(big, 0.5)))).toBeLessThanOrEqual(3 * 86_400_000);
    expect(two.assumptions.some((a) => a.code === "multi_line")).toBe(true);
  });
  it("lines at different workshops do not slow each other", () => {
    const apart = multi([line("a", 1000, "w1"), line("b", 1000, "w2")], [shop("w1"), shop("w2")]);
    expect(Date.parse(q(apart, 0.5))).toBeLessThanOrEqual(Date.parse(q(multi([line("a", 1000)]), 0.5)) + 86_400_000);
  });
  it("counts every line's stages in the data coverage", () => {
    expect(multi([line("a", 500), line("b", 500)]).provenance.coverage.stages).toBe(4);
  });
});

describe("the exporter's own booking history", () => {
  const stagesW = [{ code: "cut", workshopRef: "w1" }, { code: "stitch", workshopRef: "w1" }];
  it("becomes a rate and the shapes of recent lines, and nothing when there is none", () => {
    expect(backgroundFromHistory([], ASOF)).toBeUndefined();
    const placed = ["2027-02-25", "2027-02-15", "2027-02-05", "2027-01-25"].map((bookedOn) => ({ bookedOn, quantity: 500, stages: stagesW }));
    const bg = backgroundFromHistory(placed, ASOF)!;
    expect(bg.shapes).toHaveLength(4);
    expect(bg.ratePerDay).toBeGreaterThan(0);
    expect(bg.ratePerDay).toBeLessThan(1);
  });
  it("leaves out bookings older than the window and ones with no stages", () => {
    const bg = backgroundFromHistory([{ bookedOn: "2026-06-01", quantity: 500, stages: stagesW }, { bookedOn: "2027-02-20", quantity: 500, stages: [] }, { bookedOn: "2027-02-20", quantity: 500, stages: stagesW }], ASOF)!;
    expect(bg.shapes).toHaveLength(1);
  });
});

describe("missing and thin data", () => {
  it("assumes declared capacity with wide uncertainty when a stage has no measured speed, and says so for each stage", () => {
    const thin = run({ workshops: [shop("w1", 100, { speed: {}, speedDays: {} })] });
    expect(thin.assumptions.filter((a) => a.code === "speed_unmeasured")).toHaveLength(2);
    expect(thin.provenance.coverage).toMatchObject({ stages: 2, stagesMeasured: 0, stagesColdStart: 2, measuredDays: 0 });
    const measured = run();
    expect(measured.provenance.coverage).toMatchObject({ stagesMeasured: 2, stagesColdStart: 0, measuredDays: 60 });
    const spread = (r: PredictionOk) => Date.parse(q(r, 0.95)) - Date.parse(q(r, 0.5));
    expect(spread(thin)).toBeGreaterThan(spread(measured));
  });
  it("ignores a learned speed backed by too few days", () => {
    const few = run({ workshops: [shop("w1", 100, { speed: { cut: { mu: -1, sigma: 0.01 }, stitch: { mu: -1, sigma: 0.01 } }, speedDays: { cut: 1, stitch: 1 } })] });
    expect(few.provenance.coverage.stagesMeasured).toBe(0);
    expect(q(few, 0.5) < "2027-03-25").toBe(true);       // not the 2.7x slower the one-day figure claimed
  });
  it("flags a stage with nobody assigned, and a lack of order history", () => {
    const r = run({ workshops: [shop("w1", 100, { kind: "unassigned" })] });
    expect(r.assumptions.map((a) => a.code)).toEqual(expect.arrayContaining(["no_workshop_assigned", "no_background"]));
  });
  it("warns when the workshop is shared but no other exporters' load is available", () => {
    expect(run({ workshops: [shop("w1", 100, { shared: true })] }).assumptions.some((a) => a.code === "no_shared_load")).toBe(true);
  });
  it("counts orders that are not booked yet when it has the exporter's recent rate", () => {
    const bg = (ratePerDay: number) => ({ ratePerDay, shapes: [{ quantity: 800, stages: [{ code: "cut", workshopRef: "w1" }, { code: "stitch", workshopRef: "w1" }] }] });
    const withBg = run({ workload: { own: [], shared: [], sharedWithheld: 0, background: bg(0.06) } });
    expect(withBg.provenance.coverage.backgroundUsed).toBe(true);
    expect(q(withBg, 0.85) >= q(run(), 0.85)).toBe(true);
  });
  it("says so, and gives no date, when the expected load is more than the workshop can ever clear within the horizon", () => {
    const flood = run({ workload: { own: [], shared: [], sharedWithheld: 0, background: { ratePerDay: 0.5, shapes: [{ quantity: 800, stages: [{ code: "cut", workshopRef: "w1" }, { code: "stitch", workshopRef: "w1" }] }] } } });
    expect(flood.distribution.quantiles.every((x) => x.date === null)).toBe(true);
    expect(flood.distribution.probabilityBeyondHorizon).toBeGreaterThan(0.5);
    expect(flood.assumptions.some((a) => a.code === "horizon")).toBe(true);
    expect(assess(flood, null).warnings.map((w) => w.code)).toContain("beyond_horizon");
  });
});

describe("other exporters' load, anonymous totals only", () => {
  const rows = (exporters: number, pieces = 2000) => [{ workshopRef: "w1", stage: "cut", orders: 4, pieces, exporters }];
  const shared = (r: ReturnType<typeof releaseSharedLoad>) => req({ workshops: [shop("w1", 100, { shared: true })], workload: { own: [], shared: r.released, sharedWithheld: r.withheld } });

  it("a busier shared workshop gives a later date", () => {
    const quiet = ok(predictDelivery(shared(releaseSharedLoad([])), NOW)), busy = ok(predictDelivery(shared(releaseSharedLoad(rows(4))), NOW));
    expect(q(busy, 0.5) > q(quiet, 0.5)).toBe(true);
    expect(busy.provenance.coverage.sharedStagesUsed).toBe(1);
    expect(busy.provenance.sharedLoad).toMatchObject({ released: 1, withheld: 0, minExporters: 3 });
  });
  it("withholds a figure that fewer than the minimum number of exporters stand behind, and the forecast says it is missing", () => {
    for (const n of [1, 2]) {
      const g = releaseSharedLoad(rows(n));
      expect(g.released).toEqual([]);
      expect(g.withheld).toBe(1);
      const r = ok(predictDelivery(shared(g), NOW));
      expect(r.provenance.sharedLoad).toMatchObject({ released: 0, withheld: 1 });
      expect(r.assumptions.map((a) => a.code)).toEqual(expect.arrayContaining(["no_shared_load", "shared_withheld"]));
    }
    expect(releaseSharedLoad(rows(3)).released).toHaveLength(1);
  });
  it("rounds the pieces to a bucket and never rounds a queue down to nothing", () => {
    expect(releaseSharedLoad(rows(5, 2037)).released[0]!.pieces).toBe(2050);
    expect(releaseSharedLoad(rows(5, 3)).released[0]!.pieces).toBe(50);
    expect(releaseSharedLoad([{ workshopRef: "w1", stage: "cut", orders: 2, pieces: 0, exporters: 9 }]).released).toEqual([]);
  });
  it("lets nothing but the four totals through, whatever the row carried", () => {
    const dirty = [{ workshopRef: "w1", stage: "cut", orders: 3, pieces: 1000, exporters: 4, exporterId: "acme-ltd", orgId: "x", orderCodes: ["EX-9"], buyer: "Nordball" }];
    const out = releaseSharedLoad(dirty as never).released;
    expect(Object.keys(out[0]!).sort()).toEqual(["exporters", "orders", "pieces", "stage", "workshopRef"]);
    const text = JSON.stringify(ok(predictDelivery(shared({ released: out, withheld: 0 }), NOW)));
    for (const secret of ["acme-ltd", "Nordball", "EX-9", "orgId"]) expect(text).not.toContain(secret);
  });
  it("a request whose shared figures name an exporter is refused by the contract", () => {
    expect(predictDelivery(req({ workload: { own: [], shared: [{ workshopRef: "w1", stage: "cut", orders: 3, pieces: 900, exporters: 4, exporterName: "Acme" } as never], sharedWithheld: 0 } }), NOW).status).toBe("failed");
  });
});

describe("comparing with the promise", () => {
  const promised = (date: string, over: Over = {}) => run({ ...over, scope: { orderRef: "order-1", orderCode: "EX-1", quantity: 1000, promisedShipDate: date, requestedShipDate: null } as never });

  it("reads the chance of making the promised date, exactly, off the curve", () => {
    const r = promised("2027-03-31");
    expect(r.distribution.curve.some((c) => c.date === "2027-03-31")).toBe(true);
    const a = assess(r, null);
    expect(a.probabilityOnTime).toBeGreaterThan(0.99);
    expect(a.risk).toBe("on_track");
    expect(a.review).toMatchObject({ needed: false, reasons: [] });
  });
  it("calls a promise that will almost surely be missed late, and asks for a review with the reason", () => {
    const a = assess(promised("2027-03-05"), null);
    expect(a.probabilityOnTime).toBeLessThan(0.05);
    expect(a.risk).toBe("late");
    expect(a.review.needed).toBe(true);
    expect(a.review.reasons.map((x) => x.code)).toContain("promise_unlikely");
    expect(a.slipDays).toBeGreaterThan(0);
  });
  it("calls a coin-flip at risk", () => {
    const noisy = { workshops: [shop("w1", 100, { speed: { cut: { mu: 0, sigma: 0.3 }, stitch: { mu: 0, sigma: 0.3 } }, dailySigma: 0.2, downProb: 0.1 })], options: { samples: 400, horizonDays: 120 } } as Over;
    const d = q(run(noisy), 0.5);
    const a = assess(promised(d, noisy), null);
    expect(a.probabilityOnTime).toBeGreaterThanOrEqual(0.5);
    expect(a.probabilityOnTime).toBeLessThan(0.85);
    expect(a.risk).toBe("at_risk");
    expect(a.review).toMatchObject({ needed: true });
    expect(a.review.reasons.map((x) => x.code)).toContain("promise_at_risk");
  });
  it("has nothing to review without a promise", () => {
    const a = assess(run(), null);
    expect(a).toMatchObject({ risk: "no_commitment", probabilityOnTime: null, review: { needed: false } });
  });
  it("does not ask again when nothing moved since the last prediction, and does when it got worse", () => {
    const r = promised("2027-03-05");
    const first = assess(r, null), again = assess(r, { risk: first.risk, expectedDate: first.expectedDate });
    expect(again.review.needed).toBe(false);
    expect(again.review.heldBack).toMatch(/Nothing material/);
    const worse = assess(r, { risk: "on_track", expectedDate: first.expectedDate });
    expect(worse.review.needed).toBe(true);
    expect(worse.review.reasons.map((x) => x.code)).toContain("worse_than_before");
    const moved = assess(r, { risk: "late", expectedDate: "2027-03-01" });
    expect(moved.review.reasons.map((x) => x.code)).toContain("expected_date_moved");
  });
  it("a buyer asking for an earlier date than we can promise is always a review", () => {
    const r = ok(predictDelivery(req({ trigger: { kind: "buyer_delivery_change" }, scope: { orderRef: "order-1", orderCode: "EX-1", quantity: 1000, promisedShipDate: "2027-03-31", requestedShipDate: "2027-03-06" } as never }), NOW));
    const a = assess(r, { risk: "on_track", expectedDate: a0(r) });
    expect(a.review.needed).toBe(true);
    expect(a.review.reasons.map((x) => x.code)).toContain("buyer_asked_earlier");
    expect(assess(promised("2027-03-31"), null).review.reasons.map((x) => x.code)).not.toContain("buyer_asked_earlier");
  });
  it("warns when most stages have no measured speed", () => {
    const thin = run({ scope: { orderRef: "order-1", orderCode: "EX-1", quantity: 1000, promisedShipDate: "2027-03-31", requestedShipDate: null } as never, workshops: [shop("w1", 100, { speed: {}, speedDays: {} })] });
    expect(assess(thin, null).warnings.map((w) => w.code)).toContain("thin_data");
  });
  const a0 = (r: PredictionOk) => assess(r, null).expectedDate;
});

describe("what a buyer may see", () => {
  const late = () => {
    const r = ok(predictDelivery(req({ workshops: [shop("w1", 100, { shared: true })], workload: { own: [{ ref: "order-2", quantity: 900, startDate: null, stages: stages() }], shared: [{ workshopRef: "w1", stage: "cut", orders: 3, pieces: 1500, exporters: 4 }], sharedWithheld: 0 }, scope: { orderRef: "order-1", orderCode: "EX-1", quantity: 1000, promisedShipDate: "2027-03-08", requestedShipDate: null } as never }), NOW));
    return { r, a: assess(r, null) };
  };
  it("is two dates and a status, nothing else", () => {
    const { r, a } = late();
    const e = buyerEstimate(r, a)!;
    expect(Object.keys(e).sort()).toEqual(["asOf", "confidentDate", "expectedDate", "orderCode", "promisedShipDate", "status"]);
    expect(buyerDeliveryEstimate.safeParse({ ...e, workshop: "w1" }).success).toBe(false);
    const text = JSON.stringify(e);
    for (const hidden of ["w1", "order-1", "order-2", "capacity", "speed", "exporters", "assumption"]) expect(text).not.toContain(hidden);
  });
  it("has no estimate to give when there is no promise to compare with", () => {
    const r = run();
    expect(buyerEstimate(r, assess(r, null))).toBeNull();
  });
  it("is worded from placeholders, passes the report validator, and carries no vendor", () => {
    const { r, a } = late();
    const u = buyerUpdate(buyerEstimate(r, a)!);
    expect(u.errors).toEqual([]);
    expect(u.template).not.toMatch(/\d/);                     // numbers come only from facts
    const text = renderBuyerUpdate(u.template, u.facts);
    expect(text).toContain("EX-1");
    expect(text).toMatch(/promised was \d+ March 2027/);
    expect(text.toLowerCase()).not.toMatch(/workshop|vendor|capacity|probab/);
  });
});
