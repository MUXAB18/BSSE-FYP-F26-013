import { z } from "zod";
import { pageQuery } from "./flow-api";
import type { Permission } from "./permissions";

/**
 * The approval center (Chunk 11, docs/APPROVALS.md). A person is asked to decide something about one business record. The decision
 * changes the request, never the record: whoever asked (a person, a rule or a workflow) acts on the `approval.decided` event through
 * the service that owns the record, so every business rule still runs.
 */
export const APPROVAL_KINDS = [
  "order_creation", "order_change", "buyer_approval", "evidence_verification", "ai_buyer_message",
  "generated_report", "invoice_generation", "high_risk_action", "delivery_date_change",
] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const APPROVAL_REQUEST_STATUSES = ["pending", "approved", "rejected", "changes_requested", "expired", "cancelled"] as const;
export type ApprovalRequestStatus = (typeof APPROVAL_REQUEST_STATUSES)[number];
export const APPROVAL_ACTIONS = ["created", "approved", "rejected", "changes_requested", "resubmitted", "reassigned", "escalated", "expired", "cancelled", "commented"] as const;

/** The records an approval can be about. The service checks the record exists in the caller's company. */
export const APPROVAL_ENTITY_TYPES = ["order", "customer", "report", "invoice", "lot_stage", "progress_event", "workflow", "agent_run"] as const;
export type ApprovalEntityType = (typeof APPROVAL_ENTITY_TYPES)[number];

export const KIND_ENTITIES: Record<ApprovalKind, readonly ApprovalEntityType[]> = {
  // "agent_run": an agent's finished result, handed to a person (docs/AGENTS.md). Approving it releases the result; it never changes a record.
  order_creation: ["order", "agent_run"], order_change: ["order", "agent_run"], delivery_date_change: ["order"],
  buyer_approval: ["customer", "order", "report"], evidence_verification: ["progress_event", "lot_stage", "agent_run"],
  ai_buyer_message: ["report", "customer", "agent_run"], generated_report: ["report", "agent_run"], invoice_generation: ["order", "invoice"],
  high_risk_action: ["workflow", "order", "invoice", "customer", "agent_run"],
};
/** Besides approvals.decide, a reviewer needs the permission for the kind of thing being approved, so a role never approves what it could not do. */
export const KIND_PERMISSION: Record<ApprovalKind, Permission> = {
  order_creation: "orders.write", order_change: "orders.write", delivery_date_change: "orders.write",
  buyer_approval: "reports.approve", ai_buyer_message: "reports.approve", generated_report: "reports.approve",
  evidence_verification: "progress.record", invoice_generation: "payments.receipt", high_risk_action: "approvals.manage",
};
export const KIND_LABEL: Record<ApprovalKind, string> = {
  order_creation: "Order creation", order_change: "Order change", buyer_approval: "Buyer approval", evidence_verification: "Evidence verification",
  ai_buyer_message: "AI-written buyer message", generated_report: "Generated report", invoice_generation: "Invoice generation",
  high_risk_action: "High-risk automation action", delivery_date_change: "Delivery date change",
};

/** Escalation moves a request up this ladder. The top has nowhere to go, so it expires instead. */
export const ESCALATION_LADDER = ["supervisor", "manager", "owner"] as const;
export type LadderRole = (typeof ESCALATION_LADDER)[number];
export const ladderRole = z.enum(ESCALATION_LADDER);
export const nextLadderRole = (r: string): LadderRole | null => { const i = (ESCALATION_LADDER as readonly string[]).indexOf(r); return i >= 0 && i < ESCALATION_LADDER.length - 1 ? ESCALATION_LADDER[i + 1]! : null; };
export const KIND_DEFAULT_ROLE: Record<ApprovalKind, LadderRole> = {
  order_creation: "manager", order_change: "manager", delivery_date_change: "manager", buyer_approval: "manager", evidence_verification: "supervisor",
  ai_buyer_message: "manager", generated_report: "manager", invoice_generation: "manager", high_risk_action: "owner",
};

