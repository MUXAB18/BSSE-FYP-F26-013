import { BRANCH_TYPE } from "./registry";
import { ExprError, test, type Json } from "./expr";
import type { Plan } from "./plan";

/**
 * The execution state machine. Pure: it takes the plan, the state and one event, and returns the new state and the
 * commands the runtime must carry out. The runtime applies the result in one database transaction, so a step
 * finishing and its successors being queued can never be seen half done.
 *
 * Every event is idempotent. Applying the same event twice changes nothing and returns no commands, which is what
 * lets a crashed or duplicated worker retry safely.
 */
export type NodeStatus = "pending" | "ready" | "running" | "waiting" | "succeeded" | "failed" | "skipped" | "cancelled";
export type EdgeState = "pending" | "fired" | "dead";
export interface NodeState { status: NodeStatus; attempt: number; output?: Json; ports?: string[]; error?: string; /** A failure that an on_error path took care of. */ handled?: boolean }
export interface ExecState { status: "running" | "succeeded" | "failed" | "cancelled"; nodes: Record<string, NodeState>; edges: Record<string, EdgeState> }

export type Event =
  | { type: "node_started"; nodeId: string }
  | { type: "node_waiting"; nodeId: string }
  | { type: "node_succeeded"; nodeId: string; output?: Json; ports?: string[] }
  | { type: "node_failed"; nodeId: string; error: string }
  | { type: "cancel" };
export type Command = { kind: "run_node"; nodeId: string } | { kind: "finish"; status: "succeeded" | "failed" | "cancelled" };
export interface Result { state: ExecState; commands: Command[]; changed: boolean }

const TERMINAL = new Set<NodeStatus>(["succeeded", "failed", "skipped", "cancelled"]);
const LIVE = new Set<NodeStatus>(["ready", "running", "waiting"]);

export function initState(plan: Plan): ExecState {
  const nodes: Record<string, NodeState> = {}, edges: Record<string, EdgeState> = {};
  for (const id of Object.keys(plan.nodes)) nodes[id] = { status: id === plan.entry ? "ready" : "pending", attempt: 0 };
  for (const id of Object.keys(plan.edges)) edges[id] = "pending";
  return { status: "running", nodes, edges };
}

/** Starts an execution: the trigger node completes at once with the event as its output. */
export function begin(plan: Plan, triggerOutput: Json): Result {
  const s = initState(plan);
  const r = advance(plan, s, { type: "node_succeeded", nodeId: plan.entry, output: triggerOutput });
  return r;
}

/** What expressions on edges and branches can read. */
export function contextOf(plan: Plan, state: ExecState): Record<string, unknown> {
  const nodes: Record<string, { output: Json | undefined }> = {};
  for (const [id, n] of Object.entries(state.nodes)) if (n.status === "succeeded") nodes[id] = { output: n.output ?? null };
  return { trigger: state.nodes[plan.entry]?.output ?? null, nodes };
}

export function advance(plan: Plan, prev: ExecState, ev: Event): Result {
  const state: ExecState = structuredClone(prev);
  const commands: Command[] = [];
  const noop = (): Result => ({ state: prev, commands: [], changed: false });

  if (state.status !== "running") return noop();                       // finished executions ignore late events

  if (ev.type === "cancel") {
    for (const n of Object.values(state.nodes)) if (!TERMINAL.has(n.status)) n.status = "cancelled";
    state.status = "cancelled";
    return { state, commands: [{ kind: "finish", status: "cancelled" }], changed: true };
  }

  const node = state.nodes[ev.nodeId];
  const def = plan.nodes[ev.nodeId];
  if (!node || !def) return noop();                                    // an id this plan does not have: ignore, never throw

  if (ev.type === "node_started") {
    if (node.status !== "ready") return noop();
    node.status = "running"; node.attempt += 1;
    return { state, commands, changed: true };
  }
  if (ev.type === "node_waiting") {
    if (node.status !== "ready" && node.status !== "running") return noop();
    node.status = "waiting";
    return { state, commands, changed: true };
  }

  if (!LIVE.has(node.status)) return noop();                            // duplicate or late result for a node that already finished

  const worklist: string[] = [];
  const failNode = (id: string, error: string) => {
    const n = state.nodes[id], d = plan.nodes[id];
    n.status = "failed"; n.error = error;
    const errEdges = d.out.filter((e) => plan.edges[e].port === "on_error");
    if (errEdges.length) {
      n.handled = true;
      for (const eid of d.out) { state.edges[eid] = errEdges.includes(eid) ? "fired" : "dead"; worklist.push(plan.edges[eid].to); }
    } else {
      // nothing takes care of it: the whole execution fails and whatever has not finished is cancelled
      for (const m of Object.values(state.nodes)) if (!TERMINAL.has(m.status)) m.status = "cancelled";
      state.status = "failed";
    }
  };

  if (ev.type === "node_failed") {
    failNode(ev.nodeId, ev.error);
  } else {
    node.status = "succeeded"; if (ev.output !== undefined) node.output = ev.output;
    let ports = ev.ports ?? ["default"];
    const ctx = () => contextOf(plan, state);
    try {
      if (def.type === BRANCH_TYPE) ports = [test(String(def.config.expr), ctx()) ? "true" : "false"];
      node.ports = ports;
      for (const eid of def.out) {
        const e = plan.edges[eid];
        const fire = ports.includes(e.port) && (!e.condition || test(e.condition, ctx()));
        state.edges[eid] = fire ? "fired" : "dead";
        worklist.push(e.to);
      }
    } catch (x) {
      if (!(x instanceof ExprError)) throw x;
      node.status = "running";                                          // the node's own work was fine; its routing was not
      state.edges = { ...prev.edges }; worklist.length = 0;
      failNode(ev.nodeId, `Routing failed: ${x.message}`);
    }
  }

  // Settle downstream nodes. A node is ready, skipped (every way in is dead) or still waiting for other branches.
  while ((state.status as ExecState["status"]) === "running" && worklist.length) {
    const id = worklist.shift()!;
    const n = state.nodes[id], d = plan.nodes[id];
    if (n.status !== "pending") continue;
    const states = d.in.map((e) => state.edges[e]);
    const fired = states.filter((s) => s === "fired").length, dead = states.filter((s) => s === "dead").length, total = states.length;
    const mode = d.join?.mode ?? "any";
    let verdict: "ready" | "skip" | "wait" = "wait";
    if (mode === "all") verdict = dead > 0 ? "skip" : fired === total ? "ready" : "wait";
    else if (mode === "any") verdict = fired > 0 ? "ready" : dead === total ? "skip" : "wait";
    else { const need = d.join!.n!; verdict = fired >= need ? "ready" : dead > total - need ? "skip" : "wait"; }
    if (verdict === "ready") { n.status = "ready"; commands.push({ kind: "run_node", nodeId: id }); }
    else if (verdict === "skip") {
      n.status = "skipped";
      for (const eid of d.out) { state.edges[eid] = "dead"; worklist.push(plan.edges[eid].to); }
    }
  }

  if ((state.status as ExecState["status"]) === "failed") return { state, commands: [{ kind: "finish", status: "failed" }], changed: true };

  // Done when nothing is ready, running or waiting. Anything still pending can never start, so it counts as skipped.
  if (!Object.values(state.nodes).some((n) => LIVE.has(n.status))) {
    for (const n of Object.values(state.nodes)) if (n.status === "pending") n.status = "skipped";
    state.status = "succeeded";
    commands.push({ kind: "finish", status: "succeeded" });
  }
  return { state, commands, changed: true };
}
