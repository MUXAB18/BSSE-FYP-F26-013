# Product Requirements Document: Exora

> Product name: **Exora** (Export + aura). Final Year Project BSSE-FYP-F26-013.
> Status: Draft v0.1. Owner: FYP team. Last updated: 2026-12-17.
> Related: [FEATURES.md](FEATURES.md) · [ARCHITECTURE.md](ARCHITECTURE.md) · [DESIGN.md](DESIGN.md) · [COMPETITORS.md](COMPETITORS.md) · [PHASES.md](PHASES.md)

---

## 1. Summary

Exora is a cloud platform for order tracking, production automation and traceability, built for mid-size exporters in Sialkot, Pakistan. These exporters make footballs, sports goods, leather goods, boxing gloves, custom clothing and surgical instruments.

It replaces orders run over WhatsApp and Instagram with one system of record. In it:

- the **exporter** sees every order, every lot and every stage, including work done at outside vendors,
- **workers and vendors** update progress from a very simple mobile app with QR scans, photos and Urdu UI,
- the **buyer** traces the order live and gets a short report at each stage. An LLM writes the report and Exora sends it automatically,
- the platform checks that the business is real. The chamber has no API, so a platform admin reviews the exporter's Chamber of Commerce membership certificate and other documents by hand,
- a **Delivery Promise Engine** predicts realistic ship dates and warns everyone early when an order is slipping,
- **payment milestones** such as advance, balance and LC are tracked against production progress,
- traceability protects the privacy of the exporter's vendor and workshop network.

## 2. Problem statement

| # | Problem today | Who feels it | Evidence to collect (field research) |
|---|---|---|---|
| P1 | Orders arrive and are coordinated over WhatsApp/Instagram chats, voice notes and Excel. There is no single record of the order. | Exporter owner, merchandiser | Interviews, sample chat exports (anonymised) |
| P2 | No one knows where a product is or how much is done. They phone the floor supervisor or the vendor to find out. | Exporter, buyer | Time spent per day on "status calls" |
| P3 | Many exporters send stages out to separate vendors and workshops (cutting, printing, stitching, packing). That work is invisible until it comes back. | Exporter | Number of vendors per order |
| P4 | Buyers do not get timely, structured progress reports. Updates are ad-hoc photos. | Buyer | Buyer complaints, repeat-order loss |
| P5 | Delivery dates are promised by gut feeling and slip without early warning. | Exporter, buyer | % orders shipped late, delay days |
| P6 | Advance and balance payments are tracked separately from production, so it is unclear what has been paid against what has been made. | Exporter owner | Overdue receivables |
| P7 | Foreign buyers can't easily verify that a small Sialkot exporter is legitimate. | Buyer | Buyer onboarding friction |
| P8 | Buyers want traceability, for example on labour compliance. Exporters fear that revealing their vendors lets buyers go around them. | Exporter, buyer | Interview quotes |

## 3. Goals and non-goals

### 3.1 Goals (what success means for the FYP)

| ID | Goal | Measurable target (for demo/pilot) |
|---|---|---|
| G1 | A single system of record for orders → lots → stages → tasks | 100% of pilot orders created in system |
| G2 | Real-time production visibility, including outside vendors | Stage status latency < 1 min after worker update (online) |
| G3 | Automated buyer reporting at each stage or chunk | Report generated < 2 min after stage/chunk completion; ≥ 90% approved without edits in pilot |
| G4 | Simple worker app that people with low literacy can use | A new worker completes an update in < 30 s after 5 min training; works offline |
| G5 | Trustworthy delivery promises | DPE P85 date covers ≥ 85% of actual completions on test data |
| G6 | Verified businesses | Exporter cannot publish orders to buyers until verified |
| G7 | Privacy-preserving traceability | Buyer can verify the stage history without seeing vendor identity (unless the exporter discloses it) |
| G8 | Industry-level engineering | Multi-tenant cloud deployment, CI/CD, queues, monitoring, automated tests |

### 3.2 Non-goals (out of scope for this FYP)

- Processing payments or holding money. Exora only **tracks** payments.
- Full ERP features: accounting ledgers, payroll, full inventory costing.
- A buyer marketplace or lead generation. Exora is not Alibaba.
- Customs filing and integration with Pakistan Single Window or WeBOC. The design should allow it later.
- Native hardware such as RFID or IoT sensors. QR codes printed on paper are enough.

## 4. Users and personas

