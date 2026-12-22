import { APPROVAL_KINDS, jsonDepth, KIND_ENTITIES, ruleDefinition, type Condition, type Operand, type RuleAction, type RuleDefinition, type RuleSetName } from "@exora/shared";
import { FACT_SCHEMAS, RULE_SET_ENTITY, resolveSchema, type FactNode, type ObjectNode } from "./facts";
import { strayBraces, templatePaths } from "./template";

/** Limits that keep a rule readable and its evaluation cheap. */
export const RULE_LIMITS = { maxNodes: 60, maxDepth: 6, maxInList: 50 } as const;
export interface RuleIssue { path: string; message: string }

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const OPS: Record<string, readonly string[]> = {
  number: ["eq", "ne", "gt", "gte", "lt", "lte", "in", "not_in", "is_empty", "not_empty"],
  string: ["eq", "ne", "in", "not_in", "contains", "starts_with", "ends_with", "is_empty", "not_empty"],
  enum: ["eq", "ne", "in", "not_in", "is_empty", "not_empty"],
  boolean: ["eq", "ne", "is_empty", "not_empty"],
  date: ["eq", "ne", "gt", "gte", "lt", "lte", "is_empty", "not_empty"],
  array: ["is_empty", "not_empty"],
};
const known = (node: ObjectNode, path: string): string => {
  const parts = path.split("."); let cur: FactNode | null = node; const walked: string[] = [];
  for (const p of parts.slice(0, -1)) { cur = cur && cur.t === "object" && Object.hasOwn(cur.fields, p) ? cur.fields[p]! : null; walked.push(p); }
  const names = cur && cur.t === "object" ? Object.keys(cur.fields) : [];
  return names.length ? ` Known here: ${names.slice(0, 12).join(", ")}.` : "";
};
const sameFamily = (a: FactNode, b: FactNode) => a.t === b.t || ((a.t === "string" || a.t === "enum") && (b.t === "string" || b.t === "enum"));

function checkLiteral(node: FactNode, v: unknown, at: string, issues: RuleIssue[]) {
  if (node.t === "number") { if (typeof v !== "number") issues.push({ path: at, message: "Expected a number" }); }
  else if (node.t === "boolean") { if (typeof v !== "boolean") issues.push({ path: at, message: "Expected true or false" }); }
  else if (node.t === "date") { if (typeof v !== "string" || !ISO.test(v) || Number.isNaN(Date.parse(v))) issues.push({ path: at, message: "Expected a date such as 2027-03-01" }); }
  else if (node.t === "enum") { if (typeof v !== "string" || !node.values.includes(v)) issues.push({ path: at, message: `Expected one of: ${node.values.join(", ")}` }); }
  else if (node.t === "string") { if (typeof v !== "string") issues.push({ path: at, message: "Expected text" }); }
}

function checkLeaf(c: Extract<Condition, { fact: string }>, scope: ObjectNode, at: string, issues: RuleIssue[]) {
  const node = resolveSchema(scope, c.fact);
  if (!node) { issues.push({ path: `${at}.fact`, message: `Unknown fact "${c.fact}".${known(scope, c.fact)}` }); return; }
  if (node.t === "object") { issues.push({ path: `${at}.fact`, message: `"${c.fact}" is a group of facts; name one inside it` }); return; }
  if (!OPS[node.t]!.includes(c.op)) { issues.push({ path: `${at}.op`, message: `"${c.op}" cannot be used on ${({ enum: "a choice", array: "a list (use a collection or count condition)", string: "text", boolean: "a yes/no" } as Record<string, string>)[node.t] ?? node.t} facts` }); return; }
  if (c.op === "is_empty" || c.op === "not_empty") { if (c.value !== undefined) issues.push({ path: `${at}.value`, message: `"${c.op}" takes no value` }); return; }
  if (c.value === undefined) { issues.push({ path: `${at}.value`, message: `"${c.op}" needs a value` }); return; }
  const v = c.value as Operand;
  if (c.op === "in" || c.op === "not_in") {
    if (!Array.isArray(v)) { issues.push({ path: `${at}.value`, message: `"${c.op}" needs a list of values` }); return; }
    if (v.length > RULE_LIMITS.maxInList) issues.push({ path: `${at}.value`, message: `At most ${RULE_LIMITS.maxInList} values` });
    v.forEach((x, i) => checkLiteral(node, x, `${at}.value[${i}]`, issues)); return;
  }
  if (Array.isArray(v)) { issues.push({ path: `${at}.value`, message: `"${c.op}" takes one value, not a list` }); return; }
  if (isObj(v)) {
    if ("fact" in v) { const other = resolveSchema(scope, v.fact as string); if (!other) issues.push({ path: `${at}.value.fact`, message: `Unknown fact "${String(v.fact)}"` }); else if (other.t === "object" || other.t === "array" || !sameFamily(node, other)) issues.push({ path: `${at}.value.fact`, message: `"${String(v.fact)}" is not the same kind of fact as "${c.fact}"` }); }
    else if ("now" in v && node.t !== "date") issues.push({ path: `${at}.value`, message: "A moment relative to now can only be compared with a date" });
    return;
  }
  checkLiteral(node, v, `${at}.value`, issues);
}

