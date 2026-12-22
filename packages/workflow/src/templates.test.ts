import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES } from "./templates";
import { advance, begin, resolveInputs, type Command, type ExecState } from "./interpret";
import { compilePlan } from "./plan";
import { loadRegistries } from "./registries";
import { validateGraph } from "./validate";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

describe("built-in templates", async () => {
  const { defs } = await loadRegistries();
  it("have unique ids and names", () => {
    expect(new Set(BUILTIN_TEMPLATES.map((t) => t.id)).size).toBe(BUILTIN_TEMPLATES.length);
    expect(new Set(BUILTIN_TEMPLATES.map((t) => t.name)).size).toBe(BUILTIN_TEMPLATES.length);
  });
  it.each(BUILTIN_TEMPLATES.map((t) => [t.id, t] as const))("%s validates with no errors and compiles to a plan", (_id, t) => {
    const r = validateGraph(t.graph, defs);
    expect(r.issues.filter((i) => i.level === "error"), JSON.stringify(r.issues)).toEqual([]);
    expect(compilePlan(t.graph, defs).ok).toBe(true);
  });
});

/** Runs a template to the end on paper: handler steps answer with what the test scripts, and every step's expressions are worked out as they would be at run time. */
describe("the starter workflows, run on paper", async () => {
  const { defs } = await loadRegistries();
  type Script = Record<string, { output?: unknown; ports?: string[]; fail?: boolean }>;
  const simulate = (id: string, trigger: unknown, script: Script) => {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === `builtin:${id}`)!, r = compilePlan(t.graph, defs);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    const plan = r.plan, entry = plan.entries[0]!, first = begin(plan, entry, trigger as never);
    let state: ExecState = first.state; const ran: string[] = [], inputs: Record<string, Record<string, unknown>> = {};
    const queue = first.commands.filter((c): c is Extract<Command, { kind: "run_node" }> => c.kind === "run_node").map((c) => c.nodeId);
    while (queue.length) {
      const nid = queue.shift()!; if (!plan.nodes[nid]!.type.startsWith("control.")) ran.push(nid);   // the engine's own steps (If, Switch, End...) are not worth listing
      inputs[nid] = resolveInputs(plan, state, nid);                       // throws when an expression cannot be worked out
      state = advance(plan, state, { type: "node_started", nodeId: nid }).state;
      const s = script[nid] ?? {};
      const res = advance(plan, state, s.fail ? { type: "node_failed", nodeId: nid, error: "boom" } : { type: "node_succeeded", nodeId: nid, output: (s.output ?? {}) as never, ...(s.ports ? { ports: s.ports } : {}) });
      state = res.state;
      for (const c of res.commands) if (c.kind === "run_node") queue.push(c.nodeId);
    }
    return { ran, inputs, state, ended: (n: string) => state.nodes[n]!.status };
  };
  const ok = { output: { decision: "approved" }, ports: ["approved"] };

  it("overdue invoices: nothing overdue ends at once, and a newer one is left alone", () => {
    const none = simulate("overdue-invoice-escalation", { scheduledFor: "2026-12-22T04:00:00Z" }, { overdue: { output: { items: [], count: 0 } } });
    expect(none.ran).toEqual(["overdue"]); expect(none.ended("none")).toBe("succeeded");
    const recent = simulate("overdue-invoice-escalation", {}, { overdue: { output: { items: [{ daysLate: 3 }], count: 1 } }, worst: { output: { value: 3, count: 1 } } });
    expect(recent.ran).toEqual(["overdue", "worst"]); expect(recent.ended("recent")).toBe("succeeded");
  });
  it("overdue invoices: a week late goes to a manager and a month late goes to the owner, with the numbers in the title", () => {
    const week = simulate("overdue-invoice-escalation", {}, { overdue: { output: { items: [{ daysLate: 9 }, { daysLate: 2 }], count: 2 } }, worst: { output: { value: 9, count: 2 } }, ask_manager: ok });
    expect(week.ran).toEqual(["overdue", "worst", "ask_manager"]); expect(week.inputs.ask_manager!.title).toBe("2 invoices are overdue; the oldest is 9 days late"); expect(week.ended("manager_done")).toBe("succeeded");
    const month = simulate("overdue-invoice-escalation", {}, { overdue: { output: { items: [{ daysLate: 45 }], count: 1 } }, worst: { output: { value: 45, count: 1 } }, ask_owner: ok });
    expect(month.ran).toEqual(["overdue", "worst", "ask_owner"]); expect(month.ended("owner_done")).toBe("succeeded");
    const boundary = simulate("overdue-invoice-escalation", {}, { overdue: { output: { items: [{ daysLate: 30 }], count: 1 } }, worst: { output: { value: 30, count: 1 } }, ask_owner: ok });
    expect(boundary.ran).toContain("ask_owner");
  });
  it("incoming message: routes by type whatever the capital letters, and a message with no type goes nowhere", () => {
    const run = (data: unknown, script: Script = {}) => simulate("route-incoming-by-type", { data, receivedAt: "2026-12-22T00:00:00Z" }, script);
    const c = run({ type: "Complaint", message: "Late again" }, { owner: ok });
    expect(c.ran).toEqual(["owner"]); expect(c.inputs.owner!.title).toBe("Buyer complaint: Late again");
    const p = run({ type: "PAYMENT" }, { manager: ok });
    expect(p.ran).toEqual(["manager"]); expect(p.inputs.manager!.title).toBe("Payment note: (no message)");
    expect(run({ type: "hello" }).ended("other")).toBe("succeeded");
    expect(run({}).ended("other")).toBe("succeeded");
    expect(run(undefined).ended("other")).toBe("succeeded");
  });
  it("incoming request: a complete one is asked about, an incomplete one ends as a failure", () => {
    const body = { orderCode: "PO-7", buyer: "Acme", quantity: 40 };
    const good = simulate("intake-check-then-approve", { data: body }, { check: { output: { missing: [] }, ports: ["valid"] }, ask: ok });
    expect(good.ran).toEqual(["check", "ask"]); expect(good.inputs.ask).toEqual({ title: "Request for PO-7 from Acme", summary: "Quantity: 40" }); expect(good.ended("done")).toBe("succeeded");
    const bad = simulate("intake-check-then-approve", { data: { orderCode: "PO-7" } }, { check: { output: { missing: ["buyer", "quantity"] }, ports: ["invalid"] } });
    expect(bad.ran).toEqual(["check"]); expect(bad.ended("incomplete")).toBe("succeeded");
  });
  it("order confirmed: only an approved order is sent, with exactly the picked fields as the body", () => {
    const order = { orderId: "o1", code: "PO-9", status: "confirmed", previousStatus: "draft", changed: ["status"], totalAmountMinor: 120000 };
    const sent = simulate("order-confirmed-notify-system", order, { signoff: ok, shape: { output: { code: "PO-9", totalAmountMinor: 120000 } }, send: { output: { status: 200, ok: true } } });
    expect(sent.ran).toEqual(["signoff", "shape", "send"]); expect(sent.inputs.signoff!.title).toBe("Send order PO-9 to the other system?"); expect(sent.inputs.send).toEqual({ body: { code: "PO-9", totalAmountMinor: 120000 } });
    const declined = simulate("order-confirmed-notify-system", order, { signoff: { output: { decision: "rejected" }, ports: ["rejected"] } });
    expect(declined.ran).toEqual(["signoff"]); expect(declined.ended("declined")).toBe("succeeded");
  });
  it("watch a web address: success ends quietly, a bad answer or no answer asks a manager once", () => {
    const up = simulate("watch-web-address", { scheduledFor: "2026-12-22T04:00:00Z" }, { check: { output: { status: 200, ok: true } } });
    expect(up.ran).toEqual(["check"]); expect(up.ended("fine")).toBe("succeeded");
    const bad = simulate("watch-web-address", {}, { check: { output: { status: 404, ok: false } }, alert: ok });
    expect(bad.ran).toEqual(["check", "alert"]); expect(bad.inputs.alert!.title).toBe("The web address did not answer as expected (404)");
    const down = simulate("watch-web-address", {}, { check: { fail: true }, alert: ok });
    expect(down.ran).toEqual(["check", "alert"]); expect(down.inputs.alert!.title).toBe("The web address did not answer as expected (no answer)"); expect(down.ended("seen")).toBe("succeeded");
  });
  it("delivery at risk: queues one agent run for that order", () => {
    const r = simulate("delivery-risk-to-agent", { orderId: "o7", orderCode: "PO-7", ruleId: "r", ruleName: "n", ruleSet: "s", entityType: "order", entityId: "o7", severity: "high", message: "m" }, { args: { output: { orderId: "o7" } } });
    expect(r.ran).toEqual(["args", "ask"]); expect(r.inputs.ask).toEqual({ agentId: "delivery-risk", input: { orderId: "o7" } });
  });
  it("every template opens laid out: no two steps share a place", () => {
    for (const t of BUILTIN_TEMPLATES) {
      const places = t.graph.nodes.map((n) => `${n.position?.x},${n.position?.y}`);
      expect(new Set(places).size, t.id).toBe(places.length);
    }
  });
});

/**
 * The boundary rule of docs/AUTOMATION_API.md: the automation engine does not write business records itself. Orders, lots,
 * vendors, customers, reports and progress entries are changed only by the code that owns them; automation reads facts and asks
 * those services (through ports) to act. This test fails if code in the workflow package writes one of those tables directly.
 */
describe("business service boundary", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith("testkit.ts") ? [p] : []; });
  const business = "order|orderLine|orderStage|lot|lotStage|vendor|customer|report|reportDelivery|progressEvent|section";
  const writes = new RegExp(`\\.(${business})\\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\\(`);
  it("no file in packages/workflow/src writes a business table", () => {
    const offenders = walk(new URL(".", import.meta.url).pathname).filter((f) => writes.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
