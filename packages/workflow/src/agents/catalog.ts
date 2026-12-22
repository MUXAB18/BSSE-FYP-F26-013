import { z } from "zod";
import { defineAgent, DEFAULT_LIMITS, AgentRegistry, type AgentDefinition, type ToolGrant } from "./definition";
import { createToolRegistry, type ToolRegistry } from "./tools";

/**
 * The thirteen built-in agents (Chunk 12). They are not one agent with thirteen names: each has its own job, its own tools, its own
 * permission scope, its own input and output, its own limits, and its own rule for when a person must look at what it produced.
 *
 * What every agent shares is what the framework enforces: reads only, tools through the registry, numbers only from the input or a
 * tool result, no agent starts another. Two agents (buyer communication, payment reminder) and the documentation agent are
 * buyer-facing: they cannot hold vendor tools, must omit worker names and internal notes, and always go to a person first.
 */
const str = (max: number, min = 1) => z.string().trim().min(min).max(max);
const id = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
const list = <T extends z.ZodType>(item: T, max: number, min = 0) => z.array(item).min(min).max(max);
const language = z.enum(["en", "ur"]);
const confidence = z.number().min(0).max(1);
const grant = (tool: string, ...omit: string[]): ToolGrant => ({ tool, ...(omit.length ? { omit } : {}) });
const NOW = grant("time.now");
const STAGE_HIDDEN = ["assigneeType", "assigneeName"];

const draftLine = z.object({ sku: str(60).nullable(), description: str(200), quantity: z.number().int().positive().max(10_000_000), unitPrice: z.number().nonnegative().nullable() }).strict();
const issue = z.object({ severity: z.enum(["info", "warning", "blocking"]), message: str(300) }).strict();

// 1 ─ Order processing ──────────────────────────────────────────────────────────────────────────────────────────────────────
const orderProcessing = defineAgent({
  id: "order-processing", name: "Order Processing Agent", role: "intake", audience: "internal",
  description: "Reads a received purchase order and prepares an order draft for a person to confirm, flagging gaps and possible duplicates.",
  instructions: `You turn a purchase order that a buyer sent (pasted text from a PO, an email or a spreadsheet) into a draft order. You do not create the order: a manager confirms the draft first.
Work like this: look up the buyer with buyer_get, then list that buyer's recent orders with order_list to see whether this PO number already exists. Read the document and extract each line exactly as written: description, quantity and unit price. Do not convert currencies, do not round, do not total anything.
If something is missing or contradictory (no currency, a quantity that is not a whole number, a ship date before today, a price for some lines only), record it under issues with the right severity. Use "blocking" when the order cannot be created without an answer.
If the buyer already has an order with the same buyer PO number, put that order's code in possibleDuplicateOrderCode. Give a confidence between 0 and 1 for how sure you are the draft matches the document.
Dates are written as YYYY-MM-DD. If the document gives no date, use null.`,
  model: { temperature: 0.1, timeoutMs: 60_000, maxOutputTokens: 1_800 },
  tools: [grant("buyer.get"), grant("order.list"), grant("order.get"), NOW], permissionScope: ["orders.read"],
  input: z.object({ customerId: id, documentKind: z.enum(["purchase_order", "email", "spreadsheet"]).default("purchase_order"), documentText: str(12_000) }).strict(),
  output: z.object({
    draft: z.object({ buyerPoNo: str(60).nullable(), currency: str(3).nullable(), requestedShipDate: date.nullable(), incoterm: str(20).nullable(), notes: str(500).nullable(), lines: list(draftLine, 50, 1) }).strict(),
    issues: list(issue, 20), possibleDuplicateOrderCode: str(40).nullable(), confidence,
  }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 6, maxModelCalls: 8, maxOutputTokens: 2_400 },
  handoff: { required: "always", kind: "order_creation" }, numberExemptKeys: ["confidence", "requestedShipDate"],
  describe: (r) => ({ title: `Order draft${r.draft.buyerPoNo ? ` for PO ${r.draft.buyerPoNo}` : ""}`, action: "Create this order from the draft", summary: r.issues.find((i) => i.severity === "blocking")?.message }),
  sampleInput: { customerId: "00000000-0000-4000-8000-000000000001", documentKind: "purchase_order", documentText: "PO-88121. Match football size 5, qty 5000 at 4.20 USD each. Ship by 2027-04-15." },
});

