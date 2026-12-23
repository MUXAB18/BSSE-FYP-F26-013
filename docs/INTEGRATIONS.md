# Integrations and automation

How Musab Industries links its own accounts (WhatsApp, Facebook, Instagram, Telegram, email, Google Sheets, n8n and any webhook) and lets reports, alerts, posts and sheet rows go out by themselves. Features: F-INT-01 to F-INT-06 in [FEATURES.md](FEATURES.md). Decision: ADR-019 in [DECISIONS.md](DECISIONS.md).

## 1. How it works

```
 something happens ──► outbox row (same transaction) ──► relay ──► queue ──► automation engine ──► connector ──► the outside account
 (report approved,                                                          │  finds enabled rules for the event
  delivery failed,                                                          │  checks conditions, fills the template
  a hook was called)                                                        │  runs the steps in order, one run row per (rule, event)
```

- **Connections** hold a linked account. Credentials are encrypted (AES-256-GCM, bound to the row) and never returned by the API. A background job checks them; the screen shows *connected* or *needs attention* with the reason.
- **Automations** are `when <event> [if <conditions>] then <steps>`. Steps: send a message, post on a page, add a row to a sheet, call a webhook. A definition is rejected when a placeholder, field or step is not valid for its event, so a typo cannot ship.
- **Safety, by construction**
  - Templates read only allow-listed facts (customer name and contact, report headline, tracking link). Vendors, workers and prices are not in the data a template can see.
  - A missing value stops the step. A customer never gets "Hello {{name}}" or a blank.
  - The same event cannot run a rule twice; an interrupted run resumes after its last finished step; each step carries a key a provider can use to avoid acting twice.
  - Webhook targets must be public HTTPS. Local and private addresses, and names that resolve to them, are refused (SSRF).
  - Calls go out only from the worker, never inside an HTTP request. Nothing is live unless `CONNECTORS=live`.
- **Email to clients:** with `CONNECTORS=live`, approved-report emails and WhatsApp messages leave through the organisation's own linked account (Gmail first, then SMTP; WhatsApp Cloud). With none linked the message fails at once with "Connect Gmail on the Connections page", it is not retried, and a failed WhatsApp still falls back to email. Gmail gives no delivery receipt, so these emails stay at *sent*.
- **n8n, Zapier, Make** (free route to "anything else"): *Out*: a `webhook` connection plus a "call webhook" step posts signed JSON (header `x-exora-signature: sha256=<HMAC>`). *In*: an automation triggered by "something called your hook URL" gets a private URL; POST JSON to it and the rule runs. Self-hosting n8n community edition costs nothing.

## 2. What is built and how far it is proven

| Piece | State | Proof |
|---|---|---|
| Encrypted connections, catalog, sign-in (OAuth) state handling, health checks | built | API and worker tests against a real Postgres |
| Automation engine (conditions, templates, idempotency, retry, resume, tenant isolation) | built | worker tests, real Postgres, fake connectors |
| Inbound hook URL, rate limited | built | API tests |
| Telegram, WhatsApp Cloud, Facebook Page post, Instagram post, Google Sheets append, **Gmail send**, SMTP, outbound webhook | **written to each provider's documented API** | **only against local stand-in servers** (`apps/worker/test/live.test.ts`). Never run against the real services. Expect small fixes on first contact. |
| Facebook, Instagram, Google sign-in | built up to the provider hop | the real authorize URLs are built and checked, the token exchange is tested against a stand-in |
| Web screens (Connections, Automations, Sheets) | built on the **demo store** | browser-checked; they are not wired to the API yet |
| Receiving messages (WhatsApp, Messenger, Instagram DMs), delivery receipts from WhatsApp | **not built** | needs your public HTTPS webhook URL registered with Meta |
| Choosing among several Facebook Pages | not built | the first Page is used |
| A Google Sheet picker | not built | you type the spreadsheet id |

## 3. What I need from you

None of this blocks the code; each item unlocks one real connection. In order of effort:

