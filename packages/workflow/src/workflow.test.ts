import { describe, expect, it } from "vitest";
import { advance, begin, compilePlan, defaultRegistry, evalExpr, ExprError, validateGraph, type Command, type ExecState, type Event, type GraphDef, type Plan } from "./index";
import { z } from "zod";

const reg = defaultRegistry();
reg.register({ type: "act", label: "Act", category: "action", ports: ["default"], configSchema: z.object({ expr: z.string().optional(), connectionId: z.string().optional() }).passthrough(), sideEffect: "external", permission: "reports.approve", exprFields: ["expr"], timeoutMs: 1000, maxAttempts: 3 });

const n = (id: string, type = "act", config: Record<string, unknown> = {}) => ({ id, type, config });
const e = (from: string, to: string, port = "default", condition?: string) => ({ from, to, port, ...(condition ? { condition } : {}) });
const plan = (g: GraphDef): Plan => { const r = compilePlan(g, reg); if (!r.ok) throw new Error(JSON.stringify(r.issues)); return r.plan; };

describe("expressions", () => {
  const ctx = { trigger: { mode: "auto_send", qty: 40, tags: ["a", "b"] }, nodes: { v: { output: { passed: true } } } };
  it("evaluates comparisons, logic, paths and functions", () => {
    expect(evalExpr('trigger.mode == "auto_send" && nodes.v.output.passed', ctx)).toBe(true);
    expect(evalExpr("trigger.qty * 2 + 1 > 80", ctx)).toBe(true);
    expect(evalExpr('"b" in trigger.tags', ctx)).toBe(true);
    expect(evalExpr("len(trigger.tags) == 2 && coalesce(trigger.missing, 7) == 7", ctx)).toBe(true);
    expect(evalExpr("trigger.nope.deeper", ctx)).toBe(null);
  });
  it("is safe: no prototype access, bounded, rejects junk", () => {
    expect(() => evalExpr("trigger.__proto__", ctx)).toThrow(ExprError);
    expect(() => evalExpr("constructor.prototype", ctx)).toThrow(ExprError);
    expect(() => evalExpr("process.exit(1)", ctx)).toThrow(ExprError);
    expect(() => evalExpr("1 / 0", ctx)).toThrow(/zero/);
    expect(() => evalExpr("1 +", ctx)).toThrow(ExprError);
    expect(() => evalExpr("a".repeat(600), ctx)).toThrow(/longer/);
    expect(() => evalExpr(Array(150).fill("1").join("+"), ctx)).toThrow(/complex/);
    expect(evalExpr("toString", {})).toBe(null);                          // inherited members are not readable
  });
});

describe("validation", () => {
  const ok: GraphDef = { nodes: [n("t", "trigger"), n("a")], edges: [e("t", "a")] };
  it("accepts a simple graph", () => expect(validateGraph(ok, reg).ok).toBe(true));
  const codes = (g: unknown, ctx = {}) => validateGraph(g, reg, ctx).issues.map((i) => i.code);
  it("finds structural errors", () => {
    expect(codes({ nodes: [n("t", "trigger"), n("a"), n("b")], edges: [e("t", "a"), e("a", "b"), e("b", "a")] })).toContain("cycle");
    expect(codes({ nodes: [n("t", "trigger"), n("a"), n("x")], edges: [e("t", "a")] })).toContain("unreachable");
    expect(codes({ nodes: [n("a")], edges: [] })).toContain("trigger_count");
    expect(codes({ nodes: [n("t", "trigger"), n("a"), n("b"), n("c")], edges: [e("t", "a"), e("t", "b"), e("a", "c"), e("b", "c")] })).toContain("needs_join");
    expect(codes({ nodes: [n("t", "trigger"), n("a", "nope")], edges: [e("t", "a")] })).toContain("unknown_type");
    expect(codes({ nodes: [n("t", "trigger"), n("a")], edges: [e("t", "a", "wat")] })).toContain("bad_port");
  });
  it("checks expressions and references", () => {
    expect(codes({ nodes: [n("t", "trigger"), n("a", "act", { expr: "1 +" })], edges: [e("t", "a")] })).toContain("bad_expression");
    expect(codes({ nodes: [n("t", "trigger"), n("a", "act", { expr: "nodes.b.output.x" }), n("b")], edges: [e("t", "a"), e("t", "b")] })).toContain("not_upstream");
    expect(codes({ nodes: [n("t", "trigger"), n("a", "act", { expr: "secrets.key" })], edges: [e("t", "a")] })).toContain("bad_reference");
  });
  it("enforces org and permission context and limits", () => {
    const g = { nodes: [n("t", "trigger"), n("a", "act", { connectionId: "other-org" })], edges: [e("t", "a")] };
    expect(codes(g, { hasConnection: () => false })).toContain("unknown_connection");
    expect(codes(g, { mayUse: () => false })).toContain("not_permitted");
    const many = { nodes: [n("t", "trigger"), ...Array.from({ length: 11 }, (_, i) => n(`x${i}`))], edges: Array.from({ length: 11 }, (_, i) => e("t", `x${i}`)) };
    expect(codes(many)).toContain("too_parallel");
    expect(validateGraph({ nodes: [], edges: [] }, reg).ok).toBe(false);
    expect(validateGraph("garbage", reg).ok).toBe(false);
  });
  it("plan hash ignores canvas position but not config", () => {
    const a = plan({ nodes: [n("t", "trigger"), { ...n("a"), ui: { x: 1, y: 2 } }], edges: [e("t", "a")] });
    const b = plan({ nodes: [n("t", "trigger"), { ...n("a"), ui: { x: 99, y: 5 } }], edges: [e("t", "a")] });
    const c = plan({ nodes: [n("t", "trigger"), n("a", "act", { expr: "1" })], edges: [e("t", "a")] });
    expect(a.hash).toBe(b.hash); expect(a.hash).not.toBe(c.hash);
  });
});

