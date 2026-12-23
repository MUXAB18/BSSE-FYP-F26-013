# Business connectors (Chunk 10, ADR-032)

Connectors let a workflow read and act on real SialTrace data. Each operation is a node type `sialtrace.<operation>` registered next to the control nodes, so the editor, the validator and the worker treat them like any other node.

## 1. What exists in the platform (inspected, not assumed)

| Area | What is really there | Connector approach |
|---|---|---|
| Invoices, payments | `InvoicesService` (create, list, get, send/reminder, receipts, reverse), numbering, "already paid", order-value cap, audit rows. | Calls the service. |
| Reports, buyer approval, notifications | `ReportsService` (list, approve, reject, deliveries, retry, channels). | Calls the service (reads only; approve/reject stay human). |
| Approvals | The engine's own `approval.human` node and `AutomationApproval`. | Reused; connectors never approve. |
| Orders, order lines | Tables with RLS. **No API service.** | Plain tenant-scoped reads of stored columns. |
| Customers (buyers), channel preferences | Tables. Only `setChannels` is a service. | Plain reads. |
| Production stages, lots, QR | Tables (`lots.qr_token`, `lot_stages`, `progress_events`). No service. | Plain reads of stored quantities and statuses. |
| Vendors | Table. No service. | Plain read of display fields only (see privacy). |
| Evidence, shipment tracking, compliance | **Nothing.** Progress events carry photo file ids only; there is no evidence, verification, shipment or compliance model. | Not built. |
| Notifications | `report_deliveries` (status only). Sending is the worker's delivery job, not a service to call. | Read delivery status. |

"Plain reads" contain no business rules and no derived figures. They exist only because there is no service to call; when an order service is written they should move behind it (`apps/api/src/business/ports.ts` is the only place to change).

## 2. The connector interface (`packages/workflow/src/connectors/types.ts`)

Every operation declares: connector id, name and description; `effect` (`read` or `write`); `approval` (`none` or `required`); the permission the run-as person must hold; an input schema (editor) and an input check (zod, run time); an output schema; a config schema; an idempotency rule; limits (timeout, retry, max items); and `backedBy`, the service method or table it uses. Operations call **ports** (`BusinessPorts`); the workflow package never imports a service or writes a business table. `apps/api/src/business/ports.ts` builds the ports from the existing services; the API process only lists and validates the nodes, the worker runs them.

**Errors.** A service failure becomes a `PortError`: `not_found`, `conflict` and `invalid` become a permanent node error (no retry, can be routed down the error path); `unavailable` (database trouble, unknown error) is retried with backoff. Missing records are errors, not empty results.

**Idempotency.** Reads change nothing. Writes receive the engine's per-step key (`<execution>:<node>`, the same on every retry) and pass it to the owning service, which records it in the audit trail and returns the first result on a repeat. The service takes the order or invoice row lock before checking, so two simultaneous calls with one key create one record.

**Rehearsals.** A write in a rehearsal (shadow) run returns `{ dryRun: true }` and calls no service.

**Who acts.** The engine runs a workflow as the person who published it and checks the node's permission before the handler runs (message: "Permission denied: running as this workflow's publisher needs …"). The connector checks again. Writes need that person (their id goes in the audit row).

## 3. Operations

| Operation (`sialtrace.…`) | Effect | Approval | Permission | Backed by |
|---|---|---|---|---|
| `order.get` | read | none | orders.read | orders, order_lines |
| `order.list` | read | none | orders.read | orders |
| `buyer.get` | read | none | orders.read | customers |
| `buyer.communication_preferences` | read | none | orders.read | channel_preferences, customers |
| `production.progress` | read | none | orders.read | lots, lot_stages, order_stages |
| `production.outstanding_work` | read | none | orders.read | lot_stages |
| `qr.resolve_lot` | read | none | orders.read | lots (qr_token) |
| `vendor.get` | read | none | vendors.read | vendors (display fields) |
| `vendor.assigned_jobs` | read | none | vendors.read | lot_stages (vendor_id) |
| `invoice.list` | read | none | payments.read | `InvoicesService.list` |
| `invoice.get` (payment status) | read | none | payments.read | `InvoicesService.get` |
| `invoice.create_draft` | **write** | none (the invoice stays a draft until a person sends it) | orders.write | `InvoicesService.create` |
| `invoice.record_reminder` | **write** | **required** | payments.receipt | `InvoicesService.send` (reminder) |
| `report.list` (buyer approval status) | read | none | reports.read | `ReportsService.list` |
| `notification.deliveries` | read | none | reports.read | `ReportsService.deliveries` |
| `approval.request` | **write** (a request only; the record is not changed) | none | approvals.request | `ApprovalsService.create` (source `workflow`, no requester) |
| `approval.status` | read | none | approvals.decide | `ApprovalsService.status` (settles expiry first) |

