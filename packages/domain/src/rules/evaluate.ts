import type { Condition, Operand, RuleDefinition } from "@exora/shared";
import { resolveSchema, resolveValue, type FactNode, type ObjectNode } from "./facts";

/*
 * Evaluates a rule's condition against a facts object. Pure and total: no eval, no Function, no regular expression from user input,
 * no I/O, and it never throws on a missing fact (a missing fact simply fails to satisfy a comparison). Time is an argument, so
 * the same rule over the same facts at the same moment always gives the same answer.
 */
export interface Trace { kind: "all" | "any" | "not" | "compare" | "collection" | "count"; result: boolean; text: string; children?: Trace[] }
export interface EvalOptions { schema: ObjectNode; nowMs: number }

const DAY = 86_400_000, HOUR = 3_600_000;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const brief = (v: unknown): string => v === null || v === undefined ? "(missing)" : Array.isArray(v) ? `[${v.length} items]` : typeof v === "string" ? JSON.stringify(v.length > 40 ? v.slice(0, 40) + "…" : v) : String(v);
const toMs = (v: unknown): number => typeof v === "string" ? Date.parse(v) : Number.NaN;

function operandValue(o: Operand | undefined, scope: unknown, nowMs: number): unknown {
  if (o === undefined) return undefined;
  if (isObj(o)) {
    if ("fact" in o) return resolveValue(scope, (o as { fact: string }).fact);
    if ("now" in o) { const n = (o as { now: { days?: number; hours?: number } }).now; return new Date(nowMs + (n.days ?? 0) * DAY + (n.hours ?? 0) * HOUR).toISOString(); }
  }
  return o;
}

export function compare(t: FactNode["t"] | undefined, op: string, left: unknown, right: unknown): boolean {
  const lNull = left === null || left === undefined;
  if (op === "is_empty") return lNull || left === "" || (Array.isArray(left) && left.length === 0);
  if (op === "not_empty") return !(lNull || left === "" || (Array.isArray(left) && left.length === 0));
  const rNull = right === null || right === undefined;
  if (op === "ne") return lNull || rNull ? !(lNull && rNull) : !compare(t, "eq", left, right);
  if (op === "not_in") return lNull ? true : !compare(t, "in", left, right);
  if (lNull || rNull) return false;
  if (op === "in") return Array.isArray(right) && right.some((r) => compare(t, "eq", left, r));
  if (t === "date") {
    const a = toMs(left), b = toMs(right);
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return op === "eq" ? a === b : op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : op === "lte" ? a <= b : false;
  }
  if (t === "number") {
    if (typeof left !== "number" || typeof right !== "number") return false;
    return op === "eq" ? left === right : op === "gt" ? left > right : op === "gte" ? left >= right : op === "lt" ? left < right : op === "lte" ? left <= right : false;
  }
  if (t === "string" || t === "enum") {
    if (typeof left !== "string" || typeof right !== "string") return false;
    return op === "eq" ? left === right : op === "contains" ? left.includes(right) : op === "starts_with" ? left.startsWith(right) : op === "ends_with" ? left.endsWith(right) : false;
  }
  if (t === "boolean") return op === "eq" ? left === right : false;
  return false;
}

const countCompare = (op: string, n: number, v: number) => op === "eq" ? n === v : op === "ne" ? n !== v : op === "gt" ? n > v : op === "gte" ? n >= v : op === "lt" ? n < v : n <= v;

/** `scope` is the facts object, or one array item inside a collection condition. `schema` is the matching schema node. */
function run(c: Condition, scope: unknown, schema: ObjectNode, o: EvalOptions): Trace {
  if ("all" in c) { const kids: Trace[] = []; let ok = true; for (const k of c.all) { const t = run(k, scope, schema, o); kids.push(t); if (!t.result) { ok = false; break; } } return { kind: "all", result: ok, text: "all of", children: kids }; }
  if ("any" in c) { const kids: Trace[] = []; let ok = false; for (const k of c.any) { const t = run(k, scope, schema, o); kids.push(t); if (t.result) { ok = true; break; } } return { kind: "any", result: ok, text: "any of", children: kids }; }
  if ("not" in c) { const t = run(c.not, scope, schema, o); return { kind: "not", result: !t.result, text: "not", children: [t] }; }
  if ("collection" in c) {
    const arrSchema = resolveSchema(schema, c.collection); const items = resolveValue(scope, c.collection);
    const list = Array.isArray(items) ? items : [];
    const itemSchema = arrSchema && arrSchema.t === "array" ? arrSchema.of : null;
    if (!itemSchema) return { kind: "collection", result: false, text: `${c.quantifier} of ${c.collection} (unknown list)` };
    let hits = 0, firstTrace: Trace | undefined;
    for (const it of list) { const t = run(c.where, it, itemSchema, o); firstTrace ??= t; if (t.result) hits++; }
    const result = c.quantifier === "any" ? hits > 0 : c.quantifier === "none" ? hits === 0 : list.length > 0 && hits === list.length;
    return { kind: "collection", result, text: `${c.quantifier} of ${c.collection}: ${hits} of ${list.length} match`, children: firstTrace ? [firstTrace] : undefined };
  }
  if ("count" in c) {
    const v = resolveValue(scope, c.count); const n = Array.isArray(v) ? v.length : 0;
    return { kind: "count", result: countCompare(c.op, n, c.value), text: `count of ${c.count} is ${n}, needs ${c.op} ${c.value}` };
  }
  const node = resolveSchema(schema, c.fact);
  const left = resolveValue(scope, c.fact), right = operandValue(c.value, scope, o.nowMs);
  const result = compare(node?.t, c.op, left, right);
  return { kind: "compare", result, text: `${c.fact} ${c.op}${c.value === undefined ? "" : " " + brief(right)} (is ${brief(left)})` };
}

export function evaluateCondition(c: Condition, facts: unknown, o: EvalOptions): { matched: boolean; trace: Trace } {
  const trace = run(c, facts, o.schema, o);
  return { matched: trace.result, trace };
}

export interface RuleRef { id: string; name: string; priority: number; versionNo: number; definition: RuleDefinition }
export interface RuleMatch { rule: RuleRef; trace: Trace }
/** Lower priority numbers run first; ties go by name, so the order never depends on how the rows came out of the database. */
export const byPriority = (a: RuleRef, b: RuleRef) => a.priority - b.priority || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** Which rules fire for one set of facts, in order. A matching rule with `stopOnMatch` ends the run, so later rules are reported as skipped. */
export function planRuleSet(rules: readonly RuleRef[], facts: unknown, o: EvalOptions): { matches: RuleMatch[]; skipped: { rule: RuleRef; reason: "stopped_by_earlier_rule" }[]; checked: { rule: RuleRef; matched: boolean; trace: Trace }[] } {
  const matches: RuleMatch[] = [], skipped: { rule: RuleRef; reason: "stopped_by_earlier_rule" }[] = [], checked: { rule: RuleRef; matched: boolean; trace: Trace }[] = [];
  let stopped = false;
  for (const rule of [...rules].sort(byPriority)) {
    if (stopped) { skipped.push({ rule, reason: "stopped_by_earlier_rule" }); continue; }
    const r = evaluateCondition(rule.definition.when, facts, o);
    checked.push({ rule, matched: r.matched, trace: r.trace });
    if (r.matched) { matches.push({ rule, trace: r.trace }); if (rule.definition.stopOnMatch) stopped = true; }
  }
  return { matches, skipped, checked };
}
