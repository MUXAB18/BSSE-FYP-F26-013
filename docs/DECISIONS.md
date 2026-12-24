# Architecture Decision Records (ADRs)

> Short records of important decisions. Add a new ADR instead of editing an accepted one. To change a decision, write a new ADR that supersedes the old one.
> Format: Context → Decision → Consequences. Status: `proposed` · `accepted` · `superseded by ADR-x`.

---

### ADR-001: TypeScript across the whole stack
- **Status:** accepted
- **Context:** Small team. Web, mobile and backend must share types and validation.
- **Decision:** TypeScript (strict) everywhere, in an npm-workspaces monorepo (already set up in the root `package.json`).
- **Consequences:** One language to learn and shared `packages/shared`. Python ML libraries aren't used; the DPE stays simple enough for TS.

### ADR-002: Next.js for web, React Native + Expo for mobile
- **Status:** accepted
- **Context:** The scaffolds already exist (`apps/web` Next.js 16, `apps/mobile` Expo SDK 58). Workers need a separate, simple mobile app.
- **Decision:** Keep both. Web serves the exporter, buyer and admin route groups. Mobile serves workers and vendors only.
- **Consequences:** Two UI codebases sharing logic through packages. Both frameworks are newer than most AI training data, so follow the `AGENTS.md` inside each app.

### ADR-003: NestJS modular monolith for the API, plus a separate worker process
- **Status:** proposed
- **Context:** Next.js route handlers could host the API, but long-running jobs, queues and module boundaries fit better in a dedicated backend. The defence asks for "industry-level" design.
- **Decision:** `apps/api` (NestJS, Fastify adapter) and `apps/worker` (BullMQ consumers) share `packages/*`.
- **Alternatives:** Next.js-only (simpler, weaker separation); microservices (too heavy for the team).
- **Consequences:** One more app to deploy. Clear module boundaries, and modules can be split out later.

### ADR-004: zod as the single schema language
- **Status:** accepted
- **Decision:** zod schemas in `packages/shared` are used for API DTOs, web forms, mobile forms and LLM structured outputs. OpenAPI is generated from them.

### ADR-005: PostgreSQL with Prisma ORM and Prisma Migrate
- **Status:** accepted (team decision, 2026-12-17)
- **Context:** Relational data with strong integrity needs, a team that needs a typed client and safe, versioned schema changes.
- **Decision:** PostgreSQL 16. **Prisma ORM** in `packages/db`: `schema.prisma` is the source of truth, and all schema changes go through `prisma migrate dev` locally, are committed to `prisma/migrations/`, and are applied with `prisma migrate deploy` in CI/CD. Tenant scoping is done with a Prisma Client extension. Features Prisma can't model (RLS, check constraints, partial indexes, triggers) are added as raw SQL inside Prisma migrations.
- **Alternatives:** Drizzle (more SQL control), TypeORM (the NestJS default, weaker types). Rejected in favour of Prisma's migrations and tooling.
- **Consequences:** The migration history is reviewable in PRs. Raw SQL migrations need extra care. Apps must not query the DB except through `packages/db`.

### ADR-006: Transactional outbox + BullMQ for automation
- **Status:** proposed
- **Context:** Automation must not lose events or double-send reports.
- **Decision:** Write the domain change and the outbox row in one transaction (a Prisma `$transaction`). A relay publishes to BullMQ. Jobs are idempotent and keyed by event ID.
- **Consequences:** Small delay (≤ 1–2 s). Reliable at-least-once delivery.

### ADR-007: SSE for real-time web updates
- **Status:** proposed
- **Decision:** Server-Sent Events + Redis pub/sub. WebSockets are not needed for one-way updates.

### ADR-008: Offline-first worker app with a command outbox
- **Status:** proposed
- **Decision:** `expo-sqlite` local store. Commands with client UUID idempotency keys. Additive progress events (no last-write-wins on totals).

### ADR-009: LLM through a gateway with fact packs and numeric guardrails
- **Status:** proposed
- **Decision:** Claude API behind `packages/ai`. The LLM gets fact packs and returns placeholders. Code renders the numbers, and validators gate the output. See [AI_REPORTING.md](AI_REPORTING.md).
- **Consequences:** No hallucinated numbers by construction. Reports are slightly less "free-form".

### ADR-010: JWT + rotating refresh tokens. Phone OTP + device PIN for workers.
- **Status:** proposed

### ADR-011: Containers. Budget cloud for the FYP, AWS as the reference architecture.
- **Status:** proposed
- **Decision:** Docker images for the API and worker. Deploy on a low-cost PaaS with managed Postgres/Redis/R2 for the pilot. Document the AWS target (ECS, RDS, ElastiCache, S3) with optional Terraform.

### ADR-012: Hash chain + optional timestamp anchoring instead of blockchain
- **Status:** proposed
- **Context:** Buyers need tamper-evidence. Exporters need privacy.
- **Decision:** A per-order SHA-256 hash chain with salted commitments for private fields. Optionally, a daily Merkle-root anchor to a public timestamp service.
- **Consequences:** Tamper-evident and cheap, with no business data on public ledgers. The trust model is explained in [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md).

