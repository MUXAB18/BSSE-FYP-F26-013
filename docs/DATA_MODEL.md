# Data Model: Exora

> Logical data model for PostgreSQL, implemented with **Prisma ORM**. The real schema will live in `packages/db/prisma/schema.prisma` *(planned)* and every change goes through a committed migration (`prisma migrate dev --name <change>`). If this doc and the Prisma schema disagree, **the Prisma schema wins**. Update this doc in the same PR.
> In Prisma, models are `PascalCase` and fields `camelCase`, mapped to the `snake_case` names below with `@@map` / `@map`. Constraints Prisma can't express (check constraints, partial indexes, RLS, the append-only trigger) are added as raw SQL inside a migration created with `--create-only`.
> Conventions: `snake_case` tables and columns, `uuid` PKs (UUIDv7 for time ordering), `created_at` / `updated_at` timestamptz, money stored as `amount_minor bigint` + `currency char(3)`.
> Related: [ARCHITECTURE.md](ARCHITECTURE.md) · [API.md](API.md) · [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md)

> **Implemented so far (migration `20261221160000_orders_production`):** `sections`, `vendors`, `orders`, `order_lines`, `order_stages`, `lots`, `lot_stages`, `progress_events`, with RLS (ADR-021). Differences from the sketch below: `orders.customer_id` points at `customers` (no `buyer_links` yet), `order_lines.template_code` replaces the template FK, `progress_events` is unique on `(org_id, idempotency_key)`, and `task`, `files` and `trace_events` are not built.

---

## 1. Core ERD

```mermaid
erDiagram
  ORGANISATION ||--o{ MEMBERSHIP : has
  USER ||--o{ MEMBERSHIP : has
  ORGANISATION ||--o{ VERIFICATION_REQUEST : submits
  VERIFICATION_REQUEST ||--o{ FILE_OBJECT : documents

  ORGANISATION ||--o{ PRODUCT_TEMPLATE : owns
  PRODUCT_TEMPLATE ||--o{ STAGE_TEMPLATE : defines

  ORGANISATION ||--o{ BUYER_LINK : "exporter side"
  BUYER_ORG ||--o{ BUYER_LINK : "buyer side"
  ORGANISATION ||--o{ ORDER : owns
  BUYER_LINK ||--o{ ORDER : for

  ORDER ||--o{ ORDER_LINE : contains
  ORDER_LINE ||--o{ LOT : "split into"
  ORDER_LINE ||--o{ ORDER_STAGE : "snapshot of pipeline"
  LOT ||--o{ LOT_STAGE : progresses
  ORDER_STAGE ||--o{ LOT_STAGE : instance
  LOT_STAGE ||--o{ TASK : "assigned as"
  LOT_STAGE ||--o{ PROGRESS_EVENT : records
  TASK }o--|| VENDOR : "may go to"
  TASK }o--|| SECTION : "or to"
  ORGANISATION ||--o{ VENDOR : "private directory"
  VENDOR ||--o{ ATTESTATION : has

  ORDER ||--o{ TRACE_EVENT : "hash chain"
  ORDER ||--o{ PROMISE_SNAPSHOT : "DPE history"
  ORDER ||--o{ PAYMENT_MILESTONE : has
  PAYMENT_MILESTONE ||--o{ PAYMENT_RECEIPT : "settled by"
  ORDER ||--o{ REPORT : has
  REPORT ||--o{ REPORT_DELIVERY : "sent via"
  ORDER ||--o{ ISSUE : has
```

## 2. Tables

### 2.1 Identity and tenancy

**organisations**
| column | type | notes |
|---|---|---|
| id | uuid PK | |
| kind | enum `exporter`, `buyer`, `platform` | buyer orgs use the same table (simpler auth) |
| name, slug | text | slug unique |
| country, city, address | text | |
| ntn | text null | Pakistan National Tax Number |
| chamber_name | text null | e.g. "Sialkot Chamber of Commerce & Industry" |
| chamber_membership_no | text null | |
| verification_status | enum `unverified`, `submitted`, `verified`, `rejected`, `expired` | |
| verified_at, verification_expires_at | timestamptz null | |
| settings | jsonb | timezone (default `Asia/Karachi`), default currency, report defaults |

**users**: `id, name, email (unique, null), phone_e164 (unique, null), password_hash null, locale (en|ur), avatar_file_id, last_login_at`

**memberships**: `id, org_id, user_id, role (enum, see SECURITY.md), section_id null, vendor_id null, status (invited|active|suspended)`, with a unique key on `(org_id, user_id)`