function checkCondition(c: Condition, scope: ObjectNode, at: string, depth: number, st: { nodes: number }, issues: RuleIssue[]) {
  if (++st.nodes === RULE_LIMITS.maxNodes + 1) issues.push({ path: at, message: `A rule may have at most ${RULE_LIMITS.maxNodes} conditions` });
  if (st.nodes > RULE_LIMITS.maxNodes) return;
  if (depth > RULE_LIMITS.maxDepth) { issues.push({ path: at, message: `Conditions may be nested at most ${RULE_LIMITS.maxDepth} deep` }); return; }
  if ("all" in c) c.all.forEach((k, i) => checkCondition(k, scope, `${at}.all[${i}]`, depth + 1, st, issues));
  else if ("any" in c) c.any.forEach((k, i) => checkCondition(k, scope, `${at}.any[${i}]`, depth + 1, st, issues));
  else if ("not" in c) checkCondition(c.not, scope, `${at}.not`, depth + 1, st, issues);
  else if ("collection" in c) {
    const node = resolveSchema(scope, c.collection);
    if (!node) issues.push({ path: `${at}.collection`, message: `Unknown fact "${c.collection}".${known(scope, c.collection)}` });
    else if (node.t !== "array") issues.push({ path: `${at}.collection`, message: `"${c.collection}" is not a list` });
    else checkCondition(c.where, node.of, `${at}.where`, depth + 1, st, issues);
  } else if ("count" in c) {
    const node = resolveSchema(scope, c.count);
    if (!node) issues.push({ path: `${at}.count`, message: `Unknown fact "${c.count}".${known(scope, c.count)}` });
    else if (node.t !== "array") issues.push({ path: `${at}.count`, message: `"${c.count}" is not a list` });
  } else checkLeaf(c, scope, at, issues);
}

function checkTemplate(t: string, root: ObjectNode, at: string, issues: RuleIssue[]) {
  if (strayBraces(t)) issues.push({ path: at, message: "A placeholder must look like {{order.code}}" });
  for (const p of templatePaths(t)) {
    const n = resolveSchema(root, p);
    if (!n) issues.push({ path: at, message: `Unknown fact "${p}" in the text` });
    else if (n.t === "object" || n.t === "array") issues.push({ path: at, message: `"${p}" is not a single value` });
  }
}

function checkAction(a: RuleAction, i: number, ruleSet: RuleSetName, root: ObjectNode, issues: RuleIssue[]) {
  const at = `then[${i}]`;
  if (a.type === "raise_event") checkTemplate(a.message, root, `${at}.message`, issues);
  else if (a.type === "request_approval") {
    checkTemplate(a.action, root, `${at}.action`, issues); checkTemplate(a.title, root, `${at}.title`, issues);
    const entity = a.entity === "order" ? "order" : RULE_SET_ENTITY[ruleSet].entityType;
    if (!(KIND_ENTITIES[a.kind] as readonly string[]).includes(entity)) issues.push({ path: `${at}.entity`, message: `A "${a.kind}" approval is about ${KIND_ENTITIES[a.kind].join(" or ")}, not ${entity}` });
  } else if (a.type === "create_invoice_draft") {
    checkTemplate(a.label, root, `${at}.label`, issues);
    if ("fromFact" in a.amount) { const n = resolveSchema(root, a.amount.fromFact); if (!n) issues.push({ path: `${at}.amount.fromFact`, message: `Unknown fact "${a.amount.fromFact}"` }); else if (n.t !== "number") issues.push({ path: `${at}.amount.fromFact`, message: "The amount must come from a number fact" }); }
  }
}

/**
 * The check every rule passes before it can be switched on (and that the editor runs while typing). Shape first (strict zod: unknown keys are
 * errors), then meaning against this rule set's facts: every fact exists, every operator suits its kind, every value has the right type,
 * every action is one the rule set can carry out. Nothing here runs the rule.
 */
export function validateDefinition(input: unknown, ruleSet: RuleSetName): { ok: boolean; issues: RuleIssue[]; definition?: RuleDefinition } {
  if (jsonDepth(input) > 40) return { ok: false, issues: [{ path: "", message: "The rule is nested too deeply" }] };
  const parsed = ruleDefinition.safeParse(input);
  if (!parsed.success) {
    const seen = new Set<string>(); const issues: RuleIssue[] = [];
    for (const i of parsed.error.issues) { const path = i.path.map((p) => typeof p === "number" ? `[${p}]` : `.${String(p)}`).join("").replace(/^\./, ""); const key = path + i.message; if (!seen.has(key) && issues.length < 25) { seen.add(key); issues.push({ path, message: i.message }); } }
    return { ok: false, issues };
  }
  const def = parsed.data, root = FACT_SCHEMAS[ruleSet], issues: RuleIssue[] = [];
  checkCondition(def.when, root, "when", 1, { nodes: 0 }, issues);
  def.then.forEach((a, i) => checkAction(a, i, ruleSet, root, issues));
  if (def.then.filter((a) => a.type === "create_invoice_draft").length > 1) issues.push({ path: "then", message: "A rule may create at most one invoice draft" });
  return issues.length ? { ok: false, issues } : { ok: true, issues: [], definition: def };
}
void APPROVAL_KINDS;
