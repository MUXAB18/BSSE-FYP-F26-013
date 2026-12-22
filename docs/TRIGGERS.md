# Triggers, events and schedules (Chunk 06)

Our own event and scheduling layer for the workflow engine ([WORKFLOW_ENGINE.md](WORKFLOW_ENGINE.md)). No outside scheduler or automation tool is used. Code: `packages/workflow/src/triggers/` and `packages/workflow/src/schedule/`; API in `apps/api/src/triggers.service.ts`; run by the flow worker (`apps/worker/src/flow-main.ts`).

Status: built and tested against a local Postgres. **Nothing has been run against a real provider, a real company's data or a production host.** There is no screen for it yet (the trigger dashboard is a later chunk).

## 1. The path an event takes

```
business change ─(same transaction)─▶ outbox ──ingest──▶ automation_events ──dispatch──▶ workflow_executions
 (order, lot, report…)                    row                 (RECEIVED)        (per matching trigger)   (idempotent start)
```

1. **Emit, in the same transaction.** A report approval or a delivery result writes its `outbox` row in the code that changes the report or delivery. Orders, lots, lot stages and progress entries are written by many code paths, so Postgres triggers (`orders_emit`, `lots_emit`, `lot_stages_emit`, `progress_events_emit`) write the outbox row. If the change rolls back, the event does too; it cannot be lost or invented.
2. **Ingest.** `ingestOutbox` copies outbox rows into `automation_events` (`FOR UPDATE SKIP LOCKED`, dedupe key `outbox:<id>`, one savepoint per row so a bad row is skipped and logged, never blocking the queue). It uses its own `outbox.ingested_at` column, so the older relay (`published_at`, automations on BullMQ) is untouched.
3. **Dispatch.** `EventDispatcher` claims events with a lease (`locked_until`, `locked_by`), finds the enabled `event_subscriptions` of the **same company** for that topic, applies each trigger's conditions and filter, and calls `ExecutionEngine.start` with the idempotency key `event:<eventId>:<triggerId>`. Each (event, trigger) pair gets one `event_deliveries` row: PENDING, DELIVERED, FAILED or SKIPPED.
4. **Failure.** A transient error leaves the delivery PENDING and the event MATCHED (retry with exponential backoff, 5 s up to 15 min, at most 8 attempts, then FAILED). A paused or not-runnable workflow is SKIPPED. A permanent error (bad payload and similar) is FAILED at once. An event that has been claimed more than the maximum is failed without running (poison protection).

**Guarantee:** an event reaches a workflow **at least once**, and the idempotent start key makes a repeat start return the same execution. Exactly-once is not claimed. A dispatcher that dies mid-event is replaced when its lease runs out. Two dispatchers never handle the same event at the same moment.

### Tenant boundaries

Every table has `org_id` and row level security. The dispatcher and the webhook lookup work across companies only through two narrow system policies (`app_system('event-dispatch')`, `app_system('webhook-lookup')`); once a row is claimed, all further reads and writes happen inside that company (`set_config('app.org_id', …)`). A subscription of company A is never matched to an event of company B (tested).

## 2. Event catalog

Only events the application can really emit are registered (`BUSINESS_EVENTS`, listed by `GET /v1/event-catalog`). Payloads are allow-lists: ids, codes, statuses and quantities. No names, contacts, worker or device data.

| Topic | Emitted by |
|---|---|
| `report.approved` | `ReportsService.approve` (API, same transaction) |
| `delivery.delivered`, `delivery.failed` | worker, with the delivery status change |
| `webhook.received` | classic automation hook (`/v1/hooks/:token`), kept as is |
| `order.created`, `order.updated` | DB trigger on `orders` |
| `order.approved` | DB trigger: status draft → confirmed |
| `order.shipped` | DB trigger: status → shipped |
| `production.started` | DB trigger on `lots`: planned → in_progress |
| `production.stage_completed` | DB trigger on `lot_stages`: status → done |
| `vendor.assigned` | DB trigger on `lot_stages`: vendor set or changed |
| `progress.recorded` | DB trigger on `progress_events` insert (the honest stand-in for "evidence") |

**Not registered, because nothing in the application can emit them yet:** `order.change_requested`, `production.delayed`, `vendor.deadline_missed`, `evidence.submitted`, `evidence.verified`, `evidence.rejected`, `buyer.approval_received`, `shipment.created`, `shipment.delayed`, `payment.milestone_overdue`, `invoice.generated`, `compliance.document_missing`. Each needs a real source first (a table or action that does it; the delayed, overdue and missing ones need a detector job). Add the event to `BUSINESS_EVENTS` in the same change as its emitter. An event trigger on an unregistered topic gets the validation warning `unknown_event` (nothing emits it, so it never fires).

## 3. Triggers

A trigger row is created from a trigger node of the **active** version by `syncTriggers(prisma, orgId, workflowId, {encryptionKey})`. Call it after publishing; it is idempotent, creates or updates rows for the active version, and switches off the triggers, subscriptions and schedules that belonged to other versions.

| Node | Row | What starts a run |
|---|---|---|
| `trigger.event` | EVENT + subscription | a matching business event. Config: `topic`, `conditions` (`path`, `op` eq/ne/gt/gte/lt/lte/in/contains/exists, `value`), `match` all/any, `filter` (expression over `trigger`). Conditions and filter must both pass. |
| `trigger.webhook` | WEBHOOK | a signed call to its URL (section 4) |
| `trigger.schedule` | SCHEDULE + schedule | the clock (section 5) |
| `trigger.manual` | MANUAL | `POST /v1/workflows/:id/run` |

