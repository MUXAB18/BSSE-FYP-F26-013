/**
 * The editor's data model, free of React so it can be tested. The canvas holds `FlowNode`/`FlowEdge`; the server holds a graph
 * (`GraphDto`). `toFlow` and `fromFlow` convert between them without losing anything the server stores.
 */
export interface Position { x: number; y: number }
export interface GraphNodeDto { id: string; type: string; name: string; version: number; enabled: boolean; config: Record<string, unknown>; inputs: Record<string, string>; position: Position }
export interface GraphEdgeDto { from: string; fromHandle: string; to: string; toHandle: string; condition?: string }
export interface GraphDto { nodes: GraphNodeDto[]; edges: GraphEdgeDto[] }

export interface StepData extends Record<string, unknown> { nodeType: string; name: string; version: number; enabled: boolean; config: Record<string, unknown>; inputs: Record<string, string> }
export interface FlowNode { id: string; type: "step"; position: Position; data: StepData; selected?: boolean }
export interface FlowEdge { id: string; source: string; sourceHandle: string; target: string; targetHandle: string; data?: { condition?: string }; selected?: boolean }

export const edgeKey = (e: { from: string; fromHandle: string; to: string; toHandle: string }) => `${e.from}.${e.fromHandle}>${e.to}.${e.toHandle}`;

export function toFlow(g: { nodes: Partial<GraphNodeDto>[]; edges: Partial<GraphEdgeDto>[] }): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes = g.nodes.map((n): FlowNode => ({
    id: n.id!, type: "step", position: { x: n.position?.x ?? 0, y: n.position?.y ?? 0 },
    data: { nodeType: n.type!, name: n.name ?? n.id!, version: n.version ?? 1, enabled: n.enabled ?? true, config: { ...(n.config ?? {}) }, inputs: { ...(n.inputs ?? {}) } },
  }));
  const edges = g.edges.map((e): FlowEdge => {
    const full = { from: e.from!, fromHandle: e.fromHandle ?? "default", to: e.to!, toHandle: e.toHandle ?? "in" };
    return { id: edgeKey(full), source: full.from, sourceHandle: full.fromHandle, target: full.to, targetHandle: full.toHandle, ...(e.condition ? { data: { condition: e.condition } } : {}) };
  });
  return { nodes, edges };
}

export function fromFlow(nodes: FlowNode[], edges: FlowEdge[]): GraphDto {
  return {
    nodes: nodes.map((n) => ({ id: n.id, type: n.data.nodeType, name: n.data.name.trim() || n.id, version: n.data.version, enabled: n.data.enabled, config: n.data.config, inputs: n.data.inputs, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } })),
    edges: edges.map((e) => ({ from: e.source, fromHandle: e.sourceHandle || "default", to: e.target, toHandle: e.targetHandle || "in", ...(e.data?.condition ? { condition: e.data.condition } : {}) })),
  };
}

/** Stable text of the parts the server stores, so "unsaved changes" ignores selection and other canvas state. */
export const fingerprint = (nodes: FlowNode[], edges: FlowEdge[]): string => JSON.stringify(fromFlow(nodes, edges));

/** A unique node id from a type: "data.filter" becomes "filter", "filter_2", ... Ids are lowercase snake case, at most 40 characters. */
export function newNodeId(type: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = (type.split(".").pop() ?? "node").toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "n").slice(0, 34) || "node";
  if (!used.has(base)) return base;
  for (let i = 2; i < 10_000; i++) { const id = `${base}_${i}`; if (!used.has(id)) return id; }
  return `${base}_${Date.now() % 100000}`;
}

/** Copies nodes (and the connections between them) under new ids, offset so the copies are visible. */
export function duplicateNodes(nodes: FlowNode[], edges: FlowEdge[], ids: readonly string[], offset: Position = { x: 40, y: 40 }): { nodes: FlowNode[]; edges: FlowEdge[]; map: Record<string, string> } {
  const taken = new Set(nodes.map((n) => n.id)), map: Record<string, string> = {}, out: FlowNode[] = [];
  for (const n of nodes) {
    if (!ids.includes(n.id)) continue;
    const id = newNodeId(n.data.nodeType, taken); taken.add(id); map[n.id] = id;
    out.push({ id, type: "step", position: { x: n.position.x + offset.x, y: n.position.y + offset.y }, data: { ...n.data, name: `${n.data.name} (copy)`, config: structuredClone(n.data.config), inputs: { ...n.data.inputs } } });
  }
  const copies = edges.filter((e) => map[e.source] && map[e.target]).map((e): FlowEdge => {
    const f = { from: map[e.source], fromHandle: e.sourceHandle, to: map[e.target], toHandle: e.targetHandle };
    return { ...e, id: edgeKey(f), source: f.from, target: f.to, selected: false };
  });
  return { nodes: out, edges: copies, map };
}