### ADR-013: The worker app runs in Expo Go (no custom native code)
- **Status:** accepted (team decision, 2026-12-17)
- **Context:** The team wants the fastest development loop without Android Studio/Xcode or native build setup, and testers should be able to open the app by scanning a QR code.
- **Decision:** The mobile app is React Native + Expo and runs in **Expo Go**. Only libraries whose native code is bundled in Expo Go may be used, installed with `npx expo install`. Folder structure follows Expo Router (`apps/mobile/src/app/`), as described in [ARCHITECTURE.md §2.1](ARCHITECTURE.md#21-mobile-app-structure-appsmobile-react-native--expo-expo-go).
- **Consequences:**
  - Remote push notifications are not available on Android in Expo Go. Use in-app alerts plus WhatsApp/SMS (F-WRK-08). F-NTF-03 becomes Could.
  - On-device speech recognition and face blurring move to the server.
  - The camera (QR + photos), SQLite, secure store, image manipulation and audio recording are available.
  - If the pilot needs a standalone install, EAS Build can package the same code as an APK without code changes.

### ADR-014: Manual business verification (the chamber has no API)
- **Status:** accepted (team decision, 2026-12-17)
- **Context:** The Sialkot Chamber of Commerce & Industry offers no API, so automated membership checks aren't possible.
- **Decision:** Verification is a manual workflow in the platform. The exporter uploads documents, and a platform admin completes a recorded checklist. When in doubt, the admin confirms with the chamber by phone or email and logs it. No verification-provider abstraction or chamber integration is built.
- **Consequences:** It is simple and honest about what "Verified" means: the badge says it was reviewed by the Exora team against the chamber certificate, with a date. It needs admin time per exporter, which is acceptable at pilot scale. It is re-checked yearly (F-VER-05).

### ADR-015: CRM assistant is rule based first, LLM second
- **Status:** proposed (December 2026)
- **Context:** The CRM needs automation (what to do next, drafted messages, follow-up steps), but the API, queue and LLM gateway are not built, and rules 3 and 4 forbid LLM-written numbers and external calls in HTTP requests.
- **Decision:** F-CRM-05 to F-CRM-09 are pure functions in `apps/web/src/lib/domain/crm-ai.ts` (later `packages/domain`). Suggestions, health scores and automations are readable rules. Drafts are templates with fact placeholders, checked by the report validator. When the LLM gateway exists it only rewrites the prose around the same facts, and the rules still decide what to suggest.
- **Consequences:** Everything is explainable and testable offline. Every outbound message needs a person's approval and nothing is sent from the web app. Later work: move the rules to the API and worker, run automations on a schedule as idempotent jobs, and add real channel sending behind approval.

### ADR-017: Backend slice built in vertical order, dev auth only until JWT lands
- **Status:** proposed (December 2026)
- **Context:** The web demo already shows reports, delivery and tracking. The backend needs to prove the outbox, queue and worker path before the rest of P1 (auth, CI, staging) is done.
- **Decision:** Build one vertical slice first: approve a report, write deliveries and outbox rows in one transaction, relay to a queue, send through a fake provider, record the receipt. The first cut trusted an `X-Org-Id` header with no sign-in; that was replaced by real auth the same week (see ADR-018) and the bypass no longer exists. The worker uses an in-process queue when `REDIS_URL` is unset. A terminal delivery failure is stored on the delivery (visible, retryable) and the job ends cleanly; the dead-letter queue is for unexpected errors.
- **Consequences:** The slice is testable today against a plain Postgres. Before any real exposure: JWT and membership checks, tenant isolation tests on every endpoint, Redis verification, real providers behind the same interface, and Row-Level Security.

### ADR-016: Report delivery goes through an outbox with a fake provider first
- **Status:** proposed (December 2026)
- **Context:** Customers should receive reports automatically on WhatsApp, email and other platforms. Rule 4 forbids external calls inside HTTP requests, and no API, queue or provider accounts exist yet. WhatsApp also needs approved templates and opt-in.
- **Decision:** A report becomes one `Delivery` per channel in an outbox. A provider interface advances each delivery (queued, sent, delivered, failed). Only the fake provider exists now. Ids are fixed per report and channel so retries are idempotent. A failed WhatsApp or SMS falls back to email once.
- **Consequences:** The whole flow, its statuses and its privacy checks are testable today. Later: a worker sends through real providers, delivery receipts update status through webhooks, tracking tokens become random, expiring and revocable, and WhatsApp messages use approved templates.

### ADR-018: Auth is an access JWT plus rotating refresh tokens, with the session as the revocation point
- **Status:** proposed (December 2026)
- **Context:** SECURITY.md asks for a 15 minute access token, rotating refresh tokens with reuse detection, argon2id, and deny-by-default RBAC. Pure JWTs cannot be revoked, and a stolen refresh token must not stay useful.
- **Decision:** Access tokens are short-lived HS256 JWTs, and every request also checks the session row, so signing out or revoking a device works immediately. Refresh tokens are random, stored only as SHA-256, and single use; presenting a used one revokes the session. The active organisation is not in the token: it comes from `X-Org-Id` and is checked against an active membership on every request, so removing a member takes effect at once. One guard covers the whole API and refuses routes that declare no rule. Login failures are rate limited per account and per IP, in memory for now.
- **Consequences:** One extra database read per request (a session and a membership) in return for instant revocation. Two tabs refreshing the same token at once will sign the user out; clients must serialise refreshes. The in-memory limiter is per process and moves to Redis when there is more than one API instance. Web cookies with CSRF, worker phone OTP and PIN, and emailed invites are still to come.

### ADR-019: Linked accounts are encrypted connections; automations are validated rules run from the outbox
- **Status:** proposed (December 2026)
- **Context:** Owners want reports, alerts, posts and sheet rows to go out by themselves on WhatsApp, Facebook, Instagram, email, Sheets and tools like n8n. Providers need the owner's own developer apps and approvals, so the product cannot own those accounts.
- **Decision:** A `connections` table holds each linked account with its secret AES-256-GCM encrypted and bound to the row id. Credentials are pasted (Telegram, WhatsApp token, SMTP, webhook) or obtained by an OAuth round trip whose one-time code is exchanged by the worker, never inside the request. Rules are zod-validated JSON (`trigger`, `actions`) checked against a catalog of events and fields before saving. The worker consumes outbox events, runs matching rules with one `automation_runs` row per (rule, event), resumes interrupted runs, and calls providers through a `Connectors` port with a fake for dev and tests and a live one gated by `CONNECTORS=live`. n8n, Zapier and Make are reached through a signed outbound webhook and a rate-limited inbound hook URL, which gives users a free way to cover anything not built in.
- **Consequences:** The live adapters follow each provider's documented API but are tested only against local stand-ins until real accounts exist, so first contact may need fixes. WhatsApp business-initiated messages need approved templates, which are not modelled yet. Hook URLs are bearer secrets; rotate if leaked. Loops are avoided because a step's effect does not itself produce a trigger event; keep it that way when adding events. The web screens still use the demo store.


## ADR-020: Free-only mode and daily caps for linked accounts

**Status:** accepted (December 2026).
**Decision:** every provider is labelled `free`, `limits` or `may-cost`. With `FREE_ONLY` on (the default), a `may-cost` provider cannot be connected. Providers with a provider-side daily cap get a lower Exora cap, enforced by the worker through a `connection_usage` table with a per-account advisory lock, counted once per step key.
**Why:** a small exporter must be able to run the whole thing without a surprise bill or a blocked Gmail or Instagram account.
**Consequences:** WhatsApp stays off until the owner opts in; caps are per UTC day, not the provider's own window; the count is a safety margin, not a billing system.

### ADR-021: Row-level security on the production tables, set per transaction by the tenant client
- **Status:** accepted (December 2026, approved by the project owner after the Chunk 00 audit)
- **Context:** Report 1 (p.94, p.101) asks for tenant isolation enforced in the database, not only in code. Until now isolation was the Prisma extension alone.
- **Decision:** `sections, vendors, orders, order_lines, order_stages, lots, lot_stages, progress_events` have `ENABLE` + `FORCE ROW LEVEL SECURITY` with one policy, `org_id = app_org_id()`. `tenantClient` runs queries on these models in a transaction that first calls `set_config('app.org_id', <org>, true)`. A connection with no organisation set sees no rows. Older tables are unchanged for now. `progress_events` also has an append-only trigger and quantity check constraints.
- **Consequences:** PostgreSQL superusers bypass RLS, so the API and worker must connect as an ordinary role in staging and production (the local dev `exora` user is a superuser, so locally the policy is not exercised; `packages/db/test/orders.test.ts` tests it as a non-superuser role). The worker's raw client sees nothing on these tables until it sets `app.org_id`. Extending RLS to the older tables is a later migration.

### ADR-022: Native automation engine (workflows), built as modules inside the monorepo
- **Status:** accepted (December 2026, approved by the project owner after the Chunk 01 architecture review; D1 host stays undecided)
- **Context:** Today's `Automation` is one trigger plus a linear list of actions. The product needs versioned graphs, branching, parallel steps, waits, human approval, AI nodes with verification and analytics, without a separate app, a second auth system, a second database or a third-party workflow engine.
- **Decision:** `packages/workflow` holds the pure engine (expression language, graph schema, node registry, validation, plan compiler, execution state machine). It has no I/O. Postgres is the source of truth for executions and the step queue (`flow_jobs`, claimed with `FOR UPDATE SKIP LOCKED`, lease plus fencing token), so a step finishing and its successors being queued is one transaction. BullMQ stays for the existing `notify` and `events` queues. Flow tables carry `org_id` and RLS (ADR-021). Business operations are to be extracted into `packages/core` so the worker and API call the same code. No user-written code nodes; DAG only, at most 100 nodes and 10 branches per port. The model never sends and never writes numbers; verification is deterministic code.
- **Consequences:** Node execution is at-least-once; state transitions are exactly-once; external effects are effectively-once only where the provider honours idempotency keys. Ambiguous sends hold for a person. Implementation order is in the Chunk 01 document; this change covers step 1 only (the pure package).

### ADR-023: Automation database foundation: composite tenant keys, DB-enforced state machines, queue in Postgres
- **Status:** accepted (December 2026, Chunk 02)
- **Context:** ADR-022 puts executions and the step queue in Postgres. The tables must make cross-company links and illegal state changes impossible, not just unlikely.
- **Decision:** 19 new tables (`workflows` … `approval_decisions`, migration `20261221170000_automation_foundation`). Every child references its parent through `(org_id, id)`, so a row cannot point at another company's parent. Status moves are checked by trigger (`flow_transition_ok`), mirrored in `packages/shared/src/flow.ts` and kept in step by a test. Published versions, their nodes and connections, event content, logs and approval decisions cannot be changed. RLS (ADR-021) covers every table except the four that a worker or the scheduler must claim across companies (`automation_jobs`, `job_attempts`, `automation_schedules`, `schedule_executions`). Job claiming is one `FOR UPDATE SKIP LOCKED` statement with a fencing lease token; a partial unique index allows one RUNNING job per serialization key. Credentials are not duplicated: nodes refer to `connections` (AES-256-GCM), and a check refuses secret-looking keys in node config. Admin actions go to the existing `audit_log`; business events are copied from the existing `outbox` into `automation_events` (unique `(org_id, dedupe_key)`).
- **Also fixed:** `createClient` now sets the session time zone to UTC. The pg adapter sends dates as UTC text, so a database server in another zone (Asia/Karachi on a laptop) stored every timestamp 5 hours off, which broke "due now" queries.
- **Consequences:** Reused instead of created: `AuditLog` (for AutomationAuditLog), `Connection` (for AutomationCredential), `Outbox`. The engine's pure statuses (pending, ready, skipped …) map onto the nine database statuses (a skipped node is stored CANCELLED). Retention is by `expires_at`/`completed_at` columns; no purge job exists yet.

### ADR-024: Typed node registry, explicit loops and versioned definitions (Chunk 03)
- **Status:** accepted (December 2026)
- **Context:** Workflows must be validated before they run, nodes must be addable without touching the engine, and published workflows must never change under a running execution.
- **Decision:** Node definitions (data plus two small pure functions) are separate from implementations (handlers), and `checkImplementations` refuses a worker start with a definition nobody can run. Inputs and outputs use a small structural type system (`Schema`) so connections can be type-checked at design time; expressions are type-inferred against it. Loops are allowed only through a `control.loop` node with a hard iteration cap; every other cycle is an error, and the interpreter refuses to run loops until the runtime phase. A workflow may have up to 4 different triggers, one of which starts each run. Versions are stored as normalised rows (`workflow_nodes`, `workflow_connections`) plus the compiled plan; the migration `20261221180000_workflow_node_fields` adds node version, enabled, input bindings and the target handle.
- **Consequences:** The edge field `port` in earlier code is now `fromHandle`/`toHandle`. `Plan` is version 2. The Postgres store is imported from `@exora/workflow/prisma` so the pure package does not load the database client.

### ADR-025: Execution state in the database under a per-execution lock (Chunk 04)
- **Status:** accepted (December 2026)
- **Context:** The engine must survive worker crashes, run nodes in parallel, never repeat an irreversible effect after a crash, and let anyone read results later.
- **Decision:** The pure interpreter from ADR-024 stays the single source of workflow logic. Its state is stored in `workflow_executions.state` and written in the same transaction as `node_executions`, job and log rows, always while holding `SELECT … FOR UPDATE` on the execution row. Handlers run between two short transactions (prepare, finish) with no lock held; a lease with a fencing token and a heartbeat decides whose result is accepted. Control nodes run inside the transaction. Retries use the job queue's `RETRYING` state with backoff; exhausted or ambiguous jobs go to `dead_letter_jobs`. A node that may already have acted (`external` or `write` side effect, `onAmbiguous: hold`) is never re-run after a lost lease. Skipped nodes are stored as `CANCELLED` with `error_kind = 'skipped'` because the status enum has no skipped value. Migration `20261221190000_execution_state` adds the `state` column.
- **Alternatives rejected:** keeping state only in node rows and replaying events on load (more code, slower, same locking needs); an external workflow engine (against the project's own-engine decision); optimistic concurrency without a lock (more retries under fan-out for little gain).
- **Consequences:** One execution is processed by one worker at a time (fine: a node's handler, not the bookkeeping, is the slow part). Throughput per execution is bounded by transaction speed. The runtime lives in `@exora/workflow/runtime` so the pure package stays free of the database client.

### ADR-026: Activepieces runs automations for now; our own engine comes later (December 2026)
- **Status:** accepted (user decision, 21 December 2026). Supersedes the "build our own now" plan of Chunks 04 and 05 for the time being; it does not delete them.
- **Context:** The report automations (approved report, failed delivery) need many integrations quickly. Activepieces already offers them and a flow builder.
- **Decision:** Activepieces runs the flows. Our system stays the source of truth for orders, reports and customers. The connection is two-way and goes only through our API surface: *out*, an automation step "call webhook" posts the allow-listed, signed event (`x-exora-signature: sha256=<HMAC>`, ADR-019) to an Activepieces **Catch Webhook** trigger; *in*, a flow calls our inbound hook URL (ADR-019) or, later, a narrow API with a scoped key. A flow never gets database access, vendor names, worker data or secrets.
- **Kept, parked:** the workflow engine, queue and worker (Chunks 02 to 05, ADR-021 to 025). They are not wired into any request path. Replacing Activepieces later means pointing the same events at our engine instead of a webhook URL.
- **Open:** self-hosted or Activepieces Cloud (cloud is fine only with fake data; real customer data needs a decision), plan limits and licence terms (not yet checked).
- **Consequences:** Flow definitions live in Activepieces, so they are not versioned with our code. Export them into `docs/flows/` when one is final.

### ADR-027: Postgres job queue with leases and fencing; at-least-once delivery (Chunk 05)
- **Status:** built and tested. Per ADR-026 it is not yet in the live path.
- **Decision:** the queue is the `automation_jobs` table. A worker claims with one `UPDATE … FOR UPDATE SKIP LOCKED` that sets a lease token and expiry; it renews the lease with heartbeats; every result write checks the token and that the lease has not expired. Failed tries move to RETRYING with a delay, exhausted ones to DEAD with a dead-letter row; DEAD is final and "requeue" creates a new job. Workers register in `automation_workers` and send heartbeats; a silent worker is shown as unresponsive, then CRASHED, but ownership is decided only by the lease. A worker only claims kinds it has a handler for.
- **Why not a framework:** the requirement was to use our own database as the source of truth, and the queue must commit in the same transaction as the execution state.
- **Delivery:** at least once. Exactly once is not claimed; steps get a stable idempotency key and unsafe side effects are held for a person on an ambiguous outcome.
- **Consequences:** recovery after a crash takes about one lease plus one sweep. Throughput is bounded by Postgres, which is ample at this project's scale.

### ADR-028: Own event trigger engine and scheduler on the outbox pattern (Chunk 06)
- **Status:** built and tested locally (December 2026). Per ADR-026 not yet in the live path of the report automations.
- **Context:** Workflows need to start from business events, signed webhooks, manual presses and schedules, with no event lost when a transaction rolls back and none run twice.
- **Decision:** Postgres triggers on orders, lots, lot stages and progress entries (and application code for reports and deliveries) write the existing `outbox` in the same transaction. `ingestOutbox` copies rows into `automation_events`; `EventDispatcher` claims them with leases, matches same-company subscriptions, and starts workflows with idempotency key `event:<event>:<trigger>`. Webhooks store events behind an unguessable URL token plus an HMAC-SHA256 signature with timestamp, database rate limits and delivery logs. The scheduler stores `next_fire_at` per schedule, computes time zone and DST rules itself (no scheduler library), claims with leases, and records every run or miss in an append-only history. Only events with a real emitter are registered.
- **Alternatives rejected:** emitting from application code for orders (there is none to hook; many paths would be missed); an external scheduler or workflow tool (against the own-engine decision); a message broker (the database is already the source of truth and commits atomically with the change); in-process timers (lost on restart).
- **Consequences:** at-least-once delivery with idempotent starts, not exactly-once. DB triggers add a small cost to each order and progress write. Unregistered events (`invoice.generated`, `shipment.delayed` and others) need a real source before they can be added. See [TRIGGERS.md](TRIGGERS.md).

### ADR-029: One automation API over the engine; seven new permissions; keyset paging (Chunk 07)
- **Status:** built and tested locally (December 2026).
- **Decision:** the API exposes workflows, versions, validation, activation, executions, nodes, approvals, queue, workers, events, analytics, audit and templates through `@exora/workflow` services (no engine logic in the API). Permissions `workflows.read/write/publish/run`, `approvals.decide`, `operations.read/manage` are added to the existing role map; webhook secrets stay with `integrations.manage`. Lists answer `{items, nextCursor}` with keyset paging. Another company's id is always 404. Saved templates are a table with row level security; built-in templates are code with a test that validates them.
- **Boundary:** a test forbids the workflow package from writing business tables. Nodes that change business data must go through a port to the owning service.
- **Not built:** agent management (no such concept exists yet).
- **Consequences:** Chunk 06 list routes changed from arrays to `{items, nextCursor}` and from `automations.manage` to the new permissions. `automations.manage` still guards the classic automations.

### ADR-030: Automation dashboard served through a cookie-aware proxy route (Chunk 08)
- **Status:** built and tested locally (December 2026). The route and the sign-in below were changed by [ADR-033](#adr-033-the-automation-console-is-its-own-app-with-its-own-sign-in).
- **Decision:** the dashboard lives at `/automationengine` and reads only the automation API. Browser code calls `/api/exora/*`; that Next route handler attaches the bearer token and company header from httpOnly cookies, so tokens never reach page scripts. Sign-in is the app's own `/login` (F-AUTH-01), not a second form.
- **Backend additions:** list stats, `sort` and `trigger` on workflows, duplicate, delete of never-published workflows, execution search `q`, workflow counts in analytics, `workflowName` on schedules (see AUTOMATION_API.md section 6).
- **Rules chosen:** delete is allowed only for a workflow that was never published and never ran (published versions are immutable); everything else is archived. "Category" filter means trigger kind because workflows have no category.
- **Not built:** AI agents, models and business rules screens (no backend); the visual workflow editor.
- **Consequences:** `next.config.ts` transpiles `@exora/shared` so the role map is shared with the server. Pages export `instant = false` because they are gated behind the session check.


### ADR-031: Visual workflow builder on `@xyflow/react`, catalog served from the registry (Chunk 09)
- **Decision:** the editor (`apps/web/src/features/automation/builder/`) uses `@xyflow/react` 12 for the canvas only. Execution stays in `packages/workflow`. The node library comes from `GET /v1/node-types`, built from the engine's own registries, and shows only types with a registered implementation. The canvas is never trusted: validation, publish and run all go to the server.
- **Added nodes:** `data.map_fields`, `data.filter`, `data.aggregate`, `data.validate` (pure functions, no side effects).
- **Mapping of the brief to real nodes:** Condition = `control.branch`, Merge = `control.join`, Delay = `control.wait`, Loop = `control.loop` (limits enforced by the engine), Parallel branch = several edges from one node plus `control.join`, Request approval = `approval.human`, Transform = `data.map_fields`.
- **Not built:** Switch, all SialTrace business nodes (get/update order, production status, vendor, evidence, generate report, send approved notification) because no business port exists and the workflow package must not write business tables; all AI nodes because `packages/ai` does not exist yet. They are absent from the library rather than shown as decoration.
- **Rules:** timeout and retry belong to the node type, so they are shown read-only. A published version is immutable; editing creates a draft. Test runs execute the published version, as a rehearsal by default. "Skipped" is derived from a finished run having no row for a node.

### ADR-032: Business connectors call existing services through ports (Chunk 10)
- **Decision:** connector operations are node types (`sialtrace.<operation>`) defined in `packages/workflow/src/connectors/`. They call `BusinessPorts`, which `apps/api/src/business/ports.ts` builds from `InvoicesService` and `ReportsService`; the worker imports that file (both run under tsx, so `apps/worker/tsconfig.json` includes those API files). The workflow package still writes no business table (the existing test keeps enforcing it).
- **No duplicated rules:** invoice creation and reminders go through the invoice service; money maths, numbering, "already paid" and the order-value cap stay there. The service gained an optional idempotency key (stored in the audit row) so a retried step returns the first invoice.
- **Where no service exists** (orders, buyers, lots, vendors) the connectors do plain tenant-scoped reads of stored columns and nothing else. No write operation exists for those areas.
- **Approval is structural:** `requiresApproval` makes the validator refuse a graph where any path reaches the node without passing an approved Human approval, plus a run-time check.
- **Not built:** order creation/change, order history, delayed stages, vendor performance, evidence, shipments, compliance (no backing service or model). Listed in `docs/CONNECTORS.md`.
- **Consequences:** the worker process now depends on the API source tree for services; extracting the services into a package is the clean next step. Connector nodes validate in the API but run only in a process given real ports (the worker).

### ADR-033: The automation console is its own app with its own sign-in
- **Status:** built and tested locally (December 2026). The separate email and password sign-in below was replaced by Clerk in [ADR-035](#adr-035-the-automation-console-signs-in-with-clerk-and-only-the-administrator-can-use-automation); the route and the separate-app decision stand.
- **Decision:** the automation engine lives at `/automation` (it was `/automationengine` inside the Exora app) and has its own login: a separate email and password, a separate session cookie set (`exora_auto_*`) and its own proxy to the API (`/api/automation/v1/*`). The Exora app keeps Clerk. Neither session opens the other app. `/automationengine/*` redirects to `/automation/*`.
- **Why:** the people who run automations are not always the people who use the exporter screens, and a session in one app should not open the other. The password routes already existed on the API (`/v1/auth/login`, `signup`, `refresh`, `logout`), with hashing, rate limits, session rows and refresh rotation, so the console uses them instead of a second implementation.
- **Consequences:** production needs `AUTH_LEGACY=1` for the API's password routes (they answer 404 otherwise) and `AUTOMATION_SIGNUP=1` if accounts may be created from the screen; otherwise people join a company by invite. A self-created account gets a new company; to work in an existing company, the owner invites the email. The proxy renews tokens with a per-server single-flight, so several servers would need a shared store. The old `/api/exora/*` (Clerk) proxy is no longer used by the console and is kept.
- **Not built:** password reset, email verification, two-factor sign-in, and a role that exists only for automation. Passwords are reset by an owner only through support for now.

### ADR-034: Approval center and business rules engine (Chunk 11)
- **Decision:** a separate approval center (`approval_requests`, append-only `approval_events`) decides things about business records; it never changes the record. The requester acts on the `approval.decided` event through the owning service. Business rules are stored as immutable JSON versions and evaluated by a pure function in `packages/domain/src/rules`; the API applies a matching rule's actions through the existing services (approval center, invoice service, outbox).
- **Why not `eval` or a rules library:** a rule is data in a fixed grammar (all/any/not, comparisons over a declared fact tree, collections, counts) validated before it is saved and again before it is activated. Nothing user-written is ever executed, there are no regular expressions from input, and nesting and size are bounded.
- **Permissions, not a second role system:** four new permissions (`approvals.request`, `approvals.manage`, `rules.read`, `rules.manage`) on the existing roles. A reviewer also needs the permission of the thing being approved (a supervisor cannot approve an order change). Nobody decides their own request. Managers step in only for someone strictly below them. Rules and workflows ask with no requester so the person who switched them on can still answer.
- **Concurrency:** every change locks the row, re-checks status inside the lock and updates with a status guard; one open request per kind and record is a partial unique index; rule firings are claimed by a unique key before acting, and the invoice and approval calls carry idempotency keys.
- **Tenancy:** all five tables have RLS. The expiry job and rules sweep find work across companies through read-only policies that need `app.system` to be set to their own purpose (the same pattern as the event dispatcher), then act inside each company's transaction.
- **Buyer setting:** `customers.invoice_mode` (`auto_draft` | `approve_first`, default `approve_first`) is what "according to the buyer's settings" reads.
- **No auto-approve:** expiry either expires the request or escalates it; nothing ever approves by timeout.
- **Not built:** screens for either feature, reviewer notifications, event-driven (instead of swept) rule evaluation, delayed-stage / evidence / shipment facts that need models that do not exist yet. See `docs/APPROVALS.md` §7 and `docs/RULES.md` §7.
- **Consequences:** the worker now runs two periodic jobs and imports `ApprovalsService` and `RulesService` from the API source tree (as it already does for invoices), so its tsconfig includes them. Rule and approval tables are added to the tenant client's model lists and to the test reset.

### ADR-035: The automation console signs in with Clerk, and only the administrator can use automation
- **Status:** built and tested locally (December 2026). Replaces the password sign-in in ADR-033.
- **Decision:** `/automation` signs in with Clerk, the same as the Exora app (no sign-up on this screen). Automation is limited to the administrator, not to a company role: the emails in the API's `AUTOMATION_ADMINS` (comma separated; development defaults to `admin@exora.com`, production has no default and a blank list means nobody). The API enforces it in the guard: every automation permission (`ADMIN_ONLY_PERMISSIONS` in `@exora/shared`: workflows read, write, publish and run; approvals; queue; rules; automations and integrations) needs a role that holds it **and** an administrator, so a company owner who is not the administrator gets 403 on all of it, a read included. `audit.read`, the company audit log, stays with the roles. `GET /v1/auth/me` returns `admin` and `canUseAutomations`; the console shows anyone else a card saying automation is for the administrator only (with a link back to the Exora app) instead of any screen.
- **Why:** one sign-in system, with email verification and rate limits done by Clerk, instead of a second password stack to run and secure. The limit is a property of the person, not of a company role: a company owner can still be someone who may not use automation. A consequence: approvals assigned to someone else cannot be answered in the console, so the administrator answers them.
- **Who counts as an administrator:** only a Clerk session whose primary email is on the list. Clerk verifies that email, and the API links a Clerk user to an existing row by verified email only. A password account that happens to use an administrator's email is not an administrator, so the list cannot be used to take over the role through the legacy routes.
- **Email and password only, and not transferable.** The `/automation` sign-in shows the email and password and hides Google and the other social buttons; the API still accepts only the verified administrator email. The list is environment-only, so it cannot be given to anyone from inside the product. The administrator owns Exora's own workspace and has no access to customer companies through this account (a cross-company administrator was considered and rejected).
- **Setup:** create the administrator in Clerk (dashboard, Users, Create user, or the sign-up page of the Exora app), then `npm run db:seed:automation` makes that email the owner of Exora's own workspace (slug `exora`, created as "Exora"; `AUTOMATION_ORG` picks another), never of a customer's company. The console shows "Exora" and "Administrator" instead of a company name and role. The seed sets no password. See `docs/AUTH_CLERK.md`.
- **Consequences:** the cookie-based proxy and `exora_auto_*` cookies, the refresh single-flight and the `AUTOMATION_SIGNUP` flag are removed; the console uses the existing `/api/exora` Clerk proxy. In production, either turn off public sign-ups in Clerk or accept that anyone who signs up gets a company of their own in the Exora app; they can never use automation unless their email is on the list. The listed email must be an inbox the owner controls. Code that builds the API without the option (the tests) gets no extra rule: the roles decide.
- **Not built:** managing the administrator list from the screen (it is configuration), an audit entry for a refused call, per-company administrators, a read-only role for non-administrators (it was built first, then removed: the owner wants the administrator alone).

### ADR-036: Our own agent framework: read-only agents, queued runs, models chosen by the server (Chunk 12)
- **Decision:** thirteen agents run on a small framework in `packages/workflow/src/agents` (no external orchestration framework, no new workspace). An agent is a definition in code; a company chooses a model for it, lowers its limits, switches tools off and switches it on. Runs are rows in `agent_runs` created by the API and executed by the worker.
- **Agents only read.** Their tools are the connector read operations plus a clock. Anything an agent would change leaves as a structured result, and where a person must see it, as an approval request about an `agent_run` (`source: "agent"`, no requester). Approving releases the result and changes no record. Write operations (`invoice.create_draft`, `invoice.record_reminder`, `approval.request`) are deliberately not tools, and the definition validator refuses any permission above `orders.read`, `vendors.read`, `payments.read`, `reports.read`.
- **No model call inside a web request** (AGENTS.md rule 4). The API only queues; the worker claims with a row lock and a lease, runs, and records steps as they happen. Provider health is written by the worker to `ai_provider_status` and read by the API.
- **Providers come from the server's environment only.** A company can choose among enabled providers and a model name; it cannot set a URL or read a key, which keeps a company from pointing the server at an address of its choosing. With nothing configured, agents report "no model is connected" and nothing else changes: non-AI automation does not depend on a paid or local model.
- **Acting as a person.** A run uses the permissions of whoever started it, narrowed to the agent's scope, checked again at every tool call. The agents' permissions (`agents.read|run|manage`) are in the administrator-only list of ADR-035.
- **Numbers (rule 3).** Every number in an agent's answer must occur in its input or a tool result. Fails closed: a reformatted date fails unless the agent exempts that field.
- **Bounded by construction.** Time, model calls, tool calls, input, result and output sizes, repair rounds, repeated identical calls and refused tool requests are all counted, each with a hard cap that no definition or company setting can exceed. There is no tool that starts an agent, so there is no recursion to bound.
- **Why not a framework (LangChain, an agent SDK):** they bring unrestricted tool and code execution models and a large dependency surface into a codebase whose central promise is tenant isolation and buyer privacy. The loop we need is about 300 lines, and every limit and check is ours to test.
- **Not built:** (screens and starting an agent from a workflow were added afterwards: ADR-037) data models for shipments, evidence files, compliance documents (those agents work from text supplied in the task), running against a real model, per-company providers, streaming, memory across runs.
- **Consequences:** `approval_requests.source` accepts `agent`; `agent_run` is a new approval entity type for six kinds; the worker process now also runs the agent loop (`AI_AGENTS=off` stops it) and imports the agent service files from the API source tree; new event `agent.run_completed`.

### ADR-037: Agents on the automation board, and started from workflows without waiting (Chunk 13)
- **Context:** the agent framework (ADR-036) had an API only. The automation console at `/automation` already had "AI agents" and "Models" placeholders marked "Soon", and workflows had no way to use an agent.
- **Decision:** the console gets real screens for both (agents, one agent, runs, one run, models, an overview panel) and the workflow builder gets two steps, Run an AI agent and Read an agent run. A workflow step does not wait for the model. `agent.request_run` queues the run and returns its id; the workflow continues from the `agent.run_completed` event. The step acts as the person the workflow runs as: `AgentsService.startRun` checks that person's role against the agent's scope, the input, the agent's status and the queue caps, the same as at the screen, and records the run with source `workflow`.
- **Why not wait in the step:** a model call can take minutes and would hold a workflow worker slot, and a worker that waits on another queue is the usual way two queues deadlock. The event path already exists and survives a restart.
- **Why the console shows approvals for an agent's run itself:** the approval center (ADR-034) has no screen yet, and an agent's result is useless until someone decides it. The run's page shows its approval and lets a person who may decide it do so, through the same approval-center endpoints.
- **Consequences:** `BusinessPorts` gains `agents`; the "SialTrace" step list gains two steps; two built-in templates; `GET /v1/agents` and the rest are unchanged. A 429 from the run queue is retried by the engine instead of failing the step.


### ADR-038: A Switch node and web request nodes, with the network rules in code (Chunk 14)
- **Context:** the console had an If / else but no way to choose between several outcomes, and no way to call a web address that is not one of our own connectors. Those two are what people reach for first in other workflow tools.
- **Decision:** `control.switch` (five ordered cases and a default, one new line in the interpreter next to If / else) and two web request nodes, `net.http_get` (no side effect) and `net.http_send` (external, approval required, held when unclear). Splitting read from write keeps the engine's existing rules doing the work: reads retry freely, writes need an approval, are rehearsed without sending and are never sent twice on a guess.
- **Why the network guard is in code and not in a setting:** a node that calls any address a workflow author types is a way to reach the server's own network (database, metadata address, internal services). So only public https addresses are allowed, checked on the address written and again on every address the name resolves to at the moment of connecting (a check before connecting alone can be beaten by a name that changes), redirects are not followed, the answer is cut at 256 KB, and in production no host is allowed until `FLOW_HTTP_ALLOW_HOSTS` lists it.
- **Why no `Authorization` header:** a header typed into a workflow is stored in plain text. Calls that need a secret should use a linked account (encrypted, added at send time); that is not built, so these nodes are for public endpoints for now.
- **Why not a code node or a "run any script" node:** it would put arbitrary code in the worker next to the database credentials. Not built, on purpose.
- **Consequences:** `loadRegistries` takes the HTTP options (default from the environment); the test registry allows any public host; tests use a local server only through an option that is never set outside tests. `packages/workflow/src/nodes/{http,net-guard}.ts`.


### ADR-039: Email is one queue and one table, sent from the person's own Gmail, Outlook or mail server (Chunk 15)
- **Context:** companies need to email customers and have automations email them, from an address people recognise, and the people connecting a mailbox are not technical. Gmail send already existed for report emails; Outlook, mailboxes per person, drafts, templates, history and a screen did not.
- **Decision:** reuse `connections` (encrypted secrets, health checks) for the three providers and add `owner_user_id`, `is_default` and `sender_name`. One table, `email_messages`, is both the log and the queue: a worker claims due rows with `FOR UPDATE SKIP LOCKED` and a lease, calls the provider, and records the result. Statuses are `draft, queued, sending, accepted, failed, cancelled`. Automatic emails are ordinary automations with a `send_email` action, so triggers, conditions, run records and idempotency are not duplicated. Sign-in is one click with PKCE and a signed one-time state, finished by the signed-in person who started it. SMTP is administrator-only. Every problem shown to a person is a plain sentence with one next step.
- **Why one table and no Redis queue:** two tables for one thing drift, and a second queue next to BullMQ doubles what can deadlock or lose a job. `next_attempt_at` and the lease give scheduling, backoff and crash recovery in one place that is already transactional with the log row.
- **Why "accepted" and never "delivered":** Gmail, Graph and SMTP all answer "I took it". Knowing more needs read access to the whole mailbox or a sending service with webhooks. Showing a status nothing can produce would be a fake feature, so there is none, and the screens say what accepted means.
- **Why a crash mid-send becomes a visible failure:** the provider call may or may not have gone out. A duplicate email to a customer is worse than a failed one a person can retry after looking at the Sent folder.
- **Why a pending sign-in is bound to a person:** otherwise an attacker could get a victim to approve the attacker's link and attach the victim's mailbox to the attacker's company.
- **Consequences:** migration `20261223120000_email_integration` (adds columns, the `outlook` provider and three RLS tables); worker gains a sender loop and a health timer; `email.*` permissions are separate from `automations.*`; delivery tracking, webhooks and open tracking are not built (EMAIL_INTEGRATION.md §8); real-provider behaviour is unproven until the Google and Microsoft apps exist.

### ADR-040: A template library whose installs are drafts, and whose risky ones need a confirmation (Chunk 17)
- **Context:** the console had eleven starter workflows. The owner asked for a library of reusable, configurable templates across orders, production, evidence, delivery, compliance, finance and reporting that create real, editable workflows, and said that nothing which could message a buyer, change an important record or create a financial document may switch on without the required approval and configuration.
- **Decision:** the library is code (`packages/workflow/src/library/`), one file per category, over the existing node registry. A template carries its settings (`params`), each naming the step and field it writes to; permissions are derived from the graph's nodes so they cannot drift. Installing copies the graph into a draft, writes the settings, validates and audits; publishing is a separate call.
- **Why no new tables:** the install is an ordinary workflow plus an audit row (`template.install`). The audit row is how the publish check knows where a draft came from. A column would be tidier but needs a migration on a schema another change is editing; the audit trail is what a person reviewing it would read anyway.
- **Why a confirmation on publish as well as approvals in the graph:** the approval inside the graph protects each run; the confirmation protects the moment of going live. A test checks both: no template ships with an unguarded outside step, and removing approvals shows they were what guarded it.
- **Why a missing setting is a saved, invalid draft and not an error:** people often do not have the address or the id to hand. The draft keeps what they did give, names what is missing, and cannot be published until it is filled in.
- **Why a few new node features:** to build agent inputs, bodies and "stuck for N hours" lists without code, `data.set_fields` and the `missing` and `older_than_hours` filters were added. They are pure, like the other data nodes.
- **Consequences:** `GET /v1/workflow-templates` gains `library`; `publish` takes an optional `{confirm}`; `ApiError` in the console carries a `code`. Library templates are not seeded. Evidence, shipment, compliance-document and trace-export data do not exist yet, so those templates work through approvals, agents, webhooks and the company's own messaging address (TEMPLATES.md §8).

### ADR-041: The Delivery Promise Engine drives automation, and the workflow decides nothing about dates (Chunk 15)
- **Status:** built and tested locally (December 2026). The migration `20261223150000_delivery_promise` is applied only to a scratch test database, not to Neon. The evaluation uses generated worlds only.
- **Context:** the engine existed as a library with a synthetic backtest. The brief asked for it to be integrated with automation without replacing its algorithm by a language model or by workflow conditions, with calibrated probabilities, shared workshop load that never exposes one exporter to another, no vendor identity to buyers, and a buyer update only after approval.
- **Decision:** one pure function, `predictDelivery(request)`, behind a strict typed contract (`dpe-contract/1`) in `packages/shared`, returns a typed result or a typed failure and never throws. The API service gathers the inputs through the tenant client as the run-as person, stores every answer (including failures) in an append-only table, compares it with the promise (`assess`), asks staff through the existing approval center only when the outlook is late, at risk, worse than before, moved, or contradicts the buyer's request, and releases the drafted buyer report only through a gate that re-checks the approval. Workflows are thin: recalculate, switch on `reviewCount`, request review. Nothing in a workflow computes a date.
- **Why a pure function and a contract:** the same code runs in the API, a test and the evaluation; the stored request can be replayed; and a caller cannot smuggle a field in or out (every schema is strict).
- **Why failures are stored:** "the engine could not answer, and why" is information staff need and an auditor will ask for. A failure never asks anyone to approve anything.
- **Why a held-back review:** a stage completing or a quantity edit can fire many events; a second prediction that says the same thing is stored but does not ask the same people again. The comparison lives in `assess`, in the engine package, so it is tested without a database.
- **Why the buyer update is gated twice:** the approval says a person agreed to this wording and this outlook; the release re-checks that the approval is exactly `approved`, that the approver still holds the permission, that the draft belongs to this prediction and buyer, and that no newer prediction changed the picture. The `publish_update` operation therefore declares no approval rule of its own: its approval is verified on the server, which a workflow cannot skip. The draft report is built from placeholders and validated, so no number or vendor name is typed into it.
- **Why aggregate-only load sharing and not the research privacy design:** secret sharing between two servers, noise and a query budget are not built. What is built is an allow-list, a minimum of three companies per workshop-stage, rounding to 50 pieces, exclusion of the caller's own company from the total, and no echo of any identifier. Its weaknesses are listed in DELIVERY_PROMISE_ENGINE.md §10.6 and GAP_ANALYSIS.md section 9; calling this "private" without them would be wrong.
- **Why two new events and why the workshop code is declared by the exporter:** vendor capacity and order quantity changes were real needs with no event, so DB triggers now emit them (as the other events). Nothing identifies a workshop across companies yet, so the exporter enters a code; it can be wrong or dishonest.
- **Why batch operations and one workflow per event:** the engine cannot run loops yet, so `recalculate` handles up to 20 (at most 50) orders and says if there were more.
- **Why the evaluation reports an unflattering result:** in the generated worlds the engine's dates are late at every level (a date promised at 90% came true 99% of the time), and load information did not improve accuracy. Those are the numbers the run produced, and they are reported as they are.
- **Consequences:** two tables (`delivery_predictions`, `workshop_load_snapshots`), `vendors.workshop_key`, two triggers, one function; a new `delivery` connector (4 operations) and 7 built-in workflows; 5 routes; `createBusinessPorts` takes `trackingBaseUrl` and a clock for tests. The running flow worker must be restarted to load the connector. Predictions accumulate with no retention job. No screen shows them yet.

### ADR-042: Live email screens come from a database trigger and one WebSocket, not from polling or a second queue (Chunk 15)
- **Decision:** a trigger on `email_messages` and email `connections` calls `pg_notify`; the API listens and pushes id-and-status notes over a ticketed WebSocket; the screen refetches the details through the normal routes.
- **Why a trigger:** the worker, the API and people all change these rows. Announcing from the database catches every change and cannot be forgotten by a code path. Redis is optional here, so it cannot be the bus.
- **Why notes carry no content:** the socket then needs no per-field permission logic, and a leaked note reveals nothing.
- **Why a ticket:** browsers cannot send an `Authorization` header on a WebSocket, and a token in a URL must be short-lived and one-use.
- **Consequences:** migration `20261223170000_email_live_events`; polling stays as a fallback. Provider webhooks remain out (F-EML-13).

### ADR-043: Analytics are read from a background rollup, with estimated and derived figures labelled (Chunk 16)
- **Decision:** dashboards read `analytics_daily` (one row per company, day, measure and split, with a log-scale histogram), rebuilt by an idempotent set-based refresh run by the flow worker every 15 minutes for the last 3 days and lazily when a period is not covered. Anything that depends on now (open stages, overdue invoices, exception lists, findings) is a bounded live query. Days are counted in a per-company time zone (`organisations.timezone`).
- **Why not live queries:** a dashboard over 90 days would scan executions, stages and approvals on every request and every poll. The rollup turns thousands of records into hundreds of rows.
- **Why histograms:** medians and p90 cannot be added across days or workflows; a histogram can be merged. The price is a bucket of 19%, so those figures are labelled *estimated*, and `exact=1` recomputes the median from the records for short periods.
- **Why labels:** delay and bottleneck are judged against the plan because stages have no due date (*derived*); on-time delivery uses today's promised date. The console says so beside the number rather than presenting them as measurements.
- **Why a time zone column:** "yesterday" and "on time" depend on where the company is; UTC days would put a night-shift record on the wrong day. Karachi is the default.
- **Why findings state rules and link records:** each finding names its rule, its numbers and up to 25 records, and gives no advice. A reader can check it; the product does not claim a cause.
- **Consequences:** migration `20261223180000_analytics`; worker timer `analytics rollup`; permissions `analytics.read` and `analytics.manage`. Evidence verification turnaround stays empty until something creates those requests.

### ADR-044: Security is checked by tests that read the running application, and agents treat all text as data (Chunk 17)
- **Decision:** the access rule of every route is read from the controllers by a test, not from a list; every role is sent to every route it may not use; one company is sent at another's ids. Rate limiting, headers and correlation ids are one Fastify hook for every route. Audit rows carry an outcome and correlation id and are redacted on the way in. Health is a set of plain measurements with thresholds, evaluated by one pure function that the API and the worker both use.
- **Why tests that discover:** a hand-written list of routes goes stale the day someone adds one; discovery cannot.
- **Why escape `<`, `>` and `&` in model input:** the data block's closing tag is the only delimiter the model is told to trust; if data can contain it, the delimiter means nothing. Escaping keeps the value identical after parsing.
- **Why discard, not repair, an answer with a credential:** a repair prompt would show the model its own leak again and keep the text in the run record.
- **Why `unknown` is a level:** a failed measurement must not read as healthy.
- **Consequences:** migration `20261223190000_security_governance` must be applied before this API version runs against a shared database; `audit()` signature gained `outcome` and `correlationId`; worker timer `health watch`.

### ADR-045: Mobile app: three sign-ins, one sync endpoint, photos inside the command (December 2026)
- **Status:** built and tested.
- **Context:** the phone app serves vendors and workers, exporter staff and the exporter's clients. The API had tables for orders and lots but no routes. `/files/presign` and phone OTP do not exist.
- **Decision:** one app, three entries (vendor, exporter, client) over the existing email sign-in; the role in the chosen company decides the area, and the API still checks every call. Writes go through `POST /v1/mobile/sync/push`: commands are independent, idempotent by key, and applied in a transaction that locks the lot stage. Photos are shrunk on the phone and sent as base64 inside the command (≤ 512 KB), stored in `stored_files`, until a presigned-upload route exists. The client view is a field-by-field allow-list. Vendor, section and customer links live on `memberships`.
- **Consequences:** a batch carrying photos is large, so the route's body limit is 7.5 MB and the phone sends photo commands in small batches. Linking people to vendors, sections and customers needs an admin screen later.

### ADR-046: One Next.js deployment for the screens, the API and the workers

- **Date:** 2026-12-24
- **Decision:** on Vercel the NestJS API is served from inside `apps/web` and the workers run in short bursts. `apps/api` and `apps/worker` keep their code and can still run as their own processes (set `API_URL`). The browser code still never touches the database.
- **Why:** the owner wants one monorepo with one deployment and no second hosting account for a final year project.
- **Trade-off:** timed work is not exact, long jobs are limited by the function time limit, and live updates fall back to polling.

### ADR-047: Live updates for the automation console over a WebSocket

- **Date:** 2026-12-24
- **Decision:** `apps/web` serves `/api/live` with `upgradeWebSocket` from `@vercel/functions`. The server compares a small per-company stamp every few seconds and the browser reloads only when it changes. Timers stay as the backup. Webhooks were not an option: they cannot reach a browser.
- **Why:** the owner asked for live activity and fewer repeated requests. This needs no new database triggers and no second host.
- **Trade-off:** an open tab keeps a function running; updates are up to about 4 seconds late; the check is still a few database queries; local development has no socket. It does not make the first page load faster.
