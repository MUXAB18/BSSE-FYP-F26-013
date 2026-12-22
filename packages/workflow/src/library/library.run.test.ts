import { describe, expect, it } from "vitest";
import { passesFilter } from "../triggers/conditions";
import { applyConfig, libraryTemplate, type LibraryTemplate } from "./index";
import { baseOrder, CUSTOMER_ID, INVOICE_ID, ORDER_ID, simulate, VENDOR_ID, world, type RunOptions } from "./harness";

const T = (slug: string): LibraryTemplate => libraryTemplate(`library:${slug}`)!;
const run = (slug: string, o: RunOptions) => simulate(T(slug), o);
const URL = "https://hooks.example.org/exora";
const none = { approved: "rejected", rejected: "rejected", timeout: "timeout" } as const;
void none;

const orderEvent = { orderId: ORDER_ID, code: baseOrder.code, status: "confirmed", previousStatus: "draft", changed: ["status"], totalAmountMinor: 1_000_000, promisedShipDate: "2027-02-10" };
const created = { orderId: ORDER_ID, code: baseOrder.code, status: "draft", customerId: CUSTOMER_ID, currency: "EUR", totalAmountMinor: 1_000_000 };
const schedule = { scheduledFor: "2027-01-10T12:00:00.000Z" };
const stage = (over: Record<string, unknown>) => ({ stageName: "Stitching", stageCode: "stitching", status: "in_progress", ...over });
/** The first trigger's own filter, as the trigger service applies it before a run is ever started. */
const filterOf = (slug: string, config: Record<string, unknown> = {}) => {
  const g = applyConfig(T(slug), config).graph, c = g.nodes.find((n) => n.type === "trigger.event")!.config as Record<string, never>;
  return (payload: Record<string, unknown>) => passesFilter(c, payload, new Date()).ok;
};
const startOf = (slug: string, config: Record<string, unknown> = {}) => applyConfig(T(slug), config).graph.nodes.find((n) => n.type.startsWith("trigger."))!.config;