const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
const id = z.string().uuid();
export const evidenceItem = z.object({ kind: z.enum(["file", "record", "link", "note"]), label: text(120), ref: text(300) }).strict();
/** Plain JSON, small. The center shows it to the reviewer and never runs it. */
const payload = z.record(z.string().max(60), z.unknown()).refine((v) => JSON.stringify(v).length <= 8_000, "payload is limited to 8,000 characters");

export const createApprovalBody = z.object({
  kind: z.enum(APPROVAL_KINDS), entityType: z.enum(APPROVAL_ENTITY_TYPES), entityId: id,
  action: text(200), title: text(120), summary: text(1000).optional(), payload: payload.default({}),
  evidence: z.array(evidenceItem).max(10).default([]),
  assigneeUserId: id.optional(), assigneeRole: ladderRole.optional(),
  expiresInHours: z.number().int().min(1).max(720).default(72), onExpiry: z.enum(["expire", "escalate"]).default("expire"),
  idempotencyKey: text(120).optional(),
}).strict().refine((b) => !(b.assigneeUserId && b.assigneeRole), { message: "Give a person or a role to review, not both", path: ["assigneeRole"] })
  .refine((b) => (KIND_ENTITIES[b.kind] as readonly string[]).includes(b.entityType), { message: "That kind of approval is not about this kind of record", path: ["entityType"] });

export const approveBody = z.object({ comment: text(500).optional() }).strict();
export const rejectBody = z.object({ comment: text(500, 3) }).strict();
export const requestChangesBody = z.object({ comment: text(500, 3) }).strict();
export const commentBody = z.object({ comment: text(500, 1) }).strict();
export const cancelApprovalBody = z.object({ comment: text(500).optional() }).strict();
export const escalateBody = z.object({ comment: text(500).optional() }).strict();
export const reassignBody = z.object({ assigneeUserId: id.optional(), assigneeRole: ladderRole.optional(), comment: text(500).optional() }).strict()
  .refine((b) => !!b.assigneeUserId !== !!b.assigneeRole, { message: "Give exactly one of a person or a role", path: ["assigneeRole"] });
export const resubmitBody = z.object({
  comment: text(500).optional(), payload: payload.optional(), evidence: z.array(evidenceItem).max(10).optional(), extendHours: z.number().int().min(1).max(720).optional(),
}).strict();
export const approvalRequestListQuery = pageQuery.extend({
  status: z.enum(APPROVAL_REQUEST_STATUSES).optional(), kind: z.enum(APPROVAL_KINDS).optional(),
  entityType: z.enum(APPROVAL_ENTITY_TYPES).optional(), entityId: id.optional(),
  /** "mine": waiting for me (named, or my role). "requested": I asked. Omitted: everything I may see. */
  scope: z.enum(["mine", "requested", "all"]).default("all"),
}).strict();

export interface ApprovalEventDto { id: string; action: (typeof APPROVAL_ACTIONS)[number]; actorUserId: string | null; comment: string | null; meta: Record<string, unknown>; at: string }
export interface ApprovalRequestDto {
  id: string; kind: ApprovalKind; kindLabel: string; entityType: ApprovalEntityType; entityId: string; action: string; title: string; summary: string | null;
  payload: Record<string, unknown>; evidence: z.infer<typeof evidenceItem>[];
  requesterUserId: string | null; source: "user" | "rule" | "workflow" | "agent"; sourceRef: string | null;
  assigneeUserId: string | null; assigneeRole: LadderRole | null; status: ApprovalRequestStatus; escalationLevel: number; onExpiry: "expire" | "escalate";
  expiresAt: string; decidedAt: string | null; decidedBy: string | null; decisionComment: string | null; createdAt: string;
  /** What the caller may do with it right now. The server enforces the same rules again on every call. */
  can: { decide: boolean; reassign: boolean; escalate: boolean; cancel: boolean; resubmit: boolean };
  history?: ApprovalEventDto[];
}
