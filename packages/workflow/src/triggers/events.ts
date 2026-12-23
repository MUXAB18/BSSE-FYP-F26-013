import { t, type Schema } from "../schema";

/**
 * Every business event a workflow can be started by, with where it really comes from. An event is listed here only if code
 * that runs today writes it: the `source` says which code. Nothing here is planned or hoped for (see docs/TRIGGERS.md for the
 * events that were asked for but have no source yet, and why they are absent).
 *
 * Payloads are allow-listed: `projectPayload` drops every key not named here, so a writer that adds a field by mistake (a vendor name,
 * a worker id) cannot leak it into workflows (AGENTS.md rule 2).
 */
export interface BusinessEvent {
  topic: string;
  /** What kind of record the event is about; stored as the event's source entity. */
  entity: string;
  title: string;
  /** Who writes it. */
  source: { kind: "api" | "worker" | "database"; where: string };
  payload: Schema;
  /** Older code path that also consumes it (classic automations). Kept working; new workflows may use it too. */
  legacy?: boolean;
}

const s = t.string(), n = t.number();
const orderBase = { orderId: t.req(s), code: t.req(s), status: t.req(s), previousStatus: t.req(s), changed: t.req(t.array(s)), promisedShipDate: t.opt(s), totalAmountMinor: t.req(n) };