1. **Telegram (5 minutes, free).** Create a bot with @BotFather and send me nothing: paste the token into Connections yourself. Add the bot to a group. Good first real test.
2. **n8n (free).** Decide whether to self-host (a small server, or Docker on any machine) or use n8n Cloud. Then create a Webhook node and paste its URL into Connections.
3. **A public HTTPS address** for the API (for example `api.musabindustries.com`, a Railway/Fly/VPS deploy is fine). Meta and Google will not redirect to `localhost` for real users, and WhatsApp delivery receipts need it.
4. **Meta (WhatsApp, Facebook, Instagram), the slow one.** All yours to do, in your name:
   - a Meta developer account and a **verified Meta Business** for Musab Industries (documents; days)
   - one **Meta app**; add the WhatsApp product; add a phone number that is not on the WhatsApp app; create a **system user permanent token**
   - a **privacy policy URL** and **data deletion URL** (required for app review)
   - **App review** for `pages_manage_posts`, `pages_messaging`, `instagram_content_publish`, `instagram_manage_messages` (days to weeks). Until approved, only people with a role on your Meta app can connect: you and your team can still use it.
   - WhatsApp rule you cannot code around: a message to a customer who has not written in the last 24 hours must be an **approved template**. Free-text sends will be refused by Meta outside that window.
5. **Google (Sheets and Gmail).** A Google Cloud project, the Sheets API and Gmail API on, an OAuth consent screen (the `gmail.send` scope is "sensitive": until Google verifies the app only listed test users can connect, enough for your team; Gmail allows about 500 emails a day on a personal account), and an OAuth client (id and secret). Unverified apps are limited to 100 listed test users, enough for your own team.
6. **Redis** (installing on your Mac; hosted Redis for production) and Postgres hosting.

Then send me the **names of the settings you filled in, never the values**: the keys go in `.env` (see `.env.example`), not in chat or git.

## 4. Settings

| Variable | Used by | Meaning |
|---|---|---|
| `ENCRYPTION_KEY` | api, worker | 32 random bytes, base64. `openssl rand -base64 32`. Lose it and people reconnect; leak it and stored tokens are exposed. |
| `CONNECTORS` | worker | `fake` (default) or `live`. Live sends for real. |
| `OAUTH_MODE=fake` | api | dev only: sign-in approves itself so the flow can be tried with no developer app |
| `OAUTH_REDIRECT_URI`, `API_BASE_URL` | api, worker | public addresses, must match what you register with Meta and Google |
| `META_APP_ID`, `META_APP_SECRET` | api (id), worker (both) | Facebook and Instagram sign-in |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | api (id), worker (both) | Gmail and Google Sheets sign-in |


## Free to run (free-only mode)

Everything Exora automates can run at zero cost. Each provider in the catalog carries `cost` (`free`, `limits`, or `may-cost`), a plain `costNote`, and where the provider caps sending, a `dailyLimit` that Exora keeps **below** the provider's own cap so the account is never blocked.

| Provider | Cost | Exora stops at |
|---|---|---|
| Telegram bot | Free | no cap needed |
| Gmail | Free, about 500 a day on a personal account | 400 a day |
| Email (SMTP) | Free with your own mailbox, caps vary | 200 a day |
| Facebook Page | Free | none |
| Instagram | Free, about 100 API posts a day | 50 a day |
| Google Sheets | Free | none |
| Webhook (n8n self-hosted, Zapier or Make free plans) | Free | none |
| WhatsApp Cloud | **May cost**: Meta can charge per conversation | switched off |

- **`FREE_ONLY`** (default on): the API refuses to connect a `may-cost` provider (today only WhatsApp Cloud) and says why in plain words. Set `FREE_ONLY=false` to allow it once you have checked Meta's current price list. The catalog lists the blocked ones in `blocked`.
- **Daily cap**: the worker takes a place in a per-account daily count (`connection_usage`) before every send or post. The same step key counts once, so a retry never uses a second place. A Postgres advisory lock per account stops two workers both taking the last place. Past the cap the step fails at once with "Daily limit reached for this account", it is not retried, and the count restarts the next UTC day.
- **Free hosting for the rest of the stack** (not enforced by code): Postgres and Redis on a free tier, n8n self-hosted, Gmail and Google Sheets on a personal Google account. Free tiers sleep or have row limits, so check each before relying on them.

## Activepieces (report flows)

Activepieces needs no new code in this repo for the first report flows: it is a webhook target, like n8n above.

1. In Activepieces create a flow with the **Catch Webhook** trigger and copy its URL.
2. In Connections add a **webhook** connection with that URL and a signing secret.
3. In Automations add `when a report was approved → call webhook` (and `delivery failed` for the alert flow).
4. The flow receives JSON with only the fields in the event's allow-list (`report.id`, `report.kind`, `customer.name`, `trackingUrl`, … see `packages/shared/src/automation.ts`). Verify `x-exora-signature` in a first Code step: HMAC-SHA256 of the raw body with the signing secret, hex, compared in constant time. Reject the run if it does not match.
5. Then add the steps you want (Telegram, Gmail, Sheets, …). Do not paste secrets into flow text; use Activepieces connections.

