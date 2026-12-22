import { describe, expect, it } from "vitest";
import { amend, autoLayout, idProblem, renameNode, duplicateNodes, fingerprint, fromFlow, groupOf, issuesByNode, newHistory, newNodeId, record, redo, toFlow, undo, upstreamIds, type GraphDto } from "./model";

const graph: GraphDto = {
  nodes: [
    { id: "start", type: "trigger.manual", name: "Start", version: 1, enabled: true, config: {}, inputs: {}, position: { x: 10, y: 20 } },
    { id: "check", type: "control.branch", name: "Check", version: 1, enabled: true, config: { expr: "true" }, inputs: {}, position: { x: 300, y: 20 } },
    { id: "done", type: "control.end", name: "Done", version: 1, enabled: true, config: { outcome: "success" }, inputs: {}, position: { x: 600, y: 0 } },
  ],
  edges: [{ from: "start", fromHandle: "default", to: "check", toHandle: "in" }, { from: "check", fromHandle: "true", to: "done", toHandle: "in", condition: "trigger.x > 1" }],
};

describe("graph conversion", () => {
  it("round-trips without losing anything the server stores", () => {
    const f = toFlow(graph);
    expect(f.nodes).toHaveLength(3); expect(f.edges[1]).toMatchObject({ source: "check", sourceHandle: "true", data: { condition: "trigger.x > 1" } });
    expect(fromFlow(f.nodes, f.edges)).toEqual(graph);
  });
  it("fills server defaults for sparse nodes and rounds positions", () => {
    const f = toFlow({ nodes: [{ id: "a", type: "control.end" }], edges: [] });
    f.nodes[0].position = { x: 10.6, y: 3.2 };
    expect(fromFlow(f.nodes, f.edges).nodes[0]).toMatchObject({ name: "a", version: 1, enabled: true, config: {}, inputs: {}, position: { x: 11, y: 3 } });
  });
  it("fingerprint ignores selection but sees real edits", () => {
    const f = toFlow(graph), before = fingerprint(f.nodes, f.edges);
    f.nodes[0].selected = true; expect(fingerprint(f.nodes, f.edges)).toBe(before);
    f.nodes[1].data.config = { expr: "false" }; expect(fingerprint(f.nodes, f.edges)).not.toBe(before);
  });
});

describe("ids and duplicates", () => {
  it("makes valid unique ids", () => {
    expect(newNodeId("data.filter", [])).toBe("filter");
    expect(newNodeId("data.filter", ["filter", "filter_2"])).toBe("filter_3");
    expect(newNodeId("9.weird-type", [])).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
  });
  it("duplicates selected nodes with only the connections between them", () => {
    const f = toFlow(graph), d = duplicateNodes(f.nodes, f.edges, ["start", "check"]);
    expect(d.nodes.map((n) => n.id)).toEqual(["manual", "branch"]);
    expect(d.nodes[0].data.name).toBe("Start (copy)"); expect(d.nodes[0].position).toEqual({ x: 50, y: 60 });
    expect(d.edges).toHaveLength(1); expect(d.edges[0]).toMatchObject({ source: "manual", target: "branch" });
    d.nodes[1].data.config.expr = "changed"; expect(f.nodes[1].data.config.expr).toBe("true");   // deep copy
  });
});

describe("auto layout", () => {
  it("puts each node one column right of its latest parent", () => {
    const f = toFlow(graph), out = autoLayout(f.nodes, f.edges);
    expect(out.map((n) => n.position.x)).toEqual([0, 280, 560]);
    expect(out.every((n) => n.position.y === 0)).toBe(true);
  });
  it("copes with a loop and with branches", () => {
    const f = toFlow({ nodes: [{ id: "a", type: "t" }, { id: "b", type: "t" }, { id: "c", type: "t" }, { id: "d", type: "t" }], edges: [{ from: "a", to: "b" }, { from: "a", to: "c" }, { from: "b", to: "d" }, { from: "c", to: "d" }, { from: "d", to: "b" }] });
    const out = autoLayout(f.nodes, f.edges);
    const col = (id: string) => out.find((n) => n.id === id)!.position.x / 280;
    expect(col("a")).toBe(0); expect(col("b")).toBe(1); expect(col("c")).toBe(1); expect(col("d")).toBe(2);
    expect(out.find((n) => n.id === "b")!.position.y).not.toBe(out.find((n) => n.id === "c")!.position.y);
  });
});

