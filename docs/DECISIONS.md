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
