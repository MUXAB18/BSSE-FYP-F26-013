import type { Json } from "./expr";
import type { NodeContext } from "./handler";
import { advance, begin, resolveInputs, UnsupportedPlanError, type Command, type ExecState } from "./interpret";
import { compilePlan, type Plan } from "./plan";
import type { DefinitionRegistry, ImplementationRegistry } from "./registry";
import { conforms, type Schema } from "./schema";
import type { Issue, ValidationContext } from "./validate";

/**
 * A "play" of a graph, for the builder: walks the graph from its trigger with the engine's own state machine (the same
 * `begin` and `advance` a real execution uses) and records, step by step, what went into each step, what came out and
 * which connections the data travelled along. Nothing is stored and nothing outside is touched.
 *
 * What is real and what is not, said for every step in `kind`:
 *  - `computed`: a Data step (map, filter, aggregate...). These are pure functions, so they really ran on the data above them.
 *  - `decision`: an If or Switch, decided by the engine from the data it was given.
 *  - `sample`: a step that would read or send something outside (a record, a web address, a message). It is NOT called; its
 *    output is made up from its declared shape, so the steps after it have something to work with. The caller may give
 *    its own example instead (`samples`), to steer the data down another path; it must have the shape the step declares.
 *  - `person`: a Human approval. A real run waits for a decision; the play assumes "approved" unless the caller says
 *    otherwise (`decisions`: approved, rejected or timeout).
 *  - `engine`: End, Join, Wait. Bookkeeping.
 *  - `trigger`: the start. Its data is either the data the caller gave or a sample made from the trigger's declared shape.
 */
export type PreviewKind = "trigger" | "computed" | "decision" | "sample" | "person" | "engine";
export interface PreviewStep {
  nodeId: string; type: string; name: string; kind: PreviewKind;
  status: "succeeded" | "failed";
  input: Json; output: Json;
  /** Which output handles fired (the path taken). */
  ports: string[];
  /** The caller set this step's example result or this approval's decision, rather than the play making one up. */
  overridden: boolean;
  /** One plain sentence about what happened here (for the play caption). */
  note: string;
  error: string | null;
}
export interface PreviewEdge { id: string; from: string; fromHandle: string; to: string; toHandle: string; state: "fired" | "dead" | "pending" }
export interface PreviewOk {
  ok: true;
  /** `stopped`: it hit the step limit. */
  outcome: "succeeded" | "failed" | "stopped";
  steps: PreviewStep[];
  /** Steps the data never reached (the other side of a branch, or after a failure). */
  notReached: string[];
  edges: PreviewEdge[];
  trigger: { data: Json; source: "yours" | "sample" };
}
export type PreviewResult = PreviewOk | { ok: false; issues: Issue[]; unsupported?: string };
export type Decision = "approved" | "rejected" | "timeout";
export interface PreviewOptions {
  /** The data the trigger starts with. */
  payload?: Json;
  /** Your own example result, by step id, for steps that are not really run. Must have the shape the step declares. */
  samples?: Record<string, Json>;
  /** What a person decides at a Human approval, by step id. */
  decisions?: Record<string, Decision>;
  validation?: ValidationContext;
  maxSteps?: number;
}

export const MAX_PREVIEW_STEPS = 120;

/** A believable value for a declared shape. Only used for steps that are not really run. */
export function sampleOf(s: Schema, depth = 0): Json {
  if (depth > 5) return null;
  switch (s.kind) {
    case "string": return "sample";
    case "number": return 10;
    case "boolean": return true;
    case "datetime": return new Date().toISOString();
    case "array": return [sampleOf(s.items, depth + 1)];
    case "object": return Object.fromEntries(Object.entries(s.fields).map(([k, f]) => [k, sampleOf(f.schema, depth + 1)])) as Json;
    default: return {};
  }
}

const quietContext = (nodeId: string, plan: Plan, state: ExecState, trigger: Json, now: Date): NodeContext => ({
  orgId: "preview", executionId: "preview", workflowId: "preview", workflowVersion: 0, correlationId: "preview",
  trigger: { kind: "PREVIEW", nodeId: state.entry, payload: Object.freeze((trigger ?? {}) as Record<string, unknown>) },
  outputs: Object.freeze(Object.fromEntries(Object.entries(state.nodes).filter(([, n]) => n.status === "succeeded").map(([k, n]) => [k, n.output ?? null]))),
  // A play never acts for anyone: a step that asks for a permission is told no and says so.
  permissions: { userId: null, has: () => false },
  nodeId, attempt: 1, shadow: true, now, signal: new AbortController().signal, idempotencyKey: `preview:${nodeId}`, log: () => undefined,
});

const kindOf = (type: string, execution: "engine" | "handler", category: string): PreviewKind =>
  category === "trigger" ? "trigger"
  : type === "approval.human" ? "person"
  : type === "control.branch" || type === "control.switch" ? "decision"
  : execution === "engine" ? "engine"
  : type.startsWith("data.") ? "computed" : "sample";

const sentence = (kind: PreviewKind, name: string, ports: string[], multi: boolean, overridden = false): string => {
  const path = ports.filter((p) => p !== "default");
  switch (kind) {
    case "trigger": return "Started here with the data below.";
    case "computed": return `${name} worked on the data it was given.`;
    case "decision": return path.length ? `Chose the "${path[0]}" path.` : "Chose a path.";
    case "person": return overridden ? `A real run waits here for a person. You chose "${path[0] ?? "approved"}".` : "A real run waits here for a person to decide. The play assumes approved.";
    case "sample": return overridden ? "Not called in a play. The result shown is the example you set." : "Not called in a play. The result shown is an example so the steps after it have something to work with.";
    default: return multi ? "Passed the data on." : "Bookkeeping step.";
  }
};

