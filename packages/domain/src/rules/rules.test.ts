import { describe, expect, it } from "vitest";
import type { Condition, RuleDefinition } from "@exora/shared";
import { FACT_SCHEMAS, evaluateCondition, findConflicts, planRuleSet, provablyDisjoint, renderTemplate, validateDefinition, type RuleRef } from "./index";

const NOW = Date.parse("2027-03-10T12:00:00Z");
const facts = {
  now: "2027-03-10T12:00:00.000Z",
  stage: { id: "s1", code: "stitching", name: "Hand stitching", status: "in_progress", qtyIn: 500, qtyDone: 120, qtyRejected: 4, qtyRework: 0, startedAt: "2027-03-01T08:00:00.000Z", completedAt: null, daysSinceStart: 9, hasVendor: true },
  lot: { id: "l1", lotNo: 2, quantity: 500, status: "in_progress" },
  order: { id: "o1", code: "EX-2027-0031", status: "in_production", shipped: false, promisedShipDate: "2027-03-08", requestedShipDate: null, daysToShip: -2, totalAmountMinor: 4_700_000, currency: "EUR" },
  customer: { id: "c1", name: "Nordball", invoiceMode: "auto_draft", reportMode: "approve_first" },
};
const ev = (c: Condition, f: unknown = facts) => evaluateCondition(c, f, { schema: FACT_SCHEMAS.production_stage, nowMs: NOW }).matched;
const orderEv = (c: Condition, f: unknown) => evaluateCondition(c, f, { schema: FACT_SCHEMAS.order, nowMs: NOW }).matched;
const def = (when: Condition, then: RuleDefinition["then"] = [{ type: "raise_event", topic: "delivery.risk_detected", severity: "high", message: "{{order.code}} is late" }], extra = {}) => ({ when, then, ...extra });

const THEN = def({ fact: "stage.qtyDone", op: "gt", value: 1 }).then;

