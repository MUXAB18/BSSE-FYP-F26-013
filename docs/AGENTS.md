# Agents (Chunk 12, F-AUT-12)

Thirteen specialised AI agents and the small framework that runs them. Everything here is our own code: no external agent or orchestration framework, no hosted agent service. A model is the only outside thing an agent talks to, and it is optional.

Read this with `docs/CONNECTORS.md` (the read operations agents use as tools), `docs/APPROVALS.md` (where an agent's result goes when a person must see it) and `docs/AI_REPORTING.md` (the rule that a model never writes numbers).

## 1. What an agent is, and what it is not

An agent is a definition in code (`packages/workflow/src/agents/catalog.ts`) plus a company's choices about it (`agent_configs`). A run is: read the input, ask a model, run the read-only tools it asks for, check its answer against the agent's output schema, and either keep the answer or send it to a person.

- **Agents only read.** Their tools are the connector *read* operations and a clock. There is no tool that writes a record, sends a message, creates an invoice, starts a workflow or starts another agent. What an agent "wants" to change leaves as a structured result, and a person (or a later, separately approved feature) acts on it.
- **Agents act as a person.** A run records who started it. It may read only what that person's role could read, narrowed to the agent's own scope, and the permission is checked again before every tool call, so a role change takes effect mid-run.
- **Nothing here is needed for the rest of Exora.** With no model configured, orders, production, approvals, rules, workflows and reports all work. Agents say "no model is connected".

## 2. Model providers

`packages/workflow/src/agents/provider.ts` defines one interface (`ModelProvider`: `health()`, `chat()`, `capabilities`). Four implementations ship:

| id | what | notes |
|---|---|---|
| `local` | Ollama's HTTP API (`/api/chat`, `/api/tags`) | No cost, nothing leaves the machine. Native tool calls and a JSON schema for the answer. |
| `openai_compat` | Any OpenAI-compatible server (llama.cpp server, vLLM, LM Studio, a hosted API) | Key optional for a local server. Tool calls and `json_schema` responses. |
| `anthropic` | The Anthropic Messages API | Key required. Tool use; the answer's shape is checked by us, not by the API. |
| `scripted` | A model that follows a script | Tests only. Never registered from the environment. |

A provider that cannot call tools (`capabilities.tools = false`) still works: the runner switches to a prompted JSON protocol (`{"action":"tool"...}` / `{"action":"final"...}`). A provider that cannot constrain its answer gets the schema in the prompt and a repair round if the answer does not fit.

**Providers are chosen by whoever runs the server, never by a company.** They come only from environment variables (`.env.example`). A company can pick among the providers that are switched on, and a model name. It cannot set a URL or see a key, so a company cannot make the server call an address of its choosing.

| setting | meaning |
|---|---|
| `AI_ENABLED=off` | switch every model off |
| `AI_LOCAL=1`, `AI_LOCAL_URL` (default `http://127.0.0.1:11434`), `AI_LOCAL_MODEL` | a local Ollama |
| `AI_OPENAI_URL`, `AI_OPENAI_KEY`, `AI_OPENAI_MODEL` | an OpenAI-compatible server |
| `AI_ANTHROPIC_KEY`, `AI_ANTHROPIC_MODEL`, `AI_ANTHROPIC_URL` | Anthropic |
| `AI_DEFAULT_PROVIDER` | which provider an agent uses when its company chose none |

URLs must be http(s) and carry no username or password. An unknown default provider is a startup error, not a silent fallback. The API reports only whether a key exists (`hasKey`), never the key.

**Health.** The worker asks each provider whether it is up every `AI_HEALTH_MS` (30 s) and writes the answer to `ai_provider_status`. The API reads that table, so a web request never waits on a model server. A check older than two minutes counts as `unknown` (the worker may be stopped), not `up`.

**Failures** are named, not hidden: `unavailable` (connection refused, 5xx; retried once), `timeout`, `auth`, `rate_limited` (retried once), `model_missing`, `bad_response` (not JSON, wrong shape, over 4 MB), `aborted`. A server's error message is never copied whole: only a short piece of it (200 characters) is kept for a missing model or a refused request, with anything that looks like a key or token hidden.

## 3. An agent's definition

| field | what it fixes |
|---|---|
| `id`, `name`, `description`, `role` | identity. Roles: intake, monitoring, analysis, communication, compliance, documentation, reporting |
| `instructions` | the agent's job in plain words (validated: length, no "ignore previous instructions") |
| `model` | default temperature, timeout, output token cap (a company may lower them) |
| `tools` | the tools it may use, each with an optional `omit` list of fields removed from the result |
| `permissionScope` | what a person must hold to run it: any of `orders.read`, `vendors.read`, `payments.read`, `reports.read`. Nothing else is allowed, so no agent can ever hold a write permission |
| `input`, `output` | zod schemas (strict: unknown keys refused) |
| `limits` | max execution time, model calls, tool calls, input bytes, tool result bytes, output tokens, repair rounds. Each has a hard cap no definition may exceed |
| `handoff` | `always` (kind) or `never` (with the kind to use if the company switches approval on), and an optional `handoffWhen(result)` |
| `audience` | `internal` or `buyer_facing` |
| `numberExemptKeys` | output fields that may hold a number the model produced (a confidence), nothing else |
| `describe(result)` | the title and action shown on the approval |
| `sampleInput` | used by "test agent" |

`validateDefinition` is run when an agent is registered and refuses a definition that breaks any of this (a tool outside the scope, a write tool, a limit above its cap, a buyer-facing agent without the omit list, a sample input that fails its own schema). Registering an invalid agent throws at startup.

**Buyer-facing agents** (Buyer Communication, Documentation, Payment Reminder) cannot hold a vendor tool, must omit worker and vendor fields and internal notes from every tool they use, and always send their result to a person. See `docs/TRACEABILITY_PRIVACY.md`.

## 4. The thirteen agents

Each has its own instructions, tools, scope, schemas, limits and approval rule. They are not one agent with thirteen names.

| agent (`id`) | job | tools | needs | goes to a person |
|---|---|---|---|---|
| Order Processing (`order-processing`) | turns a received PO into an order draft with issues and duplicate check | buyer.get, order.list, order.get | orders.read | always (order creation) |
| Chat-to-Order (`chat-to-order`) | drafts an order from a buyer's chat (English, Urdu, mixed) and lists what is missing | buyer.get, order.list | orders.read | always (order creation) |
| Order Change Detection (`order-change-detection`) | compares a change request to the order, production and invoices | order.get, production.progress, invoice.list | orders.read, payments.read | always (order change), only when it found changes |
| Production Monitoring (`production-monitoring`) | finds stalled stages, rejections, bottlenecks | production.outstanding_work, production.progress, order.get | orders.read | when the company asks |
| Delivery Risk (`delivery-risk`) | risk level and reasons for one order | order.get, production.progress, production.outstanding_work | orders.read | when the company asks |
| Vendor Performance (`vendor-performance`) | reviews a vendor's jobs | vendor.get, vendor.assigned_jobs, production.outstanding_work | vendors.read, orders.read | when the company asks |
| Evidence Verification (`evidence-verification`) | checks submitted evidence against the lot's recorded state | qr.resolve_lot, production.progress, order.get | orders.read | always (evidence verification) |
| Buyer Communication (`buyer-communication`) | drafts a buyer update (buyer-facing) | order.get, production.progress, buyer.get, buyer.communication_preferences, report.list | orders.read, reports.read | always (AI buyer message) |
| Compliance Assistant (`compliance-assistant`) | checks an order against a checklist the user supplies | order.get, buyer.get | orders.read | when the company asks |
| Documentation (`documentation`) | prepares shipping and order documents (buyer-facing) | order.get, buyer.get, production.progress, invoice.list | orders.read, payments.read | always (generated report) |
| Shipment Monitoring (`shipment-monitoring`) | reads forwarder updates against the order | order.get, production.progress | orders.read | when the company asks |
| Payment Reminder (`payment-reminder`) | drafts reminders for overdue invoices (buyer-facing) | invoice.list/get, buyer.get, buyer.communication_preferences, order.get | payments.read, orders.read | always (AI buyer message), only when it drafted a reminder |
| Business Reporting (`business-reporting`) | summarises orders, production and payments for managers | order.list, production.outstanding_work, invoice.list, report.list | orders.read, payments.read, reports.read | when the company asks |

`time.now` is available to every agent. "When the company asks" means the company switched `requireApproval` on for that agent.

## 5. Tools

An agent reaches business data only through `AgentTool`s (`packages/workflow/src/agents/tools.ts`). Each is a connector read operation wrapped so that:

1. **Arguments are checked.** The model's arguments must match the operation's schema. Unknown keys are refused, so a model cannot add an `orgId`. The company always comes from the run, never from the model.
2. **Authorisation is checked.** The tool's permission must be in the agent's scope *and* held by the person the run is for, at the time of the call.
3. **The service is the existing one.** Tools call `BusinessPorts` (`apps/api/src/business/ports.ts`), the same code workflows use, which goes through the tenant-scoped client.
4. **The result is projected.** Only fields the operation declares in its output schema survive, and each agent's `omit` list is removed after that. A result that does not fit its schema is an error, not passed on.
5. **Size is bounded.** A result over `maxToolResultBytes` is cut and marked truncated.
6. **Every call is recorded** as a step (name, status, duration, a short summary), and each call has a timeout.
7. **Errors are explained to the model**, without internals, so it can recover or stop.

There is no tool for SQL, a shell, a URL, a file, a write, or another agent. A tool name the model invents is "not available to you"; asking for tools it is not allowed more than twice ends the run (`unauthorized_tool`).

## 6. How a run works

```
POST /v1/agents/:id/runs  ->  agent_runs row (queued)           (API: no model call)
worker: claim (row lock, SKIP LOCKED, lease)  ->  running
        resolve agent + company config  ->  AgentRunner  ->  steps written as they happen
        result  ->  [approval request]  ->  finish (status, result, usage)  ->  outbox event
```

**Limits** (all counted; any one ends the run with a named reason):

| limit | default | hard cap | ends with |
|---|---|---|---|
| execution time | 120 s | 300 s | `timeout` (status `timed_out`); a model call in flight is aborted |
| model calls | 10 | 20 | `model_call_limit` |
| tool calls | 12 | 40 | `tool_limit` |
| input / tool result / output tokens | 24 kB / 12 kB / 2048 | 64 kB / 32 kB / 8192 | `invalid_input` / truncated / the model's own stop |
| repair rounds | 1 | 2 | `invalid_output` |
| same call repeated | answered once from memory, third time stops | | `loop_detected` |
| refused tool requests | 2 | | `unauthorized_tool` |

A company may lower any limit for an agent, never raise it. There is no recursion: no tool starts an agent, so a run cannot start another.

**Error kinds** a run can end with: `invalid_input`, `permission_denied` (the person left, or can no longer see the data the agent needs), `no_model`, `provider_unavailable`, `provider_timeout`, `provider_auth`, `provider_error`, `invalid_output`, `ungrounded_output`, `tool_limit`, `model_call_limit`, `loop_detected`, `unauthorized_tool`, `timeout`, `cancelled`; and from the worker `agent_not_active` (paused or switched off while it waited), `worker_lost` (the worker died), `handoff_failed` (the result is stored but could not be sent for review), `unknown_agent`, `internal_error`.

**Numbers.** Rule 3 of `AGENTS.md`: the model never writes numbers. Every number in an answer must appear in the task input or in a tool result the model was given (thousands separators and leading zeros are normalised), except fields the agent lists in `numberExemptKeys`. An answer with an invented number gets one repair round and then fails with `ungrounded_output`; the message does not repeat the number. Known limit: a date the model reformats, or a number it spells out, will not match and fails closed.

**Approval handoff.** When the agent requires it (or the company switched approval on), and `handoffWhen` agrees, the worker asks the approval center for a decision about the run: `entityType: "agent_run"`, `source: "agent"`, `sourceRef: <run id>`, no requester, idempotency key `agent:<run id>`. The reviewer role is the kind's default (`docs/APPROVALS.md`). **Approving releases the result; it changes no record.** Nothing executes an agent's result automatically. A `test` run is never handed over and never raises an event.

**Cancel.** A waiting run is cancelled at once; a running one is flagged and the worker aborts it within about a second, including a model call in flight. The owner of a run may cancel it; `agents.manage` may cancel any.

**Claiming.** A run is claimed once under a row lock. A company has at most 3 runs in progress at once, and at most 5 open (waiting or running) runs per agent and 20 in all, so one company cannot take every worker. A worker that dies loses its claim after `AI_LEASE_MS` (60 s) and the run is marked `worker_lost`; since agents only read, running it again is the owner's choice. A worker that wakes up late cannot overwrite a run that was recovered.

**Audit.** Every change and run is in the audit log (`agent.config_updated`, `agent.activated`, `agent.paused`, `agent.deactivated`, `agent.run_requested`, `agent.test_requested`, `agent.run_finished`, `agent.test_finished`, `agent.run_cancel_requested`). The log records what changed, not the company's free-text notes. Each run's steps are in `agent_run_steps`, which the database refuses to update or delete.

**Event.** `agent.run_completed` (`runId, agentId, status, errorKind?, approvalId?`, ids and codes only) is raised for live runs so a workflow can react to it.

## 7. Managing agents (API)

Routes under `/v1/agents`. Permissions: `agents.read`, `agents.run`, `agents.manage`. Owner and manager hold all three; supervisor holds `agents.read` and `agents.run`. **Like the rest of automation, agents are administrator-only when the server has an administrator list** (`AUTOMATION_ADMINS`, ADR-035): all three are in `ADMIN_ONLY_PERMISSIONS`.

| route | permission | does |
|---|---|---|
| `GET /v1/agents` | read | the thirteen agents with status, model, tool count, whether a run could reach a model and why not, last run; plus the providers |
| `GET /v1/agents/:id` | read | one agent: instructions, tools (enabled, omitted fields, whether *you* may use each), limits (definition, effective, hard caps), input/output JSON Schema, sample input, the company's config |
| `PUT /v1/agents/:id/config` | manage | model assignment (`provider`, `model`, `temperature`, `maxOutputTokens`, `timeoutMs`), `limits` (lower only), `disabledTools`, `requireApproval`, `extraInstructions`. 422 with `errors`/`issues` when a value is not allowed. Bumps `version` |
| `POST /v1/agents/:id/activate` / `pause` / `deactivate` | manage | status. Activating needs a provider and model; pausing stops live runs and tests |
| `POST /v1/agents/:id/runs` | run | queue a live run. Body `{ input, idempotencyKey? }`. 409 if not active, 403 if your role cannot read what the agent reads, 429 when the queue is full |
| `POST /v1/agents/:id/test` | manage | queue a test run (works on an inactive agent; uses the sample input if none is given; never handed over) |
| `GET /v1/agents/runs`, `GET /v1/agents/runs/:runId` | read | history (yours; `agents.manage` sees all) and one run with every step |
| `POST /v1/agents/runs/:runId/cancel` | run | cancel |
| `GET /v1/agents/providers`, `GET /v1/agents/health` | read | the switched-on providers with their last health check; queue depth and 24-hour counts per agent |

## 8. Data

`agent_configs` (per company and agent: status, model choice, lower limits, disabled tools, approval switch, notes, version), `agent_runs` (queued/running/finished runs with input, result, usage, the effective settings used, approval id, lease), `agent_run_steps` (append-only execution record), `ai_provider_status` (worker-written, no company data, no row-level security). The first three have row-level security; the worker finds waiting runs across companies through a read-only policy that needs `app.system = 'agent-runs'`. Constraints: finished runs have a finish time, only a succeeded run has a result, mode and source are enumerated. The migration also lets `approval_requests.source` be `agent`.

## 9. Tests

`packages/workflow/src/agents/agents.test.ts` (44 tests, no database) covers the registry, definitions, providers over a fake `fetch`, and the runner. `apps/api/test/agents.test.ts` (38 tests, real Postgres) covers permissions, configuration, runs end to end against real company data, the approval handoff, the database, and the Ollama adapter over a real HTTP connection to a stand-in server (a good answer, an error, rubbish, nothing listening, a server that never answers).

| risk | where it is tested |
|---|---|
| provider failures (refused, timeout, 401, 404 model, 429, 5xx, bad JSON, oversized, abort) | workflow: "turns every kind of failure into a named error"; API: local model not running |
| invalid output, repair, ungrounded numbers | workflow runner tests; API: "never produces valid output", "a number the model invents" |
| unauthorised tools | not granted, permission withheld, revoked mid-run, smuggled `orgId`, injected instructions in data, shell/SQL/agent names; API: denied steps, nothing written |
| infinite loops | repeated call, model-call limit, tool-call limit, no agent-starting tool |
| timeouts | whole run, model call, slow tool; API: run marked `timed_out` |
| tool limits | definition cap, company's lower limit |
| local model unavailable | one retry then `provider_unavailable`; no model connected; health "down" then "unknown" |
| cancellation, claiming, recovery | before start, mid model call; four workers one run; per-company cap; dead worker |
| tenancy | other company's run is a 404; row-level security with the app role; worker policy is read-only |

## 10. Not built, and known limits

- **No real model was exercised.** Providers are tested against a fake HTTP layer and a scripted model. The Ollama, OpenAI-compatible and Anthropic request shapes follow their public APIs but have not been run against the real services. Small local models will follow the strict output schemas less reliably than large ones; the repair round and the limits are there for that, and a failing run is a normal, recorded outcome.
- **Shipment, evidence, compliance and document data do not exist as records yet.** Those agents work from the text a person supplies in the task input plus order and production reads. They are honest about it in their instructions; none of them can look up a shipment or a certificate.
- **Agents start from a workflow only through the one step below (§11).** A workflow cannot wait inside the step for the answer; it continues from the `agent.run_completed` event.
- **Screens are on the automation board (§11).** There is still no screen for the approval center itself, so an agent's result is decided from the run's page.
- **Results are not applied.** Approving an agent's result releases it; turning an order draft into an order is a separate action by a person.
- **Streaming, fine-tuning, embeddings, long-term memory, per-company providers** are not part of this. Token usage is recorded per run, not priced.
- The worker imports the API's service files (as it already does for approvals and rules), and one crash window exists: a worker that dies after creating the approval but before finishing the run leaves an approval for a run marked `worker_lost`. The reviewer can reject it.

## 11. On the automation board (`/automation`)

The agents are part of the automation console, in the sidebar under **Intelligence**. Everything below reads and writes through the `/v1/agents` API in §7; the screens add no rules of their own, and each one is checked again by the API on every call.

| Screen | Address | What it does |
|---|---|---|
| AI agents | `/automation/agents` | The thirteen agents with state, model, whether a run could reach a model right now, whether the result goes to a person, and the last run. Switch an agent on or pause it. A banner says plainly when no model is connected. |
| One agent | `/automation/agents/<id>` | Tabs: **Overview** (what it does, its full instructions, input and output formats), **Model & limits** (provider and model chosen from what the server offers, temperature, time and size limits that can only be lowered, "a person must see the result", a company note), **Tools** (each tool with the permission it needs and a switch to take it away), **Try it** (a JSON box filled with an example, a Test run that hands nothing to anyone, and a Run), **Runs**. |
| Agent runs | `/automation/agents/runs` | Every run, filtered by agent, state and run or test. |
| One run | `/automation/agents/runs/<id>` | Refreshes while the run is open. Who asked, how long it took, which model, calls and tokens; the result, or why it failed in plain words; every step; the input; a Cancel button. If the result went to the approval center, it is shown here with Approve and Reject for anyone who may decide it. |
| Models | `/automation/models` | Which models the server has connected and whether each answers (latency, models offered, last error), how many runs wait, and which model each agent uses. With none connected it shows the `.env` lines that connect one. Models are chosen by whoever runs the server; a company can only choose among them. |
| Overview | `/automation` | A panel with how many agents are on and the latest runs. |

The sidebar items need `agents.read`, like the API. Buttons that change things appear only with `agents.manage` (settings, switching on, tools, test runs) or `agents.run` (run, cancel).

**Workflow steps** (the builder lists them under SialTrace):

- **Run an AI agent** (`sialtrace.agent.request_run`, needs `agents.run`). Input `agentId` and `input` (an object; build it with a Map fields step). It queues a run for the person the workflow runs as and returns the run's id at once. The run is recorded with source `workflow`. A rehearsal queues nothing. The agent must be switched on, and the person must be allowed to use it, exactly as at the agent's page. A full queue is retried; an agent that is off, paused or given the wrong input fails the step with the reason.
- **Read an agent run** (`sialtrace.agent.get_run`, needs `agents.read`). Returns the status, the result when it succeeded, the failure reason when it did not, and the approval it was handed to. Only the person who started the run, or a manager, may read it.
- A workflow does not wait for the answer. It continues from the `agent.run_completed` event (trigger `Event`, topic `agent.run_completed`; fields `runId`, `agentId`, `status`, `errorKind`, `approvalId`), then reads the run. Two starting points ship as templates under category *agents*: **Ask the Delivery Risk agent about an order** and **When an agent finishes: ask a manager to look**.

