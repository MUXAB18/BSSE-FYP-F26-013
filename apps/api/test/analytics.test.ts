import { randomUUID } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { ANALYTICS_RULES, METRIC_BY_ID } from "@exora/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AnalyticsService } from "../src/analytics.service";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

/**
 * Chunk 16: analytics and process intelligence. A real database and the real service. The dataset below is small enough to count by hand, and
 * every expected number in this file was worked out on paper first (the comments say how), never copied from the output.
 *
 * Clock: "now" is Wednesday 2027-03-10 09:00 UTC = 14:00 in Karachi (UTC+5, no daylight saving). The period is 2027-03-01 to 2027-03-10.
 */
let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, svc: AnalyticsService;
const NOW = new Date("2027-03-10T09:00:00Z");
const P = "from=2027-03-01&to=2027-03-10";
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); svc = rig.app.get(AnalyticsService); });
afterAll(() => stopRig(rig));
beforeEach(() => { svc.now = () => NOW; return reset(rig); });

const as = (p: Who) => ({ token: p.token, org: p.orgId });
const get = async (p: Who, url: string) => { const r = await A.call("GET", url, as(p)); return { status: r.statusCode, body: r.json() as any }; };
const dash = async (p: Who, name: string, qs = P) => { const r = await get(p, `/v1/analytics/dashboards/${name}?${qs}`); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body as any; };
const metric = (d: any, id: string) => (d.metrics as any[]).find((m) => m.id === id);
const at = (iso: string) => new Date(iso);
const H = 3_600_000;

