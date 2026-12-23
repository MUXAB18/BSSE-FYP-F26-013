# Testing Strategy: Exora

> What we test, with which tools, and what must pass before merging.
> Related: [PHASES.md](PHASES.md) · [SECURITY.md §6](SECURITY.md#6-security-testing-plan) · [AI_REPORTING.md §8](AI_REPORTING.md#8-evaluation-for-the-defence) · [DELIVERY_PROMISE_ENGINE.md §8](DELIVERY_PROMISE_ENGINE.md#8-tests-to-write-first-tdd-friendly)

---

## 1. Test pyramid

| Level | Scope | Tools | Where |
|---|---|---|---|
| Unit | Pure domain logic: DPE, hash chain, state machines, payment rules, permission map, LLM validators, zod schemas | **Vitest** | `packages/*/src/**/*.test.ts` |
| Integration | API modules against real Postgres + Redis: tenant isolation, sync idempotency, outbox → job flow, Prisma migrations apply cleanly | Vitest + **Testcontainers** (or the docker-compose services in CI). Each run applies migrations with `prisma migrate deploy` to a fresh database. | `apps/api/test/**` |
| Contract | API responses match the OpenAPI/zod schemas used by web and mobile | Schema tests generated from `packages/shared` | `apps/api/test/contract` |
| Web E2E | Critical exporter and buyer journeys | **Playwright** | `apps/web/e2e/**` |
| Mobile | Component and logic tests | **jest-expo** + React Native Testing Library | `apps/mobile/src/**/*.test.tsx` |
| Mobile E2E | Scan → update → offline → sync | Manual test script on a real Android phone in **Expo Go** (with airplane mode). Maestro flows are optional if they work with the Expo Go setup. | `apps/mobile/e2e/**` |
| AI eval | Report and extraction quality | Golden-set runner (script) | `packages/ai/eval/**` |
| Load | NFR-2/3 | **k6** | `infra/load/**` |
| Security | ZAP baseline, leak tests | OWASP ZAP, custom tests | CI (nightly) |
| Usability | Worker app SUS, task time | In-person sessions (Urdu) | `docs/research/` |

## 2. Must-have test suites (non-negotiable)

1. **Tenant isolation:** for each list and detail endpoint, org A cannot read or write org B's data.
2. **Buyer leak test:** a seeded vendor with a unique marker name (`ZZ_SECRET_VENDOR`) must never appear in any `/buyer/*`, `/public/*` response, report fact pack or rendered report.
3. **Sync idempotency:** sending the same `/sync/push` batch 3 times (and in random order) gives the same totals.
4. **State machines:** every allowed and disallowed transition of order and lot-stage.
5. **Quantity invariants:** `qty_done + qty_rejected ≤ qty_in` holds under concurrent updates.
6. **Hash chain:** a valid chain verifies. Changing, removing or reordering any event fails at the right seq.
7. **LLM validators:** adversarial outputs (invented numbers, vendor name, positive tone when at risk) are rejected.
8. **DPE:** the scenarios in [DELIVERY_PROMISE_ENGINE.md §8](DELIVERY_PROMISE_ENGINE.md#8-tests-to-write-first-tdd-friendly).
9. **RBAC:** a table-driven test from the matrix in [SECURITY.md §3](SECURITY.md#3-rbac-matrix).
10. **Migrations:** `prisma migrate deploy` on an empty DB followed by the seed succeeds, and `prisma migrate diff` shows no drift between `schema.prisma` and `migrations/`.

## 3. Fakes and test data

- Every external provider (LLM, email, WhatsApp, SMS, verification, storage) has a **fake** implementation selected by `PROVIDERS=fake`. Tests never hit real services.
- The LLM fake returns recorded responses keyed on the prompt hash, so tests are deterministic.
- The seed and **simulator** (F-ADM-04) generate realistic factories: configurable vendor speeds, rejects, issues and Eid closures.
- Fixed clock (`TEST_NOW`) and seeded RNG for the DPE.

## 4. CI gates (on every PR)

- `lint` + `typecheck` for all workspaces (mobile: `npx expo lint` and `npx tsc --noEmit`)
- `prisma validate` + migration drift check
- unit + integration tests green
- coverage ≥ 70% lines on `packages/domain` and `packages/ai` validators
- build web, API and worker
- Playwright smoke (login → create order → split lots) against the preview

## 5. Definition of Done (per feature)

- [ ] Acceptance criteria in [FEATURES.md](FEATURES.md) met
- [ ] Unit tests for logic, integration test for the endpoint
- [ ] Prisma migration included if the schema changed
- [ ] Permissions added to the matrix and tested
- [ ] Urdu + English strings (worker app)
- [ ] Mobile features checked in Expo Go on a real Android phone
- [ ] Docs updated (feature status, API, data model)
- [ ] Demo-able on staging

## 6. End-to-end, failure and performance tests (Chunk 18)

* `apps/api/test/e2e-scenarios.test.ts`: five business scenarios through the real API app, `ExecutionEngine`, trigger dispatch, approvals and Postgres. A scripted model stands in for the language model and the fake provider for delivery. Where a scenario stops short of the brief (no order service, no stage event), the test asserts the boundary instead of faking the step.
* `apps/api/test/e2e-failures.test.ts`: database outage, duplicate events and starts, invalid workflows, unreachable and refused models, expired approvals, failed deliveries, tenant violations. The deeper per-component failure tests (worker kill -9, scheduler restart, timeouts) stay where they were; the matrix with file names is in [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) section 8.
* `apps/api/test/workflow-list.test.ts`: a full page of the workflow list under concurrent callers, newest-run correctness and tenant separation.
* `apps/api/scripts/perf.ts`: measures throughput, queue latency, API latency, history pagination and query plans on a throw-away local database. Numbers are only ever quoted with the machine and the method ([PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) section 7).
* `apps/api/scripts/node-catalog.ts` regenerates [NODE_CATALOG.md](NODE_CATALOG.md) from the live registry.
* Run API suites one at a time, `--no-file-parallelism`, on a local `*_test` database; never on Neon.
