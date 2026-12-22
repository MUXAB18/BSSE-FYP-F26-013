import { describe, expect, it } from "vitest";
import { compilePlan } from "../plan";
import { validateGraph } from "../validate";
import { applyConfig, coerceParam, describeTemplate, derivedRisks, LIBRARY_CATEGORIES, LIBRARY_TEMPLATES, libraryTemplate, RISK_KINDS, summarizeTemplate, unguardedSteps, type LibraryTemplate } from "./index";
import { registriesWithPorts } from "./harness";

const { defs } = await registriesWithPorts();
/** The settings a person must give, with values that work. */
export const filled = (t: LibraryTemplate) => Object.fromEntries(t.params.filter((p) => p.required).map((p) => [p.key, p.sample]));
const errors = (g: unknown) => validateGraph(g, defs, { mayUse: () => true }).issues.filter((i) => i.level === "error");
const ALL = LIBRARY_TEMPLATES.map((t) => [t.name, t] as const);

describe("the library", () => {
  it("has the 26 templates of the brief, in seven categories, under the names the brief gives", () => {
    const byCategory = (c: string) => LIBRARY_TEMPLATES.filter((t) => t.category === c).map((t) => t.name);
    expect(LIBRARY_TEMPLATES).toHaveLength(26);
    expect(byCategory("order_management")).toEqual(["New order processing", "Chat-to-order draft", "Missing information reminder", "Order change detection", "Buyer approval request"]);
    expect(byCategory("production")).toEqual(["Production stage completion", "Production delay alert", "Daily production summary", "Vendor deadline reminder", "Outstanding work escalation"]);
    expect(byCategory("evidence")).toEqual(["Evidence submission processing", "Evidence verification request", "Evidence rejection notification", "Buyer progress report"]);
    expect(byCategory("delivery")).toEqual(["Delivery risk detection", "Recalculation request", "Approved delivery update", "Shipment tracking notification"]);
    expect(byCategory("compliance")).toEqual(["Missing compliance document reminder", "Traceability history export request"]);
    expect(byCategory("finance")).toEqual(["Milestone invoice draft", "Overdue payment reminder", "Payment status reconciliation reminder"]);
    expect(byCategory("reporting")).toEqual(["Weekly exporter report", "Vendor performance report", "Buyer order report"]);
    expect(LIBRARY_CATEGORIES.map((c) => c.id)).toEqual(["order_management", "production", "evidence", "delivery", "compliance", "finance", "reporting"]);
  });
  it("has unique ids that start with library: and unique names", () => {
    expect(new Set(LIBRARY_TEMPLATES.map((t) => t.id)).size).toBe(26);
    expect(new Set(LIBRARY_TEMPLATES.map((t) => t.name)).size).toBe(26);
    expect(LIBRARY_TEMPLATES.every((t) => t.id.startsWith("library:"))).toBe(true);
    expect(libraryTemplate("library:new-order-processing")?.name).toBe("New order processing");
    expect(libraryTemplate("library:nope")).toBeUndefined();
  });
  it("lays every step out on the canvas, so an installed copy does not open as a pile", () => {
    for (const t of LIBRARY_TEMPLATES) expect(new Set(t.graph.nodes.map((n) => JSON.stringify(n.position))).size, t.id).toBeGreaterThan(1);
  });
});

