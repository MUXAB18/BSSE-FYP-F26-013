import { z } from "zod";
import { APPROVAL_ENTITY_TYPES, APPROVAL_KINDS, ESCALATION_LADDER, PREDICTION_TRIGGERS } from "@exora/shared";
import type { RetryPolicy } from "../registry";
import { t } from "../schema";
import { PortError, type Connector, type ConnectorOperation, type OrderRef, type Row } from "./types";

const uuid = z.string().uuid();
const READ_RETRY: RetryPolicy = { maxAttempts: 3, backoff: "exponential", initialMs: 200, maxMs: 2_000 };
const WRITE_RETRY: RetryPolicy = { maxAttempts: 3, backoff: "exponential", initialMs: 500, maxMs: 5_000 };
const noConfig = z.object({}).strict();
const listConfig = z.object({ limit: z.number().int().min(1).max(200).default(50) }).strict();
const READ = { timeoutMs: 10_000, retry: READ_RETRY };
const none = { kind: "none", why: "A read: repeating it changes nothing." } as const;

const orderRef = z.object({ orderId: uuid.optional(), code: z.string().trim().min(1).max(40).optional() })
  .refine((v) => (v.orderId ? 1 : 0) + (v.code ? 1 : 0) === 1, { message: "Give either orderId or code, not both and not neither" });
const ref = (v: { orderId?: string; code?: string }): OrderRef => ({ id: v.orderId, code: v.code });
const REF_IN = t.object({ orderId: t.opt(t.string(), "Order id (or give code)"), code: t.opt(t.string(), "Order code such as EX-2027-0042 (or give orderId)") });

// ---- shared output shapes (plain stored facts; money is minor units of the order currency) ----
const ORDER = t.object({
  id: t.req(t.string()), code: t.req(t.string()), status: t.req(t.string()), customerId: t.req(t.string()), customerName: t.req(t.string()),
  buyerPoNo: t.opt(t.string()), incoterm: t.opt(t.string()), requestedShipDate: t.opt(t.string()), promisedShipDate: t.opt(t.string()),
  currency: t.req(t.string()), totalAmountMinor: t.req(t.number()), notes: t.opt(t.string()), createdAt: t.req(t.datetime()),
  lines: t.req(t.array(t.object({ id: t.req(t.string()), sku: t.opt(t.string()), description: t.req(t.string()), quantity: t.req(t.number()), unitPriceMinor: t.req(t.number()), templateCode: t.opt(t.string()) }))),
});
const STAGE_ROW = t.object({
  orderCode: t.req(t.string()), lotId: t.req(t.string()), lotNo: t.req(t.number()), lineDescription: t.req(t.string()),
  seq: t.req(t.number()), stageCode: t.req(t.string()), stageName: t.req(t.string()), stageType: t.req(t.string()), status: t.req(t.string()),
  qtyIn: t.req(t.number()), qtyDone: t.req(t.number()), qtyRejected: t.req(t.number()), qtyRework: t.req(t.number()),
  startedAt: t.opt(t.datetime()), completedAt: t.opt(t.datetime()), assigneeType: t.opt(t.string()), assigneeName: t.opt(t.string()),
});
const INVOICE = t.object({
  id: t.req(t.string()), number: t.req(t.string()), orderId: t.req(t.string()), orderCode: t.req(t.string()), customerId: t.req(t.string()), customerName: t.req(t.string()),
  label: t.req(t.string()), currency: t.req(t.string()), amountMinor: t.req(t.number()), paidMinor: t.req(t.number()), owedMinor: t.req(t.number()),
  issuedOn: t.req(t.string()), dueDate: t.opt(t.string()), beforeShipment: t.req(t.boolean()), sentAt: t.opt(t.datetime()), reminders: t.req(t.array(t.datetime())),
  status: t.req(t.string(), "draft, sent, due_today, overdue, partially_paid or paid (worked out by the invoice service)"), daysLate: t.req(t.number()),
  receipts: t.req(t.array(t.object({ id: t.req(t.string()), amountMinor: t.req(t.number()), receivedAt: t.req(t.string()), method: t.req(t.string()), reference: t.req(t.string()), voided: t.req(t.boolean()) }))),
});

type Op<I, O, C> = ConnectorOperation<I, O, C>;
const op = <I, O, C>(o: Op<I, O, C>) => o as unknown as ConnectorOperation<never, never, never>;
const items = <T>(rows: T[]) => ({ items: rows, count: rows.length });

