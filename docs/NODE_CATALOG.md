# Workflow node catalog

> Generated from the live node registry by `apps/api/scripts/node-catalog.ts` (`npx tsx scripts/node-catalog.ts`). Do not edit by hand; regenerate. The same data is served by `GET /v1/node-types`, including each node's full config JSON schema.

42 node types, 42 runnable. **Runnable** means the engine runs it or a handler is registered at the right version; only runnable nodes can be published. **Effect**: `none` (pure), `read`, `write` (changes business data through an existing service), `external` (sends something out). **Approval**: the node always stops for a person.

## action (9)

| Type | Name | What it does | Outputs | Effect | Permission | Approval | Runnable |
|---|---|---|---|---|---|---|---|
| `net.http_get` | HTTP request (read) | Reads a web address (GET) and returns its answer. Only public https addresses. Use it to look something up; it changes nothing. | default | none | integrations.manage |  | yes |
| `net.http_send` | HTTP request (send) | Sends data to a web address (POST, PUT, PATCH or DELETE). It changes something outside, so it only runs after a person approved. Only public https addresses. | default | external | integrations.manage | yes | yes |
| `sialtrace.agent.request_run` | Run an AI agent | Queues a run of one agent for a worker and returns at once with the run's id. The agent reads company data it may see and writes a result; it changes no order, invoice or message. Follow with the agent.run_completed even | default | write | agents.run |  | yes |
| `sialtrace.approval.request` | Ask for an approval | Creates a request in the approval center for a person to approve, reject or send back. Nothing happens to the record until someone acts on the decision. The center refuses a reviewer who could not decide it and a record  | default | write | approvals.request |  | yes |
| `sialtrace.delivery.publish_update` | Release an approved delivery update to the buyer | Sends the drafted buyer message of a delivery date change approval through the buyer's own channels. Refuses unless that approval is approved by a person who may approve buyer messages, belongs to this order's prediction | default | write | reports.approve |  | yes |
| `sialtrace.delivery.recalculate` | Recalculate delivery dates | Runs the Delivery Promise Engine for each open order the change touches, using the stage progress, vendor capacity, own workload and anonymous shared workshop load the run-as person may read. Each answer is stored with i | default | write | orders.read |  | yes |
| `sialtrace.delivery.request_review` | Ask staff to review a delivery prediction | For each prediction, opens a delivery date change approval for the order (one open at a time) and drafts the buyer's message, held until someone approves. The message says only the order, its status and the estimated dat | default | write | approvals.request |  | yes |
| `sialtrace.invoice.create_draft` | Create invoice draft | Asks the invoice service to create a milestone invoice. It stays a draft until someone sends it. The service refuses amounts that would pass the order value. | default | write | orders.write |  | yes |
| `sialtrace.invoice.record_reminder` | Record payment reminder | Notes in the invoice service that a payment reminder was prepared for the buyer. It sends nothing itself. Only allowed after a person has approved. | default | write | payments.receipt | yes | yes |

## approval (1)

| Type | Name | What it does | Outputs | Effect | Permission | Approval | Runnable |
|---|---|---|---|---|---|---|---|
| `approval.human` | Human approval | Pauses until a person with the right role approves or rejects. There is no auto-approve. | approved, rejected, timeout | none |  |  | yes |

## conditional (3)

| Type | Name | What it does | Outputs | Effect | Permission | Approval | Runnable |
|---|---|---|---|---|---|---|---|
| `control.branch` | If / else | Sends the run down `true` or `false` depending on a condition. | true, false | none |  |  | yes |
| `control.loop` | Repeat | The only way to go round again. Fires `again` up to maxIterations times, then `done`. Only a connection leaving `again` may point back at an earlier node. | again, done | none |  |  | yes |
| `control.switch` | Switch | Tries up to five conditions in order and sends the run down the output of the first one that is true, or `default` when none is. Use it instead of a chain of If / else. | case_1, case_2, case_3, case_4, case_5, default | none |  |  | yes |

## processing (24)

