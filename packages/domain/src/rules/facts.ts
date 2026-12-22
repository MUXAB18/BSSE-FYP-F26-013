import type { RuleSetName } from "@exora/shared";

/**
 * The facts a rule may read, per rule set. This is the contract between the rules engine and the code that gathers the facts
 * (apps/api/src/rule-facts.ts): a rule can only name a path listed here, which is how a typo is caught before a rule is switched on.
 * Dates are ISO strings. Money is in minor units. A fact marked nullable can be missing, and then only "is empty" and "not equal" are true of it.
 */
export type FactNode =
  | { t: "number" | "string" | "boolean" | "date"; nullable?: boolean }
  | { t: "enum"; values: readonly string[]; nullable?: boolean }
  | { t: "array"; of: { t: "object"; fields: Record<string, FactNode> } }
  | { t: "object"; fields: Record<string, FactNode> };
export type ObjectNode = Extract<FactNode, { t: "object" }>;

const num = (nullable = false): FactNode => ({ t: "number", nullable });
const str = (nullable = false): FactNode => ({ t: "string", nullable });
const bool = (): FactNode => ({ t: "boolean" });
const date = (nullable = false): FactNode => ({ t: "date", nullable });
const en = (values: readonly string[], nullable = false): FactNode => ({ t: "enum", values, nullable });
const obj = (fields: Record<string, FactNode>): ObjectNode => ({ t: "object", fields });
const arr = (fields: Record<string, FactNode>): FactNode => ({ t: "array", of: obj(fields) });

export const ORDER_STATUSES = ["draft", "confirmed", "in_production", "ready_to_ship", "shipped", "closed", "on_hold", "cancelled"] as const;
export const LOT_STAGE_STATUSES = ["pending", "in_progress", "done", "skipped"] as const;
export const LOT_STATUSES = ["planned", "in_progress", "done", "cancelled"] as const;
export const INVOICE_FACT_STATUSES = ["draft", "sent", "due_today", "overdue", "partially_paid", "paid"] as const;

const orderBase = {
  id: str(), code: str(), status: en(ORDER_STATUSES), shipped: bool(), promisedShipDate: date(true), requestedShipDate: date(true),
  /** Whole days from now to the promised ship date; negative once it has passed. Missing when no date was promised. */
  daysToShip: num(true), totalAmountMinor: num(), currency: str(),
};
const customer = obj({ id: str(), name: str(), invoiceMode: en(["auto_draft", "approve_first"]), reportMode: en(["auto_send", "approve_first", "digest_only"]) });

export const FACT_SCHEMAS: Record<RuleSetName, ObjectNode> = {
  production_stage: obj({
    now: date(),
    stage: obj({
      id: str(), code: str(), name: str(), status: en(LOT_STAGE_STATUSES), qtyIn: num(), qtyDone: num(), qtyRejected: num(), qtyRework: num(),
      startedAt: date(true), completedAt: date(true), daysSinceStart: num(true), hasVendor: bool(),
    }),
    lot: obj({ id: str(), lotNo: num(), quantity: num(), status: en(LOT_STATUSES) }),
    order: obj(orderBase),
    customer,
  }),
  order: obj({
    now: date(),
    order: obj({ ...orderBase, invoiceCount: num(), invoicedMinor: num(), uninvoicedMinor: num(), paidMinor: num() }),
    customer,
    stages: arr({ code: str(), name: str(), status: en(LOT_STAGE_STATUSES), qtyDone: num(), qtyRejected: num(), qtyRework: num(), daysSinceStart: num(true) }),
    invoices: arr({ number: str(), label: str(), amountMinor: num(), paidMinor: num(), owedMinor: num(), status: en(INVOICE_FACT_STATUSES), dueDate: date(true), daysLate: num() }),
    /** Evidence verification requests in the approval center for this order's stages and progress entries. */
    evidence: obj({ verifiedCount: num(), pendingCount: num(), changesRequestedCount: num(), rejectedCount: num() }),
  }),
};

/** The kind of record each rule set looks at. */
export const RULE_SET_ENTITY: Record<RuleSetName, { entityType: "lot_stage" | "order"; label: string }> = {
  production_stage: { entityType: "lot_stage", label: "A stage of a lot in production" },
  order: { entityType: "order", label: "An order" },
};

/** Walks a dotted path through a schema. `null` when it leaves the schema. An array is only the last step: use a collection or count to look inside it. */
export function resolveSchema(root: ObjectNode, path: string): FactNode | null {
  let cur: FactNode = root;
  for (const seg of path.split(".")) {
    if (cur.t !== "object") return null;
    const next: FactNode | undefined = Object.hasOwn(cur.fields, seg) ? cur.fields[seg] : undefined;
    if (!next) return null;
    cur = next;
  }
  return cur;
}
/** The same walk through real values. Missing, null and "went through a non-object" are all null. */
export function resolveValue(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const seg of path.split(".")) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur as object, seg)) return null;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur === undefined ? null : cur;
}