// =============================================================================================================== orders
const orders: Connector = {
  id: "orders", description: "Orders and the buyers who place them. Reads what the order records hold; it does not create or change orders (there is no order service yet).",
  operations: [
    op<z.infer<typeof orderRef>, { order: Row }, Record<string, never>>({
      id: "order.get", name: "Get order", description: "Finds one order (with its lines) by id or by order code.", effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: READ,
      input: REF_IN, output: t.object({ order: t.req(ORDER) }), inputCheck: orderRef, config: noConfig, backedBy: "orders and order_lines tables (stored columns only)",
      async run({ orgId, input, ports }) { return { order: await found(await ports.orders.get(orgId, ref(input)), "Order") }; },
    }),
    op<{ status?: string; customerId?: string }, { items: Row[]; count: number }, { limit: number }>({
      id: "order.list", name: "List orders", description: "Lists orders, newest first, optionally for one status or one buyer.", effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: { ...READ, maxItems: 200 },
      input: t.object({ status: t.opt(t.string(), "draft, confirmed, in_production, ready_to_ship, shipped, closed, on_hold or cancelled"), customerId: t.opt(t.string()) }),
      output: t.object({ items: t.req(t.array(ORDER)), count: t.req(t.number()) }),
      inputCheck: z.object({ status: z.enum(["draft", "confirmed", "in_production", "ready_to_ship", "shipped", "closed", "on_hold", "cancelled"]).optional(), customerId: uuid.optional() }),
      config: listConfig, backedBy: "orders table", async run({ orgId, input, config, ports }) { return items(await ports.orders.list(orgId, { ...input, limit: config.limit })); },
    }),
    op<{ customerId: string }, { customer: Row }, Record<string, never>>({
      id: "buyer.get", name: "Get buyer", description: "A buyer's contact details and how their reports are approved.", effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: READ,
      input: t.object({ customerId: t.req(t.string()) }), inputCheck: z.object({ customerId: uuid }), config: noConfig, backedBy: "customers table",
      output: t.object({ customer: t.req(t.object({ id: t.req(t.string()), name: t.req(t.string()), email: t.opt(t.string()), phone: t.opt(t.string()), reportMode: t.req(t.string(), "approve_first or auto"), createdAt: t.req(t.datetime()) })) }),
      async run({ orgId, input, ports }) { const c = await found(await ports.customers.get(orgId, input.customerId), "Buyer"); const { channels: _c, ...rest } = c; void _c; return { customer: rest }; },
    }),
    op<{ customerId: string }, { customerId: string; reportMode: string; channels: Row[]; enabled: string[] }, Record<string, never>>({
      id: "buyer.communication_preferences", name: "Get buyer communication preferences", description: "Which channels (email, WhatsApp, SMS) the buyer has switched on for reports.", effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: READ,
      input: t.object({ customerId: t.req(t.string()) }), inputCheck: z.object({ customerId: uuid }), config: noConfig, backedBy: "channel_preferences and customers tables",
      output: t.object({ customerId: t.req(t.string()), reportMode: t.req(t.string()), channels: t.req(t.array(t.object({ channel: t.req(t.string()), enabled: t.req(t.boolean()) }))), enabled: t.req(t.array(t.string())) }),
      async run({ orgId, input, ports }) {
        const c = await found(await ports.customers.get(orgId, input.customerId), "Buyer"); const channels = (c.channels as { channel: string; enabled: boolean }[]) ?? [];
        return { customerId: input.customerId, reportMode: String(c.reportMode), channels, enabled: channels.filter((x) => x.enabled).map((x) => x.channel) };
      },
    }),
  ],
};