describe("undo and redo", () => {
  it("steps back and forward, drops redo after a new edit, and ignores selection", () => {
    const a = toFlow(graph); let h = newHistory(a);
    const b = structuredClone(a); b.nodes[0].position = { x: 99, y: 99 }; h = record(h, b);
    const c = structuredClone(b); c.nodes[1].data.name = "Renamed"; h = record(h, c);
    expect(h.past).toHaveLength(2);
    const sel = structuredClone(c); sel.nodes[0].selected = true; expect(record(h, sel).past).toHaveLength(2);
    h = undo(h); expect(h.present.nodes[1].data.name).toBe("Check");
    h = undo(h); expect(h.present.nodes[0].position).toEqual({ x: 10, y: 20 });
    expect(undo(h)).toBe(h);
    h = redo(h); expect(h.present.nodes[0].position).toEqual({ x: 99, y: 99 });
    const d = structuredClone(h.present); d.nodes[2].data.name = "New"; h = record(h, d);
    expect(h.future).toEqual([]);
  });
});

describe("display helpers", () => {
  it("counts issues per node and finds upstream nodes", () => {
    expect(issuesByNode([{ level: "error", message: "x", nodeId: "a", edgeId: null }, { level: "warning", message: "y", nodeId: "a", edgeId: null }, { level: "error", message: "z", nodeId: null, edgeId: null }])).toEqual({ a: { errors: 1, warnings: 1 } });
    const f = toFlow(graph);
    expect(upstreamIds("done", f.edges).sort()).toEqual(["check", "start"]);
    expect(upstreamIds("start", f.edges)).toEqual([]);
  });
  it("groups types for the library", () => {
    expect(groupOf("trigger.event", "trigger")).toBe("Triggers"); expect(groupOf("control.wait", "processing")).toBe("Logic");
    expect(groupOf("data.filter", "processing")).toBe("Data"); expect(groupOf("quality.rejection_rate", "processing")).toBe("SialTrace");
    expect(groupOf("approval.human", "approval")).toBe("Approval"); expect(groupOf("control.end", "terminal")).toBe("End");
  });
});

describe("rename and amend", () => {
  it("renames a node everywhere it is referenced", () => {
    const f = toFlow(graph);
    f.nodes[2].data.inputs = { x: "nodes.check.output.result && nodes.checker.output" };
    f.nodes[2].data.config = { note: ["nodes.check.output.a"] };
    const r = renameNode(f.nodes, f.edges, "check", "gate");
    expect(r.nodes[1].id).toBe("gate");
    expect(r.edges.map((e) => e.id)).toEqual(["start.default>gate.in", "gate.true>done.in"]);
    expect(r.nodes[2].data.inputs.x).toBe("nodes.gate.output.result && nodes.checker.output");   // a different id is untouched
    expect(r.nodes[2].data.config).toEqual({ note: ["nodes.gate.output.a"] });
    expect(fromFlow(r.nodes, r.edges).edges[1]).toMatchObject({ from: "gate", to: "done" });
  });
  it("checks new ids", () => {
    expect(idProblem("ok_1", ["a"])).toBeNull(); expect(idProblem("Bad", [])).toMatch(/lowercase/); expect(idProblem("a", ["a"])).toMatch(/already/);
  });
  it("amend changes the present without a new undo step", () => {
    const a = toFlow(graph); let h = newHistory(a);
    const b = structuredClone(a); b.nodes[0].data.name = "x"; h = amend(h, b);
    expect(h.past).toHaveLength(0); expect(h.present.nodes[0].data.name).toBe("x");
  });
});
