# Deployment guide (Chunk 18)

How to run the Exora automation and intelligence engine outside a developer's laptop. Read with [ARCHITECTURE.md](ARCHITECTURE.md) section 9 (hosting options, Neon steps), [WORKERS.md](WORKERS.md) (worker settings) and [SECURITY_REPORT.md](SECURITY_REPORT.md).

> **What is and is not proven.** Everything in this file about *process behaviour* (graceful stop, crash recovery, migrations, health endpoints, environment variables) is the behaviour of code that is tested. **No deployment to a real hosting platform was done in this chunk**: the repository has no Dockerfile, no CI workflow file and no Terraform (only `infra/docker-compose.yml` for local Postgres, Redis, MinIO and Mailpit). The commands below are the ones the processes need; wrapping them in an image or a platform service is still to do and is listed in [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) section 9.

## 1. The five parts and where each may run

| Part | Program | Kind of process | Where it may run | Where it must NOT run |
|---|---|---|---|---|
| Web (exporter, buyer, admin UI) | `apps/web` (Next.js 16) | Request/response; talks only to the API | Vercel, Cloudflare, any Node host | n/a |
| API | `apps/api` → `npm run start --workspace=@exora/api` (`tsx src/main.ts`) | Long-running HTTP server (Fastify). Stateless. Two or more copies are fine behind a load balancer | A container or VM: Railway, Render, Fly.io, ECS | **Not a serverless function.** It owns a database pool and starts background wiring; cold starts and per-request lifetimes break both |
| Flow worker | `apps/worker` → `npm run flow --workspace=@exora/worker` (`src/flow-main.ts`) | Long-running. One process runs: workflow step workers, the **trigger service** (outbox → events → start workflows), the **scheduler** (cron firing and misfire catch-up), approval expiry, rules sweep, analytics rollup (every 15 min), the **health watch** (`ALERT` log lines) and the **AI agent worker** | A container or VM that stays up | **Never inside a request handler or a serverless function.** A function that is frozen after the response would drop leases and timers |
| Delivery worker | `apps/worker` → `npm run start --workspace=@exora/worker` (`src/main.ts`) | Long-running. Relays the outbox, sends reports and email, health checks mailboxes | Same as above | Same as above |
| Database | Postgres 16 or 17 | Managed. Neon is the tested target (see ARCHITECTURE 9.5) | Neon, Supabase, RDS | n/a |

Redis is **optional**: the flow worker and trigger service need none (the queue is a Postgres table). The delivery worker uses BullMQ if `REDIS_URL` is set and an in-process queue otherwise.

### Known gap in the delivery worker
`apps/worker/src/main.ts` refuses to start unless `PROVIDERS=fake` ("real providers come next"). Reports to WhatsApp/SMS therefore go to the **fake provider** in every environment today. Email goes through the real `EmailDispatcher` (Gmail, Outlook, SMTP) when a mailbox is connected and `CONNECTORS=live`. Do not describe WhatsApp or SMS delivery as live.

## 2. Environment variables

Names only; never commit values. `.env.example` is the master list.

The table below is for the separate-processes layout.

| Variable | Used by | Production rule |
|---|---|---|
| `DATABASE_URL` | api, workers | Neon **pooled** string (host contains `-pooler`) |
| `DIRECT_URL` | migrations only (`prisma migrate deploy`) | Neon **direct** string. Never the pooled one (advisory lock) |
| `JWT_SECRET` | api | ≥ 32 random characters (`openssl rand -base64 48`) |
| `ENCRYPTION_KEY` | api, both workers | 32 random bytes, base64. **Losing it makes every linked account unreadable**; back it up apart from the database |
| `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`, `CLERK_AUTHORIZED_PARTIES` | api | Sign-in. `AUTH_LEGACY` should be unset (off) in production |
| `AUTOMATION_ADMINS` | api | Comma-separated emails allowed to edit automation. **Blank in production means nobody can** |
| `WEB_BASE_URL`, `API_BASE_URL`, `TRACKING_BASE_URL`, `OAUTH_REDIRECT_URI` | api, workers | Public addresses, https |
| `FLOW_HTTP_ALLOW_HOSTS` | api, flow worker | The only hosts a workflow's web-request node may call. Blank in production: none |
| `RATE_LIMIT_PER_MIN` (1200), `RATE_LIMIT_ANON_PER_MIN` (240), `TRUST_PROXY=1` | api | Set `TRUST_PROXY=1` behind a load balancer, or every caller looks like the balancer. The limiter counts in each instance's memory, so with N instances the real ceiling is about N times the number |
| `FLOW_WORKER_ID`, `FLOW_CONCURRENCY` (4), `FLOW_LEASE_MS` (30000), `FLOW_SWEEP_MS` (5000), `FLOW_MAX_RSS_MB`, `FLOW_TRIGGERS` (on), `FLOW_TRIGGER_POLL_MS` (500) | flow worker | See [WORKERS.md](WORKERS.md). Unique `FLOW_WORKER_ID` per running copy |
| `APPROVAL_EXPIRY_MS` (30000), `RULES_SWEEP_MS` (60000), `ANALYTICS_REFRESH_MS` (900000), `ANALYTICS_REFRESH_DAYS` (3) | flow worker | 0 switches a job off |
| `AI_AGENTS` (on), `AI_CONCURRENCY` (2), `AI_ENABLED` and the provider keys in `.env.example` | flow worker (models), api (status) | Optional. With nothing set, agents say "no model is connected" and everything else works. Keys never reach the browser |
| `CONNECTORS` (fake), `PROVIDERS` (must be `fake`), `REDIS_URL`, `EMAIL_*`, `GOOGLE_*`, `MICROSOFT_*`, `META_*` | delivery worker | `CONNECTORS=live` is the switch that lets the worker touch real accounts: set it deliberately |
| `NODE_ENV=production` | all | Turns off dev defaults (admin email default, private SMTP hosts) |
| `TEST_DATABASE_URL` | tests only | Must be a local `*_test` database: tests wipe it. **Never point it at Neon** |