**devices**: `id, user_id, platform, push_token, pin_hash, last_seen_at, revoked_at`

**sessions / refresh_tokens**: `id, user_id, device_id, token_hash, expires_at, rotated_from`

**verification_requests**: `id, org_id, status, submitted_at, reviewed_by, reviewed_at, reason, checklist jsonb, chamber_contact_log text null`. Verification is always manual because the chamber has no API. `checklist` example: `{cert_authentic: {ok: true, by, at}, membership_no_match: …, name_match: …, ntn_active: …, not_expired: …, chamber_confirmed: {ok: true, note: "Confirmed by phone with SCCI membership desk"}}`

**file_objects**: `id, org_id, bucket_key, mime, size_bytes, sha256, kind (photo|document|report_pdf|qr_sheet), uploaded_by, exif_stripped bool, visibility (private|buyer_shareable)`

### 2.2 Catalog

**product_templates**: `id, org_id null (null = global built-in), category (football|gloves|leather|garment|surgical|other), name, version, is_active`

**stage_templates**: `id, product_template_id, seq, code, name_en, name_ur, type (process|qc_checkpoint|transfer|packing|shipment), default_rate_per_day numeric, default_setup_days numeric, outsourceable bool, evidence jsonb, depends_on uuid[]` (DAG)

### 2.3 Orders and production

**sections** (in-house departments): `id, org_id, name, stage_codes text[], capacity_per_day jsonb`

**vendors**: `id, org_id, legal_name, display_name, area, capabilities text[] (stage codes), capacity_per_day jsonb, contact_phone, user_org_id null (if they have their own Exora login), status`

**buyer_orgs** are rows in `organisations` with `kind='buyer'`.
**buyer_links**: `id, exporter_org_id, buyer_org_id, report_mode (auto_send|approve_first|digest_only), report_language, disclosure_default (private|pseudonymous|disclosed), channels jsonb, status`

**orders**
| column | type | notes |
|---|---|---|
| id | uuid PK | |
| org_id | uuid FK | exporter |
| buyer_link_id | uuid FK | |
| code | text | human code, e.g. `EX-2027-0042`, unique per org |
| buyer_po_no | text | |
| status | enum `draft, confirmed, in_production, ready_to_ship, shipped, closed, on_hold, cancelled` | state machine in `packages/shared` |
| incoterm | enum `EXW, FOB, CIF, CFR, DAP, DDP` | |
| requested_ship_date | date | from the buyer |
| promised_ship_date | date null | confirmed by the exporter (usually DPE P85) |
| currency | char(3) | |
| total_amount_minor | bigint | |
| payment_terms_id | uuid null | |
| disclosure_policy | enum null | overrides `buyer_links.disclosure_default` |
| source | enum `manual, csv, buyer_po, llm_extract` | |
| notes | text | |

**order_lines**: `id, order_id, product_template_id, template_snapshot jsonb, sku, description, attributes jsonb (size, colour, logo, material), quantity int, unit_price_minor`

**order_stages**: `id, order_line_id, seq, code, name_en, name_ur, type, planned_rate_per_day, depends_on` (copied from the template when the order is confirmed)

**lots** (chunks)
| column | type | notes |
|---|---|---|
| id | uuid PK | |
| order_line_id | uuid FK | |
| lot_no | int | 1..n within the line |
| quantity | int | |
| qr_token | text unique | random 128-bit, base32. Contains no data. |
| current_stage_seq | int | denormalised |
| status | enum `planned, in_progress, done, cancelled` | |

**lot_stages** (running totals, one row per lot × stage)
`id, lot_id, order_stage_id, status (pending|in_progress|done|skipped), qty_in, qty_done, qty_rejected, qty_rework, started_at, completed_at, assignee_type (section|vendor), section_id, vendor_id`
Check constraint: `qty_done + qty_rejected <= qty_in`.

**tasks**: `id, org_id, lot_stage_id, assigned_user_id null, assigned_vendor_id null, due_date, status (open|in_progress|done|cancelled)`

**progress_events** (append-only, the source of truth for quantities)
`id (uuid), org_id, lot_stage_id, kind (start|progress|reject|rework|complete|transfer_out|transfer_in|late_entry), qty int, actor_user_id, device_id, idempotency_key (unique), occurred_at (device time), received_at (server time), photo_file_ids uuid[], note, voice_file_id`

**issues**: `id, org_id, order_id, lot_stage_id null, kind (material|machine|quality|labour|other), severity, description, photo_file_ids, status (open|ack|resolved), reported_by, resolved_by`

### 2.4 Traceability