/** Runs a plan to the end with a trivial "all nodes succeed" runtime. Returns the order nodes ran in. */
function runAll(p: Plan, outputs: Record<string, unknown> = {}, fail: string[] = []) {
  let { state, commands } = begin(p, { mode: "auto_send" });
  const ran: string[] = [];
  const queue = commands.filter((c): c is Extract<Command, { kind: "run_node" }> => c.kind === "run_node").map((c) => c.nodeId);
  let finished = commands.find((c) => c.kind === "finish");
  while (queue.length) {
    const id = queue.shift()!; ran.push(id);
    state = advance(p, state, { type: "node_started", nodeId: id }).state;
    const r = advance(p, state, fail.includes(id) ? { type: "node_failed", nodeId: id, error: "boom" } : { type: "node_succeeded", nodeId: id, output: (outputs[id] ?? { ok: true }) as never });
    state = r.state;
    for (const c of r.commands) { if (c.kind === "run_node") queue.push(c.nodeId); else finished = c; }
  }
  return { state, ran, finished };
}

describe("interpreter", () => {
  it("runs a branch and skips the other side", () => {
    const p = plan({ nodes: [n("t", "trigger"), n("br", "control.branch", { expr: 'trigger.mode == "auto_send"' }), n("send"), n("review")], edges: [e("t", "br"), e("br", "send", "true"), e("br", "review", "false")] });
    const r = runAll(p);
    expect(r.ran).toEqual(["br", "send"]);
    expect(r.state.nodes.review.status).toBe("skipped");
    expect(r.state.status).toBe("succeeded");
  });
  it("runs parallel branches and joins them", () => {
    const p = plan({ nodes: [n("t", "trigger"), n("a"), n("b"), n("j", "control.join", { mode: "all" }), n("z")], edges: [e("t", "a"), e("t", "b"), e("a", "j"), e("b", "j"), e("j", "z")] });
    const r = runAll(p);
    expect(r.ran.slice(0, 2).sort()).toEqual(["a", "b"]);
    expect(r.ran.indexOf("z")).toBeGreaterThan(r.ran.indexOf("a"));
    expect(r.ran.indexOf("z")).toBeGreaterThan(r.ran.indexOf("b"));
    expect(r.state.status).toBe("succeeded");
  });
  it("an 'all' join is skipped when one side was not taken; an 'any' join still runs", () => {
    const base = (mode: string) => plan({ nodes: [n("t", "trigger"), n("br", "control.branch", { expr: "false" }), n("a"), n("b"), n("j", "control.join", { mode }), n("z")], edges: [e("t", "br"), e("br", "a", "true"), e("br", "b", "false"), e("a", "j"), e("b", "j"), e("j", "z")] });
    expect(runAll(base("all")).state.nodes.z.status).toBe("skipped");
    expect(runAll(base("any")).state.nodes.z.status).toBe("succeeded");
  });
  it("edge conditions read upstream outputs", () => {
    const p = plan({ nodes: [n("t", "trigger"), n("v"), n("send"), n("hold")], edges: [e("t", "v"), e("v", "send", "default", "nodes.v.output.passed"), e("v", "hold", "default", "!nodes.v.output.passed")] });
    expect(runAll(p, { v: { passed: false } }).ran).toEqual(["v", "hold"]);
    expect(runAll(p, { v: { passed: true } }).ran).toEqual(["v", "send"]);
  });
  it("a failure with no handler fails the execution; on_error handles it", () => {
    const p1 = plan({ nodes: [n("t", "trigger"), n("a"), n("b")], edges: [e("t", "a"), e("a", "b")] });
    const r1 = runAll(p1, {}, ["a"]);
    expect(r1.state.status).toBe("failed"); expect(r1.state.nodes.b.status).toBe("cancelled");
    const p2 = plan({ nodes: [n("t", "trigger"), n("a"), n("b"), n("alert")], edges: [e("t", "a"), e("a", "b"), e("a", "alert", "on_error")] });
    const r2 = runAll(p2, {}, ["a"]);
    expect(r2.state.status).toBe("succeeded"); expect(r2.ran).toEqual(["a", "alert"]); expect(r2.state.nodes.b.status).toBe("skipped");
  });
  it("a broken routing expression fails the node, not the process", () => {
    const p = plan({ nodes: [n("t", "trigger"), n("a"), n("b")], edges: [e("t", "a"), e("a", "b", "default", "1 / nodes.a.output.zero")] });
    const r = runAll(p, { a: { zero: 0 } });
    expect(r.state.status).toBe("failed"); expect(r.state.nodes.a.error).toMatch(/Routing failed/);
  });
  it("cancel stops everything, and late events are ignored", () => {
    const p = plan({ nodes: [n("t", "trigger"), n("a"), n("b")], edges: [e("t", "a"), e("a", "b")] });
    const s = begin(p, {}).state;
    const c = advance(p, s, { type: "cancel" });
    expect(c.state.status).toBe("cancelled");
    expect(advance(p, c.state, { type: "node_succeeded", nodeId: "a" }).changed).toBe(false);
  });
  it("is idempotent: a repeated result changes nothing and queues nothing", () => {
    const p = plan({ nodes: [n("t", "trigger"), n("a"), n("b")], edges: [e("t", "a"), e("a", "b")] });
    const s0 = begin(p, {}).state;
    const s1 = advance(p, s0, { type: "node_started", nodeId: "a" }).state;
    const first = advance(p, s1, { type: "node_succeeded", nodeId: "a", output: { x: 1 } });
    const again = advance(p, first.state, { type: "node_succeeded", nodeId: "a", output: { x: 2 } });
    expect(first.commands).toEqual([{ kind: "run_node", nodeId: "b" }]);
    expect(again.changed).toBe(false); expect(again.commands).toEqual([]);
    expect(again.state.nodes.a.output).toEqual({ x: 1 });
  });
  it("a waiting node (approval) keeps the execution open until it resumes", () => {
    const p = plan({ nodes: [n("t", "trigger"), n("ap", "approval"), n("send"), n("drop")], edges: [e("t", "ap"), e("ap", "send", "approved"), e("ap", "drop", "rejected")] });
    let s = begin(p, {}).state;
    s = advance(p, s, { type: "node_waiting", nodeId: "ap" }).state;
    expect(s.status).toBe("running");
    const r = advance(p, s, { type: "node_succeeded", nodeId: "ap", ports: ["approved"] });
    expect(r.commands).toEqual([{ kind: "run_node", nodeId: "send" }]);
    expect(r.state.nodes.drop.status).toBe("skipped");
  });
});

