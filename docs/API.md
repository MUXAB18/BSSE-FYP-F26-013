# API Design: Exora

> REST API served by `apps/api` *(planned)*. The machine-readable source of truth is the generated OpenAPI spec at `/v1/openapi.json`. This doc sets the conventions and the endpoint map.
> Related: [ARCHITECTURE.md](ARCHITECTURE.md) · [DATA_MODEL.md](DATA_MODEL.md) · [SECURITY.md](SECURITY.md)

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Base URL | `https://api.<domain>/v1` |
| Format | JSON, `camelCase` fields in the API and `snake_case` in the DB. Map them in the DTO layer. |
| IDs | UUID strings |
| Dates | ISO-8601. `date` for calendar dates (`2027-03-15`), `date-time` in UTC (`...Z`). Clients show `Asia/Karachi` for exporters and the buyer's own timezone for buyers. |
| Money | `{ "amountMinor": 1250000, "currency": "USD" }`. Never floats. |
| Auth | `Authorization: Bearer <access JWT>`. The active org comes from the `X-Org-Id` header and is checked against memberships. |
| Validation | Request and response bodies are validated with zod schemas from `packages/shared`. |
| Pagination | Cursor based: `?limit=50&cursor=<opaque>` → `{ data: [...], nextCursor: string \| null }` |
| Filtering | `?status=in_production&buyerId=...&q=search` |
| Idempotency | All `POST` writes from mobile and all payment receipts **must** send `Idempotency-Key: <uuid>`. The server stores the result for 24 h and replays it. |
| Concurrency | Mutable resources return an `ETag`. `PATCH` needs `If-Match`, otherwise the server answers `412`. |
| Errors | RFC 7807 problem+json (see below) |
| Versioning | URL prefix `/v1`. Additive changes don't bump the version. |
| Rate limits | Per user and per org (`429` with `Retry-After`) |

### Error shape

```json
{
  "type": "https://exora.dev/errors/validation",
  "title": "Validation failed",
  "status": 422,
  "code": "LOT_QTY_MISMATCH",
  "detail": "Sum of lot quantities (4,800) must equal line quantity (5,000).",
  "errors": [{ "path": "lots[3].quantity", "message": "..." }],
  "requestId": "req_01J..."
}
```

Error `code` values are a stable enum in `packages/shared/src/errors.ts` *(planned)*, so clients can translate messages into Urdu.

## 2. Endpoint map

