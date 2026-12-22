import { answers, ask, askParams, doc, edge, finish, languageParam, onError, step, urlParam } from "./kit";
import type { LibraryTemplate } from "./types";

export const EVIDENCE_TEMPLATES: LibraryTemplate[] = [
  // 11 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:evidence-submission-processing", name: "Evidence submission processing", category: "evidence", version: 1, risks: [],
    description: "When someone records progress on a lot with photos, route the submission to a supervisor to look at before the count is relied on.",
    trigger: { kind: "event", summary: "Progress is recorded with photos (progress.recorded, hasPhotos = true)" },
    graph: {
      nodes: [step("start", "Progress recorded with photos", "trigger.event", { config: { topic: "progress.recorded", match: "all", conditions: [{ path: "hasPhotos", op: "eq", value: true }, { path: "qty", op: "gte", value: 1 }] } }),
        ask("review", "Supervisor looks at the evidence", '"Photo evidence submitted: " + string(trigger.qty) + " piece(s) recorded"', '"Open the lot in Exora and look at the photos before relying on the count."', { role: "supervisor", hours: 24 }),
        finish("accepted", "Evidence accepted"), finish("not_accepted", "Evidence not accepted", "failure"), finish("unanswered", "Nobody looked at the evidence", "failure")],
      edges: [edge("start", "review"), ...answers("review", { approved: "accepted", rejected: "not_accepted", timeout: "unanswered" })],
    },
    params: [
      { key: "minQty", label: "Smallest count worth a look", help: "Submissions with fewer pieces than this are ignored.", type: "integer", required: false, default: 1, min: 1, max: 100000, sample: 10, targets: [{ node: "start", at: "config.conditions.1.value" }] },
      ...askParams(["review"], { role: "supervisor", hours: 24 }),
    ],
    approvals: ["A supervisor decides whether the evidence is acceptable. The answer is recorded on the run and in the approval center; the progress record itself is never edited (corrections are new records)."],
    failureHandling: ["A submission nobody looks at closes as not answered after the wait and the run ends as failed.", "A rejected submission ends the run as failed so it shows in the history."],
    documentation: doc("Makes sure photo evidence is looked at by a person.",
      ["Starts when progress is recorded with at least one photo and a count at or above your minimum.", "Asks a supervisor to look at the evidence."],
      ["It does not open or analyse the photos.", "It does not edit or delete the progress record: progress history is append-only."]),
  },
  // 12 --------------------------------------------------------------------------------------------------------------------
  {
    testPayload: { data: { qrToken: "QR-DEMO-0001", claim: { stageCode: "stitching", quantityDone: 120 }, evidence: [{ kind: "note", description: "Supervisor count at end of shift", reference: "note-1" }] }, receivedAt: "2027-01-10T09:00:00.000Z" },
    id: "library:evidence-verification-request", name: "Evidence verification request", category: "evidence", version: 1, risks: ["business_record"],
    description: "Posts a worker's claim and evidence to this workflow; after checking the QR code is real, the Evidence Verification agent compares them and its verdict goes to a person.",
    trigger: { kind: "webhook", summary: "Your system posts {qrToken, claim:{stageCode, quantityDone}, evidence:[…]} to the workflow's web address" },
    graph: {
      nodes: [step("start", "A claim arrives", "trigger.webhook"),
        step("check", "Is the claim complete?", "data.validate", { config: { required: ["qrToken", "claim.stageCode", "claim.quantityDone", "evidence"] }, inputs: { data: "trigger.data" } }),
        step("lot", "Is the QR code real?", "sialtrace.qr.resolve_lot", { inputs: { qrToken: "trigger.data.qrToken" } }),
        step("pick", "Pick the fields", "data.map_fields", { config: { mapping: { qrToken: "data.qrToken", claim: "data.claim", evidence: "data.evidence" } }, inputs: { source: "trigger" } }),
        step("agent", "Ask the Evidence Verification agent", "sialtrace.agent.request_run", { inputs: { agentId: '"evidence-verification"', input: "nodes.pick.output" } }),
        finish("queued", "Verification requested"), finish("incomplete", "The claim was incomplete", "failure"), finish("unknown_lot", "That QR code is not recognised", "failure"), finish("not_queued", "The agent could not be started", "failure")],
      edges: [edge("start", "check"), edge("check", "lot", "valid"), edge("check", "incomplete", "invalid"), edge("lot", "pick"), onError("lot", "unknown_lot"), edge("pick", "agent"), edge("agent", "queued"), onError("agent", "not_queued")],
    },
    params: [],
    approvals: ["The agent's verdict always goes to the approval center as an evidence-verification request; a person decides. The agent changes no record."],
    failureHandling: ["An incomplete claim ends the run as failed before anything is checked.", "A QR code Exora does not know ends the run as failed, so no agent run is spent on it.", "If the agent cannot be started the run ends as failed."],
    documentation: doc("A second pair of eyes on a worker's count.",
      ["Starts when your system posts the claim to the workflow's web address.", "Checks the claim has a QR token, a stage, a quantity and evidence.", "Checks the QR token belongs to a real lot.", "Queues the Evidence Verification agent; its verdict waits for a person."],
      ["It does not accept or reject evidence by itself.", "It does not look at the photo files: the agent works on the descriptions you post."]),
  },
  // 13 --------------------------------------------------------------------------------------------------------------------
  {
    id: "library:evidence-rejection-notification", name: "Evidence rejection notification", category: "evidence", version: 1, risks: ["external_send"],
    description: "When a person rejects or sends back an evidence check, a supervisor approves a short notice to your messaging address so the worker redoes it.",
    trigger: { kind: "event", summary: "An evidence-verification approval is rejected or sent back (approval.decided)" },
    graph: {
      nodes: [step("start", "An evidence check was decided", "trigger.event", { config: { topic: "approval.decided", filter: 'trigger.kind == "evidence_verification" && (trigger.outcome == "rejected" || trigger.outcome == "changes_requested")' } }),
        ask("confirm", "Supervisor releases the notice", '"Tell the worker their evidence was not accepted?"', '"The evidence check was " + trigger.outcome + ". Approving sends a short notice to your messaging address."', { role: "supervisor", hours: 24 }),
        step("shape", "Pick what to send", "data.map_fields", { config: { mapping: { approvalId: "approvalId", entityType: "entityType", entityId: "entityId", outcome: "outcome" } }, inputs: { source: "trigger" } }),
        step("tag", "Say what the message is", "data.set_fields", { config: { values: { request: "evidence_not_accepted" } }, inputs: { source: "nodes.shape.output" } }),
        step("send", "Send to the messaging address", "net.http_send", { config: { method: "POST", url: "" }, inputs: { body: "nodes.tag.output" } }),
        finish("sent", "Notice sent"), finish("not_sent", "Not sent: decided against"), finish("unanswered", "Not sent: nobody answered", "failure"), finish("failed_send", "The messaging address did not accept it", "failure")],
      edges: [edge("start", "confirm"), ...answers("confirm", { approved: "shape", rejected: "not_sent", timeout: "unanswered" }), edge("shape", "tag"), edge("tag", "send"), edge("send", "sent"), onError("send", "failed_send")],
    },
    params: [
      urlParam("url", "Messaging address", "The https address that delivers the notice (your WhatsApp or SMS bridge). It must be a public address.", [{ node: "send", at: "config.url" }]),
      ...askParams(["confirm"], { role: "supervisor", hours: 24 }),
    ],
    approvals: ["A supervisor approves before the notice is sent. Nothing is sent without that answer."],
    failureHandling: ["A question nobody answers closes as not answered and nothing is sent.", "If the messaging address refuses or cannot be reached the run ends as failed."],
    documentation: doc("Closes the loop when evidence is turned down.",
      ["Starts when an evidence-verification approval is rejected or sent back for changes.", "Asks a supervisor to release a notice.", "Sends the approval's id, the record it was about and the outcome to your messaging address."],
      ["It does not name or contact a worker itself: your bridge decides who receives it.", "It does not reopen or change the evidence record.", "It sends no worker or vendor names."]),
  },
  // 14 --------------------------------------------------------------------------------------------------------------------
  {
    testPayload: { orderId: "3d6a1f0e-6f0b-4c1c-8a55-0a5f3c2b9e11" },
    id: "library:buyer-progress-report", name: "Buyer progress report", category: "evidence", version: 1, risks: ["buyer_message"],
    description: "Press Run on an order to have the Buyer Communication agent draft a progress update for its buyer. The draft waits in the approval center; nothing reaches the buyer until a person approves it.",
    trigger: { kind: "manual", summary: "A person presses Run and gives the order id: {\"orderId\": \"…\"}" },
    graph: {
      nodes: [step("start", "Run for an order", "trigger.manual"),
        step("check", "Is there an order?", "data.validate", { config: { required: ["orderId"] }, inputs: { data: "trigger" } }),
        step("progress", "Read the order's progress", "sialtrace.production.progress", { inputs: { orderId: "trigger.orderId" } }),
        step("started", "Has production started?", "control.branch", { config: { expr: "nodes.progress.output.stagesTotal > 0" } }),
        step("pick", "Pick the fields", "data.map_fields", { config: { mapping: { orderId: "orderId" } }, inputs: { source: "trigger" } }),
        step("args", "Say what to write", "data.set_fields", { config: { values: { purpose: "status_update", language: "en" } }, inputs: { source: "nodes.pick.output" } }),
        step("agent", "Ask the Buyer Communication agent", "sialtrace.agent.request_run", { inputs: { agentId: '"buyer-communication"', input: "nodes.args.output" } }),
        finish("queued", "Draft requested"), finish("no_order", "No order was given", "failure"), finish("not_started", "Production has not started yet", "failure"), finish("unreadable", "The order could not be read", "failure"), finish("not_queued", "The agent could not be started", "failure")],
      edges: [edge("start", "check"), edge("check", "progress", "valid"), edge("check", "no_order", "invalid"), edge("progress", "started"), onError("progress", "unreadable"), edge("started", "pick", "true"), edge("started", "not_started", "false"),
        edge("pick", "args"), edge("args", "agent"), edge("agent", "queued"), onError("agent", "not_queued")],
    },
    params: [
      { key: "purpose", label: "What the update is for", help: "Tells the agent what kind of message to draft.", type: "choice", required: false, default: "status_update", options: [{ value: "status_update", label: "Progress update" }, { value: "delay_notice", label: "Delay notice" }, { value: "ready_to_ship", label: "Ready to ship" }, { value: "general", label: "General" }], sample: "ready_to_ship", targets: [{ node: "args", at: "config.values.purpose" }] },
      languageParam([{ node: "args", at: "config.values.language" }]),
    ],
    approvals: ["The agent's draft always goes to the approval center as an AI buyer message. It is sent only after a person approves it; the agent has no way to send."],
    failureHandling: ["No order id ends the run as failed.", "An order with no production stages yet ends the run as failed with that reason, so no draft is wasted.", "If the agent cannot be started the run ends as failed."],
    documentation: doc("An on-demand progress update for a buyer, held for a person.",
      ["A person runs it with an order id.", "Checks the order has production stages.", "Queues the Buyer Communication agent with the purpose and language you chose.", "The draft waits for approval."],
      ["It does not send anything to the buyer.", "The agent writes no numbers: figures in the draft come from the system and are checked.", "It uses only the buyer-safe view of an order."]),
  },
];