Status: the sending side is proven against a local stand-in server (`apps/worker/test/live.test.ts`). **No real Activepieces flow has been run yet**: this session had no Activepieces tools.


## Gmail: emailing clients from the company's own mailbox

Each company links its own Gmail with "Sign in with Google" (permission to *send* only: `gmail.send`, plus `openid email` to learn the address). Nothing is read from the mailbox. Mail then leaves from that account, in two ways: approved-report emails (automatic, when the report's channels include email) and **automations** (`when a report is approved → send message` through the Gmail connection).

**What a message looks like.** Sent from the connected address with the **company name as the sender name**; a subject (the automation's `subject`, or the first line of the text); a plain-text and an HTML version (links clickable, everything escaped); an optional reply-to; Urdu and accented text intact; the same `Message-ID` on every retry of the same step. Templates may read only the allow-listed facts (customer name and contact, report headline, tracking link), and a blank value stops the send, so a customer never receives "Hello {{name}}". Attachments, cc and bcc are supported by the sender (`apps/worker/src/connectors/email.ts`, up to 4 MB) but no automation or report uses them yet.

**Connect and check (API, no screen yet).**

1. `POST /v1/connections/oauth/gmail/start` returns the Google sign-in address; the owner opens it and allows sending.
2. Google sends the browser back to `/v1/connections/oauth/callback`; the worker swaps the code for tokens and the connection shows *connected* with the mailbox address.
3. `POST /v1/connections/{id}/test-email` with `{ "to": "you@example.com" }` sends one real email. Read the outcome on the connection: `meta.lastTest`.
4. Create the automation: `POST /v1/automations` with a `send_message` step, `to: "{{customer.email}}"`, an optional `subject` and `replyTo`.

**When something is wrong.** If Google stops accepting the saved sign-in (revoked, expired, permission removed) the connection turns to *needs attention* with "Reconnect Gmail on the Connections page", and no further mail is attempted until it is reconnected. "Slow down" and server errors are retried later; a bad request (for example an invalid address) fails once. At 400 emails a day per mailbox Exora stops sending (Gmail's own limit is about 500 on a personal account).

**What you must do once (Google Cloud, in your name).** I cannot do this for you and nothing here has been run against real Google yet.

1. In Google Cloud Console create a project and enable the **Gmail API**.
2. Configure the OAuth consent screen: app name, support email, your privacy policy and terms links. Add the scopes `gmail.send`, `openid`, `email`.
3. While the app is in *Testing*, add each person who will connect as a **test user** (up to 100). Test-user sign-ins expire after 7 days, so the mailbox will ask to be reconnected weekly. To avoid that, publish the app; because `gmail.send` is a sensitive scope Google will then ask for verification (a few days to weeks).
4. Create an OAuth client (type *Web application*) with the redirect URI `https://<your-api-address>/v1/connections/oauth/callback` (it must be public HTTPS for real users).
5. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, and `CONNECTORS=live` for the worker. Send me the names of the settings you filled in, never the values.

**Not built.** Web screens (the Connections page still uses the demo store), delivery receipts or bounce detection (Gmail gives none for sends; reading bounces would need a restricted scope), "send as" aliases, per-user mailboxes (one mailbox per connection, shared by the company), attaching the report PDF.

**Update (Connections page removed).** The Exora app no longer has a Connections page (`/connections` is gone, with its menu entry and the "Linked accounts" item in the account menu). Mailboxes are connected on the **Email** page, and every "Connect Gmail" button on Delivery and Automations now goes there. The API's `/v1/connections` endpoints are unchanged. The demo accounts that were on that page (a Telegram bot, a webhook, Exora Sheets) are still listed on Automations, but the demo has no screen to add or remove them.

## Email accounts, templates and automatic emails

The Gmail section above covers the first, report-only use. Mailboxes for **Gmail, Outlook and any mail server**, personal or shared, with a composer, drafts, templates, activity and automatic emails, are described in [EMAIL_INTEGRATION.md](EMAIL_INTEGRATION.md): architecture, security design, Google Cloud and Microsoft Entra setup, local and production running, and what is not proven. People connect from **Settings → Email** in the Exora app; the console is not needed.
