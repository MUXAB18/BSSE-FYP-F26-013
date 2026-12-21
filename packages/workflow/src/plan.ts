import { createHash } from "node:crypto";
import { canonical } from "./canonical";
import { edgeId, type GraphDef } from "./definition";
import { joinConfig, loopConfig, NODE } from "./builtins";
import type { DefinitionRegistry, NodeCategory, RetryPolicy, SideEffect } from "./registry";
import type { Schema } from "./schema";
import { isLoopBack, validateGraph, type Issue, type ValidationContext } from "./validate";

export interface PlanEdge { id: string; from: string; fromHandle: string; to: string; toHandle: string; condition?: string; /** The "again" connection of a Repeat node. */ back: boolean }
export interface PlanNode {
  id: string; type: string; name: string; version: number; category: NodeCategory; enabled: boolean;
  /** Config after the node type's schema applied its defaults. */
  config: Record<string, unknown>;
  /** Input field -> expression. */
  inputs: Record<string, string>;
  inputSchema: Schema; outputSchema: Schema;
  /** Incoming and outgoing connection ids. Loop-back connections are listed too (see `back` on the edge). */
  in: string[]; out: string[];
  join?: { mode: "all" | "any" | "n_of"; n?: number };
  loop?: { maxIterations: number };
  timeoutMs: number; retry: RetryPolicy; sideEffect: SideEffect; permission?: string; execution: "engine" | "handler"; onAmbiguous?: "retry" | "hold";
}
/**
 * What the engine runs. Built once when a version is published, stored with it, and never changed.
 * `layers` are groups of nodes that never depend on each other: everything in one layer may run at the same time.
 */
export interface Plan {
  v: 2;
  /** Enabled triggers. An execution starts at exactly one of them. */
  entries: string[];
  /** A valid order to visit nodes in (dependencies first). */
  order: string[];
  layers: string[][];
  nodes: Record<string, PlanNode>;
  edges: Record<string, PlanEdge>;
  /** End nodes. */
  terminals: string[];
  /** For every node that chooses a path: which nodes can only be reached through each of its outputs. */
  branches: Record<string, Record<string, string[]>>;
  /** Places where one output starts several nodes at once. */
  fanOuts: { from: string; handle: string; targets: string[] }[];
  loops: { node: string; maxIterations: number; backTo: string[] }[];
  hash: string;
}

export function compilePlan(input: unknown, defs: DefinitionRegistry, ctx: ValidationContext = {}): { ok: true; plan: Plan; issues: Issue[] } | { ok: false; issues: Issue[] } {
  const r = validateGraph(input, defs, ctx);
  if (!r.ok || !r.graph) return { ok: false, issues: r.issues };
  return { ok: true, plan: buildPlan(r.graph, defs), issues: r.issues };
}

