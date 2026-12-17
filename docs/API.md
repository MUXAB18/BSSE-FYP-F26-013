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
