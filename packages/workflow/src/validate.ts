import { compile, ExprError, pathsOf } from "./expr";
import { edgeId, graphSchema, LIMITS, type GraphDef } from "./definition";
import { JOIN_TYPE, TRIGGER_TYPE, joinConfig, type Registry } from "./registry";

export interface Issue { level: "error" | "warning"; code: string; message: string; nodeId?: string }
export interface ValidationContext {
  /** Does this connection id exist in the workflow's own organisation? Omit to skip the check. */
  hasConnection?: (id: string) => boolean;
  /** Is the publisher allowed to use nodes needing this permission? Omit to skip the check. */
  mayUse?: (permission: string) => boolean;
}

/** Pure check of a workflow graph. Never throws on bad input: everything wrong comes back as an issue. */
export function validateGraph(input: unknown, registry: Registry, ctx: ValidationContext = {}): { ok: boolean; issues: Issue[]; graph?: GraphDef } {
  const issues: Issue[] = [];
  const add = (level: Issue["level"], code: string, message: string, nodeId?: string) => issues.push({ level, code, message, ...(nodeId ? { nodeId } : {}) });

  const parsed = graphSchema.safeParse(input);
  if (!parsed.success) {
    for (const i of parsed.error.issues) add("error", "schema", `${i.path.join(".") || "graph"}: ${i.message}`);
    return { ok: false, issues };
  }
  const g = parsed.data;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  if (byId.size !== g.nodes.length) add("error", "duplicate_node", "Two nodes have the same id");

  // nodes: known type, valid config, expressions compile, connections and permissions
  for (const n of g.nodes) {
    const spec = registry.get(n.type);
    if (!spec) { add("error", "unknown_type", `Unknown node type ${n.type}`, n.id); continue; }
    const c = spec.configSchema.safeParse(n.config);
    if (!c.success) for (const i of c.error.issues) add("error", "bad_config", `${i.path.join(".") || "config"}: ${i.message}`, n.id);
    for (const f of spec.exprFields ?? []) {
      const v = (n.config as Record<string, unknown>)[f];
      if (typeof v !== "string") continue;
      try { compile(v); } catch (e) { add("error", "bad_expression", `${f}: ${e instanceof ExprError ? e.message : "invalid"}`, n.id); }
    }
    const conn = (n.config as Record<string, unknown>).connectionId;
    if (typeof conn === "string" && ctx.hasConnection && !ctx.hasConnection(conn)) add("error", "unknown_connection", "That connection does not exist in this organisation", n.id);
    if (spec.permission && ctx.mayUse && !ctx.mayUse(spec.permission)) add("error", "not_permitted", `You may not use ${spec.label} (needs ${spec.permission})`, n.id);
  }

  // exactly one trigger, with nothing leading into it
  const triggers = g.nodes.filter((n) => n.type === TRIGGER_TYPE);
  if (triggers.length !== 1) add("error", "trigger_count", `A workflow needs exactly one trigger, found ${triggers.length}`);
  const entry = triggers[0]?.id;

  // edges
  const seen = new Set<string>();
  const out = new Map<string, string[]>(), incoming = new Map<string, number>();
  const perPort = new Map<string, number>();
  for (const e of g.edges) {
    const id = edgeId(e);
    if (seen.has(id)) add("error", "duplicate_edge", `Duplicate connection ${id}`); seen.add(id);
    const from = byId.get(e.from), to = byId.get(e.to);
    if (!from || !to) { add("error", "dangling_edge", `Connection ${id} points at a missing node`); continue; }
    if (e.from === e.to) add("error", "self_edge", "A node cannot connect to itself", e.from);
    const fs = registry.get(from.type);
    if (fs && e.port !== "on_error" && !fs.ports.includes(e.port)) add("error", "bad_port", `${from.id} has no output "${e.port}" (has ${fs.ports.join(", ") || "none"})`, from.id);
    if (e.port === "on_error" && fs?.category === "control") add("warning", "on_error_control", "Control nodes do not fail, so this error path never runs", from.id);
    if (to.type === TRIGGER_TYPE) add("error", "into_trigger", "Nothing may lead into the trigger", to.id);
    if (e.condition) {
      try {
        const ast = compile(e.condition);
        for (const p of pathsOf(ast)) if (!["trigger", "nodes"].includes(String(p[0]))) add("error", "bad_reference", `Condition reads "${p[0]}". Use trigger or nodes.<id>.output`, e.from);
      } catch (x) { add("error", "bad_expression", `Condition on ${id}: ${x instanceof ExprError ? x.message : "invalid"}`, e.from); }
    }
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e.to);
    incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
    const key = `${e.from}:${e.port}`; perPort.set(key, (perPort.get(key) ?? 0) + 1);
  }
  for (const [key, n] of perPort) if (n > LIMITS.parallel) add("error", "too_parallel", `${key} fans out to ${n} nodes (limit ${LIMITS.parallel})`, key.split(":")[0]);

  // joins and fan-in
  for (const n of g.nodes) {
    const inc = incoming.get(n.id) ?? 0;
    if (n.type === JOIN_TYPE) {
      const c = joinConfig.safeParse(n.config);
      if (inc < 2) add("error", "join_inputs", "A join needs at least two incoming connections", n.id);
      if (c.success && c.data.mode === "n_of" && c.data.n! > inc) add("error", "join_n", `n_of ${c.data.n} but only ${inc} inputs`, n.id);
    } else if (n.type !== TRIGGER_TYPE) {
      if (inc === 0) add("error", "no_input", "Nothing leads into this node", n.id);
      if (inc > 1) add("error", "needs_join", "More than one connection leads in. Put a Join node in front of it", n.id);
    }
  }

  // cycle check (Kahn) and reachability from the trigger
  const indeg = new Map(g.nodes.map((n) => [n.id, 0]));
  for (const e of g.edges) if (byId.has(e.from) && byId.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const queue = [...indeg].filter(([, d]) => d === 0).map(([id]) => id);
  let visited = 0;
  while (queue.length) { const id = queue.pop()!; visited++; for (const t of out.get(id) ?? []) { indeg.set(t, indeg.get(t)! - 1); if (indeg.get(t) === 0) queue.push(t); } }
  if (visited !== g.nodes.length) add("error", "cycle", "The workflow loops back on itself. Only acyclic workflows are supported");
  if (entry) {
    const reach = new Set<string>([entry]), stack = [entry];
    while (stack.length) for (const t of out.get(stack.pop()!) ?? []) if (!reach.has(t)) { reach.add(t); stack.push(t); }
    for (const n of g.nodes) if (!reach.has(n.id)) add("error", "unreachable", "The trigger can never reach this node", n.id);
  }

  // data references must point at upstream nodes
  if (!issues.some((i) => i.code === "cycle") && entry) {
    const anc = ancestors(g, entry);
    for (const n of g.nodes) {
      const spec = registry.get(n.type);
      const exprs = (spec?.exprFields ?? []).map((f) => (n.config as Record<string, unknown>)[f]).filter((v): v is string => typeof v === "string");
      for (const src of exprs) {
        let paths: (string | number)[][] = [];
        try { paths = pathsOf(compile(src)); } catch { continue; }
        for (const p of paths) {
          if (!["trigger", "nodes"].includes(String(p[0]))) { add("error", "bad_reference", `Expression reads "${p[0]}". Use trigger or nodes.<id>.output`, n.id); continue; }
          if (p[0] === "nodes" && typeof p[1] === "string" && !anc.get(n.id)?.has(p[1])) add("error", "not_upstream", `Reads nodes.${p[1]}, which does not run before this node`, n.id);
        }
      }
    }
  }
  return { ok: !issues.some((i) => i.level === "error"), issues, graph: g };
}

function ancestors(g: GraphDef, entry: string): Map<string, Set<string>> {
  const preds = new Map<string, string[]>();
  for (const e of g.edges) (preds.get(e.to) ?? preds.set(e.to, []).get(e.to)!).push(e.from);
  const memo = new Map<string, Set<string>>();
  const visit = (id: string): Set<string> => {
    const hit = memo.get(id); if (hit) return hit;
    const s = new Set<string>();
    memo.set(id, s);
    for (const p of preds.get(id) ?? []) { s.add(p); for (const a of visit(p)) s.add(a); }
    return s;
  };
  for (const n of g.nodes) visit(n.id);
  void entry;
  return memo;
}
