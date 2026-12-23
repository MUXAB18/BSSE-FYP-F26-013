# Email integration (Gmail, Outlook, SMTP)

Lets a company link its own mailboxes and send email from Exora: one-off messages, templates, bulk sends, scheduled sends, and automatic mail from automations and workflows. Features: F-EML-01 to F-EML-08 in [FEATURES.md](FEATURES.md). Decision: ADR-036 in [DECISIONS.md](DECISIONS.md). Builds on [INTEGRATIONS.md](INTEGRATIONS.md) (linked accounts) and [WORKFLOW_ENGINE.md](WORKFLOW_ENGINE.md).

Status: **plan written, nothing built yet** (this file is updated at the end of each phase; §9 is the live status).

## 1. What the audit found (so nothing is built twice)

Exora is not a generic CRM: it is an order-tracking platform for exporters, and a large part of what was asked for already exists. The work is to extend it, not to add a second mailbox system.

| Already in the repo | Where | What this work does with it |
|---|---|---|
| Linked accounts with AES-256-GCM secrets bound to the row (`connections`) | `packages/db/src/secrets.ts`, `apps/api/src/connections.service.ts` | **Reused as the mailbox store.** Gmail and SMTP are already `connections`. Outlook becomes a new provider on the same table. |
| Google sign-in (`gmail.send` only), token exchange, refresh, 400/day cap | `apps/worker/src/connectors/live.ts` | Reused. Adds revocation on disconnect and PKCE. |
| SMTP sender and a `verify()` health check (nodemailer) | same | Reused. |
| MIME builder with safe headers, plain and HTML parts, attachments | `apps/worker/src/connectors/email.ts` | Reused for Gmail. |
| Signed OAuth `state`, outbox, relay, queue port (BullMQ or in-memory), worker | `apps/api/src/security.ts`, `apps/worker/src/relay.ts` | Reused. State gets a single-use check and a user binding (§4). |
| Daily send caps per account | `apps/worker/src/quota.ts` | Reused. Outlook gets one. |
| Classic automation rules (`when event, if conditions, then steps`), `send_message` step | `apps/worker/src/automation.ts` | Gets a new `send_email` step that queues a message instead of sending inline. |
| Workflow engine with connector nodes and order events from database triggers | `packages/workflow` | Gets one connector operation, `email.send`. This is where "order shipped, send email" can really live. |
| Tenant client, row-level security pattern, audit log, permissions map, in-memory rate limiter | `packages/db`, `apps/api/src/audit.ts`, `packages/shared/src/permissions.ts` | Reused. |
| Automation console at `/automation`, signed in with Clerk, wired to the API through `/api/exora` | `apps/web/src/features/automation` | **Where the screens go** (§3, decision D1). |

**Not in the repo** (this is the new work): Outlook / Microsoft Graph; email templates; a message log and send queue with retry, scheduling and bulk; per-user mailboxes and a default account; a "send email" screen; email activity history; an email step in automations and workflows.

**Baseline before any change** (recorded 2026-12-22): `typecheck:server` clean; `apps/api` 213 tests passed; `apps/worker` 71 passed, 1 skipped; against a real Postgres.

## 2. Spec to repo mapping

| Asked for | How it is done here |
|---|---|
| EmailIntegration | `connections` row, provider `gmail` / `outlook` / `email_smtp`, plus `owner_user_id`, `is_default`, `sender_name` |
| EmailTemplate | new table `email_templates` |
| EmailLog and EmailQueue | **one table**, `email_messages`: the log row is also the queue entry (`status`, `attempts`, `next_attempt_at`, a lease). Two tables for one thing would drift. |
| EmailAutomation | no new table: a `send_email` step in an automation (`automations.actions`) and an `email.send` workflow node. Both already have triggers, conditions, run records and idempotency. |
| EmailWebhookEvent | **not built**, see §8. |
| EmailIntegrationModule, providers, OAuthService, EmailSendingService, TemplateService, QueueService, ActivityService | `apps/api/src/email/*` (API side) and `apps/worker/src/email/*` (dispatcher) plus connector methods in `connectors/live.ts`. NestJS modules are not used for these; the API registers plain providers in `app.ts`, as every other service does. |

