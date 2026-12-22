import { describe, expect, it } from "vitest";
import type { PreviewEdge, PreviewOk, PreviewStep } from "@/lib/automation/types";
import { back, bodyOf, brief, caption, changesIn, chipOf, edgePhase, incoming, isFinished, nextPos, NO_CHANGES, nodePhase, skipTo, START, without, type Pos } from "./play-model";

const step = (nodeId: string, kind: PreviewStep["kind"], extra: Partial<PreviewStep> = {}): PreviewStep => ({ nodeId, type: "t", name: nodeId.toUpperCase(), kind, status: "succeeded", input: {}, output: {}, ports: ["default"], overridden: false, note: "did it", error: null, ...extra });
const edge = (from: string, to: string, state: PreviewEdge["state"]): PreviewEdge => ({ id: `${from}>${to}`, from, fromHandle: "default", to, toHandle: "in", state });
const result: PreviewOk = {
  ok: true, outcome: "succeeded", trigger: { data: { type: "x" }, source: "sample" }, notReached: ["manager"],
  steps: [step("start", "trigger", { output: { type: "x", message: "m" } }), step("route", "decision", { ports: ["case_1"] }), step("owner", "person", { ports: ["approved"] }), step("end", "engine")],
  edges: [edge("start", "route", "fired"), edge("route", "owner", "fired"), edge("route", "manager", "dead"), edge("owner", "end", "fired")],
};
const walk = (r: PreviewOk) => { const seen: Pos[] = [START]; for (let p = nextPos(r, START); p; p = nextPos(r, p)) seen.push(p); return seen; };

describe("the play timeline", () => {
  it("goes travel, work, rest for every step that data travels into, and starts the trigger without travelling", () => {
    expect(walk(result).map((p) => `${p.at}${p.stage[0]}`)).toEqual(["0r", "0d", "1t", "1r", "1d", "2t", "2r", "2d", "3t", "3r", "3d"]);
    expect(isFinished(result, { at: 3, stage: "done" })).toBe(true);
    expect(isFinished(result, { at: 3, stage: "run" })).toBe(false);
  });
  it("knows which connections carried data into a step", () => {
    expect(incoming(result, 1).map((e) => e.id)).toEqual(["start>route"]);
    expect(incoming(result, 0)).toEqual([]);
  });
  it("lights steps as the data reaches them, and marks the rest as not reached only at the end", () => {
    expect(nodePhase(result, { at: 1, stage: "travel" }, "route")).toBe("waiting");
    expect(nodePhase(result, { at: 1, stage: "run" }, "route")).toBe("active");
    expect(nodePhase(result, { at: 1, stage: "done" }, "route")).toBe("done");
    expect(nodePhase(result, { at: 1, stage: "done" }, "owner")).toBe("waiting");
    expect(nodePhase(result, { at: 1, stage: "done" }, "manager")).toBe("waiting");
    expect(nodePhase(result, { at: 3, stage: "done" }, "manager")).toBe("unreached");
  });
  it("runs a dot along a connection only while the data is on its way, then leaves it green; the road not taken goes faint once the choice is made", () => {
    const e = result.edges;
    expect(edgePhase(result, { at: 1, stage: "travel" }, e[0]!)).toBe("travel");
    expect(edgePhase(result, { at: 1, stage: "run" }, e[0]!)).toBe("done");
    expect(edgePhase(result, { at: 1, stage: "travel" }, e[1]!)).toBe("waiting");
    expect(edgePhase(result, { at: 1, stage: "run" }, e[2]!)).toBe("waiting");
    expect(edgePhase(result, { at: 1, stage: "done" }, e[2]!)).toBe("dead");
    expect(edgePhase(result, { at: 3, stage: "done" }, e[3]!)).toBe("done");
  });
  it("stepping forward finishes this step first, then jumps a whole step; stepping back lands on the step before", () => {
    expect(skipTo(result, { at: 1, stage: "travel" })).toEqual({ at: 1, stage: "done" });
    expect(skipTo(result, { at: 1, stage: "done" })).toEqual({ at: 2, stage: "done" });
    expect(skipTo(result, { at: 3, stage: "done" })).toEqual({ at: 3, stage: "done" });
    expect(back({ at: 2, stage: "run" })).toEqual({ at: 1, stage: "done" });
    expect(back({ at: 0, stage: "done" })).toEqual(START);
  });
  it("says what travelled in a few words", () => {
    expect(brief({ a: 1, b: 2, c: 3, d: 4 })).toBe("a, b, c +1");
    expect(brief([1, 2])).toBe("2 items");
    expect(brief([])).toBe("0 items");
    expect(brief({})).toBe("no fields");
    expect(brief(null)).toBe("nothing");
    expect(brief("a very long sentence that goes on and on")).toMatch(/…"$/);
    expect(chipOf(result.steps[1]!)).toBe("Took “case_1”");
    expect(chipOf(step("x", "decision", { ports: ["true"] }))).toBe("Yes");
    expect(chipOf(step("x", "sample"))).toBe("Example result");
    expect(chipOf(step("x", "person"))).toBe("Approved (assumed)");
    expect(chipOf(step("x", "person", { overridden: true, ports: ["rejected"] }))).toBe("Rejected (your choice)");
    expect(chipOf(step("x", "person", { overridden: true, ports: ["timeout"] }))).toBe("No answer (your choice)");
    expect(chipOf(step("x", "sample", { overridden: true }))).toBe("Your example");
    expect(chipOf(step("x", "computed", { status: "failed" }))).toBe("Stopped here");
  });
  it("narrates each stage in plain words, and the end", () => {
    expect(caption(result, { at: 1, stage: "travel" })).toBe("Data moves from “START” to “ROUTE”.");
    expect(caption(result, { at: 2, stage: "run" })).toMatch(/wait for a person/);
    expect(caption(result, { at: 1, stage: "done" })).toBe("“ROUTE”: did it");
    expect(caption(result, { at: 3, stage: "done" })).toBe("Finished at “END”. 1 step was not reached this time. Click a step to see its data or change what it does.");
    const failed: PreviewOk = { ...result, outcome: "failed", notReached: [], steps: [...result.steps.slice(0, 2), step("owner", "computed", { status: "failed", error: "boom" })] };
    expect(caption(failed, { at: 2, stage: "done" })).toBe("Stopped at “OWNER”: boom.");
  });
  it("keeps what the person changed, and sends only that", () => {
    expect(changesIn(NO_CHANGES)).toBe(0);
    expect(bodyOf(NO_CHANGES)).toEqual({});
    const r = { payload: { a: 1 }, samples: { overdue: { count: 0 } }, decisions: { ask: "rejected" as const } };
    expect(changesIn(r)).toBe(3);
    expect(bodyOf(r)).toEqual(r);
    expect(without({ a: 1, b: 2 }, "a")).toEqual({ b: 2 });
    expect(without({ a: 1 }, "zzz")).toEqual({ a: 1 });
    expect(bodyOf({ samples: {}, decisions: { ask: "timeout" } })).toEqual({ decisions: { ask: "timeout" } });
  });
});
