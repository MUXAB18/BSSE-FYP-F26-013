# Security and reliability report (Chunk 17, F-SEC-01)

Date: 2026-12-23. Scope: the Exora API, the flow worker, the workflow engine, the AI agent runner and the database. This report says what was
checked, what was found, what was changed, and what was **not** checked. It is not a penetration test, and nothing here was run against a real
AI model, a real mail or WhatsApp provider, or the production database.

## 1. How it was checked

| Method | What it covers |
|---|---|
| Read the code | `auth.guard.ts`, `problem.ts`, `security.ts`, `app.ts`, `audit.ts`, the agent runner, prompt builder, tools, redaction, webhooks, net guard, expressions |
| Route inventory (automated) | `apps/api/test/security.test.ts` walks every controller, reads the access rule written on every route, and fails if any route has none |
| Permission sweep (automated) | every invitable role is sent to every route whose permission it lacks (over 200 requests): all must answer 403 and each refusal must be audited |
| Tenant sweep (automated) | a member of company B names company A on every protected route (403, identical body to "no such company"); B holds A's exact workflow and execution ids and tries to read, change, start, cancel and list them (404, no leak) |
| Prompt-injection and misuse tests | `packages/workflow/src/agents/security.test.ts`: a scripted model that obeys the attacker |
| Safety nets | `packages/workflow/src/security.test.ts`: redaction, expression sandbox, SSRF address rules |
| Reliability | `evaluate()` health rules (pure, 10 tests), the live `/v1/ops/health` endpoint, and the existing worker recovery tests |

## 2. Findings and what was done