/** Seeded random simulation: duplicates, reordering and replays of events must never change the outcome. */
describe("fault simulation", () => {
  const rng = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const g: GraphDef = { nodes: [n("t", "trigger"), n("a"), n("b"), n("c"), n("br", "control.branch", { expr: "true" }), n("j", "control.join", { mode: "all" }), n("x"), n("y"), n("z")], edges: [e("t", "a"), e("t", "b"), e("a", "j"), e("b", "j"), e("j", "br"), e("br", "x", "true"), e("br", "y", "false"), e("x", "z"), e("t", "c")] };
  const p = plan(g);
  it("every node's effect is requested exactly once however events are duplicated or replayed", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      let { state, commands } = begin(p, {});
      const requested: string[] = [];
      const pending: Event[] = [];
      const note = (cs: Command[]) => { for (const c of cs) if (c.kind === "run_node") { requested.push(c.nodeId); pending.push({ type: "node_succeeded", nodeId: c.nodeId, output: {} }); } };
      note(commands);
      let guard = 0;
      while (pending.length && guard++ < 500) {
        const i = Math.floor(r() * pending.length);
        const ev = pending[i];
        if (r() < 0.6) pending.splice(i, 1);                           // sometimes the event stays and is delivered again later
        if (r() < 0.2) pending.push(ev);                               // sometimes a duplicate appears
        const res = advance(p, state, ev); state = res.state; note(res.commands);
      }
      expect(new Set(requested).size).toBe(requested.length);           // never asked twice
      expect(state.status).toBe("succeeded");
      expect(state.nodes.y.status).toBe("skipped"); expect(state.nodes.z.status).toBe("succeeded");
    }
  });
});
