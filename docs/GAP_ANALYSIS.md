# Gap analysis: the two research reports against the repo

> Written 21 Dec 2026. Compares **Report 1** (126 pages, "Sialkot export intelligence and traceability platform", version 4, the defence package and 32-feature list) and **Report 2** (39 pages, "Sialkot export order tracking and automation platform", ten modules) with what is in this repository.
> The product is **Exora**. (The two reports were written under an earlier working name; read it as Exora throughout.)
> Reading depth: Report 2 summary and module list, Report 1 defence package, problem statement, core problem definition, evaluation plan and the complete feature list. The remaining pages (competitor tables, legal sections, month-by-month plan, panel Q&A) were searched, not read line by line.
> "Evidence" says where the repo proves the status. **Demo** means it exists only in the browser demo (`apps/web`, in-memory store, fake data), not in the API.

## 1. What the panel is meant to grade

Report 1 says the project stands on **one hard computing problem** and one second headline feature:

1. **Private Probabilistic Capacity Promising** (the Delivery Promise Engine): for a new order, give the curve P(done by t) and the earliest date at a chosen confidence, split the work across workshops shared by several exporters, keep every earlier promise, and reveal no exporter's load to another. Judged by **calibration** (90% dates come true about 90% of the time), sharpness, speed (under 10 s) and a backtest against the exporter's own quotes.
2. **Automatic visual proof for every chunk**: in-app camera only, AI matches the shot to order, chunk and stage, rejects blurry or reused photos, blurs faces, and builds the buyer timeline and digest by itself.

Everything else (reports, delivery, connections) is the automation that carries those two to the buyer.

## 2. Verdict in one table

| Area | Status in repo | Gap size |
|---|---|---|
| Hard problem: DPE with distributions, learning, calibration | **Demo, deterministic.** P85 is "P50 plus a fixed buffer" (`dpe.ts` says so). No distributions, no learning, no backtest | **Critical** |
| Private cross-exporter load (secret sharing, differential privacy) | Nothing | **Critical** |
| Simulator and backtest for the evaluation | Nothing (the demo has a `nextStep` helper only) | **Critical** |
| Visual proof (in-app camera, AI match, blur, reuse check) | Nothing | **Critical** |
| Worker / middleman app (scan, counts, offline, Urdu, voice) | `apps/mobile` is the Expo starter | **Critical** |
| Chunks, middlemen, home work, reconcile issued = good + rejected + pending | Lots and QR in the demo only; no chunk model, no issue/return | **High** |
| Piece-rate earnings statements by SMS or WhatsApp | Nothing | **High** |
| Automatic buyer reports and delivery | **Backend built** (approval, queue, Gmail/SMTP, retries, caps). Live providers untested against the real services | Small |
| Multi-tenant auth, roles, audit, tenant isolation | **Backend built and tested** | Small |
| Buyer portal | **Demo** (`/track/[token]`); not served from the API | Medium |
| Verification badges, owner identity, track record, directory | Demo pages only; no API, no documents flow | Medium to high |
| Compliance history (hash chain) | **Demo** (`trace.ts`); not in the database | Medium |
| WhatsApp order copilot | Rule-based extractor in the demo; no WhatsApp connection | Medium |
| Web dashboard wired to the API | Screens use the in-memory store | **High** (blocks a real pilot) |
| Field study, pilot, labelled data, evaluation results | Nothing | **Critical for the defence** |

## 3. Report 1 feature list (32), feature by feature

Scope is Report 1's own label: **Core** (two-semester FYP) or **Later**.

