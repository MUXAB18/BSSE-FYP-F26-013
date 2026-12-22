import { answers, ask, askParams, doc, edge, finish, onError, step, urlParam } from "./kit";
import type { LibraryTemplate } from "./types";

/** The buyer-facing delivery templates share one shape: a person approves, then a small JSON message goes to the company's own messaging address. */
const tail = (confirmFrom: string) => ({
  nodes: [step("tag", "Say what the message is", "data.set_fields", { config: { values: { request: "" } }, inputs: { source: "nodes.shape.output" } }),
    step("send", "Send to the messaging address", "net.http_send", { config: { method: "POST", url: "" }, inputs: { body: "nodes.tag.output" } }),
    finish("sent", "Message sent"), finish("declined", "Not sent: decided against"), finish("unanswered", "Not sent: nobody answered", "failure"), finish("failed_send", "The messaging address did not accept it", "failure")],
  edges: [...answers(confirmFrom, { approved: "shape", rejected: "declined", timeout: "unanswered" }), edge("shape", "tag"), edge("tag", "send"), edge("send", "sent"), onError("send", "failed_send")],
});
const withKind = (t: ReturnType<typeof tail>, request: string) => ({ nodes: t.nodes.map((n) => (n.id === "tag" ? { ...n, config: { values: { request } } } : n)), edges: t.edges });

