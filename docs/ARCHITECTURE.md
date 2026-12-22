# Architecture: Exora

> How the system is built and why. Decisions with alternatives are recorded in [DECISIONS.md](DECISIONS.md).
> Related: [DATA_MODEL.md](DATA_MODEL.md) · [API.md](API.md) · [SECURITY.md](SECURITY.md) · [AI_REPORTING.md](AI_REPORTING.md) · [DELIVERY_PROMISE_ENGINE.md](DELIVERY_PROMISE_ENGINE.md)

---

## 1. Architecture at a glance

- **Style:** a modular monolith API plus a separate background worker. They share code and communicate through a job queue and domain events. The modules are cut so that any one of them could later become its own service.
- **Clients:** a Next.js web app for exporters, buyers and admins, and a React Native app built with Expo, run in **Expo Go**, for workers and vendors.
- **Database access:** Prisma ORM, with the schema and `prisma migrate` migrations in `packages/db`.
- **Data:** PostgreSQL is the source of truth. Redis serves the queue, cache and pub/sub. S3-compatible object storage holds photos and documents.
- **Automation:** every state change emits a domain event, and the events drive the automations (reports, DPE recompute, notifications, payment reminders).
- **AI:** an LLM gateway module handles all LLM calls. It applies the guardrails and records cost.

```mermaid
flowchart LR
  subgraph Clients
    W[Web app<br/>Next.js<br/>exporter · buyer · admin]
    M[Worker app<br/>Expo RN<br/>workers · vendors<br/>offline-first]
  end

  subgraph Cloud
    GW[HTTPS / CDN<br/>TLS · WAF]
    API[API service<br/>NestJS modular monolith<br/>REST + SSE]
    WK[Worker service<br/>BullMQ consumers<br/>reports · DPE · notify]
    SCH[Scheduler<br/>repeatable jobs]
    PG[(PostgreSQL<br/>source of truth<br/>+ outbox)]
    RD[(Redis<br/>queues · cache · pub/sub)]
    S3[(Object storage<br/>photos · docs · PDFs)]
  end

  subgraph External
    LLM[LLM API<br/>Claude]
    WA[WhatsApp Business<br/>Cloud API]
    EM[Email provider]
    PUSH[Expo Push<br/>optional, not in Expo Go]
    SMS[SMS/OTP provider]
  end

  W --> GW --> API
  M --> GW
  API --> PG
  API --> RD
  API -- presigned URLs --> S3
  M -. direct upload .-> S3
  PG -- outbox relay --> RD
  RD --> WK
  SCH --> RD
  WK --> PG
  WK --> S3
  WK --> LLM
  WK --> WA
  WK --> EM
  WK --> PUSH
  API --> SMS
  API -- SSE --> W
```

## 2. Repository layout (monorepo, npm workspaces)

The current scaffold already contains `apps/web` and `apps/mobile`. Everything below marked *(planned)* still has to be created.

```
/
├── AGENTS.md                 # AI-assistant rules for the whole repo
├── CLAUDE.md                 # points to AGENTS.md
├── README.md
├── docs/                     # ← you are here
├── apps/
│   ├── web/                  # Next.js 16 (App Router) + Tailwind 4: exporter, buyer, admin UIs
│   ├── mobile/               # React Native + Expo SDK 58 + Expo Router, run in Expo Go: worker/vendor app
│   ├── api/                  # (planned) NestJS REST API + SSE
│   └── worker/               # (planned) BullMQ job processors + scheduler
├── packages/
│   ├── shared/               # (planned) zod schemas, DTO types, enums, state machines, i18n keys
│   ├── db/                   # (planned) Prisma ORM: schema.prisma, migrations, seed, tenant-scoped client
│   ├── domain/               # (planned) pure domain logic: DPE, hash chain, payment rules (no I/O)
│   ├── ai/                   # (planned) LLM gateway, prompts, validators, fact-pack builders
│   ├── api-client/           # (planned) typed client generated from OpenAPI, used by web + mobile
│   └── config/               # (planned) shared tsconfig, eslint, prettier presets
└── infra/                    # (planned) docker-compose (local), Dockerfiles, Terraform (cloud), CI
```