| # | Feature | Scope | Repo status | Evidence |
|---|---|---|---|---|
| 1 | WhatsApp order copilot | Core | Partial, demo | Rule-based `intake.ts`, CRM assistant. No WhatsApp link, no LLM extraction |
| 2 | Voice and photo orders | Core | Missing | |
| 3 | Daily production plan sent to workshops | Core | Partial, demo | Planner and agenda in web; nothing is sent to workshops |
| 4 | Delivery Promise Engine | Core | Partial, demo | `dpe.ts` deterministic; see section 4 |
| 5 | Learned stage times | Core | Missing | No history model |
| 6 | Private cross-exporter capacity check | Core, semester 2 | Missing | No secure aggregation or DP |
| 7 | Consistency checks | Core | Partial | Report number validator (`packages/domain/src/reports.ts`); no order-vs-photo checks |
| 8 | Automatic buyer reports | Core | **Built (backend)** | Approve, queue, email, retries, fallback. Tested with fakes |
| 9 | Progress media | Core | Missing | |
| 10 | Automatic compliance history | Core | Partial, demo | Hash chain in `trace.ts` only |
| 11 | Smart reminders | Core | Partial | Automations engine can send them; the payment-overdue event is not live |
| 12 | Social media posting | Later | Removed from the screen | Backend adapters for Facebook and Instagram exist |
| 13 | Buyer portal | Core | Partial, demo | `/track/[token]` page |
| 14 | One-click approvals (buyer) | Core | Missing | |
| 15 | Proof that is hard to fake | Core | Missing | No attestation, no in-app camera |
| 16 | Live check (fresh photo on request) | Core | Missing | |
| 17 | Early slip alerts | Core | Partial | Risk status in demo; no alert sending on slip |
| 18 | Ratings and feedback | Core | Missing | |
| 19 | Buyer languages | Later | Missing | |
| 20 | Third-party inspection | Later | Missing | |
| 21 | Exporter business profile | Core | Demo | Profile page |
| 22 | Verification badges | Core | Demo only | Feature table items F-VER-* are all todo |
| 23 | Owner identity check | Core | Missing | |
| 24 | Track record and trust score | Core | Missing | |
| 25 | Searchable exporter directory | Core | Missing | |
| 26 | Workshop owner Android app | Core | Missing | `apps/mobile` is the starter |
| 27 | Exporter web dashboard | Core | **Demo, not wired** | |
| 28 | Multi-tenant cloud | Core | **Built (backend)** | Tenant-scoped client, tests |
| 29 | AI serving and MLOps | Core | Missing | |
| 30 | Admin console and audit | Core | Partial | Audit log table and trigger exist; no console |
| 31 | ERP and accounting links | Later | Missing | |
| 32 | Payment protection | Later | Out of scope | Payments are tracked only (demo) |

## 4. The hard problem, requirement by requirement