## 3. Decisions, and where this departs from the request

**D1. The screens go in the Exora app's Settings and Email pages, not on a customer profile. (Revised: the first plan put them in the automation console.)** The follow-up requirement was that ordinary company staff connect their own mailbox, and the console is administrator-only (ADR-035), so the screens are in the exporter app: **Settings → Email** (connect and manage mailboxes) and **Email** in the side menu (Write, Activity, Templates, Automatic emails). They sign in with Clerk like the rest of the app. The demo workspace has no Clerk session and cannot reach the API, so there those pages say "Sign in to use email" and nothing is faked. The exporter app (`/crm`, `/connections`, customer pages) runs on an in-browser demo store; its customers have no database ids and it makes no API calls (F-INT-06 is still `todo`). A "Send email" button there could not send a real email. The console is the one UI that talks to the real API. So: `/automation/email/*` (Accounts, Compose, Templates, Activity). Compose takes a customer picked from the API, so the same compose component can be mounted on a real customer page when that page is wired.

**D2. Mailboxes can be personal or shared.** `owner_user_id` set: only that person can send through it (and see its secrets, which nobody can). `null`: shared by the company. A person can use their own mailboxes and the shared ones, never another person's. Automations may use shared mailboxes, or the personal mailbox of the person who created the automation.