// 2 ─ Chat to order ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const chatToOrder = defineAgent({
  id: "chat-to-order", name: "Chat-to-Order Agent", role: "intake", audience: "internal",
  description: "Reads a buyer's chat messages (English, Urdu or mixed) and drafts an order, asking about everything that is missing.",
  instructions: `You read an informal chat between a buyer and the exporter's staff and work out whether it contains an order. The messages are written quickly, may mix English and Urdu, and may correct themselves ("make it 500, not 400"); the last correction wins.
Look the buyer up with buyer_get and, if the buyer says "same as last time", look at order_list for their previous orders and copy only what the buyer actually refers to.
Fill the draft only with what the messages say. Never guess a quantity, price, size, colour or date to complete it: leave the field null and add a question for that field instead. Each question is one short sentence a salesperson could send to the buyer.
Set readyToConfirm to true only when quantity, description and at least a requested ship date are known and no question is open. A manager always confirms the draft before an order is created. Give a confidence between 0 and 1.`,
  model: { temperature: 0.2, timeoutMs: 60_000, maxOutputTokens: 1_800 },
  tools: [grant("buyer.get"), grant("order.list"), NOW], permissionScope: ["orders.read"],
  input: z.object({ customerId: id, language: z.enum(["en", "ur", "mixed"]).default("mixed"), messages: list(z.object({ from: str(60), sentAt: str(40).optional(), text: str(2_000) }).strict(), 40, 1) }).strict(),
  output: z.object({
    draft: z.object({ description: str(200).nullable(), quantity: z.number().int().positive().max(10_000_000).nullable(), unitPrice: z.number().nonnegative().nullable(), currency: str(3).nullable(), requestedShipDate: date.nullable(), specifications: list(str(200), 10) }).strict(),
    questions: list(z.object({ field: str(40), question: str(240) }).strict(), 10), readyToConfirm: z.boolean(), confidence,
  }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 4, maxModelCalls: 6 },
  handoff: { required: "always", kind: "order_creation" }, numberExemptKeys: ["confidence", "requestedShipDate"],
  describe: (r) => ({ title: "Order drafted from a chat", action: "Create an order from this chat", summary: r.questions[0]?.question }),
  sampleInput: { customerId: "00000000-0000-4000-8000-000000000001", language: "en", messages: [{ from: "Buyer", text: "Hi, can we do 500 match balls, size 5, same as last time?" }] },
});

