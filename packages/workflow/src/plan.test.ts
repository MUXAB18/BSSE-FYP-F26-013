import { describe, expect, it } from "vitest";
import { advance, begin, compilePlan, dependenciesOf, resolveInputs, runnableNodes, UnsupportedPlanError, type Command, type Event, type ExecState, type GraphInput, type Plan } from "./index";
import { edge, end, node, qualityGraph, rec, testRegistry } from "./testkit";

const { defs } = testRegistry();
const G = (nodes: ReturnType<typeof node>[], edges: ReturnType<typeof edge>[]): GraphInput => ({ nodes, edges });
const plan = (g: GraphInput): Plan => { const r = compilePlan(g, defs); if (!r.ok) throw new Error(JSON.stringify(r.issues.filter((i) => i.level === "error"))); return r.plan; };
const T = node("start", "trigger.manual");

/** Runs a plan to the end with a runtime that makes every node succeed (or fail, if listed). */
function runAll(p: Plan, entry: string, trigger: unknown, outputs: Record<string, unknown> = {}, fail: string[] = []) {
  const first = begin(p, entry, trigger as never);
  let state = first.state;
  const ran: string[] = [], queue = first.commands.filter((c): c is Extract<Command, { kind: "run_node" }> => c.kind === "run_node").map((c) => c.nodeId);
  while (queue.length) {
    const id = queue.shift()!; ran.push(id);
    state = advance(p, state, { type: "node_started", nodeId: id }).state;
    const r = advance(p, state, fail.includes(id) ? { type: "node_failed", nodeId: id, error: "boom" } : { type: "node_succeeded", nodeId: id, output: (outputs[id] ?? { ok: true }) as never });
    state = r.state;
    for (const c of r.commands) if (c.kind === "run_node") queue.push(c.nodeId);
  }
  return { state, ran };
}

describe("execution planning", () => {
  it("identifies triggers, order, terminals and dependencies", () => {
    const p = plan(qualityGraph());
    expect(p.entries).toEqual(["start"]);
    expect(p.order[0]).toBe("start");
    expect(p.terminals).toEqual(["done_alert", "done_ok"]);
    expect(dependenciesOf(p, "check")).toEqual(["rate"]);
    expect(p.nodes.rate.outputSchema).toMatchObject({ kind: "object" });
    expect(p.nodes.rate.timeoutMs).toBe(2_000);
    expect(p.nodes.alert.retry.maxAttempts).toBe(3);
    expect(p.nodes.alert.permission).toBe("reports.approve");
  });
  it("finds what can run now from what has finished, and never a node still waiting on another", () => {
    const p = plan(qualityGraph());
    expect(runnableNodes(p, new Set())).toEqual(["start"]);
    expect(runnableNodes(p, new Set(["start"]))).toEqual(["rate"]);
    expect(runnableNodes(p, new Set(["start", "rate", "check"]))).toEqual(["alert", "done_ok"]);   // which of the two runs is decided by the branch at run time
  });
  it("groups nodes that can run side by side, and lists fan-outs", () => {
    const p = plan(G([T, rec("a"), rec("b"), rec("c"), node("j", "control.join", { config: { mode: "all" } }), end("z")],
      [edge("start", "a"), edge("start", "b"), edge("start", "c"), edge("a", "j"), edge("b", "j"), edge("c", "j"), edge("j", "z")]));
    expect(p.layers[1]).toEqual(["a", "b", "c"]);
    expect(p.layers.at(-1)).toEqual(["z"]);
    expect(p.fanOuts).toEqual([{ from: "start", handle: "default", targets: ["a", "b", "c"] }]);
  });
  it("describes branches: which nodes belong only to which output", () => {
    expect(plan(qualityGraph()).branches.check).toEqual({ true: ["alert", "done_alert"], false: ["done_ok"] });
  });
  it("is deterministic, and the hash ignores names and positions but not behaviour", () => {
    const a = plan(qualityGraph());
    const moved = qualityGraph() as { nodes: ReturnType<typeof node>[] }; moved.nodes[3] = { ...moved.nodes[3], name: "Renamed", position: { x: 500, y: 90 } };
    const changed = qualityGraph() as { nodes: ReturnType<typeof node>[] }; changed.nodes[1] = node("rate", "quality.rejection_rate", { config: { thresholdPct: 6 }, inputs: { qtyIn: "trigger.qtyIn", qtyRejected: "trigger.qtyRejected" } });
    expect(plan(qualityGraph()).hash).toBe(a.hash);
    expect(plan(moved as GraphInput).hash).toBe(a.hash);
    expect(plan(changed as GraphInput).hash).not.toBe(a.hash);
  });
  it("will not plan an invalid graph", () => {
    expect(compilePlan(G([T, rec("a")], [edge("start", "a")]), defs).ok).toBe(false);
  });
  it("plans a loop and records its bound, but refuses to run it yet", () => {
    const p = plan(G([T, node("back", "control.join", { config: { mode: "any" } }), rec("work"), node("rep", "control.loop", { config: { maxIterations: 4 } }), end("z")],
      [edge("start", "back"), edge("back", "work"), edge("work", "rep"), edge("rep", "back", "again"), edge("rep", "z", "done")]));
    expect(p.loops).toEqual([{ node: "rep", maxIterations: 4, backTo: ["back"] }]);
    expect(p.order).toEqual(["start", "back", "work", "rep", "z"]);
    expect(() => begin(p, "start", {})).toThrow(UnsupportedPlanError);
  });
});

