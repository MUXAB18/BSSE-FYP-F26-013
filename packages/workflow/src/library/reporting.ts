import { doc, edge, finish, languageParam, onError, step, timeParam, weekdayParam } from "./kit";
import type { LibraryTemplate } from "./types";

export const REPORTING_TEMPLATES: LibraryTemplate[] = [
  // 24 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:weekly-exporter-report", name: "Weekly exporter report", category: "reporting", version: 1, risks: [],
    description: "Every week, asks the Business Reporting agent for an overview of orders, production and payments. The report is for the exporter's own team.",
    trigger: { kind: "schedule", summary: "Every week on a day and time you choose" },
    graph: {
      nodes: [step("start", "Every week", "trigger.schedule", { config: { kind: "weekly", days: [1], time: "08:00", timezone: "Asia/Karachi" } }),
        step("args", "Say what to report", "data.set_fields", { config: { values: { focus: "overview", language: "en" } } }),
        step("agent", "Ask the Business Reporting agent", "sialtrace.agent.request_run", { inputs: { agentId: '"business-reporting"', input: "nodes.args.output" } }),
        finish("queued", "Report requested"), finish("not_queued", "The agent could not be started", "failure")],
      edges: [edge("start", "args"), edge("args", "agent"), edge("agent", "queued"), onError("agent", "not_queued")],
    },
    params: [weekdayParam("start", "1"), timeParam("start", "08:00"),
      { key: "focus", label: "What the report covers", help: "An overview, or only production or payments.", type: "choice", required: false, default: "overview", options: [{ value: "overview", label: "Overview" }, { value: "production", label: "Production" }, { value: "payments", label: "Payments" }], sample: "payments", targets: [{ node: "args", at: "config.values.focus" }] },
      languageParam([{ node: "args", at: "config.values.language" }])],
    approvals: ["None is needed: the report is internal and read-only. The result appears on the AI agents page; a person can open it there. Use \"When an agent finishes: ask a manager to look\" to be told when it is ready."],
    failureHandling: ["If the agent cannot be started (switched off, no model connected, over its daily limit) the run ends as failed and says why."],
    documentation: doc("A weekly written overview for the exporter.",
      ["Runs every week at the time you set.", "Queues the Business Reporting agent with the focus and language."],
      ["It does not email or post the report anywhere: it appears on the AI agents page.", "It is not buyer-facing and uses no buyer message."],
      ["The agent needs to be switched on and an AI model connected."]),
  },
  // 25 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:vendor-performance-report", name: "Vendor performance report", category: "reporting", version: 1, risks: [],
    description: "Every month, asks the Vendor Performance agent to assess one vendor: rejections, delays and rework.",
    trigger: { kind: "schedule", summary: "Every month on a day you choose" },
    graph: {
      nodes: [step("start", "Every month", "trigger.schedule", { config: { kind: "monthly", dayOfMonth: 1, time: "08:00", timezone: "Asia/Karachi" } }),
        step("args", "Say which vendor", "data.set_fields", { config: { values: {} } }),
        step("agent", "Ask the Vendor Performance agent", "sialtrace.agent.request_run", { inputs: { agentId: '"vendor-performance"', input: "nodes.args.output" } }),
        finish("queued", "Assessment requested"), finish("not_queued", "The agent could not be started", "failure")],
      edges: [edge("start", "args"), edge("args", "agent"), edge("agent", "queued"), onError("agent", "not_queued")],
    },
    params: [
      { key: "vendorId", label: "Vendor id", help: "The id of the vendor to assess (open the vendor in Exora and copy the id from its address).", type: "uuid", required: true, sample: "3f1c6a52-8d0b-4c2e-9a77-5b1e2f4d6a10", targets: [{ node: "args", at: "config.values.vendorId" }] },
      { key: "day", label: "Day of the month", help: "1 to 28.", type: "integer", required: false, default: 1, min: 1, max: 28, sample: 5, targets: [{ node: "start", at: "config.dayOfMonth" }] },
      timeParam("start", "08:00"),
    ],
    approvals: ["None is needed: the assessment is internal and read-only. A high-risk finding may be handed to the approval center by the agent."],
    failureHandling: ["If the agent cannot be started the run ends as failed and says why.", "A vendor id that does not exist makes the agent run fail with that reason on the AI agents page."],
    documentation: doc("A monthly look at one vendor.",
      ["Runs on the day you choose.", "Queues the Vendor Performance agent for the vendor you named."],
      ["It reports on one vendor per copy: install the template again for another vendor.", "It is internal: vendor names never go to a buyer."]),
  },
  // 26 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:buyer-order-report", name: "Buyer order report", category: "reporting", version: 1, risks: ["buyer_message"],
    description: "When an order ships, asks the Documentation agent to draft an order summary for the buyer. The draft waits in the approval center.",
    trigger: { kind: "event", summary: "An order is marked shipped (order.shipped)" },
    graph: {
      nodes: [step("start", "Order shipped", "trigger.event", { config: { topic: "order.shipped" } }),
        step("pick", "Pick the order", "data.map_fields", { config: { mapping: { orderId: "orderId" } }, inputs: { source: "trigger" } }),
        step("args", "Say what to write", "data.set_fields", { config: { values: { document: "order_summary", language: "en" } }, inputs: { source: "nodes.pick.output" } }),
        step("agent", "Ask the Documentation agent", "sialtrace.agent.request_run", { inputs: { agentId: '"documentation"', input: "nodes.args.output" } }),
        finish("queued", "Report requested"), finish("not_queued", "The agent could not be started", "failure")],
      edges: [edge("start", "pick"), edge("pick", "args"), edge("args", "agent"), edge("agent", "queued"), onError("agent", "not_queued")],
    },
    params: [
      { key: "document", label: "Which document", help: "What the agent drafts for the buyer.", type: "choice", required: false, default: "order_summary", options: [{ value: "order_summary", label: "Order summary" }, { value: "packing_note", label: "Packing note" }, { value: "delivery_note", label: "Delivery note" }, { value: "commercial_description", label: "Commercial description" }], sample: "delivery_note", targets: [{ node: "args", at: "config.values.document" }] },
      languageParam([{ node: "args", at: "config.values.language" }]),
    ],
    approvals: ["The agent's draft always goes to the approval center as a generated report. A person approves it there; the agent cannot send it."],
    failureHandling: ["If the agent cannot be started the run ends as failed and says why."],
    documentation: doc("A buyer-ready document for every shipped order, held for a person.",
      ["Starts when an order is marked shipped.", "Queues the Documentation agent with the document and language you chose.", "The draft waits for approval."],
      ["It does not send the document to the buyer.", "The draft uses only what a buyer may see: no vendor or worker names."]),
  },
];