export const DELIVERY_TEMPLATES: LibraryTemplate[] = [
  // 15 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:delivery-risk-detection", name: "Delivery risk detection", category: "delivery", version: 1, risks: [],
    description: "When the business rules find an order at risk of missing its promised ship date, read the order and alert a manager, escalating if nobody answers.",
    trigger: { kind: "event", summary: "The rules engine raises a delivery risk (delivery.risk_detected)" },
    graph: {
      nodes: [step("start", "A delivery risk was found", "trigger.event", { config: { topic: "delivery.risk_detected", conditions: [{ path: "severity", op: "in", value: ["medium", "high"] }] } }),
        step("order", "Read the order", "sialtrace.order.get", { inputs: { orderId: "trigger.orderId" } }),
        ask("alert", "Manager looks at the risk", '"Delivery risk (" + trigger.severity + ") on order " + trigger.orderCode', 'trigger.message + " Promised ship date: " + coalesce(nodes.order.output.order.promisedShipDate, "not set") + "."', { hours: 24, escalate: true }),
        finish("seen", "Seen"), finish("dismissed", "Dismissed"), finish("unanswered", "Nobody answered", "failure"), finish("unreadable", "The order could not be read", "failure")],
      edges: [edge("start", "order"), edge("order", "alert"), onError("order", "unreadable"), ...answers("alert", { approved: "seen", rejected: "dismissed", timeout: "unanswered" })],
    },
    params: [
      { key: "severity", label: "Severities that matter", help: "Risks of other severities are ignored by this workflow.", type: "multichoice", required: false, default: ["medium", "high"], options: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }], sample: ["high"], targets: [{ node: "start", at: "config.conditions.0.value" }] },
      ...askParams(["alert"], { hours: 24 }),
    ],
    approvals: ["A manager acknowledges or dismisses the alert. If nobody answers in time it escalates to the next role up."],
    failureHandling: ["If the order cannot be read the run ends as failed.", "An alert nobody answers escalates, then closes as not answered and the run ends as failed."],
    documentation: doc("Puts a delivery risk in front of a person with the order's details.",
      ["Starts when a business rule raises a delivery risk at the severities you chose.", "Reads the order for its promised ship date.", "Asks a manager to look, with the rule's message."],
      ["It does not change the promised date or the order.", "It does not recalculate: use \"Recalculation request\" for that.", "It does not tell the buyer."],
      ["The event comes from your business rules: write a rule that raises a delivery risk under Business rules."]),
  },
  // 16 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:recalculation-request", name: "Recalculation request", category: "delivery", version: 1, risks: [],
    description: "When an order in the status you choose is updated (dates, total, PO number), ask the Delivery Risk agent to recalculate the delivery promise.",
    trigger: { kind: "event", summary: "An order changes (order.updated) while in the status you choose" },
    graph: {
      nodes: [step("start", "An order was updated", "trigger.event", { config: { topic: "order.updated", conditions: [{ path: "status", op: "eq", value: "in_production" }] } }),
        step("pick", "Pick the order", "data.map_fields", { config: { mapping: { orderId: "orderId" } }, inputs: { source: "trigger" } }),
        step("agent", "Ask the Delivery Risk agent", "sialtrace.agent.request_run", { inputs: { agentId: '"delivery-risk"', input: "nodes.pick.output" } }),
        finish("queued", "Recalculation requested"), finish("not_queued", "The agent could not be started", "failure")],
      edges: [edge("start", "pick"), edge("pick", "agent"), edge("agent", "queued"), onError("agent", "not_queued")],
    },
    params: [{ key: "status", label: "Only orders in this status", help: "Updates to orders in other statuses are ignored.", type: "choice", required: false, default: "in_production",
      options: [{ value: "confirmed", label: "Confirmed" }, { value: "in_production", label: "In production" }, { value: "ready_to_ship", label: "Ready to ship" }], sample: "confirmed", targets: [{ node: "start", at: "config.conditions.0.value" }] }],
    approvals: ["None is needed to ask for a recalculation: the agent only reads and writes an assessment. If it recommends a high-risk action, that goes to the approval center."],
    failureHandling: ["If the agent cannot be started (switched off, no permission, over its daily limit) the run ends as failed and says why."],
    documentation: doc("Keeps the delivery promise honest when an order changes.",
      ["Starts when an order in your chosen status is updated.", "Queues a run of the Delivery Risk agent for that order."],
      ["It does not move the promised date.", "It does not contact the buyer.", "It does not run for every status unless you start several copies."],
      ["Each update starts one agent run, so a busy order uses the agent's daily limit faster."]),
  },
  // 17 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:approved-delivery-update", name: "Approved delivery update", category: "delivery", version: 1, risks: ["buyer_message", "external_send"],
    description: "After a delivery date change is approved, a manager releases a notice of the new promised date to your messaging address for the buyer.",
    trigger: { kind: "event", summary: "A delivery-date-change approval is approved (approval.decided)" },
    graph: {
      nodes: [step("start", "A date change was approved", "trigger.event", { config: { topic: "approval.decided", filter: 'trigger.kind == "delivery_date_change" && trigger.outcome == "approved" && trigger.entityType == "order"' } }),
        step("order", "Read the order", "sialtrace.order.get", { inputs: { orderId: "trigger.entityId" } }),
        ask("confirm", "Manager releases the update", '"Tell the buyer about the new delivery date for order " + nodes.order.output.order.code + "?"', '"New promised ship date: " + coalesce(nodes.order.output.order.promisedShipDate, "not set") + ". Approving sends this to your messaging address."', { role: "manager" }),
        step("shape", "Pick what to send", "data.map_fields", { config: { mapping: { orderId: "id", code: "code", customerId: "customerId", status: "status", promisedShipDate: "promisedShipDate" } }, inputs: { source: "nodes.order.output.order" } }),
        ...withKind(tail("confirm"), "delivery_date_update").nodes, finish("unreadable", "The order could not be read", "failure")],
      edges: [edge("start", "order"), edge("order", "confirm"), onError("order", "unreadable"), ...withKind(tail("confirm"), "delivery_date_update").edges],
    },
    params: [
      urlParam("url", "Messaging address", "The https address that delivers the message to the buyer (your WhatsApp or email bridge). It must be a public address.", [{ node: "send", at: "config.url" }]),
      ...askParams(["confirm"]),
    ],
    approvals: ["The date change itself was already approved in the approval center. A second, separate approval from a manager is required before anything is sent to the buyer."],
    failureHandling: ["If the order cannot be read the run ends as failed.", "A question nobody answers closes as not answered and nothing is sent.", "If the messaging address refuses or cannot be reached the run ends as failed."],
    documentation: doc("Tells the buyer about a date change only after it is approved and released.",
      ["Starts when an approval of kind delivery date change is approved.", "Reads the order's current promised date.", "Asks a manager to release the update.", "Sends the order code, status and promised date to your messaging address."],
      ["It does not change the date: that was decided in the approval.", "It does not send worker or vendor names."]),
  },
  // 18 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:shipment-tracking-notification", name: "Shipment tracking notification", category: "delivery", version: 1, risks: ["buyer_message", "external_send"],
    description: "When an order is marked shipped, a manager releases a shipment notice to your messaging address, if the buyer has a channel on.",
    trigger: { kind: "event", summary: "An order is marked shipped (order.shipped)" },
    graph: {
      nodes: [step("start", "Order shipped", "trigger.event", { config: { topic: "order.shipped" } }),
        step("order", "Read the order", "sialtrace.order.get", { inputs: { orderId: "trigger.orderId" } }),
        step("prefs", "Read the buyer's channels", "sialtrace.buyer.communication_preferences", { inputs: { customerId: "nodes.order.output.order.customerId" } }),
        step("has", "Any channel switched on?", "control.branch", { config: { expr: "len(nodes.prefs.output.enabled) > 0" } }),
        ask("confirm", "Manager releases the notice", '"Tell the buyer order " + trigger.code + " has shipped?"', '"Channels on: " + join(nodes.prefs.output.enabled, ", ") + ". Approving sends the notice to your messaging address."', { role: "manager" }),
        step("shape", "Pick what to send", "data.map_fields", { config: { mapping: { orderId: "id", code: "code", customerId: "customerId", status: "status", promisedShipDate: "promisedShipDate" } }, inputs: { source: "nodes.order.output.order" } }),
        ...withKind(tail("confirm"), "order_shipped").nodes, finish("no_channel", "The buyer has no channel on", "failure"), finish("unreadable", "The buyer's channels could not be read", "failure"), finish("order_unreadable", "The order could not be read", "failure")],
      edges: [edge("start", "order"), edge("order", "prefs"), onError("order", "order_unreadable"), edge("prefs", "has"), onError("prefs", "unreadable"), edge("has", "confirm", "true"), edge("has", "no_channel", "false"), ...withKind(tail("confirm"), "order_shipped").edges],
    },
    params: [
      urlParam("url", "Messaging address", "The https address that delivers the notice to the buyer (your WhatsApp or email bridge). It must be a public address.", [{ node: "send", at: "config.url" }]),
      ...askParams(["confirm"]),
    ],
    approvals: ["A manager approves before anything is sent."],
    failureHandling: ["A buyer with no channel switched on ends the run as failed and nothing is sent.", "A question nobody answers closes as not answered and nothing is sent.", "If the messaging address refuses or cannot be reached the run ends as failed."],
    documentation: doc("A shipment notice a manager releases.",
      ["Starts when an order is marked shipped.", "Checks the buyer has a channel switched on.", "Asks a manager to approve.", "Sends the order code, status and promised ship date to your messaging address."],
      ["It carries no carrier or tracking number: Exora does not hold one yet. If your bridge can add it from the order code, it can.", "It sends no worker or vendor names."]),
  },
];