describe("Order management, run on paper", () => {
  it("New order processing: a complete order goes to a manager, an incomplete one shows what is missing", async () => {
    const ok = await run("new-order-processing", { trigger: created });
    expect(ok.ran).toEqual(["read", "check", "review"]);
    expect(ok.inputs.review).toEqual({ title: "New order EX-2027-0042 is complete and ready for review", summary: "Buyer: Acme GmbH. Total: 1000000 (minor units of EUR)." });
    expect(ok.ended).toEqual(["reviewed"]); expect(ok.outcome).toBe("success");
    const gaps = await run("new-order-processing", { trigger: created, world: world({ orders: [{ ...baseOrder, buyerPoNo: undefined, requestedShipDate: "" }] }) });
    expect(gaps.ran).toEqual(["read", "check", "fix"]);
    expect(gaps.inputs.fix!.summary).toBe("Missing: buyerPoNo, requestedShipDate");
    expect(gaps.ended).toEqual(["gaps_seen"]);
    const picky = await run("new-order-processing", { trigger: created, config: { required: ["incoterm"] }, world: world({ orders: [baseOrder] }) });
    expect(picky.ran).toEqual(["read", "check", "fix"]);
  });
  it("New order processing: a refusal, silence and an unreadable order all end as failures, and nothing changes the order", async () => {
    expect((await run("new-order-processing", { trigger: created, decisions: { review: "rejected" } })).ended).toEqual(["declined"]);
    expect((await run("new-order-processing", { trigger: created, decisions: { review: "timeout" } })).ended).toEqual(["expired"]);
    const lost = await run("new-order-processing", { trigger: created, world: world({ orders: [] }) });
    expect(lost.ended).toEqual(["unreadable"]); expect(lost.outcome).toBe("failure");
    expect(lost.calls.map((c) => c.service)).toEqual(["orders.get"]);
  });

  it("Chat-to-order draft: queues the agent with the chat, in the language chosen, and creates nothing", async () => {
    const data = { customerId: CUSTOMER_ID, messages: [{ from: "Hans", text: "Please 500 polo shirts, navy" }] };
    const r = await run("chat-to-order-draft", { trigger: { data, receivedAt: "2027-01-10T10:00:00Z" } });
    expect(r.ran).toEqual(["check", "pick", "lang", "agent"]);
    expect(r.calls).toEqual([{ service: "agents.request", args: expect.objectContaining({ agentId: "chat-to-order", input: { customerId: CUSTOMER_ID, messages: data.messages, language: "mixed" } }) }]);
    expect(r.ended).toEqual(["queued"]);
    const ur = await run("chat-to-order-draft", { trigger: { data, receivedAt: "x" }, config: { language: "ur" } });
    expect((ur.calls[0]!.args as { input: { language: string } }).input.language).toBe("ur");
    expect(r.calls.every((c) => c.service === "agents.request")).toBe(true);
  });
  it("Chat-to-order draft: a post without messages is turned away before any agent run is spent", async () => {
    const r = await run("chat-to-order-draft", { trigger: { data: { customerId: CUSTOMER_ID }, receivedAt: "x" } });
    expect(r.ran).toEqual(["check"]); expect(r.ended).toEqual(["incomplete"]); expect(r.calls).toEqual([]); expect(r.outcome).toBe("failure");
    const down = await run("chat-to-order-draft", { trigger: { data: { customerId: CUSTOMER_ID, messages: [{ from: "H", text: "x" }] }, receivedAt: "x" }, fail: ["agent"] });
    expect(down.ended).toEqual(["not_queued"]); expect(down.outcome).toBe("failure");
  });

  it("Missing information reminder: counts only orders missing the detail and asks once", async () => {
    const orders = [{ ...baseOrder, id: "o1", status: "draft", buyerPoNo: undefined }, { ...baseOrder, id: "o2", status: "draft" }, { ...baseOrder, id: "o3", status: "draft", buyerPoNo: "" }, { ...baseOrder, id: "o4", status: "confirmed", buyerPoNo: undefined }];
    const r = await run("missing-information-reminder", { trigger: schedule, world: world({ orders }) });
    expect(r.ran).toEqual(["list", "gaps", "chase"]);
    expect(r.calls[0]).toEqual({ service: "orders.list", args: { status: "draft", limit: 50 } });
    expect(r.inputs.chase!.title).toBe("2 order(s) are missing: buyerPoNo"); expect(r.ended).toEqual(["chased"]);
    const other = await run("missing-information-reminder", { trigger: schedule, world: world({ orders }), config: { status: "confirmed" } });
    expect(other.inputs.chase!.title).toBe("1 order(s) are missing: buyerPoNo");
    const field = await run("missing-information-reminder", { trigger: schedule, world: world({ orders }), config: { field: "requestedShipDate", status: "draft" } });
    expect(field.ran).toEqual(["list", "gaps"]); expect(field.ended).toEqual(["none"]);
  });
  it("Missing information reminder: dismissing is fine, silence is a failure, and nothing is ever sent", async () => {
    const w = world({ orders: [{ ...baseOrder, status: "draft", buyerPoNo: undefined }] });
    expect((await run("missing-information-reminder", { trigger: schedule, world: w, decisions: { chase: "rejected" } })).outcome).toBe("success");
    const quiet = await run("missing-information-reminder", { trigger: schedule, world: w, decisions: { chase: "timeout" } });
    expect(quiet.ended).toEqual(["unanswered"]); expect(quiet.outcome).toBe("failure"); expect(quiet.sent).toEqual([]);
    expect((await run("missing-information-reminder", { trigger: schedule, world: w, fail: ["list"] })).ended).toEqual(["unreadable"]);
  });

  it("Order change detection: queues the comparison with exactly the revision, and refuses an incomplete one", async () => {
    const data = { orderId: ORDER_ID, source: "revised_po", revisedText: "Quantity 800 instead of 500" };
    const r = await run("order-change-detection", { trigger: { data, receivedAt: "x" } });
    expect(r.ran).toEqual(["check", "pick", "agent"]);
    expect(r.calls[0]!.args).toMatchObject({ agentId: "order-change-detection", input: data }); expect(r.ended).toEqual(["queued"]);
    const bad = await run("order-change-detection", { trigger: { data: { orderId: ORDER_ID, source: "revised_po" }, receivedAt: "x" } });
    expect(bad.ended).toEqual(["incomplete"]); expect(bad.calls).toEqual([]);
    expect((await run("order-change-detection", { trigger: { data, receivedAt: "x" }, fail: ["agent"] })).ended).toEqual(["not_queued"]);
  });

  it("Buyer approval request: nothing is sent until a manager approves, then only the order's own facts go out", async () => {
    const r = await run("buyer-approval-request", { trigger: orderEvent, config: { url: URL } });
    expect(r.ran).toEqual(["order", "prefs", "confirm", "shape", "tag", "send"]);
    expect(r.inputs.confirm).toEqual({ title: "Ask the buyer to approve order EX-2027-0042?", summary: "Channels the buyer has switched on: email, whatsapp. Approving sends the request to your messaging address." });
    expect(r.sent).toEqual([{ node: "send", url: URL, body: { orderId: ORDER_ID, code: "EX-2027-0042", customerId: CUSTOMER_ID, status: "confirmed", currency: "EUR", totalAmountMinor: 1_000_000, promisedShipDate: "2027-02-10", request: "buyer_approval" } }]);
    expect(r.ended).toEqual(["sent"]);
  });
  it("Buyer approval request: a refusal, silence, a buyer with no channel and a failing address all send nothing more", async () => {
    const go = (o: Partial<RunOptions>) => run("buyer-approval-request", { trigger: orderEvent, config: { url: URL }, ...o });
    const no = await go({ decisions: { confirm: "rejected" } }); expect(no.sent).toEqual([]); expect(no.ended).toEqual(["declined"]);
    const late = await go({ decisions: { confirm: "timeout" } }); expect(late.sent).toEqual([]); expect(late.ended).toEqual(["unanswered"]);
    const quiet = await go({ world: world({ customerChannels: [] }) }); expect(quiet.ran).toEqual(["order", "prefs"]); expect(quiet.sent).toEqual([]); expect(quiet.ended).toEqual(["no_channel"]);
    const broken = await go({ fail: ["send"] }); expect(broken.ended).toEqual(["failed_send"]); expect(broken.outcome).toBe("failure");
    const rehearsal = await go({ shadow: true }); expect(rehearsal.status).toBe("succeeded");
  });
});

