import type { z } from "zod";
import type { NodeContext } from "../handler";
import type { Schema } from "../schema";
import type { RetryPolicy } from "../registry";

/** A JSON-safe record: dates are ISO strings, money is a number of minor units. */
export type Row = Record<string, unknown>;

/** What a business service says went wrong. The connector turns it into a retryable or permanent node error. */
export type PortErrorKind = "not_found" | "conflict" | "invalid" | "unavailable";
export class PortError extends Error {
  constructor(readonly kind: PortErrorKind, message: string) { super(message); this.name = "PortError"; }
}

/** The person a workflow run acts as. Writes need one: the audit trail names them. */
export interface Actor { orgId: string; userId: string }

export interface OrderRef { id?: string; code?: string }

/**
 * The business services a connector may call. The workflow package never touches business tables itself (ADR-030):
 * the host process builds these from the existing services (apps/api/src/business/ports.ts) and passes them in.
 * Every method is scoped to one organisation by its first argument; nothing here can name another company's data.
 */
export interface BusinessPorts {
  orders: { get(orgId: string, ref: OrderRef): Promise<Row | null>; list(orgId: string, q: { status?: string; customerId?: string; limit: number }): Promise<Row[]> };
  customers: { get(orgId: string, id: string): Promise<Row | null> };
  production: {
    progress(orgId: string, ref: OrderRef): Promise<Row | null>;
    outstanding(orgId: string, q: { orderId?: string; vendorId?: string; limit: number }): Promise<Row[]>;
    lotByQr(orgId: string, token: string): Promise<Row | null>;
  };
  vendors: { get(orgId: string, id: string): Promise<Row | null> };
  invoices: {
    list(orgId: string, q: { orderId?: string; customerId?: string; status?: string; limit: number }): Promise<Row[]>;
    get(orgId: string, id: string): Promise<Row | null>;
    /** The existing invoice service's create. The key makes a retry return the first invoice. */
    createDraft(actor: Actor, i: { orderId: string; label: string; amountMinor: number; dueDate: string | null; beforeShipment: boolean }, key: string): Promise<Row>;
    /** The existing invoice service's "send" with reminder = true: it notes that a reminder was prepared. */
    recordReminder(actor: Actor, id: string, key: string): Promise<Row>;
  };
  /** The approval center. A request made here is a request, not a decision: people decide it, and `approval.decided` says what they chose. */
  approvals: {
    request(actor: Actor, i: { kind: string; entityType: string; entityId: string; action: string; title: string; summary?: string; assigneeRole?: string; expiresInHours: number; onExpiry: string }, key: string): Promise<Row>;
    status(orgId: string, id: string): Promise<Row | null>;
  };
  /**
   * AI agents (docs/AGENTS.md). A request queues a run for a worker; it calls no model here. Both are checked against the role of the person the workflow
   * runs as, the same as when that person uses the agent screens, so a workflow can never use an agent its owner could not.
   */
  agents: {
    /** The agent service's own start, recorded as a workflow run. The key makes a retry return the first run. */
    request(actor: Actor, i: { agentId: string; input: Record<string, unknown> }, key: string): Promise<Row>;
    get(actor: Actor, runId: string): Promise<Row | null>;
  };
  /**
   * The Delivery Promise Engine (docs/DELIVERY_PROMISE_ENGINE.md section 10). The forecast itself is the engine's own algorithm, never a workflow condition or a model:
   * these calls collect the inputs the run-as person may read, run it, store the answer with what it rests on, and handle review and the buyer update.
   */
  delivery: {
    /** Open orders a change touches (read only). */
    affected(orgId: string, q: { reason: string; orderId?: string; vendorId?: string; lotStageId?: string; limit: number }): Promise<Row[]>;
    /** Predicts every affected order and stores each answer. A prediction that could not be made is a stored result with a reason, not an error. */
    recalculate(actor: Actor, i: { reason: string; orderId?: string; vendorId?: string; lotStageId?: string; eventId?: string; maxOrders: number }, key: string): Promise<Row>;
    /** Asks staff to review each prediction, with the buyer message drafted and held. Nothing reaches the buyer. */
    requestReview(actor: Actor, i: { predictionIds: string[]; expiresInHours: number }, key: string): Promise<Row>;
    /** Releases the drafted buyer message of an approved review. Refuses unless the approval is approved. */
    publishUpdate(actor: Actor, i: { approvalId: string }, key: string): Promise<Row>;
  };
  reports: { list(orgId: string, q: { customerId?: string; status?: string; limit: number }): Promise<Row[]> };
  deliveries: { list(orgId: string, q: { status?: string; limit: number }): Promise<Row[]> };
}

export type Effect = "read" | "write";
/** `required`: the graph is refused at validation unless every path to the node goes through an approved Human approval. */
export type ApprovalRule = "none" | "required";
/** How a repeat of the same request is kept from doing the work twice. */
export type IdempotencyRule =
  | { kind: "none"; why: string }                                  // reads: repeating changes nothing
  | { kind: "engine_key"; service: string };                       // writes: the engine's per-node key is passed to the owning service

export interface OperationLimits { timeoutMs: number; maxItems?: number; retry: RetryPolicy }

export interface ConnectorOperation<I = Row, O = Row, C = Row> {
  /** `<area>.<verb>`, unique inside the connector. The node type is `sialtrace.<id>`. */
  id: string;
  name: string;
  description: string;
  effect: Effect;
  approval: ApprovalRule;
  /** A permission from packages/shared/permissions.ts that the run-as person must hold. */
  permission: string;
  idempotency: IdempotencyRule;
  limits: OperationLimits;
  /** Shown in the editor and checked when the workflow is validated. */
  input: Schema;
  output: Schema;
  /** Checks the input at run time (formats such as uuid, which the editor schema cannot express). */
  inputCheck: z.ZodType<I>;
  config: z.ZodType<C>;
  /** Which service owns this and which method is called. Documentation, and a test checks it is not empty. */
  backedBy: string;
  run(call: { ctx: NodeContext; orgId: string; input: I; config: C; ports: BusinessPorts }): Promise<O>;
  /** Writes only: what a rehearsal returns instead of changing anything. */
  rehearse?(input: I): O;
}

export interface Connector { id: string; description: string; operations: ConnectorOperation<never, never, never>[] }
