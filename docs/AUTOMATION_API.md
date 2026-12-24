# Automation API (Chunk 07)

HTTP layer over the workflow engine, triggers and queue. Code: `apps/api/src/flow.controllers.ts`, `workflows.service.ts`, `executions.service.ts`, `operations.service.ts`, `triggers.service.ts`. Request schemas: `packages/shared/src/flow-api.ts`. Tests: `apps/api/test/flow-api.test.ts`, `triggers.test.ts`.

Everything below reads and writes real tables. There are no stored or sample figures. Nothing here was run against a real provider or a deployed host.

## 1. Conventions

- **Auth:** `Authorization: Bearer <access token>` and `X-Org-Id: <company id>`. The guard checks the token, the live session, an active membership in that company, and the route's permission (deny by default). The only public route here is the webhook receiver.
- **Tenant scope:** the company is always the one from the membership. Bodies and queries are strict zod schemas, so an `orgId` field is a 400. An id from another company is **404**, never 403. Reads use the tenant client (explicit `org_id` plus row level security); the engine and store take the company as an argument.
- **Errors:** RFC 7807 `application/problem+json` (`title`, `status`, `errors[]`). 400 invalid input or cursor · 401 not signed in · 403 role lacks the permission · 404 not found or not yours · 409 wrong state or name taken · 422 the workflow itself is invalid (`errors` lists each problem).
- **Lists:** `GET` returns `{ items, nextCursor }`. `?limit=` 1 to 100 (default 25), `?cursor=` from the previous page. Newest first, keyset paging, so rows added while paging are not repeated or skipped. Unpaged lists are named in the table.
- **Audit:** every change writes an `audit_log` row (`workflow.create`, `workflow.publish`, `execution.cancel`, `approval.decide` and so on) with the actor, IP and user agent.

## 2. Permissions

| Permission | Owner | Manager | Supervisor | Others | Allows |
|---|---|---|---|---|---|
| `workflows.read` | yes | yes | yes | no | see workflows, versions, runs, events, triggers, analytics, templates |
| `workflows.write` | yes | yes | no | no | edit drafts, validate a graph, templates |
| `workflows.publish` | yes | yes | no | no | publish, pause, resume, archive, switch triggers and schedules |
| `workflows.run` | yes | yes | no | no | start, cancel, replay runs |
| `approvals.decide` | yes | yes | yes | no | see and answer approvals assigned to you or your role (the engine checks the assignment again) |
| `operations.read` | yes | yes | no | no | queue, jobs, dead letters, workers |
| `operations.manage` | yes | yes | no | no | resolve a dead letter |
| `integrations.manage` | yes | no | no | no | rotate webhook secrets and URLs, see a new webhook secret at publish |
| `audit.read` | yes | no | no | no | audit log |

