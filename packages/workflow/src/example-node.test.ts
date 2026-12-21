import { describe, expect, it } from "vitest";
import { advance, begin, checkImplementations, compilePlan, PermanentError, REJECTION_RATE, resolveInputs, type NodeContext } from "./index";
import { qualityGraph, testRegistry } from "./testkit";

const ctx = (): NodeContext & { logs: string[] } => { const logs: string[] = []; return { orgId: "o", executionId: "e", workflowId: "w", workflowVersion: 1, correlationId: "c", trigger: { kind: "MANUAL", nodeId: "start", payload: {} }, outputs: {}, permissions: { userId: null, has: () => false }, nodeId: "rate", attempt: 1, shadow: false, now: new Date("2026-12-21T00:00:00Z"), signal: new AbortController().signal, idempotencyKey: "e:rate", log: (_l, m) => { logs.push(m); }, logs }; };

describe("example node: quality.rejection_rate (definition + implementation + registration)", () => {
  const { defs, impls } = testRegistry();
  const def = defs.get(REJECTION_RATE)!, impl = impls.get(REJECTION_RATE)!;

  it("is registered with everything the registry requires", () => {
    expect(def).toMatchObject({ category: "processing", version: 1, sideEffect: "none", execution: "handler", timeoutMs: 2000 });
    expect(def.input.kind).toBe("object"); expect(def.description).toBeTruthy();
    expect(def.config.safeParse({ thresholdPct: 5 }).success).toBe(true);
    expect(def.config.safeParse({ thresholdPct: 101 }).success).toBe(false);
    expect(def.config.safeParse({ thresholdPct: 5, extra: 1 }).success).toBe(false);
    expect(checkImplementations(defs, impls)).toEqual([]);
    expect(impl.version).toBe(def.version);
  });
  it("computes the rate and compares it with the limit", async () => {
    const c = ctx();
    expect(await impl.execute(c, { qtyIn: 200, qtyRejected: 14 }, { thresholdPct: 5 })).toEqual({ output: { ratePct: 7, exceeded: true } });
    expect(await impl.execute(c, { qtyIn: 200, qtyRejected: 10 }, { thresholdPct: 5 })).toEqual({ output: { ratePct: 5, exceeded: false } });   // equal is not over
    expect(await impl.execute(c, { qtyIn: 3, qtyRejected: 1 }, { thresholdPct: 50 })).toEqual({ output: { ratePct: 33.33, exceeded: false } });
    expect(c.logs[0]).toMatch(/7%/);
  });
  it("fails permanently on impossible input (so the runtime does not retry it)", async () => {
    for (const bad of [{ qtyIn: 0, qtyRejected: 0 }, { qtyIn: 10, qtyRejected: 11 }, { qtyIn: 10, qtyRejected: -1 }]) {
      await expect(Promise.resolve().then(() => impl.execute(ctx(), bad, { thresholdPct: 5 }))).rejects.toBeInstanceOf(PermanentError);
    }
  });
  it("works end to end through the engine: bind inputs, run the handler, route by its result", async () => {
    const r = compilePlan(qualityGraph(), defs); if (!r.ok) throw new Error("invalid");
    const plan = r.plan;
    let s = begin(plan, "start", { qtyIn: 500, qtyRejected: 40 }).state;
    s = advance(plan, s, { type: "node_started", nodeId: "rate" }).state;
    const out = await impl.execute(ctx(), resolveInputs(plan, s, "rate") as never, plan.nodes.rate.config as never);
    const done = advance(plan, s, { type: "node_succeeded", nodeId: "rate", output: out.output as never });
    expect(done.commands).toEqual([{ kind: "run_node", nodeId: "check" }]);
    s = advance(plan, advance(plan, done.state, { type: "node_started", nodeId: "check" }).state, { type: "node_succeeded", nodeId: "check" }).state;
    expect(s.nodes.alert.status).toBe("ready");          // 8% is over the 5% limit, so the alert path is taken
    expect(s.nodes.done_ok.status).toBe("skipped");
  });
});