describe.each(ALL)("%s", (_name, t) => {
  it("carries everything the brief asks of a template", () => {
    const d = describeTemplate(t, defs);
    expect(t.name.length).toBeGreaterThan(3);
    expect(t.description.length).toBeGreaterThan(40);
    expect(LIBRARY_CATEGORIES.map((c) => c.id)).toContain(t.category);
    expect(t.trigger.summary.length).toBeGreaterThan(5);
    expect(t.graph.nodes.some((n) => n.type.startsWith("trigger."))).toBe(true);
    expect(t.graph.nodes.find((n) => n.type.startsWith("trigger."))!.type).toBe(`trigger.${t.trigger.kind}`);
    expect(Array.isArray(t.params)).toBe(true);
    expect(d.install).toContain("workflows.write");
    expect(d.test).toContain("workflows.run");
    expect(d.publish).toContain("workflows.publish");
    expect(t.approvals.length, "approval requirements").toBeGreaterThan(0);
    expect(t.failureHandling.length, "failure handling").toBeGreaterThan(0);
    expect(Number.isInteger(t.version) && t.version >= 1).toBe(true);
    expect(t.documentation).toContain("## What it does");
    expect(t.documentation).toContain("## What it does not do");
    expect(summarizeTemplate(t).steps).toBe(t.graph.nodes.length);
  });

  it("validates with no errors and compiles once its settings are filled in", () => {
    const c = applyConfig(t, filled(t));
    expect(c.errors).toEqual([]);
    expect(c.missing).toEqual([]);
    expect(errors(c.graph), JSON.stringify(errors(c.graph))).toEqual([]);
    expect(compilePlan(c.graph, defs, { mayUse: () => true }).ok).toBe(true);
  });

  it("asks for exactly the settings it cannot guess, and cannot be published until they are given", () => {
    const required = t.params.filter((p) => p.required);
    for (const p of t.params) expect(p.required, `${p.key}: required means no default`).toBe(p.default === undefined);
    const bare = applyConfig(t, {});
    expect(bare.missing).toEqual(required.map((p) => p.key));
    expect(bare.errors).toEqual([]);
    if (required.length) expect(errors(bare.graph).length, "an unconfigured copy must not validate").toBeGreaterThan(0);
    else expect(errors(bare.graph)).toEqual([]);
  });

  it("has settings that land in real steps and change the graph", () => {
    for (const p of t.params) {
      const s = coerceParam(p, p.sample);
      expect(s.ok, `${p.key}: its sample must be acceptable`).toBe(true);
      if (p.default !== undefined) expect(coerceParam(p, p.default).ok, `${p.key}: its default must be acceptable`).toBe(true);
      const base = applyConfig(t, { ...filled(t), [p.key]: undefined }).graph, withIt = applyConfig(t, { ...filled(t), [p.key]: p.sample });
      expect(withIt.errors, p.key).toEqual([]);
      expect(withIt.applied, p.key).toContain(p.key);
      expect(JSON.stringify(withIt.graph) !== JSON.stringify(base) || JSON.stringify(p.sample) === JSON.stringify(p.default), `${p.key} must change something`).toBe(true);
      expect(errors(withIt.graph), `${p.key}: a sample must keep the graph valid`).toEqual([]);
    }
  });

  it("refuses a setting that is the wrong kind of value, and one it does not have", () => {
    const wrong: Record<string, unknown> = { text: 123, multiline: 123, url: "http://insecure.example.org/x", integer: "abc", number: "x", choice: "nonsense", multichoice: ["nonsense"], time: "25:99", weekday: 9, uuid: "not-an-id" };
    for (const p of t.params) {
      const r = applyConfig(t, { ...filled(t), [p.key]: wrong[p.type] });
      expect(r.errors.map((e) => e.key), p.key).toEqual([p.key]);
    }
    expect(applyConfig(t, { ...filled(t), nonsense: 1 }).errors).toEqual([{ key: "nonsense", message: "This template has no such setting" }]);
  });

  it("gives every question to a person all three answers, and every outside step an error path", () => {
    const g = applyConfig(t, filled(t)).graph;
    for (const n of g.nodes.filter((x) => x.type === "approval.human")) {
      const out = g.edges.filter((e) => e.from === n.id).map((e) => e.fromHandle).sort();
      expect(out, `${n.id} must handle approved, rejected and timeout`).toEqual(["approved", "rejected", "timeout"]);
    }
    for (const n of g.nodes.filter((x) => x.type.startsWith("sialtrace.") || x.type.startsWith("net."))) {
      expect(g.edges.some((e) => e.from === n.id && e.fromHandle === "on_error"), `${n.id} needs an on_error path`).toBe(true);
    }
  });

  it("never acts on the outside, on money or on records without a person's approval", () => {
    const g = applyConfig(t, filled(t)).graph;
    expect(unguardedSteps(g, defs)).toEqual([]);
    const declared = new Set(t.risks), derived = derivedRisks(g, defs);
    for (const r of derived) expect(declared.has(r), `declares ${r}`).toBe(true);
    for (const r of t.risks) expect(RISK_KINDS).toContain(r);
  });

  it("cannot be edited into sending or recording without an approval (the validator refuses it)", () => {
    const g = applyConfig(t, filled(t)).graph;
    const risky = g.nodes.filter((n) => n.type === "net.http_send" || n.type === "sialtrace.invoice.record_reminder" || n.type === "sialtrace.invoice.create_draft");
    if (!risky.length) return;
    // wire every "approved" answer straight to its question's own "rejected" target, which skips the approval for the step behind it
    const broken = { ...g, edges: g.edges.map((e) => (e.fromHandle === "approved" ? { ...e, fromHandle: "rejected" } : e)) };
    expect(unguardedSteps(broken, defs).length).toBeGreaterThan(0);
  });
});