| Persona | Description | Main app | Key needs |
|---|---|---|---|
| **Exporter Owner** (e.g. "Tariq, 45") | Owns a 60–300 worker unit and deals with 10–40 active buyers | Web (desktop + phone browser) | One view of all orders, risk, payments, buyer trust |
| **Merchandiser / Manager** | Runs orders day to day and talks to buyers | Web | Create orders, plan stages, assign vendors, approve reports |
| **Floor Supervisor** | Runs one section (e.g. stitching hall) | Worker app (supervisor mode) | Assign tasks, update counts for a team, flag issues |
| **Worker / Karigar** | Low to medium literacy, Urdu speaker, Android phone (often shared) | Worker app | Big buttons, scan → count → photo → done |
| **Vendor / Workshop (Thekedar)** | Outside unit doing one stage (e.g. hand stitching) | Worker app (vendor mode) | See assigned lots, update progress, get paid on time |
| **Buyer** | Brand or importer in EU/US/ME. English speaking. | Web buyer portal + email/WhatsApp | Live status, stage reports, reliable ETA, proof of quality |
| **Buyer QC / Agent** | Third-party inspector or buying agent | Web (buyer portal, limited) | Inspection results, photos, schedule |
| **Platform Admin** | Exora operator | Web admin | Verify businesses, support, monitor |