// ============================================================================================================ production
const production: Connector = {
  id: "production", description: "Production progress as recorded on lots and stages (stored quantities and statuses; nothing is worked out here).",
  operations: [
    op<z.infer<typeof orderRef>, { order: Row; lots: number; stagesTotal: number; stagesDone: number; stages: Row[] }, Record<string, never>>({
      id: "production.progress", name: "Get production progress", description: "Every stage of every lot of an order with its recorded quantities and status.", effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: { ...READ, maxItems: 2_000 },
      input: REF_IN, inputCheck: orderRef, config: noConfig, backedBy: "lots, lot_stages and order_stages tables",
      output: t.object({ order: t.req(t.object({ id: t.req(t.string()), code: t.req(t.string()), status: t.req(t.string()) })), lots: t.req(t.number()), stagesTotal: t.req(t.number()), stagesDone: t.req(t.number()), stages: t.req(t.array(STAGE_ROW)) }),
      async run({ orgId, input, ports }) { return (await found(await ports.production.progress(orgId, ref(input)), "Order")) as never; },
    }),
    op<{ orderId?: string; vendorId?: string }, { items: Row[]; count: number }, { limit: number }>({
      id: "production.outstanding_work", name: "Get outstanding work", description: "Stages not finished yet (pending or in progress), for one order or one vendor or everything.", effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: { ...READ, maxItems: 200 },
      input: t.object({ orderId: t.opt(t.string()), vendorId: t.opt(t.string()) }), inputCheck: z.object({ orderId: uuid.optional(), vendorId: uuid.optional() }), config: listConfig, backedBy: "lot_stages table",
      output: t.object({ items: t.req(t.array(STAGE_ROW)), count: t.req(t.number()) }),
      async run({ orgId, input, config, ports }) { return items(await ports.production.outstanding(orgId, { ...input, limit: config.limit })); },
    }),
    op<{ qrToken: string }, { lot: Row }, Record<string, never>>({
      id: "qr.resolve_lot", name: "Resolve QR code", description: "Finds the lot a printed QR token belongs to.", effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: READ,
      input: t.object({ qrToken: t.req(t.string(), "The token printed on the job card") }), inputCheck: z.object({ qrToken: z.string().trim().min(6).max(200) }), config: noConfig, backedBy: "lots table (qr_token)",
      output: t.object({ lot: t.req(t.object({ lotId: t.req(t.string()), lotNo: t.req(t.number()), quantity: t.req(t.number()), status: t.req(t.string()), orderId: t.req(t.string()), orderCode: t.req(t.string()), lineDescription: t.req(t.string()) })) }),
      async run({ orgId, input, ports }) { return { lot: await found(await ports.production.lotByQr(orgId, input.qrToken), "Lot for that QR code") }; },
    }),
  ],
};

// ================================================================================================================ vendors
const vendors: Connector = {
  id: "vendors", description: "Outside workshops. Real names and phone numbers are never returned (AGENTS.md rule 2): only the display name.",
  operations: [
    op<{ vendorId: string }, { vendor: Row }, Record<string, never>>({
      id: "vendor.get", name: "Get vendor", description: "A vendor's display name, area, capabilities and status.", effect: "read", approval: "none", permission: "vendors.read", idempotency: none, limits: READ,
      input: t.object({ vendorId: t.req(t.string()) }), inputCheck: z.object({ vendorId: uuid }), config: noConfig, backedBy: "vendors table (display fields only)",
      output: t.object({ vendor: t.req(t.object({ id: t.req(t.string()), displayName: t.req(t.string()), area: t.opt(t.string()), capabilities: t.req(t.array(t.string())), status: t.req(t.string()), createdAt: t.req(t.datetime()) })) }),
      async run({ orgId, input, ports }) { return { vendor: await found(await ports.vendors.get(orgId, input.vendorId), "Vendor") }; },
    }),
    op<{ vendorId: string }, { items: Row[]; count: number }, { limit: number }>({
      id: "vendor.assigned_jobs", name: "Get vendor's open jobs", description: "Stages assigned to this vendor that are not finished (their outstanding deliveries).", effect: "read", approval: "none", permission: "vendors.read", idempotency: none, limits: { ...READ, maxItems: 200 },
      input: t.object({ vendorId: t.req(t.string()) }), inputCheck: z.object({ vendorId: uuid }), config: listConfig, backedBy: "lot_stages table (vendor_id)",
      output: t.object({ items: t.req(t.array(STAGE_ROW)), count: t.req(t.number()) }),
      async run({ orgId, input, config, ports }) {
        await found(await ports.vendors.get(orgId, input.vendorId), "Vendor");
        return items(await ports.production.outstanding(orgId, { vendorId: input.vendorId, limit: config.limit }));
      },
    }),
  ],
};