describe("running a plan (state machine only, no business actions)", () => {
  it("takes one side of a branch and skips the other", () => {
    const p = plan(qualityGraph());
    const high = runAll(p, "start", { qtyIn: 100, qtyRejected: 10 }, { rate: { ratePct: 10, exceeded: true } });
    expect(high.ran).toEqual(["rate", "check", "alert", "done_alert"]);
    expect(high.state.nodes.done_ok.status).toBe("skipped");
    expect(high.state.nodes.check.output).toEqual({ result: true });
    const low = runAll(p, "start", {}, { rate: { ratePct: 1, exceeded: false } });
    expect(low.ran).toEqual(["rate", "check", "done_ok"]);
    expect(low.state.nodes.alert.status).toBe("skipped");
    expect(low.state.status).toBe("succeeded");
  });
  it("runs parallel paths and waits at a join", () => {
    const p = plan(G([T, rec("a"), rec("b"), node("j", "control.join", { config: { mode: "all" } }), rec("after"), end("z")],
      [edge("start", "a"), edge("start", "b"), edge("a", "j"), edge("b", "j"), edge("j", "after"), edge("after", "z")]));
    const r = runAll(p, "start", {});
    expect(r.ran.slice(0, 2).sort()).toEqual(["a", "b"]);
    expect(r.ran.indexOf("after")).toBeGreaterThan(Math.max(r.ran.indexOf("a"), r.ran.indexOf("b")));
  });
  it("an 'all' join is skipped if one side was not taken; 'any' still runs", () => {
    const mk = (mode: string) => plan(G([T, node("br", "control.branch", { config: { expr: "false" } }), rec("a"), rec("b"), node("j", "control.join", { config: { mode } }), end("z")],
      [edge("start", "br"), edge("br", "a", "true"), edge("br", "b", "false"), edge("a", "j"), edge("b", "j"), edge("j", "z")]));
    expect(runAll(mk("all"), "start", {}).state.nodes.z.status).toBe("skipped");
    expect(runAll(mk("any"), "start", {}).state.nodes.z.status).toBe("succeeded");
  });
  it("starts at the trigger that fired and skips the others", () => {
    const p = plan(G([node("ev", "trigger.event", { config: { topic: "report.approved" } }), T, node("m", "control.join", { config: { mode: "any" } }), rec("a"), end("z")],
      [edge("ev", "m"), edge("start", "m"), edge("m", "a"), edge("a", "z")]));
    expect(p.entries).toEqual(["ev", "start"]);
    for (const entry of ["ev", "start"]) {
      const r = runAll(p, entry, {});
      expect(r.state.status).toBe("succeeded"); expect(r.ran).toEqual(["m", "a", "z"]);
      expect(r.state.nodes[entry === "ev" ? "start" : "ev"].status).toBe("skipped");
    }
    expect(() => begin(p, "a", {})).toThrow(UnsupportedPlanError);
  });
  it("a disabled node is skipped and so is what depends only on it", () => {
    const p = plan(G([T, node("off", "test.record", { enabled: false, inputs: { text: '"x"' } }), rec("downstream"), rec("other"), end("z"), end("z2")],
      [edge("start", "off"), edge("off", "downstream"), edge("downstream", "z"), edge("start", "other"), edge("other", "z2")]));
    const r = runAll(p, "start", {});
    expect(r.ran).toEqual(["other", "z2"]);
    expect(r.state.nodes.off.status).toBe("skipped"); expect(r.state.nodes.downstream.status).toBe("skipped"); expect(r.state.status).toBe("succeeded");
  });
  it("failure without a handler fails the run; an error path handles it", () => {
    const p1 = plan(G([T, rec("a"), rec("b"), end("z")], [edge("start", "a"), edge("a", "b"), edge("b", "z")]));
    const r1 = runAll(p1, "start", {}, {}, ["a"]);
    expect(r1.state.status).toBe("failed"); expect(r1.state.nodes.b.status).toBe("cancelled");
    const p2 = plan(G([T, rec("a"), rec("b"), rec("alert"), end("z"), end("z2")], [edge("start", "a"), edge("a", "b"), edge("a", "alert", "on_error"), edge("b", "z"), edge("alert", "z2")]));
    const r2 = runAll(p2, "start", {}, {}, ["a"]);
    expect(r2.state.status).toBe("succeeded"); expect(r2.ran).toEqual(["a", "alert", "z2"]); expect(r2.state.nodes.b.status).toBe("skipped");
  });
  it("a broken condition fails the node's routing, not the process", () => {
    const p = plan(G([T, node("a", "test.record", { inputs: { text: '"x"' } }), rec("b"), end("z")], [edge("start", "a"), edge("a", "b", "default", "1 / (len(nodes.a.output.id) - len(nodes.a.output.id)) > 0"), edge("b", "z")]));
    const r = runAll(p, "start", {}, { a: { id: "abc" } });
    expect(r.state.status).toBe("failed"); expect(r.state.nodes.a.error).toMatch(/Routing failed/);
  });
  it("cancel stops everything; late and repeated events change nothing", () => {
    const p = plan(G([T, rec("a"), end("z")], [edge("start", "a"), edge("a", "z")]));
    const s = begin(p, "start", {}).state;
    const c = advance(p, s, { type: "cancel" });
    expect(c.state.status).toBe("cancelled");
    expect(advance(p, c.state, { type: "node_succeeded", nodeId: "a" }).changed).toBe(false);
    const s1 = advance(p, s, { type: "node_started", nodeId: "a" }).state;
    const first = advance(p, s1, { type: "node_succeeded", nodeId: "a", output: { x: 1 } });
    const again = advance(p, first.state, { type: "node_succeeded", nodeId: "a", output: { x: 2 } });
    expect(first.commands).toEqual([{ kind: "run_node", nodeId: "z" }]);
    expect(again.changed).toBe(false); expect(again.state.nodes.a.output).toEqual({ x: 1 });
  });
  it("a waiting node (approval) keeps the run open until it resumes, then follows the chosen handle", () => {
    const p = plan(G([T, node("ap", "approval.human", { inputs: { title: '"Send report?"' } }), rec("send"), end("ok"), end("no")], [edge("start", "ap"), edge("ap", "send", "approved"), edge("send", "ok"), edge("ap", "no", "rejected")]));
    let s = begin(p, "start", {}).state;
    s = advance(p, s, { type: "node_waiting", nodeId: "ap" }).state;
    expect(s.status).toBe("running");
    const r = advance(p, s, { type: "node_succeeded", nodeId: "ap", ports: ["approved"], output: { decision: "approved" } });
    expect(r.commands).toEqual([{ kind: "run_node", nodeId: "send" }]);
    expect(r.state.nodes.no.status).toBe("skipped");
  });
  it("resolves a node's inputs from the trigger and earlier outputs", () => {
    const p = plan(qualityGraph());
    let s = begin(p, "start", { qtyIn: 200, qtyRejected: 14 }).state;
    expect(resolveInputs(p, s, "rate")).toEqual({ qtyIn: 200, qtyRejected: 14 });
    s = advance(p, advance(p, s, { type: "node_started", nodeId: "rate" }).state, { type: "node_succeeded", nodeId: "rate", output: { ratePct: 7, exceeded: true } }).state;
    s = advance(p, s, { type: "node_started", nodeId: "check" }).state;
    s = advance(p, s, { type: "node_succeeded", nodeId: "check" }).state;
    expect(resolveInputs(p, s, "alert")).toEqual({ text: "High rejection: 7%" });
  });
});

