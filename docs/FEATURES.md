# Features: Exora

> The feature catalogue with stable IDs. Every PR, issue and commit should reference a feature ID, e.g. `feat(F-ORD-03): split order into lots`.
> Priority uses **MoSCoW**: **M** = Must (MVP / mid-evaluation), **S** = Should (final defence), **C** = Could (stretch), **W** = Won't (this year).
> Status: `todo` · `doing` · `done`. Update the Status column when a feature ships.
> Related: [PRD.md](PRD.md) · [DATA_MODEL.md](DATA_MODEL.md) · [API.md](API.md) · [PHASES.md](PHASES.md)

---

## 0. Feature map

```mermaid
mindmap
  root((Exora))
    Tenancy & Trust
      Onboarding
      Chamber verification
      RBAC
    Production
      Product templates
      Orders & lots
      Tasks & vendors
      Worker app
    Intelligence
      LLM reports
      Order intake parsing
      Delivery Promise Engine
    Money
      Payment milestones
      Reminders
    Buyer
      Portal
      Private traceability
      Notifications
    Platform
      Audit log
      Analytics
      Admin console
```

---

## 1. Tenancy, onboarding and verification (`F-TEN`, `F-VER`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-TEN-01 | Exporter sign-up creates an **organisation (tenant)** and an owner user | M | doing | Sign-up with email + password or Google. The org gets a unique slug. The owner can sign in. API done for email + password (`POST /v1/auth/signup`); Google and the web screens are not. |
| F-TEN-02 | Organisation profile (name, address, product categories, logo, NTN, chamber membership no.) | M | todo | The profile can be edited. Logo is stored in object storage. |
| F-TEN-03 | Invite team members by email or phone with a role | M | doing | The invite link expires after 7 days. Accepting creates a membership. API done; the link is returned to the inviter, but nothing emails it yet and phone invites do not exist. |
| F-VER-01 | Upload verification documents (Chamber membership certificate, NTN certificate, optional SECP and export registration) | M | todo | PDF and image files ≤ 10 MB. Stored privately. Status becomes `submitted`. |
| F-VER-02 | Admin verification queue: approve or reject with a reason | M | todo | Approve sets `verified` and starts an expiry timer (1 year). Reject notifies the owner with the reason. |
| F-VER-03 | **Verified badge** shown to buyers with verification date and chamber name | M | todo | Unverified orgs cannot invite buyers or send buyer reports. |
| F-VER-04 | **Admin verification checklist** (the chamber has no API, so all checks are manual): certificate looks authentic, membership no. and company name match the profile, NTN active (checked by hand on FBR's public lookup), documents not expired, and optional "confirmed with chamber by phone/email" with a note | M | todo | Every item is recorded with who checked it and when. Approval is blocked until all required items are ticked. |
| F-VER-05 | Re-verification reminder 30 days before expiry | C | todo | |
| F-VER-06 | Buyer organisation verification (domain email check) | C | todo | |

## 2. Users, roles and access (`F-IAM`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-IAM-01 | Roles: `owner`, `manager`, `supervisor`, `worker`, `vendor_admin`, `vendor_worker`, `buyer_admin`, `buyer_viewer`, `qc_agent`, `platform_admin` | M | doing | The permission matrix in [SECURITY.md §3](SECURITY.md#3-rbac-matrix) is enforced by API guards and has tests. |
| F-IAM-02 | Worker login with **phone number + OTP**, then a 4-digit PIN on that device | M | todo | OTP by SMS or WhatsApp. After the first login, the PIN unlocks the app offline. |
| F-IAM-03 | **Shared-device mode**: a supervisor phone lets several workers switch by tapping their avatar and entering their PIN | S | todo | Each update records the real worker ID. |
| F-IAM-04 | Session management and refresh tokens. Owners can revoke devices. | M | doing | API done: rotation with reuse detection, per-user session list and revoke. An owner revoking someone else's device is not built. |
| F-IAM-05 | A user can belong to several orgs (e.g. a vendor serving 3 exporters) and switch between them | S | todo | Each org's data is isolated. The org switcher is in the worker app. |
| F-IAM-06 | 2FA (TOTP) for owner and admin | C | todo | |

## 3. Product templates and stage pipelines (`F-TPL`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-TPL-01 | Built-in templates for **football (machine-stitched, hand-stitched, thermo-bonded), boxing gloves, leather goods, custom garment, surgical instrument** | M | todo | Each template has ordered stages with default durations and QC checkpoints. See §3.1. |
| F-TPL-02 | Exporter can clone and edit templates (add, remove or reorder stages; set "outsourceable") | M | todo | Editing a template does not change existing orders, because orders snapshot the template. |
| F-TPL-03 | Stage types: `process`, `qc_checkpoint`, `transfer` (movement to or from a vendor), `packing`, `shipment` | M | todo | |
| F-TPL-04 | Parallel stages (e.g. bladder prep running alongside panel printing) as a DAG | S | todo | DPE uses the critical path. |
| F-TPL-05 | Per-stage required evidence (photo required, count required, QC checklist) | S | todo | The worker app enforces it. |

### 3.1 Default stage pipelines (seed data)

| Product | Stages (→ = sequence) |
|---|---|
| Football, machine-stitched | Material issue → Lamination → Panel cutting → Printing → Machine stitching → Bladder insertion → Inflation & shape test → QC → Packing → Shipment |
| Football, hand-stitched | Material issue → Lamination → Panel cutting → Printing → **Hand stitching (usually outsourced to stitching centres)** → Turning & bladder → QC → Packing → Shipment |
| Football, thermo-bonded | Material issue → Lamination → Panel cutting → Printing → Thermo bonding → QC (sphericity/weight) → Packing → Shipment |
| Boxing gloves | Material issue → Leather cutting → Printing/embossing → Stitching → Padding/foam fill → Closing → Finishing → QC → Packing → Shipment |
| Custom garment | Fabric sourcing → Cutting → Sublimation/printing → Stitching → Embroidery (optional) → Finishing/ironing → QC → Packing → Shipment |
| Surgical instrument | Forging → Machining/grinding → Heat treatment → Polishing → Passivation → Marking/etching → QC (dimensional) → Sterile packing (optional) → Shipment |

> The team must validate these with exporters during field research. They are starting points only.

## 4. Orders, lots and tasks (`F-ORD`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-ORD-01 | Create an order: buyer, PO number, line items (product template, variant/size/colour, qty), incoterm, requested ship date, notes and attachments | M | doing (API and `/automation/orders`; one line per order on screen; attachments and product templates not built) | Validated with a shared zod schema. The order starts in `draft`. |
| F-ORD-02 | Order lifecycle: `draft → confirmed → in_production → ready_to_ship → shipped → closed`, plus `on_hold` and `cancelled` | M | built (API and screen; a first progress report moves `confirmed` to `in_production`) | Only valid transitions are allowed (state machine). Every change emits an event. |
| F-ORD-03 | **Split a line into lots (chunks)** by size, e.g. 5,000 → 10 × 500. Each lot gets a QR code. | M | doing (lots and QR tokens are created; splitting by size/colour and tag printing from real data not built) | The lot quantities must add up to the line quantity. |
| F-ORD-04 | **Print QR lot tags** (A4 sticker-sheet PDF) | M | todo | The QR encodes an opaque lot token only, with no data in clear text. |
| F-ORD-05 | Assign each stage of each lot to an in-house section or a vendor, in bulk (e.g. "all lots stitching → Vendor B") | M | todo | Creates `task` records. Assigned users are notified. |
| F-ORD-06 | Track quantities per stage: `in`, `done`, `rejected`, `rework` | M | todo | Done + rejected ≤ in. Rejected units can be sent to rework. |
| F-ORD-07 | Order board (Kanban by stage) and table views with filters | M | todo | |
| F-ORD-08 | Order detail timeline (all events, photos, comments) | M | todo | |
| F-ORD-09 | Re-plan: move remaining quantity of a lot to another vendor, or split a lot mid-stage | S | todo | Keeps the history. DPE recalculates. |
| F-ORD-10 | Import orders from CSV/Excel | S | todo | |
| F-ORD-11 | **LLM order intake**: paste a WhatsApp chat or upload a PO PDF/image, and the system extracts a draft order for human review | S | todo | Output passes the zod schema. Every field shows a confidence value. Nothing is saved without confirmation. See [AI_REPORTING.md §6](AI_REPORTING.md#6-order-intake-extraction). |
| F-ORD-12 | Material/BOM checklist per order (e.g. PU sheets, bladders ordered and received) | C | todo | |
| F-ORD-13 | Sample and pre-production approval workflow with buyer sign-off | C | todo | |

## 5. Vendor network (`F-VEN`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-VEN-01 | Vendor directory (private to the exporter): name, capabilities (stages), capacity per day, location (area), contact | M | todo | |
| F-VEN-02 | Invite a vendor to the worker app (vendor mode). The vendor can also be "offline", with the exporter updating on their behalf. | M | todo | |
| F-VEN-03 | Transfer stages: "dispatched to vendor" / "received from vendor" with counts and a photo of the gate pass | M | todo | Any difference in counts raises an issue. |
| F-VEN-04 | Vendor performance: on-time %, average throughput per day, reject rate | S | todo | Feeds the DPE. |
| F-VEN-05 | Vendor payables per lot (rate × qty) | C | todo | |
| F-VEN-06 | Vendor compliance attestations (no child labour, safety), with expiry | S | todo | Shown to buyers as a pseudonymous attestation. See [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md). |

## 6. Worker app (`F-WRK`), in `apps/mobile`

> Built with React Native + Expo and run in **Expo Go**. Every feature below must work with the native modules bundled in Expo Go (e.g. `expo-camera` for QR scanning and photos, `expo-sqlite` for the offline queue, `expo-secure-store` for tokens and PIN, `expo-image-manipulator` for compression, `expo-audio` for voice notes). Check each module against the Expo Go docs for the project's SDK version before using it. Features that would need a custom native module are marked below.

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-WRK-01 | **Home: "My tasks today"**, with big cards per lot and stage, and a progress ring | M | built (checked against the API; phone check pending) | |
| F-WRK-02 | **Scan QR** to open a lot | M | built (checked against the API; phone check pending) | Works offline using the cached lot list. Unknown QR shows a friendly error. |
| F-WRK-03 | **Update progress**: number pad for qty done and rejected, camera for photo, submit | M | built (checked against the API; phone check pending) | ≤ 3 taps after scan. Photo compressed to ≤ 300 KB with EXIF removed. |
| F-WRK-04 | **Offline-first sync queue** with idempotency keys and an "unsynced" badge | M | built (checked against the API; phone check pending) | Updates survive app kill and sync automatically. No duplicates on retry. |
| F-WRK-05 | **Urdu (RTL) and English** with a toggle. Icons on every action. | M | built (checked against the API; phone check pending) | All strings come from i18n files. Nothing is hard-coded. |
| F-WRK-06 | Report an issue: material shortage, machine down, quality problem, or other, with photo or voice note | S | built (checked against the API; phone check pending) | Creates an alert for the supervisor and manager. |
| F-WRK-07 | Supervisor mode: update for the whole team, assign tasks to workers | S | todo | |
| F-WRK-08 | New-assignment alerts: in-app list plus a refresh when the app comes to the foreground | S | built (checked against the API; phone check pending) | Works in Expo Go. Real remote push (see F-NTF-03) needs a development build, so it is not part of the Expo Go app. |
| F-WRK-09 | **Voice input for quantity** in Urdu ("paanch sau") | C | todo | Record audio in the app (`expo-audio`) and transcribe on the server, since on-device speech recognition needs a native module that Expo Go doesn't include |
| F-WRK-10 | Earnings view for piece-rate workers and vendors | C | todo | |

## 7. Tracking and dashboards (`F-DSH`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-DSH-01 | Owner dashboard: active orders, % complete, at-risk orders, today's output, overdue payments | M | todo | |
| F-DSH-02 | Real-time updates through WebSocket/SSE without refresh | S | todo | |
| F-DSH-03 | Stage bottleneck view (WIP per stage, per vendor) | S | todo | |
| F-DSH-04 | Capacity calendar (load vs capacity per section and vendor) | C | todo | |
| F-DSH-05 | Export to PDF/Excel | S | todo | |
| F-DSH-10 | Order reports: a status report for every customer and every order, ready to send. Revenue is on Insights and Forecast, not Reports | M | done | **Reports** has By customer, By order and Approvals. By customer lists customers (late and at-risk first) and, for the one picked, shows open orders, share made, next ship date, what needs a look, one row per order (where it is, made, ships, whether the date holds) and the **Ready to send** update. By order shows made so far, where it is, ship date against what was asked, each lot with its stage, the messages already made for it and its own update. Approvals is the existing approve-and-send queue. **Insights** gained Revenue and Orders views (`?tab=revenue`, `?tab=orders`); **Forecast** keeps what is still to come. Logic: `apps/web/src/lib/domain/order-report.ts`. The demo store is the data source; nothing is sent from Exora. Looked at in a browser on the demo workspace (desktop and phone width). Not covered: a PDF of the whole report; sending from Exora itself. |
| F-DSH-11 | Insights and Production laid out section by section | S | done | **Insights** overview: four headline tiles (made so far, orders on track, received, open leads), then four labelled sections (Production, Customers, Quality and workload, Sales and products), each a pair of equal-height panels. Daily output appears once; the quota gauge and the team goals sit side by side; progress by customer replaces the loose customer tiles. **Production**: four tiles (pieces waiting, slowest to clear, finished in the last 7 days, pieces rejected), then a stage list (in-house and vendor split, days to clear, slowest marked) beside the picked stage's detail (who has it, the lots with their customer), then daily output. `?stage=` still picks the stage. On a phone the tiles are two across, the page title no longer runs under the buttons, and picking a stage scrolls to its detail. Looked at in a browser on the demo workspace (desktop and phone). |
| F-UX-01 | Fewer pages: the Connections and Inbox pages are removed | S | done | `/connections` and `/inbox` no longer exist, with their menu entries, the attention badge and the Linked accounts item in the account menu. Mailboxes connect on the Email page, and every Connect Gmail button goes there. Logged messages stay on each lead and customer. The API's `/v1/connections` endpoints are unchanged. |
| F-UX-02 | Settings you can make your own | S | done | Settings has a section list (Your company, Make it yours, Sales, Your settings). **Organisation** explains what it is for and lets you edit each department's pieces per day (the ship dates Exora promises are worked out from it; the slowest department is flagged). **Appearance**: accent colour (five presets or any colour), light, dark or match the device, spacing (3), text size (3), corners (3), plain background, solid cards, reduce motion, higher contrast. **Menu and Home**: hide and reorder every menu page (Home stays), counts on or off, the page to open on sign-in, the Home cards. **Dates and numbers**: date, time and number formats, first day of the week (the calendar and Home week follow it), default currency. **Leads and pipeline**: own names for the five pipeline steps, the list of lead sources, days to the first follow-up, and the Hot and Warm score cut-offs. **Backup and reset**: download, restore (only known settings are read, size-checked) and reset. Personal choices are kept in this browser; the first paint applies them with no flash, and dates and numbers start from the standard format so the server and browser agree. Pure logic is tested in `lib/settings-logic.test.ts`. |
| F-UX-03 | Exora AI: a chat helper in the bottom right corner | S | done | A round button with the Exora robot opens a chat window (a bottom sheet on phones; Esc closes it). It answers from the app's own data and never makes a number up: what needs attention today, late or at-risk orders, overdue payments by customer, leads to follow up, reports waiting for approval, open issues, "when will EX-… ship?", and where to find things in Settings. It drafts a status message for a customer or an order from allow-listed facts only (no vendor or worker names); the draft can be edited and copied, and nothing is ever sent from the window. It can be switched off in Settings > Menu and Home. Rules and drafts are pure code in `lib/domain/assistant.ts` with tests. Also: the small counts on the folded menu are no longer clipped, the CRM assistant's menu icon is a line drawing of the robot, and the button and the typing bubble show a small thought cloud with pulsing dots beside the robot (still while motion is reduced). |

## 8. LLM reporting and communication (`F-AI`)

Details: [AI_REPORTING.md](AI_REPORTING.md).

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-AI-01 | **Stage/chunk completion report** generated automatically | M | todo | Triggered by the `lot.stage_completed` event or a chunk threshold (e.g. every 20% of the line). Facts come from the DB only. |
| F-AI-02 | Report delivery modes per buyer: `auto_send`, `approve_first`, `digest_only` | M | todo | Approve-first puts the report in the merchandiser's inbox with edit, approve or reject. |
| F-AI-03 | **Numeric guardrail**: all numbers rendered from data placeholders. A validator rejects reports with numbers not in the fact pack. | M | todo | Unit tests include adversarial cases. |
| F-AI-04 | Delivery over email (HTML + PDF), the buyer portal and WhatsApp (template message + link) | M (email, portal) / S (WhatsApp) | todo | |
| F-AI-05 | Daily or weekly buyer digest across all of a buyer's orders | S | todo | |
| F-AI-06 | Delay explanation draft: when the DPE flags risk, the LLM drafts a buyer message with cause and new ETA | S | todo | Always approve-first. |
| F-AI-07 | Report language per buyer (English default; also German, Spanish, French, Arabic) | C | todo | |
| F-AI-08 | Internal Urdu summary for the owner ("Aaj ka khulasa") | C | todo | |
| F-AI-09 | Photo selection: pick the best 2–4 photos per report (sharpness, no faces) | C | todo | |
| F-AI-10 | Ask Exora: natural-language questions over the exporter's own data, with read-only tool calls | C | todo | |

## 9. Delivery Promise Engine (`F-DPE`)

Details: [DELIVERY_PROMISE_ENGINE.md](DELIVERY_PROMISE_ENGINE.md).

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-DPE-01 | Initial promise date at order confirmation, based on template durations, quantity and capacity | M | todo | Shows P50 and P85 dates. |
| F-DPE-02 | Recompute the ETA on every progress event | M | todo | Done through the queue, in < 5 s per order. |
| F-DPE-03 | Risk status `on_track` / `at_risk` / `late`, with the cause stage or vendor | M | todo | |
| F-DPE-04 | Learn stage throughput from history (per exporter, vendor and product) | S | todo | Falls back to template defaults while history is short. |
| F-DPE-05 | Monte Carlo simulation for confidence intervals | S | todo | 1,000 runs in < 1 s per order. |
| F-DPE-06 | "What-if": effect of moving lots to vendor X or adding a shift | C | todo | |
| F-DPE-07 | Quote helper: "Can we accept 3,000 more balls by 15 March?" before confirming a new order | C | doing | |
| F-DPE-08 | Backtest report (accuracy of past promises) for the defence | S | todo | |

## 10. Payment tracking (`F-PAY`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-PAY-01 | Payment terms templates: `TT 30/70`, `TT 50/50`, `100% advance`, `LC at sight`, `LC 60 days`, `DP/DA`, custom | M | todo | |
| F-PAY-02 | Milestones per order with amount, currency (USD/EUR/GBP/PKR), due trigger (date or production event such as "before shipment") | M | todo | |
| F-PAY-03 | Record receipts (amount, date, reference, proof upload). Partial payments allowed. | M | todo | Status: `pending`, `due`, `overdue`, `partially_paid`, `paid` |
| F-PAY-04 | **Production ↔ payment link**: dashboard shows "% produced vs % paid" per order, and warns before shipping an unpaid order | M | todo | |
| F-PAY-05 | Automated reminders to the buyer (polite, LLM-drafted, approve-first) and to the owner | S | todo | |
| F-PAY-06 | Buyer sees their own milestones and status in the portal | S | todo | |
| F-PAY-07 | Receivables ageing report | C | todo | |
| F-PAY-08 | **Invoices**: one per payment milestone, with status (draft, sent, due today, overdue, partly paid, paid), send and reminder records, record a payment, take the last payment back (void, kept on record), receivables overview | M | partial | API, database and web demo done (`/v1/invoices`, tables `invoices`, `invoice_receipts`, `invoice_sends`). The web screens still read the demo store, not the API. Exora does not send mail itself yet; "send" notes that the invoice was prepared. |
| F-PAY-08 | Payment gateway or bank integration | W | — | Out of scope. We track payments only. |

## 11. Buyer portal and traceability (`F-BUY`, `F-TRC`)

Details: [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md).

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-BUY-01 | Exporter invites a buyer org. The buyer sees only their own orders. | M | todo | |
| F-BUY-02 | Buyer order view: stage timeline, progress per lot, ETA with confidence, photos, QC results, reports archive | M | todo | |
| F-BUY-03 | Buyer can comment or ask a question on an order. The thread is visible to the merchandiser. | S | todo | |
| F-BUY-04 | Buyer can submit a PO to an exporter, which creates a draft order | S | todo | |
| F-BUY-05 | Public **share link** (read-only, expiring) for one order trace | S | todo | |
| F-TRC-01 | Append-only **event log with per-order hash chain** | M | todo | Tampering with any event breaks verification. |
| F-TRC-02 | **Vendor pseudonymisation** in buyer views (stable pseudonym per vendor per buyer) | M | todo | The buyer API never returns a vendor's real name or phone unless disclosure is granted. |
| F-TRC-03 | Exporter disclosure controls per order or per buyer: `private` / `pseudonymous` / `disclosed` | S | todo | |
| F-TRC-04 | "Verify trace" button: recompute the chain client-side and show ✓ | S | todo | |
| F-TRC-05 | Periodic anchoring of the chain head to an external timestamp service (e.g. OpenTimestamps) | C | todo | |
| F-TRC-06 | Third-party QC agent access to a specific order | C | todo | |

## 12. Notifications (`F-NTF`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-NTF-01 | In-app notification centre (web) | M | todo | |
| F-NTF-02 | Email (transactional provider) | M | todo | |
| F-NTF-03 | Mobile remote push (Expo push service) | C | todo | Not available while the app runs in Expo Go (Android remote push needs a development build). In Expo Go, workers rely on F-WRK-08 and on WhatsApp/SMS. |
| F-NTF-04 | WhatsApp Business Cloud API (template messages) | S | todo | Fallback to email if it fails. |
| F-NTF-05 | User notification preferences and quiet hours | C | todo | |

## 13. Platform, admin and analytics (`F-ADM`)

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-ADM-01 | Platform admin console: orgs, verification queue, usage, impersonation (audited) | M | todo | |
| F-ADM-02 | Audit log viewer per org | S | todo | |
| F-ADM-03 | Usage metering (orders, events, LLM tokens per org) | S | todo | |
| F-ADM-04 | Seed and demo data generator plus a production **simulator** (fake workers updating) | M | doing | Needed for the defence demo. |
| F-ADM-05 | Feature flags per org | C | todo | |

## 13a. Leads and customer data (`F-CRM`)

> Added December 2026. The exporter web screens exist in `apps/web` on an in-memory demo store. All statuses stay `doing` until the API and database back them.

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-CRM-01 | Leads: work list and pipeline (new → contacted → sample sent → quoted → won / lost) | S | doing | Leads can be added, moved, lost with a reason and reopened. |
| F-CRM-02 | Explainable lead score (0–100) | S | doing | Rule-based. The parts shown always add up to the score. |
| F-CRM-03 | Turn a quoted lead into a customer (buyer) | S | doing | Happens once. People, tasks and messages carry over. |
| F-CRM-04 | Customer profile: company data, people, tasks, message log, orders, money owed, CSV export | S | doing | Totals are kept separate per currency. |
| F-CRM-05 | Next best action: a ranked list of what to do today across leads and customers | S | doing | Each suggestion says why. Dismissed or acted-on ones disappear. |
| F-CRM-06 | Message drafts (reply, quote chase, samples, payment reminder, win back) | S | doing | Numbers come from fact placeholders filled by code. Nothing is sent from Exora: the person opens WhatsApp or email and the message is logged. |
| F-CRM-07 | CRM automations: five switchable rules that add follow-up steps | S | doing | Running twice never adds the same step. Every run is logged. |
| F-CRM-08 | Customer health score (0–100) | C | doing | Explainable: the parts shown add up to the score. |
| F-CRM-09 | Paste a message to create a lead | C | doing | Fields are read by pattern matching (LLM later); a person checks them and missing fields block saving. |

### Report delivery and tracking (December 2026)

> Built in `apps/web` with a **fake provider**: nothing is sent outside the browser. Real WhatsApp, email and SMS need the planned API and worker (rule 4), so these stay `doing`.

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-AI-04a | Outbox: an approved or auto-sent report becomes one queued message per channel (email, WhatsApp, SMS, portal) | M | doing | Queuing the same report twice changes nothing. Every message passes the report validator and carries the tracking link. Backend slice exists (`POST /v1/reports/{id}/approve`, worker, fake provider); the web demo does not call it yet. |
| F-AI-04b | Channel choice per customer, with a warning when nothing is on file | S | doing | A channel with no address fails visibly. |
| F-NTF-04a | Failed WhatsApp or SMS falls back to email once; failed messages can be retried | S | doing | The email says why it was sent that way. |
| F-BUY-05a | Read-only tracking page per order (`/track/<token>`) | S | doing | Uses the buyer projection only: no vendors, workers or prices. Demo token is not secret or expiring yet. |

### Linked accounts and automation (December 2026)

> Backend built and tested against fake connectors and local stand-ins; the screens run on the demo store. Details and what is not proven: [INTEGRATIONS.md](INTEGRATIONS.md) §2.

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-INT-01 | Link accounts: WhatsApp Cloud, Facebook Page, Instagram, Telegram, Gmail, email (SMTP), Google Sheets, webhook | M | doing | Credentials are encrypted and never shown again. A background job verifies them. Disconnecting forgets the secret at once. Real providers verified only against stand-ins. |
| F-INT-02 | Automation rules: event, conditions, ordered steps (send, post, add row, call webhook) | M | doing | A rule with a made-up field, a step the account cannot do, or another organisation's account is refused. A missing value stops the step. The same event never runs a rule twice. |
| F-INT-03 | Inbound hook URL so n8n, Zapier, Make or a form can start a rule | S | doing | Token shown once, only its hash stored, rotatable, rate limited. |
| F-INT-04 | Sheets: rows added by rules (in-app sheet with CSV, Google Sheets when connected) | S | doing | A row is added once per event. |
| F-INT-05 | Receive customer messages (WhatsApp, Messenger, Instagram) into the CRM | C | todo | Needs a public webhook registered with Meta. Not started. |
| F-INT-06 | Connections and Automations screens wired to the API | M | todo | The Automations screen uses the demo store today. The separate Connections page was removed in December 2026; mailboxes connect on the Email page ([INTEGRATIONS.md](INTEGRATIONS.md)). |
| F-INT-07 | Free-only mode: cost labels, daily caps kept under each provider's own limit, paid providers (WhatsApp) off by default | M | done | `FREE_ONLY` on by default. A send past the daily cap fails at once, is not retried, and a retried step counts once. |
| F-AUT-11 | Automation console at `/automation`, signed in with Clerk; only the administrator can use automation | M | done | Signed out, the page shows its own sign-in (Clerk, no sign-up). The administrator is the email in `AUTOMATION_ADMINS`; the API refuses every automation call from anyone else, company owners included (403, reads too), and the console shows them a card saying so. A password account with an administrator's email is not an administrator. `/automationengine` redirects. Replaced the separate email and password sign-in (ADR-033, ADR-035). Not built: editing the administrator list on screen, per-company administrators, a read-only role. |
| F-AUT-12 | AI agent framework and thirteen specialised agents | M | done | Our own framework (`packages/workflow/src/agents`): provider abstraction (local Ollama, OpenAI-compatible, Anthropic, all optional and chosen by the server operator), read-only tools over the connector layer with allow-listed results and per-call permission checks, bounded runs (time, model calls, tool calls, repeats, refused tools) with named failure reasons, numbers grounded in the input, queued runs executed by the worker, results sent to the approval center when a person must see them. Management API under `/v1/agents`. No screens, not run against a real model. See `docs/AGENTS.md`. |
| F-AUT-13 | AI agents on the automation board | M | done | The console's AI agents, Agent runs and Models pages (switch on and pause, choose a model, lower limits, switch tools off, try an agent, read a run's steps and result, decide the approval it was handed to), an overview panel, and two workflow steps (Run an AI agent, Read an agent run) with two starter templates. A workflow starts a run and continues from `agent.run_completed`; it never waits on a model. Details: [AGENTS.md](AGENTS.md) §11, ADR-037. `npm run db:seed:flows` adds the built-in workflows to the administrator workspace as drafts. Not covered: a screen for the approval center itself, and nothing here has been run against a real model. |
| F-AUT-14 | Switch and web request nodes | M | done | A multi-way Switch (five ordered cases and a default) and two nodes that call a web address: read (GET, retried, no approval) and send (POST, PUT, PATCH, DELETE; needs an approved Human approval, never sent twice on a guess, rehearsal sends nothing). Only public https addresses, checked again when connecting; no redirects; answers cut at 256 KB; no hosts allowed in production until `FLOW_HTTP_ALLOW_HOSTS` lists them. Details: [WORKFLOW_ENGINE.md](WORKFLOW_ENGINE.md), ADR-038. Not covered: calls that need a secret (needs linked accounts). |
| F-AUT-15 | Starter workflows | M | done | Six more built-in starters (overdue-invoice escalation with a Switch, delivery risk to the agent, route an incoming message by type, check an incoming request then ask a manager, order confirmed then tell another system, watch a web address), every built-in laid out when it opens, and an empty Workflows page that offers six of them as cards. Each is validated against the real node registry and run on paper in a test, then copied, checked and (for the scheduled and web-request ones) published through the API in another. Details: [AUTOMATION_API.md](AUTOMATION_API.md) §11. Not covered: the cards have not been looked at in a browser by me (the pane could not sign in); the web-request starter needs a real address and, in production, `FLOW_HTTP_ALLOW_HOSTS`. |
| F-AUT-16 | Automation console in the Exora look | S | done | The console now has the same frame as the Exora app: a floating icon rail whose labels unfold on hover (grouped Monitor, Build, Intelligence, Connect and govern; Settings and the way back to the Exora app at its foot; count badges for waiting approvals and unresolved dead letters), a top bar with the page title, a ⌘K / Ctrl+K palette (pages, a New workflow action, and workflows by name), the account menu (with the company switcher when there is more than one) and a black Create menu. The Overview opens with a greeting, a pill switcher for the main views and headline cards drawn like the Exora dashboard's (round icon, muted label, big figure, each linking to where the number comes from). New workflow from the rail, Create menu or palette opens the create dialog (`/automation/workflows?new=1`). The customer-facing "Automation engine" link is gone from the Exora app's menu: automation is the administrator's only. Details: [DESIGN.md](DESIGN.md) (Automation console frame). Checked in a browser with a throwaway page that mocked the API (removed again), at desktop and phone widths; the real signed-in pages could not be opened because the pane cannot sign in. |
| F-AUT-17 | Play: watch data move through a flow | M | done | A **Play** button in the builder walks the flow on the canvas, saved or not, and shows how data moves: a dot rides each connection, each step lights up as the data reaches it with a short line about its result, the path taken turns green and the road not taken fades, and the steps it never reached are marked. Controls: pause, step back and forward, play again, speed (0.5×, 1×, 2×), and **Change the data** to start with your own JSON. Clicking a step shows what came in and went out. Works on a draft with no worker (`POST /v1/workflows/preview`): Data steps and decisions really run; steps that would read or send something outside are not called and are labelled EXAMPLE; a Human approval is assumed approved. Details: [AUTOMATION_API.md](AUTOMATION_API.md) §11 (Play). Steering the play is F-AUT-19. Not covered: Repeat steps; the animation was looked at in a browser on a throwaway page with a recorded answer (the pane cannot sign in), not on the real signed-in builder. |
| F-AUT-19 | Play: steer it with your own examples and decisions | S | done | Play used to show one made-up path. Now click a step while it plays (or when it has finished) and the **Node data** panel lets you steer it. On a step that reads or sends something outside (it is not really called), **Change this example** opens its result as JSON; change it (one invoice 45 days late, no invoices at all) and the play runs again with your result, so the data takes the owner branch, the manager branch or the "nothing overdue" branch. On a Human approval, **Approved / Rejected / No answer** picks which outcome the flow follows, so the declined and timed-out roads can be watched too. Steps you changed carry a **YOURS** tag, the bar counts them ("2 changes of yours") and **Reset** puts everything back; **Change the data** (the trigger's data) is kept across re-plays. A result that does not have the shape the step produces is refused with a sentence naming the step and the problem; the dialog stays open on it. API: `samples` and `decisions` on `POST /v1/workflows/preview` ([AUTOMATION_API.md](AUTOMATION_API.md) §11, Play). Not covered: editing with form fields instead of JSON; the dialog and toggle were looked at in a browser on a throwaway page with answers from the real engine, not on the real signed-in builder. |
| F-AUT-18 | Template library: 26 installable workflows | M | done | Twenty-six ready-made workflows in seven categories (order management, production, evidence, delivery, compliance, finance, reporting), each with name, description, category, trigger, graph, required settings, derived permissions, approval requirements, failure handling, version and documentation. **Install** checks permissions, copies the graph into a new draft, asks for the settings (each checked by its kind), validates, saves and audits; it never publishes. **Publish** of a template that could reach a buyer, change a record or create a financial document needs an explicit `confirm`, and every such step also sits behind a human approval in the graph. New nodes: `data.set_fields`, and `missing` / `older_than_hours` on `data.filter`. Console: a library shelf and an install wizard (review, settings, test on paper, publish) on the Templates page. Details: [TEMPLATES.md](TEMPLATES.md). Not covered: services for evidence, shipments, compliance documents and trace export do not exist, so those templates use approvals, agents, webhooks and a send to the company's own address; one record per run (no loops); nothing run against a real model or provider; the wizard has not been viewed in a signed-in browser. |
| F-AUT-20 | Delivery Promise Engine in automation | L | done | The simulation engine (`packages/domain/src/dpe`) is now called from automation, review and buyer updates; no workflow condition or language model estimates a date. A typed contract (`dpe-contract/1`) in, a typed result out (distribution, assumptions, model version, time, provenance). Six real events start a recalculation (delay rule, stage completed, vendor assigned, **new** vendor capacity changed, **new** order quantity changed, buyer's delivery change). Each answer is stored append-only with its inputs, compared with the promise, and sent for staff approval only when it matters; the buyer message is drafted but **sent only after a manager approves**. Other companies' workshop load is used only as rounded totals of at least three companies. Backtest against the exporter's quote, a fixed lead time, a deterministic plan and the engine without load, on **synthetic** worlds only. 7 built-in workflows, 4 `sialtrace.delivery.*` operations, 5 routes. Touches F-DPE-02, 03, 05, 08. **Not built:** a screen, secret sharing or noise for the privacy layer, scoring on real history. Calibration in the synthetic run is conservative. See [DELIVERY_PROMISE_ENGINE.md §10](DELIVERY_PROMISE_ENGINE.md#10-integration-with-automation-chunk-15-f-aut-20). |
| F-ANA-01 | Automation analytics and process intelligence | L | done | Seven dashboards (automation, production, vendors, delivery, buyers, approvals, exceptions) and a findings view at `/automation/intelligence`, kept apart as automation performance (`auto.*`) and business process performance (`proc.*`). Every formula is defined in [ANALYTICS.md](ANALYTICS.md) and served at `GET /v1/analytics/metrics`; each figure is labelled exact, estimated (histogram median) or derived (from the plan), with the number of records behind it. Counted by a background rollup (`analytics_daily`, refreshed by the flow worker and on demand), days in the company time zone (`organisations.timezone`), date filters, `analytics.read` (owner, manager) and `analytics.manage` (owner). Findings (delayed stages, repeated failures, manual-heavy workflows, vendors overdue, orders changed repeatedly) state a rule and link to the records behind them; no advice. Unsupported until something creates the records: evidence verification turnaround. Not validated against real company data. |
| F-SEC-01 | Security hardening, monitoring and governance | L | done | Every route rate limited and given security headers and a correlation id; audit rows record outcome and correlation id and are redacted; denied attempts audited; agent input escaped and credential-bearing answers discarded; `/v1/ops/health` with nine thresholded checks and a worker alert timer; discovery tests for route rules, role permissions and tenant isolation. See `docs/SECURITY_REPORT.md`. |
| F-QA-01 | End-to-end validation and production readiness of the automation engine | L | done | Five end-to-end scenarios (chat to order draft, production evidence, buyer communication, delivery risk, payment reminder) run against the real API, engine, approvals and Postgres; each of the thirteen failure types has a named test (PRODUCTION_READINESS.md section 8); the full suite passes; measured performance (46 runs a second drained, p95 queue wait 242 ms, 50,800-execution history paged in under 17 ms); deployment guide, runbook, generated node catalog and an honest list of what is not built. **Scenario gaps are stated, not hidden:** no order creation, no verified stage event, agent drafts and payment reminders are not delivered, no real model or provider was used. [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md), [DEPLOYMENT.md](DEPLOYMENT.md), [RUNBOOK.md](RUNBOOK.md), [NODE_CATALOG.md](NODE_CATALOG.md). |

### Email: connect Gmail, Outlook or a mail server, and send (December 2026)

> Built and tested against fake connectors and local stand-in servers. **Not yet run against real Google or Microsoft** (needs your app registrations) and the signed-in screens are not yet click-tested. Design, setup and limits: [EMAIL_INTEGRATION.md](EMAIL_INTEGRATION.md).

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-EML-01 | Connect a Gmail or Outlook mailbox with one click | M | done | Settings → Email → *Continue with Google / Microsoft*; the provider's own page does sign-in and permission; the person returns to Settings and sees *Connected*. Nobody types a key, secret, host or port. Minimum permissions only (send, plus the address). PKCE, signed one-time state, finished by the signed-in person who started it. |
| F-EML-02 | Manage mailboxes | M | done | Several per company; personal (only the owner sends from it) or shared; default mailbox; sender name; last checked time; Send test email; Check connection; Reconnect; Disconnect (secrets erased at once, Google token revoked). |
| F-EML-03 | Custom mail server (SMTP), administrator only | S | done | Only the company owner sees and may use the form (the API refuses everyone else). Connection tested before saving; password encrypted, never returned; private and loopback hosts refused outside development. |
| F-EML-04 | Write and send an email | M | done | To, Subject, Message; optional Cc, Bcc, reply-to, attachments (5 files, 3 MB each, safe types); default mailbox preselected; template picker and insert-detail chips; send now or later; the success message says the provider *accepted* it, never *delivered*. Sending is a queue job: retries with backoff, a lease so two workers never send one message, a crash mid-send is shown as *outcome unknown* and left for a person. |
| F-EML-05 | Drafts | S | done | Save Draft keeps the message (private to its writer); continue editing, send or delete later. |
| F-EML-06 | Personalise from a customer | S | done | Picking a customer (or `?customerId=`) fills the address and name; `{{customer_name}}`, `{{company_name}}`, `{{sender_name}}`, `{{today}}` and more are filled in code; a missing value stops the send instead of sending "Hello {{name}}". |
| F-EML-07 | Email templates | M | done | Create, edit, duplicate, delete, live preview, simple editor with an optional HTML view; HTML sanitised; unknown variables refused on save; a template used by a rule cannot be deleted. |
| F-EML-08 | Email activity | M | done | Statuses Draft, Waiting, Sending, Accepted, Didn't send, Cancelled; search and filters; cancel a waiting message; retry a failed one (a confirm step when the outcome is unknown); who sent it and from which mailbox. No open or click tracking, no invented delivery status. |
| F-EML-09 | Automatic emails (WHEN / THEN / EMAIL / ACCOUNT) | M | done | Visual builder saving an ordinary automation with a `send_email` action. Offers only events the system really emits (`report.approved`, `delivery.failed`, `delivery.delivered`); others shown as coming soon. Refused when the template needs a detail the event cannot fill in. A run records "queued", delivery shows in Email activity. |
| F-EML-10 | Friendly errors and next steps | M | done | Every problem shows a plain sentence and one action (Reconnect, Try again, Edit, Contact your administrator); provider text only for the company owner. |
| F-EML-11 | Connection health and reconnect notices | M | done | Mailboxes are checked at least every 6 hours; a broken one shows a banner and a badge on the Email menu with a Reconnect button. In-app only: no notification email (the broken mailbox is the only sender). |
| F-EML-12 | Email permissions | M | done | `email.read`, `email.send`, `email.templates`, `email.accounts`, `email.rules` for owner and manager; `email.manage` (SMTP, shared mailboxes, everyone's activity) for the owner. Supervisors and workers have none. |
| F-EML-14 | Live email screens over a WebSocket | M | done | A database trigger announces every email or mailbox change; the API pushes an id-and-status note to the right open screens, which then fetch details normally. Accepted, Failed and Connected appear within a fraction of a second instead of after a poll. Falls back to polling. See docs/EMAIL_INTEGRATION.md §11a. |
| F-EML-13 | Delivery, bounce and open tracking, provider webhooks | W | not built | Send-only permissions cannot see them; reading a mailbox to learn bounces would break minimum permissions. See EMAIL_INTEGRATION.md §8. |

### Proposed additions (December 2026)

> Built in `apps/web` on the same demo store. Priorities need the team's agreement.

| ID | Feature | Pri | Status | Acceptance criteria |
|---|---|---|---|---|
| F-TEN-04 | Each exporter has one product line (sports goods, garments or surgical instruments) | S | doing | Products, departments and vendor work outside that line are not shown. In the demo it is `productLine` in `catalog.ts`; later it is chosen at sign-up. |
| F-DSH-06 | Calendar of ship dates, payments, lead follow-ups and customer tasks | C | doing | Each kind can be switched off. Exports an `.ics` file. |
| F-DSH-07 | Insights: order value per customer, rejects per stage, queues, lead steps, product mix | C | doing | Currencies are never added together. Exports CSV. |
| F-DSH-08 | Customisable dashboard, accent, theme and spacing | C | doing | Choices survive a reload. Risk colours do not change with the accent. |
| F-DSH-09 | Saved order views (filters, sorting and layout) | C | doing | Views can be added and removed. |
| F-ORD-14 | Issue list: report, filter and resolve | S | doing | An open issue moves the expected delivery date at once; resolving it moves it back. |

## 14. Won't do this year

- Payment processing or escrow (F-PAY-08)
- Customs, PSW and WeBOC filing
- Native iOS worker app polish. Android is the priority; iOS builds only as needed.
- RFID or IoT tracking
- Blockchain ledger. Our hash chain gives tamper-evidence without one; see the ADR in [DECISIONS.md](DECISIONS.md).

---

## MVP slice (mid-evaluation target)

`F-TEN-01..03, F-VER-01..04, F-IAM-01,02,04, F-TPL-01..03, F-ORD-01..08, F-VEN-01..03, F-WRK-01..05, F-DSH-01, F-AI-01..04 (email+portal), F-DPE-01..03, F-PAY-01..04, F-BUY-01..02, F-TRC-01..02, F-NTF-01..02, F-ADM-01, F-ADM-04`