Severity is my judgement of impact if the weakness were exploited in the product as built.

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High | **No limit on request rate for most routes.** Only sign-in, webhooks, mailboxes and automations had one. One caller could hammer any other route. | Fixed. Every route is limited per caller (`hardening.ts`); 429 with `Retry-After`; health is exempt. |
| 2 | High | **The audit trail could hold secrets.** `audit()` stored whatever `meta` it was given. | Fixed. `meta` goes through the same redaction as execution logs. |
| 3 | High | **Prompt injection could close the data block.** Input and tool results were embedded as JSON inside `<task_input>`; a document containing `</task_input>` could end the block and write text that looks like instructions. | Fixed. `<`, `>`, `&` and the line separators are escaped (`\u003c`…) in everything a model reads, so a tag cannot be formed. Value is unchanged after parsing. |
| 4 | Medium | **Credentials written in plain text were not redacted.** `redact()` caught `?token=…`, bearer tokens, JWTs and key-like strings, but not `password: x`, `token=abc123` or `api_key = …` inside a message. Found by the new audit test. | Fixed in `redact.ts`; label kept, value masked. |
| 5 | Medium | **A model could repeat a credential** it had been given or invented. | Fixed. An answer that contains a credential shape is discarded (`unsafe_output`), not repaired and not shown. |
| 6 | Medium | **Refused attempts left no trace.** A member probing routes they may not use was invisible. | Fixed. A real member's 403 writes `access.denied` with outcome `denied`. Callers who are not members are not written (it would let anyone fill the log). |
| 7 | Medium | **No security headers** and no way to follow one request through logs and audit rows. | Fixed. `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, a restrictive CSP, `Cross-Origin-Resource-Policy`, and an `X-Correlation-Id` (sanitised if sent by the caller, otherwise generated) that is also stored on each audit row. |
| 8 | Medium | **Report approval, rejection and delivery retry were not audited.** | Fixed. `report.approved`, `report.rejected`, `delivery.retried`. |
| 9 | Low | `audit_log` had no outcome or correlation id. | Fixed (migration `20261223190000_security_governance`). The table was already append-only (trigger `audit_log_immutable`), and the new test confirms update and delete are refused. |
| 10 | Medium | **No health view** for the engine: workers, queue, scheduler, events, failure rate, database, AI provider, integrations, dead letters. | Added `GET /v1/ops/health` (needs `operations.read`), public `GET /v1/health/ready`, and a worker timer that logs `ALERT …` lines. |

No critical finding was open at the end. Findings 1 to 3 were the high-severity ones and are fixed and tested.

### Already in place (checked, not changed)

* **Deny by default.** A route with no `@Public`, `@UserOnly` or `@Requires` answers 403; the new test fails if one exists. The list of public routes is pinned in the test.
* **Authentication.** HS256 tokens with issuer and audience, `alg: none` and tampered tokens refused (tested), revoked sessions refused, argon2id password hashes, a dummy hash so an unknown address takes the same time, same message for unknown address and wrong password (tested).
* **Tenant isolation.** The company always comes from the membership, never from the body or query (tested); every tenant model goes through `tenantClient`; row-level security is on the newer tables.
* **Webhooks.** HMAC-SHA256 signature with constant-time compare, timestamp window and replay protection, size checked before signature, per-webhook rate limit shared across processes, secret rotation with grace period, call log never holds body, signature or secret (existing `webhooks.test.ts`, 20 tests).
* **SSRF.** Outbound HTTP refuses private, loopback, link-local, metadata and mapped addresses, checks every redirect and the resolved address (existing tests plus the address table added here).
* **Safe expressions.** No `eval`, no `Function`, no `__proto__`, `constructor` or `prototype`, bounded size and work; bare names such as `process` or `globalThis` are empty, never host objects (tested).
* **Credentials.** Linked-account secrets are AES-256-GCM encrypted with `ENCRYPTION_KEY`; no answer contains them (tested for the common routes).
* **Uploads.** Email attachments: at most 5, 3 MB each, type allow-list, and the file's first bytes must match the type it claims.
* **Errors.** RFC 7807 problem documents; unknown errors are logged server-side and answered with a generic 500; the new test checks 4xx bodies for stack, SQL and path text.
* **Agents.** Tools are an allow-list of read operations; no tool starts another agent, so no recursion; calls, model calls, time, output size and repeated calls are counted and end the run with a named reason; permissions are checked again at each tool call; tool output is projected to an allow-list and fields can be omitted per agent; output must match a strict schema and every number must appear in the input or a tool result.

## 3. Reliability monitoring

`GET /v1/ops/health` returns nine checks, each with a level (`ok`, `warning`, `critical`, `unknown`), a number, its unit and a sentence:

| Check | Measured from | Warning | Critical |
|---|---|---|---|
| Database | `SELECT 1` round trip | 250 ms | no answer, or 1.5 s |
| Workers | heartbeats in the last 60 s | none | no worker alive |
| Job queue | oldest job waiting; running jobs whose lease expired | 2 min, or any expired lease | 10 min |
| Scheduler | schedules whose next fire time passed more than a minute ago | 2 min late | 10 min late |
| Event processing | oldest event not yet processed; events failed in the last hour | 2 min, or any failed | 10 min |
| Execution failures | failed and timed-out share of finished runs (last hour if at least 5 runs, else 24 h) | 10% | 30% |
| AI provider | `ai_provider_status` | one of several down, or a stale check | all down |
| Integrations | linked accounts that need attention or expired | any | none |
| Dead letters | jobs that gave up and are unresolved | any | 10 or more, or older than a day |

A measurement that cannot be taken is `unknown`, never `ok`. The worker's `health watch` timer (every 60 s) runs the same rules for every company and logs `ALERT <check> <level>` when a check turns bad or changes level, and `ALERT cleared` when it recovers. Thresholds are in `DEFAULT_THRESHOLDS` (`apps/api/src/health.service.ts`).

Worker recovery was already covered by the runtime tests (expired leases recovered, a crashed worker detected, a stale worker cannot overwrite a result, a database outage survived, drain on shutdown, jobs that keep crashing workers given up). They were re-run and pass.

## 4. Results

Run on 2026-12-23 against a local PostgreSQL 16 test database, suites one at a time:

| Suite | Result |
|---|---|
| API (`apps/api`, 24 files) | 494 passed, 0 failed. 30 are the new `security.test.ts` |
| Workflow (`packages/workflow`) | 706 passed. New: 38 in `src/security.test.ts`, 15 in `src/agents/security.test.ts` |
| Shared / Domain / Db | 55 / 206 / 76 passed |
| Type checks (`tsc --noEmit`) | clean for workflow, api, worker, db |

Two tests failed on the first run and exposed real gaps (finding 4: credentials in running text were not redacted; and a test of mine that assumed the wrong method order). The first is fixed in code; the second was a test bug.

## 5. What was not done or not proven

* **The migration is applied to the scratch test database only.** `20261223190000_security_governance` adds `outcome` and `correlation_id` to `audit_log`. **Until it is applied to Neon, every audited action in an API started from this code fails**, because the insert names the new columns. Apply it (`npm run db:deploy`) before running this version against Neon. I did not touch Neon.
* The rate limiter is in memory, per API process. With several API processes each keeps its own count; move it to Redis or the database (as webhooks do) when that happens. It trusts `X-Forwarded-For` only when `TRUST_PROXY=1`.
* The test database user is a superuser, so row-level security policies are **not exercised** by the tests; tenant isolation is proven through the explicit `org_id` filters and the API sweeps, not through RLS.
* Not tested against a real language model: injection resistance of an actual model is unknown. What is proven is that the runner contains a model that does obey an attacker (it cannot call tools it was not given, cannot write numbers it was not given, cannot emit a credential, cannot break out of the data block).
* The permission sweep sends bodies the route will not read; it proves the 403 comes before any handler runs, not that each handler validates its input (that is covered by the per-feature tests).
* `access.denied` is written only for real members; probes by non-members are limited by the rate limiter but not logged per request.
* No dependency vulnerability scan, no penetration test, no load test, no review of the web app's (Next.js) own headers, cookies or CSP; the headers added here are for the API.
* Log shipping, paging and dashboards for the `ALERT` lines are not set up; they go to the worker's standard output.
* `ENCRYPTION_KEY` rotation without reconnecting accounts is still not built (listed in SECURITY.md).