describe("fault simulation", () => {
  const rng = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const p = plan(G([T, rec("a"), rec("b"), rec("c"), node("br", "control.branch", { config: { expr: "true" } }), node("j", "control.join", { config: { mode: "all" } }), rec("x"), rec("y"), rec("zz"), end("e1"), end("e2"), node("m2", "control.join", { config: { mode: "any" } })],
    [edge("start", "a"), edge("start", "b"), edge("start", "c"), edge("a", "j"), edge("b", "j"), edge("j", "br"), edge("br", "x", "true"), edge("br", "y", "false"), edge("x", "zz"), edge("zz", "e1"), edge("y", "m2"), edge("c", "m2"), edge("m2", "e2")]));
  it("duplicated and replayed events never make a node run twice", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = rng(seed), first = begin(p, "start", {});
      let state: ExecState = first.state;
      const requested: string[] = [], pending: Event[] = [];
      const note = (cs: Command[]) => { for (const c of cs) if (c.kind === "run_node") { requested.push(c.nodeId); pending.push({ type: "node_succeeded", nodeId: c.nodeId, output: {} }); } };
      note(first.commands);
      let guard = 0;
      while (pending.length && guard++ < 800) {
        const i = Math.floor(r() * pending.length), ev = pending[i];
        if (r() < 0.6) pending.splice(i, 1);
        if (r() < 0.2) pending.push(ev);
        const res = advance(p, state, ev); state = res.state; note(res.commands);
      }
      expect(new Set(requested).size).toBe(requested.length);
      expect(state.status).toBe("succeeded");
      expect(state.nodes.y.status).toBe("skipped");
    }
  });
});

