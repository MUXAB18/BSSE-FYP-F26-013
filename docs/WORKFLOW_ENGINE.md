# Workflow engine: graph model, node registry, planning, versions

Code: `packages/workflow` (pure; only `prisma-store.ts` touches the database, and it is imported separately as `@exora/workflow/prisma`). Decisions: ADR-022, ADR-023, ADR-024. This phase defines and validates workflows. It does not run them against real systems; the job runtime comes next.

## The model

A **workflow** is a graph of **nodes** joined by **connections**.

| Node category | Examples built in | Notes |
|---|---|---|
| trigger | `trigger.manual`, `trigger.event`, `trigger.schedule`, `trigger.webhook` | 1 to 4 per workflow, no duplicates, at least one enabled. A run starts at exactly one. |
| processing | `control.join`, `control.wait`, `quality.rejection_rate` | |
| conditional | `control.branch`, `control.loop` | Choose which output fires. |
| action | (registered by business modules) | Anything with an outside effect. |
| approval | `approval.human` | Pauses until a person decides. No auto-approve. |
| terminal | `control.end` | At least one. Nothing may follow it. |

A node has: `id` (lower snake case, used in expressions), `type`, `name` (display), `version` (of its type), `enabled`, `config`, `inputs` (field → expression), `position` (canvas only). Its **input and output schemas come from its type's definition** (an output may depend on `config`), so a stored workflow cannot disagree with the registry about its shape.

A connection has: `from`, `fromHandle` (source output, default `default`), `to`, `toHandle` (target input, default `in`), optional `condition` (an expression; the connection only fires when true). `on_error` is a handle every non-engine node has: it fires when the node fails for good.

A disabled node never runs and passes nothing on, so what depends only on it is skipped. Anything that reads a disabled node's output is a validation error.

## Registering a node type

A node type is two things, registered separately so the engine and the editor never load business code:

1. **Definition** (`NodeDefinition`): type id, version, name, category, description, `input` and `output` schemas, `config` (zod), optional `validate`, handles, timeout, retry policy, permission, side-effect class.
2. **Implementation** (`NodeImplementation`): `{ type, version, execute(ctx, input, config) }`. It returns `{ output, port? }` or throws `RetryableError`, `PermanentError` or `AmbiguousError`.

The worked example is `packages/workflow/src/nodes/rejection-rate.ts` (`quality.rejection_rate`): definition, implementation and a one-call `registerQualityNodes(defs, impls)`. Steps for a new node:

1. Write the definition. Use `t.object({ field: t.req(t.number()) })` for schemas. An external side effect with retries must say what an ambiguous failure does (`onAmbiguous`).
2. Write the implementation. Use `ctx.idempotencyKey` for providers that honour it, honour `ctx.shadow` (no real effects in a rehearsal), watch `ctx.signal`.
3. Register both from the module that owns the logic. Neither the engine nor the validator changes.
4. At worker start-up call `checkImplementations(defs, impls)`. It lists definitions with no handler, handlers at the wrong version, handlers with no definition, and handlers wrongly given to engine nodes. Refuse to start if it returns anything.
5. Test it like `src/example-node.test.ts`: definition shape, handler results, permanent errors, and one run through the engine.

Business events a trigger can use are registered in `EventCatalog` (`platformEvents()` lists those the platform emits today), so `trigger.reportId` is checked before anything runs.

## What validation checks (`validateGraph`, never throws)

Missing, duplicate or unknown nodes; bad or unsupported connections (unknown handle, into a trigger, from a terminal, a condition on a node that already chooses); invalid config (zod messages) and the type's own `validate`; node version too old or too new; missing, duplicate, too many or all-disabled triggers; unreachable nodes; no terminal; several arrows into a node without a Join; cycles; required inputs missing, unknown inputs, **type mismatches** between an expression and the field it feeds; reading a node that is not upstream, does not exist or is disabled; connections or permissions that the publisher does not have in this company.

**Loops are explicit.** The only way to go round again is a `control.loop` (Repeat) node with `maxIterations` (1 to 50, at most 3 per workflow). Only its `again` connection may point back, it must point at an earlier node that is a Join set to `any`, and `done` must be connected. Any other cycle is an error. The planner records loops; the interpreter refuses to run a plan that contains one until the runtime adds iteration state, so a loop can never run half-built.

## Planning (`compilePlan`)

Validates, then produces a `Plan`: entry triggers, a dependency order, `layers` (nodes in one layer never depend on each other and may run in parallel), terminals, `branches` (which nodes belong only to which output of a conditional node), `fanOuts`, `loops`, each node's resolved schemas, timeout, retry and permission, and a hash. The hash covers behaviour only: renaming a node or moving it on the canvas does not change it. Helpers: `dependenciesOf`, `runnableNodes`. The interpreter (`begin`, `advance`, `resolveInputs`) is a pure state machine with idempotent events.

## Expressions