/** Counted by hand. See the header comments of each block. */
async function seed() {
  const owner = await A.signup("Olive", `o-${randomUUID().slice(0, 5)}@example.test`), manager = await A.addMember(owner, "manager", `Man${randomUUID().slice(0, 4)}`);
  const org = owner.orgId, db = tenantClient(prisma, org);
  const sql = <T = unknown>(s: TemplateStringsArray, ...v: unknown[]) => prisma.$queryRaw<T[]>(s, ...v);

  // ---------------------------------------------------------------- automation. Ten executions of two workflows on 2027-03-02 (Karachi).
  const wf: Record<string, { id: string; ver: string }> = {};
  for (const [k, name] of [["w1", "Flow One"], ["w2", "Flow Two"]] as const) {
    const [w] = await sql<{ id: string }>`INSERT INTO workflows (id, org_id, name, owner_id, updated_at) VALUES (gen_random_uuid(), ${org}::uuid, ${name}, ${owner.userId}::uuid, now()) RETURNING id::text`;
    const [v] = await sql<{ id: string }>`INSERT INTO workflow_versions (id, org_id, workflow_id, version_no) VALUES (gen_random_uuid(), ${org}::uuid, ${w!.id}::uuid, 1) RETURNING id::text`;
    wf[k] = { id: w!.id, ver: v!.id };
  }
  //            key  wf   status       created                   duration  error        job attempts  queue wait
  const ex: [string, "w1" | "w2", string, string, number | null, string | null, number, number | null][] = [
    ["e1", "w1", "COMPLETED", "2027-03-01T19:30:00Z", 2000, null, 1, 500],     // 00:30 on 2 March in Karachi, 19:30 on 1 March in UTC
    ["e2", "w1", "COMPLETED", "2027-03-02T12:00:00Z", 4000, null, 1, 500],
    ["e3", "w1", "FAILED", "2027-03-02T12:01:00Z", 1000, "SMTP down", 1, 500],
    ["e4", "w1", "FAILED", "2027-03-02T12:02:00Z", 1000, "SMTP down", 1, 500],
    ["e5", "w1", "FAILED", "2027-03-02T12:03:00Z", 1000, "SMTP down", 1, 500],
    ["e6", "w2", "COMPLETED", "2027-03-02T12:04:00Z", 6000, null, 2, 500],    // retried, then succeeded
    ["e7", "w2", "FAILED", "2027-03-02T12:05:00Z", 2000, "boom", 3, 500],      // retried, still failed
    ["e8", "w2", "CANCELLED", "2027-03-02T12:06:00Z", null, null, 0, null],
    ["e9", "w2", "RUNNING", "2027-03-02T12:07:00Z", null, null, 0, null],
    ["e10", "w2", "COMPLETED", "2027-03-02T12:08:00Z", 8000, null, 1, 1500],
  ];
  const E: Record<string, { id: string; job?: string }> = {};
  for (const [key, w, status, created, dur, error, attempts, wait] of ex) {
    const c = at(created), s = dur === null ? null : new Date(c.getTime() + 1000), f = dur === null || s === null ? (status === "CANCELLED" ? new Date(c.getTime() + 1000) : null) : new Date(s.getTime() + dur);
    const [e] = await sql<{ id: string }>`INSERT INTO workflow_executions (id, org_id, workflow_id, version_id, status, trigger_kind, idempotency_key, created_at, started_at, finished_at, error)
      VALUES (gen_random_uuid(), ${org}::uuid, ${wf[w]!.id}::uuid, ${wf[w]!.ver}::uuid, ${status}::"ExecutionStatus", 'MANUAL', ${key}, ${c}, ${s}, ${f}, ${error}) RETURNING id::text`;
    E[key] = { id: e!.id };
    if (attempts > 0) {
      const started = wait === null ? null : new Date(c.getTime() + wait);
      const [j] = await sql<{ id: string }>`INSERT INTO automation_jobs (id, org_id, execution_id, idempotency_key, updated_at, created_at, available_at, started_at, attempts)
        VALUES (gen_random_uuid(), ${org}::uuid, ${E[key]!.id}::uuid, ${`j-${key}`}, now(), ${c}, ${c}, ${started}, ${attempts}) RETURNING id::text`;
      E[key]!.job = j!.id;
    }
  }
  // Manual intervention: approvals on e6 and e10, resolved dead letters on e5 and e7 -> e5, e6, e7, e10 = 4 of 10.
  const apprs: [string, string, number, number][] = [["e10", "APPROVED", 2 * H, 4 * H], ["e6", "REJECTED", 4 * H, 3 * H]];   // key, status, turnaround, time allowed
  for (const [key, status, took, allowed] of apprs) {
    const created = at("2027-03-02T10:00:00Z"), [n] = await sql<{ id: string }>`INSERT INTO node_executions (id, org_id, execution_id, node_key, node_type) VALUES (gen_random_uuid(), ${org}::uuid, ${E[key]!.id}::uuid, 'ask', 'approval.human') RETURNING id::text`;
    await sql`INSERT INTO automation_approvals (id, org_id, execution_id, node_execution_id, title, assignee_role, status, created_at, decided_at, due_at)
      VALUES (gen_random_uuid(), ${org}::uuid, ${E[key]!.id}::uuid, ${n!.id}::uuid, 'Send it?', 'manager', ${status}::"ApprovalStatus", ${created}, ${new Date(created.getTime() + took)}, ${new Date(created.getTime() + allowed)})`;
  }
  for (const key of ["e5", "e7"]) await sql`INSERT INTO dead_letter_jobs (id, org_id, job_id, execution_id, reason, resolved_at, resolution) VALUES (gen_random_uuid(), ${org}::uuid, ${E[key]!.job}::uuid, ${E[key]!.id}::uuid, 'gave up', ${at("2027-03-03T08:00:00Z")}, 'replayed')`;
  await sql`INSERT INTO dead_letter_jobs (id, org_id, job_id, execution_id, reason) VALUES (gen_random_uuid(), ${org}::uuid, ${E.e3!.job}::uuid, ${E.e3!.id}::uuid, 'still open')`;

  // ---------------------------------------------------------------- production. Four finished lots and one open stage, all of 100 pieces at 100 a day (2 days expected incl. grace).
  const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH", email: "b@nordball.test" } as never });
  const star = await db.vendor.create({ data: { legalName: "Star Stitching Private Limited", displayName: "Star Stitching", status: "active", capabilities: ["stitch"] } as never });
  const bright = await db.vendor.create({ data: { legalName: "Bright Cutting Works", displayName: "Bright Cutting", status: "active", capabilities: ["cut"] } as never });
  const order = await db.order.create({ data: { customerId: customer.id, code: "EX-PROD", currency: "EUR", totalAmountMinor: 1000n, status: "in_production", promisedShipDate: at("2027-04-01T00:00:00Z") } as never });
  const lotStage = { cut: [] as string[], stitch: [] as string[] };
  //   lot  cut starts           stitch starts         stitch ends           rejected
  const lots: [string, string, string, number][] = [
    ["2027-03-01T08:00:00Z", "2027-03-02T08:00:00Z", "2027-03-06T08:00:00Z", 5],     // stitch 96 h, delayed
    ["2027-03-02T08:00:00Z", "2027-03-03T08:00:00Z", "2027-03-07T08:00:00Z", 5],     // 96 h, delayed
    ["2027-03-03T08:00:00Z", "2027-03-04T08:00:00Z", "2027-03-08T08:00:00Z", 0],     // 96 h, delayed
    ["2027-03-04T08:00:00Z", "2027-03-05T08:00:00Z", "2027-03-06T20:00:00Z", 0],     // 36 h, fine
  ];
  for (const [i, [cutStart, stStart, stEnd, rej]] of lots.entries()) {
    const line = await db.orderLine.create({ data: { orderId: order.id, description: `Ball ${i}`, quantity: 100, unitPriceMinor: 10n } as never });
    const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 100, qrToken: `qr-${randomUUID()}`, status: "in_progress" } as never });
    const cut = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "cut", nameEn: "Cutting", type: "process", plannedRatePerDay: 100 } as never });
    const stitch = await db.orderStage.create({ data: { orderLineId: line.id, seq: 2, code: "stitch", nameEn: "Stitching", type: "process", plannedRatePerDay: 100 } as never });
    const done = (os: string, a: string, b: string, vendorId: string, rejected = 0) => db.lotStage.create({ data: { lotId: lot.id, orderStageId: os, status: "done", qtyIn: 100, qtyDone: 100 - rejected, qtyRejected: rejected,
      startedAt: at(a), completedAt: at(b), assigneeType: "vendor", vendorId } as never });
    lotStage.cut.push((await done(cut.id, cutStart, stStart, bright.id)).id);
    lotStage.stitch.push((await done(stitch.id, stStart, stEnd, star.id, rej)).id);
  }
  // one stitch stage still open since 5 March 08:00: at "now" it has run 121 h against 48 h allowed -> 73 h over
  const lineO = await db.orderLine.create({ data: { orderId: order.id, description: "Open", quantity: 100, unitPriceMinor: 10n } as never });
  const lotO = await db.lot.create({ data: { orderLineId: lineO.id, lotNo: 1, quantity: 100, qrToken: `qr-${randomUUID()}`, status: "in_progress" } as never });
  const stO = await db.orderStage.create({ data: { orderLineId: lineO.id, seq: 1, code: "stitch", nameEn: "Stitching", type: "process", plannedRatePerDay: 100 } as never });
  const open = await db.lotStage.create({ data: { lotId: lotO.id, orderStageId: stO.id, status: "in_progress", qtyIn: 100, qtyDone: 10, startedAt: at("2027-03-05T08:00:00Z"), assigneeType: "vendor", vendorId: star.id } as never });

  // ---------------------------------------------------------------- delivery. The shipped events are real (the orders trigger writes them); only their time is set.
  const ship = async (code: string, promised: string | null, shippedAt: string) => {
    const o = await db.order.create({ data: { customerId: customer.id, code, currency: "EUR", totalAmountMinor: 1000n, status: "in_production", promisedShipDate: promised ? at(promised) : null } as never });
    await sql`UPDATE orders SET status = 'shipped' WHERE id = ${o.id}::uuid`;
    await sql`UPDATE outbox SET created_at = ${at(shippedAt)} WHERE org_id = ${org}::uuid AND topic = 'order.shipped' AND aggregate_id = ${o.id}`;
    await sql`UPDATE orders SET created_at = ${at("2027-03-01T06:00:00Z")} WHERE id = ${o.id}::uuid`;
    return o;
  };
  await ship("EX-A", "2027-03-04T00:00:00Z", "2027-03-04T10:00:00Z");            // shipped the day it was promised: on time
  const oB = await ship("EX-B", "2027-03-05T00:00:00Z", "2027-03-07T10:00:00Z"); // two days after the promise: late
  await ship("EX-C", null, "2027-03-08T10:00:00Z");                              // no promise: counted as shipped, not judged
  await ship("EX-D", "2027-03-04T00:00:00Z", "2027-03-04T19:30:00Z");            // 00:30 on 5 March in Karachi = one day late there, but on time in UTC
  for (const n of [2000, 3000, 4000]) await sql`UPDATE orders SET total_amount_minor = ${n} WHERE id = ${oB.id}::uuid`;   // three real changes to one order
  await sql`UPDATE outbox SET created_at = ${at("2027-03-06T10:00:00Z")} WHERE org_id = ${org}::uuid AND topic = 'order.updated'`;
  await sql`UPDATE outbox SET created_at = ${at("2027-03-01T06:00:00Z")} WHERE org_id = ${org}::uuid AND topic = 'order.created'`;
  await sql`UPDATE orders SET created_at = ${at("2027-03-01T06:00:00Z")} WHERE org_id = ${org}::uuid AND code = 'EX-PROD'`;
  const oA = (await db.order.findFirst({ where: { code: "EX-A" } }))!;
  // invoices: due 5 March paid on the day; due 6 March paid on the 8th; due 7 March unpaid; due 20 March (outside the period)
  const inv: [number, string, string | null][] = [[1, "2027-03-05", "2027-03-05"], [2, "2027-03-06", "2027-03-08"], [3, "2027-03-07", null], [4, "2027-03-20", null]];
  const invoiceIds: string[] = [];
  for (const [seq, due, paid] of inv) {
    const i = await db.invoice.create({ data: { orderId: oA.id, seq, label: `M${seq}`, amountMinor: 1000n, currency: "EUR", dueDate: at(`${due}T00:00:00Z`) } as never });
    invoiceIds.push(i.id);
    if (paid) await db.invoiceReceipt.create({ data: { invoiceId: i.id, amountMinor: 1000n, receivedAt: at(`${paid}T00:00:00Z`), idempotencyKey: `r-${seq}` } as never });
  }

  // ---------------------------------------------------------------- buyer communication: four reports, one email delivery each
  const reportAt = at("2027-03-03T10:00:00Z");
  const reports: [string, string | null, string, string | null][] = [["approved", "1h", "sent", null], ["approved", "3h", "sent", null], ["rejected", null, "failed", "bounced"], ["pending_approval", null, "queued", null]];
  for (const [i, [status, took, dstatus, error]] of reports.entries()) {
    const r = await db.report.create({ data: { customerId: customer.id, kind: "stage", trigger: "t", template: "x", facts: {}, trackingToken: `tt-${randomUUID()}`, status, createdAt: reportAt,
      approvedAt: took ? new Date(reportAt.getTime() + (took === "1h" ? 1 : 3) * H) : null } as never });
    await db.reportDelivery.create({ data: { reportId: r.id, customerId: customer.id, channel: "email", text: "x", status: dstatus, error, createdAt: reportAt, sentAt: dstatus === "sent" ? new Date(reportAt.getTime() + (i === 0 ? 60_000 : 120_000)) : null } as never });
  }
  // approval-centre requests: a buyer approval decided after 6 h (24 h allowed), and one request that expired
  const reqAt = at("2027-03-03T10:00:00Z");
  await db.approvalRequest.create({ data: { kind: "buyer_approval", entityType: "order", entityId: order.id, action: "approve", title: "PO", status: "approved", createdAt: reqAt, decidedAt: new Date(reqAt.getTime() + 6 * H), expiresAt: new Date(reqAt.getTime() + 24 * H) } as never });
  await db.approvalRequest.create({ data: { kind: "delivery_date_change", entityType: "order", entityId: order.id, action: "approve", title: "Move date", status: "expired", createdAt: reqAt, decidedAt: new Date(reqAt.getTime() + 24 * H), expiresAt: new Date(reqAt.getTime() + 24 * H) } as never });
  return { owner, manager, org, E, wf, star, bright, order, oB, open, lotStage, invoiceIds };
}
type World = Awaited<ReturnType<typeof seed>>;
let W: World;
const world = async () => (W = await seed());

