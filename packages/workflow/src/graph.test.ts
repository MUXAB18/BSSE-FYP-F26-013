import { describe, expect, it } from "vitest";
import { validateGraph, type GraphInput, type Issue } from "./index";
import { edge, end, node, qualityGraph, rec, testRegistry } from "./testkit";

const { defs } = testRegistry();
const check = (g: unknown, ctx = {}) => validateGraph(g, defs, ctx);
const codes = (g: unknown, ctx = {}, level?: Issue["level"]) => check(g, ctx).issues.filter((i) => !level || i.level === level).map((i) => i.code);
const G = (nodes: ReturnType<typeof node>[], edges: ReturnType<typeof edge>[]): GraphInput => ({ nodes, edges });
const T = node("start", "trigger.manual");

describe("valid graphs", () => {
  it("accepts the quality workflow", () => { const r = check(qualityGraph()); expect(r.issues.filter((i) => i.level === "error")).toEqual([]); expect(r.ok).toBe(true); });
  it("accepts parallel branches joined again, and several different triggers", () => {
    const g = G([T, node("ev", "trigger.event", { config: { topic: "report.approved" } }), rec("a"), rec("b"), node("j", "control.join", { config: { mode: "all" } }), end("z")],
      [edge("start", "a"), edge("start", "b"), edge("a", "j"), edge("b", "j"), edge("j", "z"), edge("ev", "a")]);
    // `a` has two ways in (start and ev) so it needs a join: the validator must say so
    expect(codes(g)).toContain("needs_join");
    const ok = G([T, node("ev", "trigger.event", { config: { topic: "report.approved" } }), node("m", "control.join", { config: { mode: "any" } }), rec("a"), end("z")],
      [edge("start", "m"), edge("ev", "m"), edge("m", "a"), edge("a", "z")]);
    expect(check(ok).issues.filter((i) => i.level === "error")).toEqual([]);
  });
});

describe("structure", () => {
  it("missing trigger, no enabled trigger, too many and duplicate triggers", () => {
    expect(codes(G([rec("a"), end("z")], [edge("a", "z")]))).toContain("missing_trigger");
    expect(codes(G([node("start", "trigger.manual", { enabled: false }), end("z")], [edge("start", "z")]))).toContain("no_enabled_trigger");
    const many = G([node("t1", "trigger.manual"), node("t2", "trigger.webhook"), node("t3", "trigger.schedule", { config: { cron: "0 8 * * 1-6" } }), node("t4", "trigger.event", { config: { topic: "report.approved" } }), node("t5", "trigger.event", { config: { topic: "delivery.failed" } }), end("z")],
      [edge("t1", "z")]);
    expect(codes(many)).toContain("too_many_triggers");
    expect(codes(G([node("t1", "trigger.manual"), node("t2", "trigger.manual"), end("z")], [edge("t1", "z"), edge("t2", "z")]))).toEqual(expect.arrayContaining(["duplicate_trigger"]));
  });
  it("missing node, invalid connections and unsupported branches", () => {
    expect(codes(G([T, end("z")], [edge("start", "ghost")]))).toContain("missing_node");
    expect(codes(G([T, rec("a"), end("z")], [edge("start", "a"), edge("a", "z", "default", undefined, "nope")]))).toContain("invalid_connection");
    expect(codes(G([T, rec("a"), end("z")], [edge("start", "a"), edge("a", "start")]))).toContain("invalid_connection");   // into a trigger
    expect(codes(G([T, rec("a"), end("z")], [edge("start", "a"), edge("a", "a")]))).toContain("invalid_connection");
    expect(codes(G([T, rec("a"), end("z")], [edge("start", "a"), edge("a", "z", "maybe")]))).toContain("unsupported_branch");
    const cond = G([T, node("c", "control.branch", { config: { expr: "true" } }), end("x"), end("y")], [edge("start", "c"), edge("c", "x", "true", "true"), edge("c", "y", "false")]);
    expect(codes(cond)).toContain("unsupported_branch");                              // a condition on a node that already chooses
    expect(codes(G([T, node("ap", "approval.human", { inputs: { title: '"ok?"' } }), end("z")], [edge("start", "ap"), edge("ap", "z", "approved"), edge("ap", "z", "on_error")]))).toContain("unsupported_branch"); // engine nodes cannot fail
  });
  it("invalid terminal nodes", () => {
    expect(codes(G([T, rec("a")], [edge("start", "a")]))).toContain("no_terminal");
    expect(codes(G([T, end("z"), rec("a"), end("y")], [edge("start", "z"), edge("z", "a"), edge("a", "y")]))).toContain("invalid_terminal");
    expect(codes(G([T, rec("a"), end("z")], [edge("start", "a"), edge("start", "z")]), {}, "warning")).toContain("no_exit");
  });
  it("unreachable nodes", () => {
    const r = check(G([T, rec("a"), rec("island"), end("z")], [edge("start", "a"), edge("a", "z")]));
    expect(r.issues.filter((i) => i.code === "unreachable").map((i) => i.nodeId)).toEqual(["island"]);
    expect(codes(G([T, rec("a"), end("z")], [edge("start", "z")]))).toContain("no_input");
  });
  it("more than one way into a node needs a join; joins need enough inputs", () => {
    expect(codes(G([T, rec("a"), rec("b"), rec("c"), end("z")], [edge("start", "a"), edge("start", "b"), edge("a", "c"), edge("b", "c"), edge("c", "z")]))).toContain("needs_join");
    expect(codes(G([T, node("j", "control.join"), end("z")], [edge("start", "j"), edge("j", "z")]))).toContain("join_inputs");
    expect(codes(G([T, rec("a"), rec("b"), node("j", "control.join", { config: { mode: "n_of", n: 3 } }), end("z")], [edge("start", "a"), edge("start", "b"), edge("a", "j"), edge("b", "j"), edge("j", "z")]))).toContain("join_inputs");
  });
  it("too many branches from one output", () => {
    const many = Array.from({ length: 11 }, (_, i) => end(`e${i}`));
    expect(codes(G([T, ...many], many.map((e) => edge("start", e.id))))).toContain("too_parallel");
  });
  it("malformed input never throws", () => {
    for (const bad of ["garbage", null, {}, { nodes: [], edges: [] }, { nodes: [{ id: "A B" }], edges: [] }]) expect(check(bad).ok).toBe(false);
  });
});

