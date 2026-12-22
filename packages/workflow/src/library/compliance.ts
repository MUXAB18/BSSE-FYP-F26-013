import { answers, ask, askParams, doc, edge, finish, onError, step, urlParam } from "./kit";
import type { LibraryTemplate, TemplateParam } from "./types";

const CHECKLIST = "Check that the test reports, certificates and buyer-specific documents are on file before production starts.";

export const COMPLIANCE_TEMPLATES: LibraryTemplate[] = [
  // 19 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:missing-compliance-document-reminder", name: "Missing compliance document reminder", category: "compliance", version: 1, risks: [],
    description: "When an order is confirmed, a manager is reminded to check the compliance documents are in place. If they say no or do not answer, the owner is asked.",
    trigger: { kind: "event", summary: "An order is confirmed (order.approved)" },
    graph: {
      nodes: [step("start", "Order confirmed", "trigger.event", { config: { topic: "order.approved" } }),
        ask("remind", "Manager checks the documents", '"Compliance documents for order " + trigger.code', `"${CHECKLIST}"`),
        step("either", "Not confirmed, or no answer", "control.join", { config: { mode: "any" } }),
        ask("chase", "Owner is asked", '"Compliance documents may be missing for order " + trigger.code', '"The manager did not confirm the documents are in place. Please check before production goes further."', { role: "owner", hours: 24 }),
        finish("in_place", "Documents confirmed in place"), finish("seen", "Owner has seen it"), finish("owner_declined", "Owner dismissed it", "failure"), finish("owner_unanswered", "Nobody answered", "failure")],
      edges: [edge("start", "remind"), edge("remind", "in_place", "approved"), edge("remind", "either", "rejected"), edge("remind", "either", "timeout"), edge("either", "chase"), ...answers("chase", { approved: "seen", rejected: "owner_declined", timeout: "owner_unanswered" })],
    },
    params: [
      { key: "checklist", label: "What to check", help: "The reminder text the manager sees. List the documents your buyers ask for.", type: "multiline", required: false, default: CHECKLIST, max: 500, sample: "Check the fabric test report and the buyer's social compliance certificate.", targets: [{ node: "remind", at: "inputs.summary" }] },
      { key: "assignee", label: "Who is reminded first", help: "The role asked first.", type: "choice", required: false, default: "manager", options: [{ value: "owner", label: "Owner" }, { value: "manager", label: "Manager" }, { value: "supervisor", label: "Supervisor" }], sample: "supervisor", targets: [{ node: "remind", at: "config.assigneeRole" }] },
      { key: "escalateTo", label: "Who is asked if the answer is no", help: "The role asked when the first one says the documents are not in place, or does not answer.", type: "choice", required: false, default: "owner", options: [{ value: "owner", label: "Owner" }, { value: "manager", label: "Manager" }], sample: "manager", targets: [{ node: "chase", at: "config.assigneeRole" }] },
      { key: "waitHours", label: "Hours to wait for each answer", help: "Each question closes after this long.", type: "integer", required: false, default: 48, min: 1, max: 720, sample: 24, targets: [{ node: "remind", at: "config.timeoutMs", scale: 3_600_000 }, { node: "chase", at: "config.timeoutMs", scale: 3_600_000 }] },
    ] as TemplateParam[],
    approvals: ["A manager confirms the documents are in place. If they say no or do not answer, the owner is asked. Both answers are recorded; nothing is blocked or released by them."],
    failureHandling: ["No answer from the manager does not end the run: it passes to the owner.", "An owner who does not answer ends the run as failed so the gap is visible in the history."],
    documentation: doc("A reminder with a second line of defence, for compliance paperwork.",
      ["Starts when an order is confirmed.", "Shows a manager your checklist and asks them to confirm.", "If they say it is not in place, or do not answer, asks the owner."],
      ["Exora does not store compliance documents yet, so it cannot check that any exist: it asks a person.", "It does not block the order or production."]),
  },
  // 20 --------------------------------------------------------------------------------------------------------------------
  {
    testPayload: { orderId: "3d6a1f0e-6f0b-4c1c-8a55-0a5f3c2b9e11" },
    id: "library:traceability-history-export-request", name: "Traceability history export request", category: "compliance", version: 1, risks: ["external_send"],
    description: "Press Run on an order to ask for its traceability export: an owner approves, and a request with the order's id and stage counts goes to your records system.",
    trigger: { kind: "manual", summary: "A person presses Run and gives the order id: {\"orderId\": \"…\"}" },
    graph: {
      nodes: [step("start", "Run for an order", "trigger.manual"),
        step("check", "Is there an order?", "data.validate", { config: { required: ["orderId"] }, inputs: { data: "trigger" } }),
        step("progress", "Read the order's production history", "sialtrace.production.progress", { inputs: { orderId: "trigger.orderId" } }),
        ask("confirm", "Owner approves the export request", '"Export the traceability history of order " + nodes.progress.output.order.code + "?"', 'string(nodes.progress.output.stagesDone) + " of " + string(nodes.progress.output.stagesTotal) + " stages are recorded. Approving sends the request to your records system. Worker and vendor names are never included."', { role: "owner" }),
        step("shape", "Pick what to send", "data.map_fields", { config: { mapping: { orderId: "order.id", code: "order.code", lots: "lots", stagesTotal: "stagesTotal", stagesDone: "stagesDone" } }, inputs: { source: "nodes.progress.output" } }),
        step("tag", "Say what the message is", "data.set_fields", { config: { values: { request: "traceability_export" } }, inputs: { source: "nodes.shape.output" } }),
        step("send", "Send to the records system", "net.http_send", { config: { method: "POST", url: "" }, inputs: { body: "nodes.tag.output" } }),
        finish("sent", "Export requested"), finish("no_order", "No order was given", "failure"), finish("declined", "Not sent: declined"), finish("unanswered", "Not sent: nobody answered", "failure"),
        finish("failed_send", "The records system did not accept it", "failure"), finish("unreadable", "The order's history could not be read", "failure")],
      edges: [edge("start", "check"), edge("check", "progress", "valid"), edge("check", "no_order", "invalid"), edge("progress", "confirm"), onError("progress", "unreadable"),
        ...answers("confirm", { approved: "shape", rejected: "declined", timeout: "unanswered" }), edge("shape", "tag"), edge("tag", "send"), edge("send", "sent"), onError("send", "failed_send")],
    },
    params: [
      urlParam("url", "Records system address", "The https address that receives the export request. It must be a public address.", [{ node: "send", at: "config.url" }]),
      ...askParams(["confirm"], { role: "owner" }),
    ],
    approvals: ["An owner must approve before the request leaves Exora."],
    failureHandling: ["No order id ends the run as failed.", "If the history cannot be read the run ends as failed.", "A question nobody answers closes as not answered and nothing is sent.", "If the records system refuses or cannot be reached the run ends as failed."],
    documentation: doc("Starts a traceability export without handing out the details.",
      ["A person runs it with an order id.", "Reads the order's production stages.", "Asks an owner to approve.", "Sends the order id and code, number of lots and stage counts to your records system, which pulls the rest through its own access."],
      ["It does not send stage rows, quantities per worker, or any vendor or worker names: that data is internal.", "It does not build a buyer-facing trace page.", "It does not send without an approval."]),
  },
];