/** Plays a graph. `payload` is the data the trigger starts with; without it a sample is made from the trigger's declared shape. */
export async function previewRun(graph: unknown, defs: DefinitionRegistry, impls: ImplementationRegistry, o: PreviewOptions = {}): Promise<PreviewResult> {
  const compiled = compilePlan(graph, defs, o.validation ?? {});
  if (!compiled.ok) return { ok: false, issues: compiled.issues };
  const plan = compiled.plan, entry = plan.entries[0];
  if (!entry) return { ok: false, issues: [], unsupported: "This workflow has no trigger switched on, so there is nothing to start from." };
  const refused = checkOverrides(plan, defs, o);
  if (refused) return { ok: false, issues: [], unsupported: refused };
  const limit = o.maxSteps ?? MAX_PREVIEW_STEPS, now = new Date();
  const yours = o.payload !== undefined && o.payload !== null;
  const payload: Json = yours ? o.payload! : sampleOf(plan.nodes[entry].outputSchema);
  const triggerData: Json = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};

  let first;
  try { first = begin(plan, entry, triggerData); } catch (e) {
    if (e instanceof UnsupportedPlanError) return { ok: false, issues: [], unsupported: e.message.includes("Repeat") ? "This workflow has a Repeat step. Playing a loop is not available yet; run it as a rehearsal instead." : e.message };
    throw e;
  }
  let state: ExecState = first.state;
  const steps: PreviewStep[] = [{ nodeId: entry, type: plan.nodes[entry].type, name: plan.nodes[entry].name, kind: "trigger", status: "succeeded", input: null, output: triggerData, ports: ["default"], overridden: false, note: sentence("trigger", "", [], false), error: null }];
  const queue = first.commands.filter((c): c is Extract<Command, { kind: "run_node" }> => c.kind === "run_node").map((c) => c.nodeId);
  let stopped = false;

  while (queue.length) {
    if (steps.length >= limit) { stopped = true; break; }
    const id = queue.shift()!, d = plan.nodes[id], def = defs.get(d.type);
    const kind = kindOf(d.type, d.execution, d.category);
    let input: Json = {}, error: string | null = null, output: Json = {}, ports: string[] | undefined, overridden = false;
    try { input = resolveInputs(plan, state, id, { now }) as Json; } catch (e) { error = `Could not work out this step's input: ${e instanceof Error ? e.message : String(e)}`; }
    state = advance(plan, state, { type: "node_started", nodeId: id }, { now }).state;

    if (!error) {
      if (kind === "person") { const dec = o.decisions?.[id]; overridden = dec !== undefined; output = { decision: dec ?? "approved" }; ports = [dec ?? "approved"]; }
      else if (d.execution === "engine") { output = {}; }
      else if (kind === "computed" && impls.has(d.type)) {
        try {
          const r = await impls.get(d.type)!.execute(quietContext(id, plan, state, triggerData, now), input as never, d.config as never);
          output = (r.output ?? {}) as Json; ports = [r.port ?? "default"];
        } catch (e) { error = e instanceof Error ? e.message : String(e); }
      } else { const mine = o.samples?.[id]; overridden = mine !== undefined; output = mine ?? sampleOf(d.outputSchema); ports = [def?.outputs[0] ?? "default"]; }
    }

    const r = error ? advance(plan, state, { type: "node_failed", nodeId: id, error }, { now }) : advance(plan, state, { type: "node_succeeded", nodeId: id, output, ...(ports ? { ports } : {}) }, { now });
    state = r.state;
    for (const c of r.commands) if (c.kind === "run_node") queue.push(c.nodeId);
    const taken = state.nodes[id]?.ports ?? ports ?? ["default"];
    steps.push({ nodeId: id, type: d.type, name: d.name, kind, status: error ? "failed" : "succeeded", input, output: error ? null : (state.nodes[id]?.output ?? output), ports: error ? [] : taken, overridden, note: error ?? sentence(kind, d.name, taken, d.out.length > 1, overridden), error });
  }

  const ran = new Set(steps.map((s) => s.nodeId));
  return {
    ok: true,
    outcome: stopped ? "stopped" : state.status === "failed" ? "failed" : "succeeded",
    steps,
    notReached: plan.order.filter((id) => !ran.has(id) && plan.nodes[id].enabled && plan.nodes[id].category !== "trigger"),
    edges: Object.values(plan.edges).map((e) => ({ id: e.id, from: e.from, fromHandle: e.fromHandle, to: e.to, toHandle: e.toHandle, state: state.edges[e.id] ?? "pending" })),
    trigger: { data: triggerData, source: yours ? "yours" : "sample" },
  };
}

/** Why the caller's own examples and decisions cannot be used, in a sentence a person can act on, or null when they can. */
function checkOverrides(plan: Plan, defs: DefinitionRegistry, o: PreviewOptions): string | null {
  for (const [id, value] of Object.entries(o.samples ?? {})) {
    const d = plan.nodes[id];
    if (!d) return `There is no step "${id}" to give an example for.`;
    if (kindOf(d.type, d.execution, d.category) !== "sample") return `“${d.name}” is worked out for real, so it has no example to change.`;
    const problems = conforms(d.outputSchema, value, "result");
    if (problems.length) return `The example for “${d.name}” does not have the shape this step produces: ${problems.slice(0, 3).join("; ")}.`;
  }
  for (const [id, decision] of Object.entries(o.decisions ?? {})) {
    const d = plan.nodes[id];
    if (!d) return `There is no step "${id}" to decide.`;
    if (d.type !== "approval.human") return `“${d.name}” is not a Human approval, so nobody decides there.`;
    if (!defs.get(d.type)?.outputs.includes(decision)) return `“${d.name}” has no "${decision}" outcome.`;
  }
  return null;
}