describe("cycles and loops", () => {
  it("rejects a cycle, however it is drawn", () => {
    const g = G([T, node("m", "control.join", { config: { mode: "any" } }), rec("a"), rec("b"), end("z")], [edge("start", "m"), edge("m", "a"), edge("a", "b"), edge("b", "m"), edge("b", "z")]);
    expect(codes(g)).toContain("cycle");
  });
  const loop = (over: { target?: ReturnType<typeof node>; noDone?: boolean; max?: number } = {}) => G(
    [T, over.target ?? node("again_here", "control.join", { config: { mode: "any" } }), rec("work"), node("rep", "control.loop", { config: { maxIterations: over.max ?? 3 } }), end("z")],
    [edge("start", "again_here"), edge("again_here", "work"), edge("work", "rep"), edge("rep", "again_here", "again"), ...(over.noDone ? [] : [edge("rep", "z", "done")])]);
  it("allows a loop only through a Repeat node that has a limit and an exit", () => {
    expect(check(loop()).issues.filter((i) => i.level === "error")).toEqual([]);
    expect(codes(loop({ max: 500 }))).toContain("bad_config");                          // limit above the maximum
    expect(codes(loop({ noDone: true }))).toContain("loop_no_exit");
  });
  it("the way back must go to a Join set to any, and must really go back", () => {
    expect(codes(loop({ target: node("again_here", "control.join", { config: { mode: "all" } }) }))).toContain("loop_target");
    const forwardOnly = G([T, rec("a"), node("rep", "control.loop", { config: { maxIterations: 2 } }), node("j", "control.join", { config: { mode: "any" } }), rec("b"), end("z")],
      [edge("start", "a"), edge("a", "rep"), edge("rep", "j", "again"), edge("rep", "z", "done"), edge("start", "j"), edge("j", "b"), edge("b", "z")]);
    expect(codes(forwardOnly)).toContain("loop_not_back");
  });
});

describe("node configuration and versions", () => {
  it("invalid config is reported with the field", () => {
    const g = qualityGraph() as { nodes: ReturnType<typeof node>[]; edges: ReturnType<typeof edge>[] };
    g.nodes[1] = node("rate", "quality.rejection_rate", { config: { thresholdPct: 500 }, inputs: { qtyIn: "trigger.qtyIn", qtyRejected: "trigger.qtyRejected" } });
    const r = check(g);
    expect(r.issues.find((i) => i.code === "bad_config")?.message).toMatch(/thresholdPct/);
    expect(codes(G([T, node("a", "nope.nothing"), end("z")], [edge("start", "a"), edge("a", "z")]))).toContain("unknown_type");
  });
  it("the node type's own validation runs", () => {
    const g = qualityGraph() as { nodes: ReturnType<typeof node>[]; edges: ReturnType<typeof edge>[] };
    g.nodes[1] = node("rate", "quality.rejection_rate", { config: { thresholdPct: 0 }, inputs: { qtyIn: "trigger.qtyIn", qtyRejected: "trigger.qtyRejected" } });
    expect(codes(g, {}, "warning")).toContain("zero_threshold");
    expect(codes(G([T, node("ev", "trigger.event", { config: { topic: "lot.stage_completed" } }), end("z")], [edge("start", "z"), edge("ev", "z")]), {}, "warning")).toContain("unknown_event");
  });
  it("node versions: too old and too new are errors, older-but-supported is a warning", () => {
    const mk = (version: number) => G([T, rec("a", '"x"', { version }), end("z")], [edge("start", "a"), edge("a", "z")]);
    expect(codes(mk(2))).not.toContain("node_version_new");
    expect(codes(mk(1), {}, "warning")).toContain("node_outdated");
    expect(codes(mk(3))).toContain("node_version_new");
  });
  it("connections and permissions are checked against the company", () => {
    const g = G([T, node("a", "test.record", { config: { connectionId: "other-org" }, inputs: { text: '"x"' } }), end("z")], [edge("start", "a"), edge("a", "z")]);
    expect(codes(g, { hasConnection: () => false })).toContain("unknown_connection");
    expect(codes(g, { mayUse: () => false })).toContain("not_permitted");
    expect(check(g, { hasConnection: () => true, mayUse: () => true }).ok).toBe(true);
  });
});