// ================================================================================================================ finance
const invoiceListIn = z.object({ orderId: uuid.optional(), customerId: uuid.optional(), status: z.enum(["draft", "sent", "due_today", "overdue", "partially_paid", "paid"]).optional() });
const finance: Connector = {
  id: "finance", description: "Milestone invoices and payments. Every figure and status comes from the invoice service; this connector adds no money rules.",
  operations: [
    op<z.infer<typeof invoiceListIn>, { items: Row[]; count: number }, { limit: number }>({
      id: "invoice.list", name: "List invoices", description: "Milestone invoices, for one order, one buyer, or one status (e.g. overdue).", effect: "read", approval: "none", permission: "payments.read", idempotency: none, limits: { ...READ, maxItems: 200 },
      input: t.object({ orderId: t.opt(t.string()), customerId: t.opt(t.string()), status: t.opt(t.string()) }), inputCheck: invoiceListIn, config: listConfig, backedBy: "InvoicesService.list",
      output: t.object({ items: t.req(t.array(INVOICE)), count: t.req(t.number()) }),
      async run({ orgId, input, config, ports }) { return items(await ports.invoices.list(orgId, { ...input, limit: config.limit })); },
    }),
    op<{ invoiceId: string }, { invoice: Row }, Record<string, never>>({
      id: "invoice.get", name: "Get invoice and payment status", description: "One invoice with what was paid, what is still owed and its status.", effect: "read", approval: "none", permission: "payments.read", idempotency: none, limits: READ,
      input: t.object({ invoiceId: t.req(t.string()) }), inputCheck: z.object({ invoiceId: uuid }), config: noConfig, backedBy: "InvoicesService.get",
      output: t.object({ invoice: t.req(INVOICE) }),
      async run({ orgId, input, ports }) { return { invoice: await found(await ports.invoices.get(orgId, input.invoiceId), "Invoice") }; },
    }),
    op<{ orderId: string; label: string; amountMinor: number; dueDate: string | null; beforeShipment: boolean }, { dryRun: boolean; invoice?: Row }, Record<string, never>>({
      id: "invoice.create_draft", name: "Create invoice draft", description: "Asks the invoice service to create a milestone invoice. It stays a draft until someone sends it. The service refuses amounts that would pass the order value.", effect: "write", approval: "none", permission: "orders.write",
      idempotency: { kind: "engine_key", service: "InvoicesService.create (checks the audit trail for the key)" }, limits: { timeoutMs: 15_000, retry: WRITE_RETRY },
      input: t.object({ orderId: t.req(t.string()), label: t.req(t.string()), amountMinor: t.req(t.number(), "Minor units of the order's currency"), dueDate: t.opt(t.string(), "YYYY-MM-DD"), beforeShipment: t.opt(t.boolean()) }),
      inputCheck: z.object({ orderId: uuid, label: z.string().trim().min(1).max(80), amountMinor: z.number().int().positive().max(9_000_000_000_000), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null), beforeShipment: z.boolean().default(false) }) as never,
      config: noConfig, backedBy: "InvoicesService.create", output: t.object({ dryRun: t.req(t.boolean(), "True in a rehearsal: nothing was created"), invoice: t.opt(INVOICE) }),
      rehearse: () => ({ dryRun: true }),
      async run({ ctx, orgId, input, ports }) { return { dryRun: false, invoice: await ports.invoices.createDraft({ orgId, userId: ctx.permissions.userId! }, input, ctx.idempotencyKey) }; },
    }),
    op<{ invoiceId: string }, { dryRun: boolean; invoice?: Row }, Record<string, never>>({
      id: "invoice.record_reminder", name: "Record payment reminder", description: "Notes in the invoice service that a payment reminder was prepared for the buyer. It sends nothing itself. Only allowed after a person has approved.", effect: "write", approval: "required", permission: "payments.receipt",
      idempotency: { kind: "engine_key", service: "InvoicesService.send (checks the audit trail for the key)" }, limits: { timeoutMs: 15_000, retry: WRITE_RETRY },
      input: t.object({ invoiceId: t.req(t.string()) }), inputCheck: z.object({ invoiceId: uuid }), config: noConfig, backedBy: "InvoicesService.send (reminder = true)",
      output: t.object({ dryRun: t.req(t.boolean()), invoice: t.opt(INVOICE) }), rehearse: () => ({ dryRun: true }),
      async run({ ctx, orgId, input, ports }) { return { dryRun: false, invoice: await ports.invoices.recordReminder({ orgId, userId: ctx.permissions.userId! }, input.invoiceId, ctx.idempotencyKey) }; },
    }),
  ],
};

