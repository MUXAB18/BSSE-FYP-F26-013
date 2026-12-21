# Development Phases: Exora (one-year FYP)

> The order in which Exora is built. Each phase has a goal, its scope, its deliverables and an exit gate.
> Months are relative (Month 1 = project kickoff). Map them to the university calendar once the evaluation dates are announced.
> Feature IDs refer to [FEATURES.md](FEATURES.md). Update the **Status** line of each phase as you go.
> Related: [PRD.md](PRD.md) · [ARCHITECTURE.md](ARCHITECTURE.md) · [TESTING.md](TESTING.md)

---

## Overview

```mermaid
gantt
  title Exora FYP phases (relative months)
  dateFormat  YYYY-MM-DD
  axisFormat  M%m
  section Foundation
  P0 Research & requirements      :p0, 2027-01-01, 45d
  P1 Foundation & infra           :p1, after p0, 30d
  section Core (MVP)
  P2 Orders, lots & worker app    :p2, after p1, 60d
  P3 Automation, AI & DPE v1      :p3, after p2, 45d
  section Mid evaluation
  M  Mid-evaluation demo          :milestone, after p3, 0d
  section Completion
  P4 Buyer trust & payments       :p4, after p3, 45d
  P5 Intelligence & hardening     :p5, after p4, 45d
  P6 Pilot, evaluation & defence  :p6, after p5, 60d
```

| Phase | Months | Goal (one line) | University checkpoint |
|---|---|---|---|
| P0 | 1–1.5 | Understand the exporters and freeze the scope | Proposal / SRS |
| P1 | 2–2.5 | Walking skeleton running in the cloud | Design document (SDS) |
| P2 | 3–4.5 | Orders tracked end to end, from the worker's phone | — |
| P3 | 5–6 | Automation works: events → reports and ETA | **Mid evaluation** |
| P4 | 7–8 | Buyers can trust the system: verification, trace and payments | — |
| P5 | 9–10 | Make it smart and production-grade | Testing document |
| P6 | 11–12 | Prove it with real users and defend it | **Final defence** |

**Order rule:** phases are sequential, but each phase ships a **working, deployed increment**. Nothing waits for "integration at the end".

---

## P0: Research and requirements (Month 1 – mid Month 2)

**Goal:** Validate the problem with real Sialkot exporters and freeze the MVP scope.

