# AI and LLM Reporting: Exora

> How Exora uses LLMs: automated stage/chunk reports, buyer digests, delay messages and order intake extraction.
> **Core principle: the database states the facts; the LLM only writes the prose around them.**
> Related: [FEATURES.md §8](FEATURES.md#8-llm-reporting-and-communication-f-ai) · [ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md)

---

## 1. Use cases

| ID | Use case | Trigger | Output | Human in the loop |
|---|---|---|---|---|
| F-AI-01 | Stage/chunk report | `lot.stage_completed`, or a line crossing 20/40/60/80/100% at a stage | Buyer-facing update (email + portal + WhatsApp link) | Per buyer setting |
| F-AI-05 | Buyer digest | Daily or weekly schedule | Summary across the buyer's open orders | Per buyer setting |
| F-AI-06 | Delay explanation | `dpe.risk_changed` to `at_risk`/`late` | Draft message to the buyer | **Always** approve-first |
| F-PAY-05 | Payment reminder | `payment.due` / `.overdue` | Polite reminder draft | **Always** approve-first |
| F-ORD-11 | Order intake extraction | User pastes chat text or uploads a PO | Draft order JSON | **Always** human confirms |
| F-AI-08 | Owner summary (Urdu) | Daily | Internal summary | No (internal) |

## 2. Pipeline

```mermaid
flowchart LR
  E[Domain event] --> T{Trigger rules<br/>dedupe · cooldown}
  T --> F[Fact-pack builder<br/>SQL → typed JSON]
  F --> M[Minimise & redact<br/>buyer projection]
  M --> P[Prompt template<br/>versioned]
  P --> L[LLM call<br/>structured output]
  L --> V{Validators}
  V -- fail --> R[Retry once with errors<br/>→ else template fallback]
  V -- pass --> RN[Render<br/>placeholders → numbers<br/>Markdown → HTML/PDF]
  RN --> A{Report mode}
  A -- auto_send --> S[Send]
  A -- approve_first --> Q[Approval inbox] --> S
  S --> D[(report_deliveries)]
```

### 2.1 Trigger rules
- **Chunk thresholds:** report when a line's progress at a buyer-visible stage crosses 20/40/60/80/100%. The exporter can configure these.
- **Cooldown:** at most 1 stage report per order per 6 hours. Pending facts are merged into the next report.
- **Dedupe key:** `(orderId, stageCode, threshold)` plus the event ID. Retried jobs must not produce duplicate reports.
- **Buyer-visible stages only:** the exporter marks which stages buyers see (e.g. hide "Material issue").

### 2.2 Fact pack (the only input the LLM sees)

Built by `packages/ai/src/factpacks/stageReport.ts` *(planned)*. All numbers are computed **by code**.

```json
{
  "reportKind": "stage",
  "language": "en",
  "exporter": { "name": "Example Sports Pvt Ltd", "verified": true },
  "buyer": { "name": "Example GmbH", "contactFirstName": "Anna" },
  "order": { "code": "EX-2027-0042", "poNo": "PO-88121", "product": "Match football, size 5, machine-stitched" },
  "facts": {
    "F1": { "label": "stage", "value": "Machine stitching" },
    "F2": { "label": "qty_done_stage", "value": 3000, "unit": "pcs" },
    "F3": { "label": "qty_total", "value": 5000, "unit": "pcs" },
    "F4": { "label": "pct_stage", "value": 60, "unit": "%" },
    "F5": { "label": "reject_rate", "value": 1.2, "unit": "%" },
    "F6": { "label": "eta_p85", "value": "2027-03-14" },
    "F7": { "label": "promised_date", "value": "2027-03-15" },
    "F8": { "label": "risk", "value": "on_track" },
    "F9": { "label": "next_stage", "value": "Bladder insertion" }
  },
  "highlights": ["QC pass rate stable vs last week"],
  "photos": [{ "id": "…", "caption": "Stitched panels, lot 6" }]
}
```

Vendor names, worker names and phone numbers are **never** included in buyer fact packs. Actors appear only as pseudonyms, if at all.

### 2.3 Output contract

The model returns JSON that matches a zod schema (structured output / tool call):

```ts
const StageReportOut = z.object({
  subject: z.string().max(90),
  headline: z.string().max(160),          // may only reference facts as {{F2}}
  bodyMarkdown: z.string().max(1500),     // ditto, no raw digits allowed except in placeholders
  nextSteps: z.array(z.string()).max(3),
  tone: z.enum(["positive", "neutral", "attention"]),
  usedFacts: z.array(z.string()),         // e.g. ["F1","F2","F3","F6"]
});
```

The renderer replaces `{{F2}}` with a value formatted for the locale (`3,000 pcs`).

### 2.4 Validators (F-AI-03; these must have unit tests)
1. **Schema:** the zod parse passes.
2. **No free numbers:** a regex finds digits in the text outside `{{F#}}` placeholders. Allowed exceptions are the order code and PO number, which are injected as facts anyway. Any hit fails validation.
3. **Placeholder existence:** every `{{F#}}` exists in the fact pack.
4. **Risk consistency:** if `F8 = at_risk|late`, the tone must not be `positive`, and the text must mention the date.
5. **Banned content:** no vendor names (checked against the exporter's vendor list), no phone numbers or emails, no promises the facts don't support ("guaranteed").
6. **Length** and language check.

If validation fails, retry once with the validator errors added to the prompt. If it fails again, use the **deterministic template report** (no narrative). The report is never blocked.

## 3. Prompts

- Stored as versioned files in `packages/ai/prompts/<name>.v<N>.md` *(planned)*. `reports.prompt_version` records which one was used.
- The system prompt states the role ("You write concise, factual production updates from a Sialkot manufacturer to an international buyer"), the rules (placeholders only, no invented facts, ≤ 120 words, professional and warm), and the buyer language.
- Include 2–3 few-shot examples per report kind, covering on-track, at-risk and complete.
- Don't put secrets or other tenants' data in prompts.

## 4. Model selection and cost

| Task | Model tier | Notes |
|---|---|---|
| Stage/chunk reports, digests | Fast, low-cost tier (e.g. Claude Haiku class) | Short structured output. Target ≤ USD 0.01 per report. |
| Delay explanation, PO extraction from messy text or PDFs | Mid tier (e.g. Claude Sonnet class) | Needs more reasoning and document/vision input |
| Ask Exora (C) | Mid tier with tool use | Read-only tools, tenant-scoped |

- Model IDs come from config (`LLM_MODEL_REPORT`, `LLM_MODEL_EXTRACT`), never from hard-coded strings. Check the current model list in the provider docs when implementing.
- Use prompt caching for the static system prompt and few-shot block.
- Record `input_tokens`, `output_tokens` and `cost` per report in `reports` and `usage_meters`.
- Org-level monthly budget. When it is exceeded, fall back to template reports and alert the owner.

## 5. Delivery

- **Email:** HTML with the order header, progress bar, 2–4 photos (signed URLs, 7-day expiry), a "View live trace" button, and a PDF attachment for records.
- **WhatsApp:** pre-approved template, e.g. `production_update` with variables {buyer name, order code, stage, percent} and a link. The free-form body is **not** sent over WhatsApp.
- **Portal:** reports archive per order.
- Buyer replies to the email or WhatsApp go to `buyer.comment_added` (S).

## 6. Order intake extraction

Input: pasted WhatsApp text (Urdu, English or mixed), a PO PDF, or an image.

```ts
const ExtractedOrder = z.object({
  buyerName: z.string().nullable(),
  poNo: z.string().nullable(),
  requestedShipDate: z.string().date().nullable(),
  incoterm: z.enum(["EXW","FOB","CIF","CFR","DAP","DDP"]).nullable(),
  lines: z.array(z.object({
    productGuess: z.enum(["football","gloves","leather","garment","surgical","other"]),
    description: z.string(),
    quantity: z.number().int().positive().nullable(),
    attributes: z.record(z.string()),   // size, colour, logo, material
    unitPrice: z.number().nullable(),
    currency: z.string().length(3).nullable(),
  })),
  paymentTermsText: z.string().nullable(),
  fieldConfidence: z.record(z.number().min(0).max(1)),
  sourceQuotes: z.record(z.string()),   // field -> exact substring of input, for UI highlight
});
```

- The UI shows a side-by-side review: source text with highlighted quotes next to the form. Fields with confidence < 0.7 are highlighted.
- Nothing is persisted as an order until a human clicks **Create draft**.

## 7. Privacy and safety

- Data sent to the LLM is limited to the fact pack. For extraction, it is the user-provided text the user chose to submit.
- Personal data is minimised: first names only, no phone numbers or emails.
- Use a provider and settings that do not train on API data (check the provider's current data-use terms), and say this in the privacy notice.
- The prompt and response for each report are stored for 90 days for auditing, then the narrative is kept and the raw prompt deleted.
- Prompt injection: buyer comments and pasted chats are untrusted. Wrap them in delimiters, never give them tool access, and validate all outputs against the schema.

## 8. Evaluation (for the defence)

- **Golden set:** 50 fact packs (on-track, at-risk, complete, high reject rate), each with a reference report.
- **Automatic metrics:** validator pass rate (target 100% after retry), hallucinated-number rate (target 0), length, latency, cost.
- **Human eval:** 2–3 raters (ideally real merchandisers) score accuracy, clarity, tone and usefulness on a 1–5 scale.
- **Extraction:** 30 real-style chats and POs, scored with field-level precision and recall.
- Store results in `docs/eval/` *(planned)* and rerun them when prompts change.