describe("comparisons", () => {
  it("equality and inequality over text, choices, numbers and booleans", () => {
    expect(ev({ fact: "stage.status", op: "eq", value: "in_progress" })).toBe(true);
    expect(ev({ fact: "stage.status", op: "ne", value: "done" })).toBe(true);
    expect(ev({ fact: "order.shipped", op: "eq", value: false })).toBe(true);
    expect(ev({ fact: "stage.qtyDone", op: "eq", value: 120 })).toBe(true);
    expect(ev({ fact: "stage.code", op: "eq", value: "Stitching" })).toBe(false);          // case matters
  });
  it("greater and less than, inclusive and exclusive, with numbers", () => {
    expect(ev({ fact: "stage.qtyDone", op: "gt", value: 119 })).toBe(true);
    expect(ev({ fact: "stage.qtyDone", op: "gt", value: 120 })).toBe(false);
    expect(ev({ fact: "stage.qtyDone", op: "gte", value: 120 })).toBe(true);
    expect(ev({ fact: "order.daysToShip", op: "lt", value: 0 })).toBe(true);
    expect(ev({ fact: "stage.qtyRejected", op: "lte", value: 4 })).toBe(true);
  });
  it("compares one fact with another", () => {
    expect(ev({ fact: "stage.qtyDone", op: "lt", value: { fact: "stage.qtyIn" } })).toBe(true);
    expect(ev({ fact: "stage.qtyRejected", op: "gt", value: { fact: "stage.qtyDone" } })).toBe(false);
  });
  it("compares dates, including relative to now", () => {
    expect(ev({ fact: "order.promisedShipDate", op: "lt", value: { now: {} } })).toBe(true);
    expect(ev({ fact: "stage.startedAt", op: "lt", value: { now: { days: -7 } } })).toBe(true);
    expect(ev({ fact: "stage.startedAt", op: "lt", value: { now: { days: -10 } } })).toBe(false);
    expect(ev({ fact: "stage.startedAt", op: "gte", value: "2027-03-01" })).toBe(true);
    expect(ev({ fact: "stage.startedAt", op: "gt", value: { now: { hours: -1 } } })).toBe(false);
  });
  it("string comparisons", () => {
    expect(ev({ fact: "order.code", op: "starts_with", value: "EX-2027" })).toBe(true);
    expect(ev({ fact: "order.code", op: "ends_with", value: "0031" })).toBe(true);
    expect(ev({ fact: "customer.name", op: "contains", value: "ball" })).toBe(true);
    expect(ev({ fact: "customer.name", op: "contains", value: "BALL" })).toBe(false);
  });
  it("membership", () => {
    expect(ev({ fact: "order.status", op: "in", value: ["confirmed", "in_production"] })).toBe(true);
    expect(ev({ fact: "order.status", op: "not_in", value: ["shipped", "closed"] })).toBe(true);
  });
  it("empty-value checks treat missing, null and empty text and lists as empty", () => {
    expect(ev({ fact: "stage.completedAt", op: "is_empty" })).toBe(true);
    expect(ev({ fact: "stage.startedAt", op: "not_empty" })).toBe(true);
    expect(ev({ fact: "order.requestedShipDate", op: "is_empty" })).toBe(true);
    expect(ev({ fact: "stage.nonsense", op: "is_empty" })).toBe(true);
    expect(orderEv({ fact: "invoices", op: "is_empty" }, { invoices: [] })).toBe(true);
    expect(orderEv({ fact: "invoices", op: "not_empty" }, { invoices: [{}] })).toBe(true);
  });
  it("a missing fact satisfies only 'is empty' and 'not equal'", () => {
    const f = { ...facts, order: { ...facts.order, daysToShip: null } };
    expect(ev({ fact: "order.daysToShip", op: "lt", value: 0 }, f)).toBe(false);
    expect(ev({ fact: "order.daysToShip", op: "gte", value: 0 }, f)).toBe(false);
    expect(ev({ fact: "order.daysToShip", op: "ne", value: 5 }, f)).toBe(true);
    expect(ev({ fact: "order.daysToShip", op: "not_in", value: [1, 2] }, f)).toBe(true);
    expect(ev({ fact: "order.daysToShip", op: "in", value: [1, 2] }, f)).toBe(false);
  });
});

describe("nested conditions and collections", () => {
  it("AND, OR and NOT nest to any allowed depth", () => {
    const overdue: Condition = { all: [{ fact: "stage.status", op: "ne", value: "done" }, { fact: "order.shipped", op: "eq", value: false }, { fact: "order.daysToShip", op: "lt", value: 0 }] };
    expect(ev(overdue)).toBe(true);
    expect(ev({ all: [overdue, { any: [{ fact: "customer.invoiceMode", op: "eq", value: "approve_first" }, { not: { fact: "stage.hasVendor", op: "eq", value: false } }] }] })).toBe(true);
    expect(ev({ all: [overdue, { any: [{ fact: "customer.invoiceMode", op: "eq", value: "approve_first" }, { fact: "stage.hasVendor", op: "eq", value: false }] }] })).toBe(false);
    expect(ev({ not: { all: [{ fact: "order.shipped", op: "eq", value: false }, { fact: "stage.status", op: "eq", value: "done" }] } })).toBe(true);
  });
  it("short-circuits: a later broken comparison is not reached", () => {
    const t = evaluateCondition({ any: [{ fact: "order.shipped", op: "eq", value: false }, { fact: "x.y", op: "eq", value: 1 }] }, facts, { schema: FACT_SCHEMAS.production_stage, nowMs: NOW }).trace;
    expect(t.children).toHaveLength(1);
  });
  const orderFacts = { stages: [{ code: "cut", status: "done", qtyDone: 10 }, { code: "stitch", status: "in_progress", qtyDone: 3 }], invoices: [{ amountMinor: 100, status: "paid" }, { amountMinor: 200, status: "overdue" }] };
  it("any, all and none over a list, and a count of it", () => {
    expect(orderEv({ collection: "stages", quantifier: "any", where: { fact: "status", op: "eq", value: "in_progress" } }, orderFacts)).toBe(true);
    expect(orderEv({ collection: "stages", quantifier: "all", where: { fact: "status", op: "eq", value: "done" } }, orderFacts)).toBe(false);
    expect(orderEv({ collection: "stages", quantifier: "none", where: { fact: "qtyDone", op: "gt", value: 100 } }, orderFacts)).toBe(true);
    expect(orderEv({ collection: "invoices", quantifier: "any", where: { all: [{ fact: "status", op: "eq", value: "overdue" }, { fact: "amountMinor", op: "gte", value: 200 }] } }, orderFacts)).toBe(true);
    expect(orderEv({ count: "stages", op: "eq", value: 2 }, orderFacts)).toBe(true);
    expect(orderEv({ count: "invoices", op: "gt", value: 2 }, orderFacts)).toBe(false);
  });
  it("'all' over an empty list is false, so an order with no stages never counts as 'all stages done'", () => {
    expect(orderEv({ collection: "stages", quantifier: "all", where: { fact: "status", op: "eq", value: "done" } }, { stages: [] })).toBe(false);
    expect(orderEv({ collection: "stages", quantifier: "none", where: { fact: "status", op: "eq", value: "done" } }, { stages: [] })).toBe(true);
  });
});

