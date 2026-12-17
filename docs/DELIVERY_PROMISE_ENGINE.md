# Delivery Promise Engine (DPE)

> Predicts realistic completion and ship dates for each order, with confidence levels. It recomputes on every production event and gives early warning when an order is slipping.
> Pure logic lives in `packages/domain/src/dpe/*` *(planned)*, with no I/O, so it is easy to unit-test. Jobs live in `apps/worker`.
> Related: [FEATURES.md §9](FEATURES.md#9-delivery-promise-engine-f-dpe) · [DATA_MODEL.md §2.5](DATA_MODEL.md#25-delivery-promise-engine)

---

## 1. Why

Sialkot exporters often promise dates by gut feeling, and with outsourced stages they can't see a slip coming. The DPE turns the data that is already being collected (stage progress, vendor speed, issues) into:

- a **promise** at confirmation ("we can ship by 15 March with 85% confidence"),
- a **live ETA** during production,
- a **risk status** that names the cause ("Stitching at Vendor B is running 40% slower than usual").

## 2. Inputs

| Input | Source |
|---|---|
| Order stage DAG, quantities per lot | `order_stages`, `lots` |
| Current progress per lot-stage | `lot_stages` (running totals) |
| Assignee per lot-stage (section or vendor) | `lot_stages.section_id / vendor_id` |
| Throughput rates (pcs/day) and setup/transfer delays | `stage_stats` (learned), falling back to template defaults |
| Capacity and current load of each section or vendor | `sections.capacity_per_day`, `vendors.capacity_per_day`, other open lot-stages |
| Calendar | Working days (Fri half-day/Sunday off configurable per org), public holidays in Pakistan, Eid closures |
| Open issues | `issues` (severity adds a delay distribution) |

## 3. Algorithm

### v1: deterministic (Must, P3)

1. For each lot, walk its stage DAG in topological order.
2. Remaining work for a lot-stage: `remaining = qty_in_expected − qty_done − qty_rejected`.
3. Duration = `setup_days + remaining / effective_rate`, where `effective_rate = min(rate_p50, capacity_share)`. `capacity_share` is the assignee's capacity divided by the number of active lot-stages it holds.
4. Add a transfer delay for `transfer` stages (vendor dispatch/receive), from stats or a default of 1 day.
5. Stages can start once their predecessors are done. A **pipeline overlap** option lets a stage start when a predecessor is ≥ X% done (default off).
6. Order completion = the latest lot's packing completion. Ship date = completion + the shipment stage buffer.
7. Convert working days to calendar dates with the org calendar.
8. **Critical path:** the chain of lot-stages that decides the final date. The first incomplete step on it is reported as the cause.

### v2: probabilistic (Should, P5)

- Each `(scope, stage_code, category)` has an empirical rate distribution from history. Use a lognormal fit, or bootstrap samples when n ≥ 15. Shrink toward org-level and then template defaults when n is small (simple hierarchical fallback).
- **Monte Carlo:** 1,000 runs. Each run samples rates, setup and transfer delays, and issue delays, then runs the v1 scheduler. Result: the distribution of completion dates → **P50, P85, P95**.
- Performance target: < 1 s per order. Vectorise and cap the DAG size; typical orders have ≤ 20 lots × 10 stages.

### Risk classification

| Status | Rule |
|---|---|
| `on_track` | P85 ≤ promised date |
| `at_risk` | P50 ≤ promised date < P85 |
| `late` | promised date < P50, or the promised date has passed and the order isn't shipped |

A status change emits `dpe.risk_changed`. The cause is the critical stage and assignee, together with the observed-vs-expected rate ratio.

## 4. Learning stage statistics

- **Nightly job** `nightly-refit-stats` aggregates completed lot-stages into `stage_stats`. For each scope (org, vendor, section) it stores `rate = qty / active_working_days` and the setup delay (assignment → first progress).
- Outliers (e.g. a stage left open over Eid) are winsorised at P5/P95.
- **Cold start:** template defaults × an org multiplier the exporter sets during onboarding ("our stitching is usually faster/slower").

## 5. Outputs

```json
{
  "orderId": "…",
  "computedAt": "2027-02-10T10:02:11Z",
  "p50": "2027-03-09", "p85": "2027-03-14", "p95": "2027-03-18",
  "promised": "2027-03-15",
  "risk": "on_track",
  "critical": { "stageCode": "STITCH_MACHINE", "assignee": { "type": "vendor", "id": "…" }, "rateRatio": 0.82 },
  "explanation": [
    "Stitching is at 60% overall.",
    "Vendor B is running at 82% of its usual speed.",
    "3 lots are still waiting for bladder insertion."
  ]
}
```

- Buyers see only `p50/p85`, `risk` and a non-identifying explanation (see [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md)).
- Each recompute stores a `promise_snapshot`. The order page shows a sparkline of how the ETA has moved.

## 6. Extensions

- **What-if (C):** run the simulation with changed assignments, extra shifts or a lot split, and compare P85.
- **Quote helper (C):** before confirming a new order, simulate it together with the current load, then suggest the earliest P85 date and what it would do to existing promises.

## 7. Evaluation (for the defence)

- **Backtest:** replay completed orders event by event. At 25/50/75% progress, record the predicted P50/P85 and compare it with the actual date.
- **Metrics:** MAE (days) of P50; **calibration**, i.e. how often the actual date is ≤ P85 (target ≈ 85%); and the **lead time of risk flags** (days between the first `at_risk` and the actual late shipment).
- **Baselines:** the exporter's original promise (gut feeling) and template-only v1.
- Use synthetic data from the simulator (with configurable vendor slowdowns) plus real pilot history.

## 8. Tests to write first (TDD-friendly)

- A single lot with a linear pipeline gives the exact expected date.
- Weekends and holidays are skipped.
- Two lots share a vendor with limited capacity, so the second one finishes later.
- A slow vendor makes the risk change from `on_track` to `at_risk` and names that vendor as the cause.
- A DAG with parallel stages gives the right critical path.
- The same seed always gives the same Monte Carlo result (deterministic tests).
