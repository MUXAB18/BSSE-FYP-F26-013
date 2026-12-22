import type { PreviewEdge, PreviewOk, PreviewStep } from "@/lib/automation/types";

/**
 * The Play button's timeline. A play is a list of steps (what the server worked out) and a position in it. Each step has up to three stages:
 * the data travels along the connection(s) into it, the step works, then it rests showing its result. Everything the canvas shows while playing
 * is derived from (result, position), so pausing, stepping and restarting are only changes of position.
 */
export type Stage = "travel" | "run" | "done";
export interface Pos { at: number; stage: Stage }
export type NodePhase = "waiting" | "active" | "done" | "failed" | "unreached";
export type EdgePhase = "waiting" | "travel" | "done" | "dead";

export const START: Pos = { at: 0, stage: "run" };

/** What the person playing has changed from the made-up defaults, kept so every re-play starts from the same changes. */
export type Decision = "approved" | "rejected" | "timeout";
export const DECISIONS: [Decision, string][] = [["approved", "Approved"], ["rejected", "Rejected"], ["timeout", "No answer"]];
export interface PlayRequest { payload?: Record<string, unknown>; samples: Record<string, unknown>; decisions: Record<string, Decision> }
/** A copy of the map without one key. */
export const without = <T,>(m: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(m).filter(([k]) => k !== key));
export const NO_CHANGES: PlayRequest = { samples: {}, decisions: {} };
export const changesIn = (r: PlayRequest) => (r.payload ? 1 : 0) + Object.keys(r.samples).length + Object.keys(r.decisions).length;
/** The request body's optional parts: only what was changed. */
export const bodyOf = (r: PlayRequest) => ({ ...(r.payload ? { payload: r.payload } : {}), ...(Object.keys(r.samples).length ? { samples: r.samples } : {}), ...(Object.keys(r.decisions).length ? { decisions: r.decisions } : {}) });
const idx = (r: PreviewOk) => new Map(r.steps.map((s, i) => [s.nodeId, i] as const));

/** Connections that carried data into step `i` from a step that ran before it. */
export function incoming(r: PreviewOk, i: number): PreviewEdge[] {
  const at = idx(r), id = r.steps[i]?.nodeId;
  return r.edges.filter((e) => e.state === "fired" && e.to === id && (at.get(e.from) ?? Infinity) < i);
}
const hasTravel = (r: PreviewOk, i: number) => incoming(r, i).length > 0;

/** The position after this one, or null at the very end. */
export function nextPos(r: PreviewOk, p: Pos): Pos | null {
  if (p.stage === "travel") return { at: p.at, stage: "run" };
  if (p.stage === "run") return { at: p.at, stage: "done" };
  const n = p.at + 1;
  return n < r.steps.length ? { at: n, stage: hasTravel(r, n) ? "travel" : "run" } : null;
}
export const isFinished = (r: PreviewOk, p: Pos) => nextPos(r, p) === null;
/** The "next step" button: finish this step's result, or if it is already showing, the whole next step. */
export function skipTo(r: PreviewOk, p: Pos): Pos { return p.stage !== "done" ? { at: p.at, stage: "done" } : nextPos(r, p) ? { at: Math.min(p.at + 1, r.steps.length - 1), stage: "done" } : p; }
export const back = (p: Pos): Pos => (p.at > 0 ? { at: p.at - 1, stage: "done" } : START);

/** How long to stay at a position at normal speed. */
export const STAGE_MS: Record<Stage, number> = { travel: 750, run: 700, done: 450 };
export const stageMs = (p: Pos, speed: number, reduced: boolean) => (reduced ? 200 : STAGE_MS[p.stage] / speed);

export function nodePhase(r: PreviewOk, p: Pos, nodeId: string): NodePhase {
  const i = idx(r).get(nodeId);
  if (i === undefined) return isFinished(r, p) ? "unreached" : "waiting";
  const s = r.steps[i]!, rested = i < p.at || (i === p.at && p.stage === "done");
  if (rested) return s.status === "failed" ? "failed" : "done";
  return i === p.at && p.stage === "run" ? "active" : "waiting";
}

export function edgePhase(r: PreviewOk, p: Pos, e: PreviewEdge): EdgePhase {
  const at = idx(r), finished = isFinished(r, p);
  if (e.state === "fired") {
    const j = at.get(e.to);
    if (j === undefined) return finished ? "done" : "waiting";
    if (p.at === j && p.stage === "travel") return "travel";
    return j < p.at || (j === p.at && p.stage !== "travel") ? "done" : "waiting";
  }
  const i = at.get(e.from);
  return finished || (i !== undefined && (i < p.at || (i === p.at && p.stage === "done"))) ? "dead" : "waiting";
}

/** A few words about a value: enough to see what travelled, not a data dump. */
export function brief(v: unknown): string {
  if (v === null || v === undefined) return "nothing";
  if (Array.isArray(v)) return v.length === 1 ? "1 item" : `${v.length} items`;
  if (typeof v === "object") {
    const keys = Object.keys(v as object);
    if (!keys.length) return "no fields";
    const shown = keys.slice(0, 3).join(", ");
    return `${shown}${keys.length > 3 ? ` +${keys.length - 3}` : ""}`;
  }
  if (typeof v === "string") return v.length > 24 ? `"${v.slice(0, 23)}…"` : `"${v}"`;
  return String(v);
}

/** The small line on a step once it has run. */
export function chipOf(s: PreviewStep): string {
  if (s.status === "failed") return "Stopped here";
  switch (s.kind) {
    case "trigger": return `Started with ${brief(s.output)}`;
    case "decision": { const p = s.ports[0] ?? ""; return p === "true" ? "Yes" : p === "false" ? "No" : `Took “${p}”`; }
    case "person": return s.overridden ? `${DECISIONS.find(([d]) => d === s.ports[0])?.[1] ?? s.ports[0]} (your choice)` : "Approved (assumed)";
    case "sample": return s.overridden ? "Your example" : "Example result";
    case "engine": return s.ports.length && s.ports[0] !== "default" ? `Took “${s.ports[0]}”` : "Passed on";
    default: return brief(s.output);
  }
}

/** One plain sentence for the line under the canvas. */
export function caption(r: PreviewOk, p: Pos): string {
  const s = r.steps[p.at]; if (!s) return "";
  if (isFinished(r, p)) {
    const last = r.steps[r.steps.length - 1]!;
    if (r.outcome === "failed") return `Stopped at “${last.name}”: ${last.error ?? "a step failed"}.`;
    if (r.outcome === "stopped") return "Stopped: this flow has more steps than a play shows.";
    const skipped = r.notReached.length;
    return `Finished at “${last.name}”.${skipped ? ` ${skipped} step${skipped === 1 ? " was" : "s were"} not reached this time.` : ""} Click a step to see its data or change what it does.`;
  }
  if (p.stage === "travel") {
    const from = incoming(r, p.at).map((e) => r.steps.find((x) => x.nodeId === e.from)?.name).filter(Boolean);
    return `Data moves from “${from[0] ?? "the step before"}” to “${s.name}”.`;
  }
  if (p.stage === "run") return s.kind === "trigger" ? `“${s.name}” starts the flow.` : s.kind === "person" ? `“${s.name}” would wait for a person.` : s.kind === "sample" ? `“${s.name}” would reach outside here.` : `“${s.name}” is working on the data.`;
  return `“${s.name}”: ${s.note}`;
}
