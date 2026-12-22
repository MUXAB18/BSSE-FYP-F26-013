import { z } from "zod";
import { createDefaultRegistry } from "./builtins";
import type { EdgeDef, GraphInput } from "./definition";
import { ImplementationRegistry, NO_RETRY, type DefinitionRegistry } from "./registry";
import { registerDataNodes } from "./nodes/data";
import { registerHttpNodes } from "./nodes/http";
import { registerQualityNodes } from "./nodes/rejection-rate";
import { t } from "./schema";

/** Test helpers: a registry with the built-in nodes, the example node, and one more real node (with a handler) that records what it was given. */
export const recorded: { text: string; count?: number }[] = [];

export function testRegistry(): { defs: DefinitionRegistry; impls: ImplementationRegistry } {
  const defs = createDefaultRegistry(), impls = new ImplementationRegistry();
  registerQualityNodes(defs, impls);
  registerDataNodes(defs, impls);
  registerHttpNodes(defs, impls, { allowHosts: null });
  defs.register({
    type: "test.record", version: 2, compatibleFrom: 1, name: "Record a message", category: "action", description: "Test node: remembers the text it was given.",
    input: t.object({ text: t.req(t.string()), count: t.opt(t.number()), when: t.opt(t.datetime()) }),
    output: t.object({ id: t.req(t.string()) }),
    config: z.object({ connectionId: z.string().optional() }).strict(),
    inputs: ["in"], outputs: ["default"], sideEffect: "external", permission: "reports.approve", timeoutMs: 5_000,
    retry: { maxAttempts: 3, backoff: "exponential", initialMs: 100, maxMs: 2_000 }, onAmbiguous: "hold", execution: "handler",
  });
  impls.register({ type: "test.record", version: 2, execute: (_ctx, input: { text: string; count?: number }) => { recorded.push(input); return { output: { id: `rec-${recorded.length}` } }; } });
  return { defs, impls };
}

export const node = (id: string, type: string, extra: { config?: Record<string, unknown>; inputs?: Record<string, string>; enabled?: boolean; version?: number; name?: string } = {}) =>
  ({ id, type, name: extra.name ?? id, config: extra.config ?? {}, inputs: extra.inputs ?? {}, enabled: extra.enabled ?? true, version: extra.version ?? 1, position: { x: 0, y: 0 } });
export const edge = (from: string, to: string, fromHandle = "default", condition?: string, toHandle = "in"): EdgeDef => ({ from, fromHandle, to, toHandle, ...(condition ? { condition } : {}) });
export const end = (id: string) => node(id, "control.end");
export const rec = (id: string, text = '"hello"', extra: Parameters<typeof node>[2] = {}) => node(id, "test.record", { ...extra, inputs: { text, ...(extra.inputs ?? {}) } });

/** trigger -> rejection rate -> if exceeded: record -> end, else end. */
export function qualityGraph(): GraphInput {
  return {
    nodes: [
      node("start", "trigger.manual"),
      node("rate", "quality.rejection_rate", { config: { thresholdPct: 5 }, inputs: { qtyIn: "trigger.qtyIn", qtyRejected: "trigger.qtyRejected" } }),
      node("check", "control.branch", { config: { expr: "nodes.rate.output.exceeded" } }),
      rec("alert", '"High rejection: " + string(nodes.rate.output.ratePct) + "%"'),
      end("done_alert"), end("done_ok"),
    ],
    edges: [edge("start", "rate"), edge("rate", "check"), edge("check", "alert", "true"), edge("alert", "done_alert"), edge("check", "done_ok", "false")],
  };
}
