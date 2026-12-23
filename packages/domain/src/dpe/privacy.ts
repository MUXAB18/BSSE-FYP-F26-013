import { SHARED_LOAD_MIN_EXPORTERS, type SharedLoadInput } from "@exora/shared";

/**
 * The privacy gate for workshop load that belongs to other exporters (docs/TRACEABILITY_PRIVACY.md, ADR-041).
 *
 * The research reports ask for "private probabilistic capacity promising": an exporter gets a probability curve that already
 * accounts for the queue other exporters have at the same workshop, and learns nothing about whose queue it is or what is in it.
 * The full design in the reports (two-server secret sharing, differential-privacy noise, a query budget) is NOT built; see
 * docs/GAP_ANALYSIS.md. What is built, and enforced here and again in the database function that feeds this one, is the
 * minimum that stops the obvious leaks:
 *
 *  1. Aggregate only. Rows arrive as one total per workshop and stage (orders, pieces, exporters). Per-exporter figures never
 *     reach this code.
 *  2. A minimum number of different exporters behind every figure. Below it the figure is withheld, not shown small.
 *  3. Generalised. Pieces are rounded to a bucket (never down to nothing), so a single order appearing or leaving cannot be
 *     read from the change.
 *  4. Anonymous by construction. The output type has no field for a name, an exporter or an order.
 *
 * What it does not do: stop an exporter who can change their own load and re-query many times from inferring a little about the
 * rest. That needs the query budget and noise of the full design.
 */
export interface SharedLoadPolicy {
  /** Fewest different other exporters that must stand behind a figure before it may be released. */
  minExporters: number;
  /** Pieces are rounded to the nearest multiple of this. */
  pieceBucket: number;
}
export const DEFAULT_SHARED_POLICY: SharedLoadPolicy = { minExporters: SHARED_LOAD_MIN_EXPORTERS, pieceBucket: 50 };

/** One workshop-stage total across OTHER exporters, as the database function returns it. Anything else on the row is ignored. */
export interface SharedLoadAggregate { workshopRef: string; stage: string; orders: number; pieces: number; exporters: number }

export interface ReleasedSharedLoad {
  released: SharedLoadInput[];
  /** How many figures were held back because too few exporters stand behind them. A count only. */
  withheld: number;
}

export function releaseSharedLoad(rows: readonly SharedLoadAggregate[], policy: SharedLoadPolicy = DEFAULT_SHARED_POLICY): ReleasedSharedLoad {
  const bucket = Math.max(1, Math.floor(policy.pieceBucket)), min = Math.max(1, Math.floor(policy.minExporters));
  const released: SharedLoadInput[] = [];
  let withheld = 0;
  for (const r of rows) {
    if (!(r.orders >= 1) || !(r.pieces > 0)) continue;                   // nothing waiting: nothing to say
    if (!(r.exporters >= min)) { withheld++; continue; }                  // too few exporters: could be read as one company's queue
    const pieces = Math.max(bucket, Math.round(r.pieces / bucket) * bucket);
    // Copy field by field: whatever else the row carried (ids, names) does not survive.
    released.push({ workshopRef: r.workshopRef, stage: r.stage, orders: Math.min(Math.floor(r.orders), pieces), pieces, exporters: Math.floor(r.exporters) });
  }
  return { released, withheld };
}
