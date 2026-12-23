# Template library (F-AUT-18)

Twenty-six ready-made workflows in seven categories. Installing one creates an **ordinary, editable draft workflow** made of registered nodes (`packages/workflow/src/library/`). Nothing in the library is a picture of a workflow: every graph is validated and compiled against the real node registry by a test, and the behaviour of each one is run through the real interpreter with fake business services.

Related: [AUTOMATION_API.md](AUTOMATION_API.md) (endpoints), [WORKFLOW_ENGINE.md](WORKFLOW_ENGINE.md) (nodes, expressions, validation), [APPROVALS.md](APPROVALS.md), [DECISIONS.md](DECISIONS.md) ADR-040.

## 1. What a template contains

Each template (`LibraryTemplate`, `library/types.ts`) has all eleven of:

| Field | Meaning |
|---|---|
| Name, Description, Category | As listed in section 5. |
| Trigger | What starts it (an event, a schedule, a web address another system posts to, or a person). |
| Workflow graph | Real nodes and connections, laid out when loaded. |
| Required configuration (`params`) | The settings the person is asked for, each with a type, a default or "needed", limits and an example. Every setting names the exact step and field it is written into. |
| Required permissions | **Derived** from the graph's nodes (never typed by hand): to install (`workflows.write` plus every step's permission), to test (`workflows.run` plus them), to publish (`workflows.publish` plus them). |
| Approval requirements | In words (`approvals`) and as data: every human approval step with its role, wait and what happens on silence. |
| Failure handling | In words (`failureHandling`): what happens when a step fails, nobody answers or the data is incomplete. In the graph: every step that reaches outside has an error path, and every approval has `approved`, `rejected` and `timeout` paths that end somewhere visible. |
| Version | Raised when the graph or its settings change in a way an installed copy would notice. The installed copy records the version it came from. |
| Documentation | What it does and, as important, what it does not do. |
| Risks | What it could lead to once live: `buyer_message`, `business_record`, `financial_document`, `external_send`. |

## 2. Install flow (`POST /v1/workflow-templates/:id/install`)

1. **Validate permissions.** The caller needs `workflows.write` and the permission of every step. Otherwise 403, naming what is missing, before anything is created.
2. **Create a workflow draft.** An ordinary workflow in status `DRAFT`.
3. **Copy the template graph.** A deep copy; the template in code is never changed.
4. **Ask for required configuration.** The settings arrive in `config`. Each is checked by its own kind (https address without credentials or private hosts, whole number within limits, 24-hour time, weekday, id, one of a list). A bad value is refused with 422 and nothing is created. A required setting nobody gave is **not** an error: the draft is saved and `missing` names it.
5. **Validate node configuration.** The draft is run through the same validator as the builder. `issues` and `incomplete` come back; a draft with a setting missing has errors and **cannot be published**.
6. **Save the workflow.** Saved as version 1 with the change note `Installed from library template "…" vN`. An audit row `template.install` records the template, its version, the settings applied and what is missing.
7. **Allow testing.** The wizard's **Test on paper** plays the saved draft with the builder's Play engine (`POST /v1/workflows/preview`): nothing is sent, created or changed. Templates that start from a web address or a person carry an example payload (`testPayload`).
8. **Publish only after explicit confirmation.** Installing never publishes. Publishing is a separate call (see section 3).

`POST /v1/workflow-templates/:id/instantiate` with a `library:` id does the same as install with no settings.

## 3. Never switched on by accident

> A template that could send buyer messages, modify important business records or generate financial documents is never activated without the required approval and configuration.

Four independent layers hold this:

1. **Install is not publish.** The draft is `DRAFT`, has no active version and starts no trigger. Library templates are not seeded (`db:seed:flows --activate` does not touch them).
2. **Publish needs `confirm: true`** for any workflow installed from a template whose `risks` is not empty. Without it `POST /v1/workflows/:id/publish` answers **409** `confirmation_required` and lists the risks; the builder shows a second confirmation, and the wizard asks for a ticked "I have tested it and understand" box. The record of where a draft came from is the audit row, so saving the draft again does not remove the check.
3. **Configuration first.** A required setting that is missing leaves the graph invalid, so publish fails validation (422) however much confirmation is given.
4. **Approval inside the graph.** Every step that reaches a buyer, changes a record, creates an invoice or calls an outside address sits behind the `approved` output of a human approval (the engine also forces `approval_required` on such steps). A test removes the approvals from every template and shows that steps become unguarded, and another test proves none is unguarded as shipped.

Nothing is sent to a buyer by Exora itself. A "message" template, once approved, posts a small, allow-listed body (ids, order code, status, dates, the request name) to **the company's own messaging address**; vendor and worker names are never included.

## 4. Settings

Types: `text`, `multiline`, `url` (https only, no credentials, no private addresses), `integer`, `number`, `choice`, `multichoice`, `time` (24-hour), `weekday`, `uuid`. Text is written into an expression only quoted and escaped, so a setting cannot change the shape of an expression. The wizard builds its form from `params`; the server checks again.