### 2.1 Mobile app structure (`apps/mobile`, React Native + Expo, Expo Go)

This builds on the existing Expo Router scaffold, which already has `src/app`, `src/components`, `src/hooks` and `src/constants`. The starter screens (`src/app/index.tsx`, `src/app/explore.tsx`) will be replaced.

```
apps/mobile/
├── app.json                  # Expo config (name, scheme, icons, plugins); no ios/ or android/ folders
├── package.json              # install deps with `npx expo install`, which picks SDK-compatible versions
├── assets/                   # icons, splash, stage icons, fonts (Noto Nastaliq Urdu)
└── src/
    ├── app/                  # Expo Router: every file is a screen; only route files live here
    │   ├── _layout.tsx       # root: providers (theme, i18n, query client, auth, sync)
    │   ├── (auth)/
    │   │   ├── phone.tsx     # enter phone number
    │   │   ├── otp.tsx       # verify OTP
    │   │   └── pin.tsx       # set or enter PIN
    │   ├── (tabs)/
    │   │   ├── _layout.tsx   # tab bar: Tasks · Scan · Issues · Me
    │   │   ├── index.tsx     # My tasks today
    │   │   ├── scan.tsx      # QR scanner (expo-camera)
    │   │   ├── issues.tsx
    │   │   └── me.tsx        # language, org switcher, sync status, logout
    │   ├── lot/[id]/
    │   │   ├── index.tsx     # lot detail and current stage
    │   │   └── update.tsx    # qty + photo + submit
    │   └── team.tsx          # supervisor mode
    ├── components/           # shared UI (themed-text, themed-view, BigButton, NumberPad, StageBadge…)
    ├── features/             # screen logic by feature: auth/, tasks/, scan/, progress/, issues/
    ├── lib/
    │   ├── api.ts            # typed client from packages/api-client
    │   ├── db.ts             # expo-sqlite: local cache + command outbox
    │   ├── sync.ts           # pull/push engine (§7)
    │   ├── secure.ts         # expo-secure-store: tokens, PIN hash
    │   ├── media.ts          # expo-image-manipulator: resize/compress before upload
    │   └── i18n.ts           # loads en/ur strings from packages/shared, RTL handling
    ├── hooks/
    └── constants/theme.ts    # design tokens from DESIGN.md §5
```

**Expo Go rules**
- Use only libraries whose native code ships in Expo Go. Install them with `npx expo install <pkg>` and check the Expo Go section of the SDK docs before adding anything.
- No `ios/` or `android/` folders, no custom native modules and no config plugins that need a rebuild.
- Remote push notifications are not available on Android in Expo Go. The app uses in-app alerts plus WhatsApp/SMS instead (F-WRK-08, F-NTF-03).
- Work that would need native code (e.g. speech-to-text, face blurring) runs on the server.
- Because the app only uses Expo Go modules, the same code can also be built into a standalone APK with EAS Build if the pilot needs one. Nothing in the code changes.

### 2.2 Database package (`packages/db`, Prisma ORM)

```
packages/db/
├── prisma/
│   ├── schema.prisma         # single source of truth for tables, enums, relations (see DATA_MODEL.md)
│   ├── migrations/           # generated by `prisma migrate dev`; committed to git, never edited by hand after merge
│   └── seed.ts               # demo + test data (DATA_MODEL.md §5)
├── src/
│   ├── client.ts             # PrismaClient singleton
│   ├── tenant.ts             # tenant-scoped client via Prisma Client extension (adds org_id to every query)
│   └── index.ts              # exports client + generated types
└── package.json              # scripts: db:generate, db:migrate, db:deploy, db:seed, db:studio
```

| Command | When |
|---|---|
| `npx prisma migrate dev --name <change>` | Local: after editing `schema.prisma`. Creates the migration SQL and regenerates the client. |
| `npx prisma migrate deploy` | CI/CD: apply committed migrations to staging and prod (never `migrate dev` there) |
| `npx prisma generate` | After install or a schema pull |
| `npx prisma db seed` | Local and staging demo data |
| `npx prisma studio` | Browse data locally |