describe("validation before activation", () => {
  const ok = (d: unknown, set: "production_stage" | "order" = "production_stage") => validateDefinition(d, set);
  const msgs = (d: unknown, set: "production_stage" | "order" = "production_stage") => ok(d, set).issues.map((i) => `${i.path}: ${i.message}`).join(" | ");

  it("accepts the delivery-risk example", () => {
    const r = ok(def({ all: [{ fact: "stage.status", op: "ne", value: "done" }, { fact: "order.daysToShip", op: "lt", value: 0 }, { fact: "order.shipped", op: "eq", value: false }] }));
    expect(r.issues).toEqual([]); expect(r.ok).toBe(true);
  });
  it("rejects unknown facts and says what is known", () => {
    expect(msgs(def({ fact: "stage.colour", op: "eq", value: "red" }))).toMatch(/Unknown fact "stage.colour".*Known here:.*status/);
    expect(msgs(def({ fact: "supplier.name", op: "eq", value: "x" }))).toMatch(/Unknown fact/);
  });
  it("rejects an operator that does not suit the fact's kind", () => {
    expect(msgs(def({ fact: "stage.status", op: "gt", value: "done" }))).toMatch(/cannot be used on a choice/);
    expect(msgs(def({ fact: "order.code", op: "gt", value: "A" }))).toMatch(/cannot be used on text/);
    expect(msgs(def({ fact: "order.shipped", op: "gte", value: true }))).toMatch(/cannot be used/);
    expect(msgs(def({ fact: "order", op: "eq", value: "x" }))).toMatch(/group of facts/);
  });
  it("rejects values of the wrong type or outside the choices", () => {
    expect(msgs(def({ fact: "stage.qtyDone", op: "gt", value: "ten" }))).toMatch(/Expected a number/);
    expect(msgs(def({ fact: "stage.status", op: "eq", value: "finished" }))).toMatch(/Expected one of: pending, in_progress, done, skipped/);
    expect(msgs(def({ fact: "order.promisedShipDate", op: "lt", value: "next week" }))).toMatch(/Expected a date/);
    expect(msgs(def({ fact: "order.promisedShipDate", op: "lt", value: "2027-13-45" }))).toMatch(/Expected a date/);
    expect(msgs(def({ fact: "order.shipped", op: "eq", value: "no" }))).toMatch(/true or false/);
    expect(msgs(def({ fact: "stage.qtyDone", op: "lt", value: { fact: "order.code" } }))).toMatch(/not the same kind/);
    expect(msgs(def({ fact: "stage.qtyDone", op: "lt", value: { now: {} } }))).toMatch(/only be compared with a date/);
  });
  it("rejects a missing value, a value where none is allowed, and list misuse", () => {
    expect(msgs(def({ fact: "stage.qtyDone", op: "gt" }))).toMatch(/needs a value/);
    expect(msgs(def({ fact: "stage.completedAt", op: "is_empty", value: 1 }))).toMatch(/takes no value/);
    expect(msgs(def({ fact: "order.status", op: "in", value: "shipped" }))).toMatch(/needs a list/);
    expect(msgs(def({ fact: "order.status", op: "eq", value: ["a", "b"] }))).toMatch(/one value/);
    expect(msgs(def({ fact: "order.status", op: "in", value: ["shipped", "lost"] }))).toMatch(/Expected one of/);
  });
  it("rejects lists used as plain facts and plain facts used as lists", () => {
    expect(msgs(def({ fact: "stages", op: "eq", value: 1 }), "order")).toMatch(/cannot be used on a list/);
    expect(msgs(def({ collection: "order.code", quantifier: "any", where: { fact: "x", op: "eq", value: 1 } }), "order")).toMatch(/not a list/);
    expect(msgs(def({ count: "order.code", op: "gt", value: 1 }), "order")).toMatch(/not a list/);
    expect(msgs(def({ collection: "stages", quantifier: "any", where: { fact: "order.code", op: "eq", value: "x" } }), "order")).toMatch(/Unknown fact "order.code"/);   // inside a list, only the item's own facts
  });
  it("is strict about shape: unknown keys, wrong keys, empty groups, no actions", () => {
    expect(ok({ when: { fact: "stage.status", op: "eq", value: "done", extra: 1 }, then: THEN }).ok).toBe(false);
    expect(ok({ when: { all: [] }, then: THEN }).ok).toBe(false);
    expect(ok({ when: { fact: "stage.status", op: "eq", value: "done" }, then: [] }).ok).toBe(false);
    expect(ok({ when: { fact: "stage.status", op: "eq", value: "done" }, then: THEN, run: "process.exit(1)" }).ok).toBe(false);
    expect(ok("order.shipped == false").ok).toBe(false);
    expect(ok(null).ok).toBe(false);
  });
  it("treats code-looking text as plain text and never runs it", () => {
    for (const evil of ["process.exit(1)", "constructor.constructor('return 1')()", "${1+1}", "__proto__", "'); DROP TABLE orders; --", "new Function('x')"]) {
      expect(msgs(def({ fact: evil, op: "eq", value: 1 }))).toMatch(/fact|Known|path|dotted/i);
      const r = validateDefinition(def({ fact: "order.code", op: "eq", value: evil }), "production_stage");
      expect(r.ok).toBe(true);                                                           // as a value it is just a string...
      expect(ev({ fact: "order.code", op: "eq", value: evil })).toBe(false);             // ...which equals nothing
    }
    expect(Object.hasOwn(globalThis, "pwned")).toBe(false);
  });
  it("cannot walk into inherited properties", () => {
    expect(msgs(def({ fact: "stage.constructor", op: "is_empty" }))).toMatch(/Unknown fact/);
    expect(msgs(def({ fact: "__proto__.polluted", op: "is_empty" }))).toMatch(/Unknown fact/);
    expect(ev({ fact: "stage.constructor", op: "is_empty" })).toBe(true);                // at run time it is simply missing
  });
  it("limits size and nesting", () => {
    let deep: Condition = { fact: "stage.qtyDone", op: "gt", value: 1 };
    for (let i = 0; i < 7; i++) deep = { not: deep };
    expect(msgs(def(deep))).toMatch(/nested at most 6/);
    const wide: Condition = { all: Array.from({ length: 20 }, () => ({ any: Array.from({ length: 4 }, () => ({ fact: "stage.qtyDone", op: "gt" as const, value: 1 })) })) };
    expect(msgs(def(wide))).toMatch(/at most 60 conditions/);
    let bomb: unknown = { fact: "stage.qtyDone", op: "gt", value: 1 };
    for (let i = 0; i < 5000; i++) bomb = { not: bomb };
    expect(validateDefinition(def(bomb as Condition), "production_stage").ok).toBe(false);   // refused before anything recurses into it
  });
  it("checks action text, approval kinds against the record, and amount sources", () => {
    expect(msgs(def({ fact: "stage.qtyDone", op: "gt", value: 1 }, [{ type: "raise_event", topic: "delivery.risk_detected", severity: "low", message: "{{order.nope}} late" }]))).toMatch(/Unknown fact "order.nope"/);
    expect(msgs(def({ fact: "stage.qtyDone", op: "gt", value: 1 }, [{ type: "raise_event", topic: "delivery.risk_detected", severity: "low", message: "{{order.code}" }]))).toMatch(/placeholder must look like/);
    expect(msgs(def({ fact: "stage.qtyDone", op: "gt", value: 1 }, [{ type: "request_approval", kind: "invoice_generation", entity: "self", action: "Invoice", title: "Invoice", expiresInHours: 24, onExpiry: "expire" }]))).toMatch(/about order or invoice, not lot_stage/);
    expect(ok(def({ fact: "stage.qtyDone", op: "gt", value: 1 }, [{ type: "request_approval", kind: "invoice_generation", entity: "order", action: "Invoice {{order.code}}", title: "Invoice", expiresInHours: 24, onExpiry: "expire" }])).ok).toBe(true);
    expect(msgs(def({ fact: "order.status", op: "eq", value: "shipped" }, [{ type: "create_invoice_draft", label: "Final", amount: { fromFact: "order.code", percent: 50 }, beforeShipment: false }]), "order")).toMatch(/must come from a number fact/);
    expect(msgs(def({ fact: "order.status", op: "eq", value: "shipped" }, [{ type: "create_invoice_draft", label: "A", amount: { fixedMinor: 5 }, beforeShipment: false }, { type: "create_invoice_draft", label: "B", amount: { fixedMinor: 5 }, beforeShipment: false }]), "order")).toMatch(/at most one invoice draft/);
  });
  it("accepts the invoice example", () => {
    const r = ok(def({ all: [{ fact: "evidence.verifiedCount", op: "gte", value: 1 }, { fact: "order.uninvoicedMinor", op: "gt", value: 0 }, { fact: "customer.invoiceMode", op: "eq", value: "auto_draft" }] },
      [{ type: "create_invoice_draft", label: "Milestone for {{order.code}}", amount: { fromFact: "order.uninvoicedMinor", percent: 30 }, beforeShipment: true }]), "order");
    expect(r.issues).toEqual([]);
  });
});

