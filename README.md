<div align="center">

# Exora

### Order tracking, automation and traceability for Sialkot exporters

*Exora = **Ex**port + a**ura***

![Status](https://img.shields.io/badge/status-in%20development-orange)
![FYP](https://img.shields.io/badge/FYP-BSSE--FYP--F26--013-blue)
![Next.js](https://img.shields.io/badge/web-Next.js%2016-black?logo=nextdotjs)
![Expo](https://img.shields.io/badge/mobile-React%20Native%20%2B%20Expo%20Go-000020?logo=expo)
![Prisma](https://img.shields.io/badge/db-Prisma%20%2B%20PostgreSQL-2D3748?logo=prisma)
![TypeScript](https://img.shields.io/badge/lang-TypeScript-3178C6?logo=typescript&logoColor=white)

[Problem](#-the-problem) · [Solution](#-what-exora-does) · [Features](#-key-features) · [Architecture](#-architecture) · [Getting started](#-getting-started) · [Docs](#-documentation) · [Roadmap](#-roadmap)

</div>

---

## 📌 The problem

Sialkot is one of Pakistan's biggest export hubs. Mid-size exporters there make footballs, sports goods, leather goods, boxing gloves, custom clothing and surgical instruments. Most of them still run orders like this:

- Orders come in and are coordinated over **WhatsApp and Instagram** chats, voice notes and Excel sheets.
- Nobody knows **where a product is** or **how much work is done** without phoning the floor or the vendor.
- Many stages (cutting, printing, stitching, packing) go to **outside vendors and workshops**, and that work can't be seen until it comes back.
- **Buyers don't get timely, structured reports**, and delivery dates slip without warning.
- Payments (advance, balance, LC) are tracked separately from production.
- Foreign buyers can't easily check that a small exporter is a **real, verified business**.

## 💡 What Exora does

Exora replaces chat-based order management with one system that the exporter, the workers and the buyer all use:

| For | Exora gives |
|---|---|
| 🏭 **Exporters** | One place for orders → lots → stages, including outsourced vendors. Live dashboards, delivery promises, risk alerts and payment tracking. |
| 👷 **Workers and vendors** | A very simple **Urdu/English mobile app**: scan the QR on a lot, enter the count, take a photo, done. It works offline. |
| 🌍 **Buyers** | Live, verifiable order tracking and **automatic AI-written progress reports** at every stage, from a **chamber-verified** exporter. |

## ✨ Key features

- **Orders, lots and stages:** split an order into lots (e.g. 5,000 balls → 10 × 500), print QR tags, and assign each stage to an in-house section or an outside vendor.
- **Worker app:** big buttons, Urdu first, at most 3 taps per update, offline sync, built with React Native and run in Expo Go.
- **AI stage reports:** when a stage or chunk finishes, an LLM writes a short buyer update and Exora sends it by email, WhatsApp or the portal. All numbers come from the database, not the LLM, and a validator checks every report.
- **Delivery Promise Engine:** predicts the ship date with a confidence range (P50/P85), recalculates it on every update, and warns early when an order is at risk, naming the stage or vendor causing the delay.
- **Payment tracking:** advance, balance and LC milestones shown next to actual production ("80% produced, balance not received").
- **Business verification:** exporters upload their Chamber of Commerce certificate and other documents, and the Exora admin team checks them against a recorded checklist. Buyers then see a **Verified** badge.
- **Privacy-preserving traceability:** buyers can verify the full, tamper-evident history of an order, while the exporter's vendors appear under pseudonyms ("Stitching Unit B · Sialkot"), so buyers can't go around the exporter.

## 🏗 Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Web app<br/>Next.js<br/>exporter · buyer · admin]
    M[Worker app<br/>React Native + Expo Go<br/>offline-first]
  end
  subgraph Cloud
    API[API<br/>NestJS]
    WK[Background worker<br/>BullMQ jobs]
    PG[(PostgreSQL<br/>via Prisma)]
    RD[(Redis<br/>queues)]
    S3[(Object storage<br/>photos · documents)]
  end
  subgraph External
    LLM[LLM API]
    MSG[Email · WhatsApp · SMS]
  end
  W --> API
  M --> API
  API --> PG
  API --> RD
  RD --> WK
  WK --> PG
  WK --> LLM
  WK --> MSG
  API --> S3
```

Every production update is saved as an event. These events drive the automation: they update the ETA, trigger buyer reports, send payment reminders and extend the trace history. See [ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design.

## 🧰 Tech stack

| Layer | Technology |
|---|---|
| Web | Next.js 16 (App Router), React 19, Tailwind CSS 4 |
| Mobile | React Native + Expo SDK 58, Expo Router, run in **Expo Go** |
| API *(planned)* | NestJS, REST + Server-Sent Events, OpenAPI |
| Database *(planned)* | PostgreSQL with **Prisma ORM** and Prisma Migrate |
| Jobs *(planned)* | BullMQ on Redis, transactional outbox |
| AI *(planned)* | Claude API through a gateway with structured output and validators |
| Validation | zod schemas shared across web, mobile and API |
| Infra | Docker, GitHub Actions, managed Postgres/Redis, S3-compatible storage |
| Language | TypeScript everywhere (npm workspaces monorepo) |

## 📁 Project structure

```
BSSE-FYP-F26-013/
├── apps/
│   ├── web/          # Next.js: exporter dashboard, buyer portal, admin console
│   ├── mobile/       # React Native + Expo (Expo Go): worker / vendor app
│   ├── api/          # (planned) NestJS REST API
│   └── worker/       # (planned) background jobs: reports, ETA, notifications
├── packages/
│   ├── db/           # (planned) Prisma schema, migrations, seed
│   ├── shared/       # (planned) zod schemas, types, permissions, i18n
│   ├── domain/       # (planned) delivery promise engine, hash chain, payment rules
│   └── ai/           # (planned) LLM gateway, prompts, validators
├── docs/             # product and engineering documentation
├── AGENTS.md         # rules for AI coding assistants
└── package.json      # npm workspaces root
```

## 🚀 Getting started

### Prerequisites

- **Node.js 20+** and npm
- The **Expo Go** app on an Android or iOS phone (for the worker app)
- *(Later)* Docker, for PostgreSQL, Redis and object storage in local development

### Install and run

```bash
# clone
git clone https://github.com/MUXAB18/BSSE-FYP-F26-013.git
cd BSSE-FYP-F26-013

# install all workspaces
npm install

# web app → http://localhost:3000
npm run dev:web

# mobile app → scan the QR code with Expo Go
npm run dev:mobile
```

> If your phone and computer are not on the same Wi-Fi network, start the mobile app with `npx expo start --tunnel` inside `apps/mobile`.

### Available scripts

| Command | What it does |
|---|---|
| `npm run dev:web` | Start the Next.js dev server |
| `npm run build:web` | Production build of the web app |
| `npm run lint:web` | Lint the web app |
| `npm run dev:mobile` | Start the Expo dev server (open with Expo Go) |
| `npm run android` / `npm run ios` | Open the mobile app on a connected device or emulator |

## 📚 Documentation

All project documentation is in [`docs/`](docs). Start with the PRD.

| Document | Contents |
|---|---|
| [PRD](docs/PRD.md) | Problem, goals, personas, user journeys, requirements |
| [FEATURES](docs/FEATURES.md) | Feature catalogue with IDs, MoSCoW priority and acceptance criteria |
| [PHASES](docs/PHASES.md) | One-year development phases, deliverables and order |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | System design, folder structure, cloud deployment, automation flow |
| [DATA_MODEL](docs/DATA_MODEL.md) | Database entities and relationships (Prisma / PostgreSQL) |
| [API](docs/API.md) | REST conventions, endpoints, domain events |
| [DESIGN](docs/DESIGN.md) | UX principles, screens, design tokens, Urdu/RTL |
| [AI_REPORTING](docs/AI_REPORTING.md) | AI reports, guardrails, order extraction, evaluation |
| [DELIVERY_PROMISE_ENGINE](docs/DELIVERY_PROMISE_ENGINE.md) | ETA prediction and delay risk |
| [TRACEABILITY_PRIVACY](docs/TRACEABILITY_PRIVACY.md) | Privacy-preserving traceability and the hash chain |
| [SECURITY](docs/SECURITY.md) | Threat model, role permissions, security controls |
| [TESTING](docs/TESTING.md) | Test strategy, CI gates, Definition of Done |
| [COMPETITORS](docs/COMPETITORS.md) | 19 competitors, feature matrix, the gap Exora fills |
| [DECISIONS](docs/DECISIONS.md) | Architecture decision records |
| [GLOSSARY](docs/GLOSSARY.md) | Domain terms in English and Urdu |

## 🗺 Roadmap

| Phase | Focus | Milestone |
|---|---|---|
| P0 | Research with exporters, requirements, competitor analysis | Proposal / SRS |
| P1 | Foundation: monorepo, auth, Prisma, CI/CD, cloud staging | Design document |
| P2 | Orders, lots, QR tags, vendors, offline worker app | — |
| P3 | AI stage reports, Delivery Promise Engine v1, buyer portal | **Mid evaluation** |
| P4 | Traceability, verification, payment tracking, WhatsApp | — |
| P5 | Smarter ETA (Monte Carlo), AI order intake, hardening | Testing document |
| P6 | Pilot with real exporters, evaluation | **Final defence** |

Details are in [PHASES.md](docs/PHASES.md).

**Current status:** P0 / P1. The web and mobile apps are scaffolded and the project documentation is complete. The backend is next.

## 🤝 Contributing

1. Pick a feature ID from [FEATURES.md](docs/FEATURES.md) (e.g. `F-ORD-03`).
2. Create a branch: `feat/F-ORD-03-split-lots`.
3. Follow the Definition of Done in [TESTING.md](docs/TESTING.md).
4. Use commit messages like `feat(F-ORD-03): split order line into lots`.
5. Update the docs in the same pull request.

AI coding assistants should read [AGENTS.md](AGENTS.md) first.

## 🎓 About

Exora is a **Final Year Project** for the Bachelor of Science in Software Engineering (BSSE), project ID **BSSE-FYP-F26-013**.