| Type | Name | What it does | Outputs | Effect | Permission | Approval | Runnable |
|---|---|---|---|---|---|---|---|
| `control.join` | Join | Waits for parallel branches. `all`: every branch ran. `any`: the first one. `n_of`: n of them. | default | none |  |  | yes |
| `control.wait` | Wait | Pauses the run for a fixed time without holding a worker. | default | none |  |  | yes |
| `data.aggregate` | Aggregate | Counts a list, or adds up, averages or finds the smallest or largest of a number field in it. | default | none |  |  | yes |
| `data.filter` | Filter list | Keeps the items of a list whose field passes a comparison. Besides equal, greater and so on: `missing` keeps items where the field is empty or absent, and `older_than_hours` keeps items whose date field is more than that | default | none |  |  | yes |
| `data.map_fields` | Map fields | Builds a new object by copying chosen fields from another one, under new names. Missing fields are left out. | default | none |  |  | yes |
| `data.set_fields` | Set values | Builds an object from fixed values you type in (a language, a tone, a focus), optionally on top of fields copied from another object. Use it to give a later step the settings it needs. | default | none |  |  | yes |
| `data.validate` | Check required fields | Sends the run down `valid` when every listed field is present and not empty, otherwise down `invalid` with the missing names. | valid, invalid | none |  |  | yes |
| `quality.rejection_rate` | Rejection rate check | Works out what share of a stage's input was rejected and whether it is over the allowed limit. | default | none |  |  | yes |
| `sialtrace.agent.get_run` | Read an agent run | How one agent run is going or ended: its status, its result when it succeeded, why it failed, and the approval it was handed to. Only the person who started the run, or a manager, may read it. | default | read | agents.read |  | yes |
| `sialtrace.approval.status` | Read an approval's status | The current status of one approval request. A request past its deadline is settled (expired or escalated) before it is read. | default | read | approvals.decide |  | yes |
| `sialtrace.buyer.communication_preferences` | Get buyer communication preferences | Which channels (email, WhatsApp, SMS) the buyer has switched on for reports. | default | read | orders.read |  | yes |
| `sialtrace.buyer.get` | Get buyer | A buyer's contact details and how their reports are approved. | default | read | orders.read |  | yes |
| `sialtrace.delivery.affected_orders` | Find orders a change affects | The open orders (confirmed, in production, ready to ship) that a change touches: one order, the order of a lot stage, or every order with work waiting at a vendor. Nothing is predicted. | default | read | orders.read |  | yes |
| `sialtrace.invoice.get` | Get invoice and payment status | One invoice with what was paid, what is still owed and its status. | default | read | payments.read |  | yes |
| `sialtrace.invoice.list` | List invoices | Milestone invoices, for one order, one buyer, or one status (e.g. overdue). | default | read | payments.read |  | yes |
| `sialtrace.notification.deliveries` | List message deliveries | Delivery status of report messages (queued, sent, failed…). Addresses and message text are not returned. | default | read | reports.read |  | yes |
| `sialtrace.order.get` | Get order | Finds one order (with its lines) by id or by order code. | default | read | orders.read |  | yes |
| `sialtrace.order.list` | List orders | Lists orders, newest first, optionally for one status or one buyer. | default | read | orders.read |  | yes |
| `sialtrace.production.outstanding_work` | Get outstanding work | Stages not finished yet (pending or in progress), for one order or one vendor or everything. | default | read | orders.read |  | yes |
| `sialtrace.production.progress` | Get production progress | Every stage of every lot of an order with its recorded quantities and status. | default | read | orders.read |  | yes |
| `sialtrace.qr.resolve_lot` | Resolve QR code | Finds the lot a printed QR token belongs to. | default | read | orders.read |  | yes |
| `sialtrace.report.list` | List buyer reports | Reports for a buyer with their approval status (pending_approval, approved, rejected). Default: waiting for approval. Report text and tracking links are not returned. | default | read | reports.read |  | yes |
| `sialtrace.vendor.assigned_jobs` | Get vendor's open jobs | Stages assigned to this vendor that are not finished (their outstanding deliveries). | default | read | vendors.read |  | yes |
| `sialtrace.vendor.get` | Get vendor | A vendor's display name, area, capabilities and status. | default | read | vendors.read |  | yes |

## terminal (1)

| Type | Name | What it does | Outputs | Effect | Permission | Approval | Runnable |
|---|---|---|---|---|---|---|---|
| `control.end` | End | Ends this path of the workflow. |  | none |  |  | yes |

## trigger (4)

| Type | Name | What it does | Outputs | Effect | Permission | Approval | Runnable |
|---|---|---|---|---|---|---|---|
| `trigger.event` | Business event | Started when an event of this type happens in the company. The event's fields are available as `trigger`. | default | none |  |  | yes |
| `trigger.manual` | Manual start | Started by a person pressing Run. The payload they give is available as `trigger`. | default | none |  |  | yes |
| `trigger.schedule` | Schedule | Started once or repeatedly at set times: one time, every n minutes, daily, weekly, monthly or cron, in a time zone, between optional start and end dates. | default | none |  |  | yes |
| `trigger.webhook` | Incoming webhook | Started by a call to the workflow's secret URL. The body is available as `trigger.data`. | default | none |  |  | yes |