describe("Production, run on paper", () => {
  const done = { lotStageId: "ls1", lotId: "l1", orderId: ORDER_ID, stageCode: "stitching", qtyDone: 90, qtyRejected: 10, qtyRework: 0 };
  it("Production stage completion: a bad stage goes to a manager with its rate; a good one notes progress", async () => {
    const bad = await run("production-stage-completion", { trigger: done });
    expect(bad.ran).toEqual(["rate", "review"]); expect(bad.inputs.review!.title).toBe("Rejection rate 10% at stage stitching"); expect(bad.ended).toEqual(["reviewed"]);
    const good = await run("production-stage-completion", { trigger: { ...done, qtyDone: 98, qtyRejected: 2 } });
    expect(good.ran).toEqual(["rate", "progress"]); expect(good.ended).toEqual(["noted"]);
    const lenient = await run("production-stage-completion", { trigger: done, config: { thresholdPct: 15 } });
    expect(lenient.ran).toEqual(["rate", "progress"]);
  });
  it("Production stage completion: the last stage asks for a ready-to-ship sign-off, which only records an answer", async () => {
    const w = world({ progress: { order: { id: ORDER_ID, code: baseOrder.code, status: "in_production" }, lots: 2, stagesTotal: 6, stagesDone: 6, stages: [] } });
    const r = await run("production-stage-completion", { trigger: { ...done, qtyDone: 98, qtyRejected: 2 }, world: w });
    expect(r.ran).toEqual(["rate", "progress", "ship"]); expect(r.inputs.ship!.title).toBe("Every stage of order EX-2027-0042 is finished"); expect(r.ended).toEqual(["ready"]);
    expect(r.calls.map((c) => c.service)).toEqual(["production.progress"]);
    expect((await run("production-stage-completion", { trigger: { ...done, qtyDone: 98, qtyRejected: 2 }, world: w, decisions: { ship: "rejected" } })).ended).toEqual(["held"]);
    expect((await run("production-stage-completion", { trigger: done, decisions: { review: "timeout" } })).outcome).toBe("failure");
    expect((await run("production-stage-completion", { trigger: { ...done, qtyDone: 98, qtyRejected: 2 }, fail: ["progress"] })).ended).toEqual(["unreadable"]);
  });

  const slowWorld = () => world({ outstanding: [stage({ startedAt: "2027-01-05T08:00:00.000Z" }), stage({ startedAt: "2027-01-10T06:00:00.000Z" }), stage({ status: "pending" }), stage({ startedAt: "2026-12-20T08:00:00.000Z" })] });
  it("Production delay alert: only stages in progress longer than the limit count, and the supervisor is asked", async () => {
    const r = await run("production-delay-alert", { trigger: schedule, world: slowWorld() });
    expect(r.ran).toEqual(["open", "slow", "alert"]); expect(r.inputs.alert!.title).toBe("2 production stage(s) have been in progress for more than 48 hours");
    expect(r.plan.nodes.alert!.config).toMatchObject({ assigneeRole: "supervisor", onTimeout: "escalate" });
    const wide = await run("production-delay-alert", { trigger: schedule, world: slowWorld(), config: { hours: 200 } });
    expect(wide.inputs.alert!.title).toBe("1 production stage(s) have been in progress for more than 200 hours");
    const calm = await run("production-delay-alert", { trigger: schedule, world: slowWorld(), config: { hours: 2000 } });
    expect(calm.ran).toEqual(["open", "slow"]); expect(calm.ended).toEqual(["none"]);
    expect(startOf("production-delay-alert", { everyHours: 3 })).toMatchObject({ kind: "interval", everyMinutes: 180 });
  });
  it("Production delay alert: silence escalates and then fails, and an unreadable list fails", async () => {
    expect((await run("production-delay-alert", { trigger: schedule, world: slowWorld(), decisions: { alert: "timeout" } })).outcome).toBe("failure");
    expect((await run("production-delay-alert", { trigger: schedule, world: slowWorld(), fail: ["open"] })).ended).toEqual(["unreadable"]);
  });

  it("Daily production summary: shows the three numbers to a manager and sends them nowhere", async () => {
    const w = world({ outstanding: [stage({}), stage({}), stage({ status: "pending" }), stage({ status: "pending" }), stage({ status: "pending" })] });
    const r = await run("daily-production-summary", { trigger: schedule, world: w });
    expect(r.ran).toEqual(["open", "running", "waiting", "note"]);
    expect(r.calls[0]).toEqual({ service: "production.outstanding", args: { limit: 200 } });
    expect(r.inputs.note).toEqual({ title: "Daily production summary", summary: "Open stages: 5. In progress: 2. Not started: 3. (Counts up to 200 stages.)" });
    expect(r.sent).toEqual([]);
    const unread = await run("daily-production-summary", { trigger: schedule, world: w, decisions: { note: "timeout" } });
    expect(unread.ended).toEqual(["unread"]); expect(unread.outcome).toBe("success");
    expect((await run("daily-production-summary", { trigger: schedule, fail: ["open"] })).ended).toEqual(["unreadable"]);
  });

  const assigned = { lotStageId: "ls1", lotId: "l1", vendorId: VENDOR_ID };
  it("Vendor deadline reminder: waits, checks the vendor still has work, and releases a reminder without the vendor's name", async () => {
    const w = world({ vendorJobs: [stage({}), stage({})] });
    const r = await run("vendor-deadline-reminder", { trigger: assigned, config: { url: URL }, world: w });
    expect(r.ran).toEqual(["vendor", "jobs", "remind", "shape", "tag", "send"]);
    expect(r.plan.nodes.wait!.config.ms).toBe(48 * 3_600_000);
    expect(r.inputs.remind!.title).toBe("Vendor Star Stitching still has 2 open job(s)");
    expect(r.sent).toEqual([{ node: "send", url: URL, body: { vendorId: VENDOR_ID, lotId: "l1", lotStageId: "ls1", request: "vendor_deadline_reminder" } }]);
    expect(JSON.stringify(r.sent)).not.toContain("Star Stitching");
    expect((await run("vendor-deadline-reminder", { trigger: assigned, config: { url: URL, waitHoursBefore: 24 }, world: w })).plan.nodes.wait!.config.ms).toBe(86_400_000);
  });
  it("Vendor deadline reminder: no open jobs means no question and no message, and a refusal sends nothing", async () => {
    const idle = await run("vendor-deadline-reminder", { trigger: assigned, config: { url: URL }, world: world({ vendorJobs: [] }) });
    expect(idle.ran).toEqual(["vendor", "jobs"]); expect(idle.ended).toEqual(["all_done"]); expect(idle.sent).toEqual([]);
    const no = await run("vendor-deadline-reminder", { trigger: assigned, config: { url: URL }, world: world({ vendorJobs: [stage({})] }), decisions: { remind: "rejected" } });
    expect(no.sent).toEqual([]); expect(no.ended).toEqual(["declined"]);
    expect((await run("vendor-deadline-reminder", { trigger: assigned, config: { url: URL }, world: world({ vendor: null }) })).ended).toEqual(["vendor_unreadable"]);
  });

  it("Outstanding work escalation: work in progress for days goes to a manager, then up the ladder", async () => {
    const w = world({ outstanding: [stage({ startedAt: "2027-01-02T08:00:00.000Z" }), stage({ startedAt: "2027-01-09T08:00:00.000Z" })] });
    const r = await run("outstanding-work-escalation", { trigger: schedule, world: w });
    expect(r.ran).toEqual(["open", "slow", "alert"]); expect(r.inputs.alert!.title).toBe("1 production stage(s) have been in progress for more than 120 hours");
    expect(r.plan.nodes.alert!.config).toMatchObject({ assigneeRole: "manager", onTimeout: "escalate" });
    expect(startOf("outstanding-work-escalation", { time: "07:15" })).toMatchObject({ kind: "daily", time: "07:15" });
    expect((await run("outstanding-work-escalation", { trigger: schedule, world: world({ outstanding: [] }) })).ended).toEqual(["none"]);
  });
});

