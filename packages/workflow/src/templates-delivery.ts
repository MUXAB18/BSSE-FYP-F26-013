import type { GraphInput } from "./definition";
import { edge, node } from "./testkit-nodes";

/**
 * The automated response of the Delivery Promise Engine (docs/DELIVERY_PROMISE_ENGINE.md section 10), as ready-made workflows.
 *
 * One workflow per supported event, because each event carries different facts (an order, a lot stage, a vendor). Every one does the same:
 *   1. the event arrives            2. the affected open orders are found and the engine predicts each, with the inputs the run-as person may read
 *   3. each answer is stored with its model version, inputs and assumptions, and compared with the promised date
 *   4. if the outlook needs a person (the rules are in the engine, not here), approval requests are opened with the buyer's message drafted and held
 *   5. a separate workflow releases that message to the buyer only when the approval is approved.
 *
 * The forecast is the engine's own simulation: nothing in these graphs estimates a date, and they contain no model and no web request.
 * Only events that have a real source today are used (docs/TRIGGERS.md).
 */
const step = (id: string, name: string, type: string, extra: Parameters<typeof node>[2] = {}) => ({ ...node(id, type, extra), name });
const finish = (id: string, name: string, outcome: "success" | "failure" = "success") => ({ ...node(id, "control.end", outcome === "success" ? {} : { config: { outcome } }), name });

interface Recheck { slug: string; name: string; topic: string; reason: string; trigger: string; pick: Record<string, string>; conditions?: { path: string; op: string; value: unknown }[]; blurb: string }

const RECHECKS: Recheck[] = [
  { slug: "delay", name: "Delivery promise: a delay was detected", topic: "delivery.risk_detected", reason: "production_delay_detected", trigger: "A business rule found a delivery at risk", pick: { orderId: "trigger.orderId" },
    blurb: "When a business rule finds a delivery at risk (a production delay), the engine recalculates that order's delivery date." },
  { slug: "stage-completed", name: "Delivery promise: a stage was completed", topic: "production.stage_completed", reason: "stage_completed", trigger: "A lot finished a stage", pick: { lotStageId: "trigger.lotStageId" },
    blurb: "When a lot finishes a stage, the engine recalculates the delivery date of that lot's order." },
  { slug: "vendor-assigned", name: "Delivery promise: a vendor was assigned", topic: "vendor.assigned", reason: "vendor_assigned", trigger: "A vendor was assigned to a lot's stage", pick: { lotStageId: "trigger.lotStageId" },
    blurb: "When a vendor is assigned to a lot's stage, the engine recalculates the delivery date of that lot's order, because the new workshop has its own capacity and queue." },
  { slug: "capacity-changed", name: "Delivery promise: vendor capacity changed", topic: "vendor.capacity_changed", reason: "vendor_capacity_changed", trigger: "A vendor's daily capacity was changed", pick: { vendorId: "trigger.vendorId" },
    blurb: "When a vendor's daily capacity is changed, the engine recalculates every open order with work waiting at that vendor (up to the limit you set)." },
  { slug: "quantity-changed", name: "Delivery promise: order quantity changed", topic: "order.quantity_changed", reason: "order_quantity_changed", trigger: "The quantity of an order line was changed", pick: { orderId: "trigger.orderId" },
    blurb: "When the quantity of an order line changes, the engine recalculates that order's delivery date." },
  { slug: "buyer-request", name: "Delivery promise: the buyer asked for another date", topic: "order.updated", reason: "buyer_delivery_change", trigger: "An order's requested ship date was changed", pick: { orderId: "trigger.orderId" },
    conditions: [{ path: "changed", op: "contains", value: "requestedShipDate" }],
    blurb: "When an order's requested ship date changes, the engine recalculates that order and a person is asked if the new date is out of reach." },
];

const recheck = (r: Recheck) => ({
  id: `builtin:delivery-promise-${r.slug}`, name: r.name, category: "orders",
  description: `${r.blurb} Each answer is stored with the inputs it rests on and compared with the promised date. If a person should look, an approval is opened with the buyer's message drafted and held. Nothing is sent to the buyer, and no order is changed.`,
  graph: {
    nodes: [
      step("start", r.trigger, "trigger.event", { config: { topic: r.topic, ...(r.conditions ? { conditions: r.conditions } : {}) } }),
      step("recalc", "Recalculate with the Delivery Promise Engine", "sialtrace.delivery.recalculate", { config: { maxOrders: 20 }, inputs: { reason: JSON.stringify(r.reason), ...r.pick } }),
      step("what", "What came out?", "control.switch", { config: { case_1: "nodes.recalc.output.reviewCount > 0", case_2: "nodes.recalc.output.failed > 0" } }),
      step("ask", "Ask staff to review (message drafted, held)", "sialtrace.delivery.request_review", { inputs: { predictionIds: "nodes.recalc.output.reviewPredictionIds" } }),
      finish("asked", "Review requested; nothing sent to the buyer"), finish("fine", "Delivery still looks fine"),
      finish("unpredicted", "Some orders could not be predicted: see the stored predictions", "failure"),
      finish("not_recalculated", "The engine could not run", "failure"), finish("not_asked", "The review could not be requested", "failure"),
    ],
    edges: [edge("start", "recalc"), edge("recalc", "what"), edge("what", "ask", "case_1"), edge("what", "unpredicted", "case_2"), edge("what", "fine", "default"),
      edge("ask", "asked"), edge("recalc", "not_recalculated", "on_error"), edge("ask", "not_asked", "on_error")],
  } as GraphInput,
});

const publish = {
  id: "builtin:delivery-promise-release-update", name: "Delivery promise: release the approved buyer update", category: "orders",
  description: "When staff approve a delivery estimate that the Delivery Promise Engine drafted, releases the drafted message through the buyer's own channels. Sends nothing for an approval that was rejected, sent back, expired or cancelled, or if a newer prediction has changed the outlook. The message holds only the order, its status and the estimated dates. The person this workflow runs as must be allowed to approve buyer messages.",
  graph: {
    nodes: [
      step("start", "A delivery estimate was approved", "trigger.event", { config: { topic: "approval.decided", filter: 'trigger.kind == "delivery_date_change" && trigger.outcome == "approved" && trigger.sourceRef == "delivery-promise"' } }),
      step("publish", "Release the drafted message to the buyer", "sialtrace.delivery.publish_update", { inputs: { approvalId: "trigger.approvalId" } }),
      finish("sent", "Buyer update released"), finish("held", "Nothing was sent: the approval no longer stands", "failure"),
    ],
    edges: [edge("start", "publish"), edge("publish", "sent"), edge("publish", "held", "on_error")],
  } as GraphInput,
};

export const DELIVERY_PROMISE_TEMPLATES = [...RECHECKS.map(recheck), publish];