// ======================================================================================================== buyer approvals
const reporting: Connector = {
  id: "reporting", description: "Buyer reports waiting for approval, and the delivery status of messages. Approving or rejecting stays a human action.",
  operations: [
    op<{ customerId?: string; status?: string }, { items: Row[]; count: number }, { limit: number }>({
      id: "report.list", name: "List buyer reports", description: "Reports for a buyer with their approval status (pending_approval, approved, rejected). Default: waiting for approval. Report text and tracking links are not returned.", effect: "read", approval: "none", permission: "reports.read", idempotency: none, limits: { ...READ, maxItems: 100 },
      input: t.object({ customerId: t.opt(t.string()), status: t.opt(t.string()) }), inputCheck: z.object({ customerId: uuid.optional(), status: z.enum(["pending_approval", "approved", "rejected"]).optional() }), config: listConfig, backedBy: "ReportsService.list",
      output: t.object({ items: t.req(t.array(t.object({ id: t.req(t.string()), customerId: t.req(t.string()), kind: t.req(t.string()), status: t.req(t.string()), rejectReason: t.opt(t.string()), createdAt: t.req(t.datetime()), approvedAt: t.opt(t.datetime()) }))), count: t.req(t.number()) }),
      async run({ orgId, input, config, ports }) { return items(await ports.reports.list(orgId, { customerId: input.customerId, status: input.status ?? "pending_approval", limit: config.limit })); },
    }),
    op<{ status?: string }, { items: Row[]; count: number }, { limit: number }>({
      id: "notification.deliveries", name: "List message deliveries", description: "Delivery status of report messages (queued, sent, failed…). Addresses and message text are not returned.", effect: "read", approval: "none", permission: "reports.read", idempotency: none, limits: { ...READ, maxItems: 200 },
      input: t.object({ status: t.opt(t.string()) }), inputCheck: z.object({ status: z.enum(["queued", "sent", "delivered", "failed"]).optional() }), config: listConfig, backedBy: "ReportsService.deliveries",
      output: t.object({ items: t.req(t.array(t.object({ id: t.req(t.string()), reportId: t.req(t.string()), customerId: t.req(t.string()), channel: t.req(t.string()), status: t.req(t.string()), attempts: t.req(t.number()), error: t.opt(t.string()), sentAt: t.opt(t.datetime()) }))), count: t.req(t.number()) }),
      async run({ orgId, input, config, ports }) { return items(await ports.deliveries.list(orgId, { ...input, limit: config.limit })); },
    }),
  ],
};


// ======================================================================================================== approval center
const APPROVAL = t.object({
  id: t.req(t.string()), kind: t.req(t.string()), entityType: t.req(t.string()), entityId: t.req(t.string()), status: t.req(t.string(), "pending, approved, rejected, changes_requested, expired or cancelled"),
  assigneeRole: t.opt(t.string()), escalationLevel: t.req(t.number()), expiresAt: t.req(t.datetime()), decidedAt: t.opt(t.datetime()),
});
const approvals: Connector = {
  id: "approvals", description: "Ask people to approve something, and read what they decided. A request changes nothing by itself; the decision arrives as the approval.decided event.",
  operations: [
    op<{ kind: string; entityType: string; entityId: string; action: string; title: string; summary?: string; assigneeRole?: string; expiresInHours: number; onExpiry: string }, { dryRun: boolean; approval?: Row }, Record<string, never>>({
      id: "approval.request", name: "Ask for an approval", description: "Creates a request in the approval center for a person to approve, reject or send back. Nothing happens to the record until someone acts on the decision. The center refuses a reviewer who could not decide it and a record from another company.",
      effect: "write", approval: "none", permission: "approvals.request",
      idempotency: { kind: "engine_key", service: "ApprovalsService.create (a request with the same key is returned, not repeated)" }, limits: { timeoutMs: 15_000, retry: WRITE_RETRY },
      input: t.object({ kind: t.req(t.string(), APPROVAL_KINDS.join(", ")), entityType: t.req(t.string(), APPROVAL_ENTITY_TYPES.join(", ")), entityId: t.req(t.string()), action: t.req(t.string(), "What happens if approved"), title: t.req(t.string()),
        summary: t.opt(t.string()), assigneeRole: t.opt(t.string(), ESCALATION_LADDER.join(", ")), expiresInHours: t.opt(t.number()), onExpiry: t.opt(t.string(), "expire or escalate") }),
      inputCheck: z.object({
        kind: z.enum(APPROVAL_KINDS), entityType: z.enum(APPROVAL_ENTITY_TYPES), entityId: uuid, action: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(120), summary: z.string().trim().max(1000).optional(),
        assigneeRole: z.enum(ESCALATION_LADDER).optional(), expiresInHours: z.number().int().min(1).max(720).default(72), onExpiry: z.enum(["expire", "escalate"]).default("expire"),
      }),
      config: noConfig, backedBy: "ApprovalsService.create", output: t.object({ dryRun: t.req(t.boolean(), "True in a rehearsal: nothing was requested"), approval: t.opt(APPROVAL) }), rehearse: () => ({ dryRun: true }),
      async run({ ctx, orgId, input, ports }) { return { dryRun: false, approval: await ports.approvals.request({ orgId, userId: ctx.permissions.userId! }, input, ctx.idempotencyKey) }; },
    }),
    op<{ approvalId: string }, { approval: Row }, Record<string, never>>({
      id: "approval.status", name: "Read an approval's status", description: "The current status of one approval request. A request past its deadline is settled (expired or escalated) before it is read.", effect: "read", approval: "none", permission: "approvals.decide",
      idempotency: none, limits: READ, input: t.object({ approvalId: t.req(t.string()) }), inputCheck: z.object({ approvalId: uuid }), config: noConfig, backedBy: "ApprovalsService.status",
      output: t.object({ approval: t.req(APPROVAL) }),
      async run({ orgId, input, ports }) { const a = await ports.approvals.status(orgId, input.approvalId); if (!a) throw new PortError("not_found", "Approval not found"); return { approval: a }; },
    }),
  ],
};

