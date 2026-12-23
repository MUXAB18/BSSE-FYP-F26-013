# Analytics and process intelligence (Chunk 16, F-ANA-01)

What the product measures about itself and about the business it tracks, how each number is counted, and what it cannot say. Everything here is counted from stored records. Nothing is assumed, and nothing in the app writes numbers from a language model.

Code: formulas in `packages/domain/src/analytics/` (pure, no I/O), the catalogue and rules in `packages/shared/src/analytics.ts`, SQL and service in `apps/api/src/analytics.rollup.ts` and `analytics.service.ts`, routes in `analytics.controller.ts`, console page `apps/web/src/features/automation/intelligence.tsx` (`/automation/intelligence`).

## 1. Two kinds of performance, kept apart

| | Automation performance | Business process performance |
|---|---|---|
| Question | What did the automation engine do? | What happened to orders, stages, vendors, payments? |
| Counted from | `workflow_executions`, `automation_jobs`, `automation_approvals`, `dead_letter_jobs` | `lot_stages`, `lots`, `orders` events, `invoices`, `reports`, `approval_requests` |
| Metric ids | `auto.*` | `proc.*` |
| Dashboard | Automation | Production, Vendors, Delivery, Buyers, Approvals |

A workflow can succeed 100% of the time while production runs late, and the other way round. The Automation dashboard never shows a `proc.*` figure. Approval *turnaround* (people) is listed on both sides on purpose: `auto.approval_turnaround` is about workflow approval steps, `proc.buyer_approval_turnaround` about buyers.

## 2. How a figure is labelled

Every number carries a **basis**:

- **exact**: counted or averaged from the stored records.
- **estimated**: a median or percentile read off a histogram (section 5). Within about 19% of the values at that rank. `exact=1` on the automation dashboard computes the exact median from the records instead (up to 93 days).
- **derived**: depends on a plan or on today's value of a field, not on a recorded deadline (section 4).

It also carries `n`, the number of records behind it, so a rate over three records does not look like a rate over three thousand. A figure with no records is `null` (shown as "–"), never `0%`.

## 3. Days and time zones

A day is a calendar day in the **company's time zone** (`organisations.timezone`, default `Asia/Karachi`, an IANA name, changed with `PUT /v1/analytics/timezone`, owner only). `from` and `to` are whole days, both included (`YYYY-MM-DD`). A period is at most 366 days. A `to` after today is shortened to today and the response says so. Daylight saving is handled (a day can be 23 or 25 hours). Changing the time zone clears the rollup, which is rebuilt on the next request. Today is partial until it ends and the response says so.

## 4. Metric formulas

The exact wording is in `METRICS` (`GET /v1/analytics/metrics`); this is the same list.

### 4.1 Automation (`auto.*`)

Rehearsal (`shadow`) executions are never counted. An execution belongs to the day it was **created**.

| Metric | Formula |
|---|---|
| Total executions | count of executions created in the period |
| Successful | status `COMPLETED` |
| Failed | status `FAILED` or `TIMED_OUT` |
| Success rate | successful / (successful + failed). Cancelled and still-running executions are not in the denominator, so success rate + failure rate = 1 |
| Failure rate | failed / (successful + failed) |
| Retry rate | executions with at least one job that ran more than once (`automation_jobs.attempts > 1`) / total |
| Recovery rate | retried executions that ended `COMPLETED` / retried executions that have finished |
| Average execution time | sum(`finished_at - started_at`) / count, over finished executions with both times |
| Median execution time | 50th percentile of the same values (**estimated**, or exact with `exact=1`) |
| Queue waiting time | mean of (`job.started_at - job.available_at`) over jobs that started (a retry delay counts as waiting, because the job is available again only after it) |
| Manual intervention rate | executions that asked a person (an approval step) or whose dead-lettered job a person resolved / total. A designed-in approval step still counts |
| Approval turnaround | mean of (`decided_at - created_at`) over automation approvals that were approved or rejected. Expired and cancelled ones are counted separately |

### 4.2 Business process (`proc.*`)