New and extended nodes added for the library (`packages/workflow/src/nodes/data.ts`):
- `data.set_fields` builds an object from fixed values on top of an optional source (used to build agent inputs and bodies without code).
- `data.filter` gained the operators `missing` (absent, null, blank text or an empty list) and `older_than_hours` (a date older than a number of hours; uses the run's clock).

## 5. The 26 templates

(Generated from the library code; the test suite asserts the names and categories.)

### Order management

| # | Template | Starts | Settings | Approvals | Can lead to |
|---|---|---|---|---|---|
| 1 | New order processing | An order is created (order.created) | 3 optional | manager (48 h, reject); manager (48 h, reject) | nothing outside Exora |
| 2 | Chat-to-order draft | Your chat or email bridge posts {customerId, messages:[{from, text}]} to the workflow's web address | 1 optional | none needed | Can lead to a change in an order or another business record |
| 3 | Missing information reminder | Every day at a time you choose | 5 optional | manager (48 h, reject) | nothing outside Exora |
| 4 | Order change detection | Your mail or chat bridge posts {orderId, source, revisedText} to the workflow's web address | none | none needed | Can lead to a change in an order or another business record |
| 5 | Buyer approval request | An order is confirmed (order.approved) | **Messaging address**, 2 optional | manager (48 h, reject) | Can lead to a message reaching a buyer; Sends data to a web address outside Exora |

### Production

| # | Template | Starts | Settings | Approvals | Can lead to |
|---|---|---|---|---|---|
| 6 | Production stage completion | A lot finishes a stage (production.stage_completed) | 3 optional | manager (48 h, reject); manager (48 h, reject) | nothing outside Exora |
| 7 | Production delay alert | Every 6 hours | 4 optional | supervisor (24 h, escalate) | nothing outside Exora |
| 8 | Daily production summary | Every day at a time you choose | 3 optional | manager (24 h, reject) | nothing outside Exora |
| 9 | Vendor deadline reminder | A vendor is assigned to a lot stage (vendor.assigned) | **Messaging address**, 3 optional | manager (48 h, reject) | Sends data to a web address outside Exora |
| 10 | Outstanding work escalation | Every day at 08:00 | 4 optional | manager (24 h, escalate) | nothing outside Exora |

### Evidence

| # | Template | Starts | Settings | Approvals | Can lead to |
|---|---|---|---|---|---|
| 11 | Evidence submission processing | Progress is recorded with photos (progress.recorded, hasPhotos = true) | 3 optional | supervisor (24 h, reject) | nothing outside Exora |
| 12 | Evidence verification request | Your system posts {qrToken, claim:{stageCode, quantityDone}, evidence:[…]} to the workflow's web address | none | none needed | Can lead to a change in an order or another business record |
| 13 | Evidence rejection notification | An evidence-verification approval is rejected or sent back (approval.decided) | **Messaging address**, 2 optional | supervisor (24 h, reject) | Sends data to a web address outside Exora |
| 14 | Buyer progress report | A person presses Run and gives the order id: {"orderId": "…"} | 2 optional | none needed | Can lead to a message reaching a buyer |

### Delivery

| # | Template | Starts | Settings | Approvals | Can lead to |
|---|---|---|---|---|---|
| 15 | Delivery risk detection | The rules engine raises a delivery risk (delivery.risk_detected) | 3 optional | manager (24 h, escalate) | nothing outside Exora |
| 16 | Recalculation request | An order changes (order.updated) while in the status you choose | 1 optional | none needed | nothing outside Exora |
| 17 | Approved delivery update | A delivery-date-change approval is approved (approval.decided) | **Messaging address**, 2 optional | manager (48 h, reject) | Can lead to a message reaching a buyer; Sends data to a web address outside Exora |
| 18 | Shipment tracking notification | An order is marked shipped (order.shipped) | **Messaging address**, 2 optional | manager (48 h, reject) | Can lead to a message reaching a buyer; Sends data to a web address outside Exora |

### Compliance

| # | Template | Starts | Settings | Approvals | Can lead to |
|---|---|---|---|---|---|
| 19 | Missing compliance document reminder | An order is confirmed (order.approved) | 4 optional | manager (48 h, reject); owner (24 h, reject) | nothing outside Exora |
| 20 | Traceability history export request | A person presses Run and gives the order id: {"orderId": "…"} | **Records system address**, 2 optional | owner (48 h, reject) | Sends data to a web address outside Exora |

### Finance

| # | Template | Starts | Settings | Approvals | Can lead to |
|---|---|---|---|---|---|
| 21 | Milestone invoice draft | An order is confirmed (order.approved) | 5 optional | owner (48 h, reject) | Can create or touch a financial document (invoice or payment reminder); Can lead to a change in an order or another business record |
| 22 | Overdue payment reminder | Every day at a time you choose | 3 optional | owner (48 h, reject) | Can create or touch a financial document (invoice or payment reminder); Can lead to a message reaching a buyer; Can lead to a change in an order or another business record |
| 23 | Payment status reconciliation reminder | Every week on a day and time you choose | 4 optional | manager (72 h, reject) | nothing outside Exora |

### Reporting

| # | Template | Starts | Settings | Approvals | Can lead to |
|---|---|---|---|---|---|
| 24 | Weekly exporter report | Every week on a day and time you choose | 4 optional | none needed | nothing outside Exora |
| 25 | Vendor performance report | Every month on a day you choose | **Vendor id**, 2 optional | none needed | nothing outside Exora |
| 26 | Buyer order report | An order is marked shipped (order.shipped) | 2 optional | none needed | Can lead to a message reaching a buyer |

## 6. API

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /v1/workflow-templates` | `workflows.read` | Adds `library[]` (summaries) and `libraryCategories[]`; `q` and `category` filter it. `builtin` and `items` unchanged. |
| `GET /v1/workflow-templates/library:<slug>` | `workflows.read` | Everything needed before installing: `params`, `approvals`, `approvalSteps`, `failureHandling`, `risks`, `permissions {steps, install, test, publish}`, `documentation`, `version`, `testPayload`, `graph`. |
| `POST /v1/workflow-templates/library:<slug>/install` | `workflows.write` + step permissions | `{name, description?, config?}` → 201 `{workflow, issues, missing, applied, incomplete, requiresConfirmation, risks, template, nextSteps}`. 403 lacking permissions, 422 bad settings, 409 name in use. |
| `POST /v1/workflows/:id/publish` | `workflows.publish` | Body optional: `{confirm?: boolean}`. 409 `confirmation_required` for risky templates without it. |

## 7. Tests

- `packages/workflow/src/library/library.test.ts`: for every template, graph validity (validates and compiles once configured), configuration requirements (a required setting with no default leaves the copy invalid; wrong values and unknown keys are refused; settings land in real steps), approvals (three outputs, error paths, nothing unguarded, declared risks cover derived risks) and `applyConfig` safety (template not mutated, hostile text quoted, private addresses refused).
- `packages/workflow/src/library/library.run.test.ts`: expected execution behaviour per template, run through the real interpreter with fake business services: happy path, refusal, silence, unreadable data, trigger filters, exact bodies sent (and that no vendor name is in them), and that rehearsals create and record nothing.
- `packages/workflow/src/nodes/data.test.ts`: `data.set_fields` and the new filter operators.
- `apps/api/test/template-library.test.ts`: listing, detail, install permissions, settings, drafts left incomplete, all 26 installed through the API as drafts with nothing started, test on paper, publish confirmation, company isolation.
- `apps/web/src/lib/automation/library.test.ts`: the console's settings checks.

## 8. What is not built, and why

- **No evidence, shipment tracking, compliance-document or traceability-export services exist yet.** Templates for those use what does exist: progress events, approvals, the agents, webhooks from the company's own bridges, and a send to the company's own address. They do not pretend to read a carrier or a document store.
- **No looping at run time.** A run handles one record or an aggregate (a count, a first match). "Every overdue invoice" is the first never-reminded one per run.
- **Buyer delivery is not Exora's.** Nothing here sends WhatsApp or email to a buyer by itself; see [EMAIL_INTEGRATION.md](EMAIL_INTEGRATION.md) for what email can do.
- **Nothing has run against a real model or provider.** Agent steps queue an agent run; the behaviour tests use a fake queue. Seeing the wizard in a signed-in browser has not been done (the built-in browser cannot sign in to Clerk); the wizard is type-checked, linted and its settings checks are tested.

## 9. Built-in delivery promise workflows (Chunk 15, F-AUT-20)

These are not part of the 26-template library: they are built-in starters (`packages/workflow/src/templates-delivery.ts`, listed by `GET /v1/workflow-templates` under `builtin`), copied into a workflow like the other starters and switched on only when someone publishes the copy.

| Id | Starts on | Does |
|---|---|---|
| `builtin:delivery-promise-delay` | `delivery.risk_detected` | recalculate, then request review if needed |
| `builtin:delivery-promise-stage-completed` | `production.stage_completed` | same |
| `builtin:delivery-promise-vendor-assigned` | `vendor.assigned` | same |
| `builtin:delivery-promise-capacity-changed` | `vendor.capacity_changed` | same, for every open order at that vendor |
| `builtin:delivery-promise-quantity-changed` | `order.quantity_changed` | same |
| `builtin:delivery-promise-buyer-request` | `order.updated` when `requestedShipDate` changed | same |
| `builtin:delivery-promise-release-update` | `approval.decided` for an approved `delivery_date_change` raised by this feature | release the held buyer message |

None sends anything to a buyer except the last, and that only for an approval that is exactly approved. See [DELIVERY_PROMISE_ENGINE.md §10.8](DELIVERY_PROMISE_ENGINE.md#108-api-and-workflow-operations).
