import { answers, ask, askParams, doc, edge, finish, onError, step, timeParam, urlParam } from "./kit";
import type { LibraryTemplate, TemplateParam } from "./types";

/** "In progress longer than n hours" alerts share one shape: list the unfinished stages, keep the slow ones, ask a person. */
function stuckStages(opts: { id: `library:${string}`; name: string; description: string; every: { kind: "interval"; minutes: number } | { kind: "daily"; time: string }; hours: number; role: "owner" | "manager" | "supervisor"; what: string; noun: string }): LibraryTemplate {
  const start = opts.every.kind === "interval" ? step("start", "On a schedule", "trigger.schedule", { config: { kind: "interval", everyMinutes: opts.every.minutes } })
    : step("start", "Every day", "trigger.schedule", { config: { kind: "daily", time: opts.every.time, timezone: "Asia/Karachi" } });
  const cadence: TemplateParam = opts.every.kind === "interval"
    ? { key: "everyHours", label: "Check every (hours)", help: "How often the check runs.", type: "integer", required: false, default: opts.every.minutes / 60, min: 1, max: 168, sample: 3, targets: [{ node: "start", at: "config.everyMinutes", scale: 60 }] }
    : timeParam("start", opts.every.time);
  return {
    id: opts.id, name: opts.name, category: "production", version: 1, risks: [], description: opts.description,
    trigger: { kind: "schedule", summary: opts.every.kind === "interval" ? `Every ${opts.every.minutes / 60} hours` : `Every day at ${opts.every.time}` },
    graph: {
      nodes: [start,
        step("open", "List unfinished stages", "sialtrace.production.outstanding_work"),
        step("slow", "Keep the slow ones", "data.filter", { config: { field: "startedAt", op: "older_than_hours", value: opts.hours }, inputs: { items: "nodes.open.output.items" } }),
        step("any", "Any slow stage?", "control.branch", { config: { expr: "nodes.slow.output.count > 0" } }),
        ask("alert", opts.what, `string(nodes.slow.output.count) + " production stage(s) have been in progress for more than ${opts.hours} hours"`, '"Open Production in Exora to see which stages are stuck. Approving confirms you have seen it."', { role: opts.role, hours: 24, escalate: true }),
        finish("seen", "Seen"), finish("dismissed", "Dismissed"), finish("unanswered", "Nobody answered", "failure"), finish("none", "Every stage is moving"), finish("unreadable", "The stages could not be listed", "failure")],
      edges: [edge("start", "open"), edge("open", "slow"), onError("open", "unreadable"), edge("slow", "any"), edge("any", "alert", "true"), edge("any", "none", "false"), ...answers("alert", { approved: "seen", rejected: "dismissed", timeout: "unanswered" })],
    },
    params: [cadence,
      { key: "hours", label: `A stage is ${opts.noun} after (hours)`, help: "How long a stage may be in progress before it counts.", type: "integer", required: false, default: opts.hours, min: 1, max: 2000, sample: opts.hours + 24,
        targets: [{ node: "slow", at: "config.value" }, { node: "alert", at: "inputs.title", template: `string(nodes.slow.output.count) + " production stage(s) have been in progress for more than {{value}} hours"` }] },
      ...askParams(["alert"], { role: opts.role, hours: 24 })],
    approvals: [`A ${opts.role} is asked to look. If nobody answers in time the question escalates to the next role up instead of lapsing silently.`],
    failureHandling: ["If the stages cannot be listed the run ends as failed.", "A question nobody answers escalates, then closes as not answered and the run ends as failed.", "When nothing is slow the run ends quietly as success."],
    documentation: doc(opts.description,
      ["Runs on its schedule.", "Lists stages that are pending or in progress (up to 50).", `Keeps those in progress for more than the number of hours you set.`, "If any, asks a person to look."],
      ["It does not change a stage, reassign work or message a vendor.", "A stage that has not started has no start time, so it is never counted as slow."]),
  };
}