describe("the Switch node", () => {
  const sw = (config: Record<string, unknown>) => node("sw", "control.switch", { config });
  const three = (config: Record<string, unknown> = { case_1: "trigger.n > 10", case_2: "trigger.n > 5" }) =>
    G([T, sw(config), rec("big"), rec("mid"), rec("small"), end("z1"), end("z2"), end("z3")], [edge("start", "sw"), edge("sw", "big", "case_1"), edge("sw", "mid", "case_2"), edge("sw", "small", "default"), edge("big", "z1"), edge("mid", "z2"), edge("small", "z3")]);
  const outcome = (n: number, config?: Record<string, unknown>) => {
    const { state, ran } = runAll(plan(three(config)), "start", { n });
    return { ran: ran.filter((r) => ["big", "mid", "small"].includes(r)), matched: (state.nodes.sw.output as { matched: string }).matched };
  };
  it("sends the run down the first case that is true, and only that one", () => {
    expect(outcome(20)).toEqual({ ran: ["big"], matched: "case_1" });           // both case_1 and case_2 are true: the first wins
    expect(outcome(7)).toEqual({ ran: ["mid"], matched: "case_2" });
  });
  it("sends the run down default when no case is true", () => { expect(outcome(1)).toEqual({ ran: ["small"], matched: "default" }); });
  it("skips the paths it did not take and still finishes", () => {
    const { state } = runAll(plan(three()), "start", { n: 7 });
    expect([state.nodes.big.status, state.nodes.mid.status, state.nodes.small.status, state.status]).toEqual(["skipped", "succeeded", "skipped", "succeeded"]);
  });
  it("uses only the cases that are filled in", () => { expect(outcome(7, { case_1: "trigger.n > 100" })).toEqual({ ran: ["small"], matched: "default" }); });
  it("is refused when it has no first case, a broken expression, a condition on its connections or an output it does not have", () => {
    const codes = (g: GraphInput) => { const r = compilePlan(g, defs); return r.ok ? [] : r.issues.filter((i) => i.level === "error").map((i) => i.code); };
    expect(codes(three({}))).toContain("bad_config");
    expect(codes(three({ case_1: "trigger.n >" })).length).toBeGreaterThan(0);
    expect(codes(G([T, sw({ case_1: "true" }), end("x"), end("y")], [edge("start", "sw"), edge("sw", "x", "case_1", "true"), edge("sw", "y", "default")]))).toContain("unsupported_branch");
    expect(codes(G([T, sw({ case_1: "true" }), end("x")], [edge("start", "sw"), edge("sw", "x", "case_6")]))).toContain("unsupported_branch");
  });
});