// =============================================================================================================== agents
const AGENT_RUN = t.object({
  id: t.req(t.string()), agentId: t.req(t.string()), agentName: t.req(t.string()), mode: t.req(t.string(), "live or test"),
  status: t.req(t.string(), "queued, running, succeeded, failed, cancelled or timed_out"), createdAt: t.req(t.datetime()), finishedAt: t.opt(t.datetime()),
});
const agentId = z.string().regex(/^[a-z][a-z0-9-]{2,40}$/, "Not an agent id such as delivery-risk");
const agents: Connector = {
  id: "agents", description: "AI agents (docs/AGENTS.md). Start a run and read how it ended. An agent only reads company data and writes a result; whatever it suggests reaches people through the approval center, never a record directly.",
  operations: [
    op<{ agentId: string; input: Row }, { dryRun: boolean; run?: Row }, Record<string, never>>({
      id: "agent.request_run", name: "Run an AI agent", description: "Queues a run of one agent for a worker and returns at once with the run's id. The agent reads company data it may see and writes a result; it changes no order, invoice or message. Follow with the agent.run_completed event (or Read an agent run) to use the result. The agent must be switched on, and the person this workflow runs as must be allowed to use it.",
      effect: "write", approval: "none", permission: "agents.run",
      idempotency: { kind: "engine_key", service: "AgentsService.startRun (a run with the same key is returned, not queued twice)" }, limits: { timeoutMs: 15_000, retry: WRITE_RETRY },
      input: t.object({ agentId: t.req(t.string(), "An agent id such as delivery-risk or payment-reminder"), input: t.opt(t.any(), "What the agent works on, as the agent's input schema describes (see the AI agents page)") }),
      inputCheck: z.object({ agentId, input: z.record(z.string(), z.unknown()).default({}) }), config: noConfig, backedBy: "AgentsService.startRun",
      output: t.object({ dryRun: t.req(t.boolean(), "True in a rehearsal: nothing was queued"), run: t.opt(AGENT_RUN) }), rehearse: () => ({ dryRun: true }),
      async run({ ctx, orgId, input, ports }) { return { dryRun: false, run: await ports.agents.request({ orgId, userId: ctx.permissions.userId! }, input, ctx.idempotencyKey) }; },
    }),
    op<{ runId: string }, { run: Row }, Record<string, never>>({
      id: "agent.get_run", name: "Read an agent run", description: "How one agent run is going or ended: its status, its result when it succeeded, why it failed, and the approval it was handed to. Only the person who started the run, or a manager, may read it.",
      effect: "read", approval: "none", permission: "agents.read", idempotency: none, limits: READ, input: t.object({ runId: t.req(t.string()) }), inputCheck: z.object({ runId: uuid }), config: noConfig, backedBy: "AgentsService.getRun",
      output: t.object({ run: t.req(t.object({
        id: t.req(t.string()), agentId: t.req(t.string()), agentName: t.req(t.string()), mode: t.req(t.string()), status: t.req(t.string(), "queued, running, succeeded, failed, cancelled or timed_out"), createdAt: t.req(t.datetime()), finishedAt: t.opt(t.datetime()),
        result: t.opt(t.any(), "The agent's answer, as its output schema describes. Only when it succeeded."), errorKind: t.opt(t.string()), errorMessage: t.opt(t.string()), approvalId: t.opt(t.string()), approvalStatus: t.opt(t.string()),
      })) }),
      async run({ ctx, orgId, input, ports }) { const r = await ports.agents.get({ orgId, userId: ctx.permissions.userId ?? "" }, input.runId); if (!r) throw new PortError("not_found", "Agent run not found"); return { run: r }; },
    }),
  ],
};