function buildPlan(g: GraphDef, defs: DefinitionRegistry): Plan {
  const nodes: Record<string, PlanNode> = {}, edges: Record<string, PlanEdge> = {};
  for (const n of g.nodes) {
    const d = defs.get(n.type)!;
    const config = d.config.parse(n.config) as Record<string, unknown>;
    const node: PlanNode = {
      id: n.id, type: n.type, name: n.name, version: n.version, category: d.category, enabled: n.enabled, config, inputs: n.inputs,
      inputSchema: d.input, outputSchema: defs.outputOf(n.type, config), in: [], out: [],
      timeoutMs: d.timeoutMs, retry: d.retry, sideEffect: d.sideEffect, execution: d.execution,
      ...(d.permission ? { permission: d.permission } : {}), ...(d.onAmbiguous ? { onAmbiguous: d.onAmbiguous } : {}),
    };
    if (n.type === NODE.join) { const c = joinConfig.parse(config); node.join = { mode: c.mode, ...(c.n ? { n: c.n } : {}) }; }
    if (n.type === NODE.loop) node.loop = { maxIterations: loopConfig.parse(config).maxIterations };
    nodes[n.id] = node;
  }
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  for (const e of g.edges) {
    const id = edgeId(e);
    edges[id] = { id, from: e.from, fromHandle: e.fromHandle, to: e.to, toHandle: e.toHandle, ...(e.condition ? { condition: e.condition } : {}), back: isLoopBack(e, byId.get(e.from)) };
    nodes[e.from].out.push(id); nodes[e.to].in.push(id);
  }
  const fwd = (id: string) => nodes[id].out.map((e) => edges[e]).filter((e) => !e.back);

  // topological order and depth (longest path from a trigger), ignoring loop-back connections
  const indeg = new Map(Object.keys(nodes).map((id) => [id, nodes[id].in.filter((e) => !edges[e].back).length]));
  const ready = [...indeg].filter(([, d]) => d === 0).map(([id]) => id).sort();
  const order: string[] = [], depth = new Map<string, number>(ready.map((id) => [id, 0]));
  while (ready.length) {
    const id = ready.shift()!; order.push(id);
    for (const e of fwd(id)) {
      depth.set(e.to, Math.max(depth.get(e.to) ?? 0, depth.get(id)! + 1));
      indeg.set(e.to, indeg.get(e.to)! - 1);
      if (indeg.get(e.to) === 0) { ready.push(e.to); ready.sort(); }
    }
  }
  const layers: string[][] = [];
  for (const id of order) (layers[depth.get(id)!] ??= []).push(id);

  const reachFrom = (start: string): Set<string> => { const s = new Set<string>(), st = [start]; while (st.length) for (const e of fwd(st.pop()!)) if (!s.has(e.to)) { s.add(e.to); st.push(e.to); } return s; };
  const branches: Plan["branches"] = {};
  for (const n of Object.values(nodes)) {
    if (n.category !== "conditional" && n.category !== "approval") continue;
    const perHandle: Record<string, Set<string>> = {};
    for (const e of fwd(n.id)) { perHandle[e.fromHandle] ??= new Set(); perHandle[e.fromHandle].add(e.to); for (const x of reachFrom(e.to)) perHandle[e.fromHandle].add(x); }
    const handles = Object.keys(perHandle);
    // "only reachable through this output": drop nodes that another output of the same node also reaches (a later join)
    branches[n.id] = Object.fromEntries(handles.map((h) => [h, [...perHandle[h]].filter((x) => handles.every((o) => o === h || !perHandle[o].has(x))).sort()]));
  }
  const fanOuts: Plan["fanOuts"] = [];
  for (const n of Object.values(nodes)) {
    const byHandle = new Map<string, string[]>();
    for (const e of fwd(n.id)) (byHandle.get(e.fromHandle) ?? byHandle.set(e.fromHandle, []).get(e.fromHandle)!).push(e.to);
    for (const [handle, targets] of byHandle) if (targets.length > 1) fanOuts.push({ from: n.id, handle, targets: targets.sort() });
  }
  const loops = Object.values(nodes).filter((n) => n.loop).map((n) => ({ node: n.id, maxIterations: n.loop!.maxIterations, backTo: n.out.map((e) => edges[e]).filter((e) => e.back).map((e) => e.to).sort() }));

  // The hash covers what changes behaviour, not what only changes looks: names and canvas positions are left out.
  const body = {
    v: 2,
    nodes: Object.values(nodes).map((n) => ({ id: n.id, type: n.type, version: n.version, enabled: n.enabled, config: n.config, inputs: n.inputs })).sort((a, b) => a.id.localeCompare(b.id)),
    edges: Object.values(edges).map((e) => ({ id: e.id, condition: e.condition ?? null })).sort((a, b) => a.id.localeCompare(b.id)),
  };
  return {
    v: 2, entries: Object.values(nodes).filter((n) => n.category === "trigger" && n.enabled).map((n) => n.id).sort(),
    order, layers, nodes, edges, terminals: Object.values(nodes).filter((n) => n.category === "terminal").map((n) => n.id).sort(),
    branches, fanOuts, loops, hash: createHash("sha256").update(canonical(body)).digest("hex"),
  };
}

/** The nodes a node waits for (not counting a loop's way back). */
export const dependenciesOf = (plan: Plan, id: string): string[] => plan.nodes[id].in.map((e) => plan.edges[e]).filter((e) => !e.back).map((e) => e.from).sort();

/** Nodes that could run now given the nodes already finished: every dependency done, itself not done. Ignores which branch was taken. */
export function runnableNodes(plan: Plan, done: ReadonlySet<string>): string[] {
  return plan.order.filter((id) => !done.has(id) && plan.nodes[id].enabled && dependenciesOf(plan, id).every((d) => done.has(d))
    && (plan.nodes[id].category !== "trigger" || plan.entries.includes(id)));
}