export const BUSINESS_EVENTS: readonly BusinessEvent[] = [
  { topic: "report.approved", entity: "report", title: "A report was approved", source: { kind: "api", where: "ReportsService.approve (same transaction as the approval)" }, payload: t.object({ reportId: t.req(s) }) },
  { topic: "delivery.delivered", entity: "report_delivery", title: "A report reached a buyer", source: { kind: "worker", where: "sendDelivery / markDelivered (same transaction as the status change)" }, payload: t.object({ channel: t.req(s) }) },
  { topic: "delivery.failed", entity: "report_delivery", title: "A report could not be delivered", source: { kind: "worker", where: "sendDelivery (same transaction as the status change)" }, payload: t.object({ channel: t.req(s) }) },
  { topic: "webhook.received", entity: "automation", title: "A classic automation's hook was called", legacy: true, source: { kind: "api", where: "AutomationsService.receiveHook" }, payload: t.object({ automationId: t.req(s), data: t.opt(t.any()), receivedAt: t.req(t.datetime()) }) },
  { topic: "order.created", entity: "order", title: "An order was created", source: { kind: "database", where: "trigger orders_emit on orders (insert)" },
    payload: t.object({ orderId: t.req(s), code: t.req(s), status: t.req(s), customerId: t.req(s), currency: t.req(s), totalAmountMinor: t.req(n), promisedShipDate: t.opt(s) }) },
  { topic: "order.updated", entity: "order", title: "An order's status, dates, total, currency or PO number changed", source: { kind: "database", where: "trigger orders_emit on orders (update)" }, payload: t.object(orderBase) },
  { topic: "order.approved", entity: "order", title: "An order was confirmed (draft to confirmed)", source: { kind: "database", where: "trigger orders_emit on orders (status draft -> confirmed)" }, payload: t.object(orderBase) },
  { topic: "order.shipped", entity: "order", title: "An order was marked shipped", source: { kind: "database", where: "trigger orders_emit on orders (status -> shipped)" }, payload: t.object(orderBase) },
  { topic: "production.started", entity: "lot", title: "A lot started production", source: { kind: "database", where: "trigger lots_emit on lots (status planned -> in_progress)" },
    payload: t.object({ lotId: t.req(s), lotNo: t.req(n), quantity: t.req(n), orderLineId: t.req(s), orderId: t.opt(s) }) },
  { topic: "production.stage_completed", entity: "lot_stage", title: "A lot finished a stage", source: { kind: "database", where: "trigger lot_stages_emit on lot_stages (status -> done)" },
    payload: t.object({ lotStageId: t.req(s), lotId: t.req(s), orderId: t.opt(s), stageCode: t.opt(s), qtyDone: t.req(n), qtyRejected: t.req(n), qtyRework: t.req(n), completedAt: t.opt(t.datetime()) }) },
  { topic: "vendor.assigned", entity: "lot_stage", title: "A vendor was assigned to a lot's stage", source: { kind: "database", where: "trigger lot_stages_emit on lot_stages (vendor_id set or changed)" },
    payload: t.object({ lotStageId: t.req(s), lotId: t.req(s), vendorId: t.req(s) }) },
  { topic: "progress.recorded", entity: "progress_event", title: "A progress entry (start, progress, reject, rework, complete...) was recorded", source: { kind: "database", where: "trigger progress_events_emit on progress_events (insert)" },
    payload: t.object({ progressEventId: t.req(s), lotStageId: t.req(s), lotId: t.opt(s), kind: t.req(s), qty: t.req(n), hasPhotos: t.req(t.boolean()), occurredAt: t.req(t.datetime()) }) },
  { topic: "vendor.capacity_changed", entity: "vendor", title: "A vendor's daily capacity was changed", source: { kind: "database", where: "trigger vendors_emit on vendors (capacity_per_day changed)" },
    payload: t.object({ vendorId: t.req(s) }) },
  { topic: "order.quantity_changed", entity: "order", title: "The quantity of an order line was changed", source: { kind: "database", where: "trigger order_lines_emit on order_lines (quantity changed)" },
    payload: t.object({ orderId: t.req(s), orderLineId: t.req(s), previousQuantity: t.req(n), quantity: t.req(n) }) },
  { topic: "approval.requested", entity: "approval_request", title: "Someone was asked to approve something", source: { kind: "api", where: "ApprovalsService.create (same transaction as the request)" },
    payload: t.object({ approvalId: t.req(s), kind: t.req(s), entityType: t.req(s), entityId: t.req(s), source: t.req(s), sourceRef: t.opt(s), assigneeRole: t.opt(s) }) },
  { topic: "approval.decided", entity: "approval_request", title: "An approval was approved, rejected, sent back, expired or cancelled", source: { kind: "api", where: "ApprovalsService decide, requestChanges, cancel and expiry (same transaction as the status change)" },
    payload: t.object({ approvalId: t.req(s), kind: t.req(s), entityType: t.req(s), entityId: t.req(s), outcome: t.req(s), source: t.req(s), sourceRef: t.opt(s) }) },
  { topic: "delivery.risk_detected", entity: "order", title: "A business rule found a delivery at risk", source: { kind: "api", where: "RulesService (the raise_event action of an active rule; same transaction as its firing record)" },
    payload: t.object({ ruleId: t.req(s), ruleName: t.req(s), ruleSet: t.req(s), entityType: t.req(s), entityId: t.req(s), orderId: t.req(s), orderCode: t.req(s), severity: t.req(s), message: t.req(s) }) },
  { topic: "agent.run_completed", entity: "agent_run", title: "An agent finished a run", source: { kind: "worker", where: "the agent run executor (same transaction as the stored result)" },
    payload: t.object({ runId: t.req(s), agentId: t.req(s), status: t.req(s), errorKind: t.opt(s), approvalId: t.opt(s) }) },
];

const byTopic = new Map(BUSINESS_EVENTS.map((e) => [e.topic, e]));
export const businessEvent = (topic: string): BusinessEvent | undefined => byTopic.get(topic);
export const isBusinessEvent = (topic: string): boolean => byTopic.has(topic);

/** Keeps only the fields the event's schema names, and drops nulls. Unknown topics yield an empty object (they are not ingested at all). */
export function projectPayload(topic: string, payload: unknown): Record<string, unknown> {
  const ev = byTopic.get(topic);
  if (!ev || ev.payload.kind !== "object" || payload === null || typeof payload !== "object" || Array.isArray(payload)) return {};
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(ev.payload.fields)) { const v = (payload as Record<string, unknown>)[k]; if (v !== null && v !== undefined) out[k] = v; }
  return out;
}