// ============================================================================================================ delivery promise
const PREDICTION_ITEM = t.object({
  predictionId: t.req(t.string(), "Empty when the order could not even be looked at"), orderId: t.req(t.string()), orderCode: t.req(t.string()), status: t.req(t.string(), "ok or failed"),
  risk: t.opt(t.string(), "on_track, at_risk, late or no_commitment"), reviewNeeded: t.req(t.boolean()), expectedDate: t.opt(t.string(), "Median ship date"), confidentDate: t.opt(t.string(), "The date the order is 85% likely to be done by"),
  promisedShipDate: t.opt(t.string()), probabilityOnTime: t.opt(t.number(), "Chance of shipping by the promised date, 0 to 1"), failureKind: t.opt(t.string(), "invalid_input, insufficient_data or engine_error"), failureMessage: t.opt(t.string()),
});
const delivery: Connector = {
  id: "delivery", description: "The Delivery Promise Engine: recalculate when delivery may have moved, store the answer with what it rests on, ask staff, and release the buyer message only after they approve. The forecast is the engine's own simulation, not a rule and not a model.",
  operations: [
    op<{ reason: string; orderId?: string; vendorId?: string; lotStageId?: string }, { items: Row[]; count: number }, { limit: number }>({
      id: "delivery.affected_orders", name: "Find orders a change affects", description: "The open orders (confirmed, in production, ready to ship) that a change touches: one order, the order of a lot stage, or every order with work waiting at a vendor. Nothing is predicted.",
      effect: "read", approval: "none", permission: "orders.read", idempotency: none, limits: { ...READ, maxItems: 200 },
      input: t.object({ reason: t.req(t.string(), PREDICTION_TRIGGERS.join(", ")), orderId: t.opt(t.string()), vendorId: t.opt(t.string()), lotStageId: t.opt(t.string()) }),
      inputCheck: z.object({ reason: z.enum(PREDICTION_TRIGGERS), orderId: uuid.optional(), vendorId: uuid.optional(), lotStageId: uuid.optional() }),
      config: listConfig, backedBy: "DeliveryPromiseService.affected",
      output: t.object({ items: t.req(t.array(t.object({ orderId: t.req(t.string()), orderCode: t.req(t.string()), status: t.req(t.string()), promisedShipDate: t.opt(t.string()) }))), count: t.req(t.number()) }),
      async run({ orgId, input, config, ports }) { return items(await ports.delivery.affected(orgId, { ...input, limit: config.limit })); },
    }),
    op<{ reason: string; orderId?: string; vendorId?: string; lotStageId?: string; eventId?: string }, { dryRun: boolean; count: number; truncated: boolean; failed: number; reviewCount: number; reviewPredictionIds: string[]; items: Row[] }, { maxOrders: number }>({
      id: "delivery.recalculate", name: "Recalculate delivery dates", description: "Runs the Delivery Promise Engine for each open order the change touches, using the stage progress, vendor capacity, own workload and anonymous shared workshop load the run-as person may read. Each answer is stored with its model version, inputs and assumptions, compared with the promised date, and marked for review or not. Changes no order and tells no buyer.",
      effect: "write", approval: "none", permission: "orders.read",
      idempotency: { kind: "engine_key", service: "DeliveryPromiseService.recalculate (a prediction with the same key is returned, not made twice)" }, limits: { timeoutMs: 120_000, retry: { maxAttempts: 2, backoff: "exponential", initialMs: 1_000, maxMs: 5_000 } },
      input: t.object({ reason: t.req(t.string(), PREDICTION_TRIGGERS.join(", ")), orderId: t.opt(t.string(), "The order that changed"), vendorId: t.opt(t.string(), "A vendor whose capacity or work changed"), lotStageId: t.opt(t.string(), "The lot stage that finished or was assigned"), eventId: t.opt(t.string(), "The event that started this, kept with the prediction") }),
      inputCheck: z.object({ reason: z.enum(PREDICTION_TRIGGERS), orderId: uuid.optional(), vendorId: uuid.optional(), lotStageId: uuid.optional(), eventId: z.string().trim().min(1).max(80).optional() }),
      config: z.object({ maxOrders: z.number().int().min(1).max(50).default(20) }).strict(), backedBy: "DeliveryPromiseService.recalculate (packages/domain dpe.predictDelivery)",
      output: t.object({
        dryRun: t.req(t.boolean(), "True in a rehearsal: nothing was predicted"), count: t.req(t.number()), truncated: t.req(t.boolean(), "More orders were affected than this run handles"), failed: t.req(t.number(), "Orders that could not be predicted (each has a reason)"),
        reviewCount: t.req(t.number()), reviewPredictionIds: t.req(t.array(t.string()), "The predictions a person should look at"), items: t.req(t.array(PREDICTION_ITEM)),
      }),
      rehearse: () => ({ dryRun: true, count: 0, truncated: false, failed: 0, reviewCount: 0, reviewPredictionIds: [], items: [] }),
      async run({ ctx, orgId, input, config, ports }) { return { dryRun: false, ...(await ports.delivery.recalculate({ orgId, userId: ctx.permissions.userId! }, { ...input, maxOrders: config.maxOrders }, ctx.idempotencyKey)) } as never; },
    }),
    op<{ predictionIds: string[]; expiresInHours: number }, { dryRun: boolean; count: number; items: Row[] }, Record<string, never>>({
      id: "delivery.request_review", name: "Ask staff to review a delivery prediction", description: "For each prediction, opens a delivery date change approval for the order (one open at a time) and drafts the buyer's message, held until someone approves. The message says only the order, its status and the estimated dates: never vendors, workshops, capacity, probabilities or workers.",
      effect: "write", approval: "none", permission: "approvals.request",
      idempotency: { kind: "engine_key", service: "DeliveryPromiseService.requestReview (a request with the same key is returned, not repeated)" }, limits: { timeoutMs: 30_000, retry: WRITE_RETRY },
      input: t.object({ predictionIds: t.req(t.array(t.string()), "The reviewNeeded predictions from Recalculate delivery dates"), expiresInHours: t.opt(t.number(), "How long the approval stays open (default 72)") }),
      inputCheck: z.object({ predictionIds: z.array(uuid).max(50), expiresInHours: z.number().int().min(1).max(720).default(72) }), config: noConfig, backedBy: "DeliveryPromiseService.requestReview + ApprovalsService.create",
      output: t.object({ dryRun: t.req(t.boolean(), "True in a rehearsal: nothing was requested"), count: t.req(t.number()), items: t.req(t.array(t.object({ predictionId: t.req(t.string()), approvalId: t.opt(t.string()), reportId: t.opt(t.string()), status: t.opt(t.string()), alreadyOpen: t.opt(t.boolean()), error: t.opt(t.string()) }))) }),
      rehearse: () => ({ dryRun: true, count: 0, items: [] }),
      async run({ ctx, orgId, input, ports }) { const r = await ports.delivery.requestReview({ orgId, userId: ctx.permissions.userId! }, input, ctx.idempotencyKey); return { dryRun: false, count: Number(r.count ?? 0), items: (r.items as Row[]) ?? [] }; },
    }),
    op<{ approvalId: string }, { dryRun: boolean; published: boolean; replay: boolean; reportId?: string; deliveries: Row[] }, Record<string, never>>({
      id: "delivery.publish_update", name: "Release an approved delivery update to the buyer", description: "Sends the drafted buyer message of a delivery date change approval through the buyer's own channels. Refuses unless that approval is approved by a person who may approve buyer messages, belongs to this order's prediction, and no newer prediction has changed the outlook since. A pending, rejected, sent-back or expired approval sends nothing.",
      effect: "write", approval: "none", permission: "reports.approve",
      idempotency: { kind: "engine_key", service: "ReportsService.approve (approving an approved report returns the same deliveries)" }, limits: { timeoutMs: 30_000, retry: WRITE_RETRY },
      input: t.object({ approvalId: t.req(t.string(), "The delivery date change approval, from the approval.decided event") }), inputCheck: z.object({ approvalId: uuid }), config: noConfig, backedBy: "DeliveryPromiseService.publishUpdate + ReportsService.approve",
      output: t.object({ dryRun: t.req(t.boolean(), "True in a rehearsal: nothing was sent"), published: t.req(t.boolean()), replay: t.req(t.boolean(), "It had already been released"), reportId: t.opt(t.string()), deliveries: t.req(t.array(t.object({ channel: t.req(t.string()), status: t.req(t.string()) }))) }),
      rehearse: () => ({ dryRun: true, published: false, replay: false, deliveries: [] }),
      async run({ ctx, orgId, input, ports }) { const r = await ports.delivery.publishUpdate({ orgId, userId: ctx.permissions.userId! }, input, ctx.idempotencyKey); return { dryRun: false, published: r.published === true, replay: r.replay === true, ...(typeof r.reportId === "string" ? { reportId: r.reportId } : {}), deliveries: (r.deliveries as Row[]) ?? [] }; },
    }),
  ],
};

export const CONNECTORS: readonly Connector[] = [orders, production, vendors, finance, reporting, approvals, agents, delivery];
export const connectorOperations = () => CONNECTORS.flatMap((c) => c.operations.map((o) => ({ connector: c.id, op: o as unknown as ConnectorOperation })));
export const operationType = (id: string) => `sialtrace.${id}`;

function found<T>(row: T | null, what: string): T { if (!row) throw new PortError("not_found", `${what} not found`); return row; }