**Human approval.** A node marked `required` is refused at validation (and so at publish) unless every path from a trigger to it passes through the `approved` output of a Human approval (code `approval_required`; a path through `rejected` or `timeout`, or one that skips the approval, is refused). At run time the connector also refuses when no upstream approval says `approved`. Creating an approval request is the existing `approval.human` node.

**Privacy.** Vendor operations never select `legalName` or `contactPhone`. Report operations return no template text, facts or tracking token; delivery operations return no address or message text. Production rows name the assignee by display name only.

## 4. Requested, not built, and why

- **Create an order draft, request an order change:** there is no order service; writing order rows from a workflow would be a second order implementation (code numbering, totals, stage snapshots).
- **Order history:** no order history record exists. Progress events exist but are not exposed as "history".
- **Delayed stages:** the definition of "delayed" exists only in client code on demo data (`apps/web/src/lib/domain`), not on the server.
- **Vendor performance records:** no table or server-side scoring rule.
- **Evidence retrieval, verification status, request evidence review; shipment information and tracking; compliance:** no models or services.
- **Create an approval request for a buyer:** since Chunk 11 the approval center (`docs/APPROVALS.md`) has a `buyer_approval` kind and `approval.request` creates it. Buyer reports still use `ReportsService.approve`, and the Human approval node still gates a run; neither changed.
- **Generate invoice from rules / send payment reminder to the buyer:** the invoice service only records that a reminder was prepared; it sends nothing. The connector does the same.
- **Approve/reject a report, record a receipt:** deliberately not offered; these are human decisions (no auto-approve, decision D8).

## 5. Added in Chunk 11

`approval.request` and `approval.status` (above) join the approval center (`docs/APPROVALS.md`): a workflow can ask for any kind of approval (including `high_risk_action`) and read the outcome, or start from the `approval.decided` event. They are 17 operations in six connectors. The business rules engine (`docs/RULES.md`) does not use connector nodes: its actions call the same services directly.

## 6. Added in Chunk 15: the `delivery` connector (F-AUT-20)

Four operations over `DeliveryPromiseService` (`apps/api/src/delivery-promise.service.ts`), which calls the Delivery Promise Engine. None of them estimates a date itself.

| Operation (`sialtrace.…`) | Effect | Approval | Permission | What it does |
|---|---|---|---|---|
| `delivery.affected_orders` | read | none | orders.read | Which open orders a reason concerns (`reason`, and an order, vendor or lot stage). |
| `delivery.recalculate` | write | none | orders.read | Predicts each affected order (`config.maxOrders`, default 20, at most 50) and **stores** each prediction. Returns `count, truncated, failed, reviewCount, reviewPredictionIds, items`. Changes no order and tells no buyer. A rehearsal returns an empty result and stores nothing. |
| `delivery.request_review` | write | none | approvals.request | Opens one `delivery_date_change` approval for each prediction that needs review and holds the buyer message as a draft report. Finds the open one instead of making a second. |
| `delivery.publish_update` | write | none (the approval itself is verified on the server) | reports.approve | Releases the held buyer message of an approved review, through the buyer's own channels, once. Refused unless the approval is exactly approved and still valid. |

Writes run as the person who published the workflow. Details, the review policy and the buyer gate: [DELIVERY_PROMISE_ENGINE.md §10](DELIVERY_PROMISE_ENGINE.md#10-integration-with-automation-chunk-15-f-aut-20). With them there are 23 operations in eight connectors.