See [DESIGN.md §2](DESIGN.md#2-personas-and-design-implications) for how each persona shapes the design.

## 5. Core user journeys

### J1: Order intake to plan (exporter)
1. The merchandiser creates an order manually, from a buyer PO in the portal, or by pasting a WhatsApp message or PO PDF. In the paste case an LLM fills a draft that a human confirms.
2. They pick a **product template** (e.g. "Machine-stitched football"). Its default **stage pipeline** is loaded.
3. They split quantity into **lots/chunks**, e.g. 5,000 balls → 10 lots of 500.
4. They assign each stage to an **in-house section** or an **outside vendor**.
5. The DPE calculates a promised ship date (P50/P85). The merchandiser confirms the date shared with the buyer.

### J2: Production update (worker/vendor)
1. A worker scans the QR on the lot tag.
2. The app shows the current stage for that lot, in large Urdu/English text.
3. The worker enters the quantity done, quantity rejected, a photo, and optionally a voice note or an issue.
4. The update is saved offline-first and syncs when there is signal.

### J3: Automated buyer reporting
1. A stage or chunk completes, or a scheduled digest time arrives.
2. The system builds a fact pack from the database: counts, dates, QC, photos.
3. The LLM writes a short report in the buyer's language. All numbers are inserted by code, not by the LLM.
4. Depending on exporter settings, the report goes out automatically or waits for approval first.
5. The buyer receives it by email, WhatsApp or in the portal, with a link to the live trace.

### J4: Buyer trace
1. The buyer opens the order in the portal and sees a timeline of stages with progress bars, ETA and its confidence, photos and QC results.
2. Vendors appear as **pseudonyms** ("Stitching Unit B, Sialkot, verified"). Real names show only if the exporter discloses them.
3. The buyer can verify that the history is tamper-evident through the hash chain ([TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md)).

### J5: Delay risk
1. The DPE recomputes the ETA on every event.
2. If P85 passes the promised date, the order is marked **At Risk**. The merchandiser gets an alert with the cause (e.g. "Vendor X stitching 40% slower than usual").
3. The merchandiser can re-plan (move lots to another vendor) or tell the buyer. The LLM can draft that message.

### J6: Payment tracking
1. Payment milestones come from the order's terms, e.g. 30% advance and 70% before shipment, or an LC.
2. The exporter records receipts.
3. The system links milestones to production. Example: "Balance due: 80% produced, shipment in 6 days, balance not received". It sends reminders.

### J7: Business verification
1. The exporter signs up and uploads documents: Chamber of Commerce membership certificate, NTN, and optionally SECP registration and an export licence.
2. A platform admin verifies them using the adapter interface (manual review in v1).
3. The exporter gets a **Verified** badge that buyers can see. Until then, buyer-facing features are disabled.

## 6. Functional requirements (summary)

The full list, with IDs, priorities and acceptance criteria, is in [FEATURES.md](FEATURES.md). Feature areas:

1. Tenancy, onboarding and verification
2. Users, roles and access control
3. Product templates and stage pipelines
4. Orders, lots/chunks and tasks
5. Vendor network management
6. Worker app (offline, QR, photo, Urdu)
7. Real-time tracking and dashboards
8. LLM reporting and communication automation
9. Delivery Promise Engine
10. Payment milestone tracking
11. Buyer portal and traceability
12. Notifications (email, WhatsApp, push, in-app)
13. Admin, audit and analytics

## 7. Non-functional requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-1 | Availability | 99.5% monthly for the API in demo/pilot. The worker app keeps working offline for at least 3 days of updates. |
| NFR-2 | Performance | p95 API latency < 300 ms for reads and < 500 ms for writes at 50 concurrent tenants with synthetic load |
| NFR-3 | Scalability | Stateless API, horizontally scalable. Background work goes through a queue. Must handle 1M stage events per tenant. |
| NFR-4 | Security | Tenant isolation is enforced on every query (see [SECURITY.md](SECURITY.md)), plus RBAC, OWASP ASVS L1, encryption in transit and at rest |
| NFR-5 | Privacy | Vendor identity is hidden from buyers by default. Photos have EXIF/GPS stripped. Data is minimised before LLM calls. |
| NFR-6 | Usability | Worker app: tap targets ≥ 56 dp, Urdu first, at most 3 taps per update, icon plus colour plus text for every status |
| NFR-7 | Localisation | English and Urdu (RTL) in the worker app. English in the buyer portal (more languages through LLM reports). |
| NFR-8 | Low-end devices | Worker app runs on Android 10+ with 2–3 GB RAM. Photos are compressed to ≤ 300 KB before upload. |
| NFR-9 | Auditability | Every state change is written to an append-only event log with actor, time and device |
| NFR-10 | Observability | Structured logs, metrics, traces and error tracking. Alerts on queue backlog and failed reports. |
| NFR-11 | Cost | Runs on ≤ USD 50/month cloud budget for the demo. LLM cost per report ≤ USD 0.01 target. |
| NFR-12 | Maintainability | TypeScript end to end, shared schemas, ≥ 70% unit-test coverage on domain logic, CI on every PR |

## 8. Success metrics (pilot with 1–3 exporters)

- **Adoption:** ≥ 80% of an exporter's active orders tracked in Exora after 4 weeks.
- **Status calls:** self-reported reduction ≥ 50%.
- **On-time awareness:** at-risk orders flagged ≥ 5 days before the promised date.
- **Report quality:** buyer-rated usefulness ≥ 4/5. Hallucinated number rate = 0 (validated by code).
- **Worker usability:** System Usability Scale (SUS) ≥ 70 for the worker app.

## 9. Assumptions and constraints

- Workers and vendors have at least one Android phone per team. Connectivity is intermittent.
- Exporters will print QR lot tags on a normal printer as A4 sticker sheets.
- **Chamber of Commerce verification:** the chamber (SCCI) **has no API**. Verification is therefore a manual process inside the platform. The exporter uploads documents, and a platform admin works through a fixed checklist (certificate authenticity, membership number, company name and NTN match, expiry date). If anything is in doubt, the admin confirms the membership directly with the chamber by phone or email and records the result. There is no automated chamber integration. See [ARCHITECTURE.md §8](ARCHITECTURE.md#8-external-integrations) and ADR-014 in [DECISIONS.md](DECISIONS.md).
- WhatsApp messaging uses the official WhatsApp Business Platform (Cloud API). It needs Meta business verification and approved templates. Email is the fallback channel.
- LLM provider: Anthropic Claude API (see [AI_REPORTING.md](AI_REPORTING.md)). An abstraction layer allows swapping it.
- Team: a small FYP team over about 12 months. Scope is prioritised with MoSCoW.

### 9.1 Technology constraints (decided)

These are fixed for the project. See [ARCHITECTURE.md §3](ARCHITECTURE.md#3-technology-choices) and [DECISIONS.md](DECISIONS.md).

- **Mobile (worker/vendor app):** React Native with **Expo**, run in **Expo Go**. Every mobile feature must therefore use only the native modules that ship inside Expo Go; anything that needs custom native code is out of scope or moved to the server. Folder structure follows Expo Router (`apps/mobile/src/app/`).
- **Database:** PostgreSQL accessed through **Prisma ORM**. The Prisma schema and `prisma migrate` migrations are the single source of truth for the database.
- **Web:** Next.js (App Router) with Tailwind CSS.

## 10. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Exporters don't want to give vendor data | Medium | Privacy-preserving design. Vendors are private by default. |
| Workers don't adopt the app | High | Supervisor mode lets one person update for a team. QR-first, Urdu, offline. |
| LLM hallucination in buyer reports | High | Numbers injected by code, a validator, approval mode, templates |
| WhatsApp API approval delays | Medium | Email + portal fallback. Start Meta verification early. |
| No real exporter available for the pilot | High | Build a realistic seed dataset and simulator. Approach SCCI or university industry contacts early. |
| Scope creep | High | MoSCoW in [FEATURES.md](FEATURES.md). "Won't" items are frozen. |

## 11. Open questions

1. Which product categories go in the pilot? Suggestion: footballs plus one other (boxing gloves or garments).
2. Do buyers pay, or only exporters? This affects the pricing model in the business case.
3. Is Urdu voice input necessary in v1, or a stretch goal?
4. Does the pilot exporter use LC or TT terms? This decides which payment-milestone templates to build first.
5. Who at SCCI can confirm a membership on request (contact person, phone or email, turnaround time) when the admin needs to double-check a certificate?