### One app on Vercel (frontend, backend and workers)

With `API_URL` unset, a Vercel deployment runs the NestJS API inside the Next.js app: the screens reach it directly and everyone else (the mobile app, sign-in callbacks, webhooks) uses `https://<site>/api/v1`. The workers run in short bursts (`apps/worker/src/tick.ts`): straight after a successful write, and when `/api/cron/tick` is called by `.github/workflows/tick.yml`.

Set in the Vercel project (never commit values):

| Variable | Note |
|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | A Vercel build stops without them |
| `DATABASE_URL` | Neon **pooled** address |
| `JWT_SECRET`, `ENCRYPTION_KEY`, `CRON_SECRET` | Random. `openssl rand -base64 48`, `-base64 32`, `-hex 24` |
| `AUTOMATION_ADMINS` | Without it nobody can use automation |
| `NODE_OPTIONS=--experimental-require-module` | Required. Without it the API crashes on start with `ERR_REQUIRE_ESM` (500 on every `/api/v1` call) |
| `PROVIDERS=fake` | Needed for message delivery to run at all; nothing is really sent |
| `AUTH_LEGACY=1` | Only if the mobile app must sign in: it uses email and password, which is off in production otherwise |

In GitHub: repository variable `APP_URL` and secret `CRON_SECRET` (same value). For the mobile app: `EXPO_PUBLIC_API_URL=https://<site>/api`.

Run migrations from your own machine or CI (section 3); the deployment does not run them.

Limits of this mode: schedules, retries and expiries wait for the next burst (GitHub may start one late); a schedule set to skip late runs can skip; live email updates fall back to polling; a single step longer than the function time limit (60 s) is retried later and may never finish; the ops health check reports no registered worker. For exact timing or long jobs, run the workers as processes (section 1) and point them at the same database.

A commit that Vercel reports as "Skipped - Not affected" was not built.

## 3. Database migrations

* Migrations are the files in `packages/db/prisma/migrations/` (22 so far, the last is `20261223190000_security_governance`). The order is the folder name.
* Apply with `npm run db:deploy` (that is `prisma migrate deploy`: applies pending migrations, never creates one, never resets). Run it from a machine or CI job that has `DIRECT_URL`.
* **Order of a release:** (1) take a backup point (section 7), (2) `db:deploy`, (3) roll the API, (4) roll the workers, (5) web. Most migrations only add, and the latest one (`20261223190000_security_governance`) does. Four earlier ones also change or drop existing objects (`…101706_auth` replaces the role enum, `…180000_workflow_node_fields` drops a unique index, `…090000_triggers_scheduler` relaxes `cron` and drops a check, `…100000_agents` drops an approval-request check). **Read each pending migration before rolling**: do not assume an old API or worker keeps working against the new schema.
* Check first: `npx prisma migrate status` (in `packages/db`, with `DIRECT_URL`) lists what is pending. Look at the `Datasource` line before running anything.
* Never run `prisma migrate dev` or `migrate reset` against a shared or hosted database. Never edit a migration that has been applied anywhere.
* A migration that fails halfway: fix the cause, `npx prisma migrate resolve --rolled-back <name>`, run `db:deploy` again (ARCHITECTURE 9.5 troubleshooting).
* Rollback is **forward-only**: there are no down migrations. To undo a bad release, restore from the backup point (section 7) or write a new corrective migration.

## 4. Start order and what "up" means

1. Database reachable (`npm run db:check` prints `Ready.` for both strings).
2. `npm run db:deploy`.
3. API: `GET /v1/health` answers 200 (alive). `GET /v1/health/ready` answers 200 only when the database answers a query, else 503 with no detail.
4. Flow worker: log line `flow worker ready`; `npm run flow:status` shows a worker `healthy`.
5. Delivery worker.
6. Web.

Workers may start before the API; they wait for the database for about a minute at start.

## 5. Health checks to wire into the platform