Enable and disable: `POST /v1/flow-triggers/:id/enable|disable`. Disabling a webhook makes its URL answer 404; disabling a schedule stops it, enabling recomputes the next run from now (the off time is not "missed").

Manual runs are events too (`manual.run`, dedupe `manual:<trigger>:<requestId>`), so a repeated press with the same `requestId` starts once.

## 4. Webhooks

`POST /v1/webhooks/:token`, public. The **URL token** (32 random bytes) and the **signing secret** (`whsec_…`) are shown once, when created or rotated. Only the sha256 of the token and the AES-256-GCM encrypted secret (AAD `trigger:<id>`) are stored.

Sender recipe:

```
timestamp = unix seconds (milliseconds also accepted)
signature = "sha256=" + hex( HMAC_SHA256(secret, timestamp + "." + rawBody) )
headers:  Content-Type: application/json
          X-Exora-Timestamp: <timestamp>
          X-Exora-Signature: <signature>
          X-Exora-Delivery: <your unique id>      (optional, makes retries safe)
```

Checks, in order (cheap first): token shape → per-address limit (300/min) → token lookup (unknown and disabled both answer 404) → per-webhook limit (`ratePerMinute`, default 60; **429** with `Retry-After`) → size (256 KB; **413**) → JSON content type (**415**) → signature, constant-time (**401**) → timestamp within 5 minutes (**401**) → JSON object, depth ≤ 20 (**400**) → store the event. Answers: **202** accepted, **200** duplicate (same delivery id, or same body and timestamp), 503 if storage failed (the sender should retry).

- **Replay:** a captured request is refused after 5 minutes and is a duplicate before that.
- **Rotation:** rotating the secret keeps the old one valid for a grace period (default 24 h, `graceHours: 0` cuts it at once). Rotating the URL kills the old URL immediately.
- **Rate limits** are counters in the database, so they hold across API processes.
- **SSRF:** the receiver never fetches any URL from the request; it only stores the body. The outbound webhook action keeps its own private-address guard (`webhookUrlProblem` in `@exora/domain`).
- **Log:** `webhook_deliveries` (append-only) records time, result, HTTP status, size and a hash of the sender address. Never the body, signature, token or secret. Read it with `GET /v1/flow-triggers/:id/deliveries`.
- The receiver does no workflow work in the request; the dispatcher starts the run a moment later.

## 5. Schedules

Kinds: `once`, `interval`, `daily`, `weekly`, `monthly`, `cron`. All take an IANA `timezone`, optional `startsAt` and `endsAt`, and a misfire policy.

- **Time zones and DST.** Wall-clock times are computed in the zone. A local time that does not exist (spring forward) runs at the first instant after the gap. A local time that happens twice (fall back) runs once, the first time. Monthly day 31 in a short month runs on the last day; `"last"` is supported.
- **Cron:** five fields, names and steps; day-of-month and day-of-week combine with OR. Seconds, `L`, `W` and `#` are refused when the workflow is validated.
- **Persistent state.** `automation_schedules` holds `next_fire_at`; the history is `schedule_executions` (append-only, unique per schedule and fire time, with `late_ms`). A restart loses nothing.
- **Claiming.** A tick takes due schedules (`next_fire_at <= now`) with a lease and `SKIP LOCKED`. Execution key `schedule:<id>:<iso time>` makes a retry or a crash between "run started" and "history written" safe: one run.
- **Missed runs** (`misfire`, grace 5 min, `maxCatchUp` 10): `SKIP` runs only on-time occurrences and records the rest as MISSED; `FIRE_ONCE` runs the latest due occurrence once; `FIRE_ALL` runs the newest `maxCatchUp`, oldest first. Outages longer than 24 h get one summary MISSED row.
- **Errors:** a transient engine error does not advance the schedule (retried next tick). A permanent one is recorded FAILED and the schedule moves on. A paused workflow is recorded SKIPPED.
- A schedule with no next time (`once` done, or past `endsAt`) is completed and disabled.
- Pause and resume: `POST /v1/flow-schedules/:id/pause|resume`. Resume continues from now.

## 6. Running it

```bash
npm run dev:flow-worker     # runs the job worker and the trigger service together
```

Environment: `FLOW_TRIGGERS=off` runs only the job worker; `FLOW_TRIGGER_POLL_MS` (500) is the idle wait. Run as many workers as needed; claims are in the database. API needs `ENCRYPTION_KEY` (webhook secrets) and `API_BASE_URL` (shown in URLs).

## 7. Endpoints (permission `automations.manage`; webhook receiver is public)

`GET /v1/event-catalog` · `GET /v1/flow-triggers` · `POST /v1/flow-triggers/:id/enable|disable|rotate-secret|rotate-url` · `GET /v1/flow-triggers/:id/deliveries` · `POST /v1/workflows/:id/run` · `GET /v1/flow-schedules` · `POST /v1/flow-schedules/:id/pause|resume` · `GET /v1/flow-schedules/:id/history` · `GET /v1/flow-events?status=` · `POST /v1/webhooks/:token`. Management actions are written to the audit log.

## 8. Known limits

- Business events from DB triggers carry ids and statuses only; richer payloads need the workflow to read the order through a node.
- `syncTriggers` is called by whoever publishes; there is no API to publish workflows yet.
- Webhook URLs use the API host as given; there is no custom domain support.
- The row for the old automation hooks (`/v1/hooks/:token`) is unchanged and separate.
- Throughput is bounded by Postgres (a few hundred events per second is ample for this project).