describe("applying settings", () => {
  const invoice = libraryTemplate("library:milestone-invoice-draft")!;
  const label = (g: ReturnType<typeof applyConfig>["graph"]) => g.nodes.find((n) => n.id === "create")!.inputs!.label;

  it("does not change the template itself", () => {
    const before = JSON.stringify(invoice.graph);
    applyConfig(invoice, { label: "Advance", percent: 40, dueDays: 30 });
    expect(JSON.stringify(invoice.graph)).toBe(before);
  });
  it("writes numbers, text and scaled values where each setting says", () => {
    const g = applyConfig(invoice, { label: "Advance", percent: 40, dueDays: 30, waitHours: 12, assignee: "manager" }).graph;
    const by = (id: string) => g.nodes.find((n) => n.id === id)!;
    expect(label(g)).toBe('"Advance"');
    expect(by("create").inputs!.amountMinor).toBe("round(nodes.order.output.order.totalAmountMinor * 40 / 100, 0)");
    expect(by("create").inputs!.dueDate).toBe("substring(string(addDays(now(), 30)), 0, 10)");
    expect(by("confirm").config).toMatchObject({ assigneeRole: "manager", timeoutMs: 12 * 3_600_000 });
    expect(by("confirm").inputs!.title).toBe('"Create a " + "Advance" + " invoice draft for order " + trigger.code + "?"');
  });
  it("quotes text safely, so a setting can never change the shape of an expression", () => {
    const evil = 'x" + trigger.nothing + "';
    const r = applyConfig(invoice, { label: evil });
    expect(r.errors).toEqual([]);
    expect(label(r.graph)).toBe(JSON.stringify(evil));
    expect(errors(r.graph)).toEqual([]);
  });
  it("uses defaults for what is left blank and says which setting is still missing", () => {
    const r = applyConfig(libraryTemplate("library:vendor-performance-report")!, { day: 12 });
    expect(r.missing).toEqual(["vendorId"]);
    expect(r.applied).toEqual(["day", "time"]);
  });
  it("refuses an address that is not https, that holds a password, or that is not an address", () => {
    const send = libraryTemplate("library:buyer-approval-request")!;
    for (const url of ["http://hooks.example.org/x", "https://user:secret@hooks.example.org/x", "hooks.example.org", "javascript:alert(1)"]) expect(applyConfig(send, { url }).errors.map((e) => e.key), url).toEqual(["url"]);
    expect(applyConfig(send, { url: "https://hooks.example.org/x" }).errors).toEqual([]);
  });
  it("refuses an address that cannot be reached (a private one) when the graph is validated", () => {
    const send = libraryTemplate("library:buyer-approval-request")!;
    const r = applyConfig(send, { url: "https://127.0.0.1/hook" });
    expect(r.errors).toEqual([]);
    expect(errors(r.graph).some((i) => i.code === "bad_url")).toBe(true);
  });
});
