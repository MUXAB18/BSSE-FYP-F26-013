# Workflow queue and workers (Chunk 05)

The durable job queue and the worker program that run workflow steps. Everything is stored in Postgres: no Redis, no broker, no framework. Design record: ADR-027 in [DECISIONS.md](DECISIONS.md). The engine the workers call is described in [WORKFLOW_ENGINE.md](WORKFLOW_ENGINE.md).

> Status: built and tested. Not yet started by any API request path: nothing calls `engine.start()` from HTTP yet, and per ADR-026 Activepieces runs the live report automations for now. This queue is the engine we move to later.

## 1. What is guaranteed, and what is not

| Guarantee | How it holds |
|---|---|
| A queued job survives any restart | It is a row in `automation_jobs`. No process holds the only copy. |
| At most one worker owns a job at a time | One `UPDATE … FOR UPDATE SKIP LOCKED` claims it and sets a lease token. A unique partial index also allows one RUNNING job per serialization key. |
| A worker that lost its lease cannot change the job | Every completion, failure and heartbeat is conditional on `status = 'RUNNING' AND lease_token = mine AND leased_until > now()`. A late result is refused ("fencing"). |
| A dead worker's job comes back | Its lease runs out; the next sweep (every worker runs one, default every 5 s) returns the job to the queue. |
| A job that keeps failing stops | After `max_attempts` it becomes DEAD with a dead-letter row. A person can requeue it. |

**Delivery is at least once, not exactly once.** If a worker dies after doing the work but before reporting, the job runs again. The step must therefore be safe to repeat: the engine passes the same idempotency key on every delivery (`job.id` for generic jobs; `<execution id>:<node id>` for workflow steps, the same on every attempt), and a step with a side effect that cannot be undone is held for a person instead of repeated (`onAmbiguous: "hold"`). Nothing here makes an outside provider idempotent for you.

## 2. Parts

| Part | Where |
|---|---|
| Queue functions: submit, claim (`claimJobs`), heartbeat, fail/retry/dead-letter, release, cancel, requeue a dead job | `packages/db/src/jobs.ts`, `packages/db/src/queue.ts` |
| Worker registry and health (`automation_workers`) | same file; migration `20261221200000_automation_workers` |
| Inspection: `listJobs`, `queueOverview`, `listWorkers` | `packages/db/src/queue.ts` |
| Worker runtime (concurrency, kinds, heartbeats, drain, sweep) | `packages/workflow/src/runtime/runtime.ts` |
| The runnable program | `apps/worker/src/flow-main.ts` |
| Status printout | `apps/worker/src/flow-status.ts` |

Job fields: `priority` (-100 to 100, higher first), `available_at` (not claimable earlier), `attempts` / `max_attempts`, `idempotency_key` (unique per organisation, so submitting twice is harmless), `serialization_key`, `lease_token`, `leased_by`, `leased_until`, `last_error`.

Job life: `QUEUED → RUNNING → COMPLETED`; a failed try goes `RUNNING → RETRYING` (claimable after its delay), and when tries run out `RUNNING → DEAD`. `CANCELLED` can be reached from any unfinished state. DEAD, COMPLETED and CANCELLED are final; "requeue" creates a new job and keeps the old one as history.

## 3. Failure handling

| Situation | What happens |
|---|---|
| Worker process killed (`kill -9`, power loss) | Its jobs stay RUNNING until the lease (default 30 s) expires, then the next sweep, which every running worker performs, requeues them. Its worker row turns CRASHED after 15 s without a heartbeat (information only: the lease decides ownership). Proven with a real process in `apps/worker/test/flow-process.test.ts`. |
| Database unreachable | Claiming backs off (doubling, up to 5 s) and `health().db` shows `degraded`; the worker keeps trying and recovers by itself. At startup it waits for the database for about a minute. Running jobs whose heartbeats fail lose their lease and are recovered by someone else. |
| Step too slow | The engine's per-node timeout (or the job kind's `timeoutMs`) aborts the handler's signal and counts a failed try. |
| External service failing | Retryable errors are retried with the policy's backoff; a permanent error is not retried. |
| Same job delivered twice | Only the lease holder's result is accepted; the engine and handlers see the same idempotency key. |
| Retries used up | Job DEAD, dead-letter row, the node is failed with a clear reason. |
| Worker too big | With `FLOW_MAX_RSS_MB` set, a worker above that memory stops claiming until it drops. |