describe("access and routes", () => {
  it("refuses anonymous callers, and gives each role only its part", async () => {
    const owner = await A.signup("Olive"), manager = await A.addMember(owner, "manager", "Manny"), supervisor = await A.addMember(owner, "supervisor", "Sam"), worker = await A.addMember(owner, "worker", "Wendy");
    const urls = ["/v1/analytics/metrics", "/v1/analytics/status", "/v1/analytics/dashboards/automation", "/v1/analytics/insights"];
    for (const u of urls) {
      expect((await A.call("GET", u)).statusCode, u).toBe(401);
      expect((await A.call("GET", u, { token: owner.token })).statusCode, `${u} without a company`).toBe(401);
      for (const [who, want] of [[owner, 200], [manager, 200], [supervisor, 403], [worker, 403]] as const) expect((await A.call("GET", u, as(who))).statusCode, `${u} as ${who === owner ? "owner" : who === manager ? "manager" : who === supervisor ? "supervisor" : "worker"}`).toBe(want);
    }
    for (const [m, u, b] of [["POST", "/v1/analytics/refresh", {}], ["PUT", "/v1/analytics/timezone", { timezone: "UTC" }]] as const) {
      expect((await A.call(m, u, { body: b })).statusCode).toBe(401);
      expect((await A.call(m, u, { ...as(manager), body: b })).statusCode, `${m} ${u} as manager`).toBe(403);
      expect((await A.call(m, u, { ...as(worker), body: b })).statusCode).toBe(403);
      expect((await A.call(m, u, { ...as(owner), body: b })).statusCode, `${m} ${u} as owner`).toBe(200);
    }
  });
  it("publishes every metric with its formula, source and basis", async () => {
    const owner = await A.signup("Olive"), r = await get(owner, "/v1/analytics/metrics");
    expect(r.status).toBe(200);
    expect(r.body.dashboards).toEqual(["automation", "production", "vendors", "delivery", "buyer-communication", "approvals", "exceptions"]);
    for (const m of r.body.items) { expect(m.formula.length, m.id).toBeGreaterThan(10); expect(m.source, m.id).toBeTruthy(); expect(["exact", "estimated", "derived"]).toContain(m.basis); }
    for (const id of ["auto.total", "auto.success_rate", "auto.retry_rate", "auto.recovery_rate", "auto.queue_wait", "auto.manual_rate", "auto.approval_turnaround", "proc.cycle_time", "proc.stage_duration", "proc.throughput", "proc.vendor_delay", "proc.bottleneck", "proc.sla", "proc.on_time_delivery", "proc.evidence_turnaround", "proc.buyer_approval_turnaround", "proc.payment_timeliness"])
      expect(METRIC_BY_ID[id], id).toBeTruthy();
    expect(r.body.items.filter((m: any) => m.id.startsWith("auto.")).length).toBeGreaterThanOrEqual(10);
  });
  it("rejects bad periods and unknown dashboards with a clear 400", async () => {
    const owner = await A.signup("Olive");
    for (const qs of ["from=2027-03-10&to=2027-03-01", "from=2027-13-01", "from=2027-02-30", "from=yesterday", "from=2025-01-01&to=2027-03-10", "extra=1"]) expect((await get(owner, `/v1/analytics/dashboards/automation?${qs}`)).status, qs).toBe(400);
    expect((await get(owner, "/v1/analytics/dashboards/nothing")).status).toBe(400);
    expect((await A.call("PUT", "/v1/analytics/timezone", { ...as(owner), body: { timezone: "Mars/Olympus" } })).statusCode).toBe(400);
  });
});