| Metric | Formula | Basis |
|---|---|---|
| Stage duration | mean of (`completed_at - started_at`) over finished lot stages, by stage code. Calendar hours | exact |
| Production cycle time | per lot, latest stage completion - earliest stage start, for lots whose stages are all done or skipped; reported as the mean, on the day of the last completion | exact |
| Order throughput | orders that moved to `shipped`, on the day of the move (from the `order.shipped` events) | exact |
| Vendor delay frequency | vendor stages longer than expected + 1 day grace / vendor stages that can be judged. Expected days = quantity in / planned rate per day | derived |
| Stage delay frequency | the same, by stage code | derived |
| Bottleneck frequency | per finished lot with at least two timed stages, the longest stage is the bottleneck (ties: the earlier one). Frequency = lots where this stage was it / such lots | derived |
| SLA compliance | requests decided at or before their recorded deadline / requests with a deadline that were decided or expired. A workflow approval's deadline is `due_at`, an approval-center request's is `expires_at`; a request with none is not in it | exact |
| On-time delivery | orders shipped on or before `promised_ship_date` / shipped orders that have a promise (days compared in the company's zone) | derived |
| Evidence verification turnaround | mean of (`decided_at - created_at`) over `evidence_verification` requests | exact |
| Buyer approval turnaround | the same over `buyer_approval` requests | exact |
| Milestone payment timeliness | invoices paid in full on or before `due_date` / invoices that are paid in full or past due. Paid = receipts that are not voided add up to the invoice amount; date paid = the receipt that completed it | exact, counted live |

Also shown, because the records support them: reject rate per vendor (pieces rejected / pieces in), report approval time, sent rate and send time per channel, expired approvals, late shipments, and the open stages that are overdue now.

### 4.3 What the records cannot say (read before trusting a figure)

- **There is no per-stage due date.** Delay and bottleneck are judged against the plan (quantity / planned rate + 1 day), so they are labelled *derived*. A stage with no planned rate is not judged.
- **On-time delivery uses today's promised date.** If the promise was moved after the order shipped, the figure follows the new date. The shipped event time is the day of the status change.
- **Evidence verification is empty** until something creates `evidence_verification` approval requests; photos are stored on progress events but nothing asks for their verification yet. The figure shows "No records", not zero.
- **Payment timeliness is live**, not rolled up, because a receipt can arrive long after the day the invoice was due. The live query reads at most 5000 invoices; a longer period says so.
- **Buyer communication** counts reports and their deliveries. Email sent through the email module is not in it.
- **Today is partial.** Executions still running are in the total, not in the rates.
- Cycle time and stage duration are calendar hours, not working hours.
- Nothing has been validated against real company data. The formulas are validated against hand-counted datasets (section 9).

## 5. Background aggregation (performance)

A dashboard request must not scan executions, stages and approvals. So:

- **`analytics_daily(org_id, day, metric, dim, n, sum, hist)`**: one row per company, day, measure and split (workflow, vendor, stage code, channel). `n` counts records, `sum` adds their values, `hist` is a log-scale histogram of the values. Primary key `(org_id, day, metric, dim)`, plus an index on `(org_id, metric, day)`. About 40 measures; a company with thousands of records a day has a few hundred rows a month.
- **`analytics_state(org_id, ...)`**: when the rollup was last rebuilt, the days it covers, the time zone it was built in, how long it took.
- Both have row-level security (`org_id = app_org_id()`), like every tenant table.
- **Refresh** (`AnalyticsService.refresh`): inside one transaction, take a per-company advisory lock, delete the window's rows, and recompute them with one set-based `INSERT ... SELECT` per measure. It is **idempotent**: running it twice gives the same table (tested). A second refresh for the same company is told to wait (409), not queued behind.
- **Who refreshes:** the flow worker every 15 minutes for every company, for the last 3 days (`ANALYTICS_REFRESH_MS`, `ANALYTICS_REFRESH_DAYS`), because older days do not change; and **lazily** on a dashboard request whose period the rollup does not cover yet (the first request after deploy builds the last 45 days). `POST /v1/analytics/refresh` (owner) rebuilds up to 366 days on demand. The response says when it was last counted and whether it is stale (older than 30 minutes while the period includes today).
- **Histogram:** values go into quarter-octave buckets (`floor(log2(v) * 4)`), so a median or p90 can be merged across days and workflows. A bucket spans 19%, so an estimate is within 19% of the observed values at that rank, which is why it is labelled estimated.
- **Not rolled up:** the exception lists, work in progress, overdue stages, late shipments, invoice timeliness and the risk table depend on *now* or on specific rows, so they are live queries with `LIMIT 20` (invoices 5000).
- **Indexes added** (migration `20261223180000_analytics`): `workflow_executions(org_id, created_at)`, `automation_jobs(org_id, created_at)`, `automation_approvals(org_id, created_at)`, `approval_requests(org_id, kind, created_at)`, `lot_stages(org_id, completed_at)`, `lot_stages(org_id, vendor_id, status)`, `reports(org_id, created_at)`, `report_deliveries(org_id, created_at)`, `outbox(org_id, topic, created_at)`. Every rollup query is bounded by `org_id` and a time window one of these covers.

Cohorts (which day a record counts on): an execution, approval, report, delivery on the day it was created; a stage on the day it completed; a lot on the day its last stage completed; an order on the day it shipped. A stage that is still open is not counted until it completes (it appears in "overdue now" and in findings instead).

## 6. Dashboards

`GET /v1/analytics/dashboards/:name?from=&to=` with `name` one of `automation`, `production`, `vendors`, `delivery`, `buyer-communication`, `approvals`, `exceptions`. Each answers `{ period, freshness, metrics[], series, tables, notes[] }`. The automation dashboard also takes `workflowId` and `exact=1`; vendors takes `vendorId`.

| Dashboard | Shows |
|---|---|
| Automation | the twelve `auto.*` figures, executions per day, a table by workflow |
| Production | stage duration, cycle time, by-stage table (mean, median and p90 estimated, delay and bottleneck frequency), work in progress now |
| Vendors | by vendor: stages, mean time, delay frequency, reject rate, overdue now; the overdue list |
| Delivery | throughput, on-time delivery, payment timeliness, late shipments, overdue invoices, open orders by risk now |
| Buyers | by channel: sent, failed, waiting, send time; by report kind: approval time; failed deliveries |
| Approvals | turnaround by source, expiry, SLA compliance, evidence and buyer approval turnaround |
| Exceptions | failed executions by workflow, most common errors, failing step types, unresolved dead letters, overdue stages, late shipments, failed deliveries |

## 7. Process insights

`GET /v1/analytics/insights?from=&to=`. A finding is stated, not advised: *what the records show*, the *rule* that flagged it (with its numbers), a *count*, and **links to the records behind it** (at most 25; the full count is `count`). Nothing is flagged without enough records. Computed live from bounded queries and kept for 5 minutes.

| Finding | Rule (`ANALYTICS_RULES`) |
|---|---|
| Frequently delayed production stage | a stage code with at least 3 delayed stages and at least 30% of its judged stages delayed. Open stages already past their time count when the period reaches today |
| Repeated execution failures | a workflow with at least 3 failed executions in the period (the most common error is named with its count) |
| High manual intervention | a workflow with at least 5 runs and at least 50% needing a person |
| Vendor with recurring overdue stages | a vendor with at least 3 delayed stages (same delay rule) |
| Order affected by repeated changes | an order with at least 3 changes to dates, amount, currency or PO number, or quantity changes (a plain status move is not a change) |

Records link to the console where a page exists (executions, orders, the workflow in the builder); other record types (stage, event) show their id and name.

## 8. Access and privacy

- `analytics.read` (owner, manager) for every read; `analytics.manage` (owner) to recount and to set the time zone. Supervisors and workers get 403. Every route is `@Requires(...)`, deny by default.
- The company always comes from the caller's membership. A company id in the query is refused (strict schema). Every SQL statement carries `org_id`, and the rollup tables have row-level security.
- Dashboards read from rollups and operational tables, never from the buyer projection, and are for staff. Vendor names appear only to the company's own staff; nothing here is reachable from a buyer link.
- Setting the time zone is written to the audit log.

## 9. Testing

- `packages/domain/src/analytics/analytics.test.ts` (32): percentile and histogram bounds, rates over nothing, day boundaries across Karachi, New York daylight saving (23 and 25 hour days), leap days, stage delay, cycle time, bottleneck, payment states, on-time, every automation formula against a hand-computed dataset, insight thresholds, evidence caps, wording rules.
- `apps/api/test/analytics.test.ts` (29): a real database and the real service with a dataset small enough to count by hand (10 executions, 5 lots, 4 shipped orders, 4 invoices, reports, approvals); every dashboard value is worked out in a comment. Also: roles and 401/403, bad periods, an empty company (every dashboard, no NaN), the same record on different days in different zones, on-time delivery flipping with the zone, today across midnight UTC, rollup idempotence and lazy fill, staleness, tenant isolation (another company sees none of the names or ids, filters naming another company's ids find nothing, zones are per company), and a large set (6000 executions, 2000 lot stages) counted exactly with bounded lists and evidence.

## 10. Operating it

`npm run db:deploy` applies the migration (it adds `organisations.timezone`, so existing companies are `Asia/Karachi` until changed). Start the flow worker to get the 15-minute refresh; without it the rollup is still built lazily on the first dashboard request and by `Recount now`. The migration and the worker restart are deliberately separate steps from the code change.
