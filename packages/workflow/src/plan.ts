import { createHash } from "node:crypto";
import { edgeId, type GraphDef } from "./definition";
import { JOIN_TYPE, TRIGGER_TYPE, joinConfig, type Registry } from "./registry";
import { validateGraph, type Issue } from "./validate";

export interface PlanEdge { id: string; from: string; to: string; port: string; condition?: string }
export interface PlanNode {
  id: string; type: string; config: Record<string, unknown>;
  /** Incoming edge ids. */ in: string[];
  /** Outgoing edge ids. */ out: string[];
  join?: { mode: "all" | "any" | "n_of"; n?: number };
}
/** What the engine runs. Built once when a version is published, stored with it, and never changed. */
export interface Plan { v: 1; entry: string; order: string[]; nodes: Record<string, PlanNode>; edges: Record<string, PlanEdge>; hash: string }

/** JSON with sorted keys, so the same workflow always hashes the same. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export function compilePlan(input: unknown, registry: Registry): { ok: true; plan: Plan; issues: Issue[] } | { ok: false; issues: Issue[] } {
  const r = validateGraph(input, registry);
  if (!r.ok || !r.graph) return { ok: false, issues: r.issues };
  return { ok: true, plan: buildPlan(r.graph), issues: r.issues };
}

function buildPlan(g: GraphDef): Plan {
  const nodes: Record<string, PlanNode> = {}, edges: Record<string, PlanEdge> = {};
  for (const n of g.nodes) {
    const node: PlanNode = { id: n.id, type: n.type, config: n.config, in: [], out: [] };
    if (n.type === JOIN_TYPE) { const c = joinConfig.parse(n.config); node.join = { mode: c.mode, ...(c.n ? { n: c.n } : {}) }; }
    nodes[n.id] = node;
  }
  for (const e of g.edges) {
    const id = edgeId(e);
    edges[id] = { id, from: e.from, to: e.to, port: e.port, ...(e.condition ? { condition: e.condition } : {}) };
    nodes[e.from].out.push(id); nodes[e.to].in.push(id);
  }
  // topological order, ties broken by id so the plan is deterministic
  const indeg = new Map(Object.values(nodes).map((n) => [n.id, n.in.length]));
  const ready = [...indeg].filter(([, d]) => d === 0).map(([id]) => id).sort();
  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift()!; order.push(id);
    for (const eid of nodes[id].out) { const t = edges[eid].to; indeg.set(t, indeg.get(t)! - 1); if (indeg.get(t) === 0) { ready.push(t); ready.sort(); } }
  }
  const entry = g.nodes.find((n) => n.type === TRIGGER_TYPE)!.id;
  // the canvas position is left out of the hash: moving a box must not create a new version
  const body = { v: 1, entry, nodes: g.nodes.map(({ ui: _ui, name: _n, ...n }) => n).sort((a, b) => a.id.localeCompare(b.id)), edges: Object.values(edges).sort((a, b) => a.id.localeCompare(b.id)) };
  return { v: 1, entry, order, nodes, edges, hash: createHash("sha256").update(canonical(body)).digest("hex") };
}