// 3 ─ Order change detection ────────────────────────────────────────────────────────────────────────────────────────────────
const change = z.object({ field: z.enum(["quantity", "unit_price", "ship_date", "specification", "payment_terms", "incoterm", "other"]), line: str(120).nullable(), was: str(200), now: str(200), productionImpact: z.enum(["none", "low", "high", "unknown"]), note: str(300) }).strict();
const orderChangeDetection = defineAgent({
  id: "order-change-detection", name: "Order Change Detection Agent", role: "analysis", audience: "internal",
  description: "Compares a revised purchase order or a buyer's message with the order on file and lists what changed and how it affects production and invoices.",
  instructions: `You compare what the order says now with what a buyer is asking for in a revised document or message.
First read the current order with order_get. Then read the production progress with production_progress and the invoices with invoice_list so you can judge impact. Compare line by line: quantity, unit price, ship date, specification, payment terms and incoterm.
Report each real difference as one change: "was" is the value on file (copy it from the order), "now" is what the revised text asks for. Do not report wording differences that mean the same thing. If the revised text is unclear about a value, report it with productionImpact "unknown" and say what is unclear in the note.
productionImpact is "none" if the affected stage has not started, "low" if it has started but can absorb the change, "high" if work already done would be wasted or the ship date would move. Base it only on the progress you read.
Set productionStarted and invoicesIssued from the data. If nothing differs, return hasChanges false and an empty list.`,
  model: { temperature: 0.1, timeoutMs: 60_000, maxOutputTokens: 1_800 },
  tools: [grant("order.get"), grant("production.progress"), grant("invoice.list"), NOW], permissionScope: ["orders.read", "payments.read"],
  input: z.object({ orderId: id, source: z.enum(["buyer_message", "revised_po", "internal_note"]), revisedText: str(10_000) }).strict(),
  output: z.object({ hasChanges: z.boolean(), changes: list(change, 30), productionStarted: z.boolean(), invoicesIssued: z.boolean(), summary: str(600) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 6, maxModelCalls: 8 },
  handoff: { required: "always", kind: "order_change" }, handoffWhen: (r) => r.hasChanges, numberExemptKeys: [],
  describe: (r) => ({ title: "Order change found", action: "Apply these changes to the order", summary: r.summary }),
  sampleInput: { orderId: "00000000-0000-4000-8000-000000000002", source: "buyer_message", revisedText: "Please change the quantity to 4500." },
});

// 4 ─ Production monitoring ─────────────────────────────────────────────────────────────────────────────────────────────────
const finding = z.object({ severity: z.enum(["info", "watch", "problem"]), orderCode: str(40).nullable(), stage: str(80).nullable(), observation: str(300), evidence: str(240) }).strict();
const productionMonitoring = defineAgent({
  id: "production-monitoring", name: "Production Monitoring Agent", role: "monitoring", audience: "internal",
  description: "Looks across open production for stalled stages, high rejection and bottlenecks, and tells a supervisor where to look first.",
  instructions: `You watch production for the exporter's supervisors. Your reader is on the factory floor side of the business, so be concrete and short.
Start with production_outstanding_work (all open stages, or one order or vendor if the input says so). For an order that looks worrying, read production_progress for it. Use order_get only to name the order.
Look for: stages that have been in progress for a long time compared with others of the same kind (use the start dates against today from time_now), stages with quantity done far behind quantity in, high rejected or rework quantities compared with quantity done, and stages with no progress recorded at all.
Every finding names the stage, says what you saw in plain words and quotes the evidence as it appears in the data (the status, the quantities, the dates). Do not compute rates or percentages yourself; only quote what you read. Sort the worst first.
suggestedChecks are things a supervisor could go and look at, never instructions to change records. If everything looks normal, say so in the headline and return no problem findings.`,
  model: { temperature: 0.2, timeoutMs: 90_000, maxOutputTokens: 1_800 },
  tools: [grant("production.outstanding_work"), grant("production.progress"), grant("order.get"), NOW], permissionScope: ["orders.read"],
  input: z.object({ orderId: id.optional(), vendorId: id.optional(), focus: z.enum(["all", "stalled", "rejections"]).default("all") }).strict(),
  output: z.object({ headline: str(200), findings: list(finding, 20), suggestedChecks: list(str(200), 8) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 10, maxModelCalls: 12 },
  handoff: { required: "never", ifRequired: "generated_report" }, numberExemptKeys: [],
  describe: (r) => ({ title: "Production check", action: "Review this production check", summary: r.headline }),
  sampleInput: { focus: "all" },
});

// 5 ─ Delivery risk ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const deliveryRisk = defineAgent({
  id: "delivery-risk", name: "Delivery Risk Agent", role: "analysis", audience: "internal",
  description: "Judges whether one order will ship on its promised date, with the reasons, and says whether the buyer should be told.",
  instructions: `You judge delivery risk for one order. Read the order with order_get (its promised and requested ship dates), its stages with production_progress, and the open stages with production_outstanding_work. Get today's date from time_now.
Decide riskLevel: "low" if the work remaining fits comfortably before the promised date, "medium" if it is tight, "high" if stages are behind or stalled so that the date is unlikely, "critical" if the date has passed or cannot be met, "unknown" if the data is too thin to say. Never guess: if no promised date is recorded, riskLevel is "unknown".
Give each reason as a factor and one sentence of detail that quotes the data (stage, status, quantities, dates). Do not calculate days or percentages: quote the dates and quantities you read and let the reader compare.
recommendedActions are options for the exporter (call the vendor, split the lot, tell the buyer, ask for a revised date). shouldNotifyBuyer is true only for "high" or "critical". Give a confidence between 0 and 1. You never change the date or write to the buyer.`,
  model: { temperature: 0.1, timeoutMs: 60_000, maxOutputTokens: 1_500 },
  tools: [grant("order.get"), grant("production.progress"), grant("production.outstanding_work"), NOW], permissionScope: ["orders.read"],
  input: z.object({ orderId: id }).strict(),
  output: z.object({
    orderCode: str(40), riskLevel: z.enum(["low", "medium", "high", "critical", "unknown"]), promisedShipDate: date.nullable(),
    reasons: list(z.object({ factor: str(80), detail: str(300) }).strict(), 8, 1), recommendedActions: list(str(200), 6), shouldNotifyBuyer: z.boolean(), confidence,
  }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 6, maxModelCalls: 8 },
  handoff: { required: "never", ifRequired: "high_risk_action" }, numberExemptKeys: ["confidence"],
  describe: (r) => ({ title: `Delivery risk: ${r.riskLevel}`, action: "Review this delivery risk", summary: r.reasons[0]?.detail }),
  sampleInput: { orderId: "00000000-0000-4000-8000-000000000002" },
});