Things Prisma's schema language can't express (RLS policies, partial indexes, check constraints, the append-only trigger on `trace_events`) go into hand-written SQL inside a Prisma migration file created with `prisma migrate dev --create-only`.

The API and worker import `packages/db`. The web app does not talk to the database directly; it goes through the API, so tenant and RBAC checks live in one place.

**Dependency rule:** `apps/*` may import `packages/*`. `packages/domain` imports nothing that does I/O. `packages/shared` imports only zod. No package may import from `apps/*`.

```mermaid
flowchart TD
  web --> apiclient[api-client] --> shared
  mobile --> apiclient
  web --> shared
  mobile --> shared
  api --> domain --> shared
  api --> db --> shared
  api --> ai --> shared
  worker --> domain
  worker --> db
  worker --> ai
```

## 3. Technology choices

| Layer | Choice | Why (short) | ADR |
|---|---|---|---|
| Language | TypeScript everywhere | One language across web, mobile and backend. Shared types. | ADR-001 |
| Web | **Next.js 16** (App Router, RSC), Tailwind CSS 4 | Already scaffolded. SSR for the buyer portal and share links. | ADR-002 |
| Mobile | **React Native + Expo** (SDK 58, Expo Router, RN 0.88), **run in Expo Go** | Already scaffolded. No native build toolchain needed. Team members and testers just scan the dev-server QR. Android-first. | ADR-002, ADR-013 |
| API | **NestJS** (Fastify adapter) + OpenAPI | Module structure, DI, guards, testability, and "industry-level" for the defence | ADR-003 |
| Validation | **zod** schemas in `packages/shared` | One schema for web forms, mobile, API DTOs and LLM output | ADR-004 |
| DB | **PostgreSQL 16** | Relational integrity, JSONB for flexible attributes, RLS as a second safety layer | ADR-005 |
| ORM + migrations | **Prisma ORM** (`schema.prisma`, `prisma migrate`) in `packages/db` | Typed client, versioned migrations committed to git, Prisma Studio, seed support | ADR-005 |
| Queue | **BullMQ on Redis** | Retries, backoff, repeatable jobs, rate limits for LLM/WhatsApp | ADR-006 |
| Events | Transactional **outbox** table → relay → BullMQ | No lost events if a crash happens after the DB commit | ADR-006 |
| Realtime | Server-Sent Events (SSE) from the API, Redis pub/sub fan-out | Simpler than WebSockets for one-way dashboards | ADR-007 |
| Storage | S3-compatible (AWS S3 / Cloudflare R2 / MinIO locally) | Presigned uploads straight from the phone | — |
| Mobile offline | SQLite (`expo-sqlite`, bundled in Expo Go) outbox + idempotency keys | Updates must survive with no connectivity | ADR-008 |
| LLM | Anthropic Claude API through `packages/ai` gateway | Quality, structured outputs, tool use. Provider is swappable. | ADR-009 |
| Auth | JWT access (15 min) + rotating refresh tokens. Phone OTP for workers. | Works for web and mobile. Offline PIN unlock. | ADR-010 |
| Infra | Docker. Local: docker-compose. Cloud: see §9 | Same images in every environment | ADR-011 |
| CI/CD | GitHub Actions | Lint, typecheck, test, build, deploy | — |
| Observability | OpenTelemetry → Grafana Cloud (free tier) or similar. Sentry for errors. | | — |

> **Framework versions:** Next.js 16 and Expo 58 are newer than most AI training data. Follow `apps/web/AGENTS.md` and `apps/mobile/AGENTS.md` and read the versioned docs before writing framework code.

## 4. Backend module boundaries (NestJS modules)

Each module owns its tables. It exposes a service interface and publishes domain events. Other modules must not query another module's tables directly; they call its service or react to its events.