/** Left-to-right layers by longest path from the nodes with no incoming connection. A connection back (a loop) is ignored for layering. */
export function autoLayout(nodes: FlowNode[], edges: FlowEdge[], gap: Position = { x: 280, y: 130 }): FlowNode[] {
  const ids = new Set(nodes.map((n) => n.id)), out = new Map<string, string[]>(), indeg = new Map<string, number>();
  for (const n of nodes) { out.set(n.id, []); indeg.set(n.id, 0); }
  for (const e of edges) if (ids.has(e.source) && ids.has(e.target) && e.source !== e.target) { out.get(e.source)!.push(e.target); indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1); }
  const layer = new Map<string, number>(), queue = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id), left = new Map(indeg);
  for (const id of queue) layer.set(id, 0);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    for (const to of out.get(id) ?? []) {
      layer.set(to, Math.max(layer.get(to) ?? 0, (layer.get(id) ?? 0) + 1));
      left.set(to, (left.get(to) ?? 1) - 1);
      if (left.get(to) === 0) queue.push(to);
    }
  }
  for (const n of nodes) if (!layer.has(n.id)) layer.set(n.id, 0);   // inside a cycle: keep it in the first column
  const rows = new Map<number, number>();
  return nodes.map((n) => {
    const l = layer.get(n.id) ?? 0, row = rows.get(l) ?? 0; rows.set(l, row + 1);
    return { ...n, position: { x: l * gap.x, y: row * gap.y } };
  });
}

// ---- undo / redo --------------------------------------------------------------------------------------------------------
export interface Snapshot { nodes: FlowNode[]; edges: FlowEdge[] }
export interface History { past: Snapshot[]; present: Snapshot; future: Snapshot[] }
export const HISTORY_LIMIT = 100;
const strip = (s: Snapshot): Snapshot => ({ nodes: s.nodes.map((n) => ({ ...n, selected: false })), edges: s.edges.map((e) => ({ ...e, selected: false })) });
export const newHistory = (s: Snapshot): History => ({ past: [], present: strip(s), future: [] });
/** Records a new state. Does nothing when only selection changed. */
export function record(h: History, next: Snapshot): History {
  const n = strip(next);
  if (fingerprint(n.nodes, n.edges) === fingerprint(h.present.nodes, h.present.edges)) return { ...h, present: n };
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: n, future: [] };
}
/** Replaces the current state without adding an undo step: used while someone is still typing in one field. */
export const amend = (h: History, next: Snapshot): History => ({ ...h, present: strip(next) });
export function undo(h: History): History { const p = h.past.at(-1); return p ? { past: h.past.slice(0, -1), present: p, future: [h.present, ...h.future] } : h; }
export function redo(h: History): History { const f = h.future[0]; return f ? { past: [...h.past, h.present], present: f, future: h.future.slice(1) } : h; }

// ---- validation display -------------------------------------------------------------------------------------------------
export interface IssueLike { level: "error" | "warning"; message: string; nodeId: string | null; edgeId: string | null; code?: string }
export function issuesByNode(issues: IssueLike[]): Record<string, { errors: number; warnings: number }> {
  const m: Record<string, { errors: number; warnings: number }> = {};
  for (const i of issues) { if (!i.nodeId) continue; const c = (m[i.nodeId] ??= { errors: 0, warnings: 0 }); if (i.level === "error") c.errors++; else c.warnings++; }
  return m;
}

/** Expressions a node can use to read what ran before it: the trigger payload, and the outputs of nodes upstream of it. */
export function upstreamIds(nodeId: string, edges: readonly { source: string; target: string }[]): string[] {
  const seen = new Set<string>(), stack = [nodeId];
  while (stack.length) { const cur = stack.pop()!; for (const e of edges) if (e.target === cur && !seen.has(e.source) && e.source !== nodeId) { seen.add(e.source); stack.push(e.source); } }
  return [...seen];
}

/** Which library group a node type belongs to. Groups come from the type's own prefix, so a new registered type lands somewhere sensible. */
export const LIBRARY_GROUPS = ["Triggers", "Logic", "Data", "Approval", "SialTrace", "End"] as const;
export type LibraryGroup = (typeof LIBRARY_GROUPS)[number];
export function groupOf(type: string, category: string): LibraryGroup {
  if (category === "trigger") return "Triggers";
  if (category === "terminal") return "End";
  if (category === "approval") return "Approval";
  if (type.startsWith("control.") ) return "Logic";
  if (type.startsWith("data.")) return "Data";
  return "SialTrace";
}

const isId = /^[a-z][a-z0-9_]{0,39}$/;
export function idProblem(id: string, taken: readonly string[]): string | null {
  if (!isId.test(id)) return "Use lowercase letters, digits and underscores, starting with a letter (40 at most)";
  return taken.includes(id) ? "Another step already has this id" : null;
}
const swap = (text: string, from: string, to: string) => text.replace(new RegExp(`\\bnodes\\.${from}\\b`, "g"), `nodes.${to}`);
const swapDeep = (v: unknown, from: string, to: string): unknown => (typeof v === "string" ? swap(v, from, to) : Array.isArray(v) ? v.map((x) => swapDeep(x, from, to)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swapDeep(x, from, to)])) : v);
/** Changes a node's id everywhere it is used: connections, input mappings, edge conditions and expressions in settings. */
export function renameNode(nodes: FlowNode[], edges: FlowEdge[], from: string, to: string): Snapshot {
  const nn = nodes.map((n): FlowNode => ({ ...n, id: n.id === from ? to : n.id, data: { ...n.data, config: swapDeep(n.data.config, from, to) as Record<string, unknown>, inputs: Object.fromEntries(Object.entries(n.data.inputs).map(([k, v]) => [k, swap(v, from, to)])) } }));
  const ee = edges.map((e): FlowEdge => {
    const f = { from: e.source === from ? to : e.source, fromHandle: e.sourceHandle, to: e.target === from ? to : e.target, toHandle: e.targetHandle };
    return { ...e, id: edgeKey(f), source: f.from, target: f.to, ...(e.data?.condition ? { data: { condition: swap(e.data.condition, from, to) } } : {}) };
  });
  return { nodes: nn, edges: ee };
}
