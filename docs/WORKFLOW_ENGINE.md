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