describe("Evidence, run on paper", () => {
  const recorded = { progressEventId: "p1", lotStageId: "ls1", lotId: "l1", orderId: ORDER_ID, kind: "count", qty: 40, hasPhotos: true, occurredAt: "2027-01-10T09:00:00.000Z" };
  it("Evidence submission processing: only submissions with photos and a real count reach the supervisor", async () => {
    const f = filterOf("evidence-submission-processing");
    expect(f(recorded)).toBe(true); expect(f({ ...recorded, hasPhotos: false })).toBe(false); expect(f({ ...recorded, qty: 0 })).toBe(false);
    expect(filterOf("evidence-submission-processing", { minQty: 50 })(recorded)).toBe(false);
    const r = await run("evidence-submission-processing", { trigger: recorded });
    expect(r.ran).toEqual(["review"]); expect(r.inputs.review!.title).toBe("Photo evidence submitted: 40 piece(s) recorded"); expect(r.plan.nodes.review!.config.assigneeRole).toBe("supervisor");
    expect(r.ended).toEqual(["accepted"]);
    expect((await run("evidence-submission-processing", { trigger: recorded, decisions: { review: "rejected" } })).ended).toEqual(["not_accepted"]);
    expect((await run("evidence-submission-processing", { trigger: recorded, decisions: { review: "timeout" } })).outcome).toBe("failure");
  });

  const claim = { qrToken: "QR-TOKEN-1", claim: { stageCode: "stitching", quantityDone: 120 }, evidence: [{ kind: "note", description: "Supervisor count", reference: "n1" }] };
  it("Evidence verification request: checks the QR code is real, then queues the agent with the claim", async () => {
    const r = await run("evidence-verification-request", { trigger: { data: claim, receivedAt: "x" } });
    expect(r.ran).toEqual(["check", "lot", "pick", "agent"]);
    expect(r.calls.map((c) => c.service)).toEqual(["production.lotByQr", "agents.request"]); expect(r.calls[0]!.args).toBe("QR-TOKEN-1");
    expect(r.calls[1]!.args).toMatchObject({ agentId: "evidence-verification", input: claim }); expect(r.ended).toEqual(["queued"]);
  });
  it("Evidence verification request: an unknown QR code or an incomplete claim never reaches the agent", async () => {
    const unknown = await run("evidence-verification-request", { trigger: { data: claim, receivedAt: "x" }, world: world({ lot: null }) });
    expect(unknown.ended).toEqual(["unknown_lot"]); expect(unknown.calls.map((c) => c.service)).toEqual(["production.lotByQr"]);
    const short = await run("evidence-verification-request", { trigger: { data: { ...claim, evidence: undefined }, receivedAt: "x" } });
    expect(short.ended).toEqual(["incomplete"]); expect(short.calls).toEqual([]);
    const half = await run("evidence-verification-request", { trigger: { data: { ...claim, claim: { stageCode: "stitching" } }, receivedAt: "x" } });
    expect(half.ended).toEqual(["incomplete"]);
  });

  const decided = { approvalId: "ap-9", kind: "evidence_verification", entityType: "lot", entityId: "l1", outcome: "rejected", source: "agent" };
  it("Evidence rejection notification: starts only for turned-down evidence checks, and sends after a supervisor agrees", async () => {
    const f = filterOf("evidence-rejection-notification");
    expect(f(decided)).toBe(true); expect(f({ ...decided, outcome: "changes_requested" })).toBe(true);
    expect(f({ ...decided, outcome: "approved" })).toBe(false); expect(f({ ...decided, kind: "order_creation" })).toBe(false);
    const r = await run("evidence-rejection-notification", { trigger: decided, config: { url: URL } });
    expect(r.ran).toEqual(["confirm", "shape", "tag", "send"]);
    expect(r.sent).toEqual([{ node: "send", url: URL, body: { approvalId: "ap-9", entityType: "lot", entityId: "l1", outcome: "rejected", request: "evidence_not_accepted" } }]);
    const no = await run("evidence-rejection-notification", { trigger: decided, config: { url: URL }, decisions: { confirm: "rejected" } });
    expect(no.sent).toEqual([]); expect(no.ended).toEqual(["not_sent"]);
    expect((await run("evidence-rejection-notification", { trigger: decided, config: { url: URL }, fail: ["send"] })).ended).toEqual(["failed_send"]);
  });

  it("Buyer progress report: drafts a progress update through the agent for a person to approve, and sends nothing", async () => {
    const r = await run("buyer-progress-report", { trigger: { orderId: ORDER_ID } });
    expect(r.ran).toEqual(["check", "progress", "pick", "args", "agent"]);
    expect(r.calls.at(-1)!.args).toMatchObject({ agentId: "buyer-communication", input: { orderId: ORDER_ID, purpose: "status_update", language: "en" } });
    expect(r.sent).toEqual([]); expect(r.ended).toEqual(["queued"]);
    const custom = await run("buyer-progress-report", { trigger: { orderId: ORDER_ID }, config: { purpose: "delay_notice", language: "ur" } });
    expect(custom.calls.at(-1)!.args).toMatchObject({ input: { purpose: "delay_notice", language: "ur" } });
  });
  it("Buyer progress report: no order, or an order not yet in production, never reaches the agent", async () => {
    expect((await run("buyer-progress-report", { trigger: {} })).ended).toEqual(["no_order"]);
    const early = await run("buyer-progress-report", { trigger: { orderId: ORDER_ID }, world: world({ progress: { order: { id: ORDER_ID, code: "x", status: "confirmed" }, lots: 0, stagesTotal: 0, stagesDone: 0, stages: [] } }) });
    expect(early.ended).toEqual(["not_started"]); expect(early.calls.map((c) => c.service)).toEqual(["production.progress"]);
    expect((await run("buyer-progress-report", { trigger: { orderId: ORDER_ID }, world: world({ progress: null }) })).ended).toEqual(["unreadable"]);
  });
});