Roles column: see the matrix in [SECURITY.md](SECURITY.md#3-rbac-matrix). **E** = exporter staff, **W** = worker/vendor, **B** = buyer, **A** = platform admin.

### Auth and identity
| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/auth/signup` | public | Exporter sign-up (creates org + owner) |
| POST | `/auth/login` | public | Email + password |
| POST | `/auth/otp/request` | public | Phone OTP (worker) |
| POST | `/auth/otp/verify` | public | → tokens |
| POST | `/auth/refresh` | any | Rotate refresh token |
| POST | `/auth/logout` | any | Revoke the device session |
| GET | `/me` | any | User, memberships, permissions |
| POST | `/invites` | E (owner, manager) | Invite a user (role, email or phone) |
| POST | `/invites/{token}/accept` | public | |

### Organisation and verification
| Method | Path | Who |
|---|---|---|
| GET/PATCH | `/org` | E |
| POST | `/org/verification` | E owner (submit documents) |
| GET | `/org/verification` | E |
| GET | `/admin/verifications?status=submitted` | A |
| POST | `/admin/verifications/{id}/approve` · `/reject` | A |
| GET | `/public/orgs/{slug}/badge` | public (verification badge info) |

### Catalog
| Method | Path | Who |
|---|---|---|
| GET | `/templates` | E |
| POST | `/templates` · `/templates/{id}/clone` | E manager |
| PATCH | `/templates/{id}` | E manager |

### Orders and production
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/orders` | E | filters: status, buyer, risk, due range |
| POST | `/orders` | E manager | draft |
| GET/PATCH | `/orders/{id}` | E | |
| POST | `/orders/{id}/confirm` | E manager | snapshots stages, computes promise |
| POST | `/orders/{id}/status` | E manager | `{ to: "on_hold", reason }` (state machine) |
| POST | `/orders/{id}/lines/{lineId}/lots:split` | E manager | `{ lotSize }` or explicit quantities |
| GET | `/orders/{id}/qr-sheet.pdf` | E | lot tags |
| POST | `/orders/{id}/assignments` | E manager | bulk assign `{ stageCode, lotIds[], vendorId \| sectionId }` |
| GET | `/orders/{id}/timeline` | E | merged events |
| POST | `/orders:extract` | E manager | LLM intake (async) → `{ jobId }` |
| GET | `/jobs/{jobId}` | E | poll extraction result |
| GET | `/lots/{id}` | E, W(assigned) | |
| GET | `/lots/by-qr/{qrToken}` | E, W | resolve a QR |
| POST | `/lot-stages/{id}/progress` | E, W(assigned) | online single update (mobile normally uses `/sync/push`) |
| POST | `/lot-stages/{id}/complete` | E supervisor+, W(assigned) | |
| POST | `/issues` · PATCH `/issues/{id}` | E, W | |

### Mobile sync
| Method | Path | Notes |
|---|---|---|
| GET | `/sync/pull?cursor=` | Assigned lots, lot-stages, tasks, stage definitions, QR map, i18n version |
| POST | `/sync/push` | Batch of commands (below). Each command is processed independently, and the response gives a status per command. |
| POST | `/files/presign` | `{ mime, sizeBytes, sha256, kind }` → `{ fileId, uploadUrl, headers }` |
| POST | `/files/{id}/complete` | Marks the upload done and triggers the EXIF strip and thumbnail |

```json
// POST /v1/sync/push
{
  "deviceId": "dev_...",
  "commands": [
    {
      "idempotencyKey": "4f1c...-uuid",
      "type": "progress.record",
      "occurredAt": "2027-02-10T09:41:00+05:00",
      "data": { "lotStageId": "…", "qtyDone": 120, "qtyRejected": 3, "photoFileIds": ["…"], "note": null }
    },
    {
      "idempotencyKey": "9a2b...-uuid",
      "type": "issue.report",
      "occurredAt": "2027-02-10T09:45:00+05:00",
      "data": { "lotStageId": "…", "kind": "material", "description": "Thread khatam", "photoFileIds": [] }
    }
  ]
}
// → 200
{ "results": [ { "idempotencyKey": "4f1c…", "status": "applied" }, { "idempotencyKey": "9a2b…", "status": "applied" } ], "serverTime": "…" }
```

Command result statuses: `applied`, `duplicate` (already applied, success), `late_entry` (applied but flagged), `rejected` (with `code`, never retried).

### Vendors
| Method | Path | Who |
|---|---|---|
| GET/POST | `/vendors` | E manager |
| GET/PATCH | `/vendors/{id}` | E manager |
| GET | `/vendors/{id}/performance` | E |
| POST | `/vendors/{id}/attestations` | E manager |
| POST | `/transfers` | E, W(vendor) (`dispatch`/`receive` with counts) |

### Delivery Promise Engine
| Method | Path | Who |
|---|---|---|
| GET | `/orders/{id}/promise` | E, B (buyer projection: P50/P85, risk, no vendor names) |
| GET | `/orders/{id}/promise/history` | E |
| POST | `/dpe/what-if` | E manager (C) |
| POST | `/dpe/quote` | E manager (C) |

### Payments
| Method | Path | Who |
|---|---|---|
| GET | `/payment-terms` | E |
| GET/PUT | `/orders/{id}/milestones` | E owner/manager |
| POST | `/milestones/{id}/receipts` | E owner (Idempotency-Key required) |
| GET | `/payments/overview` | E owner (produced vs paid, ageing) |

#### Invoices (F-PAY-08, built)
An invoice is one payment of an order. Number `INV-<order code without EX->-NN`; status is derived (`draft`, `sent`, `due_today`, `overdue`, `partially_paid`, `paid`), never stored. Rules: `packages/shared/src/invoices.ts`. Money is in minor units; currencies are never added together.

| Method | Path | Needs | Notes |
|---|---|---|---|
| GET | `/v1/invoices?status=&customerId=&limit=` | `payments.read` | `{ items: InvoiceDto[] }`, by due date |
| GET | `/v1/invoices/{id}` | `payments.read` | includes receipts (voided ones marked) |
| GET | `/v1/payments/overview` | `payments.read` | per currency: open count, outstanding, overdue, aging `[current, 1-30, 31-60, 60+]` |
| POST | `/v1/invoices` | `orders.write` | `{ orderId, label, amountMinor, dueDate?, beforeShipment? }`. Currency comes from the order. 422 if the order's invoices would add up to more than its value. |
| POST | `/v1/invoices/{id}/send` | `payments.receipt` | `{ reminder? }`. Notes that the invoice or a reminder was prepared; Exora sends no mail. 409 if already paid. |
| POST | `/v1/invoices/{id}/receipts` | `payments.receipt` | `{ amountMinor, receivedAt, method?, reference? }` with an **`Idempotency-Key` header (required, 8-100 chars)**. A repeat of the same key returns the first result; the same key on another invoice is 409. 422 if more than the balance, 409 if already paid. The invoice row is locked, so simultaneous payments cannot overpay. |
| POST | `/v1/invoices/{id}/receipts/reverse` | `payments.receipt` | `{ reason? }`. "Mark as unpaid": voids the latest payment (kept, with reason). 409 when there is none. |

Every send, payment and void writes an audit entry (`invoice.sent`, `invoice.reminder`, `invoice.payment_recorded`, `invoice.payment_voided`, `invoice.created`).

### Reports
| Method | Path | Who |
|---|---|---|
| GET | `/reports?status=pending_approval` | E manager |
| GET | `/reports/{id}` | E, B (if sent) |
| POST | `/reports/{id}/approve` · `/reject` | E manager (optional edited `finalMd`) |
| POST | `/orders/{id}/reports:generate` | E manager (manual trigger) |
| GET/PATCH | `/buyer-links/{id}/report-settings` | E manager |

### Buyer portal (buyer projection only)
| Method | Path | Notes |
|---|---|---|
| GET | `/buyer/orders` | Orders across all linked exporters |
| GET | `/buyer/orders/{id}` | Projected view: stages, progress, ETA, photos (shareable only), pseudonymous actors |
| GET | `/buyer/orders/{id}/trace` | Hash-chain events for client-side verification |
| GET | `/buyer/orders/{id}/milestones` | |
| POST | `/buyer/orders/{id}/comments` | |
| POST | `/buyer/purchase-orders` | Submit a PO to an exporter (S) |
| GET | `/public/trace/{shareToken}` | Read-only share link (S) |

### Realtime
| Method | Path | Notes |
|---|---|---|
| POST | `/email/live/ticket` | `email.read`. Returns `{ ticket, url, live }`: a one-minute, one-use ticket and the WebSocket address. `live` is false until the database trigger exists, and screens then keep polling |
| WS | `/v1/email/live?ticket=` | Notes `{type: message\|account\|resync, op, id, status}` (never an address, subject or text). Same visibility as the lists: drafts only to their writer, owners see the company's, members their own. A browser `Origin` must be the web app's |
| GET | `/stream` | SSE. Events are scoped to the user's org and role: `order.updated`, `lot_stage.updated`, `promise.updated`, `notification.created`, `report.pending` |

### Notifications and admin
| Method | Path | Who |
|---|---|---|
| GET | `/notifications` · POST `/notifications/{id}/read` | any |
| GET/PATCH | `/me/notification-preferences` | any |
| GET | `/admin/orgs` · `/admin/usage` · `/admin/dlq` | A |
| POST | `/admin/dlq/{jobId}/retry` | A |
| GET | `/audit-log` | E owner |

### Inbound webhooks
| Path | Source | Notes |
|---|---|---|
| `/webhooks/whatsapp` | Meta | Verify signature. Delivery status + replies. |
| `/webhooks/email` | Email provider | Bounces and complaints |

### 2.1 Implemented so far (December 2026)

`apps/api`, all under `/v1`. Every route must be `@Public`, `@UserOnly` or `@Requires(permission)`; one without a rule is refused (deny by default, and a test enforces it). Organisation routes need `Authorization: Bearer <access JWT>` and `X-Org-Id`, and the caller must be an **active member** of that organisation whose role holds the permission (map in `packages/shared/src/permissions.ts`). Not a member, a suspended member, and an unknown organisation all answer the same `403`.

**Auth** (`/auth`)

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/auth/signup` | public | `{ name, email, password, orgName }`. Creates the user, an organisation and an owner membership, then a session. `409` if the email exists. |
| POST | `/auth/login` | public | `{ email, password }` returns user, memberships and tokens. Same `401` for a wrong password and an unknown email. `429` after 5 failures for an account (15 min) or 30 for an IP. |
| POST | `/auth/refresh` | public | `{ refreshToken }`. Rotates: each token works once. A reused token revokes the whole session. |
| POST | `/auth/logout` | user | Revokes the current session at once. |
| GET | `/auth/me` | user | User and active memberships |
| GET, DELETE | `/auth/sessions`, `/auth/sessions/{id}` | user | List and revoke your own devices |
| POST | `/auth/invites/accept` | public | `{ token, name?, password? }`. A new person sets name and password. An existing account must be signed in as the invited email. |

Access tokens last 15 minutes (HS256, `iss=exora`, `aud=exora-api`) and are also checked against the session on every request, so revoking takes effect immediately. Refresh tokens last 30 days and only their SHA-256 is stored.

**Team** (`/team`, permission `team.manage`)

| Method | Path | Notes |
|---|---|---|
| GET | `/team/members` | |
| GET, POST | `/team/invites` | POST `{ email, role }` returns the invite token and accept link **once**; only a hash is kept. Expires in 7 days. A newer invite replaces an older one for the same address. Owners and platform admins cannot be invited. |
| DELETE | `/team/invites/{id}` | |
| PATCH | `/team/members/{id}` | `{ role }`. Nobody changes their own membership; a manager cannot touch an owner; the last owner stays. |
| DELETE | `/team/members/{id}` | Suspends. Takes effect on the next request. |

**Reports and delivery**

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/reports?status=` | `reports.read` | |
| POST | `/reports/{id}/approve` | `reports.approve` | Body `{ template? }`. One transaction: status, one delivery per enabled channel, outbox rows. Repeating it returns the same deliveries. `422` if the edit types a number or names a vendor. |
| POST | `/reports/{id}/reject` | `reports.approve` | Body `{ reason }`. `409` if already decided. |
| GET | `/deliveries?status=` | `reports.read` | |
| POST | `/deliveries/{id}/retry` | `reports.approve` | Failed deliveries with an address only |
| PUT | `/customers/{id}/channels` | `customers.manage` | Body `{ channels: ["email","whatsapp"] }` |
| GET | `/health` | public | |

**Connections and automations** (`integrations.manage` is owner only; `automations.manage` is owner and manager)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/connections/catalog` | `automations.manage` | Providers (what each can do, fields, prerequisites), which sign-ins are set up, and the event catalog |
| GET | `/connections` | `automations.manage` | Never includes credentials |
| POST | `/connections` | `integrations.manage` | `{ provider, label, credentials }`. Checked, encrypted, health check queued. `409` if already linked. |
| POST | `/connections/{id}/check` | `integrations.manage` | Queue another health check (`202`) |
| POST | `/connections/{id}/test-email` | `integrations.manage` | `{ to }`. Gmail or SMTP accounts only, and only while connected. Queues one real email (`202`); the worker sends it and records `meta.lastTest = { at, ok, error? }` (never the address). `409` if one was requested in the last minute or the account needs attention. |
| DELETE | `/connections/{id}` | `integrations.manage` | Forgets the secret at once |
| POST | `/connections/oauth/{provider}/start` | `integrations.manage` | Returns the provider's authorize URL. `409` naming the missing setting if the server is not set up. |
| GET | `/connections/oauth/callback` | public | Verifies the signed `state`, keeps the one-time code encrypted, queues the exchange, redirects to the web app |
| GET, POST | `/automations` | `automations.manage` | `{ name, enabled, trigger: { event, conditions }, actions }`. `422` with reasons when invalid. A webhook-triggered rule returns its `hookUrl` once. |
| PUT, PATCH, DELETE | `/automations/{id}` | `automations.manage` | PATCH `{ enabled }` |
| POST | `/automations/preview` | `automations.manage` | Renders each step with stand-in values; sends nothing |
| GET | `/automations/{id}/runs` | `automations.manage` | Last 50 runs with per-step results |
| POST | `/automations/{id}/rotate-hook` | `automations.manage` | New hook URL, old one stops |
| POST | `/hooks/{token}` | public | JSON object in, `202`. `404` for unknown or switched-off hooks. 60 a minute per hook. |

### Email (`/v1/email`, December 2026)

Every route needs `X-Org-Id` and a company membership. Sending is always a queue job: the request answers `202` and the message row shows what happened. Errors carry a plain `issue { message, action, actionLabel }` for people; the provider's raw text is added as `detail` only for `email.manage`. Details: [EMAIL_INTEGRATION.md](EMAIL_INTEGRATION.md).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/email/setup` | `email.read` | Which providers can be connected here (`gmail`, `outlook`, `fake`) |
| GET | `/email/status` | `email.read` | `{ canSend, accounts, problems[] }` for the menu badge and banner |
| GET | `/email/accounts` | `email.read` | Own mailboxes plus shared ones (the owner sees all). Never any secret. |
| POST | `/email/accounts/oauth/{gmail\|outlook}/start` | `email.accounts` | `{ scope: personal\|shared }` → `{ authorizeUrl, pendingId, nonce }`. Shared needs `email.manage`. |
| POST | `/email/accounts/oauth/finish` | `email.accounts` | `{ pendingId, nonce }`, `202`. Only the person who started may finish; used once. |
| POST | `/email/accounts/smtp` | `email.manage` | Administrator only. Host, port, user, password, from address; tested before saving. `201`. |
| PATCH | `/email/accounts/{id}` | `email.accounts` | `{ isDefault?, senderName? }` |
| POST | `/email/accounts/{id}/check` | `email.accounts` | Queues a connection check, `202` |
| POST | `/email/accounts/{id}/test` | `email.send` | Sends one test email to the caller's address, `202` |
| DELETE | `/email/accounts/{id}` | `email.accounts` | Erases secrets, revokes Google tokens by job, pauses rules that used it. `204` |
| GET | `/email/messages` | `email.read` | `?status&q&limit&cursor` → `{ items, nextCursor }`. Own messages; the owner sees all. |
| GET | `/email/messages/{id}` | `email.read` | Body, attachments (names and sizes), attempts, plain status |
| POST | `/email/messages` | `email.send` | Send now or `scheduledAt` (≤ 60 days). `Idempotency-Key` header or `idempotencyKey` makes a repeat harmless. `202`. |
| POST | `/email/messages/bulk` | `email.send` | Up to 200 recipients, one message each, one batch id. `202` |
| POST | `/email/messages/{id}/cancel` | `email.send` | Only while waiting |
| POST | `/email/messages/{id}/retry` | `email.send` | `{ confirm }` required when the earlier outcome is unknown |
| POST, PUT, DELETE | `/email/drafts`, `/email/drafts/{id}` | `email.send` | Private to the writer; never sent until turned into a message |
| GET | `/email/customers` | `email.send` | `?q=` search or `?id=` one customer: address and name for the composer |
| GET, POST | `/email/templates` | read / `email.templates` | `{ name, subject, bodyHtml, bodyText }`; unknown `{{variables}}` refused |
| GET, PUT, DELETE | `/email/templates/{id}` | read / `email.templates` | `409` when a rule uses it |
| POST | `/email/templates/{id}/duplicate` | `email.templates` | `201` |
| POST | `/email/templates/preview` | `email.read` | Renders with stand-in values; sends nothing |
| GET | `/email/rules/events` | `email.read` | Events a rule can use, with `available` and the details each can fill in |
| GET, POST | `/email/rules` | read / `email.rules` | `{ name, event, templateId, accountId, to: customer\|address, enabled }`. `400` with a plain reason when the template, mailbox or recipient cannot work for that event. |
| PUT, PATCH, DELETE | `/email/rules/{id}` | `email.rules` | PATCH `{ enabled }` re-checks when turning on |

Security-relevant events (sign-up, sign-in and failures, refresh reuse, revoked sessions, invites, role changes) go to `audit_log`, which a database trigger makes append-only.

Errors are `application/problem+json`. Not built yet: pagination, `Idempotency-Key`, ETags, per-user rate limits beyond login, OpenAPI, httpOnly refresh cookie with CSRF for the web app, phone OTP and PIN for workers, email delivery of invites.

## 3. Domain events (internal topics)

Payload type definitions live in `packages/shared/src/events.ts` *(planned)*. Every event has this envelope:

```ts
type DomainEvent<T> = {
  id: string;            // uuid, used as the job idempotency key
  topic: string;         // e.g. "lot.stage_completed"
  orgId: string;
  aggregateId: string;   // e.g. orderId
  occurredAt: string;    // ISO
  actor: { type: "user" | "system"; id?: string };
  data: T;
  traceparent?: string;  // OpenTelemetry context
};
```

| Topic | Data (summary) | Main consumers |
|---|---|---|
| `order.confirmed` | orderId, lines | dpe, payments, trace, reporting (kick-off note) |
| `order.status_changed` | from, to, reason | payments, trace, notify |
| `lot.stage_started` | lotStageId, stageCode | trace, dpe |
| `lot.stage_progress` | lotStageId, deltaDone, deltaRejected, totals | dpe (debounced), trace, reporting (chunk thresholds) |
| `lot.stage_completed` | lotStageId, totals, duration | dpe, reporting, vendors(stats), trace |
| `issue.reported` | issueId, kind, severity | notify, dpe (risk factor) |
| `vendor.transfer_dispatched` / `_received` | counts, mismatch | trace, notify |
| `dpe.promise_updated` | p50, p85, risk | notify (on change), reporting |
| `dpe.risk_changed` | from, to, cause | notify, reporting (delay draft) |
| `payment.due` / `.overdue` / `.received` | milestoneId | notify, reporting |
| `report.generated` / `.approved` / `.sent` | reportId | notify |
| `org.verified` | orgId | notify, enable buyer features |

## Triggers, schedules and webhooks (Chunk 06)

All need `automations.manage` except the webhook receiver (public; the URL token and signature are the proof). Full protocol in [TRIGGERS.md](TRIGGERS.md).

| Method and path | Purpose |
|---|---|
| `POST /v1/webhooks/:token` | signed webhook receiver: 202 accepted, 200 duplicate, 401, 404, 413, 415, 429, 400 |
| `GET /v1/event-catalog` | events that can really be emitted |
| `GET /v1/flow-triggers` | triggers of the company (never shows secrets or URL tokens) |
| `POST /v1/flow-triggers/:id/enable`, `/disable` | switch a trigger (204) |
| `POST /v1/flow-triggers/:id/rotate-secret` `{graceHours}` | new signing secret, shown once |
| `POST /v1/flow-triggers/:id/rotate-url` | new webhook URL, old one stops at once |
| `GET /v1/flow-triggers/:id/deliveries` | webhook call log |
| `POST /v1/workflows/:id/run` `{payload?, requestId?}` | manual run (202), once per `requestId` |
| `GET /v1/flow-schedules`, `POST …/:id/pause`, `…/resume`, `GET …/:id/history` | schedules |
| `GET /v1/flow-events?status=` | recorded events |

## Workflow automation API (Chunk 07)

Full route list, permissions, filters and errors: [AUTOMATION_API.md](AUTOMATION_API.md). Lists answer `{items, nextCursor}` (`?limit=&cursor=`). The Chunk 06 trigger routes above now answer in that shape and need `workflows.*` permissions.

## Delivery promise (Chunk 15)

Design, contract and rules: [DELIVERY_PROMISE_ENGINE.md §10](DELIVERY_PROMISE_ENGINE.md#10-integration-with-automation-chunk-15-f-aut-20). Every route is tenant-scoped; bodies are validated by the zod schemas in `packages/shared/src/delivery-promise.ts`.

| Method | Path | Permission | |
|---|---|---|---|
| GET | `/v1/orders/:orderId/delivery-predictions` | `orders.read` | stored predictions, newest first (`?limit=`) |
| POST | `/v1/orders/:orderId/delivery-predictions` | `orders.read` (and `vendors.read`) | predict now. Body `{trigger?, eventId?, samples?}` (trigger defaults to `manual`). Stores the answer, including a failure. |
| GET | `/v1/delivery-predictions/:id` | `orders.read` | one prediction with its inputs, result and assessment |
| POST | `/v1/delivery-predictions/review` | `approvals.request` | `{predictionId, expiresInHours?}`: opens a `delivery_date_change` approval and holds the buyer message as a draft. 409 if the prediction failed or needs no review. Returns the open approval if there is one. |
| POST | `/v1/delivery-predictions/publish` | `reports.approve` | `{approvalId}`: releases the held message of an approved review. 409 if the approval is not approved or the outlook changed since; 403 if the approver no longer holds the permission. |

The buyer-facing portal does not expose predictions yet. The buyer view (`buyerEstimate`) is the allow-list used for the held message only.

Events added: `vendor.capacity_changed {vendorId}` and `order.quantity_changed {orderId, orderLineId, previousQuantity, quantity}` (see [TRIGGERS.md](TRIGGERS.md)).

## Analytics (Chunk 16)

Formulas, bases and caveats: [ANALYTICS.md](ANALYTICS.md). Every route is tenant-scoped from the caller's membership. `from` and `to` are inclusive `YYYY-MM-DD` days in the company's time zone (at most 366 days; `to` after today is shortened). Unknown query keys are refused.

| Route | Needs | Answers |
|---|---|---|
| `GET /v1/analytics/metrics` | `analytics.read` | every metric with formula, source, basis, caveat; the dashboard names; the insight rules |
| `GET /v1/analytics/status` | `analytics.read` | time zone, when the rollup was last counted, days covered, stale or not |
| `GET /v1/analytics/dashboards/:name` | `analytics.read` | `{ period, freshness, metrics[], series, tables, notes[] }` for `automation`, `production`, `vendors`, `delivery`, `buyer-communication`, `approvals`, `exceptions`. Extra filters: `workflowId`, `exact=1` (automation, up to 93 days), `vendorId` (vendors) |
| `GET /v1/analytics/insights` | `analytics.read` | findings, each with `finding`, `rule`, `count`, up to 25 `evidence` links, `basis`; `rules`, `computedAt`, `cached` |
| `POST /v1/analytics/refresh` `{ days? }` | `analytics.manage` | recount the last `days` (default 45); 409 when one is already running |
| `PUT /v1/analytics/timezone` `{ timezone }` | `analytics.manage` | set the company's zone (400 for an unknown name); clears the rollup; audited |

### Health and monitoring (Chunk 17)

| Route | Permission | Notes |
|---|---|---|
| `GET /v1/health/ready` | public | `{ ok: true }`, or 503 when the database does not answer. No detail, never cached. |
| `GET /v1/ops/health` | `operations.read` | `{ status, checkedAt, checks[9], alerts[] }`. Each check: `id`, `label`, `level` (`ok`, `warning`, `critical`, `unknown`), `value`, `unit`, `message`. This company only (workers and AI providers are platform-wide). |

Every response carries `X-Correlation-Id` and the security headers. Send your own `X-Correlation-Id` (8 to 64 of `A-Z a-z 0-9 . _ -`) to follow one action through the audit trail. Over the rate limit the answer is 429 `application/problem+json` with `Retry-After`.

## Mobile app (December 2026, F-WRK-01..08 and the exporter and client views)

Built in `apps/api/src/mobile*.ts`, tested in `apps/api/test/mobile.test.ts`. Every call sends `Authorization: Bearer` and `X-Org-Id`. The mobile app has three sign-ins (vendor, exporter, client) that all use `POST /v1/auth/login`; the app picks the membership whose role belongs to the chosen door (`worker`, `vendor_*` → vendor; `owner`, `manager`, `supervisor` → exporter; `buyer_*` → client).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/v1/mobile/sync/pull` | `progress.record` | Open tasks for this person (see scope below), with QR token and en/ur stage names. No buyer or vendor names. Open lots of confirmed or in-production orders only. |
| POST | `/v1/mobile/sync/push` | `progress.record` | `{ deviceId, commands[≤50] }`, commands `progress.record`, `stage.complete`, `issue.report` (`packages/shared/src/mobile.ts`). Each command is parsed and applied alone; the reply is `{ results[{ idempotencyKey, status, code?, message? }], serverTime }`. Statuses `applied`, `duplicate`, `late_entry` (device time more than 24 h old), `rejected` (never retry). Rejection codes `invalid`, `not_found`, `stage_closed`, `over_quantity`, `no_input`, `photo_size`. A database failure answers 5xx and the phone resends the whole batch; the keys make that safe. Photos travel inside the command as base64 (≤ 512 KB each, ≤ 3) and are stored once per client-chosen id in `stored_files`. |
| GET | `/v1/lots/by-qr/:token` | `progress.record` | Online fallback for a scan the phone cannot resolve from its cache. |
| GET | `/v1/issues?status=` | `progress.record` | Exporter staff see all issues; everyone else only the ones they reported. |
| POST | `/v1/issues/:id/resolve` | `orders.write` | |
| GET | `/v1/notifications` | `notifications.read` | Own in-app alerts (F-WRK-08). `POST /v1/notifications/read` marks all read. |
| GET | `/v1/mobile/dashboard` | `orders.read` | Active, on track, at risk, late, open issues, next five due. |
| GET | `/v1/mobile/orders`, `/v1/mobile/orders/:id` | `orders.read` | Exporter view: progress %, risk from the latest delivery prediction, stages with percent. |
| GET | `/v1/buyer/orders`, `/v1/buyer/orders/:id` | `buyer.read` | Client view, an allow-list: order code, PO, status, ship date, lines and stage percent. No vendor, section, worker, lot or photo field exists in it. Needs `memberships.customer_id`; confirmed or later orders of that customer only. |

**Scope** (from the membership): `vendor_*` sees only lot stages of `memberships.vendor_id` (none if unset); `worker` sees `memberships.section_id`, or every section-assigned stage when unset; exporter roles see all.

**Quantities.** The first stage of a lot accepts the lot size. A later stage accepts what the stage before it has finished: each `progress.record` with `qtyDone` raises the next stage's `qty_in`. `done + rejected` may never pass it (also a database check). Each update is two append-only events (`progress`, `reject`; `late_entry` for old device time) under one idempotency key (the second gets `:r`), written in the transaction that locks the lot stage, and emits `lot.stage_progress` on the outbox. Finishing a stage notifies exporter staff; when the last lot finishes it, the customer's app users get `order.stage_done`.

**Not built yet:** phone OTP and PIN sign-in, `/files/presign`, supervisor mode (F-WRK-07), an endpoint to assign a lot stage to a section or vendor and to link a membership to a vendor, section or customer (set in the database for now), and order creation or confirmation endpoints.

## Orders and evidence verification (December 2026, F-ORD-01..03)

Exporter staff only. Schemas: `packages/shared/src/orders.ts`.

| Method and path | Permission | What it does |
|---|---|---|
| `GET /v1/customers`, `POST /v1/customers` | `orders.read`, `customers.manage` | List or add customers. Duplicate names are refused |
| `GET /v1/orders`, `GET /v1/orders/:id` | `orders.read` | Newest 200 orders; detail has stage totals, lots and the last 100 production updates |
| `POST /v1/orders` | `orders.write` | Draft order with lines, stages (five by default) and lots. The same PO for the same customer is refused (409) |
| `POST /v1/orders/:id/status` | `orders.write` | One allowed life-cycle move; anything else is 409 |
| `GET /v1/files/:id` | `orders.read` | A stored photo as `{ id, mime, base64 }` |

Events (`order.created`, `order.updated`, `order.shipped`) come from the database triggers.

**Evidence:** a mobile progress report with photos, from anyone who is not owner, manager or supervisor, opens an `evidence_verification` approval request (supervisor, 7 days, then escalates), once per report. It is decided with the existing `/v1/approval-requests/:id/approve|reject`. The progress event is never changed, and **rejecting does not undo the counted quantity**.

## Company setup

`POST /v1/auth/onboard` takes `orgName` and, optionally, `exporterType` (`sports_goods`, `surgical_instruments`, `leather`, `garments`, `other`), `usualOrderQty`, `largestOrderQty`, `buyerCount`, `workshopCount`. `GET /v1/company/profile` (`orders.read`) returns them. A new order with no stages of its own gets the steps for the exporter type; an order over `largestOrderQty` is warned about on screen, never blocked.
