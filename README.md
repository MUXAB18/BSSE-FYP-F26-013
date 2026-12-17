# Exora

**An order tracking, automation and traceability platform for Sialkot exporters.**
Final Year Project, BSSE-FYP-F26-013. Exora = Export + aura.

Mid-size Sialkot exporters of footballs, sports goods, leather goods, boxing gloves, custom clothing and surgical instruments run orders on WhatsApp and Instagram. They can't see where a product is, how much is done, or what is happening at their outside vendors, and buyers don't get timely reports. Exora gives:

- **Exporters:** one system for orders → lots → stages, including outsourced vendors, plus delivery promises and payment tracking.
- **Workers and vendors:** a very simple Urdu/English mobile app (QR scan → count → photo → done), offline-first.
- **Buyers:** live, verifiable traceability and automatic LLM-written stage reports, from a chamber-verified exporter, without exposing the exporter's vendor network.

## Repository

```
apps/web       Next.js 16 + Tailwind 4: exporter, buyer and admin web app
apps/mobile    React Native + Expo (SDK 58), run in Expo Go: worker/vendor app
apps/api       (planned) NestJS API
apps/worker    (planned) background jobs (reports, ETA, notifications)
packages/db    (planned) Prisma ORM schema, migrations, seed
packages/*     (planned) shared schemas, domain logic, AI gateway
docs/          product and engineering docs (start here)
```

## Docs

| Doc | What's inside |
|---|---|
| [PRD](docs/PRD.md) | Problem, goals, personas, journeys, requirements |
| [FEATURES](docs/FEATURES.md) | Feature catalogue with IDs, MoSCoW, acceptance criteria |
| [PHASES](docs/PHASES.md) | One-year development phases, deliverables and order |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | System design, folders, cloud, automation flow |
| [DATA_MODEL](docs/DATA_MODEL.md) | Database entities (Prisma / PostgreSQL) |
| [API](docs/API.md) | REST conventions, endpoints, domain events |
| [DESIGN](docs/DESIGN.md) | UX principles, screens, design tokens, Urdu/RTL |
| [AI_REPORTING](docs/AI_REPORTING.md) | LLM reports, guardrails, order extraction, evaluation |
| [DELIVERY_PROMISE_ENGINE](docs/DELIVERY_PROMISE_ENGINE.md) | ETA prediction and risk |
| [TRACEABILITY_PRIVACY](docs/TRACEABILITY_PRIVACY.md) | Privacy-preserving traceability, hash chain |
| [SECURITY](docs/SECURITY.md) | Threat model, RBAC matrix, controls |
| [TESTING](docs/TESTING.md) | Test strategy, CI gates, Definition of Done |
| [COMPETITORS](docs/COMPETITORS.md) | 19 competitors, feature matrix, gap we fill |
| [DECISIONS](docs/DECISIONS.md) | Architecture decision records |
| [GLOSSARY](docs/GLOSSARY.md) | Domain terms (EN/UR) |

AI assistants: see [AGENTS.md](AGENTS.md).

## Getting started

```bash
npm install
npm run dev:web       # http://localhost:3000
npm run dev:mobile    # scan the QR code with the Expo Go app
```