describe("Delivery, run on paper", () => {
  const risk = { ruleId: "r1", ruleName: "Late stitching", ruleSet: "delivery", entityType: "order", entityId: ORDER_ID, orderId: ORDER_ID, orderCode: "EX-2027-0042", severity: "high", message: "Stitching is two days behind." };
  it("Delivery risk detection: severities outside your choice are ignored, and the manager sees the rule's message and the promised date", async () => {
    const f = filterOf("delivery-risk-detection");
    expect(f(risk)).toBe(true); expect(f({ ...risk, severity: "medium" })).toBe(true); expect(f({ ...risk, severity: "low" })).toBe(false);
    expect(filterOf("delivery-risk-detection", { severity: ["high"] })({ ...risk, severity: "medium" })).toBe(false);
    const r = await run("delivery-risk-detection", { trigger: risk });
    expect(r.ran).toEqual(["order", "alert"]);
    expect(r.inputs.alert).toEqual({ title: "Delivery risk (high) on order EX-2027-0042", summary: "Stitching is two days behind. Promised ship date: 2027-02-10." });
    expect(r.plan.nodes.alert!.config.onTimeout).toBe("escalate");
    const unset = await run("delivery-risk-detection", { trigger: risk, world: world({ orders: [{ ...baseOrder, promisedShipDate: undefined }] }) });
    expect(unset.inputs.alert!.summary).toBe("Stitching is two days behind. Promised ship date: not set.");
    expect((await run("delivery-risk-detection", { trigger: risk, decisions: { alert: "timeout" } })).outcome).toBe("failure");
    expect((await run("delivery-risk-detection", { trigger: risk, world: world({ orders: [] }) })).ended).toEqual(["unreadable"]);
  });

  it("Recalculation request: an update to an order in the chosen status asks the Delivery Risk agent, and changes nothing", async () => {
    const f = filterOf("recalculation-request");
    expect(f({ ...orderEvent, status: "in_production" })).toBe(true); expect(f({ ...orderEvent, status: "confirmed" })).toBe(false);
    expect(filterOf("recalculation-request", { status: "confirmed" })({ ...orderEvent, status: "confirmed" })).toBe(true);
    const r = await run("recalculation-request", { trigger: { ...orderEvent, status: "in_production" } });
    expect(r.ran).toEqual(["pick", "agent"]); expect(r.calls).toEqual([{ service: "agents.request", args: expect.objectContaining({ agentId: "delivery-risk", input: { orderId: ORDER_ID } }) }]);
    expect(r.ended).toEqual(["queued"]);
    expect((await run("recalculation-request", { trigger: orderEvent, fail: ["agent"] })).ended).toEqual(["not_queued"]);
  });

  const dateChange = { approvalId: "ap-3", kind: "delivery_date_change", entityType: "order", entityId: ORDER_ID, outcome: "approved", source: "rules" };
  it("Approved delivery update: only an approved date change starts it, and the buyer's notice needs a second approval", async () => {
    const f = filterOf("approved-delivery-update");
    expect(f(dateChange)).toBe(true); expect(f({ ...dateChange, outcome: "rejected" })).toBe(false); expect(f({ ...dateChange, kind: "order_change" })).toBe(false); expect(f({ ...dateChange, entityType: "lot" })).toBe(false);
    const r = await run("approved-delivery-update", { trigger: dateChange, config: { url: URL } });
    expect(r.ran).toEqual(["order", "confirm", "shape", "tag", "send"]);
    expect(r.inputs.confirm).toEqual({ title: "Tell the buyer about the new delivery date for order EX-2027-0042?", summary: "New promised ship date: 2027-02-10. Approving sends this to your messaging address." });
    expect(r.sent).toEqual([{ node: "send", url: URL, body: { orderId: ORDER_ID, code: "EX-2027-0042", customerId: CUSTOMER_ID, status: "confirmed", promisedShipDate: "2027-02-10", request: "delivery_date_update" } }]);
    const no = await run("approved-delivery-update", { trigger: dateChange, config: { url: URL }, decisions: { confirm: "rejected" } });
    expect(no.sent).toEqual([]); expect(no.ended).toEqual(["declined"]);
    expect((await run("approved-delivery-update", { trigger: dateChange, config: { url: URL }, world: world({ orders: [] }) })).ended).toEqual(["unreadable"]);
  });

  it("Shipment tracking notification: a shipped order with a buyer channel gets a notice only after approval, with no tracking invented", async () => {
    const r = await run("shipment-tracking-notification", { trigger: { ...orderEvent, status: "shipped", previousStatus: "ready_to_ship" }, config: { url: URL } });
    expect(r.ran).toEqual(["order", "prefs", "confirm", "shape", "tag", "send"]);
    expect(r.sent).toEqual([{ node: "send", url: URL, body: { orderId: ORDER_ID, code: "EX-2027-0042", customerId: CUSTOMER_ID, status: "confirmed", promisedShipDate: "2027-02-10", request: "order_shipped" } }]);
    expect(JSON.stringify(r.sent)).not.toMatch(/tracking|carrier/i);
    const mute = await run("shipment-tracking-notification", { trigger: orderEvent, config: { url: URL }, world: world({ customerChannels: [] }) });
    expect(mute.ended).toEqual(["no_channel"]); expect(mute.sent).toEqual([]);
    expect((await run("shipment-tracking-notification", { trigger: orderEvent, config: { url: URL }, decisions: { confirm: "timeout" } })).sent).toEqual([]);
  });
});