| Module | Owns | Publishes events | Consumes events |
|---|---|---|---|
| `identity` | users, sessions, devices, otp | `user.invited`, `user.joined` | — |
| `tenancy` | organisations, memberships, roles | `org.created` | — |
| `verification` | verification_requests, documents | `org.verified`, `org.verification_rejected` | — |
| `catalog` | product_templates, stage_templates | — | — |
| `orders` | orders, order_lines, lots, lot_stages, tasks | `order.confirmed`, `order.status_changed`, `lot.created`, `lot.stage_started`, `lot.stage_progress`, `lot.stage_completed`, `issue.reported` | `dpe.risk_changed` |
| `vendors` | vendors, vendor_capabilities, attestations | `vendor.transfer_dispatched`, `vendor.transfer_received` | `lot.stage_completed` (stats) |
| `trace` | trace_events (hash chain), disclosure_policies, pseudonyms | `trace.anchored` | all production events |
| `dpe` | stage_stats, promise_snapshots | `dpe.promise_updated`, `dpe.risk_changed` | `order.confirmed`, `lot.*` |
| `payments` | payment_terms, milestones, receipts | `payment.due`, `payment.overdue`, `payment.received` | `order.status_changed`, `lot.stage_completed` |
| `reporting` | reports, report_deliveries, report_settings | `report.generated`, `report.approved`, `report.sent` | `lot.stage_completed`, chunk thresholds, `dpe.risk_changed`, schedule |
| `notifications` | notifications, channel_preferences, message_log | — | almost everything |
| `buyers` | buyer_orgs, buyer_links, comments | `buyer.comment_added` | — |
| `files` | file_objects | `file.uploaded` | — |
| `admin` / `audit` | audit_log, usage_meters | — | all |

## 5. Event-driven automation flow

```mermaid
sequenceDiagram
  autonumber
  participant App as Worker app
  participant API
  participant DB as PostgreSQL
  participant Relay as Outbox relay
  participant Q as BullMQ
  participant DPE as DPE job
  participant REP as Report job
  participant LLM
  participant N as Notify job
  participant Buyer

  App->>API: POST /sync (batch, idempotency keys)
  API->>DB: tx: insert stage_progress + trace_event + outbox rows
  API-->>App: 200 (accepted ids)
  Relay->>DB: poll outbox (FOR UPDATE SKIP LOCKED)
  Relay->>Q: enqueue lot.stage_progress / lot.stage_completed
  Q->>DPE: recompute order ETA
  DPE->>DB: save promise_snapshot (risk changed?)
  Q->>REP: stage completed → build fact pack
  REP->>LLM: generate narrative (facts as placeholders)
  REP->>REP: validate numbers & schema
  REP->>DB: report (approve_first → pending | auto_send → approved)
  Q->>N: report.approved
  N->>Buyer: email / WhatsApp / portal
```

**Rules**
1. **Never** call external services (LLM, email, WhatsApp) inside an HTTP request. Enqueue a job instead.
2. Every job is **idempotent**, keyed on the event ID, and safe to retry with exponential backoff.
3. Business state changes and their outbox rows are written in **one DB transaction**.
4. Jobs that fail after all retries go to a dead-letter queue, which is visible in the admin console.

### Queues

| Queue | Jobs | Concurrency / rate limit |
|---|---|---|
| `events` | fan-out from the outbox to topic handlers | 20 |
| `dpe` | `recompute-order`, `nightly-refit-stats` | 10, debounced 5 s per order |
| `reports` | `build-stage-report`, `build-digest`, `draft-delay-message`, `extract-order` | 4, LLM rate limit |
| `notify` | `send-email`, `send-whatsapp`, `send-push`, `send-sms` | per-provider limits |
| `payments` | `evaluate-milestones`, `send-reminder` | 4 |
| `trace` | `anchor-chain-heads` (daily) | 1 |
| `media` | `thumbnail`, `strip-exif`, `blur-faces` (C) | 4 |

## 6. Multi-tenancy

