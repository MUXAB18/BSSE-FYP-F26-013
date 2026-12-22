import { z } from "zod";
import { test as exprTest } from "../expr";

/**
 * "Only start when ...". A trigger can carry any number of simple conditions on the event's fields, combined with
 * `all` (every one must hold) or `any` (one is enough), and also a free expression (`filter`, same language as the rest of the
 * engine). Both must pass. A condition on a field the event does not have is simply false, never an error.
 */
export const CONDITION_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "contains", "exists"] as const;
export const condition = z.object({
  /** Dotted path into the event's fields, for example `status` or `changed`. */
  path: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,5}$/),
  op: z.enum(CONDITION_OPS),
  value: z.union([z.string().max(500), z.number(), z.boolean(), z.array(z.union([z.string().max(200), z.number()])).max(50)]).optional(),
}).strict().refine((c) => c.op === "exists" || c.value !== undefined, { message: "This operator needs a value" })
  .refine((c) => c.op !== "in" || Array.isArray(c.value), { message: "`in` needs a list of values" });
export type Condition = z.infer<typeof condition>;
export const conditionList = z.array(condition).max(20);

function pick(payload: unknown, path: string): unknown {
  let cur: unknown = payload;
  for (const k of path.split(".")) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export function checkCondition(c: Condition, payload: unknown): boolean {
  const v = pick(payload, c.path);
  if (c.op === "exists") return v !== undefined && v !== null;
  if (v === undefined || v === null) return false;
  const want = c.value;
  switch (c.op) {
    case "eq": return v === want;
    case "ne": return v !== want;
    case "gt": case "gte": case "lt": case "lte": {
      if ((typeof v !== "number" && typeof v !== "string") || typeof v !== typeof want) return false;
      const a = v as number | string, b = want as number | string;
      return c.op === "gt" ? a > b : c.op === "gte" ? a >= b : c.op === "lt" ? a < b : a <= b;
    }
    case "in": return Array.isArray(want) && (want as unknown[]).includes(v);
    case "contains": return Array.isArray(v) ? v.includes(want) : typeof v === "string" && typeof want === "string" && v.includes(want);
  }
}

export interface FilterSpec { conditions?: readonly Condition[]; match?: "all" | "any"; filter?: string | null }
/** `{ ok: false, reason }` says why the event was filtered out, for the delivery log. An expression that fails to evaluate counts as "does not match". */
export function passesFilter(f: FilterSpec, payload: Record<string, unknown>, now: Date): { ok: true } | { ok: false; reason: string } {
  const cs = f.conditions ?? [];
  if (cs.length) {
    const results = cs.map((c) => checkCondition(c, payload));
    const pass = (f.match ?? "all") === "all" ? results.every(Boolean) : results.some(Boolean);
    if (!pass) { const i = results.findIndex((r) => !r); return { ok: false, reason: `condition not met: ${cs[i >= 0 ? i : 0].path} ${cs[i >= 0 ? i : 0].op}` }; }
  }
  if (f.filter) {
    try { if (!exprTest(f.filter, { trigger: payload }, { now })) return { ok: false, reason: "filter expression is false" }; }
    catch (e) { return { ok: false, reason: `filter expression could not be evaluated: ${(e as Error).message}`.slice(0, 200) }; }
  }
  return { ok: true };
}