## 4. Start and stop workers on macOS

You need the repo's dependencies installed (`npm install`) and `DATABASE_URL` in the repo's `.env` (see `.env.example`). Apply the database migrations first if you have not (`npm run db:deploy`).

Start one worker (Terminal, repo root):

```bash
npm run dev:flow-worker
```

You should see `flow worker ready`. Stop it with `Ctrl-C`: it finishes the steps it is running (up to 25 s), reports itself STOPPED and exits with code 0. Press `Ctrl-C` a second time to quit at once; any step still running is picked up by another worker when its lease expires.

More workers share the same queue: open a second Terminal tab and run the same command with a different name and more slots.

```bash
FLOW_WORKER_ID=worker-b FLOW_CONCURRENCY=8 npm run dev:flow-worker
```

Look at the queue and the workers (read only):

```bash
npm run flow:status
```

Stop a worker that is running in the background or another tab, gracefully:

```bash
pkill -TERM -f "src/flow-main.ts"
```

Settings (environment variables, all optional except `DATABASE_URL`):

| Variable | Default | Meaning |
|---|---|---|
| `FLOW_WORKER_ID` | host:pid:random | Name shown in status and stored on jobs. Keep it unique per running worker. |
| `FLOW_CONCURRENCY` | 4 | Jobs this process runs at once. |
| `FLOW_POLL_MS` | 250 | Wait between claims when the queue is empty. |
| `FLOW_LEASE_MS` | 30000 | How long a worker owns a job without a heartbeat. Shorter recovers sooner after a crash; keep it well above the heartbeat (a third of it) and any pause the process may have. |
| `FLOW_SWEEP_MS` | 5000 | How often recovery (requeue lost jobs, time out late executions, mark crashed workers) runs. |
| `FLOW_MAX_PARALLEL_PER_EXECUTION` | 4 | Parallel steps within one workflow run. |
| `FLOW_MAX_RSS_MB` | off | Memory ceiling that pauses claiming. |
| `FLOW_SHUTDOWN_MS` | 25000 | How long a graceful stop waits for running steps. |
| `FLOW_NODE_MODULES` | none | Comma-separated files that `export default (defs, impls) => void` to add node types. |

If a worker will not stop, find it and stop it by its process id:

```bash
pgrep -fl "src/flow-main.ts"
kill -TERM <pid>
```

Use `kill -9 <pid>` only to rehearse a crash; the work is recovered after the lease expires.

## 5. Inspecting the queue from code (no screens yet)

```ts
import { listJobs, listWorkers, queueOverview, cancelJob, requeueDeadJob } from "@exora/db";
await queueOverview(prisma, { orgId });           // counts, ready now, oldest wait, stuck, latency p50/p95, retry histogram
await listJobs(prisma, { view: "dead_letter", orgId });   // queued | scheduled | running | retrying | failed | dead_letter | cancelled | completed
await listWorkers(prisma);                        // health: healthy | draining | unresponsive | crashed | stopped
```

These take an `orgId` to scope the answer to one company; without it they cover the whole queue, which is for the platform operator only and must never sit behind a tenant-facing endpoint.

## 6. Limits

* Workers are not yet started by the API, and no HTTP endpoints expose the inspection functions. Nothing triggers workflows yet (no scheduler, event matcher or webhook receiver).
* `queueOverview.latencyMs` looks at the last 500 started jobs, not a time window.
* A worker pauses only for memory it can see (process RSS), not for CPU or the database's load.
* Crash detection marks the row; it does not itself requeue anything. Requeue happens through the lease, so recovery time is about one lease length plus one sweep.
* A clock far out of sync between the database and a worker does not matter: all lease times use the database's `now()`.
* The tests run on Postgres 16 on localhost. They show behaviour on one machine, not behaviour under network partitions or a managed database's failover.

## 7. Trigger service (Chunk 06)

`flow-main.ts` also starts the trigger service: it copies business events into the event store, starts subscribed workflows and fires due schedules, in one loop. Set `FLOW_TRIGGERS=off` to run only the job worker. Several workers may run at once. See [TRIGGERS.md](TRIGGERS.md).