describe("Compliance, run on paper", () => {
  it("Missing compliance document reminder: a yes ends it, a no or silence goes to the owner", async () => {
    const yes = await run("missing-compliance-document-reminder", { trigger: orderEvent });
    expect(yes.ran).toEqual(["remind"]); expect(yes.inputs.remind!.title).toBe("Compliance documents for order EX-2027-0042"); expect(yes.ended).toEqual(["in_place"]);
    for (const answer of ["rejected", "timeout"] as const) {
      const r = await run("missing-compliance-document-reminder", { trigger: orderEvent, decisions: { remind: answer } });
      expect(r.ran, answer).toEqual(["remind", "chase"]); expect(r.plan.nodes.chase!.config.assigneeRole).toBe("owner"); expect(r.ended).toEqual(["seen"]);
    }
    const nobody = await run("missing-compliance-document-reminder", { trigger: orderEvent, decisions: { remind: "timeout", chase: "timeout" } });
    expect(nobody.ended).toEqual(["owner_unanswered"]); expect(nobody.outcome).toBe("failure");
    expect((await run("missing-compliance-document-reminder", { trigger: orderEvent, decisions: { remind: "rejected", chase: "rejected" } })).ended).toEqual(["owner_declined"]);
  });
  it("Missing compliance document reminder: your own checklist and roles are what the reminder uses", async () => {
    const r = await run("missing-compliance-document-reminder", { trigger: orderEvent, config: { checklist: "Fabric test report and BSCI certificate.", assignee: "supervisor", escalateTo: "manager", waitHours: 12 } });
    expect(r.inputs.remind!.summary).toBe("Fabric test report and BSCI certificate.");
    expect(r.plan.nodes.remind!.config).toMatchObject({ assigneeRole: "supervisor", timeoutMs: 12 * 3_600_000 }); expect(r.plan.nodes.chase!.config).toMatchObject({ assigneeRole: "manager", timeoutMs: 12 * 3_600_000 });
  });

  it("Traceability history export request: an owner approves, and only counts and ids leave, never stage rows or names", async () => {
    const w = world({ progress: { order: { id: ORDER_ID, code: "EX-2027-0042", status: "in_production" }, lots: 2, stagesTotal: 6, stagesDone: 3, stages: [stage({ assigneeName: "Star Stitching" }), stage({ assigneeName: "Ali (worker)" })] } });
    const r = await run("traceability-history-export-request", { trigger: { orderId: ORDER_ID }, config: { url: URL }, world: w });
    expect(r.ran).toEqual(["check", "progress", "confirm", "shape", "tag", "send"]);
    expect(r.plan.nodes.confirm!.config.assigneeRole).toBe("owner");
    expect(r.inputs.confirm!.summary).toBe("3 of 6 stages are recorded. Approving sends the request to your records system. Worker and vendor names are never included.");
    expect(r.sent).toEqual([{ node: "send", url: URL, body: { orderId: ORDER_ID, code: "EX-2027-0042", lots: 2, stagesTotal: 6, stagesDone: 3, request: "traceability_export" } }]);
    expect(JSON.stringify(r.sent)).not.toMatch(/Star|Ali|assignee/);
  });
  it("Traceability history export request: no order, a refusal or an unreadable history sends nothing", async () => {
    expect((await run("traceability-history-export-request", { trigger: {}, config: { url: URL } })).ended).toEqual(["no_order"]);
    const no = await run("traceability-history-export-request", { trigger: { orderId: ORDER_ID }, config: { url: URL }, decisions: { confirm: "rejected" } });
    expect(no.sent).toEqual([]); expect(no.ended).toEqual(["declined"]);
    const gone = await run("traceability-history-export-request", { trigger: { orderId: ORDER_ID }, config: { url: URL }, world: world({ progress: null }) });
    expect(gone.ended).toEqual(["unreadable"]); expect(gone.sent).toEqual([]);
  });
});

