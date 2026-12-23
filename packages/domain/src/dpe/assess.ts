import {
  buyerDeliveryEstimate, reviewPolicy,
  type Assessment, type BuyerDeliveryEstimate, type PredictionOk, type ReviewPolicy, type Risk,
} from "@exora/shared";
import { render, validateReport, type FactPack } from "../reports";

/**
 * Comparing a prediction with what was promised, and deciding whether a person should look (docs/DELIVERY_PROMISE_ENGINE.md §10.4).
 * Pure and deterministic: the same prediction and the same earlier prediction always give the same verdict, and every verdict comes
 * with the reasons in words. The probabilities come from the engine; this file only reads them.
 */
const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const RANK: Record<Risk, number> = { no_commitment: 0, on_track: 1, at_risk: 2, late: 3 };

/** What the comparison needs to remember about the prediction before this one. */
export interface PreviousPrediction { risk: Risk; expectedDate: string | null }

/** P(ready by the end of `date`), read from the curve: the last point at or before it (exact when the date is on the curve, which the promised and requested dates always are). */
export function probabilityByDate(result: PredictionOk, date: string): number {
  let p = 0;
  for (const c of result.distribution.curve) { if (c.date <= date) p = c.p; else break; }
  return p;
}
export function quantileDate(result: PredictionOk, level: number): string | null {
  const at = result.distribution.quantiles.find((q) => Math.abs(q.level - level) < 1e-9);
  if (at) return at.date;
  const above = result.distribution.quantiles.filter((q) => q.level > level).sort((a, b) => a.level - b.level)[0];   // the next level up is the safe reading
  return above ? above.date : null;
}

export function classify(p: number, policy: ReviewPolicy): Exclude<Risk, "no_commitment"> {
  return p >= policy.onTrackAtLeast ? "on_track" : p < policy.lateBelow ? "late" : "at_risk";
}

export function assess(result: PredictionOk, previous: PreviousPrediction | null, policyInput: Partial<ReviewPolicy> = {}): Assessment {
  const policy = reviewPolicy.parse(policyInput);
  const { promisedShipDate: promised, requestedShipDate: requested } = result.commitment;
  const expected = quantileDate(result, 0.5), confident = quantileDate(result, policy.confidentLevel);
  const pOnTime = promised ? probabilityByDate(result, promised) : null;
  const risk: Risk = pOnTime === null ? "no_commitment" : classify(pOnTime, policy);
  const slip = promised && confident ? daysBetween(promised, confident) : null;
  const moved = previous?.expectedDate && expected ? daysBetween(previous.expectedDate, expected) : null;
  const pct = (p: number) => `${Math.round(p * 100)}%`;
  const reasons: Assessment["review"]["reasons"] = [];

  if (risk === "late") reasons.push({ code: "promise_unlikely", message: `The chance of being ready by the promised date is ${pct(pOnTime!)}, below the ${pct(policy.lateBelow)} line.` });
  else if (risk === "at_risk") reasons.push({ code: "promise_at_risk", message: `The chance of being ready by the promised date is ${pct(pOnTime!)}, below the ${pct(policy.onTrackAtLeast)} needed to call it on track.` });
  if (previous && RANK[risk] > RANK[previous.risk] && risk !== "no_commitment") reasons.push({ code: "worse_than_before", message: `The outlook got worse: it was ${previous.risk.replace("_", " ")}, it is now ${risk.replace("_", " ")}.` });
  if (risk !== "on_track" && risk !== "no_commitment" && moved !== null && moved >= policy.materialMoveDays) reasons.push({ code: "expected_date_moved", message: `The expected ready date moved ${moved} day(s) later since the last prediction.` });
  const buyerAsked = result.provenance.trigger.kind === "buyer_delivery_change" && !!requested && !!confident && confident > requested;
  if (buyerAsked) reasons.push({ code: "buyer_asked_earlier", message: `The buyer asked for ${requested}; we are confident of ${confident}, which is later.` });
  if (!previous && risk !== "on_track" && risk !== "no_commitment") reasons.push({ code: "no_previous_prediction", message: "There is no earlier prediction to compare with." });

  // A later prediction that says the same thing as the last one is not news: it would send the same review to the same people again.
  const same = !!previous && previous.risk === risk && (moved === null || Math.abs(moved) < policy.materialMoveDays);
  const concerning = reasons.some((r) => r.code !== "no_previous_prediction");
  let heldBack: string | null = null, needed = concerning;
  if (needed && same && !buyerAsked) { needed = false; heldBack = "Nothing material has changed since the last prediction, so no new review is asked for."; }

  const c = result.provenance.coverage, share = c.stages ? c.stagesMeasured / c.stages : 0;
  const warnings: Assessment["warnings"] = [];
  if (share < policy.thinDataBelow) warnings.push({ code: "thin_data", severity: "warning", message: `Only ${c.stagesMeasured} of ${c.stages} stage(s) have measured speeds. Treat the dates as wide estimates.` });
  if (result.distribution.probabilityBeyondHorizon > 0.05) warnings.push({ code: "beyond_horizon", severity: "warning", message: "Some simulated futures did not finish within the horizon." });

  return {
    commitment: { promisedShipDate: promised, requestedShipDate: requested },
    expectedDate: expected, confidentDate: confident, probabilityOnTime: pOnTime, risk, slipDays: slip,
    previous: previous ? { risk: previous.risk, expectedDate: previous.expectedDate, movedDays: moved } : null,
    review: { needed, reasons, heldBack }, warnings,
  };
}