- **Model:** a shared database and shared schema, with an `org_id` column on every tenant-owned table.
- **Enforcement layer 1 (application):** a request-scoped `TenantContext` is set from the JWT. The tenant-scoped Prisma client (in `packages/db`) automatically adds `org_id` to every query. Any raw query must pass `org_id` explicitly and is checked in code review.
- **Enforcement layer 2 (database):** PostgreSQL Row-Level Security policies use `current_setting('app.org_id')`, which is set per transaction. This is a *Should* item; build it after the MVP is stable.
- **Buyer access** is cross-tenant by design. A buyer org sees orders from several exporters only through `buyer_links`, and only through the **buyer projection** (see [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md)), never through the raw tables.
- **Vendors** serving several exporters get one user with several memberships. Their data is still scoped per exporter org.

## 7. Mobile offline-first design

```mermaid
flowchart LR
  UI[Screen] --> LS[(SQLite<br/>local cache + outbox)]
  LS -->|online| SYNC[Sync engine]
  SYNC -->|POST /v1/sync/push| API
  API -->|GET /v1/sync/pull?since=cursor| SYNC
  SYNC --> LS
  CAM[Camera] --> FS[(Local files)] -->|presigned PUT when online| S3
```

- **Pull:** the app downloads the user's assigned lots, tasks and stage definitions, plus a QR token → lot map, using a server cursor (`updated_at`, id).
- **Push:** local mutations are stored as commands (`progress.record`, `issue.report`, `transfer.receive`), each with a client-generated UUID **idempotency key** and a device timestamp.
- **Conflicts:** progress quantities are **additive events**, not overwritten totals, so they never conflict. If the stage was already closed on the server, the API accepts the event as a late entry and flags it for supervisor review.
- **Photos** are uploaded separately through presigned URLs. The command references a local file ID that the server resolves once the upload finishes.
- **Auth offline:** the refresh token is kept in `expo-secure-store`, and a PIN unlocks the app locally. Sync needs a valid token.
- **Media:** photos come from `expo-camera` (which also scans the QR codes) and are compressed with `expo-image-manipulator` before upload. Re-encoding the image drops the EXIF data. The server strips EXIF again anyway.
- Every module named here must be one that ships in Expo Go (see §2.1).

## 8. External integrations

| Integration | Purpose | Approach | Fallback |
|---|---|---|---|
| LLM (Claude API) | Reports, order extraction, message drafts | `packages/ai` gateway: prompt templates, structured output, validators, token metering | Template-only report (no narrative) |
| WhatsApp Business Cloud API | Buyer report links, worker OTP, reminders | Pre-approved message templates. Webhook for delivery status. | Email / SMS |
| Email (e.g. Resend / AWS SES) | Reports, invites, reminders | HTML templates with PDF attachment | Retry, then DLQ |
| Expo Push (Could) | Worker task notifications | Expo push tokens per device. Only possible with a development or standalone build, **not in Expo Go** (Android). | In-app list + foreground refresh, WhatsApp/SMS |
| SMS gateway (local provider) | OTP | Abstracted `OtpSender` | WhatsApp OTP |
| **Chamber of Commerce verification** | Business verification | **No integration: the chamber has no API.** The `verification` module provides document upload, an admin review queue and a checklist (F-VER-01..04). Any confirmation the admin gets from the chamber by phone or email is recorded in the request's contact log. | — |
| FBR NTN / Active Taxpayer status | Extra verification signal | Manual check in v1, recorded as a checklist item | — |
| Timestamp anchoring (C) | Trace tamper-evidence | OpenTimestamps or a similar free service, daily | Internal chain only |

All providers sit behind interfaces in `apps/worker/src/providers/*` and have **fake implementations** for local development and tests. Development must never need real credentials.

## 9. Deployment and cloud infrastructure

### 9.1 Environments

| Env | Purpose | Infra |
|---|---|---|
| `local` | Development | `docker compose up`: Postgres, Redis, MinIO, Mailpit. Then `prisma migrate dev` + seed. API, worker and web run on the host. Mobile: `npx expo start` and scan the QR with Expo Go on a phone on the same network (use `--tunnel` otherwise). |
| `preview` | Per-PR web previews | Web preview deploys. API points to staging. |
| `staging` | Integration and demo rehearsal | Same as prod, smaller |
| `prod` (pilot/demo) | Pilot exporters and the defence | See below |