Publishing also checks the publisher: a node that needs a permission the publisher lacks (or a connection that is not the company's) is a validation error.

## 3. Endpoints

`P` = permission. Request bodies and queries are in `flow-api.ts`.

### Workflows and versions
| Method and route | P | Notes |
|---|---|---|
| `GET /v1/workflows` | read | `status`, `q`, `includeArchived`, paged |
| `POST /v1/workflows` | write | `{name, description?, graph?}` → 201 `{workflow, issues}`; 409 name taken |
| `GET /v1/workflows/:id` | read | |
| `PATCH /v1/workflows/:id` | write | `{name?, description?}`; 409 if archived |
| `POST /v1/workflows/validate` | write | `{graph}` → `{ok, errors, warnings, issues[]}`, saves nothing |
| `POST /v1/workflows/:id/validate` | read | checks the stored draft (else the active version) |
| `GET /v1/workflows/:id/versions` | read | history, newest first (unpaged: one row per version) |
| `GET /v1/workflows/:id/versions/:no` | read | with its graph |
| `GET /v1/workflows/:id/versions/compare?from=&to=` | read | node and edge differences |
| `PUT /v1/workflows/:id/draft` | write | `{graph, changeNote?}` → saved with `issues`; 400 malformed graph |
| `POST /v1/workflows/:id/draft` | write | opens a draft from the active version |
| `POST /v1/workflows/:id/versions/:no/restore` | write | copies an old version into the draft |
| `POST /v1/workflows/:id/publish` | publish | validate, freeze, activate, create triggers; 422 with problems; 409 nothing to publish. Webhook secret shown once, only with `integrations.manage` |
| `POST /v1/workflows/:id/pause`, `/resume`, `/archive` | publish | switches triggers off or on; 409 wrong state; an archived workflow cannot be edited or run |

### Executions and approvals
| Method and route | P | Notes |
|---|---|---|
| `POST /v1/workflows/:id/executions` | run | `{payload?, requestId?, triggerNodeId?, shadow?, versionNo?}` → 202 `{executionId, status, duplicate}`. The same `requestId` returns the same run. Only database work happens in the request; nodes with outside effects run in a worker. 409 if the workflow is not active |
| `POST /v1/workflows/:id/run` | run | queues a manual start through the event path (Chunk 06) |
| `GET /v1/executions`, `GET /v1/workflows/:id/executions` | read | `workflowId`, `status`, `triggerKind`, `from`, `to`, `shadow`, paged |
| `GET /v1/executions/:id` | read | run, version, nodes in plan order, approvals |
| `GET /v1/executions/:id/nodes/:nodeKey` | read | input, output, every attempt, log lines, artifact names. Secrets are redacted |
| `GET /v1/executions/:id/logs` | read | `after`, `limit`, `level`; `next` is the last id for the next call |
| `POST /v1/executions/:id/cancel` | run | `{reason?}`; cancelling a finished run changes nothing |
| `POST /v1/executions/:id/replay` | run | new run, same input and version; the old run is untouched |
| `GET /v1/approvals`, `GET /v1/approvals/:id` | decide | owner sees all; others only theirs. `status`, `executionId`, paged |
| `POST /v1/approvals/:id/decision` | decide | `{outcome: "approved"|"rejected", comment?}`; 404 if not visible, 403 not assigned, 409 already decided |

### Triggers, schedules, events
| Method and route | P | Notes |
|---|---|---|
| `GET /v1/event-catalog` | read | events that can really be emitted |
| `GET /v1/flow-triggers` | read | `workflowId`, `kind`, `enabled`, paged |
| `POST /v1/flow-triggers/:id/enable`, `/disable` | publish | 204 |
| `POST /v1/flow-triggers/:id/rotate-secret`, `/rotate-url` | integrations | shown once |
| `GET /v1/flow-triggers/:id/deliveries` | read | webhook call log, paged |
| `GET /v1/flow-schedules` | read | unpaged: at most a few per workflow |
| `POST /v1/flow-schedules/:id/pause`, `/resume` | publish | |
| `GET /v1/flow-schedules/:id/history` | read | paged |
| `GET /v1/flow-events` | read | `status`, `type`, `from`, `to`, paged |
| `GET /v1/flow-events/:id` | read | payload and the triggers and runs it caused |
| `POST /v1/webhooks/:token` | public | see TRIGGERS.md |

### Operations, analytics, audit, templates
| Method and route | P | Notes |
|---|---|---|
| `GET /v1/queue` | operations.read | this company's job counts by status, run counts, oldest waiting job, retrying jobs, unresolved dead letters, pending approvals |
| `GET /v1/queue/jobs` | operations.read | `status`, `executionId`, paged; payloads are never shown |
| `GET /v1/queue/dead-letters` | operations.read | `resolved`, paged |
| `POST /v1/queue/dead-letters/:id/resolve` | operations.manage | `{resolution}`; 404 if already resolved |
| `GET /v1/workers` | operations.read | worker processes from heartbeats: status, load, totals, `alive`. Platform-wide (workers serve every company); host names and process ids are not shown. No heartbeat for 60 s = `UNRESPONSIVE` |
| `GET /v1/automation-analytics` | read | `from`, `to` (default last 30 days, at most 366), `workflowId`. Counts, success rate, duration average, p50 and p95, per day, top workflows, by trigger, failing node types, events, approvals, schedule results, webhook results |
| `GET /v1/audit-logs` | audit.read | `action`, `entity`, `entityId`, `actorUserId`, `from`, `to`, paged |
| `GET /v1/workflow-templates` | read | `{builtin[], items[], nextCursor}`; built-ins first page only; `q`, `category` |
| `GET /v1/workflow-templates/:id` | read | `builtin:<slug>` or a saved id, with the graph |
| `POST /v1/workflow-templates` | write | `{name, description?, category?, graph}` or `{name, fromWorkflowId, fromVersionNo?}` → 201 |
| `DELETE /v1/workflow-templates/:id` | write | own templates only; built-ins are 422 |
| `POST /v1/workflow-templates/:id/instantiate` | write | `{name}` → new workflow with a draft copy, nothing runs until it is published |

## 4. Business service boundary

The automation layer reads facts and asks the owning services to act; it does not implement orders, production, vendors, customers, evidence, invoices or shipments itself.

- **Today** the API only calls `WorkflowVersioning`, `ExecutionEngine` and the trigger services, and the existing reports service where that is needed. Order, lot, progress and vendor changes are emitted by the database, never made by the engine.
- **Enforced:** `packages/workflow/src/templates.test.ts` fails if any non-test file in the workflow package writes an order, line, stage, lot, vendor, customer, report, delivery, progress or section table.
- **Rule for new nodes:** a node that changes business data must call the existing service through a port passed to its implementation. There is no orders, vendor or invoice service in the API yet, so no such node exists, and none was faked.

## 5. Not built, and why

- **Agent management.** There is no agent model, AI node or agent table anywhere in the platform (AI features are planned: `packages/ai`). A CRUD for something that does not exist would be a fake endpoint. Worker processes are covered by `/v1/workers`.
- **Integration configuration** already exists as `/v1/connections` (catalog, connect, check, disconnect, OAuth). Publishing validates that a node's connection belongs to the company.
- Node catalog for an editor (names and config schemas of node types) is not exposed yet; the zod config schemas need a serialiser.
- Screens: built in Chunk 08 (section 6).

## 6. Additions for the dashboard (Chunk 08)

The dashboard needed a few things the first API did not give. They are additions; nothing above changed shape.

| Route or parameter | P | Notes |
|---|---|---|
| `GET /v1/workflows?sort=created\|updated\|name&trigger=EVENT\|SCHEDULE\|MANUAL\|WEBHOOK` | read | `name` pages A to Z. `trigger` filters by the kind of trigger on the live version. Workflows have no category field, so the dashboard's category filter is the trigger kind |
| each row of `GET /v1/workflows` | read | adds `ownerName`, `triggerKinds[]` and `stats {runs, completed, failed, successRate, lastRunAt, lastRunStatus, lastExecutionId}` |
| `POST /v1/workflows/:id/duplicate` | write | `{name}` → 201, a new draft with the graph of the draft (else live) version; audited as `workflow.duplicate` |
| `DELETE /v1/workflows/:id` | publish | 204. Only a workflow that was never published and never ran; otherwise 409 (published versions are immutable, so it can only be archived). Audited as `workflow.delete` |
| `GET /v1/executions?q=` | read | a full execution id, or part of the workflow name |
| `GET /v1/automation-analytics` | read | adds `workflows {total, draft, active, paused, archived}` |
| `GET /v1/flow-schedules` | read | each schedule adds `workflowName` |

### The web module

- Route: `/automation`, its own app outside the `(exporter)` shell (own top bar and sidebar), code in `apps/web/src/features/automation`, shared pieces in `components/automation` and `lib/automation`. `/automationengine/*` still works and redirects.
- **Sign-in:** Clerk, the same as the Exora app (ADR-035), in the console's own card with no sign-up. Calls go through the existing `/api/exora/*` Clerk proxy (it asks Clerk for the session token on the server and adds `Authorization` and `X-Org-Id`; the browser never holds an API token). Signing out ends the Clerk session.
- **Only the administrator uses automation:** the API has `AUTOMATION_ADMINS` (emails, comma separated; development defaults to `admin@exora.com`). Every automation permission (`ADMIN_ONLY_PERMISSIONS`, `@exora/shared`: workflows read/write/publish/run, approvals, queue, rules, automations, integrations) needs the role **and** the administrator, otherwise the guard answers 403 "Automation is for the administrator only", reads included. `audit.read` is unchanged. Only a Clerk session counts as an administrator (verified email); a password account never does. `GET /v1/auth/me` adds `admin` and `canUseAutomations` for the screens; anyone else sees a card saying automation is for the administrator only. Code that builds the API without the option (the tests) gets no extra rule.
- **Administrator account (local development):** create `admin@exora.com` (or any email on the list) in the Clerk dashboard with a password you choose, then `npm run db:deploy`, `npm run db:seed:automation` (makes that email the owner of Exora's own workspace: the company named by `AUTOMATION_ORG`, else the one with the slug `exora`, which it creates as "Exora" the first time; it never uses a customer's company; sets no password; refuses to run in production), then `npm run dev:api` (needs `CLERK_SECRET_KEY`) and sign in at `/automation`. The console is empty until workflows are made: use **Templates**.
- Navigation follows the role (`ROLE_PERMISSIONS` from `@exora/shared`); the server still checks every call. A supervisor sees no queue, integrations or audit; a worker sees no automation data.
- The API is scoped to one company, so the "tenant" shown with executions is that company (sidebar header, with a switcher for people in several).
- AI agents, Models and Business rules are "Soon" pages with no controls: there is no backend for them.
- The Builder is read-only (structure, check, versions, restore as draft). The visual editor is not built.

## 7. Additions for the visual builder (Chunk 09)

- `GET /v1/node-types` (needs `workflows.read`) returns `{items}`: one entry per node type registered on the server, built from the same registry the engine runs (`nodeCatalog` in `packages/workflow/src/catalog.ts`). Each entry has `type, version, name, description, category, inputs, outputs` (port names), `configSchema` (JSON Schema made from the zod config), `configDefaults`, `inputSchema`, `outputSchema`, `outputDependsOnConfig`, `exprFields`, `sideEffect`, `permission`, `timeoutMs`, `retry` and `runnable` (true when an implementation is registered). The editor lists only `runnable` types, so it cannot offer a node the engine cannot execute.
- New data nodes (pure, no side effects, 5 s timeout, at most 5000 items): `data.map_fields`, `data.filter`, `data.aggregate`, `data.validate` (ports `valid` / `invalid`).
- The editor validates by calling `POST /v1/workflows/validate` with the canvas graph (debounced and on demand). It saves with `PUT /workflows/:id/draft`, publishes with `POST /workflows/:id/publish` (the server re-validates), and starts test runs with `POST /workflows/:id/executions` (`shadow: true` by default). Editing a published version calls `POST /workflows/:id/draft` or `.../versions/:no/restore`, so a published version is never changed.
- Run overlay: `GET /executions/:id` (statuses and durations) drawn on the graph of the run's own version; `GET /executions/:id/nodes/:key` for input, output, error and logs. A step with no run row in a finished execution is shown as skipped (derived; the engine has no SKIPPED status).

## 8. Business connectors (Chunk 10)

Fifteen `sialtrace.*` node types now appear in `GET /v1/node-types` (with `connector` metadata: effect, approval, idempotency, `backedBy`, and `requiresApproval`). Validation adds the rule `approval_required`. See `docs/CONNECTORS.md` for every operation, what is read-only, what changes data and what needs a human approval. `POST /v1/invoices` and `POST /v1/invoices/:id/send` are unchanged for REST callers; the service gained an optional idempotency key used only by the connectors, and `GET /v1/invoices` accepts `orderId`.

## 9. Approval center and business rules (Chunk 11)

Routes (permissions in brackets); full detail in `docs/APPROVALS.md` and `docs/RULES.md`.

- `GET/POST /v1/approval-requests` [approvals.decide / approvals.request], `GET /v1/approval-requests/kinds`, `GET /v1/approval-requests/:id` (with history), `POST /v1/approval-requests/:id/{approve,reject,request-changes,reassign,escalate,comments}` [approvals.decide], `POST …/:id/{cancel,resubmit}` [approvals.request].
- `GET /v1/rule-sets`, `POST /v1/rules/validate`, `GET /v1/rules`, `GET /v1/rules/:id`, `GET /v1/rules/:id/firings`, `POST /v1/rules/:id/test` [rules.read]; `POST /v1/rules`, `POST /v1/rules/:id/{versions,activate,deactivate}`, `POST /v1/rules/apply` [rules.manage]; `PUT /v1/customers/:id/invoice-mode` [customers.manage].
- New permissions: `approvals.request`, `approvals.manage`, `rules.read`, `rules.manage`. Owner and manager hold all four; supervisor holds `approvals.request` (and `approvals.decide` as before).
- New events for triggers: `approval.requested`, `approval.decided`, `delivery.risk_detected`. New connector nodes: `sialtrace.approval.request`, `sialtrace.approval.status`.
- Error bodies for rules may carry `issues` (`[{path, message}]`, 422) or `conflicts` (`[{ruleId, name, reason}]`, 409) next to the usual `errors` strings.
- Worker settings: `APPROVAL_EXPIRY_MS` (default 30000), `RULES_SWEEP_MS` (default 60000); 0 switches a job off.

## 10. Agents (Chunk 12)

Full detail in `docs/AGENTS.md`. Routes under `/v1/agents` (permissions in brackets):

- `GET /v1/agents`, `GET /v1/agents/:id`, `GET /v1/agents/providers`, `GET /v1/agents/health`, `GET /v1/agents/runs`, `GET /v1/agents/runs/:runId` [agents.read]
- `POST /v1/agents/:id/runs`, `POST /v1/agents/runs/:runId/cancel` [agents.run]
- `PUT /v1/agents/:id/config`, `POST /v1/agents/:id/{activate,pause,deactivate,test}` [agents.manage]
- New permissions `agents.read`, `agents.run`, `agents.manage`: owner and manager hold all three, supervisor holds read and run. All three are administrator-only when `AUTOMATION_ADMINS` is set.
- A run is queued (`201`, status `queued`), executed by the worker, and read back with `GET /v1/agents/runs/:runId` (result, error `{kind, message}`, usage, the settings it used, its steps, and `approval` when it was sent for review).
- Errors: `400` with `issues: [{path, message}]` when the input does not fit the agent; `422` with `errors`/`issues` when a config value is not allowed; `409` when the agent is paused or switched off; `403` when your role cannot read what the agent reads; `429` when too many runs are waiting.
- New event for triggers: `agent.run_completed` (`runId, agentId, status, errorKind?, approvalId?`). New approval entity type `agent_run` and approval source `agent`.
- Worker settings: `AI_AGENTS` (`off` skips the agent loop), `AI_CONCURRENCY` (2), `AI_POLL_MS` (1000), `AI_LEASE_MS` (60000), `AI_SWEEP_MS` (15000), `AI_HEALTH_MS` (30000). Model settings: `AI_LOCAL`, `AI_LOCAL_URL`, `AI_LOCAL_MODEL`, `AI_OPENAI_*`, `AI_ANTHROPIC_*`, `AI_DEFAULT_PROVIDER`, `AI_ENABLED` (see `.env.example`).

**Workflow steps for agents (Chunk 13).** Two connector operations in the `agents` connector: `sialtrace.agent.request_run` (write, `agents.run`; input `{ agentId, input }`; output `{ dryRun, run? }`; the engine's idempotency key makes a retry return the first run) and `sialtrace.agent.get_run` (read, `agents.read`; input `{ runId }`; output `{ run }` with `status`, `result` when it succeeded, `errorKind` and `errorMessage` when it did not, `approvalId` and `approvalStatus`). The first queues and returns at once; continue from the `agent.run_completed` event. See `docs/AGENTS.md` §11.


## 11. Switch and web request nodes (Chunk 14)

`GET /v1/node-types` also lists `control.switch` (a multi-way If), `net.http_get` and `net.http_send` (read or change something on a public https address). No new routes. The editor needs nothing special: outputs, configuration forms and validation come from the catalog. Rules, limits and `FLOW_HTTP_ALLOW_HOSTS`: `docs/WORKFLOW_ENGINE.md` (Switch and web request nodes), ADR-038.

### Starter workflows (Chunk 15)

`GET /v1/workflow-templates` now returns eleven built-in starters (`packages/workflow/src/templates.ts`). The new six: `overdue-invoice-escalation` (daily; oldest overdue invoice decides whether the owner, a manager or nobody is asked, using a Switch), `delivery-risk-to-agent`, `route-incoming-by-type` (webhook, Switch), `intake-check-then-approve` (webhook, field check), `order-confirmed-notify-system` (sign-off, then a web request) and `watch-web-address` (every 15 minutes, a manager is asked when the address fails). A test validates all of them against the real registry and runs each on paper, working out every expression as it would be at run time.

Built-ins are laid out when the file loads (one column per step of the longest path, one row per step in a column), so a copy opens tidy in the builder instead of every step stacked at one corner. Saved company templates keep the positions they were saved with. The Workflows page, when a company has none, shows six of the starters as cards (use one, start blank, or see all); a company that already has workflows sees the table as before.

**Starter workflows (Chunk 13).** A new company, and Exora's own administrator workspace, starts with no workflows, so the console's Workflows, Builder and Executions pages are empty until someone creates one (the Overview and the AI agents pages work without any). `npm run db:seed:flows` (after `npm run db:seed:automation`) adds the built-in templates to the administrator workspace as real **draft** workflows: the same `WorkflowsService.instantiate` as the Templates page's "Use template", so versions, validation and the audit trail are identical. Nothing runs until a person opens one in the Builder, checks it and activates it. `npm run db:seed:flows:active` also publishes them, so the Overview counts active workflows and their triggers are registered, except any that open a web address or send to another system: those stay drafts until a person has chosen the address. Even active, a workflow only waits for its trigger, and nothing executes without a flow worker (`npm run dev:flow-worker`; the Overview shows 0/0 workers without one). It skips any workflow whose name already exists, so running it again changes nothing, and it does not run in production. The same can be done by hand in `/automation/templates`.

### Play (Chunk 16)

`POST /v1/workflows/preview` (permission `workflows.read`) plays a graph on paper for the builder's **Play** button. Body: `{ graph, payload?, samples?, decisions? }`, the graph on the canvas (saved or not), optionally the data the trigger starts with (`payload`), your own example result for steps that are not really run (`samples`, by step id) and what a person decides at a Human approval (`decisions`, by step id: `approved`, `rejected` or `timeout`); anything else is refused (400). It stores nothing, starts no execution, needs no worker and no published version, so it works on a draft. Answer 200:

- `{ ok: true, outcome: "succeeded" | "failed" | "stopped", steps, notReached, edges, trigger: { data, source: "yours" | "sample" } }`. `steps` are in the order they ran: `nodeId`, `name`, `kind`, `status`, `input`, `output`, `ports` (the paths taken) and a plain `note`. `edges` carry `state`: `fired` (data went along it), `dead` (the other side of a choice) or `pending`. `notReached` lists the steps the data never got to. `outcome: "stopped"` means it hit the 120-step limit.
- `{ ok: false, issues, unsupported }`: the graph does not validate (same issues as `/workflows/validate`), or it holds something a play cannot do yet (`unsupported` says why: a Repeat step).

What is real, per step `kind`: `computed` (a Data step) really ran on the data above it; `decision` (If, Switch) is decided by the engine from that data; `trigger` starts with your `payload`, or a sample made from the trigger's declared shape; `person` (Human approval) is assumed approved; `engine` steps are bookkeeping; `sample` is any step that would read or send something outside (records, web addresses, messages, agents). A `sample` step is **never called**: its output is an example made from its declared shape, so the steps after it have something to work with. The play uses the engine's own `begin` and `advance`, so which connections fire is the engine's answer, not a drawing. Source: `packages/workflow/src/preview.ts`. A step in `steps` has `overridden: true` when the example or decision is yours, and its `note` says so. A `samples` entry must be for a step the play does not really run (a Data step has no example to change) and must have the shape the step declares (checked with the engine's own `conforms`, so a missing `items` or a text where a list belongs is refused); a `decisions` entry must be for a Human approval and name an outcome it has. When one cannot be used the answer is `{ ok: false, issues: [], unsupported: "<a sentence saying which step and why>" }` with status 200, so the builder can show it in the dialog. `payload` and `samples` together may not exceed 200 KB (400). Not covered: a Repeat step (the engine does not run loops yet).

## 12. Template library (Chunk 17)

Full description: [TEMPLATES.md](TEMPLATES.md). `GET /v1/workflow-templates` also returns `library[]` and `libraryCategories[]`; `GET /v1/workflow-templates/library:<slug>` returns a template's settings, permissions, approvals, risks, documentation and graph; `POST /v1/workflow-templates/library:<slug>/install` (`workflows.write` plus the permission of every step) takes `{name, description?, config?}` and creates a **draft** (201 `{workflow, issues, missing, applied, incomplete, requiresConfirmation, risks, template, nextSteps}`; 403 lacking permissions, 422 bad settings, 409 name in use). `POST /v1/workflows/:id/publish` accepts an optional body `{confirm?: boolean}`: a workflow installed from a template whose risks are not empty is refused with 409 and `issues.code = "confirmation_required"` unless `confirm` is `true`. New nodes: `data.set_fields`; `data.filter` operators `missing` and `older_than_hours`.

## 13. Delivery promise (Chunk 15)

Operations `sialtrace.delivery.affected_orders`, `.recalculate`, `.request_review` and `.publish_update` appear in `GET /v1/node-types` (see [CONNECTORS.md](CONNECTORS.md) section 6). `GET /v1/workflow-templates` lists seven more built-ins (see [TEMPLATES.md](TEMPLATES.md) section 9). `GET /v1/event-catalog` lists two new events, `vendor.capacity_changed` and `order.quantity_changed`. The routes that act on orders are in [API.md](API.md#delivery-promise-chunk-15). A running worker must be restarted to load the new operations.

## Live updates

`GET /v1/automation-stamp` (`workflows.read`, administrator) answers `{ v }`, a short hash that changes when the company's workflows, runs, jobs, approvals, events or dead letters change. It carries no data.

The web app serves a WebSocket at `/api/live` (Vercel only). The client sends `{ token, org }` (its Clerk session token) on open and every 40 s; the server checks the stamp every 4 s and sends `{ type: "stamp", v }` when it differs. Screens that poll then reload, and slow their timers while connected. Without WebSockets (local development) they keep polling as before.

On a host with no always-on worker, each short burst writes one `automation_workers` row, `short-runs` (status `STOPPED`), holding that run's job counts and time. It is not counted in the worker summary.
