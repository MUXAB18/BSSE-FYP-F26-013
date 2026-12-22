import type { Condition, RuleAction, RuleDefinition } from "@exora/shared";

/**
 * Finds rules that would act on the same record in the same way and so could do it twice or disagree. Two active rules of one set
 * conflict when they share an outcome, could both match one record, and nothing orders them (same priority, or the earlier one does not stop the run).
 * "Could both match" is decided conservatively: only a clear contradiction between top-level AND conditions proves two rules disjoint.
 */
export interface RuleLite { id: string; name: string; priority: number; definition: RuleDefinition }
export interface Conflict { ruleId: string; name: string; reason: string }

export const outcomeKey = (a: RuleAction): string =>
  a.type === "create_invoice_draft" ? "invoice_generation" : a.type === "request_approval" ? (a.kind === "invoice_generation" ? "invoice_generation" : `approval:${a.kind}:${a.entity}`) : `event:${a.topic}`;

interface Range { eq?: unknown[]; ne: unknown[]; lo?: number; loInc?: boolean; hi?: number; hiInc?: boolean }
function collect(c: Condition, into: Map<string, Range>) {
  if ("all" in c) { c.all.forEach((k) => collect(k, into)); return; }
  if (!("fact" in c) || c.value === undefined || typeof c.value === "object" && !Array.isArray(c.value)) return;
  const r = into.get(c.fact) ?? { ne: [] }; into.set(c.fact, r);
  const v = c.value;
  if (c.op === "eq" && !Array.isArray(v)) r.eq = r.eq ? r.eq.filter((x) => x === v) : [v];
  else if (c.op === "in" && Array.isArray(v)) r.eq = r.eq ? r.eq.filter((x) => v.includes(x as never)) : [...v];
  else if (c.op === "ne" && !Array.isArray(v)) r.ne.push(v);
  else if (typeof v === "number") {
    if (c.op === "gt" || c.op === "gte") { if (r.lo === undefined || v > r.lo || (v === r.lo && c.op === "gt")) { r.lo = v; r.loInc = c.op === "gte"; } }
    if (c.op === "lt" || c.op === "lte") { if (r.hi === undefined || v < r.hi || (v === r.hi && c.op === "lt")) { r.hi = v; r.hiInc = c.op === "lte"; } }
  }
}
const impossible = (r: Range): boolean => {
  if (r.eq) { const ok = r.eq.filter((x) => !r.ne.includes(x) && (typeof x !== "number" || ((r.lo === undefined || x > r.lo || (x === r.lo && !!r.loInc)) && (r.hi === undefined || x < r.hi || (x === r.hi && !!r.hiInc))))); return ok.length === 0; }
  if (r.lo !== undefined && r.hi !== undefined) return r.lo > r.hi || (r.lo === r.hi && !(r.loInc && r.hiInc));
  return false;
};
/** True only when the two conditions can never both hold for one record. */
export function provablyDisjoint(a: Condition, b: Condition): boolean {
  const m = new Map<string, Range>(); const A = new Map<string, Range>(), B = new Map<string, Range>();
  collect(a, A); collect(b, B);
  for (const k of new Set([...A.keys(), ...B.keys()])) {
    const x = A.get(k), y = B.get(k); if (!x || !y) continue;
    const merged: Range = { ne: [...x.ne, ...y.ne], eq: x.eq && y.eq ? x.eq.filter((v) => y.eq!.includes(v)) : (x.eq ?? y.eq)?.slice(),
      lo: x.lo === undefined ? y.lo : y.lo === undefined ? x.lo : Math.max(x.lo, y.lo), loInc: undefined, hi: x.hi === undefined ? y.hi : y.hi === undefined ? x.hi : Math.min(x.hi, y.hi), hiInc: undefined };
    merged.loInc = merged.lo === x.lo && merged.lo === y.lo ? !!x.loInc && !!y.loInc : merged.lo === x.lo ? x.loInc : y.loInc;
    merged.hiInc = merged.hi === x.hi && merged.hi === y.hi ? !!x.hiInc && !!y.hiInc : merged.hi === x.hi ? x.hiInc : y.hiInc;
    if (impossible(merged)) return true;
  }
  void m; return false;
}

export function findConflicts(candidate: RuleLite, active: readonly RuleLite[]): Conflict[] {
  const out: Conflict[] = [];
  const mine = new Set(candidate.definition.then.map(outcomeKey));
  for (const other of active) {
    if (other.id === candidate.id) continue;
    const shared = other.definition.then.map(outcomeKey).filter((k) => mine.has(k));
    if (!shared.length) continue;
    if (provablyDisjoint(candidate.definition.when, other.definition.when)) continue;
    const first = candidate.priority < other.priority ? candidate : other.priority < candidate.priority ? other : null;
    if (first && first.definition.stopOnMatch) continue;           // the earlier rule ends the run when it matches, so the later never doubles it
    out.push({ ruleId: other.id, name: other.name, reason: first ? `both can match the same record and both produce "${shared[0]}"; the earlier rule does not stop the run (turn on "stop after match" or make their conditions exclusive)` : `same priority and both produce "${shared[0]}" for records both can match` });
  }
  return out;
}