**trace_events** (hash chain per order; see [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md))
`id, order_id, seq bigint, event_type, payload_public jsonb (buyer-safe), payload_private_ref uuid (pointer to the internal record), actor_pseudonym, prev_hash bytea, hash bytea, created_at`, with a unique key on `(order_id, seq)`

**vendor_pseudonyms**: `exporter_org_id, buyer_org_id, vendor_id, pseudonym ("Stitching Unit B")`, unique on `(exporter_org_id, buyer_org_id, vendor_id)`

**attestations**: `id, vendor_id, kind (no_child_labour|fire_safety|fair_wage|...), issued_by, valid_until, evidence_file_id, buyer_visible bool`

**chain_anchors** (C): `id, org_id, date, merkle_root, external_proof, anchored_at`

### 2.5 Delivery Promise Engine

**stage_stats**: `org_id, scope (org|vendor|section), scope_id, stage_code, product_category, n_samples, rate_p50, rate_p85, setup_days_p50, delay_prob, updated_at`

**promise_snapshots**: `id, order_id, computed_at, p50_date, p85_date, p95_date, promised_date, risk (on_track|at_risk|late), critical_stage_code, critical_vendor_id, explanation jsonb, trigger_event_id`

### 2.6 Payments

**payment_terms**: `id, org_id null, name ("TT 30/70"), milestones_template jsonb`

**payment_milestones**: `id, order_id, seq, label ("Advance 30%"), amount_minor, currency, trigger (on_confirm|date|before_shipment|after_shipment_days|on_stage), trigger_value, due_date, status (pending|due|overdue|partially_paid|paid|waived)`

**payment_receipts**: `id, milestone_id, amount_minor, currency, fx_rate_to_order numeric null, received_at, method (TT|LC|cash|cheque|other), reference, proof_file_id, recorded_by`

### 2.7 Reporting and notifications

**reports**: `id, org_id, order_id null, buyer_link_id, kind (stage|chunk|digest|delay|payment_reminder), trigger_event_id, fact_pack jsonb, draft_md text, final_md text, language, status (generating|pending_approval|approved|rejected|sent|failed), model, input_tokens, output_tokens, cost_usd_micros, validator_result jsonb, approved_by, approved_at`

**report_deliveries**: `id, report_id, channel (email|whatsapp|portal|push), recipient, provider_message_id, status, error, sent_at`

**notifications**: `id, user_id, org_id, kind, title, body, link, read_at`

### 2.8 Platform

**outbox**: `id bigserial, topic, aggregate_id, payload jsonb, created_at, published_at null` (index on `published_at IS NULL`)

**audit_log**: `id, org_id, actor_user_id, action, entity, entity_id, before jsonb, after jsonb, ip, user_agent, at`

**usage_meters**: `org_id, period (month), metric (orders|events|llm_tokens|whatsapp_msgs), value`

## 3. Key indexes

- `orders (org_id, status, promised_ship_date)`
- `lots (qr_token)` unique
- `lot_stages (lot_id, order_stage_id)` unique; `(vendor_id, status)`
- `progress_events (lot_stage_id, occurred_at)`; `(idempotency_key)` unique
- `trace_events (order_id, seq)` unique
- `payment_milestones (status, due_date)`
- `outbox (id) WHERE published_at IS NULL`
- every tenant table: leading `org_id` in its main access index

## 4. State machines (implemented in `packages/shared/src/state/*`)

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> confirmed: confirm (DPE promise set)
  draft --> cancelled
  confirmed --> in_production: first lot stage started
  in_production --> ready_to_ship: all lots passed final QC + packing
  ready_to_ship --> shipped: shipment recorded
  shipped --> closed: all payments settled
  confirmed --> on_hold
  in_production --> on_hold
  on_hold --> in_production
  confirmed --> cancelled
```

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> in_progress: start / first progress
  in_progress --> done: qty_done + qty_rejected == qty_in (or manual complete)
  pending --> skipped
  done --> in_progress: reopen (manager, audited)
```

## 5. Seed data