describe("a company with no records", () => {
  it("answers every dashboard with empty values, never NaN, zero-division or an error", async () => {
    const owner = await A.signup("Olive");
    for (const name of ["automation", "production", "vendors", "delivery", "buyer-communication", "approvals", "exceptions"]) {
      const d = await dash(owner, name);
      for (const m of d.metrics) { expect(m.value === null || Number.isFinite(m.value), `${name} ${m.id}`).toBe(true); if (m.unit !== "count") expect(m.value, `${name}/${m.id} has a value with no records`).toBeNull(); }
      expect(JSON.stringify(d)).not.toMatch(/NaN|Infinity/);
      expect(d.period).toMatchObject({ from: "2027-03-01", to: "2027-03-10", timezone: "Asia/Karachi", days: 10 });
    }
    const a = await dash(owner, "automation");
    expect(metric(a, "auto.total").value).toBe(0); expect(metric(a, "auto.success_rate").value).toBeNull(); expect(metric(a, "auto.duration_median").value).toBeNull();
    expect((await dash(owner, "delivery")).tables.payments[0]).toMatchObject({ paidOnTime: 0, overdue: 0 });
    const ins = await get(owner, `/v1/analytics/insights?${P}`);
    expect(ins.status).toBe(200); expect(ins.body.insights).toEqual([]);
  });
});

describe("automation performance on the known dataset", () => {
  it("applies every formula", async () => {
    const w = await world(), d = await dash(w.owner, "automation");
    const v = (id: string) => metric(d, id).value;
    expect(v("auto.total")).toBe(10);
    expect(v("auto.successful")).toBe(4);               // e1 e2 e6 e10
    expect(v("auto.failed")).toBe(4);                   // e3 e4 e5 e7
    expect(v("auto.success_rate")).toBe(0.5);           // 4 / (4 + 4): the cancelled and the running one are not decided
    expect(v("auto.failure_rate")).toBe(0.5);
    expect(v("auto.retry_rate")).toBe(0.2);             // e6 and e7 had a job with more than one attempt: 2 / 10
    expect(v("auto.recovery_rate")).toBe(0.5);          // of those two, e6 completed
    expect(v("auto.manual_rate")).toBe(0.4);            // e5 e6 e7 e10: 4 / 10
    expect(v("auto.duration_avg")).toBe(3125);          // (2000+4000+1000+1000+1000+6000+2000+8000) / 8
    expect(v("auto.queue_wait")).toBe(625);             // seven jobs waited 500 ms and one 1500 ms: 5000 / 8
    expect(v("auto.approval_turnaround")).toBe(3 * H);  // (2 h + 4 h) / 2
    expect(metric(d, "proc.sla")).toBeUndefined();      // a business measure is not on the automation dashboard
    expect(metric(d, "auto.duration_median")).toMatchObject({ basis: "estimated" });
    expect(Math.abs(v("auto.duration_median") - 2000) / 2000).toBeLessThanOrEqual(0.19);   // exact median of the eight durations is 2000
  });
  it("gives the exact median on request, and says so", async () => {
    const w = await world(), d = await dash(w.owner, "automation", `${P}&exact=1`);
    expect(metric(d, "auto.duration_median")).toMatchObject({ value: 2000, basis: "exact" });
    expect(metric(d, "auto.queue_wait_median")).toMatchObject({ value: 500, basis: "exact" });
    expect((await get(w.owner, "/v1/analytics/dashboards/automation?from=2026-01-01&to=2027-03-10&exact=1")).status).toBe(400);   // exact is for short periods
  });
  it("filters by workflow", async () => {
    const w = await world(), d = await dash(w.owner, "automation", `${P}&workflowId=${w.wf.w2!.id}`);
    expect(metric(d, "auto.total").value).toBe(5);
    expect(metric(d, "auto.success_rate").value).toBeCloseTo(2 / 3, 10);   // e6 and e10 completed, e7 failed: 2 / (2 + 1)
  });
  it("lists the workflows, with the right per-workflow figures", async () => {
    const w = await world(), d = await dash(w.owner, "automation"), row = (n: string) => d.tables.workflows.find((x: any) => x.name === n);
    expect(row("Flow One")).toMatchObject({ total: 5, completed: 2, failed: 3, retried: 0, manual: 1 });
    expect(row("Flow Two")).toMatchObject({ total: 5, completed: 2, failed: 1, retried: 2, manual: 3 });
    expect(row("Flow One").successRate).toBeCloseTo(0.4, 10); expect(row("Flow Two").successRate).toBeCloseTo(2 / 3, 10);
  });
});