No `eval`, no code. Reads `trigger` (the payload of the trigger that fired) and `nodes.<id>.output`. Operators: `|| && == != < <= > >= in + - * / % !`. Functions: strings (`len lower upper trim contains startsWith endsWith replace substring split join string`), numbers (`number min max abs floor ceil round`), dates (`now date addDays addHours diffDays diffHours before after`, ISO-8601 UTC text), and `coalesce exists`. `now()` is fixed per execution by the runtime. Limits: 500 characters, 200 nodes, 2000 steps, blocked property names. `inferType` checks an expression against the data shape at design time.

## Versions (`WorkflowVersioning`)

`saveDraft` (a draft may be unfinished; issues are returned, not thrown) → `publish` (validate, compile, freeze, make active) → `startDraft` (a new draft, copied from the active version) → `publish`. Published versions are frozen by the application and by database triggers (ADR-023). `history`, `compare` (cosmetic vs behaviour changes) and `pin` (the exact version an execution started on, which never changes) complete it. Publishing a draft that changes no behaviour is refused.

## Tenant isolation

Every store call is scoped to one company (`store.forOrg(orgId)`). An id from another company is "not found", for reads and writes alike. The Postgres store runs each call in a transaction that sets `app.org_id` (row-level security, ADR-021) and also names `orgId` in every query. The same contract tests run against the in-memory and the Postgres store. The Postgres tests need `TEST_DATABASE_URL` (see TESTING.md).

---

# Execution engine (Chunk 04)

Code: `packages/workflow/src/runtime/` (import as `@exora/workflow/runtime`). Decision: ADR-025. It runs published versions from the database and keeps every result there. It contains no business logic: business effects live in node handlers registered by the modules that own them.

## How an execution runs

```
start()  ─►  workflow_executions + one node_executions row per node + first jobs   (one transaction)
worker   ─►  claimJobs (SKIP LOCKED, lease)  ─►  runJob:
               prepare  [lock execution]  check lease, definition, config, inputs, permission, limits; mark RUNNING
               execute  [no lock]         handler runs with a timeout, a heartbeat and a cancel signal
               finish   [lock execution]  check lease again; validate output; persist; update dependants; queue next jobs
sweep()  ─►  requeue lost jobs, give up on poisoned ones, re-create lost jobs, expire approvals, time out late executions
```

* **State lives in Postgres.** `workflow_executions.state` holds the interpreter's state (which nodes are ready, running, done, and which connections fired). The same transaction updates `node_executions`, so they cannot disagree (the tests assert it after every scenario). Nothing is kept only in a worker's memory.
* **One writer at a time per execution.** Every change first takes `SELECT … FOR UPDATE` on the execution row. Lock order is always execution, then job, so workers do not deadlock. Handlers run *outside* any transaction.
* **Control nodes run inside the transaction** (Branch, Join, End, Approval request, Wait scheduling). Only handler nodes go through the queue.
* **The plan is the version's frozen plan.** An execution is pinned to the version it started on (a database trigger forbids changing it); publishing a new version never affects a running execution.
* **Fixed time.** `now()` in expressions is the execution's start time, stored in the row, so a retry or a replay sees the same value.

### Node steps and where each happens