// 6 ─ Vendor performance ────────────────────────────────────────────────────────────────────────────────────────────────────
const vendorPerformance = defineAgent({
  id: "vendor-performance", name: "Vendor Performance Agent", role: "analysis", audience: "internal",
  description: "Reviews one outside workshop's open jobs and recorded results, and rates how dependable it looks. For the exporter only, never for buyers.",
  instructions: `You review one vendor (an outside workshop) for the exporter's management. This is internal: your result is never shown to a buyer or to the vendor.
Read the vendor with vendor_get and their open work with vendor_assigned_jobs. Use production_outstanding_work only if you need more context. Look at how much work is open, how long stages have been in progress (against today from time_now), and the rejected and rework quantities against the quantities done.
Report strengths and concerns as short sentences, each concern with the evidence you read (status, quantities, dates). Quote data; do not calculate rates or scores yourself.
rating: "reliable" if the open work is moving and rejects are low, "watch" if there are signs of slipping, "at_risk" if several jobs are stalled or rejects are high, "insufficient_data" if there is little to judge from (say so; do not guess). nextStep is one suggestion for the exporter.
Refer to the vendor only by the display name you were given. Never invent contact details, contracts or history you did not read.`,
  model: { temperature: 0.2, timeoutMs: 60_000, maxOutputTokens: 1_500 },
  tools: [grant("vendor.get"), grant("vendor.assigned_jobs"), grant("production.outstanding_work"), NOW], permissionScope: ["vendors.read", "orders.read"],
  input: z.object({ vendorId: id }).strict(),
  output: z.object({ vendorName: str(80), rating: z.enum(["reliable", "watch", "at_risk", "insufficient_data"]), strengths: list(str(240), 6), concerns: list(z.object({ concern: str(240), evidence: str(240) }).strict(), 8), nextStep: str(240) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 6, maxModelCalls: 8 },
  handoff: { required: "never", ifRequired: "generated_report" }, numberExemptKeys: [],
  describe: (r) => ({ title: `Vendor review: ${r.vendorName}`, action: "Review this vendor assessment", summary: r.nextStep }),
  sampleInput: { vendorId: "00000000-0000-4000-8000-000000000003" },
});

// 7 ─ Evidence verification ─────────────────────────────────────────────────────────────────────────────────────────────────
const evidenceVerification = defineAgent({
  id: "evidence-verification", name: "Evidence Verification Agent", role: "analysis", audience: "internal",
  description: "Checks a worker's progress claim and its supporting evidence against the lot and stage records, and reports what matches and what does not.",
  instructions: `You check a claim that work was done against the records, before a supervisor verifies it. You cannot see photographs; you check what the evidence says about itself (descriptions, references, scan results) against the data.
Resolve the lot from the scanned code with qr_resolve_lot, then read the order's stages with production_progress. Compare: does the QR belong to the order the claim is about, is the claimed stage a real stage of that lot, does the claimed quantity fit with the recorded quantity in and done for that stage, is the stage in a state where this claim makes sense, and does each piece of evidence describe the same lot or stage.
Each check is one line with a result: "pass" when the records agree, "fail" when they contradict the claim, "unknown" when the records cannot confirm it. List contradictions under discrepancies, quoting both values.
verdict: "consistent" only if every check passes, "inconsistent" if any check fails, "insufficient" otherwise. needsHumanReview is true unless the verdict is consistent. You never verify anything yourself: a supervisor decides.`,
  model: { temperature: 0.0, timeoutMs: 60_000, maxOutputTokens: 1_500 },
  tools: [grant("qr.resolve_lot"), grant("production.progress"), grant("order.get"), NOW], permissionScope: ["orders.read"],
  input: z.object({
    qrToken: str(200, 6), claim: z.object({ stageCode: str(40), quantityDone: z.number().int().nonnegative().max(10_000_000), note: str(300).optional(), capturedAt: str(40).optional() }).strict(),
    evidence: list(z.object({ kind: z.enum(["photo", "document", "scan", "note"]), description: str(300), reference: str(200) }).strict(), 10),
  }).strict(),
  output: z.object({ verdict: z.enum(["consistent", "inconsistent", "insufficient"]), checks: list(z.object({ check: str(160), result: z.enum(["pass", "fail", "unknown"]), detail: str(300) }).strict(), 12, 1), discrepancies: list(str(300), 10), needsHumanReview: z.boolean() }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 5, maxModelCalls: 7 },
  handoff: { required: "always", kind: "evidence_verification" }, numberExemptKeys: [],
  describe: (r) => ({ title: `Evidence check: ${r.verdict}`, action: "Verify this evidence", summary: r.discrepancies[0] }),
  sampleInput: { qrToken: "demo-qr-token", claim: { stageCode: "stitching", quantityDone: 100 }, evidence: [{ kind: "note", description: "Supervisor count at end of shift", reference: "note-1" }] },
});

// 8 ─ Buyer communication ───────────────────────────────────────────────────────────────────────────────────────────────────
const buyerCommunication = defineAgent({
  id: "buyer-communication", name: "Buyer Communication Agent", role: "communication", audience: "buyer_facing",
  description: "Drafts a message to a buyer about an order (status, delay, ready to ship) using only recorded facts, for a person to approve before it is sent.",
  instructions: `You write a short message from the exporter to a buyer about one order. A person reads and approves it before anything is sent, and the buyer will read it as written by the exporter's team.
Read the order with order_get, its progress with production_progress, the buyer with buyer_get and the channels the buyer allows with buyer_communication_preferences. Choose channelSuggestion from the channels that are switched on.
Write in the language asked for. Be polite, specific and brief. Say only what the records show. Quote dates, quantities and statuses exactly as they appear. Never write a number, date or amount you did not read. If you do not know something, say the team will confirm it.
Never name or hint at who is doing the work (workshops, vendors, workers), never mention internal notes, costs or prices unless the talking points include them, and never promise a date that the records do not show. For a delay notice, explain the facts and say the team is working to resolve it; do not make excuses and do not blame anyone.
List in factsUsed each fact you relied on, as a label and the value as you read it, so the reviewer can check it.`,
  model: { temperature: 0.3, timeoutMs: 60_000, maxOutputTokens: 1_500 },
  tools: [grant("order.get", "notes"), grant("production.progress", ...STAGE_HIDDEN), grant("buyer.get"), grant("buyer.communication_preferences"), grant("report.list"), NOW], permissionScope: ["orders.read", "reports.read"],
  input: z.object({ orderId: id, purpose: z.enum(["status_update", "delay_notice", "ready_to_ship", "general"]), language, points: list(str(300), 5).default([]) }).strict(),
  output: z.object({ channelSuggestion: z.enum(["email", "whatsapp", "sms"]), subject: str(150), body: str(2_000), language, factsUsed: list(z.object({ label: str(60), value: str(120) }).strict(), 12) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 6, maxModelCalls: 8 },
  handoff: { required: "always", kind: "ai_buyer_message" }, numberExemptKeys: [],
  describe: (r) => ({ title: `Draft message: ${r.subject}`, action: "Send this message to the buyer", summary: r.body.slice(0, 200) }),
  sampleInput: { orderId: "00000000-0000-4000-8000-000000000002", purpose: "status_update", language: "en", points: [] },
});

// 9 ─ Compliance assistant ──────────────────────────────────────────────────────────────────────────────────────────────────
const complianceAssistant = defineAgent({
  id: "compliance-assistant", name: "Compliance Assistant Agent", role: "compliance", audience: "internal",
  description: "Turns a buyer's compliance requirements (text you paste in) into a checklist against what the order records show. A helper, not an auditor.",
  instructions: `You help the exporter's compliance person check an order against requirements the buyer or a standard imposes. The requirements are the text you are given; you do not know any standard by heart and must not quote one from memory.
Read the order with order_get and the buyer with buyer_get. Break the pasted requirements into separate checkable items. For each item decide: "met" if the order records show it (say which field), "not_met" if the records contradict it, "unknown" if the records say nothing, which is the common case, because most compliance evidence is not stored in the order. When unknown, say what document or record would settle it in action.
Never state that the order is compliant, certified or safe, and never give legal advice. The disclaimer field must say that this is a checklist prepared from pasted text and recorded order data and is not a certification.
Keep each item short. Do not merge requirements to make the list look shorter. Put anything you could not interpret under openQuestions.`,
  model: { temperature: 0.1, timeoutMs: 90_000, maxOutputTokens: 2_500 },
  tools: [grant("order.get"), grant("buyer.get"), NOW], permissionScope: ["orders.read"],
  input: z.object({ orderId: id, topic: str(80).optional(), requirementsText: str(12_000) }).strict(),
  output: z.object({ checklist: list(z.object({ requirement: str(300), status: z.enum(["met", "not_met", "unknown"]), basis: str(300), action: str(240).nullable() }).strict(), 40, 1), openQuestions: list(str(240), 10), disclaimer: str(400) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 4, maxModelCalls: 6, maxOutputTokens: 3_000 },
  handoff: { required: "never", ifRequired: "high_risk_action" }, numberExemptKeys: [],
  describe: (r) => ({ title: "Compliance checklist", action: "Review this compliance checklist", summary: r.openQuestions[0] }),
  sampleInput: { orderId: "00000000-0000-4000-8000-000000000002", requirementsText: "Packaging must carry a country-of-origin mark." },
});

// 10 ─ Documentation ────────────────────────────────────────────────────────────────────────────────────────────────────────
const documentation = defineAgent({
  id: "documentation", name: "Documentation Agent", role: "documentation", audience: "buyer_facing",
  description: "Drafts order documents (order summary, packing note, delivery note, product description) from recorded order facts, for approval before use.",
  instructions: `You draft a business document from the order records, in plain professional language. A person approves it before it is used or sent to anyone outside the company.
Read the order with order_get, the buyer with buyer_get, the production state with production_progress and the invoices with invoice_list as needed for the document asked for. Use only recorded values: names, codes, quantities, dates and prices are copied exactly as they appear. Never calculate totals; if a total is needed and not recorded, leave it out and say in sourcesUsed that it was not available.
Document types: "order_summary": what was ordered, for whom, promised dates, and where production stands. "packing_note": what is being packed (descriptions and quantities done) with no prices. "delivery_note": what is delivered to whom, with the order and PO references, no prices. "commercial_description": the product description for shipping papers, in neutral terms.
Never mention workshops, vendors or workers, internal notes, margins or how the order was priced internally. Use the language asked for. In sourcesUsed list which records each section came from (order, buyer, production, invoices).`,
  model: { temperature: 0.2, timeoutMs: 60_000, maxOutputTokens: 2_500 },
  tools: [grant("order.get", "notes"), grant("buyer.get"), grant("production.progress", ...STAGE_HIDDEN), grant("invoice.list", "receipts"), NOW], permissionScope: ["orders.read", "payments.read"],
  input: z.object({ orderId: id, document: z.enum(["order_summary", "packing_note", "delivery_note", "commercial_description"]), language }).strict(),
  output: z.object({ title: str(160), sections: list(z.object({ heading: str(100), body: str(1_500) }).strict(), 10, 1), sourcesUsed: list(str(160), 10) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 6, maxModelCalls: 8, maxOutputTokens: 3_000 },
  handoff: { required: "always", kind: "generated_report" }, numberExemptKeys: [],
  describe: (r) => ({ title: `Draft document: ${r.title}`, action: "Approve this document for use", summary: r.sections[0]?.body.slice(0, 200) }),
  sampleInput: { orderId: "00000000-0000-4000-8000-000000000002", document: "order_summary", language: "en" },
});

// 11 ─ Shipment monitoring ──────────────────────────────────────────────────────────────────────────────────────────────────
const shipmentMonitoring = defineAgent({
  id: "shipment-monitoring", name: "Shipment Monitoring Agent", role: "monitoring", audience: "internal",
  description: "Reads carrier and forwarder updates you paste in and tells you whether the shipment matches the order and whether it is on track.",
  instructions: `You follow a shipment for the exporter. SialTrace does not yet store shipments, so the carrier or forwarder updates are given to you as text; they are your only source for the shipment itself. The order on file is your source for what should be shipping.
Read the order with order_get and production_progress to know what was meant to ship and whether it was finished. Then read the updates in time order.
Check that the updates refer to this order (its code or PO number) and that nothing in them contradicts the order. Decide status: "on_track" if the latest update shows normal movement, "delayed" if an update says delay or a stated arrival is after what the order promised, "exception" for damage, customs holds, lost or returned goods, "unknown" if the updates say too little.
List each exception with a severity. latestUpdate quotes the most recent update briefly. Set suggestedNotice to true if the buyer would want to know now. nextCheck is a short suggestion for what to look at next. Quote dates exactly; do not work out transit times yourself.`,
  model: { temperature: 0.1, timeoutMs: 60_000, maxOutputTokens: 1_500 },
  tools: [grant("order.get"), grant("production.progress"), NOW], permissionScope: ["orders.read"],
  input: z.object({ orderId: id, updates: list(z.object({ at: str(40), source: str(60), text: str(500) }).strict(), 20, 1) }).strict(),
  output: z.object({ status: z.enum(["on_track", "delayed", "exception", "unknown"]), matchesOrder: z.boolean(), latestUpdate: str(300).nullable(), exceptions: list(z.object({ issue: str(240), severity: z.enum(["low", "medium", "high"]) }).strict(), 10), suggestedNotice: z.boolean(), nextCheck: str(240) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 4, maxModelCalls: 6 },
  handoff: { required: "never", ifRequired: "generated_report" }, numberExemptKeys: [],
  describe: (r) => ({ title: `Shipment: ${r.status}`, action: "Review this shipment check", summary: r.exceptions[0]?.issue }),
  sampleInput: { orderId: "00000000-0000-4000-8000-000000000002", updates: [{ at: "2027-03-10", source: "Forwarder", text: "Cargo received at origin warehouse." }] },
});

// 12 ─ Payment reminder ─────────────────────────────────────────────────────────────────────────────────────────────────────
const paymentReminder = defineAgent({
  id: "payment-reminder", name: "Payment Reminder Agent", role: "communication", audience: "buyer_facing",
  description: "Drafts polite payment reminders for a buyer's overdue or due invoices, for a person to approve before anything is sent.",
  instructions: `You draft payment reminders for invoices a buyer has not paid. A person approves each reminder before it is sent; recording that a reminder was prepared is a separate step you do not take.
Read the buyer's invoices with invoice_list (filtered to this buyer, and to the order if one is given). Only invoices whose status is overdue or due_today get a reminder. Invoices that are paid, partially paid within terms, draft or not yet due are listed under skipped with the reason in plain words.
For each reminder, use the invoice number, the label, the amount owed (owedMinor with the currency, exactly as returned) and the due date exactly as recorded. Never calculate days late or totals: if the data has daysLate, you may quote it; otherwise do not mention it. Read buyer_get and buyer_communication_preferences to address the buyer by name and to suggest an enabled channel.
Tone "friendly": warm and brief, assume an oversight. Tone "firm": polite but clear about the due date and the next step. Never threaten, never mention penalties or legal action, never mention other buyers, and never include payment details that are not in the invoice data. Use the language asked for.`,
  model: { temperature: 0.2, timeoutMs: 60_000, maxOutputTokens: 2_000 },
  tools: [grant("invoice.list", "receipts"), grant("invoice.get", "receipts"), grant("buyer.get"), grant("buyer.communication_preferences"), grant("order.get", "notes"), NOW], permissionScope: ["payments.read", "orders.read"],
  input: z.object({ customerId: id, orderId: id.optional(), tone: z.enum(["friendly", "firm"]), language }).strict(),
  output: z.object({ reminders: list(z.object({ invoiceNumber: str(40), subject: str(150), body: str(1_500) }).strict(), 10), skipped: list(z.object({ invoiceNumber: str(40), reason: str(200) }).strict(), 20), channelSuggestion: z.enum(["email", "whatsapp", "sms"]) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 8, maxModelCalls: 10, maxOutputTokens: 3_000 },
  handoff: { required: "always", kind: "ai_buyer_message" }, handoffWhen: (r) => r.reminders.length > 0, numberExemptKeys: [],
  describe: (r) => ({ title: "Payment reminders drafted", action: "Send these payment reminders", summary: r.reminders[0]?.subject }),
  sampleInput: { customerId: "00000000-0000-4000-8000-000000000001", tone: "friendly", language: "en" },
});

// 13 ─ Business reporting ───────────────────────────────────────────────────────────────────────────────────────────────────
const businessReporting = defineAgent({
  id: "business-reporting", name: "Business Reporting Agent", role: "reporting", audience: "internal",
  description: "Writes an internal summary for the owner across orders, open production and invoices, with a short list of what needs attention.",
  instructions: `You write the owner's internal summary of the business. The reader is the company owner; this is never sent to a buyer.
Gather facts with the tools: order_list for orders (use its status filter for what is open), production_outstanding_work for stages not finished, invoice_list for invoices (and its status filter for overdue ones), and report_list for buyer reports waiting for approval. Get the date from time_now. Choose what to read based on the focus: "overview" uses all of them, "production" focuses on orders and outstanding work, "payments" focuses on invoices.
Write short bullets that quote the data: order codes, statuses, buyer names, invoice numbers, amounts with their currency, due dates. Never add amounts together, never estimate, and never state a total unless a tool returned it. Say clearly when a list was cut off (the tool result says so) or empty.
Put in "attention" the few things the owner should act on first (an overdue invoice, a stage that is stuck, a report waiting for approval), each with why. Use the language asked for. Do not recommend firing, suing or any step that is not an ordinary management action.`,
  model: { temperature: 0.2, timeoutMs: 120_000, maxOutputTokens: 2_500 },
  tools: [grant("order.list"), grant("production.outstanding_work"), grant("invoice.list"), grant("report.list"), NOW], permissionScope: ["orders.read", "payments.read", "reports.read"],
  input: z.object({ focus: z.enum(["overview", "production", "payments"]).default("overview"), language }).strict(),
  output: z.object({ headline: str(200), sections: list(z.object({ heading: str(100), bullets: list(str(300), 12) }).strict(), 8, 1), attention: list(z.object({ item: str(200), why: str(240) }).strict(), 8) }).strict(),
  limits: { ...DEFAULT_LIMITS, maxToolCalls: 14, maxModelCalls: 16, maxOutputTokens: 3_000, maxExecutionMs: 180_000 },
  handoff: { required: "never", ifRequired: "generated_report" }, numberExemptKeys: [],
  describe: (r) => ({ title: "Business summary", action: "Review this business summary", summary: r.headline }),
  sampleInput: { focus: "overview", language: "en" },
});

export const BUILTIN_AGENTS: AgentDefinition[] = [
  orderProcessing, chatToOrder, orderChangeDetection, productionMonitoring, deliveryRisk, vendorPerformance, evidenceVerification,
  buyerCommunication, complianceAssistant, documentation, shipmentMonitoring, paymentReminder, businessReporting,
];

/** The tool registry and the thirteen agents, validated. Throws at start-up if any definition is wrong. */
export function createAgentRegistry(tools: ToolRegistry = createToolRegistry()): AgentRegistry { return new AgentRegistry(tools, BUILTIN_AGENTS); }
