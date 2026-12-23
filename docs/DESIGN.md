# Design: Exora (UX, UI and design system)

> UX principles, information architecture, screens and design tokens for the three surfaces: **exporter web**, **buyer portal** and **worker app**.
> Implementation: web (Next.js) uses Tailwind 4 theme tokens in `apps/web/src/app/globals.css`, and mobile (React Native + Expo, run in Expo Go) uses `apps/mobile/src/constants/theme.ts`. Both scaffolds still contain the starter template styles, so replace them with the tokens below.
> Related: [PRD.md §4](PRD.md#4-users-and-personas) · [FEATURES.md](FEATURES.md)

---

## 1. Design principles

1. **Two very different users, two different apps.** The exporter web app can be dense and powerful. The worker app must be something a person with low literacy can use with one hand, on a cheap Android phone, in a dusty hall.
2. **Status at a glance.** Every order, lot and stage shows progress and risk in under one second, using **colour + icon + text** (never colour alone).
3. **Scan, count, snap, done.** A worker update takes at most 3 taps after scanning.
4. **Trust is visible.** Verified badges, the "verify trace" check, and the ETA confidence shown as a range.
5. **Calm automation.** Automation runs in the background. The UI shows what was sent and why, and asks only when a human decision is needed (approve report, re-plan).
6. **Urdu first on the floor, English for buyers.**

## 2. Personas and design implications

| Persona | Device and context | Implications |
|---|---|---|
| Owner | Laptop in the office, phone on the move | Responsive web. Dashboard readable on mobile. Weekly and daily summaries. |
| Merchandiser | Desktop all day, many orders | Keyboard-friendly tables, bulk actions, filters, approval inbox |
| Supervisor | Android phone on the floor | Team view, bulk update, big targets |
| Worker / Karigar | Shared Android phone, gloves or dirty hands, noise, low literacy, Urdu | Icons + Urdu text, 56 dp+ targets, numeric keypad, sound/vibration feedback, offline |
| Vendor | Own phone, small workshop, intermittent network | Same app in vendor mode. "Received from exporter" and "Sent back" flows. |
| Buyer | Desktop or phone, English, busy | Email-first. Portal shows one-page status, no training needed. |

## 3. Information architecture

### 3.1 Exporter web (`apps/web`, route group `(exporter)`)
```
/dashboard            Today: active orders, at-risk, output today, payments due, approvals waiting
/orders               Table | Board (by stage) · filters: buyer, status, risk, due
/orders/new           Manual form | Paste chat / upload PO (AI extract)
/orders/[id]          Overview · Lots · Timeline · Promise · Payments · Reports · Files
/production           Stage board across all orders, bottlenecks
/vendors              Directory · performance · attestations
/buyers               Buyer orgs · report settings · disclosure
/reports              Approval inbox · sent history
/payments             Produced vs paid · ageing
/settings             Org profile · verification · team & roles · templates · calendar · billing
```

### 3.2 Buyer portal (`apps/web`, route group `(buyer)`)
```
/b/orders             All orders across exporters, ETA, risk
/b/orders/[id]        Timeline · progress per lot · photos · reports · payments · verify trace
/t/[shareToken]       Public read-only trace (no login)
```

### 3.3 Admin (`apps/web`, route group `(admin)`)
```
/admin/verifications  /admin/orgs  /admin/usage  /admin/jobs (DLQ)
```

### 3.4 Worker app (`apps/mobile`: React Native + Expo, Expo Router routes in `src/app/`, run in Expo Go)

Every screen must work in Expo Go, so only UI and device modules bundled with Expo Go are used: `expo-camera` (QR + photos), `expo-haptics`, `expo-symbols`/`expo-image`, `expo-audio` (voice notes). New-assignment alerts are shown in the app rather than as remote push. File layout: [ARCHITECTURE.md §2.1](ARCHITECTURE.md#21-mobile-app-structure-appsmobile-react-native--expo-expo-go).

```
(auth)/phone          Enter phone → OTP → set PIN
(auth)/pin            Unlock
(tabs)/index          My tasks (today)
(tabs)/scan           QR scanner (center, largest tab)
(tabs)/issues         Report / my issues
(tabs)/me             Language, org switcher, sync status, logout
lot/[id]              Lot detail → current stage → Update
lot/[id]/update       Number pad + photo + submit
team                  (supervisor) team members, bulk update
```

## 4. Key screens

### 4.1 Worker: Update progress (the most important screen)

```
┌─────────────────────────────┐
│ ←  لاٹ 6 · Lot 6       ● آف لائن │  ← sync badge (amber when offline)
│ ⚽ فٹبال سائز 5               │
│ سلائی  · Stitching           │  ← stage icon + Urdu + English
│ ███████████░░░░  320 / 500   │
├─────────────────────────────┤
│  مکمل (Done)        [  120 ] │  ← big numeric field, autofocus
│  رد (Rejected)      [    3 ] │
│                             │
│  [ 📷  تصویر لیں ]            │  ← 64dp button, shows thumbnail after
│                             │
│ ┌─────────────────────────┐ │
│ │   ✔  جمع کریں  · Submit   │ │  ← 64dp, full width, green
│ └─────────────────────────┘ │
└─────────────────────────────┘
```
- After submit: haptic + check animation + "محفوظ ہو گیا" (Saved). It syncs later if offline.
- Validation: done + rejected cannot exceed the remaining quantity. Errors appear in Urdu with an icon.
- Number input uses the numeric keyboard. A ± stepper is offered for small corrections.

### 4.2 Exporter: Order detail
- **Header:** order code, buyer, product thumbnails, status pill, **ETA range** ("9–14 Mar · 85%"), risk pill, verified buyer indicator.
- **Stage matrix:** rows = lots, columns = stages. Each cell shows a mini progress bar coloured by state, and the assignee (vendor/section) on hover.
- **Right rail:** payment milestones (produced % vs paid %), next report scheduled, recent issues.
- **Tabs:** Timeline (events + photos), Promise (ETA history sparkline + explanation), Reports, Files.

### 4.3 Exporter: Report approval inbox
- A list of pending reports, each with the order, buyer, trigger and time.
- Detail view: rendered email preview, editable text (placeholders locked as chips), photo selection, and **Approve & send / Edit / Reject**.
- Show "Facts used" as a side panel so the merchandiser can check the numbers.

### 4.4 Buyer: Order trace
- A single column, readable on mobile.
- Top: verified exporter badge, order code, ETA range with confidence, risk in plain English.
- Vertical **timeline of stages** showing state, dates, quantities, pseudonymous partner label, attestations and photos.
- **"Verify history"** button → "✓ 128 events verified, unchanged since recorded".
- Reports archive and payment milestones (if enabled).

### 4.5 Order intake (AI)
- Split view: pasted chat or PDF on the left, with highlights; the extracted form on the right. Low-confidence fields have an amber outline and a "check" label.

## 5. Design tokens (proposed)

### 5.1 Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--color-bg` | `#F7F8FA` | `#0E1116` | App background |
| `--color-surface` | `#FFFFFF` | `#161B22` | Cards |
| `--color-border` | `#E3E7ED` | `#2A313C` | |
| `--color-text` | `#111827` | `#E6EAF0` | |
| `--color-text-muted` | `#5B6472` | `#9AA4B2` | |
| `--color-primary` | `#0F6E5A` (deep green, Pakistan-flag adjacent, industrial) | `#3CC19E` | Primary actions |
| `--color-accent` | `#E0A100` (stitch-thread gold) | `#F2C14E` | Highlights, verified badge |
| `--color-ok` | `#1F8A4C` | `#4ACB7F` | on_track, done |
| `--color-warn` | `#B76E00` | `#F0A63A` | at_risk, offline, pending approval |
| `--color-danger` | `#C0362C` | `#FF6B5E` | late, rejected, overdue |
| `--color-info` | `#2563EB` | `#6EA0FF` | in_progress |

All text/background pairs must meet WCAG AA (4.5:1). Check each pair when implementing.

### 5.2 Status semantics (use everywhere)

| State | Colour | Icon | Label EN / UR |
|---|---|---|---|
| pending | muted | ○ clock | Pending / باقی |
| in_progress | info | ◐ | In progress / جاری |
| done | ok | ✔ | Done / مکمل |
| on_track | ok | ✔ shield | On track / وقت پر |
| at_risk | warn | ⚠ | At risk / خطرہ |
| late | danger | ⏰ | Late / تاخیر |
| rejected / overdue | danger | ✖ | Rejected / رد · Overdue / واجب الادا |
| offline / unsynced | warn | ☁̸ | Not synced / محفوظ نہیں ہوا |

### 5.3 Typography
- **Web:** Inter (or the system UI font) for UI, with tabular numerals for quantities and money (`font-variant-numeric: tabular-nums`).
- **Urdu:** Noto Nastaliq Urdu for headings and labels where it renders well. Use Noto Sans Arabic/Naskh for dense or small text and numbers, because Nastaliq needs extra line height (≥ 1.8).
- **Scale (web):** 12 / 14 / 16 (body) / 20 / 24 / 32.
- **Scale (worker app):** body 18, numbers 28–40, buttons 20.

### 5.4 Spacing, shape and motion
- 4 px base grid. Radii: 8 (inputs), 12 (cards), 999 (pills).
- Worker app: minimum tap target **56 dp** (primary actions 64 dp), 16 dp screen padding.
- Motion: 150–250 ms ease-out. Respect reduce-motion. No decorative animation in the worker app apart from submit feedback.

### 5.5 Iconography
- One consistent outline icon set (e.g. Lucide on web; SF Symbols/Material via `expo-symbols` on mobile).
- Stage icons, one per stage code: cutting ✂, printing 🖨, stitching 🧵, bladder 🎈, QC 🔍, packing 📦, shipping 🚢, forging 🔨, polishing ✨. Each is paired with text.

### 5.6 Exporter web look (December 2026)
For `apps/web` this replaces the colours, font and radii in 5.1, 5.3 and 5.4. The source of truth is `apps/web/src/app/globals.css`.
- **Colours:** warm cream canvas `#F3F0EA`, white cards without borders, charcoal `#22252B` for primary actions with yellow `#FFD23F` text, yellow `#FFCB21` as accent. Coral, yellow and lime blocks show late, at risk and on track. Pastel yellow, blue and pink cards for running orders.
- **Font and shape:** Urbanist, large light numerals. Radii: 26 cards, 14 inputs, pill buttons, rounded-square avatars.
- **Sidebar:** one white panel with grouped links (Sales, Work, Follow-up), counts of what needs action, favourite customers, light/dark switch and profile. It collapses to floating icon rails with tooltips; the choice is kept in `localStorage` (`exora-nav`). On phones it is a drawer.
- **Top bar:** search (⌘K / Ctrl+K), notifications, and one Create button for orders, leads and customers.
- **Avatars:** the photo if one was added, otherwise initials. Photos are kept in the browser tab only until file storage exists.
- Every coloured segment has a label or a count, and draft and shipped use dots and hatching, so state never depends on colour alone.
- Light by default. Chart colours `#4A86E0` / `#DDA800` (dark `#5B8FE0` / `#C4922A`) were checked for colour-blind separation; values are always labelled.
- New routes: `/leads`, `/buyers` (shown as "Customers") and `/profile`.
- **More screens:** `/calendar`, `/planner` (F-DPE-07), `/issues` and `/insights`. The sidebar now has Home and Calendar at the top, and Order planner, Issues and Insights in their groups.
- **Dashboard:** a soft gradient greeting card with the most urgent order in charcoal and six quick actions. People can hide and reorder the cards below it (`exora-dashboard` in `localStorage`).
- **Appearance:** Settings > Appearance offers five accents (`data-accent`), light or dark, comfortable or compact spacing (`data-density`, which scales Tailwind's `--spacing`) and the sidebar width. Use `accent` for brand highlights only. At risk always uses `amber`, so changing the accent never changes a meaning.
- **Mo CRM glass look (December 2026, supersedes the colours and sidebar above):** pale blue canvas `#EDF2FB` with a fixed pastel glow (peach, pink, blue), frosted-glass cards (`.rounded-card`, `.glass`, `.glass-strong` in `globals.css`), black pill buttons, white raised active tabs. Urbanist is kept. Charts are black and grey. Navigation is a floating icon rail (thin 1.5 px outline icons, tooltips, drawer with labels on phones). The top bar holds the page title (portalled from `PageHeader`), a ⌘K command palette trigger, notifications, profile and Create. The dashboard overview is in `features/dashboard-overview.tsx`. The overview grid has four columns from 1280 px and two below. The same look is on Issues (support-queue layout), Payments (invoice list with aging and expected cash), Insights (quota gauge, customer tiles, goals) and Automations (workflow builder canvas). Each payment row links to `/payments/[id]`, an invoice document view (Preview / Payments / Activity tabs, PAID stamp once settled, amount-due card and timeline); PDF uses the browser print dialog. The lead pipeline board (`/leads?view=pipeline`) has a stats row and glass stage columns with per-currency totals, draggable lead cards, next-step lines and a score chip. Each issue opens a thread page (`/issues/[id]`): the report as a chat bubble, a system line with the delay it added, team notes as dark bubbles (kept in localStorage `exora-issue-notes`, never shown to buyers), a suggested next step by issue kind, and a properties panel. `/login` is a glass sign-in card (email and password checks, show/hide password) that opens the demo workspace; the web app has no real sign-in yet, so nothing is sent. `Rail icons follow the reference rail (Home, Calendar, Megaphone for CRM, Ticket for Leads, UsersRound, a rounded checklist square for Orders, Wallet, ChartPie); The rail expands over the page on hover or keyboard focus to show full names (one eased width transition, labels fade in, no per-icon tooltips); on phones it is the labelled drawer. The dashboard below the Overview has two columns: Needs you today, In production and Look closer on the left, Leads, Inbox and the calendar week on the right (the old "Order numbers" card was dropped as a duplicate of the Overview). `/forecast` shows cash due, shipping value and weighted lead value by month. `Tile` is now a glass card with a small colour dot, not a coloured block. `PageHeader` only portals into the top bar after mount, so the first client render matches the server.
- **Live demo:** the play button in the top bar records simulated progress every 2.5 seconds (F-ADM-04). It is always labelled "Simulated".

## 6. Localisation and RTL

- All strings live in `packages/shared/i18n/{en,ur}.json` *(planned)*. Never hard-code UI text.
- The worker app follows the layout direction from the locale. Test every screen in RTL.
- Numbers: show Western digits (0–9) by default, which is the common practice on Pakistani shop floors. Make this configurable.
- Dates: `DD MMM` for workers ("10 فروری"), ISO-like for buyers.
- Stage names are stored with both `name_en` and `name_ur`.

## 7. Accessibility and field conditions

- Colour is never the only carrier of meaning.
- Large text mode works without the layout breaking.
- High contrast outdoors: avoid low-contrast greys on the worker app.
- Audio and haptic confirmation on submit and on scan success or failure.
- Offline state is always visible. Unsynced count badge on the Me tab.

## 8. Notification and report visual style

- Emails use a single column at 600 px. Header: exporter logo + "Verified" badge. Body: progress bar image, 2–4 photos, CTA "View live trace".
- PDFs use the same layout with a footer "Generated by Exora · trace hash: ab12…".

## 9. Usability testing plan

- Paper prototype (P0) with 3 workers.
- Clickable prototype (P1) with 3 merchandisers.
- Working app (P2, P6) with ≥ 5 workers: task success, time on task, error count, SUS. Run the tests in Urdu.
- Record the findings in `docs/research/usability-*.md` *(planned)*.

#### Deal page, Inbox and week view (from the Mo CRM walkthrough video)
- **`/leads/[id]` (`features/deal.tsx`)**: a lead as a full page. Stage pills, four stat tiles, a "Next best step" card (the earliest open step, or a suggestion by stage), an activity feed with a composer that logs a call or note, people, details and open steps. "Chance to win" is a planning guess by stage, not a prediction. Pipeline cards link here.
- **`/inbox` (`features/inbox.tsx`)**: every logged conversation for leads and customers, newest first, with a "waiting for you" filter, thread, suggested replies and a composer. Nothing is sent from Exora; it logs the message.
  - Update (December 2026): the Inbox page was removed (no `/inbox` route, no menu entry). Messages are still logged on each lead and customer, and the dashboard and profile keep their small inbox panel.
- **Calendar**: Month/Week toggle. The week view lists items per day (the data has dates, not times, so there is no hour grid).
- **Not built**: the call recap screen (no recordings or transcripts exist) and the revenue "Won" chart with hover tooltips.

#### Login and pipeline footers (second pass on the Mo CRM video)
- **Login**: form card on the left (email and password with icons, Show/Hide, Keep me signed in, Forgot password, Sign in with a spinner, Continue with SSO), sample cards on the right from `lg:`. Still a demo: nothing is sent, SSO and "keep me signed in" do nothing real, and "Forgot password" says it is not set up.
- **Pipeline**: each column ends with a footer: weighted value (value times the stage guess in `ODDS`, exported from `features/deal.tsx`) and average age in days. The Leads switch gained a Forecast tab that opens `/forecast`.

#### Login is connected to the API
- `POST /api/auth/login` (`apps/web/src/app/api/auth/login/route.ts`) validates with zod, calls the API's `POST /v1/auth/login` from the server (`API_URL`, default `http://127.0.0.1:4000/v1`) and stores the tokens in httpOnly cookies `exora_access` and `exora_refresh` (refresh lasts 30 days only if "Keep me signed in" is ticked). The browser never sees the tokens.
- Wrong password, rate limit and "API not running" each show their own message. "Open demo workspace" skips the API.
- **Route protection** (`apps/web/src/proxy.ts`): every page except `/login` needs a session cookie (`exora_access`, or `exora_demo` for the sample workspace). It only looks at cookies; the API still checks the real token. With only a refresh cookie, the visitor goes through `GET /api/auth/refresh?next=...`, which swaps it for new tokens and returns to the page (rotation, so each refresh token works once), or sends them to `/login` if the API says 401. `next` is accepted only as a same-site path.
- **Sign out**: the rail has a Sign out button (`POST /api/auth/logout`, which ends the API session if reachable and always clears the cookies). `POST /api/auth/demo` sets the browser-session demo cookie.
- **Not done yet**: the screens still show sample data, and the API does not yet serve the orders, customers and leads they use. Signing in as a real user therefore opens the same sample workspace. The next step is loading real data from the API.

#### Invoicing in Payments, and the pipeline board (third pass on the Mo CRM video)
- **An invoice is one payment of an order** (a milestone). The number `INV-<order>-NN` is derived; there is no invoice table. Milestones gained two optional fields, `sentAt` and `reminders`, kept in the web demo store (`invoiceSent`, `receiptReverse` actions). Rules live in `lib/domain/invoices.ts` and are tested.
- **Status**: Draft (never sent) → Sent → Due today → Overdue Nd, or Partly paid, or Paid. Being late wins over everything except paid. There is no "Viewed" status: Exora cannot know that a customer opened an e-mail.
- **Payments screen**: tabs All / Drafts / Sent / Overdue / Paid with counts, four stat cards (Outstanding, Overdue, Paid this month, Avg. days to pay), a sortable table with a ⋯ menu per row (Open invoice, Send invoice or reminder, Record payment, Mark as paid, Mark as unpaid, Print or save as PDF), receivables aging in four buckets, expected cash for six weeks, and a "reminders due today" banner that opens a list of e-mails.
- **Sending**: "Send" opens the e-mail in the person's own mail app (`mailto:`) and notes that it was prepared. Exora sends nothing itself (project rule: no external calls from the request path). A reminder is offered again only after 7 days.
- **Mark as unpaid** takes back the last payment and writes an order event; the order history keeps the record.
- **Invoice page**: Send invoice / Send reminder, Mark as paid, Record payment, Mark as unpaid, Copy link, PDF (`?print=1` opens the print dialog), a PAID stamp, and a timeline with created, sent, reminders, due and payments.
- **Pipeline board** (`/leads?view=pipeline`): five stat cards, a filter by where the lead came from, a win-chance bar on each card (a planning guess by step, from `ODDS`), "Add lead" per column and weighted/average-age footers. The Leads switch reads List / Board / Forecast.

#### Order pipeline (`/orders`, default view; fourth pass on the Mo CRM video)
- **Board**: one column per step an order goes through: Draft, Confirmed, In production, Ready to ship, Shipped (shipped and closed together) and On hold (shown only when an order is held, or while one is dragged). Each column shows its count, value per currency (never added across currencies) and a footer with value and either average age or average share made.
- **Cards**: buyer, order number and product, value and pieces, a production bar, "Now: <stage>, n lots", ship date with days left or late, and money received. Late and at-risk orders get the risk pill.
- **Moving an order** (drag, the "Move to" list, or the main button: Confirm, Resume, Mark shipped, Close) follows the same rules as the order page, from `ORDER_TRANSITIONS`. Not allowed: going back, ready to ship while lots are still in production (it happens by itself when the last lot is packed), closing with payments open. A message says why. Putting on hold, cancelling, and shipping before the advance is paid ask for a reason first and write it to the order history.
- **Stages**: on running orders, "Stages" lists each lot with the stage it is at and a Record button (same dialog as the order page), so progress can be recorded without leaving the board.
- **Order page**: a step bar (Draft to Closed) shows where the order is; held and cancelled orders say so.
- The earlier board that groups lots by production stage is still there as "By production stage". Five stat cards: open orders, in production, shipping in 14 days, needs attention, ready but not paid.

### Automation engine screens (December 2026)
`/automation` (the engine moved here from `/automationengine`) uses the existing glass look, `PageHeader` and `Panel`, with its own 216 px section sidebar (grouped, collapsing to a menu button on phones). Status uses `StatusBadge` (colour plus text, never colour alone). Tables are real `<table>`s with cursor paging and skeleton, error and empty states. Charts are small CSS bars with a "Show as table" alternative. Destructive actions use a confirmation dialog that shows the server's error inline. Pages for features with no backend say so and have no controls.


#### Polish pass over every screen
- Checked all exporter screens at desktop (1280) and phone (390) width for sideways scrolling, stuck loading, missing headings and tiny tap targets.
- **Fixed**: Inbox no longer scrolls sideways on a phone; Issues queue table is no longer clipped (the side column moves below it until very wide screens); Insights customer cards keep a natural height; Production no longer leaves a blank gap (the two small panels stack on the left, daily output on the right); the PAID stamp on an invoice no longer covers the line items; text links on the dashboard, CRM and Production now have a 24 px hit area.
- **Stat tile rows** (`tile-row`) swipe sideways on a phone instead of stacking into a tall column, on Orders, Payments, Leads, Issues and Forecast.

#### Leads
- The list rail has a search box and shows value and stage on each row; the detail panel has a "Full page" link and a four-tile summary (deal value, chance to win, next step, handler).
- Board stat tiles with several currencies stack one per line so tiles stay level; long company names wrap to two lines instead of truncating. `?view=forecast` redirects to the Forecast page.

#### Customers
- Profile tabs: Overview, Orders, Invoices, People, Business details, Reports and privacy. Tab labels show counts.
- Overview adds average order, last order, average days to pay and payment terms, plus the private notes and tags.
- Invoices tab lists every invoice for the customer with status and amount still owed, linked to the invoice page.
- Business details (tax or VAT number, invoice email, usual payment terms and delivery term, address, website, tags, private notes) are optional fields on the customer. Terms and delivery term pre-fill a new order for that customer; the tax number prints on the invoice. Demo state only for now; the database and API for these fields are not added yet.

#### Leads restored, Customers aligned with the deal page
- The Leads list-and-detail layout is back to the earlier version (rail, score ring, Up next, People, Messages); the search box and summary tiles added on 22 Dec were removed.
- The customer profile now follows the deal page and the support ticket customer card in the reference videos: a compact header (photo, name, status, contact line, actions), a row of four summary tiles (total ordered, still owed, active orders, late or at risk), then the tabs. Overview shows a snapshot, private notes and the three latest orders. Neither video has a customer list page, so the rail on the left is ours.

#### Customer profile (from the contact profile reference)
- Layout follows the reference: a pill tab bar on top; on the left a profile card (photo, name, status, Email / Call / Chat / Order buttons), an About list, the main contact, the next step and tags; on the right four tiles (lifetime value, open orders, still owed, last contact), an "Orders by month" bar chart, a "Relationship health" score and the recent orders, notes, next steps and messages.
- Relationship health is a plain score: starts at 50, plus or minus for overdue payments, late or at-risk orders, contact in the last 14 days and number of orders. The three small tiles under it show payments paid, orders on time and average days to pay.
- The Orders tab is the complete order history: every order including drafts and cancelled, newest first, with a filter (All, Active, Shipped or closed, Draft or cancelled), ordered and ship dates, value, production progress, payments and status, plus an order and payment history list.

#### Reports (from the Reports reference)
- Reports now has four tabs: Revenue, Orders, Production and Buyer reports (the approve-and-send queue moved here as a tab; links to it use `/reports?tab=buyer`). Revenue follows the reference: four summary tiles with small bars, ordered and received by month, share of orders by customer, a customer leaderboard and the lead-to-customer funnel. `/insights` stays as the detailed analytics page.
- A customer picker and an order picker (`?customer=` and `?order=`) scope every tab to that customer or order. Revenue shows that order's payments instead of the customer share, the leaderboard becomes an order list, and Production shows the lots instead of the factory-wide daily output.
- **Ready to send**: with a customer or order picked, a panel builds the customer's update from order data (`lib/domain/customer-report.ts`) with status, progress, ship dates and payments only (buyer projection; no vendor names or internal data; every number comes from order data). Send by email and Send by WhatsApp open the person's own app with the text filled in; Copy text and Print or save as PDF are there too. Nothing is sent from Exora, so no queue job is involved yet. Sending through the worker queue is the later step.
- Update (reports are order reports only): Revenue moved to **Insights** (`/insights?tab=revenue`, with an Overview, Revenue and Orders switch; what is still to come stays on **Forecast**, and the Revenue view's "Coming up" panel links to it). The Orders overview moved there too (`?tab=orders`); the Production tab is gone because the Insights overview already has those panels. **Reports** now has three tabs and no money charts:
  - **By customer** (`/reports`): the customers on the left, those with late or at-risk orders first, each with its open orders, share made and a Late, At risk or On track pill. For the one picked: four figures (open orders, made so far, next ship date, needs a look), a table with one row per order (where it is, made, ships, whether the date holds, and an **Order report** button) and the **Ready to send** update for all of that customer's orders.
  - **By order** (`?tab=orders&order=`): the orders on the left (late first, then open, then shipped), with a customer filter. For the one picked: made so far, where it is, ship date against what the customer asked for, whether the date holds and what is slowest, each lot with its stage and progress, the messages already made for the order, and its own **Ready to send** update.
  - **Approvals** (`?tab=buyer`, with the waiting count): the approve-and-send queue, unchanged. It can still be narrowed with `?customer=` and `?order=`.
  The page's export is now the order status list (customer, order, status, where it is, made, ships, date holds). Logic is in `lib/domain/order-report.ts` (tested). The sent update still lists each order's payments, because that is what a customer is told about their own order.
- Update (Insights and Production layout): both pages follow one pattern. Headline tiles first (`features/stat-tile.tsx`: a label, one number, a short note, an optional spark), then sections with a heading and one line saying what the section is for (`Group`). Inside a section, panels sit in pairs that end on the same line. **Insights** overview sections: Production (quota gauge beside team goals, then daily output), Customers (progress by customer beside orders by customer), Quality and workload (rejects beside work waiting), Sales and products (lead steps beside product mix). **Production**: tiles, then the stage list beside the picked stage's detail, then daily output. Daily output is drawn once per page, by the dashboard's `OutputBars`. On a phone the page title is smaller (18px) and cut with an ellipsis rather than running under the top bar's buttons.
- Update (F-UX-02, F-UX-03; Settings and Exora AI): Settings is a two-part page: a section list on the left (a row of pills that scrolls sideways on phones) and the section on the right, built from the same panels and choice tiles (`features/settings-ui.tsx`: `Choice`, `Toggle`). Looks are stored as `data-*` on `<html>` (`lib/look.ts` lists every value and builds the first-paint script): `data-accent` (including `custom`, with `--custom-accent` and `--custom-on` set inline), `data-density` (compact, roomy), `data-radius` (sharp, soft, through `--r-card` and `--r-field`), `data-text` (a `zoom` on `#main` only), `data-bg="plain"`, `data-glass="solid"`, `data-motion="reduce"`, `data-contrast="high"`; "match device" sets `data-theme-mode="auto"` and follows the system. Exora AI is a round black pill with the robot on a soft blue disc (`components/exora-bot.tsx`, drawn in SVG so it is sharp at any size, with a slow wink, and a small thought cloud with three pulsing dots on the button and the typing bubble; both stop moving when motion is reduced) at the bottom right; the window is 408 px wide, glass, with the user's messages in black and the answers on the sunken surface. Folded-menu counts are 18 px round badges with a 2 px ring, placed outside the clipped row.

#### Order planner
- The verdict is now a glass card on the app's wash gradient (not a flat colour block): a status chip (On track, Tight, Too late), the headline, a ready bar and three tiles.
- The ready bar runs from today to the buyer's ship date. The coloured segment is the 50% to 85% window when the order is likely ready, and the dark flag is the ship date, so a late answer is visible at a glance.
- Tiles: most you can promise, days to spare (or days late), and the number of stages. Each plan card says how many days it has to spare or is late, and the quickest plan has an outline.
- A new optional "For customer" field is passed to the new-order form as `&buyer=`, which also pre-fills that customer's payment terms and delivery term.

#### Vendors
- Summary tiles on top: vendors (and how many use the app), pieces waiting with vendors, average speed, and papers to renew. Search, the kind-of-work and sort menus, and filter chips (All, Needs attention, Free now, On the app) narrow the list. "Needs attention" means slow (under 75% of plan), often late (under 80% on time) or papers expired or ending within 30 days. Starred vendors sort first. Export CSV downloads the list.
- Each card opens a vendor page (`/vendors?id=`) with Call and WhatsApp, a favourite star and Invite to the app (for vendors you update for them). Tabs: Work now (the lots they hold, linked to the order, with days to clear), Performance (speed, on time and quality bars with a plain-words note), Papers (add, renew or remove child labour, fair wage, fire safety and audit papers with expiry) and Terms and notes (contact person, payment terms, capacity, notes).
- These details are for the exporter only and are never shown to buyers. They are demo state for now: `updateVendor` in the store, with contact person, payment terms, notes and favourite on the `Vendor` type, and no database or API yet.

#### Invoice stamps
- An invoice that still has money to pay now carries a red stamp in the same place and style as the green PAID stamp: UNPAID (or PART PAID once something has been received), with a line under it saying how many days overdue, due today, or the due date. It switches to PAID when the invoice is marked paid, and back if it is marked unpaid.

#### Sign-in and sign-up (Clerk)
- Clerk's prebuilt screens are restyled in `apps/web/src/lib/clerk-appearance.ts` and applied once on `ClerkProvider`: Urbanist, pill fields and buttons, a flat primary button, and colours taken from the app's CSS variables, so dark mode and the accent choice follow along. Clerk's own card is transparent; the page puts it in one frosted-glass card.
- Headings come from `clerkLocalization` ("Welcome back", "Create your account"), so they no longer say "My Application". The name in the Clerk dashboard still shows in emails.
- `/login` is the sign-in card plus "Open demo workspace" below a divider and the product preview beside it. `/sign-in` and `/sign-up` use the same frame (`components/auth-frame.tsx`). On a phone the card is full width and the footer flows under it.
- The "Development mode" label and "Secured by Clerk" line are Clerk's and stay until the app is moved to a production instance.

#### Account menu
- The profile pill in the top bar now opens a dropdown (it used to be a plain link to the profile page). It shows who is signed in (name, role, company, and the Clerk email, or "Demo workspace, sample data"), then My profile, Organisation, Team and roles, Linked accounts, a Dark mode switch and Sign out. It closes on Escape, an outside click or choosing a link, and the chevron turns while it is open. Below the `md` breakpoint the same links are in the side drawer.
- Fix: the top bar's fade mask used to clip anything that opened below the bar, so the account, notifications and Create menus could not be seen. The blur and fade now sit on their own background layer.

#### Automation console frame and sign-in
- `/automation` is not inside the Exora shell. It has its own top bar (the mark and "Exora Automation", the page title docked in the bar as in the Exora app, and an account menu with the person, company and role, a dark mode switch and sign out) over the 216 px sidebar. On a phone the bar keeps only the mark so the title has room.
- Signed out, every `/automation/...` address shows the console's own sign-in: one glass card (Sign in, and Create account where the server allows it) with a plain "how a workflow reads" example beside it (labelled Example, no figures). It says the sign-in is separate from the Exora app and links to the Exora app's sign-in. After signing in the person stays on the address they asked for.
- The account menu follows the same rules as the Exora app's: closes on Escape, an outside click or choosing an item, and is never clipped by the bar's fade (that sits on its own layer).
- Update (ADR-035): the sign-in card holds Clerk's form (Google and email, no sign-up link, Clerk's own heading hidden because the card has one) instead of the custom form. A signed-in person who is not the administrator sees no console screen, only a card ("Automation is for the administrator only", with Open the Exora app and Sign out); the administrator's account menu and sidebar header carry an "Administrator" label. Signed in as the administrator with no company: a "Set up your company" card with Sign out. Clerk's card box is `overflow: visible` so its "Last used" badge above the first button is not cut off. If the API cannot verify the sign-in, a card says so and names `CLERK_SECRET_KEY`.
- Update (F-AUT-16): the frame now matches the Exora app (docs above describe the earlier brand pill and 216 px sidebar). A floating glass icon rail (92 px, labels unfold on hover or focus, a drawer on phones) replaces the sidebar; groups are Monitor (Overview, Executions, Approvals, Queue and workers, Analytics), Build (Workflows, Templates, Triggers, Schedules, Events), Intelligence (AI agents, Agent runs, Models, Business rules) and Connect and govern (Integrations, Audit logs). The Builder is not listed: it opens from a workflow and Workflows stays lit. Settings and "Back to the Exora app" sit with the tools at the foot. A top bar holds the docked page title, a search button for the ⌘K / Ctrl+K palette, the account menu and a black Create menu (New workflow, From a template, Try an AI agent). The Overview is a greeting with a one-line status, a pill switcher (Overview, Executions, Approvals, Queue, Analytics), the period switch and New workflow, then `Stat` cards in the dashboard's card style; with `href` a card links to its page. `/automation/workflows?new=1` opens the create dialog.
- Update (F-AUT-17, Play in the builder): a green **Play** button sits beside Validate. While it is on, a control row (previous, play or pause, next, speed, Change the data, close) and a plain sentence ("Data moves from A to B", "A is working on the data", "Finished at C. 8 steps were not reached") sit above the canvas; the node library and settings panel step aside so the flow gets the width, and the bottom panel follows the current step on "Node data" (came in, went out). On the canvas: the connection into a step shows a dot travelling once, then stays green with a small chip of what travelled (field names or an item count); a step glows blue while working, then shows a green ring and its result line; steps that call outside show an EXAMPLE tag; the unchosen side of a choice goes faint and dashed; steps never reached fade and say so. Someone who prefers reduced motion gets short, still steps.
- Update (F-AUT-19, steering the play): in the Node data panel of a play, a step that is not really run shows a quiet **Change this example** button (and "Use the made-up one again" once changed), and a Human approval shows a three-way pill, **Approved / Rejected / No answer**, in the same pill style as the speed control. The panel follows the step that is playing, so clicking a step on the canvas pins it; the finished message says so ("Click a step to see its data or change what it does"). A step the person changed has a blue **YOURS** tag where a made-up one has the amber EXAMPLE tag, and the bar reads "2 changes of yours" with a **Reset 2 changes** button. The JSON dialogs (starting data, a step's example) keep a bad answer open with the reason in a red line instead of closing; their left-hand button puts the made-up value back.
