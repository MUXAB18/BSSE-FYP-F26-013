<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo.png">
  <img src="docs/assets/logo.png" alt="Exora logo" width="320">
</picture>

### Order Tracking, Production Automation and Traceability Platform for Sialkot Exporters

*Exora = **Ex**port + a**ura**: the trust and visibility that surrounds every export order*

![Project](https://img.shields.io/badge/project-Final%20Year%20Project-1f6feb)
![ID](https://img.shields.io/badge/ID-BSSE--FYP--F26--013-0B2A5B)
![Status](https://img.shields.io/badge/status-in%20development-E0A100)
![Domain](https://img.shields.io/badge/domain-Export%20Manufacturing-6e40c9)

<br/>

<img src="docs/assets/hero.svg" alt="Exora: order tracking, automation and traceability for Sialkot exporters" width="100%"/>

</div>

---

## Table of Contents

1. [Overview](#1-overview) (with the logo meaning)
2. [Background: Sialkot's Export Industry](#2-background-sialkots-export-industry)
3. [Problem Statement](#3-problem-statement)
4. [Objectives](#4-objectives)
5. [The Solution](#5-the-solution)
6. [Stakeholders and Users](#6-stakeholders-and-users)
7. [Core Modules](#7-core-modules)
8. [End-to-End Workflow](#8-end-to-end-workflow)
9. [Intelligent Automation](#9-intelligent-automation)
10. [Trust, Verification and Privacy](#10-trust-verification-and-privacy)
11. [System Architecture](#11-system-architecture)
12. [Technology Stack](#12-technology-stack)
13. [Competitive Landscape and the Gap We Fill](#13-competitive-landscape-and-the-gap-we-fill)
14. [Scope](#14-scope)
15. [Success Metrics](#15-success-metrics)
16. [Project Roadmap](#16-project-roadmap)
17. [Expected Impact](#17-expected-impact)
18. [Project Status](#18-project-status)
19. [Documentation](#19-documentation)

---

## 1. Overview

**Exora** is a cloud platform that digitises how mid-size exporters in **Sialkot, Pakistan** run their production orders. It brings the exporter, their workers, their outside vendors and their international buyers together in one live, shared picture of every order, from the first raw material issue to the final shipment.

Exora combines four ideas in one system:

- **Order and production tracking** down to the level of individual lots and stages, including work done at outside workshops.
- **Automation** of routine coordination: progress updates, buyer reports, delay alerts and payment reminders.
- **Intelligence:** AI-written stage reports and a Delivery Promise Engine that predicts realistic ship dates.
- **Trust:** verified businesses and a tamper-evident order history that buyers can check, without exposing the exporter's supplier network.

It is developed as a **Final Year Project** for the Bachelor of Science in Software Engineering (BSSE), project ID **BSSE-FYP-F26-013**, in response to an industry-level design challenge covering automation, cloud infrastructure and order/task management.

### The logo

| Element | Meaning |
|---|---|
| **The "E"** | Exora, and the **E**xport it serves |
| **Golden dashed lines through the "E"** | Stitches (the craft of Sialkot's footballs, gloves and leather) that are also roads: every order's journey, traced step by step |
| **Golden orbit** | The *aura* of trust and visibility around every order |
| **Globe** | Sialkot's products reaching buyers all over the world |
| **Golden star** | The tracked point and the delivery promise: knowing where every product is, and delivering on time |
| **Golden stroke in the "x"** | The crossing point where exporter and buyer meet, connected through Exora |
| **Navy blue and gold** | Trust, reliability and professionalism (navy); quality, craftsmanship and value (gold) |

---

## 2. Background: Sialkot's Export Industry

Sialkot is one of Pakistan's most important manufacturing and export cities. It is known worldwide for:

| Sector | Typical products |
|---|---|
| ⚽ Sports goods | Footballs (hand-stitched, machine-stitched, thermo-bonded), balls, sportswear |
| 🥊 Combat sports | Boxing gloves, MMA gear, pads |
| 👜 Leather goods | Gloves, jackets, bags, accessories |
| 👕 Custom clothing | Team uniforms, sublimated sportswear, garments |
| 🩺 Surgical instruments | Forged and polished stainless-steel instruments |

A large share of this industry consists of **small and mid-size exporters**. They take orders from brands and importers in Europe, North America and the Middle East and produce them through a mix of in-house sections and a wide network of **outside vendors and workshops** (*thekedars*) that each handle one stage, such as stitching or printing.

The industry produces world-class goods, but the way orders are managed has not kept pace. Most coordination still happens through phone calls, messaging apps and paper.

---

## 3. Problem Statement

| # | Problem | Who it affects | Consequence |
|---|---|---|---|
| P1 | Orders are received and coordinated over **WhatsApp and Instagram** chats, voice notes and Excel sheets. There is no single record of the order. | Exporter | Lost details, miscommunication, rework |
| P2 | Nobody knows **where a product is** or **how much work is done** without calling the floor supervisor or vendor. | Exporter, buyer | Hours lost every day on status calls |
| P3 | Stages sent to **outside vendors** are invisible until the goods come back. | Exporter | Hidden delays and quality issues |
| P4 | Buyers receive **no timely, structured progress reports**, only occasional photos. | Buyer | Low confidence, lost repeat orders |
| P5 | Delivery dates are promised on **gut feeling** and slip without early warning. | Exporter, buyer | Late shipments, penalties, air-freight costs |
| P6 | **Payments** (advance, balance, LC) are tracked separately from production. | Exporter | Goods shipped before payment, overdue receivables |
| P7 | Foreign buyers cannot easily confirm that a smaller exporter is a **legitimate, registered business**. | Buyer | Slow buyer onboarding |
| P8 | Buyers increasingly want **traceability**, but exporters fear that revealing their vendors will let buyers bypass them. | Exporter, buyer | Transparency and business interest conflict |

> **In short:** Sialkot exporters lack an affordable, easy-to-use system that tracks production across their own floor *and* their vendor network, keeps buyers informed automatically, and builds trust without exposing their business.

---

## 4. Objectives

| ID | Objective |
|---|---|
| O1 | Provide a **single system of record** for orders, lots, stages and tasks. |
| O2 | Give **real-time visibility** of production, including stages done by outside vendors. |
| O3 | **Automate buyer communication** with AI-generated reports at every stage or chunk of work. |
| O4 | Build a **separate, very simple mobile app** that low-literacy, Urdu-speaking workers can use without training. |
| O5 | Make **reliable delivery promises** and give early warning of delays. |
| O6 | **Verify businesses** using Chamber of Commerce membership documents. |
| O7 | Provide **traceability that protects privacy**: buyers can verify the history, and exporters keep their vendor network private. |
| O8 | Link **payment milestones** to production progress. |
| O9 | Deliver the system on an **industry-grade cloud architecture** that is secure, scalable and automated. |

---

## 5. The Solution

Exora gives each party exactly what they need, in a form that suits them:

| Party | Interface | What they get |
|---|---|---|
| 🏭 **Exporter** (owner, merchandiser, manager) | Web application | Every order in one place. Live production board across in-house sections and vendors. Delivery predictions, risk alerts, report approvals and payment status. |
| 👷 **Workers, supervisors and vendors** | Mobile app (Urdu / English) | Scan the QR on a lot → enter quantity → take a photo → submit. Works offline. Big buttons and clear icons. |
| 🌍 **Buyer** (brand, importer, QC agent) | Buyer portal + email / WhatsApp | Live order tracking, automatic stage reports, photos, quality results, a reliable ETA and a verified-exporter badge. |
| 🛡 **Exora admin** | Admin console | Business verification, platform monitoring, support. |

---

## 6. Stakeholders and Users

| Persona | Profile | Key needs |
|---|---|---|
| **Exporter owner** | Runs a unit of 50–300 workers with many buyers at once | One overview of all orders, risk, payments and buyer trust |
| **Merchandiser** | Manages orders and buyer communication every day | Fast order entry, planning, vendor assignment, report approval |
| **Floor supervisor** | Leads a section, such as the stitching hall | Assign work, update counts for a team, report issues |
| **Worker (*karigar*)** | Urdu speaker, often with limited literacy, using a shared Android phone | The simplest possible update flow, in Urdu, offline |
| **Vendor / workshop** | Outside unit doing one stage for several exporters | See assigned lots, record progress, confirm transfers |
| **Buyer** | International brand or importer | Confidence that the order is on track, without chasing |
| **QC agent** | Third-party inspector or buying agent | Access to inspection results and photos for specific orders |

---

## 7. Core Modules

<p align="center">
  <img src="docs/assets/production.svg" alt="Animated live production view of an order moving through six stages" width="100%"/>
</p>

> **What this animation shows:** an order for 5,000 footballs moving through six stages.
> - Each **bar fills** as workers scan lots and record finished pieces, and **✓ Done** appears when a stage is complete.
> - **Machine stitching** is done by an outside vendor. It runs slower than usual, so the bar is **amber** and the order turns **⚠ At risk**. The panel names the cause, and the safe delivery date (P85) moves from 14 to 17 March.
> - When stitching catches up, the order returns to **● On track**.
> - At the end of key stages, an **AI report is sent to the buyer** automatically.

### 7.1 Orders, Lots and Stages
- Orders with buyer details, PO number, products, sizes and colours, Incoterms and requested ship date.
- **Product templates** with ready-made stage pipelines for each Sialkot product type, for example:

  | Product | Stage pipeline |
  |---|---|
  | Machine-stitched football | Material issue → Lamination → Panel cutting → Printing → Machine stitching → Bladder insertion → Shape test → QC → Packing → Shipment |
  | Boxing gloves | Leather cutting → Printing/embossing → Stitching → Padding → Closing → Finishing → QC → Packing → Shipment |
  | Surgical instrument | Forging → Machining → Heat treatment → Polishing → Passivation → Marking → QC → Packing → Shipment |

- Each order line is split into **lots (chunks)**, e.g. 5,000 balls → 10 lots of 500. Each lot gets a printable **QR tag**.
- Quantities are tracked for each lot at each stage: done, rejected and in rework.

### 7.2 Vendor Network
- A private directory of outside vendors with their capabilities, capacity and location.
- Stages can be assigned to vendors in bulk, with **dispatch and receive** records that flag any count mismatch.
- Vendor performance: on-time rate, throughput and rejection rate.
- Compliance attestations, such as no child labour or fire safety, with validity dates.

### 7.3 Worker Mobile App
- **"My tasks today"**, QR scanning, quantity entry, photo capture and issue reporting (material shortage, machine down, quality problem).
- **Offline-first:** every update is stored on the phone and synced automatically when the internet returns, with no duplicates.
- **Urdu first** with right-to-left support, large touch targets, and colour + icon + text for every status.
- **Supervisor mode**, so one person can update for a whole team on a shared phone.

### 7.4 Dashboards
- Owner dashboard: active orders, overall progress, at-risk orders, today's output, payments due, reports awaiting approval.
- Production board across all orders, showing bottlenecks by stage and by vendor.
- Order timeline with every event, photo and comment.

### 7.5 Buyer Portal
- All of a buyer's orders across their Sialkot suppliers.
- Stage-by-stage timeline, progress by lot, expected delivery range, photos, QC results and a reports archive.
- Comments and questions directly on the order.
- Read-only share links for a buyer's own team.

### 7.6 Payment Tracking
- Payment terms such as **TT 30/70, TT 50/50, 100% advance, LC at sight, LC 60 days, DP/DA**.
- Milestones linked to dates or production events, such as "balance due before shipment".
- Receipts in USD, EUR, GBP or PKR, including partial payments.
- A **"% produced vs % paid"** view, with a warning before an unpaid order is shipped.
- Polite payment reminders drafted automatically.

### 7.7 Notifications
- In-app, email and WhatsApp (Business Platform) notifications, with SMS for login codes.
- Every automated message is logged with its delivery status.

---

## 8. End-to-End Workflow

<p align="center">
  <img src="docs/assets/workflow.svg" alt="Animated six-step Exora workflow from order to delivery" width="100%"/>
</p>

> **What this animation shows:** the six steps of every order. The highlighted card and the moving dot show where the order is now.
>
> | Step | What happens |
> |---|---|
> | **1. Order received** | The order arrives by WhatsApp, email or the buyer portal, and AI can draft it from the message. |
> | **2. Split into lots** | The quantity is split into lots (e.g. 5,000 balls → 10 × 500), and each lot gets a QR tag. |
> | **3. Assign stages** | Each stage goes to an in-house section or an outside vendor, and Exora sets a realistic delivery date. |
> | **4. Worker updates** | Workers scan the QR, enter the quantity and take a photo, even without internet. |
> | **5. AI stage report** | When a stage finishes, AI writes a short report. It is checked and sent to the buyer automatically. |
> | **6. Buyer tracks** | The buyer sees live progress, the ETA, photos, QC results and a verified history. |

The detailed flow, including approvals, delay alerts and payment checks:

```mermaid
flowchart TD
  A[Buyer sends order<br/>WhatsApp / email / portal] --> B[Exporter creates order in Exora<br/>manual or AI-assisted]
  B --> C[Choose product template<br/>stages load automatically]
  C --> D[Split into lots<br/>print QR tags]
  D --> E[Assign stages<br/>in-house section or outside vendor]
  E --> F[Delivery Promise Engine<br/>sets a realistic ship date]
  F --> G[Workers and vendors scan QR<br/>record quantity + photo]
  G --> H[Exora updates progress<br/>and recalculates the ETA]
  H --> I{Stage or chunk<br/>completed?}
  I -- yes --> J[AI writes a stage report]
  J --> K{Report mode}
  K -- auto-send --> L[Report sent to buyer<br/>email / WhatsApp / portal]
  K -- approve first --> M[Merchandiser reviews] --> L
  H --> N{Delay risk?}
  N -- yes --> O[Alert exporter<br/>with the cause]
  O --> P[Re-plan or inform buyer]
  H --> Q[Payment milestones checked<br/>reminders if due]
  L --> R[Buyer tracks live<br/>and verifies the history]
  I -- no --> G
```

---

## 9. Intelligent Automation

<p align="center">
  <img src="docs/assets/automation.svg" alt="Animated event-driven automation: one worker update triggers ETA, AI report, notifications and trace" width="100%"/>
</p>

> **What this animation shows:** the moving pulses follow **one update from the shop floor**.
> 1. **Worker app:** a worker records progress. It syncs as soon as the phone is online.
> 2. **Exora API:** the update is saved and recorded as an event.
> 3. **Event queue:** the event is stored reliably. If anything fails it is retried, so nothing is lost or sent twice.
> 4. **Four automations run in parallel:**
>    - the **Delivery Promise Engine** recalculates the ETA and risk,
>    - the **AI report writer** writes, checks and sends the buyer report,
>    - the **Notifier** sends email, WhatsApp and in-app alerts,
>    - the **Trace chain** adds a tamper-evident record.
> 5. **Exporter and buyer** see the result within seconds. Nobody had to follow up by hand.

### 9.1 AI-Generated Stage Reports

When a stage finishes, or when an order crosses a progress threshold (20%, 40%, 60%…), Exora automatically prepares a short, professional update for the buyer.

```mermaid
flowchart LR
  E[Production event] --> F[Facts collected<br/>from the database]
  F --> P[AI writes the narrative<br/>using placeholders]
  P --> V[Validation<br/>numbers · tone · privacy]
  V --> R[Numbers inserted by the system]
  R --> D[Delivered to buyer]
```

**Safeguards that make the reports reliable:**

- The AI **never writes numbers**. Quantities, percentages and dates are inserted by the system from recorded data, so a report can't contain a wrong figure.
- Every report is **automatically validated** for invented numbers, wrong tone on delayed orders, vendor names and personal data.
- The exporter chooses **auto-send**, **approve first** or **digest only** for each buyer.
- If the AI is unavailable, a standard template report is sent instead, so communication never stops.

AI also helps with:
- **Order intake:** turning a pasted WhatsApp conversation or a PO document into a draft order for a person to confirm.
- **Delay messages:** drafting a clear explanation and a new ETA for the buyer, always approved by a person first.
- **Daily summaries** for the exporter owner.

### 9.2 Delivery Promise Engine

The Delivery Promise Engine (DPE) turns production data into **honest, data-driven delivery dates**.

| Capability | Description |
|---|---|
| **Promise at confirmation** | Calculates a ship date from the stage pipeline, quantities, the speed of each section and vendor, current workload and working days (including holidays such as Eid). |
| **Confidence range** | Gives a likely date (P50) and a safe date (P85), not a single guess. |
| **Live recalculation** | Updates the ETA after every progress entry. |
| **Risk status** | Marks each order as **On track**, **At risk** or **Late**. |
| **Root cause** | Names the stage or vendor holding the order back, e.g. *"Stitching at Unit B is running 40% slower than usual."* |
| **Learning** | Learns each vendor's and section's real speed from past orders. |
| **What-if** | Shows the effect of moving lots to another vendor or adding a shift. |

The engine starts with a deterministic critical-path calculation and moves to a **Monte Carlo simulation** based on historical performance. Its accuracy is measured by backtesting on completed orders.

---

## 10. Trust, Verification and Privacy

### 10.1 Business Verification
The Chamber of Commerce does not offer an API, so Exora uses a structured, **manual verification process**:

1. The exporter uploads their **Chamber of Commerce membership certificate**, NTN certificate and, optionally, company and export registration documents.
2. An Exora administrator works through a recorded checklist: certificate authenticity, membership number, company name, NTN status and expiry dates.
3. Where needed, the administrator confirms the membership directly with the chamber.
4. Approved exporters receive a **Verified** badge, with the verification date, that buyers can see.
5. Verification is renewed every year.

Buyer-facing features are only available to verified exporters.

### 10.2 Privacy-Preserving Traceability

Exora resolves the conflict between **buyer transparency** and **exporter confidentiality**:

<p align="center">
  <img src="docs/assets/traceability.svg" alt="Animated privacy-preserving traceability: exporter record, buyer view filter, buyer view and verification" width="100%"/>
</p>

> **What this animation shows:**
> - **Top row: the exporter's private record.** Four linked production steps, including the real vendor name (*Rafiq Stitching Centre*, highlighted). Each step carries a hash that points to the previous one (`← 7f3a`), forming a chain.
> - **Middle band: the buyer view filter.** Before anything reaches the buyer, Exora removes vendor names, contacts and worker details.
> - **Bottom row: what the buyer sees.** The same steps and quantities, with the vendor shown as a stable pseudonym (*Stitching Unit B · ✓ attested*).
> - **Badge: history verified.** The buyer's browser recomputes the hash chain and confirms that nothing was changed after it was recorded.

| What the buyer sees | What stays private |
|---|---|
| Every stage, with dates, quantities, QC results and photos | Vendor names and contact details (unless the exporter chooses to share them) |
| A consistent **pseudonym** for each vendor, e.g. *"Stitching Unit B · Sialkot"* | Worker names, phone numbers and photos of people |
| Vendor compliance attestations, such as no child labour | Exact addresses and locations |
| Proof that the history has not been changed | Prices and internal notes |

- **Disclosure levels:** for each buyer or order, the exporter chooses *private*, *pseudonymous* or *disclosed*.
- **Tamper-evident history:** every order event is linked in a cryptographic **hash chain**. Any later change breaks the chain, and buyers can verify it with one click.
- **Selective disclosure:** private details are sealed with cryptographic commitments, so the exporter can reveal them later to an auditor without having exposed them before.
- **Optional anchoring** of the history to a public timestamp service, so even the platform operator can't rewrite it.

---

## 11. System Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Web Application<br/>exporter · buyer · admin]
    M[Worker Mobile App<br/>offline-first · Urdu/English]
  end

  subgraph Exora Cloud
    API[API Service<br/>business logic · access control]
    WK[Background Worker<br/>reports · ETA · notifications · reminders]
    DB[(PostgreSQL<br/>orders · events · trace)]
    Q[(Redis<br/>job queues · real-time)]
    S[(Object Storage<br/>photos · documents · PDFs)]
  end

  subgraph External Services
    AI[AI / LLM Service]
    COM[Email · WhatsApp · SMS]
  end

  W --> API
  M --> API
  API --> DB
  API --> Q
  API --> S
  Q --> WK
  WK --> DB
  WK --> AI
  WK --> COM
```

**Architectural principles**

| Principle | How Exora applies it |
|---|---|
| **Event-driven automation** | Every production update is saved as an event, and events trigger reports, ETA updates, alerts and reminders. |
| **Reliability** | A transactional outbox and retrying background jobs mean no update or report is lost or sent twice. |
| **Multi-tenancy** | Many exporters share the platform, and each exporter's data is strictly isolated. |
| **Offline-first mobile** | Workers can keep working without internet, and updates sync safely later. |
| **Security by design** | Role-based access, encryption in transit and at rest, audit logs and private file storage. |
| **Modularity** | Clear modules (orders, vendors, reporting, delivery promise, payments, trace, verification) that can grow independently. |
| **Observability** | Structured logging, metrics and alerts across the API and background jobs. |

**Roles and access:** owner, manager, supervisor, worker, vendor admin, vendor worker, buyer admin, buyer viewer, QC agent and platform admin. Each role sees and does only what it needs.

---

## 12. Technology Stack

| Layer | Technology |
|---|---|
| Web application | **Next.js** (React), Tailwind CSS |
| Mobile application | **React Native** with **Expo**, run in Expo Go |
| Backend API | Node.js with **NestJS**, REST + real-time updates |
| Database | **PostgreSQL** with **Prisma ORM** and migrations |
| Background jobs | BullMQ on Redis |
| AI | Large language model (Claude API) with structured outputs and validation |
| Storage | S3-compatible object storage |
| Messaging | Email provider, WhatsApp Business Platform, SMS gateway |
| Language | **TypeScript** across web, mobile and backend |
| DevOps | Docker, GitHub Actions (CI/CD), managed cloud services |

---

## 13. Competitive Landscape and the Gap We Fill

Nineteen existing solutions were studied across five groups:

| Group | Examples | Limitation for Sialkot exporters |
|---|---|---|
| Status quo | WhatsApp, Excel | No structure, no visibility, no automation |
| General ERP / MRP | Odoo, SAP Business One, Zoho, Katana, MRPeasy, Fishbowl | Built for internal operations. Costly setup. No worker-friendly app. Don't serve buyers. |
| Task management | monday.com, Trello, Asana | Generic boards. No production quantities, lots or vendors. |
| Apparel ERP / PLM | WFX, BlueCherry, Centric PLM | Enterprise-focused, expensive, apparel only |
| Quality and traceability | Inspectorio, QIMA, TrusTrace, Retraced, Sourcemap, Infor Nexus | Brand-driven. Push data collection onto suppliers. Don't protect the exporter's network. |

**Where Exora is different**

| Exora | Typical alternatives |
|---|---|
| Built **from the exporter's side**, and also serves the buyer | Built either for internal operations or for brands |
| Covers **outside vendors and workshops** | Mostly in-house production only |
| **Urdu, offline, low-literacy** worker app | Desktop-first or English-only |
| **Automatic AI buyer reports** with numeric safeguards | Manual updates |
| **ETA with confidence** and early risk alerts | Static due dates |
| **Verified business + private traceability** | Either full exposure or no traceability |
| Payments linked to production | Separate accounting |
| Sialkot product templates, self-service setup | Consultant-led implementation |

---

## 14. Scope

**In scope**
- Exporter web application, buyer portal and admin console
- Worker and vendor mobile app (Urdu / English, offline)
- Orders, lots, stages, vendors, QR tracking
- AI stage reports, order intake assistance and delay messages
- Delivery Promise Engine
- Payment milestone tracking and reminders
- Manual business verification
- Privacy-preserving, tamper-evident traceability
- Cloud deployment with CI/CD, monitoring and automated tests

**Out of scope**
- Processing payments or holding money (Exora **tracks** payments only)
- Full accounting, payroll or inventory costing
- Customs filing and government portal integration
- RFID or IoT hardware
- A buyer-sourcing marketplace

---

## 15. Success Metrics

| Area | Target |
|---|---|
| Adoption | ≥ 80% of a pilot exporter's active orders tracked in Exora within 4 weeks |
| Efficiency | ≥ 50% fewer status phone calls (self-reported) |
| Early warning | At-risk orders flagged ≥ 5 days before the promised date |
| Report quality | Buyer usefulness rating ≥ 4/5, with zero incorrect figures |
| Usability | Worker app System Usability Scale (SUS) score ≥ 70. New worker completes an update in under 30 seconds. |
| Prediction accuracy | ≈ 85% of orders finish by the engine's P85 date |
| Responsiveness | Buyer report generated within 2 minutes of a stage completing |
| Performance | API responses under 300 ms (p95) for normal use |

---

## 16. Project Roadmap

The project runs over one academic year in seven phases:

<p align="center">
  <img src="docs/assets/roadmap.svg" alt="Animated project progress timeline with seven phases" width="100%"/>
</p>

> **What this animation shows:** the seven phases from research to the final defence. **Green ✓** = done, **pulsing amber** = in progress now, **grey** = planned. The two **★ milestones** are the mid evaluation (after P3) and the final defence (after P6).

```mermaid
gantt
  title Exora development phases
  dateFormat  YYYY-MM-DD
  axisFormat  M%m
  section Foundation
  P0 Research & requirements      :p0, 2027-01-01, 45d
  P1 Foundation & infrastructure  :p1, after p0, 30d
  section Core
  P2 Orders, lots & worker app    :p2, after p1, 60d
  P3 Automation, AI & delivery engine :p3, after p2, 45d
  section Completion
  P4 Trust, traceability & payments :p4, after p3, 45d
  P5 Intelligence & hardening     :p5, after p4, 45d
  P6 Pilot, evaluation & defence  :p6, after p5, 60d
```

| Phase | Focus | Milestone |
|---|---|---|
| **P0** | Field research with exporters, requirements, competitor analysis | Proposal / SRS |
| **P1** | Platform foundation, authentication, database, cloud and CI/CD | Design document |
| **P2** | Orders, lots, QR tags, vendor network, offline worker app | Working production tracking |
| **P3** | AI stage reports, Delivery Promise Engine, buyer portal | **Mid-term evaluation** |
| **P4** | Traceability, business verification, payment tracking, WhatsApp | Buyer-ready platform |
| **P5** | Learning ETA model, AI order intake, security and performance hardening | Testing document |
| **P6** | Pilot with real Sialkot exporters, measurement and refinement | **Final defence** |

---

## 17. Expected Impact

- **For exporters:** less time chasing updates, fewer missed deadlines, better control over vendors and payments, and a professional image with buyers.
- **For workers and vendors:** a simple tool built for them, clear task lists, and recognition of their work.
- **For buyers:** confidence, transparency and fewer surprises, from verified suppliers.
- **For Sialkot's industry:** a step toward digital, traceable and trusted supply chains, which international markets increasingly expect for labour compliance and due diligence.

---

## 18. Project Status

| Item | Status |
|---|---|
| Problem research and requirements | ✅ Documented |
| Product, architecture and design documentation | ✅ Complete |
| Web application and mobile app setup | ✅ Initialised |
| Backend, database and core modules | 🔄 In progress |
| AI reporting and Delivery Promise Engine | ⏳ Planned |
| Pilot with exporters | ⏳ Planned |

---

## 19. Documentation

Detailed project documentation is in the [`docs/`](docs) folder:

| Document | Description |
|---|---|
| [Product Requirements](docs/PRD.md) | Problem, goals, personas, user journeys and requirements |
| [Features](docs/FEATURES.md) | Complete feature catalogue with priorities and acceptance criteria |
| [Development Phases](docs/PHASES.md) | One-year plan with deliverables for each phase |
| [Architecture](docs/ARCHITECTURE.md) | System design, cloud infrastructure and automation flow |
| [Data Model](docs/DATA_MODEL.md) | Database entities and relationships |
| [API Design](docs/API.md) | Endpoints and domain events |
| [Design](docs/DESIGN.md) | UX principles, screens and design system |
| [AI Reporting](docs/AI_REPORTING.md) | AI reports, safeguards and evaluation |
| [Delivery Promise Engine](docs/DELIVERY_PROMISE_ENGINE.md) | ETA prediction and delay risk |
| [Traceability & Privacy](docs/TRACEABILITY_PRIVACY.md) | Privacy-preserving traceability design |
| [Security](docs/SECURITY.md) | Threat model, access control and security controls |
| [Testing](docs/TESTING.md) | Testing strategy and quality gates |
| [Competitors](docs/COMPETITORS.md) | Competitor study and feature comparison |
| [Decisions](docs/DECISIONS.md) | Architecture decision records |
| [Glossary](docs/GLOSSARY.md) | Domain terms in English and Urdu |

---

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo.png">
  <img src="docs/assets/logo.png" alt="Exora logo" width="140">
</picture>

**Exora**: bringing visibility, automation and trust to Sialkot's export industry.

*Final Year Project · BSSE-FYP-F26-013*

</div>