### 9.2 Reference cloud deployment (two options, pick by budget)

**Option A: budget (≈ USD 0–50 / month), recommended for the FYP**
- Web: Vercel (or Cloudflare). Next.js runs natively.
- API + worker: containers on Railway, Render or Fly.io (2 small instances each).
- Postgres: managed (Neon or Supabase Postgres), with point-in-time recovery.
- Redis: Upstash or the platform's Redis.
- Storage: Cloudflare R2 (no egress fees).
- Mobile: runs in Expo Go, pointed at the staging/prod API by an environment variable (`EXPO_PUBLIC_API_URL`). For the pilot, if workers can't depend on a running dev server, build a standalone APK from the same code with EAS Build.

**Option B: "industry reference" (shown in the defence as the target architecture)**
- AWS: CloudFront + WAF → ALB → ECS Fargate (api, worker), RDS PostgreSQL Multi-AZ, ElastiCache Redis, S3, SES, Secrets Manager, CloudWatch.
- Infrastructure as Code: Terraform in `infra/terraform`.

```mermaid
flowchart TB
  U[Users] --> CF[CDN + WAF]
  CF --> WEB[Web hosting<br/>Next.js]
  CF --> LB[Load balancer]
  LB --> API1[API task 1]
  LB --> API2[API task 2]
  API1 & API2 --> PG[(Managed Postgres<br/>primary + replica)]
  API1 & API2 --> R[(Managed Redis)]
  R --> WK1[Worker task 1]
  R --> WK2[Worker task 2]
  WK1 & WK2 --> PG
  API1 & API2 & WK1 & WK2 --> OBJ[(Object storage)]
  API1 & API2 & WK1 & WK2 --> SEC[Secrets manager]
  API1 & API2 & WK1 & WK2 --> OBS[Logs · metrics · traces]
```

### 9.3 CI/CD (GitHub Actions)

1. On PR: install → lint → typecheck → unit tests → build all apps → integration tests (Testcontainers Postgres and Redis) → web preview.
2. On PR, also: `prisma validate` and a check that `schema.prisma` and `migrations/` agree (`prisma migrate diff`). This fails if someone changed the schema without creating a migration.
3. On merge to `main`: build Docker images → push to the registry → `prisma migrate deploy` → deploy to staging → smoke tests.
4. Manual approval → deploy to prod.
5. Mobile: `npx expo lint` + `tsc --noEmit` in CI. The app is tested in Expo Go. A standalone APK is built with EAS Build only when the pilot needs it.

### 9.4 Observability

- Structured JSON logs (pino) carrying `request_id`, `org_id`, `user_id` and `job_id`.
- OpenTelemetry traces across API → queue → worker. Trace context travels in the job data.
- Key metrics: request rate, latency and errors; queue depth and age; job failures; LLM tokens and cost per org; report generation time; sync lag.
- Alerts: queue age > 5 min, DLQ > 0, error rate > 2%, DB CPU > 80%.

### 9.5 Connecting a Neon Postgres database

Neon is hosted Postgres. The app needs no code change to use it: only two connection strings in the root `.env`. You create the Neon account and project yourself; no secret is shared with anyone else or committed.

**Steps**
1. Sign up at neon.com and create a project: name `exora`, Postgres 17 (local is 16; both work), the AWS region nearest you (Singapore, `ap-southeast-1`, for Pakistan). Keep the default database `neondb` and role `neondb_owner`.
2. In the project dashboard press **Connect**. Two strings are needed:
   - **Pooled:** turn **Connection pooling** on and copy the string. Its host contains `-pooler`. This is `DATABASE_URL`, used by the API and worker.
   - **Direct:** turn **Connection pooling** off and copy again. Same string without `-pooler`. This is `DIRECT_URL`, used for migrations (Prisma takes an advisory lock that a pooler breaks).