describe("time zones", () => {
  it("puts a record on the company's day, and moves it when the company's zone changes", async () => {
    const w = await world(), day = (d: any, x: string) => d.series.perDay.find((p: any) => p.day === x);
    let d = await dash(w.owner, "automation");
    expect(d.period.timezone).toBe("Asia/Karachi");
    expect(day(d, "2027-03-01").total).toBe(0); expect(day(d, "2027-03-02").total).toBe(10);        // e1 was created at 00:30 on 2 March in Karachi
    expect((await A.call("PUT", "/v1/analytics/timezone", { ...as(w.owner), body: { timezone: "UTC" } })).statusCode).toBe(200);
    d = await dash(w.owner, "automation");
    expect(d.period.timezone).toBe("UTC");
    expect(day(d, "2027-03-01").total).toBe(1); expect(day(d, "2027-03-02").total).toBe(9);         // the same record is on 1 March in UTC
    expect(metric(d, "auto.total").value).toBe(10);                                                   // the total does not depend on the zone
  });
  it("judges on-time delivery by the company's day", async () => {
    const w = await world();
    let d = await dash(w.owner, "delivery");
    // EX-D shipped 19:30 UTC on 4 March = 00:30 on 5 March in Karachi, a day after it was promised. A on time; B and D late; C has no promise.
    expect(metric(d, "proc.throughput").value).toBe(4);
    expect(metric(d, "proc.on_time_delivery")).toMatchObject({ n: 3, basis: "derived" }); expect(metric(d, "proc.on_time_delivery").value).toBeCloseTo(1 / 3, 10);
    await A.call("PUT", "/v1/analytics/timezone", { ...as(w.owner), body: { timezone: "UTC" } });
    d = await dash(w.owner, "delivery");
    expect(metric(d, "proc.on_time_delivery").value).toBeCloseTo(2 / 3, 10);                        // in UTC, D shipped on its promised day
  });
  it("ends the period at the company's today, and says so", async () => {
    const w = await world(), d = await dash(w.owner, "automation", "from=2027-03-01&to=2027-04-30");
    expect(d.period.to).toBe("2027-03-10"); expect(d.notes.join(" ")).toMatch(/shortened to 2027-03-10/);
    expect(d.freshness.includesToday).toBe(true);
  });
  it("counts today's day by the zone: 23:30 UTC on the 9th is already the 10th in Karachi", async () => {
    const w = await world(); svc.now = () => at("2027-03-09T23:30:00Z");
    const d = await dash(w.owner, "automation", "from=2027-03-09&to=2027-03-10");
    expect(d.period.to).toBe("2027-03-10"); expect(d.notes.join(" ")).not.toMatch(/shortened/);
  });
});

describe("production, vendors and delivery on the known dataset", () => {
  it("production: stage duration, cycle time, delay and bottleneck frequency", async () => {
    const w = await world(), d = await dash(w.owner, "production"), stage = (c: string) => d.tables.stages.find((s: any) => s.code === c);
    expect(metric(d, "proc.stage_duration").value).toBeCloseTo(52.5, 10);    // (4 x 24 h + 96 + 96 + 96 + 36) / 8
    expect(metric(d, "proc.cycle_time").value).toBeCloseTo(105, 10);         // lots took 120, 120, 120 and 60 hours
    expect(stage("cut")).toMatchObject({ completed: 4, judged: 4, delayed: 0, delayFrequency: 0, bottleneckLots: 0, bottleneckFrequency: 0 });
    expect(stage("stitch")).toMatchObject({ completed: 4, judged: 4, delayed: 3, delayFrequency: 0.75, bottleneckLots: 4, bottleneckFrequency: 1 });
    expect(stage("cut").meanHours).toBeCloseTo(24, 10); expect(stage("stitch").meanHours).toBeCloseTo(81, 10);   // (96 x 3 + 36) / 4
    expect(stage("stitch").name).toBe("Stitching");
    expect(d.tables.workInProgress.find((x: any) => x.code === "stitch")).toMatchObject({ inProgress: 1 });
    // lots finish when their last stage does: lot 1 on 6 March, lot 4 (01:00 on the 7th in Karachi) and lot 2 on the 7th, lot 3 on the 8th
    expect(d.series.lotsCompleted.map((x: any) => x.lots)).toEqual([0, 0, 0, 0, 0, 1, 2, 1, 0, 0]);
  });
  it("vendors: delay frequency, reject rate and what is overdue now", async () => {
    const w = await world(), d = await dash(w.owner, "vendors"), row = (n: string) => d.tables.vendors.find((v: any) => v.name === n);
    expect(row("Star Stitching")).toMatchObject({ stagesCompleted: 4, judged: 4, delayed: 3, delayFrequency: 0.75, piecesIn: 400, piecesRejected: 10, openOverdue: 1 });
    expect(row("Star Stitching").rejectRate).toBeCloseTo(0.025, 10);          // 10 of 400
    expect(row("Bright Cutting")).toMatchObject({ stagesCompleted: 4, delayed: 0, delayFrequency: 0, openOverdue: 0 });
    expect(metric(d, "proc.vendor_delay")).toMatchObject({ basis: "derived", n: 8 }); expect(metric(d, "proc.vendor_delay").value).toBeCloseTo(3 / 8, 10);
    expect(d.tables.overdueNow[0]).toMatchObject({ lotStageId: w.open.id, vendor: "Star Stitching", hoursOver: 73 });   // 121 h running against 48 h allowed
    const only = await dash(w.owner, "vendors", `${P}&vendorId=${w.bright.id}`);
    expect(only.tables.vendors.map((v: any) => v.name)).toEqual(["Bright Cutting"]);
  });
  it("delivery: throughput, on-time and milestone payments", async () => {
    const w = await world(), d = await dash(w.owner, "delivery");
    expect(metric(d, "proc.payment_timeliness")).toMatchObject({ n: 3, basis: "exact" }); expect(metric(d, "proc.payment_timeliness").value).toBeCloseTo(1 / 3, 10);
    expect(d.tables.payments[0]).toMatchObject({ paidOnTime: 1, paidLate: 1, overdue: 1, open: 0 });   // the invoice due on 20 March is outside the period
    expect(d.tables.payments[0].meanDaysLate).toBe(2);
    expect(d.tables.overdueInvoices).toEqual([expect.objectContaining({ invoiceId: w.invoiceIds[2], daysLate: 3, orderCode: "EX-A" })]);
    expect(d.tables.lateShipments.map((x: any) => [x.code, x.daysLate])).toEqual([["EX-B", 2], ["EX-D", 1]]);
    const perDay = (x: string) => d.series.perDay.find((p: any) => p.day === x);
    expect(perDay("2027-03-04").shipped).toBe(1); expect(perDay("2027-03-05").shipped).toBe(1); expect(perDay("2027-03-07").late).toBe(1);
  });
  it("buyer communication: report approval, send rate and failures", async () => {
    const w = await world(), d = await dash(w.owner, "buyer-communication");
    expect(d.tables.reports[0]).toMatchObject({ kind: "stage", created: 4, rejected: 1, approved: 2, meanApprovalMs: 2 * H });          // (1 h + 3 h) / 2
    expect(d.tables.channels[0]).toMatchObject({ channel: "email", created: 4, sent: 2, failed: 1, notYetSent: 1, meanSendMs: 90_000 });   // (60 s + 120 s) / 2
    expect(d.tables.channels[0].sentRate).toBeCloseTo(2 / 3, 10);
    expect(metric(d, "proc.buyer_approval_turnaround")).toMatchObject({ value: 6 * H, n: 1 });
    expect(d.tables.failedDeliveries).toEqual([expect.objectContaining({ channel: "email", error: "bounced" })]);
  });
  it("approvals: turnaround, expiry and deadlines that were met", async () => {
    const w = await world(), d = await dash(w.owner, "approvals");
    expect(metric(d, "auto.approval_turnaround").value).toBe(3 * H);
    expect(metric(d, "proc.buyer_approval_turnaround").value).toBe(6 * H);
    expect(metric(d, "proc.evidence_turnaround")).toMatchObject({ value: null, n: 0 });   // nothing creates evidence verification requests yet: empty, not zero
    // deadlines: e10 (met), e6 (missed), the buyer approval (met), the expired request (missed) -> 2 of 4
    expect(metric(d, "proc.sla")).toMatchObject({ value: 0.5, n: 4 });
    const src = (s: string) => d.tables.sources.find((x: any) => x.source === s);
    expect(src("Workflow approval steps")).toMatchObject({ created: 2, decided: 2, slaMet: 1, slaTotal: 2 });
    expect(src("Approval center: delivery_date_change")).toMatchObject({ created: 1, expired: 1, decided: 0, slaMet: 0, slaTotal: 1 });
    expect(src("Approval center: buyer_approval")).toMatchObject({ created: 1, decided: 1, slaMet: 1, slaTotal: 1 });
  });
  it("exceptions: what failed, why, and what is still open", async () => {
    const w = await world(), d = await dash(w.owner, "exceptions");
    expect(d.tables.failedByWorkflow.map((x: any) => [x.name, x.failed])).toEqual([["Flow One", 3], ["Flow Two", 1]]);
    expect(d.tables.topErrors.map((x: any) => [x.error, x.failed])).toEqual([["SMTP down", 3], ["boom", 1]]);
    expect(d.tables.deadLetters).toHaveLength(1); expect(d.tables.deadLetters[0]).toMatchObject({ executionId: w.E.e3!.id, reason: "still open" });
    expect(d.tables.counts[0]).toMatchObject({ expiredApprovalRequests: 1, unresolvedDeadLetters: 1 });
    expect(d.tables.overdueStages[0]).toMatchObject({ lotStageId: w.open.id, hoursOver: 73 });
    expect(d.tables.lateShipments).toHaveLength(2);
  });
});

