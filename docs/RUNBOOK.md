# Operational runbook (Chunk 18)

For whoever is on call. Each entry: what you see, what it means, what to do, and how to know it worked. Commands run from the repo root with the right `.env` (or the host's environment). Companion: [DEPLOYMENT.md](DEPLOYMENT.md), [WORKERS.md](WORKERS.md), [SECURITY_REPORT.md](SECURITY_REPORT.md).

Rule of thumb: **nothing here deletes data**. Prefer cancel, requeue, pause. Never edit `progress_events`, `trace_events`, `audit_log` or execution history by hand; they are append-only on purpose.

## 0. First five minutes

1. `GET /v1/health` (alive?) and `GET /v1/health/ready` (database?).
2. `npm run flow:status`: workers listed, health `healthy`, queue depth and oldest wait.
3. `GET /v1/ops/health` for the affected company, or search worker logs for `ALERT`.
4. Decide with the table below.

| Symptom | Go to |
|---|---|
| `/health/ready` is 503 | 1 Database |
| Queue is growing, no worker `healthy` | 2 Workers |
| Jobs stay RUNNING after a deploy or crash | 2 Workers (recovery) |
| Scheduled workflows did not run | 3 Scheduler |
| An external message did not go | 4 Deliveries |
| Dead letters > 0 | 5 Dead letters |
| Approvals pile up or expired | 6 Approvals |
| AI agent runs fail or stay queued | 7 AI agents |
| Same event ran twice / did not run | 8 Duplicates and missing events |
| A company reports it can see another's data | 9 Security incident |
| Dashboards look stale | 10 Analytics |

## 1. Database
* **Sees:** `/health/ready` 503; workers log `db degraded`; `ALERT database critical`.
* **Means:** Postgres is unreachable or slow. The API stays alive and answers errors with no detail. Workers back off (doubling to 5 s) and recover by themselves; running steps keep their lease only while heartbeats get through.
* **Do:** check the host's status page and connection limit; on Neon free, a sleeping database wakes on the first connect, retry once. Do not restart workers (they recover); restart only if `flow:status` still shows `unresponsive` ten minutes after the database is back.
* **Verified by:** `/health/ready` 200, `flow:status` workers `healthy`, queue draining.
* **Tested:** database unreachable → API readiness 503 without detail (`apps/api/test/e2e-failures.test.ts`); worker loop recovery (`packages/workflow/src/runtime/*recovery*`).

## 2. Workers
* **Sees:** `flow:status` shows no healthy worker, `queue` age rising, `ALERT workers`/`ALERT queue`.
* **Do:** start one (`npm run flow --workspace=@exora/worker`, with a unique `FLOW_WORKER_ID`). The queue is in the database, so nothing was lost. Jobs of a dead worker return after the lease (default 30 s) plus one sweep (5 s).
* **Stop a worker gracefully:** `kill -TERM <pid>` (finishes running steps, up to 25 s, exits 0). `kill -9` only to rehearse a crash.
* **Never** run a worker inside the API process or a serverless function.
* **Tested:** kill -9 mid-step and a second process finishes it; two processes never run a job twice (`apps/worker/test/flow-process.test.ts`).

## 3. Scheduler
* **Sees:** a schedule's last run is older than expected; `ALERT scheduler`.
* **Means:** the flow worker was down or the schedule is paused. On restart the scheduler fires missed times according to the schedule's misfire policy (`SKIP`, `FIRE_ONCE` (the default) or `FIRE_ALL`, up to a cap) and never fires the same time twice (unique key per schedule and time).
* **Do:** make sure a flow worker runs with `FLOW_TRIGGERS` not `off`; `GET /v1/flow-schedules` lists schedules; `POST /v1/flow-schedules/:id/resume` resumes a paused one. Check the run history of the schedule for the missed times.
* **Tested:** restart, misfire, no double fire (`packages/workflow/src/triggers/*scheduler*`).

## 4. Deliveries (external notifications)
* **Sees:** a report delivery `failed`, `ALERT integrations`.
* **Do:** read the delivery's error (provider refused, no recipient, channel not connected). Fix the cause (reconnect the account, correct the contact). Then `POST /v1/deliveries/:id/retry` (needs the approve permission). It goes back to `queued` once; the retry is audited with who did it.
* **Do not** re-approve the report: that is a second business decision.
* **Remember:** WhatsApp and SMS use the fake provider today (DEPLOYMENT.md section 1).
* **Tested:** failed delivery retried once and audited (`e2e-failures.test.ts`).

## 5. Dead letters
* **Sees:** `ALERT dead_letters`; `GET /v1/queue/dead-letters` non-empty.
* **Means:** a step failed all its tries (`max_attempts`).
* **Do:** open the execution, read the node's error and the redacted input. To run the work again after the cause is fixed, **replay the execution** (`POST /v1/executions/:id/replay`, needs `workflows.run`; it starts a new execution from the same input). Then `POST /v1/queue/dead-letters/:id/resolve` with `{ "resolution": "why" }` marks the dead letter handled (it records who and why; it does **not** requeue the job).
* **Gap:** putting a single dead job back in the queue exists as a library function (`requeueDeadJob` in `packages/db`) but has no HTTP route yet.
* **Verified by:** dead-letter count back to 0 and the replayed execution ending.

## 6. Approvals
* **Sees:** approvals aging; an execution stuck `WAITING_APPROVAL`.
* **Means:** nobody decided. Each approval has a due time; on timeout the node's `onTimeout` setting decides (default reject). The expiry job runs every 30 s in the flow worker.
* **Do:** decide it (`/v1/approval-requests/:id/approve|reject`), escalate or reassign it. A late answer after expiry is refused; to continue, replay the execution.
* **Tested:** expiry, rejection, late decision refused (`approvals.test.ts`, `e2e-failures.test.ts`, `e2e-scenarios.test.ts`).

## 7. AI agents
* **Sees:** run `failed` with `provider_unavailable`/`provider_auth`, or `queued` forever, `ALERT ai`.
* **Means:** `queued` forever = no model is configured on the server (`AI_ENABLED` and a provider key/URL missing). `provider_auth` = the key was refused. `provider_unavailable` = the model host is down (the run retried once).
* **Do:** fix the server environment and restart the flow worker; re-run from the agent screen. Nothing was sent or created by a failed run; an agent never acts, it only proposes to an approver.
* **Not tested here:** no real model was called in Chunk 18; all agent behaviour was tested with scripted providers.

## 8. Duplicates and missing events
* **Duplicate:** every start carries an idempotency key; a repeated webhook delivery id or manual request id returns the first execution. If two runs really exist, compare `idempotency_key`; two different keys mean two different requests.
* **Missing:** the chain is business action → outbox row → event row → dispatch → execution. Check each: `outbox` (not ingested = the trigger service is down), `flow-events` (`GET /v1/flow-events`), the workflow's trigger filter, and that the workflow is ACTIVE and its trigger enabled.

## 9. Security incident (tenant leak suspected)
1. Treat as critical. Capture the `x-correlation-id` values and times.
2. Search `GET /v1/audit-logs` for `access.denied` and the route in question; every denied attempt is recorded with actor, route and correlation id.
3. All tenant queries pass through the tenant-scoped client (rule 1); a cross-company id answers 404. A confirmed leak is a code bug: stop the affected route (disable the permission or the deployment), then fix.
4. Rotate `JWT_SECRET` (signs everyone out) if tokens may be exposed. Rotating `ENCRYPTION_KEY` needs re-connecting accounts.
5. Record the incident in `docs/SECURITY_REPORT.md`.

## 10. Analytics
* Dashboards read the rollup table, refreshed every 15 minutes by the flow worker (last 3 days). To force it: `POST /v1/analytics/refresh` (needs `analytics.manage`). `GET /v1/analytics/status` shows the last refresh.
* A number that looks wrong: open the metric's definition in `docs/ANALYTICS.md`; estimated and derived figures are labelled in the screen.

## 11. Routine
| When | Task |
|---|---|
| Daily | Look at `ALERT` lines and the dead-letter count |
| Weekly | Check backup/branch list; check `workflow_executions` and `audit_log` size (no automatic pruning of executions yet) |
| Before a release | DEPLOYMENT.md section 9 |
| Quarterly | Restore drill (DEPLOYMENT.md section 7); rotate the secrets you can |