// ============================================================================================================== buyer

/**
 * The buyer's view of a prediction: an allow-list, not a filter (AGENTS.md rule 2). Built field by field from the two dates and the
 * status, so nothing else can come along, then parsed strictly. Returns null when there is nothing honest to say (no promise to
 * compare with, or no date within the horizon).
 */
export function buyerEstimate(result: PredictionOk, a: Assessment): BuyerDeliveryEstimate | null {
  if (a.risk === "no_commitment" || !a.expectedDate) return null;
  return buyerDeliveryEstimate.parse({
    orderCode: result.order.code, status: a.risk, expectedDate: a.expectedDate, confidentDate: a.confidentDate,
    promisedShipDate: a.commitment.promisedShipDate, asOf: result.asOf,
  });
}

const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/**
 * The buyer update as a template with placeholders and the facts that fill them: the report pipeline's own format, so its validator
 * (no typed numbers, no unknown facts, no vendor names) runs on it and a person approves the exact wording. No model writes any of it.
 */
export function buyerUpdate(e: BuyerDeliveryEstimate): { template: string; facts: FactPack; errors: string[] } {
  const facts: FactPack = { orderCode: e.orderCode, expectedDate: longDate(e.expectedDate), ...(e.confidentDate ? { confidentDate: longDate(e.confidentDate) } : {}), ...(e.promisedShipDate ? { promisedDate: longDate(e.promisedShipDate) } : {}) };
  const parts = e.status === "on_track"
    ? [`Update on order {{orderCode}}: it is on track. We expect it to be ready to ship around {{expectedDate}}`, e.confidentDate ? `, and by {{confidentDate}} at the latest` : "", e.promisedShipDate ? `. The date we promised was {{promisedDate}}.` : "."]
    : [`Update on order {{orderCode}}: our current estimate is that it will be ready to ship around {{expectedDate}}`, e.confidentDate ? `, and by {{confidentDate}} at the latest` : "", e.promisedShipDate ? `. The date we promised was {{promisedDate}}, and we want you to hear about the difference from us as early as possible.` : "."];
  const template = `${parts.join("")} We will keep you informed.`;
  return { template, facts, errors: validateReport(template, facts, []) };
}
export { render as renderBuyerUpdate };