describe("Finance, run on paper", () => {
  it("Milestone invoice draft: after the owner approves, drafts the share of the total through the invoice service", async () => {
    const r = await run("milestone-invoice-draft", { trigger: orderEvent });
    expect(r.ran).toEqual(["order", "confirm", "create"]);
    expect(r.plan.nodes.confirm!.config.assigneeRole).toBe("owner");
    expect(r.inputs.confirm).toEqual({ title: "Create a Deposit invoice draft for order EX-2027-0042?", summary: "Amount: 300000 (minor units of EUR), 30% of the order total. It stays a draft until someone sends it." });
    expect(r.calls.filter((c) => c.service === "invoices.createDraft")).toEqual([{ service: "invoices.createDraft", args: { orderId: ORDER_ID, label: "Deposit", amountMinor: 300000, dueDate: "2027-01-24", beforeShipment: true, key: "ex-1:create" } }]);
    expect(r.ended).toEqual(["drafted"]);
    const custom = await run("milestone-invoice-draft", { trigger: orderEvent, config: { label: "Advance", percent: 40, dueDays: 30 } });
    expect(custom.calls.find((c) => c.service === "invoices.createDraft")!.args).toMatchObject({ label: "Advance", amountMinor: 400000, dueDate: "2027-02-09" });
  });
  it("Milestone invoice draft: nothing is drafted on a refusal, on silence, in a rehearsal, or when the service refuses", async () => {
    for (const d of ["rejected", "timeout"] as const) expect((await run("milestone-invoice-draft", { trigger: orderEvent, decisions: { confirm: d } })).calls.some((c) => c.service === "invoices.createDraft"), d).toBe(false);
    const rehearsal = await run("milestone-invoice-draft", { trigger: orderEvent, shadow: true });
    expect(rehearsal.calls.some((c) => c.service === "invoices.createDraft")).toBe(false); expect(rehearsal.outputs.create).toMatchObject({ dryRun: true });
    expect((await run("milestone-invoice-draft", { trigger: orderEvent, fail: ["create"] })).ended).toEqual(["failed"]);
    expect((await run("milestone-invoice-draft", { trigger: orderEvent, world: world({ orders: [] }) })).ended).toEqual(["unreadable"]);
  });

  const inv = (id: string, over: Record<string, unknown>) => ({ id, number: `INV-${id}`, status: "overdue", customerName: "Acme GmbH", currency: "EUR", owedMinor: 50_000, daysLate: 12, reminders: [], ...over });
  it("Overdue payment reminder: picks an overdue invoice that was never reminded, and records the reminder after an owner approves", async () => {
    const w = world({ invoices: [inv("a", { reminders: [{ at: "2027-01-05" }] }), inv(INVOICE_ID, {}), inv("c", { status: "paid" })] });
    const r = await run("overdue-payment-reminder", { trigger: schedule, world: w });
    expect(r.ran).toEqual(["list", "fresh", "get", "confirm", "record"]);
    expect(r.calls[0]).toEqual({ service: "invoices.list", args: { status: "overdue", limit: 50 } });
    expect(r.inputs.get).toEqual({ invoiceId: INVOICE_ID });
    expect(r.inputs.confirm).toEqual({ title: `Record a payment reminder for invoice INV-${INVOICE_ID}?`, summary: "Acme GmbH owes 50000 EUR, 12 day(s) late. Approving records the reminder; it does not send a message by itself." });
    expect(r.calls.filter((c) => c.service === "invoices.recordReminder")).toHaveLength(1);
    expect(r.calls.find((c) => c.service === "invoices.recordReminder")!.args).toMatchObject({ id: INVOICE_ID }); expect(r.sent).toEqual([]);
  });
  it("Overdue payment reminder: nothing is recorded on a refusal, in a rehearsal, or when every overdue invoice was already reminded", async () => {
    const w = world({ invoices: [inv(INVOICE_ID, {})] });
    for (const d of ["rejected", "timeout"] as const) expect((await run("overdue-payment-reminder", { trigger: schedule, world: w, decisions: { confirm: d } })).calls.some((c) => c.service === "invoices.recordReminder"), d).toBe(false);
    expect((await run("overdue-payment-reminder", { trigger: schedule, world: w, shadow: true })).calls.some((c) => c.service === "invoices.recordReminder")).toBe(false);
    const reminded = await run("overdue-payment-reminder", { trigger: schedule, world: world({ invoices: [inv("a", { reminders: [{ at: "x" }] })] }) });
    expect(reminded.ran).toEqual(["list", "fresh"]); expect(reminded.ended).toEqual(["none"]);
    expect((await run("overdue-payment-reminder", { trigger: schedule, world: w, fail: ["record"] })).ended).toEqual(["failed"]);
    expect((await run("overdue-payment-reminder", { trigger: schedule, world: w, fail: ["list"] })).ended).toEqual(["unreadable"]);
  });

  it("Payment status reconciliation reminder: adds up what partly paid invoices still owe and asks a manager to reconcile", async () => {
    const w = world({ invoices: [inv("a", { status: "partially_paid", owedMinor: 30_000 }), inv("b", { status: "partially_paid", owedMinor: 20_000 }), inv("c", { status: "paid", owedMinor: 0 })] });
    const r = await run("payment-status-reconciliation-reminder", { trigger: schedule, world: w });
    expect(r.ran).toEqual(["part", "owed", "note"]);
    expect(r.inputs.note).toEqual({ title: "Reconcile 2 partly paid invoice(s)", summary: "Together they still owe 50000 (minor units; see each invoice for its currency). Check receipts against the bank statement." });
    expect(r.calls.map((c) => c.service)).toEqual(["invoices.list"]);
    const quiet = await run("payment-status-reconciliation-reminder", { trigger: schedule, world: world({ invoices: [] }) });
    expect(quiet.ended).toEqual(["none"]); expect(quiet.ran).toEqual(["part", "owed"]);
    expect(startOf("payment-status-reconciliation-reminder", { weekday: "5", time: "07:30" })).toMatchObject({ kind: "weekly", days: [5], time: "07:30" });
    expect((await run("payment-status-reconciliation-reminder", { trigger: schedule, world: w, decisions: { note: "timeout" } })).outcome).toBe("failure");
  });
});