describe("rule order and conflicts", () => {
  const mk = (name: string, priority: number, when: Condition, extra: Partial<RuleDefinition> = {}, then?: RuleDefinition["then"]): RuleRef => ({ id: name, name, priority, versionNo: 1, definition: validateDefinition(def(when, then, extra), "order").definition! });
  const inv = (kind: "auto_draft" | "approve_first"): Condition => ({ all: [{ fact: "evidence.verifiedCount", op: "gte", value: 1 }, { fact: "customer.invoiceMode", op: "eq", value: kind }] });
  const draft = [{ type: "create_invoice_draft" as const, label: "M", amount: { fixedMinor: 100 }, beforeShipment: false }];
  const ask = [{ type: "request_approval" as const, kind: "invoice_generation" as const, entity: "self" as const, action: "Invoice", title: "Invoice", expiresInHours: 24, onExpiry: "expire" as const }];

  it("runs lower priority numbers first, ties by name", () => {
    const f = { customer: { invoiceMode: "auto_draft" }, evidence: { verifiedCount: 1 } };
    const rules = [mk("b", 10, inv("auto_draft")), mk("a", 10, inv("auto_draft")), mk("z", 5, inv("auto_draft"))];
    expect(planRuleSet(rules, f, { schema: FACT_SCHEMAS.order, nowMs: NOW }).matches.map((m) => m.rule.name)).toEqual(["z", "a", "b"]);
  });
  it("stop-on-match skips the rest", () => {
    const f = { customer: { invoiceMode: "auto_draft" }, evidence: { verifiedCount: 1 } };
    const p = planRuleSet([mk("first", 1, inv("auto_draft"), { stopOnMatch: true }), mk("second", 2, inv("auto_draft"))], f, { schema: FACT_SCHEMAS.order, nowMs: NOW });
    expect(p.matches.map((m) => m.rule.name)).toEqual(["first"]); expect(p.skipped.map((s) => s.rule.name)).toEqual(["second"]);
  });
  it("the buyer-setting pair is exclusive, so draft-or-ask never both happen", () => {
    expect(provablyDisjoint(inv("auto_draft"), inv("approve_first"))).toBe(true);
    expect(findConflicts(mk("ask", 100, inv("approve_first"), {}, ask), [mk("draft", 100, inv("auto_draft"), {}, draft)])).toEqual([]);
  });
  it("two rules that can both match and both make an invoice conflict", () => {
    const c = findConflicts(mk("ask", 100, inv("approve_first"), {}, ask), [mk("draft", 100, { fact: "evidence.verifiedCount", op: "gte", value: 1 }, {}, draft)]);
    expect(c).toHaveLength(1); expect(c[0]!.reason).toMatch(/same priority/);
  });
  it("different priorities still conflict unless the earlier rule stops the run", () => {
    const wide: Condition = { fact: "evidence.verifiedCount", op: "gte", value: 1 };
    expect(findConflicts(mk("late", 200, wide, {}, ask), [mk("early", 100, wide, {}, draft)])[0]!.reason).toMatch(/does not stop the run/);
    expect(findConflicts(mk("late", 200, wide, {}, ask), [mk("early", 100, wide, { stopOnMatch: true }, draft)])).toEqual([]);
  });
  it("rules with different outcomes never conflict, and numeric ranges that cannot overlap are disjoint", () => {
    const risk = [{ type: "raise_event" as const, topic: "delivery.risk_detected" as const, severity: "low" as const, message: "m" }];
    expect(findConflicts(mk("r", 100, { fact: "evidence.verifiedCount", op: "gte", value: 1 }, {}, risk), [mk("draft", 100, { fact: "evidence.verifiedCount", op: "gte", value: 1 }, {}, draft)])).toEqual([]);
    expect(provablyDisjoint({ fact: "x", op: "gte", value: 10 }, { fact: "x", op: "lt", value: 10 })).toBe(true);
    expect(provablyDisjoint({ fact: "x", op: "gte", value: 10 }, { fact: "x", op: "lte", value: 10 })).toBe(false);
    expect(provablyDisjoint({ fact: "x", op: "eq", value: "a" }, { fact: "x", op: "ne", value: "a" })).toBe(true);
    expect(provablyDisjoint({ fact: "x", op: "in", value: ["a", "b"] }, { fact: "x", op: "eq", value: "c" })).toBe(true);
    expect(provablyDisjoint({ any: [{ fact: "x", op: "eq", value: "a" }] }, { fact: "x", op: "eq", value: "b" })).toBe(false);   // OR is never claimed disjoint
  });
});

describe("text placeholders", () => {
  it("fills facts in and shows a missing one as n/a, never code", () => {
    expect(renderTemplate("Order {{order.code}} is {{order.daysToShip}} days to ship, vendor {{stage.name}}", facts)).toBe("Order EX-2027-0031 is -2 days to ship, vendor Hand stitching");
    expect(renderTemplate("{{order.requestedShipDate}} / {{nothing.here}}", facts)).toBe("n/a / n/a");
    expect(renderTemplate("start {{stage.startedAt}}", facts)).toBe("start 2027-03-01");
  });
});
