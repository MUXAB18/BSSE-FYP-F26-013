# Architecture Decision Records (ADRs)

> Short records of important decisions. Add a new ADR instead of editing an accepted one. To change a decision, write a new ADR that supersedes the old one.
> Format: Context → Decision → Consequences. Status: `proposed` · `accepted` · `superseded by ADR-x`.

---

### ADR-001: TypeScript across the whole stack
- **Status:** accepted
- **Context:** Small team. Web, mobile and backend must share types and validation.
- **Decision:** TypeScript (strict) everywhere, in an npm-workspaces monorepo (already set up in the root `package.json`).
- **Consequences:** One language to learn and shared `packages/shared`. Python ML libraries aren't used; the DPE stays simple enough for TS.

### ADR-002: Next.js for web, React Native + Expo for mobile
- **Status:** accepted
- **Context:** The scaffolds already exist (`apps/web` Next.js 16, `apps/mobile` Expo SDK 58). Workers need a separate, simple mobile app.
- **Decision:** Keep both. Web serves the exporter, buyer and admin route groups. Mobile serves workers and vendors only.
- **Consequences:** Two UI codebases sharing logic through packages. Both frameworks are newer than most AI training data, so follow the `AGENTS.md` inside each app.

### ADR-003: NestJS modular monolith for the API, plus a separate worker process
- **Status:** proposed
- **Context:** Next.js route handlers could host the API, but long-running jobs, queues and module boundaries fit better in a dedicated backend. The defence asks for "industry-level" design.
- **Decision:** `apps/api` (NestJS, Fastify adapter) and `apps/worker` (BullMQ consumers) share `packages/*`.
- **Alternatives:** Next.js-only (simpler, weaker separation); microservices (too heavy for the team).
- **Consequences:** One more app to deploy. Clear module boundaries, and modules can be split out later.

### ADR-004: zod as the single schema language
- **Status:** accepted
- **Decision:** zod schemas in `packages/shared` are used for API DTOs, web forms, mobile forms and LLM structured outputs. OpenAPI is generated from them.

### ADR-005: PostgreSQL with Prisma ORM and Prisma Migrate
- **Status:** accepted (team decision, 2026-12-17)
- **Context:** Relational data with strong integrity needs, a team that needs a typed client and safe, versioned schema changes.
- **Decision:** PostgreSQL 16. **Prisma ORM** in `packages/db`: `schema.prisma` is the source of truth, and all schema changes go through `prisma migrate dev` locally, are committed to `prisma/migrations/`, and are applied with `prisma migrate deploy` in CI/CD. Tenant scoping is done with a Prisma Client extension. Features Prisma can't model (RLS, check constraints, partial indexes, triggers) are added as raw SQL inside Prisma migrations.
- **Alternatives:** Drizzle (more SQL control), TypeORM (the NestJS default, weaker types). Rejected in favour of Prisma's migrations and tooling.
- **Consequences:** The migration history is reviewable in PRs. Raw SQL migrations need extra care. Apps must not query the DB except through `packages/db`.

### ADR-006: Transactional outbox + BullMQ for automation
- **Status:** proposed
- **Context:** Automation must not lose events or double-send reports.
- **Decision:** Write the domain change and the outbox row in one transaction (a Prisma `$transaction`). A relay publishes to BullMQ. Jobs are idempotent and keyed by event ID.
- **Consequences:** Small delay (≤ 1–2 s). Reliable at-least-once delivery.

### ADR-007: SSE for real-time web updates
- **Status:** proposed
- **Decision:** Server-Sent Events + Redis pub/sub. WebSockets are not needed for one-way updates.

### ADR-008: Offline-first worker app with a command outbox
- **Status:** proposed
- **Decision:** `expo-sqlite` local store. Commands with client UUID idempotency keys. Additive progress events (no last-write-wins on totals).

### ADR-009: LLM through a gateway with fact packs and numeric guardrails
- **Status:** proposed
- **Decision:** Claude API behind `packages/ai`. The LLM gets fact packs and returns placeholders. Code renders the numbers, and validators gate the output. See [AI_REPORTING.md](AI_REPORTING.md).
- **Consequences:** No hallucinated numbers by construction. Reports are slightly less "free-form".

### ADR-010: JWT + rotating refresh tokens. Phone OTP + device PIN for workers.
- **Status:** proposed

### ADR-011: Containers. Budget cloud for the FYP, AWS as the reference architecture.
- **Status:** proposed
- **Decision:** Docker images for the API and worker. Deploy on a low-cost PaaS with managed Postgres/Redis/R2 for the pilot. Document the AWS target (ECS, RDS, ElastiCache, S3) with optional Terraform.

### ADR-012: Hash chain + optional timestamp anchoring instead of blockchain
- **Status:** proposed
- **Context:** Buyers need tamper-evidence. Exporters need privacy.
- **Decision:** A per-order SHA-256 hash chain with salted commitments for private fields. Optionally, a daily Merkle-root anchor to a public timestamp service.
- **Consequences:** Tamper-evident and cheap, with no business data on public ledgers. The trust model is explained in [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md).

### ADR-013: The worker app runs in Expo Go (no custom native code)
- **Status:** accepted (team decision, 2026-12-17)
- **Context:** The team wants the fastest development loop without Android Studio/Xcode or native build setup, and testers should be able to open the app by scanning a QR code.
- **Decision:** The mobile app is React Native + Expo and runs in **Expo Go**. Only libraries whose native code is bundled in Expo Go may be used, installed with `npx expo install`. Folder structure follows Expo Router (`apps/mobile/src/app/`), as described in [ARCHITECTURE.md §2.1](ARCHITECTURE.md#21-mobile-app-structure-appsmobile-react-native--expo-expo-go).
- **Consequences:**
  - Remote push notifications are not available on Android in Expo Go. Use in-app alerts plus WhatsApp/SMS (F-WRK-08). F-NTF-03 becomes Could.
  - On-device speech recognition and face blurring move to the server.
  - The camera (QR + photos), SQLite, secure store, image manipulation and audio recording are available.
  - If the pilot needs a standalone install, EAS Build can package the same code as an APK without code changes.

### ADR-014: Manual business verification (the chamber has no API)
- **Status:** accepted (team decision, 2026-12-17)
- **Context:** The Sialkot Chamber of Commerce & Industry offers no API, so automated membership checks aren't possible.
- **Decision:** Verification is a manual workflow in the platform. The exporter uploads documents, and a platform admin completes a recorded checklist. When in doubt, the admin confirms with the chamber by phone or email and logs it. No verification-provider abstraction or chamber integration is built.
- **Consequences:** It is simple and honest about what "Verified" means: the badge says it was reviewed by the Exora team against the chamber certificate, with a date. It needs admin time per exporter, which is acceptable at pilot scale. It is re-checked yearly (F-VER-05).