**Build / do**
- 5–10 interviews (owners, merchandisers, supervisors, 1–2 vendors, and if possible 1–2 buyers or buying agents).
- Visit factories. Photograph the real stage flow for footballs plus one other category.
- Finish the competitor research: 19 competitors, feature matrix, "gap we fill" ([COMPETITORS.md](COMPETITORS.md)).
- Validate the default stage pipelines ([FEATURES.md §3.1](FEATURES.md#31-default-stage-pipelines-seed-data)) and the payment terms used in practice.
- Chamber of Commerce verification: the chamber has no API, so find out which documents prove membership, what a genuine certificate looks like, and who at SCCI can confirm a membership on request. Turn this into the admin checklist (F-VER-04).
- Low-fidelity wireframes of the worker app. Test them on paper with 2–3 workers.

**Deliverables**
- Proposal and SRS (built from [PRD.md](PRD.md) and [FEATURES.md](FEATURES.md))
- Interview notes (anonymised) and a persona update in [DESIGN.md](DESIGN.md)
- Completed [COMPETITORS.md](COMPETITORS.md)
- MoSCoW priorities frozen. Open questions in PRD §11 answered.
- At least one exporter has agreed to be the pilot partner (or a fallback simulator plan)

**Exit gate:** supervisor approves the SRS. MVP slice in FEATURES.md is frozen.

**Status:** todo

---

## P1: Foundation and infrastructure (mid Month 2 – mid Month 3)

> Automation engine, step 1 (December 2026): `packages/workflow` exists with the expression language, graph validation, plan compiler and the execution state machine, tested including seeded duplicate and replay simulation. No database tables, queue, worker or API yet (ADR-022).
> Automation engine, step 2 (December 2026): database foundation migrated (19 tables, RLS, state-machine triggers, job claiming in `packages/db/src/jobs.ts`; ADR-023). The engine loop, API and worker roles are not built yet.
> Automation engine, step 3 (December 2026): typed node registry, graph validation, planner, versioning with a Postgres store and tenant-isolation tests (`docs/WORKFLOW_ENGINE.md`, ADR-024). Still no job runtime and no visual editor.
> Automation engine, step 4 (December 2026): execution engine and worker loop on Postgres (`docs/WORKFLOW_ENGINE.md` → Execution engine, ADR-025). Retries, timeouts, cancellation, approvals, crash recovery and dead letters tested end to end. Not yet: loops, triggers/scheduler, API endpoints, wiring into `apps/worker`.
> Automation engine, step 5 (December 2026): durable job queue, worker registry and the runnable `flow` worker process; kill -9 recovery and restart persistence proven with real processes (`docs/WORKERS.md`, ADR-027). Parked for now: ADR-026 puts Activepieces on the live report automations.

**Goal:** A "walking skeleton": every app, the database, the queue and CI/CD running end to end in the cloud, with auth and tenancy in place.

**Build**
- Monorepo packages: `packages/shared`, `packages/db`, `packages/config`, `packages/api-client`.
- `apps/api` (NestJS) and `apps/worker` (BullMQ) skeletons, plus OpenAPI generation.
- `infra/docker-compose.yml`: Postgres, Redis, MinIO, Mailpit.
- `packages/db` with **Prisma ORM**: `schema.prisma` v1 (identity, tenancy, catalog), the first migration (`prisma migrate dev --name init`), the seed script, and `prisma migrate deploy` in CI.
- Auth: sign-up/login (F-TEN-01), invites (F-TEN-03), worker phone OTP + PIN (F-IAM-02), sessions (F-IAM-04), RBAC guards (F-IAM-01).
- Tenant-scoped DB client and tenant isolation tests.
- Outbox table plus relay plus one demo event handler.
- Web: app shell, login, org settings.
- Mobile (React Native + Expo, Expo Go): replace the starter screens with the Expo Router folder structure in [ARCHITECTURE.md §2.1](ARCHITECTURE.md#21-mobile-app-structure-appsmobile-react-native--expo-expo-go). Build login, PIN, an empty "My tasks" screen, and the i18n setup (Urdu/English, RTL). Confirm that every planned module (camera, SQLite, secure store, image manipulator) runs in Expo Go on a low-end Android phone.
- CI (lint, typecheck, test, build). Deploy staging (budget option in [ARCHITECTURE.md §9](ARCHITECTURE.md#9-deployment-and-cloud-infrastructure)).
- Design tokens and base components on web and mobile ([DESIGN.md](DESIGN.md)).

**Deliverables**
- Software Design Specification (SDS) built from [ARCHITECTURE.md](ARCHITECTURE.md), [DATA_MODEL.md](DATA_MODEL.md) and [API.md](API.md)
- Staging URL. Worker app opens in Expo Go (scan the QR from `npx expo start`) and talks to the staging API.
- First committed Prisma migration. A fresh database can be rebuilt with `prisma migrate deploy` + seed.
- ADR-001…011 accepted in [DECISIONS.md](DECISIONS.md)

**Exit gate:** a user signs up on web, invites a worker, and the worker logs in on the phone. A test event flows API → outbox → queue → worker log. CI is green.

**Status:** doing. Backend slice started December 2026: `packages/shared`, `packages/domain`, `packages/db` (tenancy, customers, reports, deliveries, outbox; two migrations), `apps/api` (reports, deliveries, channels), `apps/worker` (outbox relay, send-delivery job, fake providers, memory and BullMQ queues), `infra/docker-compose.yml`. Linked accounts and automations built in the API and worker (fake connectors; live adapters tested only against stand-ins; see docs/INTEGRATIONS.md). Auth done in the API (sign-up, login, rotating refresh tokens, sessions, invites, RBAC, audit log; not the web screens, Google sign-in, worker phone OTP and PIN, or emailed invites). Not started: `packages/config`, `packages/api-client`, OpenAPI, CI, staging, mobile and web shell work. Redis and BullMQ are written but not yet run against a real Redis. 21 Dec 2026 (branch `feat/F-ORD-domain-tables-rls`): orders, lines, stages, lots, lot stages and append-only progress events added to the database with row-level security (ADR-021). No API endpoints or web wiring for them yet.

---

## P2: Orders, lots and the worker app (mid Month 3 – mid Month 5)

**Goal:** Replace WhatsApp for tracking production. One order can be followed from creation to packing, including outside vendors, updated from workers' phones (even offline).

**Build**
- Product templates and pipelines (F-TPL-01..03).
- Orders: create, confirm, state machine, lines (F-ORD-01, 02).
- Lots/chunks, QR tags PDF (F-ORD-03, 04). Assignments to sections and vendors (F-ORD-05).
- Prisma migrations for orders, lots, lot-stages, progress events, vendors, files and the outbox.
- Progress events and running totals (F-ORD-06). Kanban/table views and timeline (F-ORD-07, 08).
- Vendor directory, vendor invite, dispatch/receive transfers (F-VEN-01..03).
- Worker app: My tasks, scan QR, update with qty + photo, **offline sync queue**, Urdu UI (F-WRK-01..05).
- File uploads with presigned URLs, EXIF strip, thumbnails.
- Owner dashboard v1 (F-DSH-01).
- Production **simulator** and seed data (F-ADM-04).

**Deliverables**
- Demo video: order → lots → QR → worker updates offline → syncs → dashboard updates
- Usability test of the worker app with ≥ 3 workers (task time, errors, SUS)
- Unit and integration tests for the state machines, sync idempotency and tenant isolation

**Exit gate:** a full demo order (5,000 footballs, 10 lots, one outsourced stage) runs end to end on staging using the simulator plus a real phone in airplane mode.

**Status:** todo

---

## P3: Automation, AI reports and DPE v1 (mid Month 5 – Month 6) → Mid evaluation

**Goal:** Show the "automated" part of the pitch. Production events automatically produce a buyer report and an updated delivery promise.

**Build**
- Reporting pipeline: triggers, fact packs, LLM gateway, validators, renderer (F-AI-01..03) ([AI_REPORTING.md](AI_REPORTING.md)).
- Approval inbox and report modes (F-AI-02). Email and portal delivery (F-AI-04).
- Notifications: in-app and email (F-NTF-01, 02).
- DPE v1: deterministic critical-path ETA, recompute on events, risk status (F-DPE-01..03) ([DELIVERY_PROMISE_ENGINE.md](DELIVERY_PROMISE_ENGINE.md)).
- Basic buyer portal: invite buyer, order view (F-BUY-01, 02).
- Admin console v1, verification queue and manual verification checklist (F-ADM-01, F-VER-01..04). Verification must exist before buyers are invited.

**Deliverables**
- **Mid-evaluation demo:** a worker completes a stage → the buyer gets an LLM report within 2 minutes → the ETA changes → an at-risk alert appears
- Report quality: golden set v1 with validator pass rate measured
- Mid-evaluation report and slides

**Exit gate:** MVP slice in [FEATURES.md](FEATURES.md#mvp-slice-mid-evaluation-target) is done. Mid evaluation passed.

**Status:** todo

---

## P4: Buyer trust, traceability and payments (Months 7–8)

**Goal:** Give buyers reasons to trust the exporter, and give owners control over money, without exposing the vendor network.

**Build**
- Trace hash chain and buyer projection (F-TRC-01, 02). Disclosure controls (F-TRC-03). "Verify trace" (F-TRC-04) ([TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md)).
- Vendor attestations shown pseudonymously (F-VEN-06).
- Payment terms, milestones, receipts, "produced vs paid" (F-PAY-01..04). Buyer sees milestones (F-PAY-06).
- Payment reminders (F-PAY-05) and delay explanation drafts (F-AI-06).
- WhatsApp channel (F-NTF-04, F-AI-04 WhatsApp). In-app assignment alerts in the worker app (F-WRK-08). Remote push (F-NTF-03) is not possible in Expo Go, so it is skipped.
- Buyer comments and share links (F-BUY-03, 05).

**Deliverables**
- Privacy test suite: buyer API never leaks vendor identity (automated)
- Tamper demo: modify one event in the DB → verification fails in the UI
- Payment scenario demo (TT 30/70 with balance due before shipment)

**Exit gate:** a buyer account can follow an order end to end, verify its trace, and see its payment status. No privacy tests fail.

**Status:** todo

---

## P5: Intelligence and production hardening (Months 9–10)

**Goal:** Make the predictions smarter and the platform production-grade.

**Build**
- DPE v2: learned stage statistics and Monte Carlo P50/P85 (F-DPE-04, 05). Backtest report (F-DPE-08).
- LLM order intake (F-ORD-11). Buyer digests (F-AI-05).
- Re-planning (F-ORD-09). Vendor performance (F-VEN-04). Bottleneck view (F-DSH-03). Real-time SSE (F-DSH-02).
- Supervisor mode and shared device (F-WRK-07, F-IAM-03). Issue reporting (F-WRK-06).
- Postgres RLS (second isolation layer). Audit log viewer (F-ADM-02). Usage metering (F-ADM-03).
- Observability: OpenTelemetry, dashboards, alerts. Load test (k6). Security review (OWASP ASVS L1 checklist).
- Optional: Terraform for the "industry reference" AWS architecture.

**Deliverables**
- Testing document: unit, integration and E2E coverage, plus load-test results against the NFRs in PRD §7
- DPE accuracy report (backtest on synthetic + pilot history)
- Security checklist completed ([SECURITY.md](SECURITY.md))

**Exit gate:** NFR targets met or deviations documented. Feature freeze for the Should items.

**Status:** todo

---

## P6: Pilot, evaluation and defence (Months 11–12)

**Goal:** Prove value with real users, measure it, and defend.

**Build / do**
- Pilot with 1–3 exporters for 3–4 weeks: onboarding, training workers, printing QR tags.
- Decide how workers get the app: Expo Go pointed at the published project, or a standalone APK built with EAS Build from the same code (no code changes, because only Expo Go modules are used).
- Bug fixes and UX polish from pilot feedback only. No new features.
- Measure the success metrics in [PRD.md §8](PRD.md#8-success-metrics-pilot-with-13-exporters).
- Pick Could items only if time remains (F-AI-07, F-TRC-05, F-WRK-09…).
- Final documentation: user manuals (owner, worker in Urdu, buyer), deployment guide, final report.
- Defence rehearsal with a scripted demo plus a backup recorded video and a seeded demo environment.

**Deliverables**
- Final report and thesis chapters (built from these docs)
- Pilot results: metrics, SUS scores, quotes, before/after comparison
- Production deployment, source code, and demo video
- Defence slides covering problem → gap → architecture → automation → AI → DPE → privacy → results

**Exit gate:** final defence.

**Status:** todo

---

## Cross-cutting work in every phase

- Keep [FEATURES.md](FEATURES.md) statuses and these docs up to date in the same PR as the code.
- Write tests with each feature, following [TESTING.md](TESTING.md).
- Record new architecture decisions in [DECISIONS.md](DECISIONS.md).
- Have a weekly demo to the supervisor or team from staging.
- Review risks monthly against [PRD.md §10](PRD.md#10-risks).
