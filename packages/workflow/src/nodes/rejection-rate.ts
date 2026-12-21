import { z } from "zod";
import { PermanentError } from "../handler";
import { DefinitionRegistry, ImplementationRegistry, NO_RETRY, type NodeDefinition, type NodeImplementation } from "../registry";
import { t } from "../schema";

/**
 * A complete example of a node: its definition, its implementation, and how both are registered.
 * It turns a stage's quantities into a rejection rate and says whether it is over a limit, so a workflow can branch on
 * it (alert the manager, hold the lot). It is pure arithmetic: no database, no network, which is why it is safe to run
 * in a rehearsal and easy to test. See docs/WORKFLOW_ENGINE.md for the step-by-step.
 */
export const REJECTION_RATE = "quality.rejection_rate";

export interface RejectionRateConfig { thresholdPct: number }
export interface RejectionRateInput { qtyIn: number; qtyRejected: number }
export interface RejectionRateOutput { ratePct: number; exceeded: boolean }

const config = z.object({ thresholdPct: z.number().min(0).max(100) }).strict();

// 1. The DEFINITION: what the node is. No business code, nothing that runs.
export const rejectionRateDefinition: NodeDefinition<RejectionRateConfig> = {
  type: REJECTION_RATE, version: 1, compatibleFrom: 1,
  name: "Rejection rate check", category: "processing",
  description: "Works out what share of a stage's input was rejected and whether it is over the allowed limit.",
  input: t.object({ qtyIn: t.req(t.number(), "Pieces that entered the stage"), qtyRejected: t.req(t.number(), "Pieces rejected at the stage") }),
  output: t.object({ ratePct: t.req(t.number(), "Rejected share, in percent, rounded to 2 places"), exceeded: t.req(t.boolean(), "True when the rate is above the limit") }),
  config,
  validate: (c) => (c.thresholdPct === 0 ? [{ level: "warning", code: "zero_threshold", message: "A limit of 0% flags any rejected piece at all" }] : []),
  inputs: ["in"], outputs: ["default"],
  sideEffect: "none", timeoutMs: 2_000, retry: NO_RETRY, execution: "handler",
};

// 2. The IMPLEMENTATION: what runs. Registered separately, so the definition never imports business code.
export const rejectionRateImplementation: NodeImplementation<RejectionRateConfig, RejectionRateInput, RejectionRateOutput> = {
  type: REJECTION_RATE, version: 1,
  execute(ctx, input, cfg) {
    if (!(input.qtyIn > 0)) throw new PermanentError("qtyIn must be more than zero");
    if (input.qtyRejected < 0 || input.qtyRejected > input.qtyIn) throw new PermanentError("qtyRejected must be between 0 and qtyIn");
    const ratePct = Math.round((input.qtyRejected / input.qtyIn) * 10_000) / 100;
    const exceeded = ratePct > cfg.thresholdPct;
    ctx.log("info", `Rejection rate ${ratePct}% against a limit of ${cfg.thresholdPct}%`);
    return { output: { ratePct, exceeded } };
  },
};

// 3. REGISTRATION: one call from the module that owns the node. Neither the engine nor the validator changes.
export function registerQualityNodes(defs: DefinitionRegistry, impls: ImplementationRegistry): void {
  defs.register(rejectionRateDefinition);
  impls.register(rejectionRateImplementation);
}