| Report 1 requirement (section 2) | Repo |
|---|---|
| Workshops with stage capacity shared by several exporters | Demo has vendors and sections with a daily capacity, one exporter only |
| Stage time per unit as a random variable learned from sparse taps | Not built. Fixed durations from templates |
| Output 1: the curve P(C <= t) | Not built. Only P50 and "P85 = P50 + buffer" |
| Output 2: earliest date at confidence alpha | Not built (alpha is not a parameter) |
| Output 3: allocation of work across workshops | Partial, demo: assignee picking by load |
| Flexible job shop scheduling (CP-SAT) | Not built |
| Promise protection: earlier promises keep their own confidence | Not built |
| Privacy between exporters (two-server secret sharing, DP noise, query budget) | Not built, no design code |
| Home extension: chunks, collection rounds, reject-rate sizing | Not built |
| Quality: calibration and sharpness | No metric code |
| Time: answer under 10 s | Not measured |
| Evaluation: backtest, simulator at 50 workshops and 500 orders, baselines (exporter's quote, fixed lead time, no sharing, no privacy) | None of it |

`docs/DELIVERY_PROMISE_ENGINE.md` holds the design. The code does not yet implement it.

## 5. Work packages the defence relies on (Washington Accord WP1 to WP7)

WP1 depth of knowledge, WP3 depth of analysis, WP4 unfamiliar issues and WP5 beyond standards all rest on the engine and the privacy layer. Today the repo can show WP6 (several stakeholders) and WP7 (interdependent parts: web, API, worker, queue) honestly. WP1, WP3, WP4 and WP5 cannot be defended yet.

## 6. Report 2 (ten modules), for completeness

Report 2 is the earlier, smaller scope. Its modules map as: order inbox (partial, demo), industry templates with QR chunk tracking (demo), production dashboard (demo), stage evidence with buyer approvals (missing), delivery promise engine (demo), shipment tracking (missing), buyer portal with automatic reports (backend reports built, portal demo), verified exporter profile (demo), compliance pack (missing), vendor app (missing). Report 1 supersedes it where they differ.

## 7. Suggested order of work

Cut to what the panel grades first. Each step ends in something measurable.

1. **Make the engine real (critical).** Stage-time distributions, Monte Carlo, the P(done by t) curve, earliest date at alpha, promise protection, and an exporter-quote baseline. Pure code in `packages/domain`, with tests.
2. **Simulator and backtest (critical).** Generate shared workshops and orders, replay promises against actual dates, report calibration and sharpness, compare with the baselines. This produces the figures for the report even before a pilot.
3. **Privacy layer (critical, semester 2).** Additive secret sharing between two parties plus noise and a query budget, evaluated in the simulator (the "what does privacy cost" question).
4. **Chunks and middlemen (high).** Chunk model, issue and return, the reconcile check, piece-rate statements.
5. **Worker app (critical).** Scan, counts, offline queue, Urdu, in-app camera. Expo Go only (hard rule 6).
6. **Visual proof, minimal (critical).** In-app camera, server timestamp, hash chain, reuse check by perceptual hash, face blur. Classification models need the pilot's labelled photos, so plan for a small baseline first.
7. **Wire the web dashboard to the API (high)**, then buyer portal, verification and directory.
8. **Field study and pilot** in parallel from the start: they supply the data that steps 1, 2 and 6 need.

## 8. Honest risks

- The two critical items (private engine, visual proof) plus the worker app are more than one student can finish well in the time left. Report 1 itself marks several parts "proposal" and "semester 2". Agree with the supervisor which parts are built, which are simulated and which are designed only, then say so in the defence.
- The pass marks in the reports are proposals, not promises. A result that misses them is still valid if reported honestly.
- Real-world sending (Gmail, WhatsApp, Telegram) is a supporting feature. It has been tested only against local stand-ins and should not take more time than it already has.

## 9. Update after Chunk 15 (F-AUT-20): what changed in section 4

Section 4 above describes the repo before the engine was built and before it was integrated. It is kept as it was. Today:

| Report 1 requirement | Now |
|---|---|
| Workshops with stage capacity shared by several exporters | Built in the simulation (processor sharing). In the product, load is shared through exporter-declared workshop codes (`vendors.workshop_key`) and rounded totals. |
| Stage time as a random variable learned from sparse taps | Built (`dpe/learn.ts`). In the product it is learned from finished lot stages (one reading per busy period), not from daily taps. |
| Output 1: the curve P(C <= t); Output 2: earliest date at confidence alpha | Built in the engine and returned by the contract (`distribution.curve`, `quantiles`). |
| Output 3: allocation across workshops | A greedy sweep in `dpe/allocate.ts`; not exposed in the product. No CP-SAT. |
| Promise protection | Built in `dpe/quote.ts`; not exposed in the product. |
| **Privacy between exporters (two-server secret sharing, DP noise, query budget)** | **Still not built.** Aggregate-only totals, a minimum of 3 companies per workshop-stage, rounding to 50 pieces, no identifiers echoed. Weak points: the workshop code is self-declared; no query budget, so repeated queries while changing one's own published numbers could narrow a total; a three-company total can reveal a dominant company when the others are tiny; the database policy is a convention against application mistakes, not a barrier against arbitrary SQL. |
| Quality: calibration and sharpness | Metrics built (`dpe/evaluate.ts`: hit rate, MAE, RMSE, bias, CRPS, reliability, ECE, interval coverage, Brier). **The synthetic run shows the engine is not calibrated: its dates are late at every level.** The reports' pass marks are not met in that run and no real data exists to say more. |
| Time: answer under 10 s | Not measured. |
| Evaluation: backtest, baselines (exporter's quote, fixed lead time, no sharing, no privacy) | Built on generated worlds: the exporter's quote, a fixed lead time, two deterministic plans, the engine without load, with own load and with shared load. **No real history has been scored.** Not run: a 50-workshop, 500-order simulation; a "no privacy" comparison. |
| Home extension: chunks, collection rounds, reject-rate sizing | Not built. |

Defence note: the engine and its integration are real and tested; the evidence that it forecasts real Sialkot orders well does not exist yet. The honest claim is "built, integrated, instrumented, and evaluated on generated data, where it is over-cautious".
