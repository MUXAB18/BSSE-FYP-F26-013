# AGENTS.md: rules for AI coding assistants (whole repo)

This repo is **Exora** (Export + aura). It is a Final Year Project (BSSE-FYP-F26-013): an order tracking, automation and traceability platform for Sialkot exporters. Read this file first, then the docs listed below that relate to your task.

The app-level files `apps/web/AGENTS.md` (Next.js) and `apps/mobile/AGENTS.md` (Expo) **take precedence for framework-specific rules**. Both frameworks are newer than most training data, so read the versioned docs they point to before writing framework code.

## 1. Read before coding

| If you are working on… | Read |
|---|---|
| Anything | [docs/PRD.md](docs/PRD.md) (what and why), [docs/GLOSSARY.md](docs/GLOSSARY.md) (names) |
| Picking or scoping work | [docs/FEATURES.md](docs/FEATURES.md) (feature IDs, priority, acceptance criteria), [docs/PHASES.md](docs/PHASES.md) (current phase) |
| Backend, folders, infra | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DECISIONS.md](docs/DECISIONS.md) |
| Database / Prisma | [docs/DATA_MODEL.md](docs/DATA_MODEL.md) |
| Endpoints, events | [docs/API.md](docs/API.md) |
| UI (web or mobile) | [docs/DESIGN.md](docs/DESIGN.md) |
| LLM features | [docs/AI_REPORTING.md](docs/AI_REPORTING.md) |
| ETA / risk | [docs/DELIVERY_PROMISE_ENGINE.md](docs/DELIVERY_PROMISE_ENGINE.md) |
| Buyer views, trace, vendors | [docs/TRACEABILITY_PRIVACY.md](docs/TRACEABILITY_PRIVACY.md), [docs/SECURITY.md](docs/SECURITY.md) |
| Linked accounts, automations, n8n | [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) |
| Analytics, dashboards, metric formulas, insights | [docs/ANALYTICS.md](docs/ANALYTICS.md) |
| Security review, hardening, health checks | [docs/SECURITY_REPORT.md](docs/SECURITY_REPORT.md), [docs/SECURITY.md](docs/SECURITY.md) |
| Deploying, operating, on-call, what is not built yet, measured performance | [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md), [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/RUNBOOK.md](docs/RUNBOOK.md), [docs/NODE_CATALOG.md](docs/NODE_CATALOG.md) |
| Tests | [docs/TESTING.md](docs/TESTING.md) |

## 2. Stack (decided)

- npm workspaces monorepo: `apps/*`, `packages/*`.
- `apps/web`: Next.js 16 (App Router) + Tailwind 4. Exporter, buyer and admin UIs. It talks to the API and never accesses the DB directly. On Vercel the API and worker bursts run inside this app (ADR-046).
- `apps/mobile`: **React Native + Expo (SDK 58), run in Expo Go**, Expo Router in `src/app/`. Worker/vendor app.
- `apps/api` *(started)*: NestJS (Fastify) REST. Auth, team and invites, reports, deliveries and channels so far. `apps/worker` *(started)*: outbox relay, BullMQ adapter, fake providers. Run both with `tsx` (no build step yet).
- `packages/db` *(started)*: **Prisma 7** with the pg driver adapter. `schema.prisma` + `prisma/migrations/` are the database source of truth.
- `packages/shared` *(started)*: zod schemas, types, state machines, permissions, i18n strings.
- `packages/domain` *(started)*: pure logic. Report validator and message builder so far; DPE, hash chain and payment rules still live in `apps/web/src/lib/domain` until moved. No I/O.
- `packages/ai` *(planned)*: LLM gateway, prompts, fact packs, validators.

## 3. Hard rules

1. **Tenant isolation:** every DB access to tenant data goes through the tenant-scoped Prisma client in `packages/db`. Never write a query without `org_id`.
2. **Buyer privacy:** buyer-facing endpoints, share links and LLM fact packs use the **buyer projection** (allow-list). Never expose vendor real names or contacts, or any worker data, unless disclosure allows it.
3. **LLM numbers:** the LLM never writes numbers. Facts are placeholders rendered by code, and validators must pass. See AI_REPORTING.md.
4. **No external calls in HTTP requests.** LLM, email, WhatsApp and SMS go through queue jobs, which must be idempotent.
5. **Append-only:** `progress_events` and `trace_events` are never updated or deleted. Corrections are new events.
6. **Expo Go only:** in `apps/mobile`, use only libraries bundled in Expo Go, installed with `npx expo install`. No `ios/` or `android/` folders, no custom native modules. If a feature needs native code, do it on the server or flag it.
7. **Prisma migrations:** change the DB only by editing `schema.prisma` and running `npx prisma migrate dev --name <change>`. Commit the generated migration. Never edit a migration that is already merged. Deploy with `prisma migrate deploy`. Raw SQL (RLS, check constraints, triggers) goes in a `--create-only` migration.
8. **Validation:** zod schemas from `packages/shared` on every input. Never return Prisma models directly; map them to DTOs.
9. **i18n:** no hard-coded UI strings in the worker app. Add both `en` and `ur` keys.
10. **Secrets:** never commit `.env`. Mobile env vars (`EXPO_PUBLIC_*`) are public, so never put secrets in them. Use fake providers (`PROVIDERS=fake`) in dev and tests.
11. **Don't delete or overwrite** existing files or docs without being asked. Add to them.

## 4. Workflow

1. Find the feature ID in `docs/FEATURES.md` (e.g. `F-ORD-03`). If none fits, propose adding one.
2. Check the acceptance criteria and the current phase in `docs/PHASES.md`.
3. Implement with tests (see `docs/TESTING.md` → Definition of Done).
4. Update the docs in the **same change**: feature status, API, data model, and any new ADR.
5. Commit message: `type(F-XXX-NN): summary`, e.g. `feat(F-WRK-04): offline sync queue`.

## 5. Commands

```bash
npm install                       # root, installs all workspaces
npm run dev:web                   # Next.js dev server
npm run dev:mobile                # Expo dev server → scan the QR with Expo Go
npm run lint:web
# apps/mobile: npx expo install <pkg> · npx expo lint · npx tsc --noEmit
npm run dev:api · npm run dev:worker      # needs DATABASE_URL in .env (see .env.example); PROVIDERS=fake
npm run db:deploy · npm run db:seed · npm run db:generate · npm run db:check   # db:check tests DATABASE_URL and DIRECT_URL (Neon: docs/ARCHITECTURE.md 9.5)
npm run test:server · npm run typecheck:server   # tests need a *_test Postgres (TEST_DATABASE_URL)
# Linked accounts need ENCRYPTION_KEY; worker CONNECTORS=fake (default) or live. See docs/INTEGRATIONS.md.
# Every API route needs @Public, @UserOnly or @Requires(permission) (deny by default). API needs JWT_SECRET in .env.
# New migration: edit schema.prisma, then `npx prisma migrate dev --name <change>` in packages/db (interactive terminal)
```

## 6. Naming

- DB: `snake_case` (via Prisma `@map`). TS: `camelCase` fields, `PascalCase` types and Prisma models.
- Use the domain terms in `docs/GLOSSARY.md` (Lot, LotStage, Vendor, BuyerLink, FactPack…). Don't invent synonyms.
- Feature folders are named after the domain (`orders`, `vendors`, `dpe`, `reporting`, `trace`, `payments`).
