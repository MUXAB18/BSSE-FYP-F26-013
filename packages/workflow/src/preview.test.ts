import { describe, expect, it } from "vitest";
import { previewRun, sampleOf, MAX_PREVIEW_STEPS } from "./preview";
import { BUILTIN_TEMPLATES } from "./templates";
import { loadRegistries } from "./registries";
import { t } from "./schema";

const graph = (nodes: unknown[], edges: unknown[]) => ({ nodes, edges });
const edge = (from: string, to: string, fromHandle = "default") => ({ from, fromHandle, to, toHandle: "in" });

describe("playing a graph", async () => {
  const { defs, impls } = await loadRegistries();
  const tpl = (id: string) => BUILTIN_TEMPLATES.find((x) => x.id === `builtin:${id}`)!.graph;

  it("follows the path the data takes, and says which steps it never reached", async () => {
    const r = await previewRun(tpl("route-incoming-by-type"), defs, impls, { payload: { data: { type: "Complaint", message: "Late again" }, receivedAt: "2026-12-22T00:00:00Z" } });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.steps.map((s) => s.nodeId)).toEqual(["start", "route", "owner", "owner_done"]);
    expect(r.steps[1]).toMatchObject({ kind: "decision", ports: ["case_1"] });
    expect(r.steps[2]).toMatchObject({ kind: "person", ports: ["approved"] });
    expect(r.trigger.source).toBe("yours");
    expect(r.notReached).toEqual(expect.arrayContaining(["manager", "other"]));
    expect(r.notReached).not.toContain("owner");
    // the connections the data went along are the ones marked fired; the other side of the Switch is dead
    const fired = r.edges.filter((e) => e.state === "fired").map((e) => `${e.from}>${e.to}`);
    expect(fired).toEqual(expect.arrayContaining(["start>route", "route>owner"]));
    expect(r.edges.find((e) => e.from === "route" && e.to === "manager")?.state).toBe("dead");
  });

  it("a different input takes a different path", async () => {
    const r = await previewRun(tpl("route-incoming-by-type"), defs, impls, { payload: { data: { type: "payment" }, receivedAt: "x" } });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.steps.map((s) => s.nodeId)).toContain("manager");
    expect(r.steps.map((s) => s.nodeId)).not.toContain("owner");
  });

  it("Data steps really run on the data above them; steps that reach outside are marked as samples and are not called", async () => {
    const r = await previewRun(tpl("order-confirmed-notify-system"), defs, impls, { payload: { orderId: "o1", code: "PO-9", status: "confirmed", previousStatus: "draft", changed: ["status"], totalAmountMinor: 120000 } });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const shape = r.steps.find((s) => s.nodeId === "shape")!, send = r.steps.find((s) => s.nodeId === "send")!;
    expect(shape.kind).toBe("computed");
    expect(shape.output).toMatchObject({ code: "PO-9", totalAmountMinor: 120000 });
    expect(send.kind).toBe("sample");
    expect(send.note).toMatch(/Not called/);
    expect(r.outcome).toBe("succeeded");
  });

  it("with no data of its own it makes a sample from the trigger's shape, and says so", async () => {
    const r = await previewRun(tpl("intake-check-then-approve"), defs, impls);
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.trigger.source).toBe("sample");
    expect(r.steps[0]!.kind).toBe("trigger");
    expect(r.steps.length).toBeGreaterThan(1);
  });

  it("every built-in workflow can be played to its end", async () => {
    for (const b of BUILTIN_TEMPLATES) {
      const r = await previewRun(b.graph, defs, impls);
      expect(r.ok, b.id).toBe(true);
      if (r.ok) { expect(r.steps.length, b.id).toBeGreaterThan(1); expect(r.outcome, b.id).not.toBe("stopped"); }
    }
  });

  it("a graph the validator refuses comes back as problems, not a play", async () => {
    const r = await previewRun(graph([{ id: "a", type: "no.such.node", version: 1, name: "A", config: {}, inputs: {}, position: { x: 0, y: 0 } }], []), defs, impls);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.length).toBeGreaterThan(0);
  });

  it("a Repeat step is not played yet, and the answer says so", async () => {
    const loops = BUILTIN_TEMPLATES.map((b) => b.graph).filter((g) => g.nodes.some((n) => n.type === "control.loop"));
    for (const g of loops) { const r = await previewRun(g, defs, impls); expect(r.ok).toBe(false); if (!r.ok) expect(r.unsupported).toMatch(/Repeat/); }
  });

  it("an expression that cannot be worked out stops that step with a plain message", async () => {
    const g = graph([
      { id: "start", type: "trigger.manual", version: 1, name: "Start", config: {}, inputs: {}, position: { x: 0, y: 0 } },
      { id: "pick", type: "data.map_fields", version: 1, name: "Pick", config: { mapping: { a: "x" } }, inputs: { source: "nodes.nothing.output" }, position: { x: 200, y: 0 } },
      { id: "end", type: "control.end", version: 1, name: "Done", config: { outcome: "success" }, inputs: {}, position: { x: 400, y: 0 } },
    ], [edge("start", "pick"), edge("pick", "end")]);
    const r = await previewRun(g, defs, impls);
    // whether the validator already refuses this or the play reports it, the answer is never a crash and never a silent success
    if (r.ok) expect(r.steps.some((s) => s.status === "failed") || r.outcome !== "succeeded").toBe(true);
    else expect(r.issues.length + (r.unsupported ? 1 : 0)).toBeGreaterThan(0);
  });

  describe("steering the play with your own example results and decisions", () => {
    const overdue = tpl("overdue-invoice-escalation");
    const play = async (o: Parameters<typeof previewRun>[3]) => { const r = await previewRun(overdue, defs, impls, o); if (!r.ok) throw new Error(JSON.stringify(r)); return r; };
    const ids = (r: Awaited<ReturnType<typeof play>>) => r.steps.map((s) => s.nodeId);
    const example = async (daysLate: number) => { const base = await play({}); const out = JSON.parse(JSON.stringify(base.steps.find((s) => s.nodeId === "overdue")!.output)); out.items[0].daysLate = daysLate; out.count = 1; return out; };

    it("your own example result sends the data down another path, and the step says it is yours", async () => {
      const normal = await play({});
      expect(ids(normal)).toContain("ask_manager");                       // the made-up example is 10 days late
      expect(normal.steps.find((s) => s.nodeId === "overdue")!.overridden).toBe(false);
      const month = await play({ samples: { overdue: await example(45) } });
      expect(ids(month)).toContain("ask_owner");
      expect(ids(month)).not.toContain("ask_manager");
      const mine = month.steps.find((s) => s.nodeId === "overdue")!;
      expect(mine).toMatchObject({ kind: "sample", overridden: true });
      expect(mine.note).toMatch(/you set/);
      const recent = await play({ samples: { overdue: await example(2) } });
      expect(ids(recent)).toContain("recent");
    });

    it("an empty result takes the other side of the first choice", async () => {
      const none = await play({ samples: { overdue: { items: [], count: 0 } } });
      expect(ids(none)).toEqual(["start", "overdue", "any", "none"]);
    });

    it("you choose what a person decides, and each answer takes its own road", async () => {
      expect(ids(await play({ decisions: { ask_manager: "rejected" } }))).toContain("manager_no");
      expect(ids(await play({ decisions: { ask_manager: "timeout" } }))).toContain("manager_late");
      const yes = await play({});
      expect(yes.steps.find((s) => s.nodeId === "ask_manager")).toMatchObject({ kind: "person", overridden: false, ports: ["approved"] });
      const no = await play({ decisions: { ask_manager: "rejected" } });
      expect(no.steps.find((s) => s.nodeId === "ask_manager")).toMatchObject({ overridden: true, ports: ["rejected"], output: { decision: "rejected" } });
    });

    it("refuses an example or decision it cannot use, and says why", async () => {
      const refuse = async (o: Parameters<typeof previewRun>[3]) => { const r = await previewRun(overdue, defs, impls, o); expect(r.ok).toBe(false); return r.ok ? "" : (r.unsupported ?? ""); };
      expect(await refuse({ samples: { worst: { value: 99, count: 1 } } })).toMatch(/worked out for real/);
      expect(await refuse({ samples: { nope: {} } })).toMatch(/no step "nope"/);
      expect(await refuse({ samples: { overdue: { items: "many", count: 1 } } })).toMatch(/does not have the shape/);
      expect(await refuse({ samples: { overdue: {} } })).toMatch(/items is missing/);
      expect(await refuse({ decisions: { overdue: "approved" } })).toMatch(/not a Human approval/);
      expect(await refuse({ decisions: { nope: "approved" } })).toMatch(/no step "nope"/);
    });
  });

  it("sampleOf makes something of every shape", () => {
    expect(sampleOf(t.object({ a: t.req(t.string()), b: t.opt(t.array(t.number())), c: t.req(t.boolean()) }))).toEqual({ a: "sample", b: [10], c: true });
    expect(sampleOf(t.any())).toEqual({});
    expect(MAX_PREVIEW_STEPS).toBeGreaterThan(20);
  });
});