| Step | Where | On failure |
|---|---|---|
| Load definition (and version compatibility) | prepare | node fails, `permanent` |
| Validate configuration | prepare | node fails, `permanent` |
| Resolve input bindings, check them against the input schema | prepare | node fails, `permanent` |
| Check permission (the publisher's role, from memberships) | prepare | node fails, `permanent`, handler never runs |
| Check limits (per-execution parallelism, total attempts, deadline) | prepare | parallel limit: job handed back untouched; others fail |
| Mark RUNNING, record redacted input, open a job attempt | prepare | |
| Run the handler | execute | see retry rules |
| Validate output (type and output handle) | finish | node fails, `permanent` |
| Persist output, apply to the interpreter, queue what became ready | finish | |
| Log | every transaction | |

### Status mapping

The interpreter's states map onto the existing database statuses (and the transition trigger checks every step): ready → `QUEUED`, running → `RUNNING` (or `RETRYING` while waiting for a retry), waiting → `WAITING_APPROVAL`, succeeded → `COMPLETED`, failed → `FAILED` (or `TIMED_OUT`), and **skipped or cancelled → `CANCELLED`** (a skipped node has `error_kind = 'skipped'`; there is no separate skipped status). The execution is `WAITING_APPROVAL` only while it has a waiting node and nothing else able to run.

### Failure and retry

* `PermanentError`: no retry. The node fails; an `on_error` connection handles it, otherwise the execution fails and unstarted nodes are cancelled.
* `RetryableError`, an unexpected exception or a timeout: retried while attempts remain (`definition.retry.maxAttempts` counts the first try), with fixed or exponential backoff capped at `maxMs`. Each retry is a `retry.scheduled` log with the delay. When attempts run out the node fails and the job is **dead-lettered** (`dead_letter_jobs`, reason `attempts_exhausted`).
* `AmbiguousError`, and a timeout or a worker crash on a node whose definition says `external` or `write` with `onAmbiguous: "hold"` (the default): the node is **not repeated**. It fails as `ambiguous` and is dead-lettered for a person to check. Nodes with no side effect are simply run again.
* A job that used all its attempts on dead workers (`maxAttempts` is the retry policy plus 2 spare attempts for lost leases) is failed as `ambiguous` by `sweep`.

### Handler context

`NodeContext` gives a handler: execution, workflow, version, tenant, correlation id, trigger kind/node/payload, a frozen copy of earlier outputs, the current node and attempt, `shadow`, the fixed `now`, an `AbortSignal`, an idempotency key (same on every retry), `permissions` (who it runs as, and `has()`), and `log()`. There is no database handle, no client and no other object.

### Reading results

`getExecution(orgId, id)` returns the execution, every node in plan order (status, attempt, redacted input, output, error and error kind, times), the whole log timeline, approvals with decisions, jobs with each attempt's outcome, and dead letters. `listExecutions`, `listDeadLetters` and `resolveDeadLetter` complete the read side.

### Logged events

`execution.started`, `node.started`, `node.completed`, `branch.selected`, `node.skipped`, `approval.requested`, `approval.expired`, `retry.scheduled`, `node.failed`, `node.recovered`, `node.ambiguous`, `node.result_discarded`, `handler.<level>` (what a handler logged), `execution.completed`, `execution.failed`, `execution.cancelled`, `execution.timed_out`. Logs are append-only; every `data` object passes through the redactor.

## Guarantees

1. **Durable.** A worker or the whole process can die at any point; the database holds everything needed to continue (tested by killing a worker after prepare and after the handler, and by finishing an execution on a different engine instance).
2. **No duplicate executions.** The same `(workflow, idempotency key)` is one execution, also when starts race (database unique key).
3. **No duplicate node runs from competing workers.** A job goes to one worker (`SKIP LOCKED`); its result is accepted only from the holder of the current lease (fencing token, checked inside the locked transaction). A stale worker's result is dropped and logged as `node.result_discarded`.
4. **Irreversible effects are not repeated after a crash** (hold for a person), unless the definition says `onAmbiguous: "retry"`.
5. **Safe transitions.** Every status change goes through the database transition triggers. Finished executions ignore late events. The interpreter is idempotent per event.
6. **Deterministic readiness.** Dependencies resolve from the plan; ready nodes run in a stable order.
7. **Bounded parallelism per execution** (`maxParallel`, default 4), bounded attempts, timeouts on every node and on the whole execution (default 7 days).
8. **Cancellation** stops queued work at once, tells a running handler to stop (heartbeat, at most one heartbeat interval later) and discards whatever it returns.
9. **Version pinning.** Executions finish on the version they started on.
10. **Tenant isolation.** Every query names `org_id`, every transaction sets the row-level-security variable, and cross-company reads, cancels, approvals and starts are refused (tested).
11. **Secrets are redacted** in logs, node inputs and the stored trigger payload.

## Limitations (read before relying on it)

* **At-least-once for side-effect-free nodes, at-most-once-or-held for effectful ones.** There is no exactly-once. A handler that writes outside the database must use `ctx.idempotencyKey` with a provider that honours it.
* **Handlers are not cancelled forcibly.** The engine stops waiting and discards the result, but JavaScript cannot kill a running function. A handler must watch `ctx.signal`. Until it does, it may keep using a worker slot.
* **Repeat (loop) nodes do not run.** They validate and plan, and `start` refuses them with `unsupported`.
* **Redaction is pattern based.** It masks sensitive-looking keys, bindings that read from sensitive-looking paths, and token-shaped text. A secret placed in an innocently named field by a handler can still be stored. Triggers and handlers must not carry secrets. The raw trigger payload and node outputs are kept in `state` because later nodes need them.
* **`sweep` visits companies one by one** (row-level security needs the company set). Fine for hundreds of companies; a very large installation would want a privileged role or an index of due work.
* **Per-execution parallelism limit is enforced at claim time.** An over-limit job is handed back and retried after 25 ms, which wastes a claim under heavy fan-out. There is no global concurrency cap beyond the worker's own `concurrency`.
* **The approval timeout `escalate` only takes the `timeout` connection if one exists**, otherwise it rejects; there is no automatic re-assignment.
* **No scheduler, event matcher or webhook receiver here.** Something must call `start()` (those arrive in the next chunks). The worker loop is not yet wired into `apps/worker`.
* **Wait nodes are job timers**, accurate to the worker's polling interval, not to the millisecond.
* **Dead letters can be inspected and marked resolved, not re-run.** Re-running means starting a new execution.
* **Execution rows are kept 90 days** (`expires_at`); no retention job exists yet.

## Queue and workers (Chunk 05)

The engine's steps now run on a durable queue with a registered, health-checked worker process. Guarantees, failure table, macOS start/stop commands and settings are in [WORKERS.md](WORKERS.md); the decision is ADR-027. The worker loop `WorkflowWorker` from Chunk 04 is kept for tests; the program uses `WorkerRuntime`.
