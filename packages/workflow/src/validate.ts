import { compile, ExprError, inferType, pathsOf } from "./expr";
import { canonical } from "./canonical";
import { edgeId, graphSchema, LIMITS, type EdgeDef, type GraphDef, type GraphInput, type NodeDef } from "./definition";
import { joinConfig, NODE } from "./builtins";
import type { DefinitionRegistry, NodeDefinition } from "./registry";
import { commonObject, incompatible, describe, t, type Schema } from "./schema";

export interface Issue { level: "error" | "warning"; code: string; message: string; nodeId?: string; edgeId?: string }
export interface ValidationContext {
  /** Does this connection id exist in the workflow's own organisation? Omit to skip the check. */
  hasConnection?: (id: string) => boolean;
  /** Is the publisher allowed to use nodes needing this permission? Omit to skip the check. */
  mayUse?: (permission: string) => boolean;
}
export interface ValidationResult { ok: boolean; issues: Issue[]; graph?: GraphDef }

/** The edge a loop uses to go back. It is the only edge allowed to close a cycle. */
export const isLoopBack = (e: Pick<EdgeDef, "fromHandle">, from: Pick<NodeDef, "type"> | undefined) => from?.type === NODE.loop && e.fromHandle === "again";

/** Pure check of a workflow graph. Never throws on bad input: everything wrong comes back as an issue. */
export function validateGraph(input: unknown, defs: DefinitionRegistry, ctx: ValidationContext = {}): ValidationResult {
  const issues: Issue[] = [];
  const add = (level: Issue["level"], code: string, message: string, where: { nodeId?: string; edgeId?: string } = {}) => issues.push({ level, code, message, ...where });

  const parsed = graphSchema.safeParse(input);
  if (!parsed.success) {
    for (const i of parsed.error.issues) add("error", "schema", `${i.path.join(".") || "graph"}: ${i.message}`);
    return { ok: false, issues };
  }
  const g: GraphDef = parsed.data;
  const byId = new Map<string, NodeDef>();
  for (const n of g.nodes) { if (byId.has(n.id)) add("error", "duplicate_node", `Two nodes are called ${n.id}`, { nodeId: n.id }); byId.set(n.id, n); }
  const defOf = (n: NodeDef): NodeDefinition | undefined => defs.get(n.type);
  const parsedConfig = new Map<string, Record<string, unknown>>();

  // ---- nodes: known type, version, config, custom validation, connections, permissions ----
  for (const n of g.nodes) {
    const d = defOf(n);
    if (!d) { add("error", "unknown_type", `Unknown node type ${n.type}`, { nodeId: n.id }); continue; }
    if (n.version < d.compatibleFrom) add("error", "node_version_old", `${n.name} was built for version ${n.version} of ${d.name}, which is no longer supported (oldest ${d.compatibleFrom})`, { nodeId: n.id });
    else if (n.version > d.version) add("error", "node_version_new", `${n.name} needs version ${n.version} of ${d.name}, but this server only has version ${d.version}`, { nodeId: n.id });
    else if (n.version < d.version) add("warning", "node_outdated", `${n.name} uses version ${n.version} of ${d.name}; version ${d.version} is available`, { nodeId: n.id });
    const c = d.config.safeParse(n.config);
    if (!c.success) { for (const i of c.error.issues) add("error", "bad_config", `${n.name}: ${i.path.join(".") || "config"}: ${i.message}`, { nodeId: n.id }); continue; }
    parsedConfig.set(n.id, c.data as Record<string, unknown>);
    for (const note of d.validate?.(c.data as never, { hasConnection: ctx.hasConnection }) ?? []) add(note.level, note.code, `${n.name}: ${note.message}`, { nodeId: n.id });
    const conn = (c.data as Record<string, unknown>).connectionId;
    if (typeof conn === "string" && ctx.hasConnection && !ctx.hasConnection(conn)) add("error", "unknown_connection", `${n.name}: that connection does not exist in this organisation`, { nodeId: n.id });
    if (d.permission && ctx.mayUse && !ctx.mayUse(d.permission)) add("error", "not_permitted", `You may not use ${d.name} (needs ${d.permission})`, { nodeId: n.id });
    if (!n.enabled) add("warning", "disabled_node", `${n.name} is disabled, so it and everything that depends only on it will be skipped`, { nodeId: n.id });
  }

  // ---- triggers ----
  const triggers = g.nodes.filter((n) => defOf(n)?.category === "trigger");
  if (triggers.length === 0) add("error", "missing_trigger", "A workflow needs a trigger");
  if (triggers.length > LIMITS.triggers) add("error", "too_many_triggers", `A workflow may have at most ${LIMITS.triggers} triggers, found ${triggers.length}`);
  if (triggers.length > 0 && !triggers.some((n) => n.enabled)) add("error", "no_enabled_trigger", "Every trigger is disabled, so the workflow can never start");
  const seenTrig = new Map<string, string>();
  for (const n of triggers) {
    const key = `${n.type}:${canonical(parsedConfig.get(n.id) ?? n.config)}`;
    if (seenTrig.has(key)) add("error", "duplicate_trigger", `${n.name} starts the workflow in exactly the same way as ${byId.get(seenTrig.get(key)!)!.name}`, { nodeId: n.id });
    else seenTrig.set(key, n.id);
  }
  const triggerIds = new Set(triggers.map((n) => n.id));

  // ---- connections ----
  const seen = new Set<string>();
  const out = new Map<string, EdgeDef[]>(), inc = new Map<string, EdgeDef[]>();
  const edgeKey = new Map<EdgeDef, string>();
  const perHandle = new Map<string, number>();
  for (const e of g.edges) {
    const id = edgeId(e); edgeKey.set(e, id);
    if (seen.has(id)) add("error", "duplicate_edge", `Duplicate connection ${id}`, { edgeId: id }); seen.add(id);
    const from = byId.get(e.from), to = byId.get(e.to);
    if (!from || !to) { add("error", "missing_node", `Connection ${id} points at a node that does not exist`, { edgeId: id }); continue; }
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    (inc.get(e.to) ?? inc.set(e.to, []).get(e.to)!).push(e);
    const fd = defOf(from), td = defOf(to);
    if (e.from === e.to) add("error", "invalid_connection", "A node cannot connect to itself", { edgeId: id });
    if (triggerIds.has(e.to)) add("error", "invalid_connection", `Nothing may lead into the trigger ${to.name}`, { edgeId: id });
    if (fd) {
      if (fd.category === "terminal") add("error", "invalid_terminal", `${from.name} ends the workflow, so nothing can follow it`, { edgeId: id });
      else if (e.fromHandle === "on_error") { if (fd.execution === "engine") add("error", "unsupported_branch", `${from.name} cannot fail, so it has no error path`, { edgeId: id }); }
      else if (!fd.outputs.includes(e.fromHandle)) add("error", "unsupported_branch", `${from.name} has no output "${e.fromHandle}" (it has ${fd.outputs.join(", ") || "none"})`, { edgeId: id });
      if (e.condition && fd.category === "conditional") add("error", "unsupported_branch", `${from.name} already chooses a path. Put the condition on a different connection`, { edgeId: id });
    }
    if (td && !td.inputs.includes(e.toHandle)) add("error", "invalid_connection", `${to.name} has no input "${e.toHandle}" (it has ${td.inputs.join(", ") || "none"})`, { edgeId: id });
    const key = `${e.from}.${e.fromHandle}`; perHandle.set(key, (perHandle.get(key) ?? 0) + 1);
    if (e.condition) { try { compile(e.condition); } catch (x) { add("error", "bad_expression", `Condition on ${id}: ${x instanceof ExprError ? x.message : "invalid"}`, { edgeId: id }); } }
  }
  for (const [key, count] of perHandle) if (count > LIMITS.parallel) add("error", "too_parallel", `${key} fans out to ${count} nodes (limit ${LIMITS.parallel})`, { nodeId: key.split(".")[0] });

  // ---- fan-in: several arrows into one node need a Join ----
  for (const n of g.nodes) {
    const ins = inc.get(n.id) ?? [], d = defOf(n);
    if (!d || d.category === "trigger") continue;
    if (n.type === NODE.join) {
      const c = joinConfig.safeParse(parsedConfig.get(n.id) ?? n.config);
      if (ins.length < 2) add("error", "join_inputs", `${n.name} needs at least two incoming connections`, { nodeId: n.id });
      if (c.success && c.data.mode === "n_of" && c.data.n! > ins.length) add("error", "join_inputs", `${n.name} waits for ${c.data.n} of its inputs but only has ${ins.length}`, { nodeId: n.id });
    } else {
      if (ins.length === 0) add("error", "no_input", `Nothing leads into ${n.name}`, { nodeId: n.id });
      if (ins.length > 1) add("error", "needs_join", `More than one connection leads into ${n.name}. Put a Join node in front of it`, { nodeId: n.id });
    }
  }

  // ---- loops and cycles. Every cycle must pass through a Repeat node's "again" handle; nothing else may close one. ----
  const loops = g.nodes.filter((n) => n.type === NODE.loop);
  if (loops.length > LIMITS.loops) add("error", "too_many_loops", `A workflow may have at most ${LIMITS.loops} Repeat nodes, found ${loops.length}`);
  const forward = g.edges.filter((e) => byId.has(e.from) && byId.has(e.to) && !isLoopBack(e, byId.get(e.from)));
  const back = g.edges.filter((e) => byId.has(e.from) && byId.has(e.to) && isLoopBack(e, byId.get(e.from)));
  const fOut = new Map<string, string[]>(), fIn = new Map<string, string[]>();
  for (const e of forward) { (fOut.get(e.from) ?? fOut.set(e.from, []).get(e.from)!).push(e.to); (fIn.get(e.to) ?? fIn.set(e.to, []).get(e.to)!).push(e.from); }
  const indeg = new Map(g.nodes.map((n) => [n.id, fIn.get(n.id)?.length ?? 0]));
  const topo: string[] = [], q = [...indeg].filter(([, d]) => d === 0).map(([id]) => id).sort();
  while (q.length) { const id = q.shift()!; topo.push(id); for (const nx of fOut.get(id) ?? []) { indeg.set(nx, indeg.get(nx)! - 1); if (indeg.get(nx) === 0) { q.push(nx); q.sort(); } } }
  const acyclic = topo.length === g.nodes.length;
  if (!acyclic) add("error", "cycle", "The workflow goes round in a circle. The only way to repeat is a Repeat node, and only its \"again\" connection may point back");
  const ancestors = new Map<string, Set<string>>();
  if (acyclic) for (const id of topo) { const s = new Set<string>(); for (const p of fIn.get(id) ?? []) { s.add(p); for (const a of ancestors.get(p)!) s.add(a); } ancestors.set(id, s); }
  for (const e of back) {
    const id = edgeKey.get(e)!, target = byId.get(e.to)!;
    if (acyclic && e.to !== e.from && !ancestors.get(e.from)!.has(e.to)) add("error", "loop_not_back", `The "again" connection of ${byId.get(e.from)!.name} must go back to a node that runs before it`, { edgeId: id });
    if (target.type !== NODE.join || (parsedConfig.get(target.id) as { mode?: string } | undefined)?.mode !== "any") add("error", "loop_target", `${target.name} is where a Repeat goes back to, so it must be a Join set to "any"`, { nodeId: target.id });
  }
  for (const l of loops) {
    const o = out.get(l.id) ?? [];
    if (!o.some((e) => e.fromHandle === "done")) add("error", "loop_no_exit", `${l.name} has no "done" connection, so the workflow could never leave the loop`, { nodeId: l.id });
    if (!o.some((e) => e.fromHandle === "again")) add("warning", "loop_unused", `${l.name} never goes round again`, { nodeId: l.id });
  }

  // ---- steps that change business data on a person's behalf need an approval first ----
  if (acyclic) {
    const gated = g.nodes.filter((n) => defOf(n)?.requiresApproval);
    if (gated.length) {
      const open = new Map<string, string[]>();
      for (const e of forward) { if (byId.get(e.from)?.type === NODE.approval && e.fromHandle === "approved") continue; (open.get(e.from) ?? open.set(e.from, []).get(e.from)!).push(e.to); }
      const unguarded = new Set<string>(), walk = triggers.filter((n) => n.enabled).map((n) => n.id);
      for (const id of walk) unguarded.add(id);
      while (walk.length) for (const to of open.get(walk.pop()!) ?? []) if (!unguarded.has(to)) { unguarded.add(to); walk.push(to); }
      for (const n of gated) if (unguarded.has(n.id)) add("error", "approval_required", `${n.name} changes business data, so every path to it must go through the "approved" output of a Human approval`, { nodeId: n.id });
    }
  }

  // ---- reachability, terminals ----
  const reach = new Set<string>(), stack = triggers.filter((n) => n.enabled).map((n) => n.id);
  for (const id of stack) reach.add(id);
  while (stack.length) for (const e of out.get(stack.pop()!) ?? []) if (!reach.has(e.to)) { reach.add(e.to); stack.push(e.to); }
  for (const n of g.nodes) if (!reach.has(n.id) && defOf(n)?.category !== "trigger") add("error", "unreachable", `${n.name} can never run: no trigger leads to it`, { nodeId: n.id });
  const terminals = g.nodes.filter((n) => defOf(n)?.category === "terminal");
  if (terminals.length === 0 && g.nodes.every((n) => defOf(n))) add("error", "no_terminal", "A workflow needs at least one End node");
  for (const n of g.nodes) {
    const d = defOf(n);
    if (!d || d.category === "terminal") continue;
    if ((out.get(n.id) ?? []).length === 0) add("warning", "no_exit", `${n.name} has nothing after it. End the path with an End node`, { nodeId: n.id });
  }

  // ---- data: what each node reads must exist upstream and fit ----
  if (acyclic && issues.every((i) => i.code !== "unknown_type" && i.code !== "bad_config")) {
    const outputOf = (n: NodeDef): Schema => defs.outputOf(n.type, parsedConfig.get(n.id) ?? n.config);
    const trigSchema = commonObject(triggers.map(outputOf));
    const scopeFor = (id: string, extra?: string): Schema => {
      const nodes: Record<string, { schema: Schema; required: boolean }> = {};
      for (const a of [...(ancestors.get(id) ?? []), ...(extra ? [extra] : [])]) { const an = byId.get(a)!; if (an.enabled && defOf(an)?.category !== "trigger") nodes[a] = t.req(t.object({ output: t.req(outputOf(an)) })); }
      return t.object({ trigger: t.req(trigSchema), nodes: t.req(t.object(nodes)) });
    };
    const checkExpr = (src: string, scopeId: string, where: { nodeId?: string; edgeId?: string }, label: string, want?: Schema, extra?: string, ownTrigger?: Schema) => {
      let ast; try { ast = compile(src); } catch (x) { add("error", "bad_expression", `${label}: ${x instanceof ExprError ? x.message : "invalid"}`, where); return; }
      let bad = false;
      for (const p of pathsOf(ast)) {
        if (p[0] !== "trigger" && p[0] !== "nodes") { add("error", "bad_reference", `${label} reads "${p[0]}". Use trigger or nodes.<id>.output`, where); bad = true; }
        else if (p[0] === "nodes" && typeof p[1] === "string") {
          const src2 = byId.get(p[1]);
          if (!src2) { add("error", "unknown_field", `${label} reads nodes.${p[1]}, which does not exist`, where); bad = true; }
          else if (!(ancestors.get(scopeId)?.has(p[1]) || p[1] === extra)) { add("error", "not_upstream", `${label} reads nodes.${p[1]}, which does not run before it`, where); bad = true; }
          else if (!src2.enabled) { add("error", "input_from_disabled", `${label} reads ${src2.name}, which is disabled`, where); bad = true; }
        }
      }
      if (bad) return;
      const scope = ownTrigger ? t.object({ trigger: t.req(ownTrigger), nodes: t.req(t.object({})) }) : scopeFor(scopeId, extra);
      const r = inferType(ast, scope);
      for (const m of r.errors) add("error", m.startsWith("Unknown field") ? "unknown_field" : "type_mismatch", `${label}: ${m}`, where);
      if (want && r.errors.length === 0) {
        const why = incompatible(r.schema, want);
        if (why) add("error", "type_mismatch", `${label}: ${why}`, where);
        else for (const m of r.maybeMissing) add("warning", "maybe_missing", `${label}: ${m} is optional and may be empty`, where);
      }
    };
    for (const n of g.nodes) {
      const d = defOf(n); if (!d) continue;
      const fields = d.input.kind === "object" ? d.input.fields : {};
      for (const [k] of Object.entries(n.inputs)) if (!fields[k]) add("error", "unknown_input", `${n.name} has no input "${k}" (it has ${Object.keys(fields).join(", ") || "none"})`, { nodeId: n.id });
      for (const [k, fld] of Object.entries(fields)) {
        const src = n.inputs[k];
        if (src === undefined) { if (fld.required) add("error", "missing_input", `${n.name} needs a value for "${k}"`, { nodeId: n.id }); continue; }
        checkExpr(src, n.id, { nodeId: n.id }, `${n.name}.${k}`, fld.schema);
      }
      const c = parsedConfig.get(n.id) ?? {};
      for (const f of d.exprFields ?? []) {
        const v = c[f]; if (typeof v !== "string") continue;
        if (d.category === "trigger") checkExpr(v, n.id, { nodeId: n.id }, `${n.name}.${f}`, undefined, undefined, outputOf(n));
        else checkExpr(v, n.id, { nodeId: n.id }, `${n.name}.${f}`);
      }
    }
    for (const e of g.edges) if (e.condition && byId.has(e.from) && byId.has(e.to)) checkExpr(e.condition, e.from, { edgeId: edgeKey.get(e)! }, `Condition on ${edgeKey.get(e)}`, undefined, e.from);
  }

  void describe;
  return { ok: !issues.some((i) => i.level === "error"), issues, graph: g };
}

export type { GraphInput };