**D3. Email permissions are separate from automation permissions.** New: `email.accounts` (connect and manage own mailboxes), `email.send`, `email.templates`, `email.read` (activity), `email.manage` (company-wide: shared mailboxes, everyone's activity). Owners and managers hold them. They are **not** on the administrator-only list, so the API allows a company owner. The console's own gate (ADR-035) still decides who can open the console screens; that is unchanged.

**D4. Sending is always a queue job.** An HTTP request writes an `email_messages` row (and an audit row) in one transaction and returns `202`. A worker loop claims due rows with `FOR UPDATE SKIP LOCKED`, takes a short lease, calls the provider, and records the result. Scheduling, retry backoff and crash recovery are all `next_attempt_at` and the lease. No Redis is required, and none of this duplicates the BullMQ path used by reports.

**D5. "Accepted" is the best truth we have.** Gmail, Graph and SMTP all answer "I took it". None says "it arrived". The statuses are `queued`, `sending`, `accepted`, `failed`, `cancelled`, as asked. There is no `delivered` and no `opened`: nothing reliable produces them with send-only permissions.

**D6. A crash during a send fails safe against duplicates.** If a worker dies while a provider call is in flight we cannot know whether it went out. That message is marked `failed` with "Outcome unknown, check the Sent folder before retrying" and waits for a person to press Retry. We choose a visible failure over a silent duplicate.

**D7. Minimum permissions.** Gmail: `gmail.send`, `openid`, `email`. Outlook: `Mail.Send`, `User.Read`, `offline_access`, `openid`, `email`, `profile`. Nothing reads a mailbox.

**D8. Zero-technical-knowledge flow.** People see only "Connect Your Email" with *Continue with Google* and *Continue with Microsoft*. Google's or Microsoft's own page does the sign-in and the permission; the person is sent back to Settings → Email and the page finishes the connection by itself. Nobody types a key, secret, token, host or port. A four-step strip (choose, sign in, allow, connected) shows where they are. **Send test email** is on every connected mailbox.

**D9. Custom SMTP is administrator-only.** Creating an SMTP mailbox needs `email.manage` (company owner), and the form is a collapsed "Advanced: connect a mail server" section that other roles never see. The API refuses it for anyone else, not just the screen. SMTP passwords are stored encrypted and never returned. The worker refuses private and loopback hosts unless `SMTP_ALLOW_PRIVATE=1` **and** `NODE_ENV` is not `production`.

**D10. Plain-language problems.** Every account, message and rule DTO carries `issue { message, action, actionLabel }` written for a non-technical reader ("Your Gmail connection needs to be refreshed. Please reconnect your account."), built in `packages/shared/src/email-issues.ts`. The provider's raw text (`detail`) is returned only to callers with `email.manage`. A sentence is never built from provider text, and a test checks that no technical word (token, OAuth, 401, Prisma, stack) reaches the plain message.

**D11. A mailbox that stops working is noticed without anyone sending.** The worker schedules a `connection.check` for every established mailbox that has not been checked for 6 hours (`EMAIL_HEALTH_MS`, default one pass every 10 minutes). A failed check marks it *needs attention*, writes one audit row (`email.account_needs_attention`, provider only) on the first failure, and the app shows a banner and a badge on the Email menu item with a **Reconnect** button. **No notification email is sent**: the only mailbox that could send it is the one that is broken. This is in-app only.

**D12. Drafts.** *Save Draft* writes an `email_messages` row with status `draft` (attachments kept, no recipients required). Drafts are private to their creator, never dispatched, can be edited and sent later or deleted. Sending a draft turns the same row into a queued message.

**D13. Automatic emails use the existing automation engine.** The builder (WHEN / THEN / EMAIL / ACCOUNT) saves an ordinary automation whose first action is `send_email {accountId, templateId, to}`; there is no second rules table. It needs `email.rules` (owner and manager). The API refuses a rule when the template uses a detail the event cannot fill in, when `to: "customer"` is asked of an event that carries no customer email, or when the mailbox is not usable by the rule's creator. Only events the engine really emits are offered: `report.approved`, `delivery.failed`, `delivery.delivered`. Of those only `report.approved` carries the customer's email, so only it can email the customer; the others can email a fixed address. New customer, new order, overdue payment and similar are shown as "coming soon" and cannot be chosen.

**D14. Dependencies are protected.** A template used by a rule cannot be deleted (409 with the rule's name). Removing a mailbox switches off every rule that sends from it (the rule shows "choose another mailbox"). A rule run records "Email queued for X. Its delivery shows in Email activity" and never "sent": delivery is told by the message row.

**D15. Honest status words on screen.** *Waiting to send*, *Sending…*, *Accepted by Gmail / Outlook / mail server*, *Didn't send*, *Cancelled*, *Draft*, *Scheduled*. The success message after a send says the provider accepted it and that Exora cannot see whether it reached the inbox.

## 4. Security design

- **Secrets.** Tokens and SMTP passwords stay in `connections.secret_enc` (AES-256-GCM, key from `ENCRYPTION_KEY`, ciphertext bound to the row id). The API never returns them; the DTO is an allow-list. Refreshed Microsoft tokens (which rotate) are saved back the same way.
- **OAuth.** `start` creates a pending row holding a PKCE verifier (encrypted) and returns a URL whose `state` is a signed, 10-minute token naming the pending row, the company and the person. The callback accepts a `state` **once** (the pending row moves from `awaiting_code` to `awaiting_finish`; a replay finds it already used) and does **not** link anything. The browser lands in the console, which calls `finish` as the signed-in person. `finish` refuses unless that person is the one who started it. This stops the classic attack where someone gets a victim to approve *their* link, which would attach the victim's mailbox to the attacker's company.
- **Tenant and user isolation.** Every query goes through `tenantClient`. `email_messages` and `email_templates` also have row-level security. The dispatcher sees other companies' queued rows only through one narrow system policy and acts on each inside that company's own transaction. A personal mailbox is checked against the caller on every use, including when an automation uses it.
- **Input.** zod on every body. Addresses checked and header-injection safe (the composer already refuses CR/LF). At most 50 recipients per message, 200 per bulk request. Attachments: at most 5 files and 3 MB in all, extension and type allow-list, executables refused. Template HTML is sanitised on save and on render (no scripts, event handlers or `javascript:` URLs).
- **Templates.** `{{variable}}` only, from a closed list per context. An unknown variable is refused when the template is saved; a missing value stops that send (no "Hello {{name}}"). Values are HTML-escaped in the HTML part.
- **Rate limits.** Per person: sends and bulk requests (in-memory sliding window, like sign-in). Per mailbox: the existing daily cap. Provider "slow down" answers (429, Retry-After) postpone the message instead of failing it.
- **Logging.** Tokens, passwords and message bodies are never logged. Audit rows record who, what and which ids, not content.
- **Disconnect.** Secrets are erased in the same request. Google tokens are revoked by a worker job whose payload is itself encrypted. Microsoft has no per-token revoke call; the screen says so and links where a person removes the app.

## 5. How a message travels

```
 compose / bulk / schedule ─┐
 automation send_email ─────┼─► POST (validates, renders template) ─► email_messages row (queued, next_attempt_at) + audit  ─► 202
 workflow email.send node ──┘                                                │
                                                                              ▼
              worker loop: claim due rows (SKIP LOCKED, lease) ─► open mailbox ─► refresh token if needed
                                                                              │
                   accepted ◄── provider took it ───┬─── permanent error ──► failed (reason shown)
                                                    ├─── auth error ───────► failed + mailbox "needs attention"
                                                    └─── slow down / 5xx ──► queued again, exponential backoff, at most 5 tries
```

## 6. Data model

All names `snake_case` in SQL. Migration `20261223120000_email_integration` (after `agents`).

- `connections`: `+ owner_user_id uuid null`, `+ is_default boolean`, `+ sender_name text null`; enum `connection_provider` gets `outlook`; partial unique index: one default per (company, owner).
- `email_templates`: `id, org_id, name, subject, body_html, body_text, created_by, created_at, updated_at`; unique `(org_id, lower(name))`.
- `email_messages`: ids and company; `connection_id`, `provider`, `from_address`, `from_name`; `to_addresses, cc_addresses, bcc_addresses text[]`, `reply_to`; `subject, body_html, body_text`; `status`; `attempts, max_attempts, next_attempt_at, scheduled_at, locked_until, locked_by`; `provider_message_id, error, error_code`; `idempotency_key` (unique per company); `customer_id, template_id, automation_id, source, source_ref, batch_id, created_by`; `accepted_at, created_at, updated_at`.
- `email_attachments`: `id, org_id, message_id, filename, content_type, size, content bytea null` (bytes dropped once the message is final; the name and size stay).
- Pending OAuth rows are `connections` rows (`status needs_attention`, `external_id pending-<id>`), as the existing sign-in does.

## 7. Phases (each ends with typecheck and tests passing before the next starts)

| # | Scope | Exit gate |
|---|---|---|
| P1 | Schema and migration, shared zod types and constants, permissions, `.env.example` | migration applies to a clean and an existing test database; shared tests; typecheck |
| P2 | Connector methods: Outlook (authorize, exchange, refresh, send), `sendEmail` for all three, revoke, PKCE; OAuth start/callback/finish with the binding in §4 | connector tests against local stand-in servers; OAuth tests (replay, wrong user, expired, cross-company) |
| P3 | Template engine and sanitiser; message service; dispatcher with lease, backoff, quota, unknown-outcome rule; graceful stop | worker tests: success, permanent failure, retry then success, retry limit, expired token, duplicate key, scheduled, crash recovery, two workers |
| P4 | API: accounts, templates, send, bulk, schedule, cancel, retry, activity, customer lookup; rate limits; audit | API tests incl. unauthorized, cross-company, cross-user, rate limit |
| P5 | `send_email` automation step; `email.send` workflow node; context for the events that really exist | automation and workflow tests |
| P6 | Console screens: Accounts, Compose, Templates, Activity, email step in the automation form | checked in the browser; loading, empty and error states |
| P7 | Docs (Google and Azure setup, local and production), final report | full `test:server` and web lint green |

## 8. Not built, and why

- **Delivery, bounce and open tracking, and provider webhooks.** With send-only permissions none of the three providers can tell us. Gmail push needs `gmail.readonly` (a restricted scope with a paid security review) plus Google Pub/Sub; Graph change notifications need `Mail.Read`; SMTP has no callback at all. Asking every user for read access to their whole mailbox to learn about bounces would break "minimum permissions", and a table nothing writes to would be a fake feature. If a sending service with real webhooks (SES, Mailgun, SendGrid) is added later, an `email_webhook_events` table and a signed receiver belong with it.
- **Outlook message ids.** Graph `sendMail` answers `202` with no id. The log shows "none given by Microsoft" instead of inventing one.
- **Triggers with no source.** The request lists "new customer", "new lead", "invoice generated", "payment overdue", "follow-up date". Nothing in the backend emits those today (docs/TRIGGERS.md lists why), so they are not offered. Offered: `report.approved`, `delivery.failed`, `delivery.delivered` (classic automations) and every event the workflow engine really receives, including `order.created`, `order.approved`, `order.shipped`, `order.updated`.
- **Real-provider verification.** Needs your Google Cloud and Azure app registrations (§ setup, written in P7). Until then every provider call is proven only against local stand-in servers, the same as the existing Gmail code.
- **Open and click tracking pixels.** Not offered; they are unreliable and invasive.
- **Customer-profile "Send email" button in the exporter app.** See D1.

## 9. Status

| Phase | State |
|---|---|
| Audit and plan | done |
| P1 schema, shared contract, permissions | done |
| P2 connectors, OAuth start / callback / finish | done |
| P3 template engine, dispatcher | done |
| P4 API: accounts, messages, drafts, templates, customers, status | done |
| P5 automatic emails (`send_email` action, rules API) | done |
| P6 screens: Settings → Email, Email (Write, Activity, Templates, Automatic emails), reconnect banner | built, lint and typecheck clean, **not exercised signed in** (see §12) |
| P7 docs, final test run | done, results in §13 |

## 10. Setup you must do yourself (nothing here has run against real Google or Microsoft)

### Google (Gmail)

1. [Google Cloud Console](https://console.cloud.google.com/) → create a project → **APIs & Services → Library → Gmail API → Enable**.
2. **OAuth consent screen**: app name, support email, your privacy-policy and terms links. Add the scopes `https://www.googleapis.com/auth/gmail.send`, `openid`, `email`.
3. While the app is in *Testing*, add every person who will connect as a **test user** (up to 100); their sign-ins expire after 7 days. To avoid weekly reconnects, publish the app. `gmail.send` is a *sensitive* (not restricted) scope: it needs Google's app verification (brand and domain checks) but not the paid security assessment that `gmail.readonly` would need.
4. **Credentials → Create credentials → OAuth client ID → Web application.** Authorized redirect URI: `https://<your-api-address>/v1/connections/oauth/callback` (public HTTPS for real users; `http://localhost:4000/v1/connections/oauth/callback` works in development).
5. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the API **and** worker environment. If your redirect differs, set `GOOGLE_REDIRECT_URI` to the exact same string.

### Microsoft (Outlook, Microsoft 365)

1. [Microsoft Entra admin center](https://entra.microsoft.com/) → **App registrations → New registration**. Supported account types: pick *any organizational directory and personal Microsoft accounts* for the widest reach (`MICROSOFT_TENANT=common`), or a narrower option and set `MICROSOFT_TENANT` to match.
2. **Authentication → Add a platform → Web**, redirect URI `https://<your-api-address>/v1/connections/oauth/callback`.
3. **API permissions → Add → Microsoft Graph → Delegated**: `Mail.Send`, `User.Read`, `offline_access` (plus `openid`, `email`, `profile`, which are default). No admin consent is needed for these in most tenants; a locked-down organization may require its administrator to approve once.
4. **Certificates & secrets → New client secret.** Copy the **Value** (shown once) into `MICROSOFT_CLIENT_SECRET`; the application (client) ID goes into `MICROSOFT_CLIENT_ID`. Secrets expire (24 months at most): put the expiry in a calendar.
5. For multi-tenant production use Microsoft may ask for **publisher verification**; without it users from other organizations see an "unverified" warning.

### Both

- `ENCRYPTION_KEY` (32 random bytes, base64) must be set: it encrypts every mailbox secret, and losing it means every mailbox must be reconnected.
- `OAUTH_MODE=live` in the API and `CONNECTORS=live` in the worker. Leave `PROVIDERS=fake` and `CONNECTORS=fake` in development and tests: the fake connectors accept a made-up sign-in and record sends without contacting anyone, which is how the whole flow can be tried locally.
- `WEB_BASE_URL` must be the public address of the web app: it is where people land after Google or Microsoft.

## 11. Running it

**Local development (fake providers, nothing leaves your machine).**

```bash
cp .env.example .env          # fill DATABASE_URL, DIRECT_URL, JWT_SECRET, ENCRYPTION_KEY, CLERK_SECRET_KEY
npm run db:deploy             # applies 20261223120000_email_integration (adds tables, columns, RLS)
npm run dev:api               # PROVIDERS=fake OAUTH_MODE=fake
npm run dev:worker            # CONNECTORS=fake: runs the sender, the outbox relay and the health timer
npm run dev:web               # then: sign in, open Settings → Email → Continue with Google
```

**The worker must be running** (`npm run dev:worker`, not only `dev:flow-worker`): finishing a sign-in, sending, token refresh and health checks are all worker jobs. Without it every sign-in stays on "Connecting…"; after a minute the screen says so and offers Cancel. Also make sure `WEB_BASE_URL` is the address the web app really serves on (`http://localhost:3000` for `npm run dev:web`), because Google and Microsoft send the person back there.

The fake sign-in returns to Settings → Email and shows a connected `fake-gmail` mailbox. To test SMTP against a local catcher such as MailHog (`localhost:1025`) set `SMTP_ALLOW_PRIVATE=1` for the worker and the API (development only).

**Check your setup any time with `npm run email:doctor`** (settings, services, migration, worker; it never prints a secret).

**Production.**

1. Back up, then `npm run db:deploy` (the migration only adds; it does not drop or rewrite existing rows).
2. Set the environment in §10 for **both** the API and the worker: the API builds the sign-in address and creates mailboxes, the worker exchanges codes, refreshes tokens and sends.
3. Run **at least one worker**; the sender, the outbox relay (token exchange, revoke, checks) and the health timer are all in it. Several workers are safe: each claims due messages with `FOR UPDATE SKIP LOCKED` and a lease, so a message is not sent twice. Stopping a worker with SIGTERM lets the send in flight finish.
4. Keep `SMTP_ALLOW_PRIVATE` unset. Keep `NODE_ENV=production`.
5. Redirect URIs in Google and Microsoft must equal the API's public callback exactly (scheme, host, path).

## 11a. Live updates (WebSocket)

Screens used to ask "anything new?" every few seconds. Now the database tells us.

- **Trigger.** Migration `20261223170000_email_live_events` adds triggers on `email_messages` and `connections` (email providers only) that `pg_notify('exora_email', …)` on every commit, whoever made the change (API, worker, a person in SQL). The note holds ids, a status and who created it; no address, subject or body. Renewing a lease is not announced.
- **Listener.** `EmailLiveService` holds one direct connection (`DIRECT_URL`, else `DATABASE_URL`; a pooled pgbouncer address cannot hold `LISTEN`) and reconnects with backoff. After a reconnect every open screen is told to look again, so nothing missed is lost.
- **Socket.** `POST /v1/email/live/ticket` (signed in, `email.read`) returns a 60-second, one-use ticket. The browser opens `ws(s)://<API_BASE_URL>/v1/email/live?ticket=…`. A browser `Origin` other than `WEB_BASE_URL` is refused, so another website cannot open it for a visitor. Set `API_BASE_URL` to the public address in production, and make a proxy pass WebSocket upgrades.
- **Who hears what.** Same rule as the lists: a draft goes only to its writer, a company owner hears the company's mail, a member hears their own, and nobody hears another company. The note never carries content; the screen then asks for details through the normal permission-checked routes.
- **Fallback.** If the migration has not been applied the ticket says `live: false` and screens keep polling at the old rate. When live, polling slows to a safety net (activity 60 s, connecting 10 s, status 30 min).
- **Provider webhooks stay not built** (§8): Gmail push and Graph change notifications need mailbox read permission. What is live is Exora's own state: the moment our worker records Accepted or Failed, the screen shows it. It is not a delivery receipt.
- **Tests:** `apps/api/test/email-live.test.ts` opens real sockets against a real listening server and database (tickets, origin, privacy of notes, company and draft isolation, quiet lease renewals).

## 12. What is not proven, and known limits

- **Real Google and Microsoft.** The OAuth URLs, token exchange, refresh and send calls are written to each provider's documented API and tested against local stand-in servers (including refresh-token rotation, 401, 403, 429 with Retry-After, 5xx). They have **not** been run against Google or Microsoft: that needs your app registrations. Expect to adjust once something real answers.
- **The signed-in screens have not been clicked through in a browser.** They are typechecked and lint-clean, their wording and state logic is unit-tested, and everything they call is covered by API tests, but Clerk sign-in and the new migration on your development database were not available to me. The signed-out and demo states were checked in the browser.
- **No delivery, bounce or open information** (see §8). "Accepted" is the strongest status.
- **Outlook returns no message id** and its attachment ceiling (2.5 MiB total here, because Graph's `sendMail` body is base64 and capped near 4 MB) is a conservative figure not yet confirmed against the live service.
- **Only Gmail tokens are revoked** when a mailbox is removed; Microsoft has no per-token revoke, and the screen says where to remove the app.
- **No notification email for a broken mailbox** (D11).
- **Rule events are limited** to the three the engine emits, and only `report.approved` can email a customer (D13).
- **The demo store's customer pages are not wired to the API**, so "Email this customer" works for customers that exist in the database, not for demo customers.
- **A person who loses a company role** keeps their personal mailbox row, but cannot use it: every call is checked again against the current role.

## 13. Test results

Final run, 22 December 2026, fake providers (`PROVIDERS=fake`, `CONNECTORS=fake`), one real Postgres test database, suites run one after another (they share and truncate it):

| Suite | Result |
|---|---|
| `packages/shared` | 55 passed |
| `packages/domain` | 117 passed |
| `packages/workflow` | 377 passed |
| `packages/db` (migration, RLS, constraints) | 66 passed |
| `apps/api` | 377 passed (19 files; email: accounts 43, messages 49, rules 17) |
| `apps/worker` | 182 passed, 1 skipped (email: connectors 54, accounts 14, dispatcher 27, rules 9, health 7) |
| `apps/web` | 103 passed (8 files; 8 are the email wording helpers) |
| `npm run typecheck:server` | clean, all six packages |
| `apps/web` typecheck and lint | clean (0 errors) |

Covered by tests: sending with retry and backoff, permanent failure, expired token, rate limit, retry limit, duplicate key, scheduled send, crash recovery, two workers on one queue, cross-company and cross-user access, personal mailbox rules, OAuth replay / wrong person / expired state, SMTP refused for non-owners, template safety, automatic emails and their refusals, health checks, plain-language errors with no technical words.

Not covered by any test: real Google or Microsoft, and the signed-in screens in a browser (§12).