| Check | Meaning | Use as |
|---|---|---|
| `GET /v1/health` | The process is up. No database call | Liveness (restart if it fails) |
| `GET /v1/health/ready` | The database answers | Readiness (take out of the load balancer if 503) |
| `GET /v1/ops/health` (needs `operations.read`) | Nine thresholded checks per company: database, workers, queue, scheduler, events, failures, ai, integrations, dead_letters. Each is `ok`, `warning` or `critical` | Dashboard and external monitor with a service account |
| Flow worker log lines containing `ALERT` | Same nine checks, evaluated by the worker every minute for every company, logged once when a check turns warning/critical, again when the level changes, and `ALERT cleared` when it recovers | Log-based alert rule |
| `npm run flow:status` | Queue depth, oldest wait, workers and their health | Operator on a shell |

The thresholds are in `apps/api/src/health.service.ts` (`DEFAULT_THRESHOLDS`) and documented in [SECURITY_REPORT.md](SECURITY_REPORT.md).

## 6. Logging

* Workers and API write one JSON object per line to stdout (level, message, fields). Collect stdout with the platform's log drain; nothing is written to local files.
* Every API response carries `x-correlation-id` (a caller may send its own); the same value is stored as `correlation_id` on audit rows, so a support question about one request can be answered from `audit_log`.
* Secrets and credentials are masked before logging and before audit meta is stored (`redact`). Do not add a log line that prints a request body.
* Search terms: `ALERT` (health), `dead` (dead letters), `lease` (recovered jobs), `access.denied` (audit rows, via the audit API).

## 7. Backup and recovery

* **Database** is the only state that matters: workflows, versions, executions, the queue, approvals, audit and analytics are all rows. Use the host's point-in-time recovery (Neon keeps a history window that depends on the plan; check the plan's window, do not assume). Take a manual branch or snapshot before each `db:deploy`.
* `ENCRYPTION_KEY` and `JWT_SECRET` live outside the database. Keep them in the host's secret store and a second sealed place; a restored database without the key cannot read linked-account credentials.
* **Restore drill (do it once before the pilot):** create a branch/restore at a point in time → point a staging API at it → `npm run db:check` → `GET /v1/health/ready` → `npm run flow:status` → open one finished execution and one pending approval.
* **After a restore**, the queue may hold jobs that were already done in the outside world. Delivery is at least once, and every external action carries an idempotency key, so a replay is safe for the actions Exora owns; check delivery rows (`/v1/deliveries`) before turning the delivery worker back on.
* Audit and event tables are append-only by design; do not "repair" them by hand.

## 8. Scaling

| Part | How | Limit seen |
|---|---|---|
| API | Add instances. Stateless apart from the per-instance rate-limit counters | Database connections: use the pooled Neon string; keep each instance's pool small |
| Flow worker | Add processes with unique `FLOW_WORKER_ID`; raise `FLOW_CONCURRENCY`. Claims use `FOR UPDATE SKIP LOCKED`, so copies never run one job twice. The trigger service, scheduler and sweeps are safe in every copy (claims are row-locked) | Throughput is bound by database round trips, not CPU: see the measurements in [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) section 7 |
| Delivery worker | Same idea with BullMQ + `REDIS_URL` | Without Redis the queue is in the process and a restart loses unsent in-memory jobs (the outbox rows survive and are re-relayed) |
| Database | Vertical first; Neon autoscale/read replicas later | The free Neon plan scales to zero: the first request after a pause is slow and may time out once |
| Analytics | The rollup is a background job; dashboards read a pre-aggregated table | Rollup of a very large history is measured in section 7 |

**Hosting limits to respect:** the free tiers of container hosts sleep idle services. A sleeping flow worker means **no scheduled workflow fires and no queued step runs until it wakes**; the scheduler catches up missed fires on the next start (misfire policy), but a buyer message that should go at 09:00 would go late. For a pilot use an always-on instance for the flow worker.

## 9. Release checklist

1. `npm run typecheck:server` and `npm run test:server` green on a local `*_test` database.
2. `npm run lint:web`; web build.
3. Backup point taken. `migrate status` read. `db:deploy`.
4. Roll API → check `/v1/health/ready`. Roll flow worker (graceful stop finishes running steps for up to `FLOW_SHUTDOWN_MS`) → `flow:status` healthy. Roll delivery worker. Roll web.
5. `GET /v1/ops/health` for a pilot company: no `critical`.
6. Run one manual workflow and one approval end to end in the staging company.

## Database changes on the live site

Vercel does not apply migrations. After a change that adds a folder under `packages/db/prisma/migrations`, apply it to the live database **before** pushing the code that needs it: `cd packages/db && npx prisma migrate status`, then `npx prisma migrate deploy` (uses `DIRECT_URL`; check the Datasource line first). Skipping this broke every signed-in page on 2026-12-24.

## Where the server runs

`apps/web/vercel.json` pins the Vercel functions to `sin1` (Singapore), next to the Neon database (`ap-southeast-1`). Without it they run in `iad1` (US East) and every database query crosses the world, which made the automation screens very slow. If the database moves, move this with it.