describe("data: required inputs and type compatibility", () => {
  const withInputs = (inputs: Record<string, string>, extra: ReturnType<typeof node>[] = [], edges: ReturnType<typeof edge>[] = []) =>
    G([T, node("a", "test.record", { inputs }), ...extra, end("z")], [edge("start", "a"), edge("a", "z"), ...edges]);
  it("a required input must be bound", () => {
    expect(codes(withInputs({}))).toContain("missing_input");
    expect(codes(withInputs({ text: '"ok"' }))).not.toContain("missing_input");
  });
  it("an input that does not exist is an error", () => expect(codes(withInputs({ text: '"ok"', colour: '"red"' }))).toContain("unknown_input"));
  it("type mismatches", () => {
    expect(codes(withInputs({ text: "42" }))).toContain("type_mismatch");                       // number into text
    expect(codes(withInputs({ text: '"ok"', count: '"many"' }))).toContain("type_mismatch");   // text into number
    expect(codes(withInputs({ text: '"ok"', when: '"2026-12-21"' }))).toContain("type_mismatch");   // text is not a datetime
    expect(codes(withInputs({ text: '"ok"', when: 'date("2026-12-21")', count: "1 + 1" }))).not.toContain("type_mismatch");
    expect(codes(withInputs({ text: "lower(5)" }))).toContain("type_mismatch");
  });
  it("reading another node's output: it must exist, be upstream, and fit", () => {
    const base = (text: string) => G([T, node("a", "test.record", { inputs: { text: '"x"' } }), node("b", "test.record", { inputs: { text } }), end("z")], [edge("start", "a"), edge("a", "b"), edge("b", "z")]);
    expect(check(base("nodes.a.output.id")).ok).toBe(true);
    expect(codes(base("nodes.a.output.nope"))).toContain("unknown_field");
    expect(codes(base("nodes.ghost.output.id"))).toContain("unknown_field");
    expect(codes(base("secrets.key"))).toContain("bad_reference");
    const notUp = G([T, node("a", "test.record", { inputs: { text: "nodes.b.output.id" } }), node("b", "test.record", { inputs: { text: '"x"' } }), end("z")], [edge("start", "a"), edge("start", "b"), edge("a", "z")]);
    expect(codes(notUp)).toContain("not_upstream");
  });
  it("reading a disabled node is an error", () => {
    const g = G([T, node("a", "test.record", { inputs: { text: '"x"' }, enabled: false }), node("b", "test.record", { inputs: { text: "nodes.a.output.id" } }), end("z")], [edge("start", "a"), edge("a", "b"), edge("b", "z")]);
    expect(codes(g)).toContain("input_from_disabled");
    expect(codes(g, {}, "warning")).toContain("disabled_node");
  });
  it("trigger fields are checked against the event's payload", () => {
    const ev = (text: string) => G([node("ev", "trigger.event", { config: { topic: "report.approved" } }), node("a", "test.record", { inputs: { text } }), end("z")], [edge("ev", "a"), edge("a", "z")]);
    expect(check(ev("trigger.reportId")).ok).toBe(true);
    expect(codes(ev("trigger.reportid"))).toContain("unknown_field");
    expect(codes(ev("trigger.reportId * 2"))).toContain("type_mismatch");
  });
  it("with several triggers only fields every trigger provides can be used", () => {
    const g = (text: string) => G([node("ev", "trigger.event", { config: { topic: "report.approved" } }), node("wh", "trigger.webhook"), node("m", "control.join", { config: { mode: "any" } }), node("a", "test.record", { inputs: { text } }), end("z")],
      [edge("ev", "m"), edge("wh", "m"), edge("m", "a"), edge("a", "z")]);
    expect(codes(g("trigger.reportId"))).toContain("unknown_field");          // the webhook does not carry it
  });
  it("conditions on connections are checked and cannot read what has not run", () => {
    const g = (cond: string) => G([T, node("a", "test.record", { inputs: { text: '"x"' } }), rec("b"), end("z")], [edge("start", "a"), edge("a", "b", "default", cond), edge("b", "z")]);
    expect(check(g("nodes.a.output.id == \"x\"")).ok).toBe(true);
    expect(codes(g("nodes.b.output.id == 1"))).toContain("not_upstream");
    expect(codes(g("1 +"))).toContain("bad_expression");
    expect(codes(g("nodes.a.output.zzz"))).toContain("unknown_field");
  });
});
