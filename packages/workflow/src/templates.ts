import type { GraphInput } from "./definition";
import { DELIVERY_PROMISE_TEMPLATES } from "./templates-delivery";
import { edge, end, node } from "./testkit-nodes";

/**
 * Starting points a company can copy into a new workflow (GET /v1/workflow-templates). They are code, so they ship with a version
 * of the platform and a test checks that every one still validates against the real node registry. Each uses only nodes and
 * events that exist today; nothing here pretends to send an invoice or book a shipment.
 */
export interface BuiltinTemplate { id: string; name: string; description: string; category: string; graph: GraphInput }

/** A step with a name a person can read on the canvas (the plain `node` helper names it after its id). */
const step = (id: string, name: string, type: string, extra: Parameters<typeof node>[2] = {}) => ({ ...node(id, type, extra), name });
const finish = (id: string, name: string, outcome: "success" | "failure" = "success") => ({ ...node(id, "control.end", outcome === "success" ? {} : { config: { outcome } }), name });

const RAW: readonly BuiltinTemplate[] = [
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
  {
    id: "builtin:ask-delivery-risk-agent", name: "Ask the Delivery Risk agent about an order", category: "agents",
    description: "Started by hand with an order id. Queues a run of the Delivery Risk agent and ends. The agent answers when a worker has run it; use the template below to act on the answer. Needs the agent switched on under AI agents.",
    graph: {
      nodes: [node("start", "trigger.manual"),
        node("args", "data.map_fields", { config: { mapping: { orderId: "orderId" } }, inputs: { source: "trigger" } }),
        node("ask", "sialtrace.agent.request_run", { inputs: { agentId: '"delivery-risk"', input: "nodes.args.output" } }), end("queued")],
      edges: [edge("start", "args"), edge("args", "ask"), edge("ask", "queued")],
    },
  },
  {
    id: "builtin:agent-result-review", name: "When an agent finishes: ask a manager to look", category: "agents",
    description: "Starts when any AI agent run completes. If it succeeded, reads the result and asks a manager to look at it before anyone relies on it; a run that failed or was cancelled just ends.",
    graph: {
      nodes: [node("start", "trigger.event", { config: { topic: "agent.run_completed" } }),
        node("ok", "control.branch", { config: { expr: 'trigger.status == "succeeded"' } }),
        node("get", "sialtrace.agent.get_run", { inputs: { runId: "trigger.runId" } }),
        node("review", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Review what the " + nodes.get.output.run.agentName + " found"' } }),
        end("reviewed"), end("not_succeeded"), node("declined", "control.end", { config: { outcome: "failure" } }), node("expired", "control.end", { config: { outcome: "failure" } })],
      edges: [edge("start", "ok"), edge("ok", "get", "true"), edge("ok", "not_succeeded", "false"), edge("get", "review"),
        edge("review", "reviewed", "approved"), edge("review", "declined", "rejected"), edge("review", "expired", "timeout")],
    },
  },
  {
    id: "builtin:overdue-invoice-escalation", name: "Overdue invoices: escalate by how late", category: "payments",
    description: "Every morning, looks for overdue invoices. If any are a month or more late it asks the owner to step in; if the oldest is a week or more late it asks a manager; anything newer is left alone. Reads invoices only; it never sends a reminder by itself.",
    graph: {
      nodes: [step("start", "Every day at 09:00", "trigger.schedule", { config: { kind: "daily", time: "09:00", timezone: "Asia/Karachi" } }),
        step("overdue", "Find overdue invoices", "sialtrace.invoice.list", { inputs: { status: '"overdue"' } }),
        step("any", "Any overdue?", "control.branch", { config: { expr: "nodes.overdue.output.count > 0" } }),
        step("worst", "Oldest overdue (days)", "data.aggregate", { config: { op: "max", field: "daysLate" }, inputs: { items: "nodes.overdue.output.items" } }),
        step("level", "How late?", "control.switch", { config: { case_1: "nodes.worst.output.value >= 30", case_2: "nodes.worst.output.value >= 7" } }),
        step("ask_owner", "Ask the owner", "approval.human", { config: { assigneeRole: "owner" }, inputs: { title: 'string(nodes.overdue.output.count) + " invoices are overdue; the oldest is " + string(nodes.worst.output.value) + " days late"', summary: '"A month or more late. Please decide how to follow up."' } }),
        step("ask_manager", "Ask a manager", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: 'string(nodes.overdue.output.count) + " invoices are overdue; the oldest is " + string(nodes.worst.output.value) + " days late"', summary: '"A week or more late. Please follow up with the buyer."' } }),
        finish("none", "Nothing overdue"), finish("recent", "Only recently late"),
        finish("owner_done", "Owner took it"), finish("owner_no", "Owner declined", "failure"), finish("owner_late", "Owner did not answer", "failure"),
        finish("manager_done", "Manager took it"), finish("manager_no", "Manager declined", "failure"), finish("manager_late", "Manager did not answer", "failure")],
      edges: [edge("start", "overdue"), edge("overdue", "any"), edge("any", "worst", "true"), edge("any", "none", "false"), edge("worst", "level"),
        edge("level", "ask_owner", "case_1"), edge("level", "ask_manager", "case_2"), edge("level", "recent", "default"),
        edge("ask_owner", "owner_done", "approved"), edge("ask_owner", "owner_no", "rejected"), edge("ask_owner", "owner_late", "timeout"),
        edge("ask_manager", "manager_done", "approved"), edge("ask_manager", "manager_no", "rejected"), edge("ask_manager", "manager_late", "timeout")],
    },
  },
  {
    id: "builtin:delivery-risk-to-agent", name: "Delivery at risk: ask the Delivery Risk agent", category: "agents",
    description: "When a business rule finds a delivery at risk, queues a run of the Delivery Risk agent for that order. Pair it with \"When an agent finishes: ask a manager to look\" to act on the answer. Needs the agent switched on under AI agents.",
    graph: {
      nodes: [step("start", "A delivery is at risk", "trigger.event", { config: { topic: "delivery.risk_detected" } }),
        step("args", "Pick the order", "data.map_fields", { config: { mapping: { orderId: "orderId" } }, inputs: { source: "trigger" } }),
        step("ask", "Run the Delivery Risk agent", "sialtrace.agent.request_run", { inputs: { agentId: '"delivery-risk"', input: "nodes.args.output" } }),
        finish("queued", "Queued")],
      edges: [edge("start", "args"), edge("args", "ask"), edge("ask", "queued")],
    },
  },
  {
    id: "builtin:route-incoming-by-type", name: "Incoming message: route by type", category: "integrations",
    description: "Started by a call to the workflow's secret address with a body such as {\"type\": \"complaint\", \"message\": \"...\"}. A complaint goes to the owner, a payment note goes to a manager, anything else just ends. Change the words in the Switch to match what your sender uses.",
    graph: {
      nodes: [step("start", "Message arrives", "trigger.webhook"),
        step("route", "What kind?", "control.switch", { config: { case_1: 'lower(coalesce(trigger.data.type, "")) == "complaint"', case_2: 'lower(coalesce(trigger.data.type, "")) == "payment"' } }),
        step("owner", "Ask the owner", "approval.human", { config: { assigneeRole: "owner" }, inputs: { title: '"Buyer complaint: " + coalesce(trigger.data.message, "(no message)")' } }),
        step("manager", "Ask a manager", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Payment note: " + coalesce(trigger.data.message, "(no message)")' } }),
        finish("other", "Other: nothing to do"),
        finish("owner_done", "Owner has seen it"), finish("owner_no", "Owner declined", "failure"), finish("owner_late", "Owner did not answer", "failure"),
        finish("manager_done", "Manager has seen it"), finish("manager_no", "Manager declined", "failure"), finish("manager_late", "Manager did not answer", "failure")],
      edges: [edge("start", "route"), edge("route", "owner", "case_1"), edge("route", "manager", "case_2"), edge("route", "other", "default"),
        edge("owner", "owner_done", "approved"), edge("owner", "owner_no", "rejected"), edge("owner", "owner_late", "timeout"),
        edge("manager", "manager_done", "approved"), edge("manager", "manager_no", "rejected"), edge("manager", "manager_late", "timeout")],
    },
  },
  {
    id: "builtin:intake-check-then-approve", name: "Incoming request: check it, then ask a manager", category: "integrations",
    description: "Started by a call to the workflow's secret address. Checks that the body has an order code, a buyer and a quantity; a request with something missing ends with a note of what is missing, and a complete one goes to a manager to approve. Edit the list of required fields in the check.",
    graph: {
      nodes: [step("start", "Request arrives", "trigger.webhook"),
        step("check", "Has everything?", "data.validate", { config: { required: ["orderCode", "buyer", "quantity"] }, inputs: { data: "trigger.data" } }),
        step("ask", "Ask a manager", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Request for " + string(trigger.data.orderCode) + " from " + string(trigger.data.buyer)', summary: '"Quantity: " + string(trigger.data.quantity)' } }),
        finish("incomplete", "Rejected: something missing", "failure"),
        finish("done", "Approved"), finish("no", "Declined", "failure"), finish("late", "Nobody answered", "failure")],
      edges: [edge("start", "check"), edge("check", "ask", "valid"), edge("check", "incomplete", "invalid"),
        edge("ask", "done", "approved"), edge("ask", "no", "rejected"), edge("ask", "late", "timeout")],
    },
  },
  {
    id: "builtin:order-confirmed-notify-system", name: "Order confirmed: tell another system", category: "integrations",
    description: "When an order is confirmed, a manager signs off, and then the order's code, status and total are sent as JSON to a web address you choose (an accounting tool, a spreadsheet hook, your own server). Change the address in the last step; it must be a public https address and, in production, listed in FLOW_HTTP_ALLOW_HOSTS.",
    graph: {
      nodes: [step("start", "Order confirmed", "trigger.event", { config: { topic: "order.approved" } }),
        step("signoff", "Manager signs off", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Send order " + trigger.code + " to the other system?"' } }),
        step("shape", "Pick what to send", "data.map_fields", { config: { mapping: { orderId: "orderId", code: "code", status: "status", totalAmountMinor: "totalAmountMinor", promisedShipDate: "promisedShipDate" } }, inputs: { source: "trigger" } }),
        step("send", "Send to the web address", "net.http_send", { config: { method: "POST", url: "https://example.com/hooks/exora-orders" }, inputs: { body: "nodes.shape.output" } }),
        finish("sent", "Sent"), finish("declined", "Not sent: declined", "failure"), finish("expired", "Not sent: nobody answered", "failure")],
      edges: [edge("start", "signoff"), edge("signoff", "shape", "approved"), edge("signoff", "declined", "rejected"), edge("signoff", "expired", "timeout"),
        edge("shape", "send"), edge("send", "sent")],
    },
  },
  {
    id: "builtin:watch-web-address", name: "Watch a web address", category: "monitoring",
    description: "Every 15 minutes, opens a web address (a buyer's portal, a supplier's status page, your own server's health check). If it answers with anything other than success, or does not answer at all, a manager is asked to look. Change the address in the first step; it must be a public https address.",
    graph: {
      nodes: [step("start", "Every 15 minutes", "trigger.schedule", { config: { kind: "interval", everyMinutes: 15 } }),
        step("check", "Open the address", "net.http_get", { config: { url: "https://example.com/health", timeoutMs: 10000 } }),
        step("up", "Answered with success?", "control.branch", { config: { expr: "nodes.check.output.ok" } }),
        step("either", "Either way it failed", "control.join", { config: { mode: "any" } }),
        step("alert", "Ask a manager to look", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"The web address did not answer as expected (" + string(coalesce(nodes.check.output.status, "no answer")) + ")"' } }),
        finish("fine", "All good"), finish("seen", "A manager has seen it"), finish("ignored", "Dismissed", "failure"), finish("unanswered", "Nobody answered", "failure")],
      edges: [edge("start", "check"), edge("check", "up"), edge("check", "either", "on_error"), edge("up", "fine", "true"), edge("up", "either", "false"),
        edge("either", "alert"), edge("alert", "seen", "approved"), edge("alert", "ignored", "rejected"), edge("alert", "unanswered", "timeout")],
    },
  },
  ...DELIVERY_PROMISE_TEMPLATES,
];

/**
 * Where each step sits on the canvas, worked out when the file loads, so a template opens laid out instead of every step stacked at the corner:
 * one column per step of the longest path from the start, one row per step in a column, a column centred on the middle.
 */
export function laidOut(graph: GraphInput): GraphInput {
  const out = new Map<string, string[]>(), indeg = new Map<string, number>();
  for (const n of graph.nodes) { out.set(n.id!, []); indeg.set(n.id!, 0); }
  for (const e of graph.edges) if (out.has(e.from) && out.has(e.to)) { out.get(e.from)!.push(e.to); indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1); }
  const layer = new Map<string, number>(), left = new Map(indeg), queue = [...indeg].filter(([, d]) => d === 0).map(([id]) => id);
  for (const id of queue) layer.set(id, 0);
  for (let i = 0; i < queue.length; i++) {
    for (const to of out.get(queue[i]!) ?? []) {
      layer.set(to, Math.max(layer.get(to) ?? 0, (layer.get(queue[i]!) ?? 0) + 1));
      left.set(to, (left.get(to) ?? 1) - 1);
      if (left.get(to) === 0) queue.push(to);
    }
  }
  const members = new Map<number, string[]>();
  for (const n of graph.nodes) { const l = layer.get(n.id!) ?? 0; members.set(l, [...(members.get(l) ?? []), n.id!]); }
  const at = new Map<string, { x: number; y: number }>();
  for (const [l, ids] of members) ids.forEach((id, row) => at.set(id, { x: l * 280, y: Math.round((row - (ids.length - 1) / 2) * 120) + 240 }));
  return { ...graph, nodes: graph.nodes.map((n) => ({ ...n, position: at.get(n.id!) ?? { x: 0, y: 0 } })) };
}

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = RAW.map((t) => ({ ...t, graph: laidOut(t.graph) }));
export const builtinTemplate = (id: string) => BUILTIN_TEMPLATES.find((t) => t.id === id);
