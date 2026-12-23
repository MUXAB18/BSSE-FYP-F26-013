# Production readiness report: Automation and Intelligence Engine (Chunk 18)

Final validation of everything built in Chunks 01 to 17. Written as a QA lead, an SRE and a release manager would: what was proven by running it, what was only inspected, and what is not done. Nothing here is a claim from memory: test counts and timings were produced on 2026-12-23 and the raw numbers are quoted.

**Contents:** 1 Verdict · 2 Architecture · 3 Feature inventory · 4 Database changes · 5 Where the other deliverables are · 6 Test results · 7 Performance · 8 Failure testing · 9 Known limitations and incomplete features · 10 Acceptance checklist

## 1. Verdict

**The engine is complete and trustworthy as an engine; the platform is not complete as a product, and it is not ready for unattended production.** Specifically:

* **Proven by running it** (real Postgres, real API app, real worker code, real approvals; see section 6): workflows are created, validated, versioned, published, persisted, started by manual request, signed webhook, business event and schedule; run by workers through a durable queue; stop at approvals; recover from a killed worker, a restart and a database outage; are monitored (queue, workers, health with thresholds, audit with outcomes and correlation ids, analytics); and are kept apart per company.
* **Proven with a stand-in for the outside world:** every AI agent test uses a scripted model, not a real one. Every delivery test uses the fake provider. **No real language model, WhatsApp, SMS, Gmail or Outlook account was used in Chunk 18.**
* **Not proven, because it was not possible here:** the web UI was not walked through signed in to a browser (the browser pane cannot sign in to Clerk); no deployment to a hosting platform; no load test beyond one machine.
* **Not built (so the matching parts of the brief's scenarios stop short)**: there is no order service for a workflow to create an order with, no evidence/verified-stage-event model, and the worker mobile app that would produce photos and voice notes does not exist. Section 9 lists each, with what the scenario does do today.

## 2. Final architecture

```mermaid
flowchart LR
  subgraph Browser
    WEB[Next.js web app<br/>exporter · buyer · admin]
  end
  WEB -->|HTTPS, bearer token| API
  subgraph Always-on processes
    API[API · NestJS on Fastify<br/>auth · tenant guard · rate limit<br/>routes · health]
    FW[Flow worker<br/>step workers · trigger service<br/>scheduler · approval expiry<br/>rules · analytics rollup<br/>health watch · AI agent worker]
    DW[Delivery worker<br/>outbox relay · report and email sending]
  end
  API --> PG[(Postgres<br/>tenant scoped by org_id<br/>queue = tables)]
  FW --> PG
  DW --> PG
  API -. outbox rows .-> PG
  FW --> EXT1[Models: local or hosted<br/>chosen by server env]
  DW --> EXT2[Mailboxes · providers]
  FW -->|only allow-listed https hosts| EXT3[Web request nodes]
```

* **One source of truth:** Postgres. The queue (`automation_jobs`), events, schedules, executions, approvals, audit and analytics rollups are tables. A process holds nothing that cannot be lost.
* **Tenant isolation:** every tenant query goes through the tenant-scoped client; cross-company ids answer 404.
* **Write path of a business effect:** workflow node → existing service (invoices, reports, delivery promise, approvals) → the same checks and audit as the UI. Nodes never write tables directly.
* **No external call in an HTTP request.** Models, mail and web requests happen in workers.
* **No permanent worker in a serverless handler:** the API is a normal server process; workers are separate programs ([DEPLOYMENT.md](DEPLOYMENT.md) section 1).

Deeper design: [ARCHITECTURE.md](ARCHITECTURE.md), [WORKFLOW_ENGINE.md](WORKFLOW_ENGINE.md), [WORKERS.md](WORKERS.md), [TRIGGERS.md](TRIGGERS.md), [DECISIONS.md](DECISIONS.md) (ADR-001 to ADR-044).

## 3. Feature inventory (automation and intelligence scope)

Status words: **verified** = covered by an automated test that runs the real code path; **inspected** = built, but not exercised end to end by a test or not exercised in a real environment.

| Area | What exists | Status | Evidence |
|---|---|---|---|
| Automation dashboard and workflow management | List, create, duplicate, archive, pause/resume, rename, search; versions list, compare, restore | verified (API) · UI inspected | `flow-api.test.ts` |
| Visual builder, play/preview | Canvas, node palette, config panels, Play walks the graph with examples | **inspected only** (web, signed-in UI not driven) | `apps/web/src/features/automation` |
| Graph validation | Cycles, unknown nodes, dangling edges, no trigger, bad config, outdated nodes, unknown connection, missing permission | verified | `graph.test.ts`, `e2e-failures.test.ts` |
| Versioning | Draft → publish freezes; runs pinned to their version; edit makes a new draft | verified | `versions.test.ts`, engine tests |
| Execution engine | Planner, expression evaluator, branches, joins, loops, switch, waits, retries, timeouts, cancel, replay | verified | `engine.test.ts` |
| Persistent queue and workers | Leases, heartbeats, fencing, dead letters, graceful drain, crash recovery, two-worker safety | verified | `runtime.test.ts`, `flow-process.test.ts` (real processes) |
| Triggers | Manual, signed webhook, business event, schedule; filters; idempotency | verified | `webhooks.test.ts`, `dispatch.test.ts`, `triggers.test.ts` |
| Scheduler | Recurrence, time zones, misfire policies, pause/resume, restart, no double fire | verified | `scheduler.test.ts` |
| Internal connectors | Read and write nodes over invoices, reports, orders (read), delivery promise, approvals | verified | `connectors-run.test.ts`, `connectors.test.ts` |
| Approvals | Policies, assignment, escalation, expiry, changes requested, comments, audit | verified | `approvals.test.ts` |
| Business rules | Conditions over facts, actions, sweeps, one firing per fact | verified | `rules.test.ts` |
| AI agents | 13 agents, provider abstraction, grounded numbers, schema checks, redaction, human approval of every proposal | verified **with scripted models only** | `agents.test.ts`, `security.test.ts` (agents) |
| Verified automation | Dry-run (shadow) mode, rehearsal creates nothing, approval before external effects | verified | `connectors-run.test.ts` |
| Templates | 26 library templates + 18 built-in; the library ones installed and run on paper | verified | `library.run.test.ts`, `template-library.test.ts` |
| Delivery Promise integration | Event → recompute → review → approved buyer update through the report path | verified | `delivery-promise.test.ts`, `e2e-scenarios.test.ts` (D) |
| Analytics | 7 dashboards, rollup job, labelled estimates | verified | `analytics.test.ts` |
| Monitoring | Health with 9 thresholded checks, `ALERT` log lines, queue/worker/dead-letter views | verified | `security.test.ts` |
| Audit logs | Outcome, correlation id, redaction, denied attempts | verified | `security.test.ts` |
| Security hardening | Rate limits, headers, escaped agent input, secret refusal | verified | `security.test.ts` |
| Email | Mailboxes (Gmail, Outlook, SMTP), templates, send, rules | verified with fake transports · not run against real mail | `email-*.test.ts` |

Not listed above because they are outside this engine: the worker mobile app (F-WRK-01…10), buyer portal pieces, and the other `todo` rows of [FEATURES.md](FEATURES.md).

## 4. Database changes

22 migrations, in `packages/db/prisma/migrations/` (apply with `npm run db:deploy`). Most only add; four also change or drop existing objects ([DEPLOYMENT.md](DEPLOYMENT.md) section 3). Full table-by-table description: [DATA_MODEL.md](DATA_MODEL.md).

| Migration | Tables and changes (from the migration files) |
|---|---|
| `20261221050122_init` | organisations, users, memberships, customers, channel_preferences, reports, report_deliveries, outbox |
| `20261221100244_report_tracking_token` | buyer tracking token on reports |
| `20261221101706_auth` | sessions, refresh_tokens, invites, audit_log |
| `20261221120000_connections_automations` | connections (encrypted linked accounts), automations, automation_runs (the older rules) |
| `20261221140000_gmail_provider`, `20261221150000_connection_usage` | Gmail provider value; usage counters for daily caps |
| `20261221160000_orders_production` | sections, vendors, orders, order_lines, order_stages, lots, lot_stages, progress_events |
| `20261221170000_automation_foundation` | workflows, workflow_versions, workflow_nodes, workflow_connections, automation_triggers, event_subscriptions, automation_events, event_deliveries, workflow_executions, node_executions, execution_logs, execution_artifacts, automation_jobs, job_attempts, dead_letter_jobs, automation_schedules, schedule_executions, automation_approvals, approval_decisions |
| `20261221180000_workflow_node_fields`, `20261221190000_execution_state` | node field metadata; execution state document |
| `20261221200000_automation_workers` | worker registry and heartbeats |
| `20261222090000_triggers_scheduler` | webhook_deliveries, rate_limit_windows, trigger and schedule columns |
| `20261222120000_workflow_templates` | workflow_templates |
| `20261222150000_invoices` | invoices, invoice_receipts, invoice_sends |
| `20261222180000_clerk_user_id` | Clerk user link |
| `20261222210000_approvals_rules` | approval_requests, approval_events, business_rules, business_rule_versions, rule_firings |
| `20261223100000_agents` | agent_configs, agent_runs, agent_run_steps, ai_provider_status |
| `20261223120000_email_integration` | email_templates, email_messages, email_attachments |
| `20261223150000_delivery_promise` | delivery_predictions, workshop_load_snapshots |
| `20261223170000_email_live_events` | database trigger announcing email changes (no table) |
| `20261223180000_analytics` | analytics_daily, analytics_state |
| `20261223190000_security_governance` | audit_log.outcome (check: success, denied, failed), correlation_id, index |

Chunk 18 added **no migration**.

**Applied to Neon:** all 22 (the last on 2026-12-23 with the owner's explicit approval). Chunk 18 touched Neon not at all; all tests and measurements ran on a local Postgres 16.

## 5. Where the other deliverables are

| # | Deliverable | Document |
|---|---|---|
| 1 | Final architecture | section 2 above, [ARCHITECTURE.md](ARCHITECTURE.md) |
| 2 | Feature inventory | section 3 above, [FEATURES.md](FEATURES.md) |
| 3 | Database changes | section 4 above, [DATA_MODEL.md](DATA_MODEL.md) |
| 4 | API documentation | [API.md](API.md), [AUTOMATION_API.md](AUTOMATION_API.md) |
| 5 | Workflow node catalog | [NODE_CATALOG.md](NODE_CATALOG.md) (generated from the live registry: 42 node types) |
| 6 | Worker and scheduler instructions | [WORKERS.md](WORKERS.md), [TRIGGERS.md](TRIGGERS.md), [DEPLOYMENT.md](DEPLOYMENT.md) |
| 7 | AI agent documentation | [AGENTS.md](AGENTS.md) (in this folder), [AI_REPORTING.md](AI_REPORTING.md) |
| 8 | Security report | [SECURITY_REPORT.md](SECURITY_REPORT.md), [SECURITY.md](SECURITY.md) |
| 9 | Test results | section 6 to 8 below, [TESTING.md](TESTING.md) |
| 10 | Known limitations | section 9 below |
| 11 | Deployment guide | [DEPLOYMENT.md](DEPLOYMENT.md) |
| 12 | Operational runbook | [RUNBOOK.md](RUNBOOK.md) |

## 6. Test results

All run on 2026-12-23 on one MacBook (Intel Core i7-9750H, 12 threads, 16 GB), Node 22.19, local Postgres 16.14 on 127.0.0.1:5433, **never against Neon**, fake providers, scripted models. Suites run one at a time, `--no-file-parallelism` (they share one database).

### 6.1 Regression: the complete existing suite plus the new tests

| Suite | Files | Tests | Result |
|---|---|---|---|
| `packages/shared` | 3 | 55 | all pass |
| `packages/domain` | 8 | 206 | all pass |
| `packages/workflow` | 23 | 706 | all pass |
| `packages/db` | 6 | 76 | all pass |
| `apps/worker` | 14 | 182 (+1 skipped) | all pass; the skip is the opt-in live-provider test |
| `apps/api` | 26 | 516 | all pass (494 before Chunk 18 + 13 scenario + 9 failure tests) |
| **Total** | **80** | **1,741** | **0 failures** |

Typecheck (`tsc --noEmit`): shared, domain, workflow, db, api, worker clean. The web app has no errors in `src/`; `tsc` reports errors only inside the generated `.next/types` folder, a stale artifact of the dev server (`/automationengine` route types), not source.

**Not run:** the web app's own tests (`apps/web`, `npm run lint:web`) and the mobile app; the web UI was not opened signed in.

### 6.2 End-to-end scenarios (`apps/api/test/e2e-scenarios.test.ts`, 13 tests)

Real stack: the API application, real `ExecutionEngine`, real worker code, real trigger dispatch, real approvals, real Postgres. Stand-ins: a scripted model (`ScriptedProvider`) wherever an agent runs, and the fake report provider.

| Scenario | What the test drives | Result | What stops short |
|---|---|---|---|
| **A** chat to order | A signed webhook post (German and Roman-Urdu chat) → trigger → workflow (library template `chat-to-order-draft`) → agent reads the chat → candidate lines, **missing fields named** (price, delivery) → approval for the manager → decision. A quantity the model invents (750, when the chat names none) is refused (`ungrounded_output`) | pass | **No order is created.** Approving only records the decision: there is no order service for a workflow to call (section 9, item 1). The test asserts that, so it cannot silently start lying |
| **B** production evidence | The evidence agent is started **through the agent API** (not by a trigger and workflow). Typed note + photo reference + QR → agent checks the claim against the open lot and production chunks → consistent claims go to a supervisor; a contradicted claim is reported `inconsistent` and still needs a person; an unknown QR is a tool failure the agent cannot hide | pass | **No verified stage event is emitted** and there is no evidence model. Voice notes are not transcribed and photos are not looked at: a person types what they say (section 9, items 2 and 3) |
| **C** buyer communication | The buyer-communication agent is started **through the agent API**, not by a "stage confirmed" event and workflow (the library has such workflows; this test did not run them). Stage facts → agent drafts a buyer message → claim checker (grounded numbers, schema, redaction) refuses an unsupported date and quantity → approval required → **the agent's approval sends nothing**. Separately the report path (`ReportsService.approve`) is run: deliveries queued, outbox row written | pass | The workflow's approved draft is not wired to the report sender (section 9, item 4). Sending exists and works through the Reports screen path; delivery uses the fake provider |
| **D** delivery risk | A vendor capacity event → trigger → workflow recalculates (real Delivery Promise Engine) → a new prediction and a review request, buyer message **held** → staff approve → the release workflow starts from the `approval.decided` event → the update is issued through the report path **once** (a second release sends nothing more). A rejected review starts no release workflow and sends nothing | pass | none for this scenario |
| **E** payment reminder | Schedule trigger → workflow reads real invoices → picks only the overdue, never-reminded, unpaid one → owner approves → the reminder **and its outcome** are recorded; the same invoice is not picked again; a payment that arrived makes it not overdue; a rejected reminder records nothing | pass | The reminder is **recorded, not sent to the buyer** (item 5) |

### 6.3 What the scenario tests found

* A genuine defect: a workflow saved with a connection pointing at a step that does not exist raised a raw database error (HTTP 500). Fixed: `WorkflowVersioning.saveDraft` now refuses duplicate step ids and connections to missing steps with a plain message (4xx). Tests: the "invalid workflow" case in `e2e-failures.test.ts`.
* A genuine leak: when a model host refused a key, the run's stored error message could repeat what the host echoed. Fixed: provider error text and tool-failure causes pass through `redact` before they are stored (`packages/workflow/src/agents/runner.ts`). Test: "a refused key is reported as a credential problem without printing the key".
* A genuine slowness: `GET /v1/workflows` read and sorted every execution of the workflows on the page to find each one's last run. Fixed to one statement with one indexed probe per workflow. Measured before and after in section 7.
* **A fault in that first fix, found by the verification pass:** it ran one query per workflow, and each opened its own transaction (row-level security), so with 40 ms of database latency and 20 concurrent full pages the list failed with `P2028` (HTTP 500). Replaced by a single query in one transaction; `apps/api/test/workflow-list.test.ts` covers the full page, concurrency and tenant separation. The local suite cannot reproduce the latency, so it was checked by hand through a delaying proxy.
* A false pass in my own test (it skipped when no report existed). Found by reading the result, fixed, and the assertion is now unconditional.

## 7. Performance

All measured by `apps/api/scripts/perf.ts` (kept in the repo; rerun with `TEST_DATABASE_URL=postgresql://exora@127.0.0.1:5433/exora_perf npx tsx scripts/perf.ts`). Raw output: [perf-2026-12-23.json](perf-2026-12-23.json).

**Repeatability:** a second full run the same day ([perf-2026-12-23-verification.json](perf-2026-12-23-verification.json)) was much slower on writes: backlog drain 20 runs a second (first run 46), 27 starts a second (first 72), steady-state run time p95 579 ms (first 408). The engine code did not change between them; the machine was also in use (load average 17 to 31 just after). Quote the range, not the best figure.

**Read these as a floor, on one machine.** The API runs in-process (Fastify `inject`): no network, no TLS, no load balancer. The database is local Postgres 16 on the same host, so a managed Neon database in another region will add 1 to 150 ms per query round trip, and `GET /v1/ops/health` (about 10 queries) will move the most. The rate limiter was off. The worker and the API share CPU with the load generator. Numbers are one run each; the first run on a busy machine was up to 2 to 3 times slower than the quiet run, so treat differences smaller than that as noise. Node work in the test workflow is trivial (two "set values" nodes), so these measure the engine and the database, not business logic.

### 7.1 Execution throughput, queue latency, worker use (production `WorkerRuntime`, 4 slots, default 250 ms poll)

| Measure | Result |
|---|---|
| **Steady state**: 200 runs arriving every 50 ms (about 20 per second), 4 nodes each | All 200 completed. **Job wait in the queue: p50 20 ms, p95 242 ms, max 266 ms** (the tail is the 250 ms poll interval). **Start to finish of a run: p50 165 ms, p95 408 ms, max 617 ms.** Worker slots busy 23% |
| **Backlog drain**: 600 runs (2,400 nodes, 1,200 queued jobs) queued first, then one worker with 4 slots | All 600 completed in **13.0 s: 46 runs per second** (about 92 jobs per second). Slots busy 67%. Job waits (p50 6.4 s) are the backlog, not latency |
| Starting a run (`POST /v1/workflows/:id/executions`) | p50 18.6 ms, p95 25.1 ms; 600 starts took 8.3 s (72 per second) from one sequential client |

What this says: one worker process on a laptop handles on the order of 90 queue jobs per second. The cost per job is two to three Postgres round trips, not the node. More slots or more worker processes raise it until the database is the limit; that limit was **not** found here.

### 7.2 API latency with 50,800 executions of one company in the database (200 sequential requests each; ms)

| Route | p50 | p95 | p99 | max |
|---|---|---|---|---|
| `GET /v1/health` | 1.0 | 1.6 | 2.7 | 2.8 |
| `GET /v1/health/ready` | 1.2 | 2.0 | 2.7 | 3.4 |
| `GET /v1/node-types` | 5.7 | 7.5 | 9.8 | 20 |
| `GET /v1/audit-logs?limit=50` | 2.1 | 2.7 | 4.5 | 12 |
| `GET /v1/executions?limit=50` | 6.7 | 9.2 | 10.1 | 11.6 |
| `GET /v1/workflows/:id/executions?limit=50` | 6.9 | 9.3 | 12.0 | 13.6 |
| `GET /v1/queue` | 15.3 | 18.1 | 20.3 | 21.2 |
| `GET /v1/workflows` (fixed; see 7.4) | 19.6 | 23.8 | 28.5 | 31.7 |
| `GET /v1/ops/health` (9 checks) | 56.8 | 70.0 | 75.2 | 105 |
| `GET /v1/analytics/dashboards/automation` | 7.8 | 13.0 | 17.5 | 1,099 (first call after a refresh) |
| `GET /v1/analytics/dashboards/automation` after the rollup | 8.6 | n/a | n/a | n/a |
| `GET /v1/automation-analytics` (live aggregate over 30 days) | **163.6** | **252.2** | 298 | 520 |
| `POST /v1/workflows/:id/executions` | 18.6 | 25.1 | 33.1 | 57.9 |

The analytics rollup for 30 days over those 50,800 executions took **1.6 s** (it is a background job, every 15 minutes).

### 7.3 Large execution history, paginated

50,800 executions, 50 per page, walked by cursor: **first page 16.4 ms, page 40 7.4 ms, p50 7.4 ms, p95 11.3 ms, max 16.4 ms**. The cost does not grow with depth (keyset pagination on `(created_at, id)`). Query plans from `EXPLAIN ANALYZE` on the same data: newest 50 executions of a company **0.21 ms** (index scan), of one workflow **0.13 ms** (index scan), failed executions in the last day **1.2 ms** (index scan), next claimable queue job **0.18 ms** (index scan). Seeding 50,000 rows took 3.5 s; the table is 35 MB.

### 7.4 Two slow paths found, one fixed

1. **`GET /v1/workflows`** was 166 to 170 ms (p50) for one workflow with 50,000 executions and was 26 to 27 ms with the first fix. That fix was wrong under concurrency (section 6.3). With the corrected query, a second comparison on a busier machine measured **186 ms p50 with the original code and 32 ms with the corrected one**. It no longer reads every execution to find the last one. The remaining cost is the lifetime run counts (`groupBy` over that workflow's executions): it is still proportional to a workflow's history, about 40 ms of database time at 50,000 executions. Fix when needed: an index on `(org_id, workflow_id, status)` or a per-workflow counter. Not done: it needs a migration and was not required to reach the targets above.
2. **`GET /v1/automation-analytics`** (the older live aggregate) is proportional to executions in the period: 164 ms p50 at 50,800 executions and 30 days. The seven dashboards of Chunk 16 read the rollup table instead and stay under 10 ms; the live endpoint should not be put on a page that is refreshed often. **Not fixed.**

### 7.5 Not measured

Dashboard loading **in a browser** (web rendering, bundle size, network) was not measured: no browser session could sign in. Multi-process throughput, behaviour under a network link to a remote database, and sustained load over hours were not measured. No claim is made about them.

## 8. Failure testing

Every failure the brief names, with the test that proves it. "New" are tests written in this chunk (`apps/api/test/e2e-failures.test.ts`, 9 tests, real API app and real Postgres); the rest existed and were re-run in section 6.

| Failure | What happens | Proved by |
|---|---|---|
| **Database outage** | API stays alive (`/health` 200), `/health/ready` and login answer 503 or 5xx with **no detail** (no host, no driver text). Workers keep trying, back off, and recover without a restart; a worker started while the database is down waits for it | New: "an API whose database is unreachable…". `runtime.test.ts`: "keeps working through a database outage and recovers by itself", "waits for a database that is down at startup". **Not tested:** a real mid-request failover of a managed database |
| **Worker crash** | A killed worker's jobs return to the queue after the lease; its late result is refused; another process finishes the work | `runtime.test.ts` "returns a dead worker's job…"; `flow-process.test.ts` "survives kill -9 mid-step" (real processes) |
| **Duplicate event** | A replayed event starts no second run; two dispatchers start each workflow once per event | `dispatch.test.ts` "handling the same event again…", "two dispatchers working at once…"; New: a webhook delivery id seen twice = one event, one run |
| **Duplicate job** | Only the lease holder's result counts; two worker processes never run a job twice; one start key = one execution, even for 8 simultaneous requests | `flow-process.test.ts` "lets two worker processes share the queue…"; `engine.test.ts` "starting the same cause twice…"; New: start twice, and 8 at once |
| **API timeout** | A web request node gives up after its timeout and retries (a read can be repeated) | `http.test.ts` "gives up after the timeout, and retries" |
| **Invalid workflow** | Cycle, unknown node type, dangling connection, duplicate step id, no trigger: each refused with a reason, cannot be published, cannot be started, no execution row | New: "a cycle, an unknown node type…" (this found the 500 described in 6.3). `graph.test.ts` |
| **Missing credential** | A refused model key fails the run as `provider_auth` with the key **not** shown; no model configured keeps the run queued instead of losing it; a mailbox that needs reconnecting is refused with plain words; a workflow naming a connection that does not exist is refused at publish | New: AI cases. `agents.test.ts`, `email-messages.test.ts`, `graph.test.ts`. **Honest note:** no shipped node declares a linked-account connection, so the publish rule is proved with test nodes only |
| **AI provider unavailable** | Run fails as `provider_unavailable` after one retry, cause text redacted, **nothing created for approval**, other workflows unaffected | New: "a model that is not reachable fails the run…" |
| **Approval rejection** | The rejected path runs; nothing is recorded or sent; no release workflow starts | `engine.test.ts`, `approvals.test.ts`; New in scenarios D and E |
| **Expired approval** | The sweep marks it expired, the run takes the timeout path, the reminder is **not** recorded, a late "approve" is refused | New: "an approval that expires…". `approvals.test.ts` |
| **Tenant access violation** | Another company's workflow, execution, approval, agent run and invoice ids all answer 404 and leak nothing; every denial is audited | New: "another company's … ids all answer 404". `security.test.ts`, `flow-api.test.ts`, `engine.test.ts` |
| **Scheduler restart** | A brand-new process carries on from the database; missed runs follow the misfire policy; the same time never fires twice | `scheduler.test.ts` ("survives a restart…", "FIRE_ONCE…", "FIRE_ALL…", "making up missed runs twice is impossible") |
| **Failed external notification** | A failed delivery is shown with its error; one approver retry puts it back in the queue once; a second retry is refused (409); the retry is audited with who did it | New: "a delivery that failed can be put back…" |


## 9. Known limitations and incomplete features

Stated plainly. "Incomplete" means the brief asks for it and it is not there.

**Incomplete (business operations that the scenarios assumed):**

1. **No order creation.** Scenario A ends with an approved *draft*. There is no order service or connector that creates an order from it (`docs/CONNECTORS.md` section 4). Needs: an order-creation service with validation, then a `write` connector node.
2. **No evidence model and no verified stage event.** Scenario B checks a claim against records and asks a supervisor, but approving it emits no stage event and stores no photo/voice reference as evidence. Needs: an evidence table and a stage-update service that accepts evidence.
3. **Voice notes and photos are not understood.** Speech-to-text is not built (F-WRK-09 is `todo`); a person types the transcript. No model looks at images.
4. **Agent approvals do not send.** An approved buyer-message draft from an agent is a decision record. Only reports approved through the Reports path are delivered. Wiring one to the other is not done.
5. **Payment reminders are recorded, not delivered.** `invoice.record_reminder` writes the reminder and its outcome. Sending it to the buyer through email or WhatsApp is not connected.
6. **The worker mobile app does not exist** (F-WRK-01 to F-WRK-10 are `todo`), so there is no real source of production evidence.
7. **WhatsApp and SMS delivery is fake in every environment.** `apps/worker/src/main.ts` refuses to start with any provider other than `fake`. Email (Gmail, Outlook, SMTP) has a real dispatcher, tested with fake transports only.

**Not verified (could not be, in this chunk):**

8. **No real language model was called.** Every agent test uses a scripted provider. Behaviour with a real model (format drift, refusals, latency, cost) is unknown.
9. **No signed-in browser walkthrough** of the automation console, builder, Play mode, dashboards or analytics screens. The API behind them is tested; the screens are inspected only. (Clerk sign-in cannot be completed in the built-in browser.)
10. **No deployment** to Vercel, a container host or Neon-from-a-host was performed. No Dockerfile, CI workflow or infrastructure code exists in the repository ([DEPLOYMENT.md](DEPLOYMENT.md) says what the processes need).
11. **No backup/restore drill** was run; the procedure is written, not rehearsed.
12. **Scenarios B and C were not driven from their business events.** They start the agent through the agent API. The library workflows that wire the same agents to events (stage confirmed, evidence received) are only run "on paper" by `library.run.test.ts`, not end to end with a worker.

**Engineering limits:**

13. `GET /v1/workflows` still counts lifetime runs per workflow live (about 40 ms of database time at 50,000 executions per workflow) and `GET /v1/automation-analytics` aggregates live (164 ms at 50,800 executions); both grow with history (section 7.4).
14. There is **no pruning or archival of executions, jobs, events or audit rows**. A busy company will grow the tables without bound; plan partitioning or a retention job before large volumes.
15. The API's rate limiter counts in each instance's memory; with several instances the effective limit is about the number of instances times the setting. No shared (Redis) limiter exists.
16. A dead job cannot be put back in the queue over HTTP (`requeueDeadJob` exists only as a library function); the supported route is to replay the execution.
17. Delivery is **at least once**. Every external action Exora owns carries an idempotency key, but a third party that does not honour one could act twice after a crash between send and record.
18. A worker pauses only for memory (`FLOW_MAX_RSS_MB`), not CPU or database load. Autoscaling is manual.
19. Migrations are forward-only; there are no down migrations. A free Neon database sleeps when idle and the first request after a pause is slow.
20. The multi-process claim limit was not found: tests ran up to two worker processes and one 4-slot runtime.
21. No external security review or penetration test was done; [SECURITY_REPORT.md](SECURITY_REPORT.md) lists what was checked by our own tests and what remains.

## 10. Acceptance checklist

The brief says: complete only when workflows can be **created, persisted, executed, monitored, recovered and safely integrated with business operations**.

| Requirement | Met? | Evidence |
|---|---|---|
| Created | **Yes** (API; builder UI inspected only) | `flow-api.test.ts`, `e2e-failures.test.ts` |
| Persisted | **Yes** | Versions, executions, queue and approvals are rows; survives restart (`scheduler.test.ts`, `flow-process.test.ts`) |
| Executed | **Yes**, from manual, webhook, event and schedule triggers | `e2e-scenarios.test.ts` A, D, E |
| Monitored | **Yes** | Queue and worker views, `ops/health` with 9 checks, `ALERT` logs, audit with outcomes, analytics |
| Recovered | **Yes** for worker crash, restart, database outage, duplicate delivery; **drill not run** for database restore | section 8 |
| Safely integrated with business operations | **Partly.** Invoices, reports, delivery promise, approvals: yes, through their services with approval before effects. Orders, evidence/stage events, buyer sending of agent drafts, reminder delivery: **not built** | section 9, items 1 to 5 |

**Therefore: the engine, queue, triggers, scheduler, approvals, rules, agents, analytics, monitoring and security are complete and verified at the level described. The platform is not declared complete.** The shortest path to a pilot is items 1, 2, 4, 5 and 7 of section 9, then a deployment on an always-on host with a restore drill.

