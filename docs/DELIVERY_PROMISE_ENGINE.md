# Delivery Promise Engine (DPE)

> Predicts realistic completion and ship dates for each order, with confidence levels. It recomputes on every production event and gives early warning when an order is slipping.
> Pure logic lives in `packages/domain/src/dpe/*` *(planned)*, with no I/O, so it is easy to unit-test. Jobs live in `apps/worker`.
> **Status (Chunk 15):** the simulation engine exists in `packages/domain/src/dpe/` and is wired into automation, review and buyer updates: see [§9](#9-what-is-built-and-how-it-differs-from-sections-34) and [§10](#10-integration-with-automation-chunk-15-f-aut-20). Sections 1 to 8 are the original design and are kept as written.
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

---

## 9. What is built, and how it differs from sections 3 and 4

Sections 3 and 4 describe a staged plan (deterministic v1, then a probabilistic v2 over a stage DAG with a nightly `stage_stats` job). What is in the repo is the research design from the two reports, not that plan:

- **A Monte Carlo simulation** (`dpe/simulate.ts`): every workshop-stage draws one persistent speed factor per sample, each day adds its own wobble and a chance of a down day, pieces flow from stage to stage with a hand-off delay between different workshops, and a workshop shares its daily capacity between the orders waiting at that stage (processor sharing), so one exporter's order slows another's.
- **Speed learning** (`dpe/learn.ts`): empirical-Bayes estimates of each workshop-stage's real speed from *saturated* days only, shrunk toward the stage average when data is thin. A cold-start default is used until there is data, and the answer says so.
- **Unbooked work** (`Background`): orders that have not been placed yet but will arrive at the same workshops, resampled from the last 90 days.
- **Quote with promise protection** (`dpe/quote.ts`) and **allocation** (`dpe/allocate.ts`, a greedy sweep scored on the same simulated futures; an exact CP-SAT model is the planned upgrade): earlier promises keep their own confidence.
- **A synthetic backtest** (`dpe/backtest.ts`) and, since Chunk 15, the broader evaluation in §10.9.

Not built from the reports: secret sharing between two servers, differential-privacy noise and a query budget (see §10.6 for what stands in their place and its limits), CP-SAT job-shop scheduling, and the "home" extension (chunks, collection rounds). The nightly `stage_stats` table of §4 does not exist: speeds are learned on demand from finished lot stages.

## 10. Integration with automation (Chunk 15, F-AUT-20)

The engine was a library. This chapter is how the product uses it: a change in production re-runs the engine, the answer is stored with what it rests on, it is compared with what was promised, staff are asked when it matters, and a buyer is told only after they approve. **The forecast is always `dpe.predictDelivery`**: no workflow condition, rule or language model estimates a date anywhere in this path.

### 10.1 What the integration is made of

| Piece | Where |
|---|---|
| The pure prediction function: validates a typed request, runs the simulation, returns a typed result or a typed failure, never throws | `packages/domain/src/dpe/predict.ts` |
| Comparing the answer with the promise, and deciding whether a person should look | `packages/domain/src/dpe/assess.ts` |
| Withholding and rounding other companies' load | `packages/domain/src/dpe/privacy.ts` |
| The contract (zod schemas, versioned `dpe-contract/1`) | `packages/shared/src/delivery-promise.ts` |
| Collecting inputs, storing, review, the buyer gate | `apps/api/src/delivery-promise.service.ts` |
| Routes | `apps/api/src/delivery-promise.controller.ts` |
| Workflow operations | `sialtrace.delivery.*` (`packages/workflow/src/connectors/operations.ts`) |
| The automated response, one workflow per event | built-in templates `builtin:delivery-promise-*` (`packages/workflow/src/templates-delivery.ts`) |
| Evaluation | `packages/domain/src/dpe/evaluate.ts`, `npm run evaluate --workspace=@exora/domain` |

### 10.2 The service contract

`predictDelivery(request, now)` takes a `PredictionRequest` and returns a `PredictionResult`. Both are strict: an unknown field is refused, so nothing can ride along.

| Part of the request | Fields |
|---|---|
| Prediction request | `contract`, `asOf` (the day; today is still to be worked), `trigger {kind, eventId?}`, `options {samples, seed?, horizonDays, shipLagDays, holidays, levels}` |
| Order scope | `scope {orderRef, orderCode, startDate, promisedShipDate, requestedShipDate, lines[]}`. Each line: `ref`, `quantity`, `stages[] {code, workshopRef, completedQty}` in the order the work flows. |
| Production stages | the `stages` above: only `process` and `packing` stages are simulated; quality checkpoints, transfers and shipment steps are not modelled |
| Vendor capacity inputs | `workshops[] {ref, kind: vendor/section/unassigned, capacity {stage: pieces/day}, speed {stage: {mu, sigma}}, speedDays, dailySigma?, downProb?, shared}` |
| Workload information | `workload {own[] (the company's other open orders), shared[] {workshopRef, stage, orders, pieces, exporters} (anonymous totals of OTHER companies), sharedWithheld (a count), background {rate, shapes, from}}` |
| Uncertainty information | `uncertainty {handoffMedianDays, handoffSigma, coldStart, minTrustedDays}`; each workshop's `speed` and `speedDays` |
| Notes from the caller | `notes[] {code, severity, message}`, for example "capacity taken from the template" |

| Part of the result | Fields |
|---|---|
| Prediction result | `status: "ok"`, `order`, `commitment {promised, requested}` |
| Confidence / probability distribution | `distribution {samples, horizonDays, quantiles[{level, date}], curve[{date, p}], meanDate, probabilityBeyondHorizon}`. `curve` is P(shipped by that date) at up to about 60 dates and always includes the promised and requested dates. |
| Assumptions | `assumptions[] {code, severity, message}`. Warnings: `speed_unmeasured`, `no_workshop_assigned`, `no_shared_load`, `no_background`, `own_order_skipped`, `horizon`. Information: `shared_load`, `shared_withheld`, `shared_capped`, `own_orders`, `background`, `calendar`, `ship_lag`, `multi_line`, `already_complete`, `today_unfinished` |
| Model version, timestamp | `modelVersion` (`exora-dpe/<engine version>`), `predictedAt`, `asOf` |
| Provenance | `requestHash` (sha256 of the canonical request), `seed` (derived from the hash, so the same inputs give the same answer), `engine {name, version, method}`, `coverage {...}`, `sharedLoad {minExporters, released, withheld}` |
| A failure | `status: "failed"` with `failure.kind` = `invalid_input` / `insufficient_data` / `engine_error`, a message, and any assumptions. A failure is a result, stored like any other. |

### 10.3 Events: only real ones

An event is used only if the application really emits it (`docs/TRIGGERS.md`). Two were missing and now have a real source:

| What happened | Event | Real source | Who is recalculated |
|---|---|---|---|
| Production delay detected | `delivery.risk_detected` | a business rule's `raise_event` action | that order |
| Stage completed | `production.stage_completed` | DB trigger on `lot_stages` | the order of that lot stage |
| New vendor assignment | `vendor.assigned` | DB trigger on `lot_stages` | the order of that lot stage |
| Vendor capacity changed | `vendor.capacity_changed` | **new** DB trigger `vendors_emit` on `vendors.capacity_per_day` | every open order with work waiting at that vendor (20 per run by default, 50 at most; the run says if more were affected) |
| Order quantity changed | `order.quantity_changed` | **new** DB trigger `order_lines_emit` on `order_lines.quantity` | that order |
| Buyer requested a delivery change | `order.updated` with `requestedShipDate` in `changed` | DB trigger on `orders` | that order |

"Open" means confirmed, in production or ready to ship. A shipped, closed, on-hold or cancelled order has no delivery left to promise and is skipped (and a direct request for one is stored as an `invalid_input` failure).

### 10.4 The automated response, step by step

1. **Identify the affected orders** (`delivery.affected_orders`, or inside `delivery.recalculate`).
2. **Collect the authorized current inputs.** `DeliveryPromiseService.gather` reads through the tenant client, as the run-as person, who must hold `orders.read` and `vendors.read`: stage progress (sum of pieces done per stage over the order's lots), the vendor or section that holds the remaining work of each stage, its declared daily capacity, how fast it really ran in the last 180 days (the engine's own learner, one reading per merged busy period), the company's other open orders (`workload.own`), unbooked work from the last 90 days, and other companies' totals (§10.6). A vendor's legal name and phone are never selected. What cannot be measured is left out and noted: for example a vendor with no recorded capacity falls back to the order template's planned rate and the answer carries a `capacity_from_template` warning.
3. **Request the prediction** (`delivery.recalculate`). 400 samples by default.
4. **Store the prediction with its provenance** in `delivery_predictions` (append-only, row-level security, idempotent on a key). Failed attempts are stored too.
5. **Compare with the existing commitment**: `P(shipped by the promised date)`, the expected (median) and the 85% date, and a risk of `on_track` (≥ 0.85), `at_risk` (0.5 to 0.85), `late` (< 0.5) or `no_commitment`.
6. **Decide whether review is needed** (`assess`, in the engine package, not in the workflow):

| Reason | When |
|---|---|
| `promise_unlikely` | risk is `late` |
| `promise_at_risk` | risk is `at_risk` |
| `worse_than_before` | the risk got worse than the previous prediction |
| `expected_date_moved` | the expected date moved by 2 or more calendar days, and the order is not on track |
| `buyer_asked_earlier` | the trigger is a buyer delivery change, the buyer's requested date is set, and the date we are 85% confident of is later than it |
| `no_previous_prediction` | informational, added when there is no earlier prediction and the risk is not on track; it never triggers a review by itself |

   To avoid asking twice, a prediction with the same risk and a move under 2 days is *held back* ("Nothing material has changed since the last prediction"). Warnings that never trigger a review but are always shown: `thin_data` (fewer than half the stages have measured speeds) and `beyond_horizon` (the horizon was too short to name a date).
7. **Request authorized staff approval** (`delivery.request_review`): a `delivery_date_change` approval for the order (assignee: a manager; one open per order, so a second request joins the open one), whose payload names the prediction and the held buyer draft and whose summary gives the reasons and the chance of making the promised date. The requester needs `approvals.request`; whoever decides needs the permission the approval center demands for that kind (`orders.write`).
8. **Publish the buyer update only after appropriate approval** (`delivery.publish_update`): see §10.7.

### 10.5 What is stored

`delivery_predictions` (one row per answer, never updated or deleted): order, status, trigger and event id, idempotency key, who asked, model version, `asOf`, `predictedAt`, request hash, expected date, 85% date, promised date, probability of on-time, risk, whether review is needed, failure kind, the full `input` and `result` as JSON, and the `assessment`. `workshop_load_snapshots`: each company's own waiting work per shared workshop and stage (two numbers). See [DATA_MODEL.md](DATA_MODEL.md).

Because the request hash and seed are stored, an old answer can be re-derived from its stored input, and an old answer is never changed when the model changes: a new model version produces a new row.

### 10.6 Privacy of shared workshop load

What the reports ask for: forecasts that reflect that several exporters queue at the same workshops, without any exporter learning another's orders, volumes or customers. What is built, and where it stops:

| Control | How it works | Test |
|---|---|---|
| Tenant isolation | every read of company data goes through the tenant client; the two new tables have row-level security forced | `packages/db/test/delivery.test.ts`, `apps/api/test/delivery-promise.test.ts` |
| A shared workshop is named only by a code | `vendors.workshop_key`, set by the exporter (for example `sialkot-unit-17`). Only this code links two companies' data. | |
| Each company publishes two numbers | for each of its shared workshops and stages: how many of its orders and how many pieces are waiting. No order id, customer, price or date. | |
| Others' load is read through one database function | `shared_workshop_load(org, keys, since, min)` excludes the caller's company, takes each company's latest recent snapshot, sums, and **returns nothing for a workshop-stage with fewer than 3 companies behind the total**. The table itself is closed to ordinary queries (a policy that opens only inside that function). | `delivery.test.ts`: sums, minimum, stale, other workshop, closed before and after |
| Rounding | released pieces are rounded to the nearest 50 (and are at least 50) | `predict.test.ts` |
| An allow-list on the way in | `releaseSharedLoad` copies only `workshopRef`, `stage`, `orders`, `pieces`, `exporters`; the contract is strict | |
| Nothing echoed back | the stored input and result contain no other company's id, email, vendor id, customer id or workshop code | `delivery-promise.test.ts` |
| The buyer sees an allow-list | `buyerEstimate` builds the buyer's view field by field: order code, status, expected date, 85% date, promised date, as-of. No vendor, workshop, capacity, probability or worker. The message is worded from placeholders and passes the report validator (no typed numbers, no vendor names). | `predict.test.ts`, `delivery-promise.test.ts` |
| Vendor identity | vendor `legalName` and `contactPhone` are never read by the collector; vendors appear in the engine request only by id | |

**Limits, stated plainly.** This is aggregate-only release with a minimum group size and rounding. It is **not** the two-server secret sharing, differential-privacy noise and query budget the research design proposes. Known weaknesses: the workshop code is self-declared (a company could claim another's code to read its neighbours' totals, though never below three companies and never in detail); nothing limits how often a company queries, so repeated queries while changing its own published numbers could narrow down a total; a total made of three companies can still leak the dominant one's volume if the other two are tiny (rounding blunts this, it does not remove it); and the snapshot is only as honest as each company's own data. The database policy that opens the load table is switched on by a session setting that only `shared_workshop_load()` sets: it protects against mistakes in application queries, not against someone who can run arbitrary SQL as the application's database role. These are listed in [GAP_ANALYSIS.md](GAP_ANALYSIS.md) section 9.

### 10.7 The buyer update gate

`requestReview` drafts a `Report` (kind `delay`, status `pending_approval`) with the buyer's message, but nothing is queued for the buyer: the report is released only by `publishUpdate`, which refuses unless **all** hold:

1. the caller holds `reports.approve`;
2. the approval exists in this company, is of kind `delivery_date_change` about an order, and its status is exactly `approved` (not pending, rejected, sent back, expired or cancelled);
3. the person who approved it is still an active member who holds `reports.approve` now;
4. the approval names a prediction of this order, and a draft that belongs to that prediction and to this order's buyer;
5. no newer prediction has changed the risk or moved the expected date by 2 or more days since (otherwise: "review the new one");
6. the draft has not been rejected.

Then `ReportsService.approve` queues one delivery per channel the buyer has switched on, and a second release is a replay that queues nothing. In the workflow, `delivery.publish_update` runs as the person who published the workflow; if they may not approve buyer messages the run fails and nothing is sent.

### 10.8 API and workflow operations

| Route | Permission | |
|---|---|---|
| `GET /v1/orders/:id/delivery-predictions` | `orders.read` | stored predictions, newest first |
| `POST /v1/orders/:id/delivery-predictions` | `orders.read` (and `vendors.read` in the service) | predict now, trigger `manual` |
| `GET /v1/delivery-predictions/:id` | `orders.read` | one prediction with its full inputs and result |
| `POST /v1/delivery-predictions/review` | `approvals.request` | ask staff to review a prediction |
| `POST /v1/delivery-predictions/publish` | `reports.approve` | release the buyer update of an approved review |

Operations (`sialtrace.delivery.*`): `affected_orders` (read), `recalculate` (write: stores predictions, changes no order, tells no buyer), `request_review` (write, `approvals.request`), `publish_update` (write, `reports.approve`, gated by the approval as in §10.7). A rehearsal ("Play", shadow runs) of the write operations returns an empty result and stores nothing.

The seven built-in templates (never switched on by the platform; a person copies and publishes one): one per event in §10.3 (each recalculates, then asks staff if `reviewCount > 0`, ends as failed if any order could not be predicted, and sends nothing to the buyer) and `Delivery promise: release the approved buyer update` (starts on `approval.decided` for an approved `delivery_date_change` raised by this feature, calls `publish_update`). Publishing the last one is what lets an approval reach the buyer automatically; without it staff can use the route above.

### 10.9 Evaluation (research approach preserved)

`packages/domain/src/dpe/evaluate.ts` scores the engine against the baselines the reports name, on the same synthetic worlds as the earlier backtest (it reproduces `backtest.ts`'s numbers exactly for the methods they share; a test checks this).

| Method | What it is |
|---|---|
| `exporter-quote` | the exporter's own quote: quantity over the slowest declared stage, a day per hand-off, a flat 20% cushion |
| `fixed-lead` | one standard lead time for every order: the 90th percentile of finished orders so far (30 working days until three have finished) |
| `deterministic-plan` | a finite-capacity plan at declared capacity, first come first served, one number per stage, no uncertainty, no learning |
| `deterministic-learned` | *(an extra, harder baseline)* the same plan at the median measured speeds |
| `engine-no-load` | the engine **without vendor-load information**: learned speeds, but no workload at all |
| `engine-alone` | the engine with the exporter's own orders only (no sharing between companies) |
| `engine-shared` | the engine with every company's load at the shared workshops |

Metrics: promise **hit rate** and lead time; **prediction error** (MAE, RMSE, signed bias, in working days); **CRPS** (a score for the whole distribution; for a single-number method it equals the absolute error); **probability calibration** (promised at q, came true at least q of the time, at ten levels; mean absolute gap = ECE; coverage of the central 80% interval; the Brier score of "done by the exporter's own quote" and its reliability bins); and **data coverage** (share of workshop-stages with measured speeds, measured days, how often another company had work at the same workshops, whether a date could be named at all). `observationRate` thins the history the forecaster is allowed to see, to measure what incomplete history costs.

Run it (a few minutes; every number comes from running it):

```bash
npm run evaluate --workspace=@exora/domain
```

**What was run (23 December 2026, seeds 1 to 8, 14 orders per world, 112 quotes per method, confidence 0.9, 6 workshops, 3 exporters). These are synthetic worlds, not Sialkot history, and they show how the methods behave when the model's own assumptions hold, nothing more.**

| Method | Hit | Mean lead (days) | MAE | RMSE | Bias | CRPS | ECE | Cov. 80% | Brier |
|---|---|---|---|---|---|---|---|---|---|
| exporter-quote | 12% | 41.0 | 4.9 | 7.1 | -4.9 | 4.9 | | | |
| fixed-lead | 83% | 52.1 | 8.5 | 10.4 | 6.2 | 8.5 | | | |
| deterministic-plan | 0% | 38.1 | 7.8 | 9.5 | -7.8 | 7.8 | | | |
| deterministic-learned | 8% | 42.3 | 3.6 | 5.0 | -3.6 | 3.6 | | | |
| engine-no-load | 85% | 48.3 | 2.5 | 4.0 | 0.0 | 2.0 | 0.19 | 65% | 0.09 |
| engine-alone | 98% | 59.7 | 3.9 | 7.3 | 2.9 | 3.0 | 0.28 | 68% | 0.10 |
| engine-shared | 99% | 59.1 | 3.9 | 6.9 | 3.2 | 3.0 | 0.29 | 69% | 0.09 |

Calibration of `engine-shared` (promised at q, came true): 10% to 53%, 30% to 74%, 50% to 86%, 70% to 92%, 90% to 99%. Data coverage: the engine could name a date for all 112 quotes; 89% of the workshop-stages used had measured speeds (17.8 measured days on average); another company had open work at the same workshops for 92% of quotes. With less history shown to the engine (hit / MAE of `engine-shared` at 100%, 50%, 20%, 5%, 0% of observed days kept): 98% / 2.9, 98% / 3.5, 97% / 4.9, 95% / 3.4, 92% / 2.4 days (5 worlds, 12 orders each; the error does not rise steadily as history is removed, and at 0% it is lowest, with the best ECE and 92% coverage; one possible reading, not tested, is that the engine's wide cold-start spreads suit this world).

**How to read it, honestly:**

- Every single-number method misses its own promise most of the time: the exporter's quote, the plan at declared capacity and the plan at measured speeds each came true for 0% to 12% of orders, because they promise the typical case. `fixed-lead` mostly holds (83%) but is imprecise (MAE 8.5 days) and gives a longer lead than `engine-no-load` (52.1 against 48.3 days) for a lower hit rate (83% against 85%).
- **The engine's probabilities are not calibrated: its dates are too late.** For `engine-shared`, a date promised at a given level came true more often than that level at every level: 53% at 10%, 86% at 50%, 99% at 90%. The gap is 43 points at the low end and 9 at the high end, and the median is 3.2 working days late (bias). So a buyer gets a safe date, but a later one than the engine's own probabilities say is needed. The central 80% interval held 69% of outcomes, below its nominal 80%; that is what a distribution displaced late would do, but we did not measure which side the misses fell on, so that reading is untested. `engine-no-load` has no bias (0.0) and still shows ECE 0.19 and 65% coverage, so its spread is not right either; its calibration table was not printed. The cause of either was not investigated.
- **In this synthetic world, load information did not make the point forecast better.** `engine-no-load` had the smallest error (MAE 2.5, bias 0.0) and the best CRPS (2.0); adding the company's own orders and then everyone's (`engine-alone`, `engine-shared`) made the median later and the error larger (MAE 3.9). Sharing across companies is not better than own-load alone here (identical MAE and CRPS; hit 99% against 98%, with a lead 0.6 days shorter). We have *not* shown that sharing helps. One possible reason, not tested: the unbooked-work and cold-start terms add pessimism that the true future does not have. This is the first thing to examine with real data.
- A harder deterministic baseline (`deterministic-learned`, MAE 3.6) is at least as accurate as the shared engine in this world (MAE 3.6 against 3.9), and a single date has no probability to act on: its promises are missed 92% of the time. What the distribution adds is a date that comes true at a stated rate; calibrating that rate is not yet achieved.
- Nothing here is a claim about real workshops. Real history replaces the generator by passing real taps to the same scoring code; until then the pass marks in the reports remain unmeasured.

### 10.10 Not built, and known limits

- **Real-history evaluation.** No pilot data exists, so nothing has been scored on real orders. The numbers above are the instrument's output on generated worlds.
- **Calibration.** The engine's forecast is conservative in the synthetic evaluation (§10.9). It has not been tuned.
- **Privacy.** See §10.6: no secret sharing, no noise, no query budget; workshop codes are self-declared.
- **Stage model.** Only `process` and `packing` stages are simulated. Quality checkpoints, rework loops and shipment steps are not. A stage with no vendor or section is simulated at the template's planned rate, as an unnamed workshop.
- **Speed learning from lots.** The record holds when a lot stage started and finished and how many pieces it passed, not daily taps, so one reading is made per merged busy period and daily wobble is not learned (a default is used). Finer taps would improve it.
- **Workflows cannot repeat steps yet** (the engine does not run Repeat nodes), so one event is one run; a vendor capacity change recalculates up to 20 orders per run and says if more were affected.
- **Review expiry.** An approval nobody answers expires as the approval center decides; nothing is sent.
- **The running worker must be restarted** to load the new operations and templates.
- **Predictions accumulate.** One row per event per order; there is no retention job yet.

### 10.11 Tests

| Area | File |
|---|---|
| Hashing, contract, typed failures, late production, capacity and quantity, missing and thin data, shared-load gate, commitment comparison, buyer view, multi-line, booking history | `packages/domain/src/dpe/predict.test.ts` (43) |
| Scoring rules, deterministic baseline, evaluation structure, agreement with the backtest | `packages/domain/src/dpe/evaluate.test.ts` (14) |
| Tables, RLS, append-only, idempotency, `shared_workshop_load`, the two new events | `packages/db/test/delivery.test.ts` (10) |
| Storing, late production, vendor workload, capacity, quantity, buyer change, missing data, failed predictions, review, the buyer gate, privacy, the real engine and worker running the templates | `apps/api/test/delivery-promise.test.ts` (36) |
| Event catalog, built-in templates validate and play | `packages/workflow` (existing suites) |