3. Edit the root `.env` yourself: comment out the local `DATABASE_URL`, add the two Neon lines (see `.env.example`). Copy each string whole, `?sslmode=require` included. Do not paste them into a chat, an issue or a commit.
4. `npm run db:check` must print `Ready.` for both connections.
5. `npm run db:deploy` creates every table, policy and trigger (migrations run on the direct string).
6. `npm run db:seed` for the demo company and a sample customer, then `npm run db:seed:automation` to make `admin@exora.com` its owner. `npm run db:seed:flows` then adds the built-in workflows to that workspace as drafts, so `/automation/workflows` has something to open.
7. Restart `npm run dev:api` and `npm run dev:worker`. The web app never touches the database.

**With the Neon CLI signed in** (`neon login`, once), the strings need not be copied by hand: `neon cs production --project-id <id> --pooled` prints the pooled one and the same without `--pooled` the direct one. Drop `&channel_binding=require` from them (the `pg` driver and Prisma do not use it). On the pooled `DATABASE_URL` write `sslmode=verify-full`: it is what `pg` does for `require` anyway, without its warning on every start.

**Switching back** to local is swapping the lines in `.env`; the local database is untouched. Local data is not copied to Neon: seed it again, or make demo data through the app. Keep `TEST_DATABASE_URL` on a local `*_test` database, because the tests wipe whatever they point at.

**Things to know**
- `db:check` and the client treat a `-pooler` host specially: they leave out the `-c timezone=UTC` startup option, which poolers refuse. Neon servers run in UTC, so nothing changes for the data.
- The free plan scales the database to zero after a few minutes idle, so the first request after a pause is slower (and a connection may time out once: retry). Use a Neon branch (`dev`) to try risky changes on a copy.
- `neondb_owner` bypasses row-level security, as the local superuser role does, so company isolation rests on `tenantClient` filtering by `org_id` (rule 1 in AGENTS.md). Running the app as a restricted role that RLS applies to is possible hardening that has not been built or tested.
- Never run `prisma migrate dev` against Neon; use `db:deploy` there (CI/CD rule above).

**Troubleshooting**
| Message | Meaning and fix |
|---|---|
| `password authentication failed` | The password in the string is wrong or was reset. Copy a fresh string from Connect. |
| `P1001 Can't reach database server` / timeout | Neon may be waking up (retry), the host was mistyped, or port 5432 is blocked on that network. |
| `P3005 The database schema is not empty` | The database has tables but no migration history. On Neon this only happens if something else created tables: use a new empty branch, or baseline with `prisma migrate resolve --applied <name>` for the migrations whose tables already exist, then `db:deploy`. |
| `db:deploy` hangs | `DIRECT_URL` is missing or is the pooled string. |
| `P3009` / a migration "failed halfway" | Fix the cause, then `npx prisma migrate resolve --rolled-back <migration name>` in `packages/db`, and run `db:deploy` again. |
| `SSL` / `no pg_hba.conf entry` | The string lost `?sslmode=require`. |

## 10. Scalability and performance notes

- The API is stateless and scales horizontally. SSE connections use Redis pub/sub, so any instance can serve any client.
- Stage progress is stored as **events**, and running totals are kept in `lot_stages` (updated in the same transaction). Dashboards never sum raw events.
- The DPE recompute is debounced per order, so a burst of 50 updates leads to one recompute.
- Large lists use cursor pagination.
- Photos are served through the CDN as signed URLs with thumbnails.
- Planned indexes are listed in [DATA_MODEL.md](DATA_MODEL.md).

## 11. Quality attributes → tactics (for the defence)

| Attribute | Tactics |
|---|---|
| Availability | Stateless API replicas, managed DB with backups, queue retries, offline mobile |
| Reliability of automation | Outbox pattern, idempotent jobs, DLQ, provider fallbacks |
| Security | Tenant scoping and RLS, RBAC guards, presigned URLs, secrets manager, audit log |
| Privacy | Buyer projection, pseudonyms, EXIF stripping, LLM data minimisation |
| Modifiability | Modular monolith with clear module ownership, provider interfaces, shared schemas |
| Performance | Running totals, debounced recompute, caching, CDN |
| Usability | Separate, very simple worker app. Urdu. QR-first. |
| Testability | Pure domain package, fakes for every provider, seedable simulator |