describe("Reporting, run on paper", () => {
  it("Weekly exporter report: asks the Business Reporting agent for the focus and language chosen, on the day chosen", async () => {
    const r = await run("weekly-exporter-report", { trigger: schedule });
    expect(r.ran).toEqual(["args", "agent"]); expect(r.calls).toEqual([{ service: "agents.request", args: expect.objectContaining({ agentId: "business-reporting", input: { focus: "overview", language: "en" } }) }]); expect(r.ended).toEqual(["queued"]);
    const custom = await run("weekly-exporter-report", { trigger: schedule, config: { focus: "payments", language: "ur", weekday: "5", time: "06:15" } });
    expect(custom.calls[0]!.args).toMatchObject({ input: { focus: "payments", language: "ur" } });
    expect(startOf("weekly-exporter-report", { weekday: "5", time: "06:15" })).toMatchObject({ kind: "weekly", days: [5], time: "06:15" });
    expect((await run("weekly-exporter-report", { trigger: schedule, fail: ["agent"] })).ended).toEqual(["not_queued"]);
  });
  it("Vendor performance report: needs a vendor, and asks the Vendor Performance agent about exactly that vendor", async () => {
    const r = await run("vendor-performance-report", { trigger: schedule, config: { vendorId: VENDOR_ID, day: 5 } });
    expect(r.ran).toEqual(["args", "agent"]); expect(r.calls[0]!.args).toMatchObject({ agentId: "vendor-performance", input: { vendorId: VENDOR_ID } });
    expect(startOf("vendor-performance-report", { vendorId: VENDOR_ID, day: 5 })).toMatchObject({ kind: "monthly", dayOfMonth: 5 });
    await expect(run("vendor-performance-report", { trigger: schedule })).rejects.toThrow(/Does not compile/);
  });
  it("Buyer order report: when an order ships, asks the Documentation agent for the document chosen, held for approval", async () => {
    const r = await run("buyer-order-report", { trigger: { ...orderEvent, status: "shipped" } });
    expect(r.ran).toEqual(["pick", "args", "agent"]); expect(r.calls[0]!.args).toMatchObject({ agentId: "documentation", input: { orderId: ORDER_ID, document: "order_summary", language: "en" } });
    expect(r.sent).toEqual([]); expect(r.ended).toEqual(["queued"]);
    const note = await run("buyer-order-report", { trigger: orderEvent, config: { document: "delivery_note", language: "ur" } });
    expect(note.calls[0]!.args).toMatchObject({ input: { document: "delivery_note", language: "ur" } });
  });
});