`packages/db/seed` *(planned)* must create:
- 1 platform admin, 2 exporter orgs (one verified, one pending), 2 buyer orgs
- the built-in templates from [FEATURES.md §3.1](FEATURES.md#31-default-stage-pipelines-seed-data)
- 6 vendors (stitching ×3, printing, packing, lamination)
- 12 orders in mixed states, with 6 months of synthetic progress history (so the DPE has data to learn from)
- payment milestones covering every status


## Automation engine tables (Chunk 02, migration `20261221170000_automation_foundation`)

Definitions: `workflows` → `workflow_versions` (draft or published, frozen once published) → `workflow_nodes`, `workflow_connections`; `automation_triggers` → `event_subscriptions`, `automation_schedules`.
Events: `automation_events` (copied from `outbox`, unique `(org_id, dedupe_key)`), `event_deliveries` (unique `(event_id, trigger_id)`).
Runs: `workflow_executions` (unique `(org_id, workflow_id, idempotency_key)`; `state` JSON is the engine's working state, written in the same transaction as the node rows, ADR-025) → `node_executions`, `execution_logs` (append-only), `execution_artifacts`, `automation_approvals` → `approval_decisions` (append-only).
Queue: `automation_jobs` (unique `(org_id, idempotency_key)`, claimed with SKIP LOCKED, one RUNNING per serialization key) → `job_attempts`, `dead_letter_jobs`. Workers: `automation_workers` (id, host, pid, status STARTING/RUNNING/DRAINING/STOPPED/CRASHED, concurrency, in_flight, counters, kinds, last_heartbeat_at, last_error); platform-level, not tenant data, no RLS. See [WORKERS.md](WORKERS.md). Schedules: `schedule_executions` (unique `(schedule_id, fire_at)`).
All have `org_id` and RLS except jobs, attempts, schedules and schedule executions (claimed across companies; ids and times only). Rollback: `down.sql` in the migration folder. Status moves: `packages/shared/src/flow.ts`.

## Trigger and scheduler tables (Chunk 06, migration `20261222090000_triggers_scheduler`)

Extends `automation_triggers` (node key, encrypted webhook secrets, rate limit), `automation_events` (target trigger, retry time, lease), `automation_schedules` (kind, spec, start and end, grace, catch-up limit, pause, lease) and `schedule_executions` (`late_ms`). New: `webhook_deliveries` (append-only call log, RLS) and `rate_limit_windows` (counters, no company data). `outbox.ingested_at` marks rows copied into events. Postgres functions `emit_business_event` and the `*_emit` triggers write business events; `app_system(purpose)` backs the two narrow cross-company policies (event dispatch, webhook lookup). `schedule_executions` and `webhook_deliveries` reject update and delete. Details in [TRIGGERS.md](TRIGGERS.md).

### Invoices (built: migration `20261222150000_invoices`)
**invoices**: `id, org_id, order_id, seq, label, amount_minor, currency, issued_on, due_date, before_shipment, created_at`. Unique `(order_id, seq)` and `(org_id, id)`; `amount_minor > 0` is a CHECK. The number `INV-<order>-NN` and the status (draft, sent, due today, overdue, partly paid, paid) are derived, not stored.

**invoice_receipts**: `id, org_id, invoice_id, amount_minor, received_at, method, reference, idempotency_key, recorded_by, voided_at, void_reason`. Unique `(org_id, idempotency_key)`. **Never deleted**: taking a payment back sets `voided_at` and a reason.

**invoice_sends**: `id, org_id, invoice_id, reminder, sent_by, sent_at`. One row each time an invoice or reminder was prepared for the buyer (Exora sends no mail itself).

All three have row-level security (`org_id = app_org_id()`) and a composite foreign key `(org_id, invoice_id)`, so a row can never name another company's invoice. In the web demo store the same facts are the optional `Milestone.sentAt` and `Milestone.reminders`; the web screens do not read the API yet.

### Delivery promise (built: migration `20261223150000_delivery_promise`, Chunk 15, F-AUT-20)
**vendors.workshop_key** (text, null): a code the exporter enters for a workshop shared with other exporters (for example `sialkot-unit-17`). Indexed. It is the only thing that links two companies' load, and it is self-declared.

**delivery_predictions**: `id, org_id, order_id, status (ok | failed), trigger (production_delay_detected | stage_completed | vendor_assigned | vendor_capacity_changed | order_quantity_changed | buyer_delivery_change | manual | scheduled), event_id, idempotency_key, requested_by, model_version, as_of, predicted_at, request_hash, expected_date, confident_date, promised_ship_date, probability_on_time (0 to 1), risk (on_track | at_risk | late | no_commitment), review_needed, failure_kind (invalid_input | insufficient_data | engine_error), input jsonb, result jsonb, assessment jsonb, created_at`. Unique `(org_id, idempotency_key)`; indexes on `(org_id, order_id, predicted_at)` and `(org_id, risk)`. **Append-only** (a trigger refuses update and delete): a correction is a new row. Row-level security `org_id = app_org_id()`. `input` holds this company's own data and anonymous totals; it never holds another company's id or the shared workshop code.

**workshop_load_snapshots**: `id, org_id, workshop_key, stage_code, as_of, orders, pieces, created_at`. Unique `(org_id, workshop_key, stage_code, as_of)`. One company's waiting work at one shared workshop and stage on one day: two numbers, no order, customer, price or date. Row-level security for the owning company, plus a read policy that is open only inside `shared_workshop_load(org, keys, since, min)`, which returns the sums of every *other* company's latest recent snapshot and nothing for a workshop-stage with fewer than `min` companies behind it.

**Events emitted by new triggers:** `vendors_emit` (on `vendors.capacity_per_day`) → `vendor.capacity_changed {vendorId}`; `order_lines_emit` (on `order_lines.quantity`) → `order.quantity_changed {orderId, orderLineId, previousQuantity, quantity}`.

The older `promise_snapshots` and `stage_stats` of section 2.5 remain a design and were not built; `delivery_predictions` took their place (speeds are learned on demand from finished lot stages).

### Agents (built: migration `20261223100000_agents`, Chunk 12)
**agent_configs**: primary key `(org_id, agent_key)`. `status` (`inactive | active | paused`, no row means inactive), `provider`, `model`, `temperature`, `max_output_tokens`, `timeout_ms`, `limits` (JSON, only lower than the agent's own), `disabled_tools`, `require_approval`, `extra_instructions` (at most 2000 characters), `version` (raised on every change; a run records the version it used), `updated_by`.

**agent_runs**: `id, org_id, agent_key, config_version, mode (live | test), status (queued | running | succeeded | failed | cancelled | timed_out), actor_user_id, source (api | workflow), idempotency_key, input, result, error_kind, error_message, effective, usage, approval_id, worker_id, lease_until, cancel_requested_at, created_at, started_at, finished_at`. Unique `(org_id, idempotency_key)`. CHECKs: finished runs have `finished_at` and queued or running ones do not; only a succeeded run has a `result`.

**agent_run_steps**: `id, org_id, run_id, seq, kind (model | tool | validation | system), name, status (ok | error | denied), duration_ms, detail, created_at`. Unique `(run_id, seq)`. **Append-only**: a trigger refuses UPDATE and DELETE (the same function as approval history).

**ai_provider_status**: one row per model provider the server has switched on: `provider_id, kind, label, ok, latency_ms, models, error_kind, error_message, checked_at`. Written by the worker, read by the API. Holds no company data and has no row-level security.

The three company tables have row-level security (`org_id = app_org_id()`). `agent_runs` also has a read-only policy for `app.system = 'agent-runs'` and status queued or running, so the worker can find waiting runs across companies and then claim each inside its own company. The same migration lets `approval_requests.source` be `agent`.

**analytics_daily** (Chunk 16): `org_id, day (date, the company's day), metric, dim (workflow, vendor, stage code, channel or empty), n (records), sum (of their values), hist (jsonb log-scale histogram, optional), computed_at`. Primary key `(org_id, day, metric, dim)`; index `(org_id, metric, day)`. Rebuilt by the analytics refresh, never edited by hand. **analytics_state**: `org_id (pk), refreshed_at, covered_from, covered_to, timezone, duration_ms, row_count`. Both have row-level security (`org_id = app_org_id()`). `organisations.timezone` (IANA name, default `Asia/Karachi`) is the zone days are counted in. Source-table indexes added for the rollup: see [ANALYTICS.md §5](ANALYTICS.md#5-background-aggregation-performance).

**audit_log** (Chunk 17): two columns added. `outcome text not null default 'success'` (check: `success`, `denied`, `failed`) and `correlation_id text null`; index `(org_id, outcome, at)`. The table is still append-only (`audit_log_immutable`). `meta` is redacted before it is stored. Migration `20261223190000_security_governance`.

### Mobile app (built: migration `20261224090000_mobile_app`)
- `memberships` gains `vendor_id`, `section_id`, `customer_id` (all optional): what the mobile app shows a vendor user, a worker and a client user.
- `issues`: reported from the phone (`kind` material / machine / quality / other, `status` open / resolved), unique `(org_id, idempotency_key)`, optional `lot_stage_id`, up to three photo ids.
- `notifications`: in-app alerts per user (`kind`, `title`, `body`, `entity`, `read_at`). No push.
- `stored_files`: small photos (≤ 512 KB, check constraint) from the phone, bytea, id chosen by the client so a retry stores it once.
All three have row-level security like the other tenant tables.

## Company setup answers

`organisations` has nullable `exporter_type`, `usual_order_qty`, `largest_order_qty`, `buyer_count`, `workshop_count` (migration `20261224180000_company_profile`).