describe("insights are findings with the records behind them", () => {
  it("raises exactly the findings the rules support, each linked to real records", async () => {
    const w = await world(), r = await get(w.owner, `/v1/analytics/insights?${P}`);
    expect(r.status).toBe(200); expect(r.body.rules).toMatchObject({ delayedStageMin: ANALYTICS_RULES.delayedStageMin });
    const by = (k: string) => (r.body.insights as any[]).filter((i) => i.kind === k);
    expect(r.body.insights.map((i: any) => i.kind).sort()).toEqual(["delayed_stage", "manual_intervention", "order_changes", "repeated_failure", "vendor_overdue"]);
    // stitching: three late finishes plus the open stage already past its time (the period reaches today) = 4 of 5 stages measured
    const stitch = by("delayed_stage")[0];
    expect(stitch).toMatchObject({ subject: { id: "stitch" }, count: 4, basis: "derived" }); expect(stitch.finding).toContain("4 of 5");
    expect(stitch.evidence.map((e: any) => e.id).sort()).toEqual([...w.lotStage.stitch.slice(0, 3), w.open.id].sort());
    expect(by("vendor_overdue")[0]).toMatchObject({ subject: { type: "vendor", id: w.star.id }, count: 4 });
    expect(by("repeated_failure")[0]).toMatchObject({ subject: { id: w.wf.w1!.id }, count: 3 }); expect(by("repeated_failure")[0].finding).toContain("3 with the same error");
    expect(by("repeated_failure")[0].evidence.map((e: any) => e.id).sort()).toEqual([w.E.e3!.id, w.E.e4!.id, w.E.e5!.id].sort());
    expect(by("manual_intervention")[0]).toMatchObject({ subject: { id: w.wf.w2!.id }, count: 3 });       // e6, e7, e10 of 5 runs
    expect(by("order_changes")[0]).toMatchObject({ subject: { id: w.oB.id }, count: 3 });
    for (const i of r.body.insights) {
      expect(i.rule, i.id).toBeTruthy(); expect(i.evidence.length, i.id).toBeGreaterThan(0); expect(i.evidence.length).toBeLessThanOrEqual(ANALYTICS_RULES.evidenceMax);
      expect(i.finding + " " + i.rule).not.toMatch(/\b(should|recommend|consider|must|we suggest)\b/i);
    }
    // every linked record exists and belongs to this company
    const ids = (t: string) => r.body.insights.flatMap((i: any) => i.evidence.filter((e: any) => e.type === t).map((e: any) => e.id));
    const exist = async (table: string, cast: string, list: string[]) => list.length ? (await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = '${w.org}' AND id = ANY($1::${cast}[])`, list))[0]!.n : 0;
    for (const [t, table, cast] of [["lot_stage", "lot_stages", "uuid"], ["execution", "workflow_executions", "uuid"], ["event", "outbox", "bigint"]] as const) { expect(ids(t).length, t).toBeGreaterThan(0); expect(await exist(table, cast, ids(t)), t).toBe(new Set(ids(t)).size); }
  });
  it("does not raise a finding below the threshold", async () => {
    const w = await world(), r = await get(w.owner, "/v1/analytics/insights?from=2027-03-01&to=2027-03-05");     // by 5 March only lot 1's stitch has finished (4 days) and no execution failed enough
    expect((r.body.insights as any[]).map((i) => i.kind)).not.toContain("delayed_stage");
    expect(w.org).toBeTruthy();
  });
  it("is cached for a few minutes and says so", async () => {
    const w = await world(), a = await get(w.owner, `/v1/analytics/insights?${P}`), b = await get(w.owner, `/v1/analytics/insights?${P}`);
    expect(a.body.cached).toBe(false); expect(b.body.cached).toBe(true); expect(b.body.computedAt).toBe(a.body.computedAt);
  });
});

describe("the background rollup", () => {
  it("is rebuilt, not accumulated: running it again changes nothing", async () => {
    const w = await world();
    const snap = async () => prisma.$queryRaw<{ metric: string; dim: string; day: string; n: string; sum: number }[]>`SELECT metric, dim, to_char(day, 'YYYY-MM-DD') AS day, n::text, sum FROM analytics_daily WHERE org_id = ${w.org}::uuid ORDER BY 1, 2, 3`;
    const first = await A.call("POST", "/v1/analytics/refresh", { ...as(w.owner), body: { days: 20 } });
    expect(first.statusCode, first.body).toBe(200); expect(first.json()).toMatchObject({ timezone: "Asia/Karachi", to: "2027-03-10" });
    const a = await snap(); expect(a.length).toBeGreaterThan(20);
    await A.call("POST", "/v1/analytics/refresh", { ...as(w.owner), body: { days: 20 } });
    expect(await snap()).toEqual(a);
    const s = await get(w.owner, "/v1/analytics/status");
    expect(s.body).toMatchObject({ timezone: "Asia/Karachi", coveredTo: "2027-03-10", stale: false }); expect(s.body.rows).toBe(a.length);
  });
  it("fills in a period it has not covered, when it is asked for", async () => {
    const w = await world();
    await A.call("POST", "/v1/analytics/refresh", { ...as(w.owner), body: { days: 3 } });
    let s = await get(w.owner, "/v1/analytics/status"); expect(s.body.coveredFrom).toBe("2027-03-08");
    const d = await dash(w.owner, "automation");             // wants 1 to 10 March
    expect(metric(d, "auto.total").value).toBe(10);
    s = await get(w.owner, "/v1/analytics/status"); expect(s.body.coveredFrom <= "2027-03-01").toBe(true);
  });
  it("labels a stale rollup, and the background job refreshes every company", async () => {
    const w = await world(); await dash(w.owner, "automation");
    svc.now = () => new Date(NOW.getTime() + 2 * H);
    const d = await dash(w.owner, "automation");
    expect(d.freshness.stale).toBe(true);
    expect(await svc.refreshAll({ days: 2 })).toMatchObject({ done: 1, failed: 0 });
    expect((await get(w.owner, "/v1/analytics/status")).body.stale).toBe(false);
  });
  it("keeps the rollup of one company out of another's", async () => {
    const w = await world(), other = await A.signup("Zed", `zed-${randomUUID().slice(0, 5)}@example.test`);
    await dash(w.owner, "automation");
    const d = await dash(other, "automation");
    expect(metric(d, "auto.total").value).toBe(0); expect(d.tables.workflows).toEqual([]);
    const rows = await prisma.$queryRaw<{ org: string; n: number }[]>`SELECT org_id::text AS org, count(*)::int AS n FROM analytics_daily GROUP BY 1`;
    const mine = rows.find((r) => r.org === w.org), theirs = rows.find((r) => r.org === other.orgId);
    expect(mine!.n).toBeGreaterThan(0);
    expect(theirs?.n ?? 0).toBe(0);                                                                                   // nothing of company A is counted for company B (B has no records)
  });
});

describe("tenant boundaries", () => {
  it("never shows one company's records, names or ids to another", async () => {
    const w = await world(), other = await A.signup("Zed", `zed-${randomUUID().slice(0, 5)}@example.test`);
    const strangerDb = tenantClient(prisma, other.orgId);
    const cust = await strangerDb.customer.create({ data: { name: "Other Buyer" } as never });
    await strangerDb.vendor.create({ data: { legalName: "Zed Works", displayName: "Zed Works", status: "active", capabilities: ["stitch"] } as never });
    for (const name of ["automation", "production", "vendors", "delivery", "buyer-communication", "approvals", "exceptions"]) {
      const text = JSON.stringify(await dash(other, name));
      for (const secret of ["Star Stitching", "Bright Cutting", "Flow One", "Flow Two", "EX-A", "EX-B", "EX-PROD", "SMTP down", w.E.e3!.id, w.open.id, w.star.id, w.org]) expect(text, `${name} leaks ${secret}`).not.toContain(secret);
    }
    const ins = await get(other, `/v1/analytics/insights?${P}`); expect(ins.body.insights).toEqual([]);
    // a filter naming another company's workflow or vendor finds nothing, not their data
    expect(metric(await dash(other, "automation", `${P}&workflowId=${w.wf.w1!.id}`), "auto.total").value).toBe(0);
    expect((await dash(other, "vendors", `${P}&vendorId=${w.star.id}`)).tables.vendors).toEqual([]);
    // the owner's own numbers did not change because the other company has data
    expect(metric(await dash(w.owner, "automation"), "auto.total").value).toBe(10);
    expect(cust.id).toBeTruthy();
  });
  it("takes the company from the caller's membership, not from the request", async () => {
    const w = await world(), other = await A.signup("Zed", `zed-${randomUUID().slice(0, 5)}@example.test`);
    const r = await A.call("GET", `/v1/analytics/dashboards/automation?${P}&orgId=${w.org}`, as(other));
    expect(r.statusCode).toBe(400);                                                                                  // a company id in the query is refused (strict schema)
    const r2 = await A.call("GET", `/v1/analytics/dashboards/automation?${P}`, { token: other.token, org: w.org });   // asking for the other company's header without membership
    expect([401, 403]).toContain(r2.statusCode);
    expect((await A.call("POST", "/v1/analytics/refresh", { token: other.token, org: w.org, body: {} })).statusCode).toBeGreaterThanOrEqual(401);
  });
  it("changing one company's time zone leaves the other's alone", async () => {
    const w = await world(), other = await A.signup("Zed", `zed-${randomUUID().slice(0, 5)}@example.test`);
    await A.call("PUT", "/v1/analytics/timezone", { ...as(other), body: { timezone: "America/New_York" } });
    expect((await dash(w.owner, "automation")).period.timezone).toBe("Asia/Karachi"); expect((await dash(other, "automation")).period.timezone).toBe("America/New_York");
  });
});

describe("a large result set", () => {
  it("counts thousands of records exactly, within a sensible time, and keeps lists and evidence bounded", async () => {
    const owner = await A.signup("Olive"), org = owner.orgId, db = tenantClient(prisma, org);
    const sql = <T = unknown>(s: TemplateStringsArray, ...v: unknown[]) => prisma.$queryRaw<T[]>(s, ...v);
    const [w] = await sql<{ id: string }>`INSERT INTO workflows (id, org_id, name, owner_id, updated_at) VALUES (gen_random_uuid(), ${org}::uuid, 'Bulk', ${owner.userId}::uuid, now()) RETURNING id::text`;
    const [v] = await sql<{ id: string }>`INSERT INTO workflow_versions (id, org_id, workflow_id, version_no) VALUES (gen_random_uuid(), ${org}::uuid, ${w!.id}::uuid, 1) RETURNING id::text`;
    // 6000 executions over 10 days: every 3rd fails (2000), the rest complete; duration cycles 1 to 5 seconds
    await sql`INSERT INTO workflow_executions (id, org_id, workflow_id, version_id, status, trigger_kind, idempotency_key, created_at, started_at, finished_at, error)
      SELECT gen_random_uuid(), ${org}::uuid, ${w!.id}::uuid, ${v!.id}::uuid, (CASE WHEN g % 3 = 0 THEN 'FAILED' ELSE 'COMPLETED' END)::"ExecutionStatus", 'MANUAL', 'k' || g,
        timestamptz '2027-03-01 00:00:00+00' + (g % 10) * interval '1 day' + (g % 86000) * interval '1 second', timestamptz '2027-03-01 00:00:01+00' + (g % 10) * interval '1 day' + (g % 86000) * interval '1 second',
        timestamptz '2027-03-01 00:00:01+00' + (g % 10) * interval '1 day' + (g % 86000) * interval '1 second' + ((g % 5) + 1) * interval '1 second', CASE WHEN g % 3 = 0 THEN 'same error' END
      FROM generate_series(1, 6000) g`;
    // 2000 finished lots (one stitch stage each, 96 h against 24 h allowed: all delayed)
    const customer = await db.customer.create({ data: { name: "Buyer" } as never });
    const order = await db.order.create({ data: { customerId: customer.id, code: "BULK", currency: "EUR", totalAmountMinor: 1n, status: "in_production" } as never });
    const line = await db.orderLine.create({ data: { orderId: order.id, description: "Bulk", quantity: 100, unitPriceMinor: 1n } as never });
    const st = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "stitch", nameEn: "Stitching", type: "process", plannedRatePerDay: 100 } as never });
    await sql`INSERT INTO lots (id, org_id, order_line_id, lot_no, quantity, qr_token, status) SELECT gen_random_uuid(), ${org}::uuid, ${line.id}::uuid, g, 100, 'qr-' || g || '-' || gen_random_uuid(), 'in_progress'::"LotStatus" FROM generate_series(1, 2000) g`;
    await sql`INSERT INTO lot_stages (id, org_id, lot_id, order_stage_id, status, qty_in, qty_done, started_at, completed_at)
      SELECT gen_random_uuid(), ${org}::uuid, l.id, ${st.id}::uuid, 'done'::"LotStageStatus", 100, 100, timestamptz '2027-03-02 08:00:00+00' + (l.lot_no % 5) * interval '1 day', timestamptz '2027-03-06 08:00:00+00' + (l.lot_no % 5) * interval '1 day' - interval '0 hours'
      FROM lots l WHERE l.org_id = ${org}::uuid`;
    const t0 = Date.now();
    const d = await dash(owner, "automation");                                                         // first request: builds the rollup
    const firstMs = Date.now() - t0;
    expect(metric(d, "auto.total").value).toBe(6000); expect(metric(d, "auto.failed").value).toBe(2000); expect(metric(d, "auto.successful").value).toBe(4000);
    expect(metric(d, "auto.failure_rate").value).toBeCloseTo(1 / 3, 10);
    expect(metric(d, "auto.duration_avg").value).toBeCloseTo(3000, 0);                                  // durations cycle 1..5 s evenly: mean 3 s
    const t1 = Date.now(); await dash(owner, "automation"); await dash(owner, "production"); await dash(owner, "vendors"); await dash(owner, "delivery"); await dash(owner, "approvals");
    const warmMs = Date.now() - t1;
    const prod = await dash(owner, "production"), stitch = prod.tables.stages.find((s: any) => s.code === "stitch");
    expect(stitch).toMatchObject({ completed: 2000, judged: 2000, delayed: 2000, delayFrequency: 1 });
    const ex = await dash(owner, "exceptions");
    expect(ex.tables.failedByWorkflow[0]).toMatchObject({ failed: 2000 }); expect(ex.tables.topErrors[0]).toMatchObject({ error: "same error", failed: 2000 });
    for (const k of ["failedByWorkflow", "topErrors", "failingSteps", "deadLetters", "overdueStages", "lateShipments", "failedDeliveries"]) expect(ex.tables[k].length, k).toBeLessThanOrEqual(20);
    const ins = await get(owner, `/v1/analytics/insights?${P}`);
    const fail = (ins.body.insights as any[]).find((i) => i.kind === "repeated_failure"), delayed = (ins.body.insights as any[]).find((i) => i.kind === "delayed_stage");
    expect(fail).toMatchObject({ count: 2000 }); expect(fail.evidence).toHaveLength(ANALYTICS_RULES.evidenceMax);        // the full count, but only 25 links
    expect(delayed).toMatchObject({ count: 2000 }); expect(delayed.evidence).toHaveLength(ANALYTICS_RULES.evidenceMax);
    console.log(`analytics large set: first request (builds the rollup) ${firstMs} ms, five warm dashboards ${warmMs} ms`);
    expect(firstMs).toBeLessThan(30_000); expect(warmMs).toBeLessThan(5_000);
    const rows = (await get(owner, "/v1/analytics/status")).body.rows as number;
    expect(rows).toBeLessThan(2000);                                                                                   // 8000 records became a few hundred rollup rows
  }, 120_000);
});
