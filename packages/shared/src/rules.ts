import { z } from "zod";
import { APPROVAL_KINDS, ladderRole } from "./approvals";
import { pageQuery } from "./flow-api";

/**
 * The language business rules are written in (Chunk 11, docs/RULES.md). A rule is data: nested conditions over named facts, and a short list
 * of actions drawn from a fixed menu. There is no expression string, no script and no function call, so there is nothing to execute but this shape.
 */
export const RULE_SETS = ["production_stage", "order"] as const;
export type RuleSetName = (typeof RULE_SETS)[number];

export const COMPARE_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "not_in", "contains", "starts_with", "ends_with", "is_empty", "not_empty"] as const;
export type CompareOp = (typeof COMPARE_OPS)[number];
export const COUNT_OPS = ["eq", "ne", "gt", "gte", "lt", "lte"] as const;

const path = z.string().min(1).max(80).regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/, "A fact path is dotted names such as order.daysToShip");
const scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
/** What a fact is compared with: a plain value, another fact, or a moment relative to now (for dates). */
const nowOperand = z.object({ now: z.object({ days: z.number().int().min(-3650).max(3650).optional(), hours: z.number().int().min(-24 * 365).max(24 * 365).optional() }).strict() }).strict();
const factOperand = z.object({ fact: path }).strict();
export const operand = z.union([scalar, z.array(z.union([z.string().max(200), z.number().finite()])).min(1).max(50), factOperand, nowOperand]);
export type Operand = z.infer<typeof operand>;

export type Condition =
  | { all: Condition[] } | { any: Condition[] } | { not: Condition }
  | { fact: string; op: CompareOp; value?: Operand }
  | { collection: string; quantifier: "any" | "all" | "none"; where: Condition }
  | { count: string; op: (typeof COUNT_OPS)[number]; value: number };

export const condition: z.ZodType<Condition> = z.lazy(() => z.union([
  z.object({ all: z.array(condition).min(1).max(20) }).strict(),
  z.object({ any: z.array(condition).min(1).max(20) }).strict(),
  z.object({ not: condition }).strict(),
  z.object({ fact: path, op: z.enum(COMPARE_OPS), value: operand.optional() }).strict(),
  z.object({ collection: path, quantifier: z.enum(["any", "all", "none"]), where: condition }).strict(),
  z.object({ count: path, op: z.enum(COUNT_OPS), value: z.number().int().min(0).max(1_000_000) }).strict(),
]));

export const RULE_EVENT_TOPICS = ["delivery.risk_detected"] as const;
const tpl = (max: number) => z.string().trim().min(1).max(max);
export const ruleAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("raise_event"), topic: z.enum(RULE_EVENT_TOPICS), severity: z.enum(["low", "medium", "high"]), message: tpl(200) }).strict(),
  z.object({
    type: z.literal("request_approval"), kind: z.enum(APPROVAL_KINDS), entity: z.enum(["self", "order"]).default("self"),
    action: tpl(200), title: tpl(120), assigneeRole: ladderRole.optional(), expiresInHours: z.number().int().min(1).max(720).default(72), onExpiry: z.enum(["expire", "escalate"]).default("expire"),
  }).strict(),
  z.object({
    type: z.literal("create_invoice_draft"), label: tpl(80),
    amount: z.union([z.object({ fixedMinor: z.number().int().positive().max(9_000_000_000_000) }).strict(), z.object({ fromFact: path, percent: z.number().int().min(1).max(100).default(100) }).strict()]),
    dueInDays: z.number().int().min(0).max(365).optional(), beforeShipment: z.boolean().default(false),
  }).strict(),
]);
export type RuleAction = z.infer<typeof ruleAction>;

export const ruleDefinition = z.object({
  when: condition,
  then: z.array(ruleAction).min(1).max(5),
  /** After this rule matches, later (higher-numbered) rules in the same set are not run. */
  stopOnMatch: z.boolean().default(false),
  /** "once": a rule acts once on a record. "daily": at most once per record per day. */
  dedupe: z.enum(["once", "daily"]).default("once"),
}).strict();
export type RuleDefinition = z.infer<typeof ruleDefinition>;

/** Refuses absurdly deep input before zod recurses into it. Iterative, so the check itself cannot overflow the stack. */
export function jsonDepth(v: unknown, limit = 40): number {
  let depth = 0; let level: unknown[] = [v];
  while (level.length) {
    depth++; if (depth > limit) return depth;
    const next: unknown[] = [];
    for (const x of level) { if (Array.isArray(x)) next.push(...x); else if (x && typeof x === "object") next.push(...Object.values(x)); }
    level = next;
  }
  return depth;
}
export const ruleDefinitionInput = z.unknown().superRefine((v, ctx) => { if (jsonDepth(v) > 40) ctx.addIssue({ code: "custom", message: "The rule is nested too deeply" }); }).pipe(ruleDefinition);

const name = z.string().trim().min(3).max(80);
const id = z.string().uuid();
export const createRuleBody = z.object({ ruleSet: z.enum(RULE_SETS), name, description: z.string().trim().max(500).optional(), priority: z.number().int().min(0).max(100_000).default(100), definition: ruleDefinitionInput, note: z.string().trim().max(300).optional() }).strict();
export const newRuleVersionBody = z.object({ priority: z.number().int().min(0).max(100_000).optional(), definition: ruleDefinitionInput, note: z.string().trim().max(300).optional() }).strict();
export const activateRuleBody = z.object({ versionNo: z.number().int().min(1).optional() }).strict();
export const validateRuleBody = z.object({ ruleSet: z.enum(RULE_SETS), definition: z.unknown() }).strict();
export const testRuleBody = z.object({ entityId: id, versionNo: z.number().int().min(1).optional() }).strict();
export const ruleListQuery = pageQuery.extend({ ruleSet: z.enum(RULE_SETS).optional(), active: z.enum(["true", "false"]).transform((v) => v === "true").optional() }).strict();
export const firingListQuery = pageQuery.extend({ entityId: z.string().max(80).optional() }).strict();