export const PRODUCTION_TEMPLATES: LibraryTemplate[] = [
  // 6 ---------------------------------------------------------------------------------------------------------------------
  {
    id: "library:production-stage-completion", name: "Production stage completion", category: "production", version: 1, risks: [],
    description: "When a lot finishes a stage, check its rejection rate and ask a manager to look if it is too high. When every stage of the order is finished, ask for a ready-to-ship sign-off.",
    trigger: { kind: "event", summary: "A lot finishes a stage (production.stage_completed)" },
    graph: {
      nodes: [step("start", "A stage was completed", "trigger.event", { config: { topic: "production.stage_completed" } }),
        step("rate", "Work out the rejection rate", "quality.rejection_rate", { config: { thresholdPct: 5 }, inputs: { qtyIn: "trigger.qtyDone + trigger.qtyRejected", qtyRejected: "trigger.qtyRejected" } }),
        step("over", "Over the limit?", "control.branch", { config: { expr: "nodes.rate.output.exceeded" } }),
        ask("review", "Manager looks at the rejections", '"Rejection rate " + string(nodes.rate.output.ratePct) + "% at stage " + trigger.stageCode', '"Pieces done: " + string(trigger.qtyDone) + ", rejected: " + string(trigger.qtyRejected) + "."'),
        step("progress", "Read the order's progress", "sialtrace.production.progress", { inputs: { orderId: "trigger.orderId" } }),
        step("last", "Every stage finished?", "control.branch", { config: { expr: "nodes.progress.output.stagesDone == nodes.progress.output.stagesTotal" } }),
        ask("ship", "Manager signs off ready to ship", '"Every stage of order " + nodes.progress.output.order.code + " is finished"', '"Confirm the order can move to ready to ship. This records your answer; it does not change the order."'),
        finish("reviewed", "Rejections reviewed"), finish("not_accepted", "Rejections not accepted", "failure"), finish("review_expired", "Nobody reviewed the rejections", "failure"),
        finish("noted", "Stage recorded, nothing to do"), finish("ready", "Signed off: ready to ship"), finish("held", "Not ready yet"), finish("ship_expired", "Nobody signed off", "failure"), finish("unreadable", "The order's progress could not be read", "failure")],
      edges: [edge("start", "rate"), edge("rate", "over"), edge("over", "review", "true"), edge("over", "progress", "false"), ...answers("review", { approved: "reviewed", rejected: "not_accepted", timeout: "review_expired" }),
        edge("progress", "last"), onError("progress", "unreadable"), edge("last", "ship", "true"), edge("last", "noted", "false"), ...answers("ship", { approved: "ready", rejected: "held", timeout: "ship_expired" })],
    },
    params: [
      { key: "thresholdPct", label: "Rejection rate limit (%)", help: "A stage with more rejected pieces than this share goes to a manager.", type: "number", required: false, default: 5, min: 0.1, max: 100, sample: 8, targets: [{ node: "rate", at: "config.thresholdPct" }] },
      ...askParams(["review", "ship"]),
    ],
    approvals: ["A manager looks at a stage whose rejection rate is over the limit.", "A manager signs off when the last stage of an order finishes. Both answers are only recorded on the run: the order's status is never changed by this workflow."],
    failureHandling: ["If the order's progress cannot be read the run ends as failed.", "Questions nobody answers close as not answered and the run ends as failed.", "A stage under the limit that is not the last one just ends as success."],
    documentation: doc("Catches bad stages and notices when an order's production is done.",
      ["Starts each time a lot finishes a stage.", "Works out the rejection rate (rejected pieces over pieces in).", "Over the limit: asks a manager to look.", "Otherwise reads the order's stages and, if every one is finished, asks for a ready-to-ship sign-off."],
      ["It does not change the order's status or any lot.", "It does not tell the buyer."]),
  },
  // 7 ---------------------------------------------------------------------------------------------------------------------
  stuckStages({ id: "library:production-delay-alert", name: "Production delay alert", description: "Every few hours, looks for stages that have been in progress too long and alerts a supervisor, escalating if nobody answers.",
    every: { kind: "interval", minutes: 360 }, hours: 48, role: "supervisor", what: "Supervisor looks at the slow stages", noun: "slow" }),
  // 8 ---------------------------------------------------------------------------------------------------------------------
  {
    id: "library:daily-production-summary", name: "Daily production summary", category: "production", version: 1, risks: [],
    description: "Each evening, counts the stages still open, in progress and not started, and puts the summary in front of a manager to read.",
    trigger: { kind: "schedule", summary: "Every day at a time you choose" },
    graph: {
      nodes: [step("start", "Every evening", "trigger.schedule", { config: { kind: "daily", time: "18:00", timezone: "Asia/Karachi" } }),
        step("open", "List unfinished stages", "sialtrace.production.outstanding_work", { config: { limit: 200 } }),
        step("running", "Keep those in progress", "data.filter", { config: { field: "status", op: "eq", value: "in_progress" }, inputs: { items: "nodes.open.output.items" } }),
        step("waiting", "Keep those not started", "data.filter", { config: { field: "status", op: "eq", value: "pending" }, inputs: { items: "nodes.open.output.items" } }),
        ask("note", "Manager reads the summary", '"Daily production summary"', '"Open stages: " + string(nodes.open.output.count) + ". In progress: " + string(nodes.running.output.count) + ". Not started: " + string(nodes.waiting.output.count) + ". (Counts up to 200 stages.)"', { hours: 24 }),
        finish("read", "Summary read"), finish("not_useful", "Marked as not useful"), finish("unread", "Not read in time"), finish("unreadable", "The stages could not be listed", "failure")],
      edges: [edge("start", "open"), onError("open", "unreadable"), edge("open", "running"), edge("running", "waiting"), edge("waiting", "note"), ...answers("note", { approved: "read", rejected: "not_useful", timeout: "unread" })],
    },
    params: [timeParam("start", "18:00"), ...askParams(["note"], { hours: 24 })],
    approvals: ["A manager acknowledges the summary in the approval center. It is an acknowledgement, not a decision about anything."],
    failureHandling: ["If the stages cannot be listed the run ends as failed.", "A summary nobody opens expires after the wait and the run ends as \"not read in time\", which is not a failure."],
    documentation: doc("A short end-of-day picture of production.",
      ["Runs every day at the time you set.", "Lists stages that are not finished, up to 200.", "Counts how many are in progress and how many have not started.", "Shows the three numbers to a manager."],
      ["It does not email or post the summary anywhere.", "It does not include quantities, vendor or worker names."]),
  },
  // 9 ---------------------------------------------------------------------------------------------------------------------
  {
    id: "library:vendor-deadline-reminder", name: "Vendor deadline reminder", category: "production", version: 1, risks: ["external_send"],
    description: "After a vendor is given work, waits, checks they still have open jobs, and asks a manager to release a reminder to your messaging address.",
    trigger: { kind: "event", summary: "A vendor is assigned to a lot stage (vendor.assigned)" },
    graph: {
      nodes: [step("start", "A vendor was assigned", "trigger.event", { config: { topic: "vendor.assigned" } }),
        step("wait", "Wait", "control.wait", { config: { ms: 48 * 3_600_000 } }),
        step("vendor", "Read the vendor", "sialtrace.vendor.get", { inputs: { vendorId: "trigger.vendorId" } }),
        step("jobs", "Read the vendor's open jobs", "sialtrace.vendor.assigned_jobs", { inputs: { vendorId: "trigger.vendorId" } }),
        step("open", "Still has open jobs?", "control.branch", { config: { expr: "nodes.jobs.output.count > 0" } }),
        ask("remind", "Manager releases the reminder", '"Vendor " + nodes.vendor.output.vendor.displayName + " still has " + string(nodes.jobs.output.count) + " open job(s)"', '"Approving sends a reminder request to your messaging address. The vendor\'s name is not part of it."'),
        step("shape", "Pick what to send", "data.map_fields", { config: { mapping: { vendorId: "vendorId", lotId: "lotId", lotStageId: "lotStageId" } }, inputs: { source: "trigger" } }),
        step("tag", "Say what the message is", "data.set_fields", { config: { values: { request: "vendor_deadline_reminder" } }, inputs: { source: "nodes.shape.output" } }),
        step("send", "Send to the messaging address", "net.http_send", { config: { method: "POST", url: "" }, inputs: { body: "nodes.tag.output" } }),
        finish("sent", "Reminder sent"), finish("declined", "Reminder not needed"), finish("unanswered", "Not sent: nobody answered", "failure"), finish("all_done", "No open jobs: nothing to chase"),
        finish("failed_send", "The messaging address did not accept it", "failure"), finish("unreadable", "The vendor's jobs could not be read", "failure"), finish("vendor_unreadable", "The vendor could not be read", "failure")],
      edges: [edge("start", "wait"), edge("wait", "vendor"), edge("vendor", "jobs"), onError("vendor", "vendor_unreadable"), onError("jobs", "unreadable"), edge("jobs", "open"), edge("open", "remind", "true"), edge("open", "all_done", "false"),
        ...answers("remind", { approved: "shape", rejected: "declined", timeout: "unanswered" }), edge("shape", "tag"), edge("tag", "send"), edge("send", "sent"), onError("send", "failed_send")],
    },
    params: [
      { key: "waitHoursBefore", label: "Hours to wait before checking", help: "How long after the assignment to look at the vendor's open jobs.", type: "integer", required: false, default: 48, min: 1, max: 720, sample: 24, targets: [{ node: "wait", at: "config.ms", scale: 3_600_000 }] },
      urlParam("url", "Messaging address", "The https address that delivers the reminder to the vendor (your WhatsApp or SMS bridge). It must be a public address.", [{ node: "send", at: "config.url" }]),
      ...askParams(["remind"]),
    ],
    approvals: ["A manager approves before anything is sent. Nothing leaves Exora without that answer."],
    failureHandling: ["If the vendor or their jobs cannot be read the run ends as failed.", "No open jobs after the wait: the run ends as success and nothing is asked.", "A question nobody answers closes as not answered and nothing is sent.", "If the messaging address refuses or cannot be reached the run ends as failed."],
    documentation: doc("Chases a vendor only if they still have work open.",
      ["Starts when a vendor is assigned to work.", "Waits the number of hours you set.", "Checks the vendor still has unfinished jobs.", "Asks a manager to approve a reminder, then sends the vendor's id and the lot to your messaging address."],
      ["It does not send the vendor's name, phone number or any worker data.", "It does not write the reminder text: your bridge does.", "It never sends without an approval."],
      ["The run waits for the hours you set, so it stays open until then."]),
  },
  // 10 --------------------------------------------------------------------------------------------------------------------
  stuckStages({ id: "library:outstanding-work-escalation", name: "Outstanding work escalation", description: "Every day, finds work that has been in progress for days, and asks a manager, escalating to the owner if nobody answers.",
    every: { kind: "daily", time: "08:00" }, hours: 120, role: "manager", what: "Manager looks at the outstanding work", noun: "outstanding" }),
];
