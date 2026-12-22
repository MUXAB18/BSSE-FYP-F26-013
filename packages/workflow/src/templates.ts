import type { GraphInput } from "./definition";
import { edge, end, node } from "./testkit-nodes";

/**
 * Starting points a company can copy into a new workflow (GET /v1/workflow-templates). They are code, so they ship with a version
 * of the platform and a test checks that every one still validates against the real node registry. Each uses only nodes and
 * events that exist today; nothing here pretends to send an invoice or book a shipment.
 */
export interface BuiltinTemplate { id: string; name: string; description: string; category: string; graph: GraphInput }

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    id: "builtin:manager-approval-gate", name: "Manager approval gate", category: "approvals",
    description: "Started by hand. Waits for a manager to approve or reject; ends as success on approval and as failure on rejection or timeout.",
    graph: {
      nodes: [node("start", "trigger.manual"), node("ask", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Please approve this request"' } }),
        end("approved_end"), node("rejected_end", "control.end", { config: { outcome: "failure" } }), node("timeout_end", "control.end", { config: { outcome: "failure" } })],
      edges: [edge("start", "ask"), edge("ask", "approved_end", "approved"), edge("ask", "rejected_end", "rejected"), edge("ask", "timeout_end", "timeout")],
    },
  },
  {
    id: "builtin:order-confirmed-signoff", name: "Order confirmed: manager sign-off", category: "orders",
    description: "When an order is confirmed, ask a manager to sign off before anything else happens. The run records the decision.",
    graph: {
      nodes: [node("start", "trigger.event", { config: { topic: "order.approved" } }),
        node("signoff", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Order " + trigger.code + " was confirmed. Sign off?"' } }),
        end("signed_off"), node("declined", "control.end", { config: { outcome: "failure" } }), node("expired", "control.end", { config: { outcome: "failure" } })],
      edges: [edge("start", "signoff"), edge("signoff", "signed_off", "approved"), edge("signoff", "declined", "rejected"), edge("signoff", "expired", "timeout")],
    },
  },
  {
    id: "builtin:stage-rejection-check", name: "Stage rejection check", category: "quality",
    description: "When a lot finishes a stage, work out its rejection rate and ask a manager to look when it is over 5%. Change the limit in the check node.",
    graph: {
      nodes: [node("start", "trigger.event", { config: { topic: "production.stage_completed" } }),
        node("rate", "quality.rejection_rate", { config: { thresholdPct: 5 }, inputs: { qtyIn: "trigger.qtyDone + trigger.qtyRejected", qtyRejected: "trigger.qtyRejected" } }),
        node("over", "control.branch", { config: { expr: "nodes.rate.output.exceeded" } }),
        node("review", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Rejection rate " + string(nodes.rate.output.ratePct) + "% at stage " + trigger.stageCode' } }),
        end("reviewed"), end("fine"), node("not_reviewed", "control.end", { config: { outcome: "failure" } }), node("review_expired", "control.end", { config: { outcome: "failure" } })],
      edges: [edge("start", "rate"), edge("rate", "over"), edge("over", "review", "true"), edge("over", "fine", "false"),
        edge("review", "reviewed", "approved"), edge("review", "not_reviewed", "rejected"), edge("review", "review_expired", "timeout")],
    },
  },
];
export const builtinTemplate = (id: string) => BUILTIN_TEMPLATES.find((t) => t.id === id);
