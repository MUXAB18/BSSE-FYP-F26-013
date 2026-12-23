import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { Prisma, type PrismaClient } from "@exora/db";
import { analytics as an } from "@exora/domain";
import {
  ANALYTICS_DASHBOARDS, ANALYTICS_RULES, MAX_ANALYTICS_DAYS, isTimeZone, type AnalyticsDashboard, type DashboardResponse, type Freshness, type Insight, type IntelligenceQuery, type MetricValue,
} from "@exora/shared";
import { audit } from "./audit";
import { rollupSpecs, ROLLUP_METRICS } from "./analytics.rollup";
import { PRISMA } from "./tokens";

/**
 * Analytics and process intelligence (docs/ANALYTICS.md). Dashboards read a background rollup (analytics_daily, one row per company, day, measure and
 * split), so a dashboard request is a few indexed reads, not a scan of executions, stages and approvals. What depends on "now" (open stages, payments,
 * today's risk, exception lists) is counted live, with limits. Every query is bounded by org_id (and the connection's row-level security).
 */
type Tx = Prisma.TransactionClient;
interface RRow { day: string; metric: string; dim: string; n: number; sum: number; hist: an.Histogram | null }
interface Agg { n: number; sum: number; hist: an.Histogram }
const R = ANALYTICS_RULES;
const LIVE_LIMIT = 20;
const STALE_MS = 30 * 60_000;
const DEFAULT_REFRESH_DAYS = 45;
const INSIGHT_TTL_MS = 5 * 60_000;
const num = (x: unknown) => (x === null || x === undefined ? 0 : Number(x));

export interface Ctx { orgId: string; tz: string; from: string; to: string; today: string; days: number; start: Date; end: Date; clamped: boolean }

@Injectable()
export class AnalyticsService {
  /** Tests move time with this. */
  now: () => Date = () => new Date();
  private readonly insightCache = new Map<string, { at: number; value: Insight[] }>();
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>, timeout = 30_000) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout, maxWait: 10_000 });
  }

  // ================================================================================================================ time zone
  async timezone(orgId: string): Promise<string> {
    const o = await this.prisma.organisation.findUnique({ where: { id: orgId }, select: { timezone: true } });
    return o?.timezone ?? "Asia/Karachi";
  }
  /** Changing the zone moves every day boundary, so the rollup is cleared and rebuilt on the next request. */
  async setTimezone(orgId: string, userId: string, tz: string) {
    if (!isTimeZone(tz)) throw new BadRequestException("That is not a time zone name (for example Asia/Karachi)");
    await this.tx(orgId, async (tx) => {
      await tx.$executeRaw`UPDATE organisations SET timezone = ${tz} WHERE id = ${orgId}::uuid`;
      await tx.$executeRaw`DELETE FROM analytics_daily WHERE org_id = ${orgId}::uuid`;
      await tx.$executeRaw`DELETE FROM analytics_state WHERE org_id = ${orgId}::uuid`;
    });
    this.insightCache.clear();
    await audit(this.prisma, { orgId, actorUserId: userId, action: "analytics.timezone", entity: "organisation", entityId: orgId, meta: { timezone: tz } });
    return { timezone: tz };
  }

  // ================================================================================================================ rollup
  async status(orgId: string) {
    const [tz, st] = await Promise.all([this.timezone(orgId), this.prisma.analyticsState.findUnique({ where: { orgId } })]);
    return { timezone: tz, refreshedAt: st?.refreshedAt?.toISOString() ?? null, coveredFrom: st?.coveredFrom?.toISOString().slice(0, 10) ?? null, coveredTo: st?.coveredTo?.toISOString().slice(0, 10) ?? null,
      rows: st?.rowCount ?? 0, durationMs: st?.durationMs ?? 0, stale: !st?.refreshedAt || this.now().getTime() - st.refreshedAt.getTime() > STALE_MS, metrics: ROLLUP_METRICS().length };
  }

  /**
   * Rebuilds the rollup for the last `days` days (ending today in the company's time zone). Idempotent: the window is deleted and recounted, so a
   * second run gives the same rows. One refresh per company at a time (an advisory lock); a second caller is told to wait.
   */
  async refresh(orgId: string, o: { days?: number; from?: string } = {}) {
    const t0 = Date.now(), now = this.now(), tz = await this.timezone(orgId), today = an.localDay(now, tz);
    const from = o.from ?? an.addDays(today, -((o.days ?? DEFAULT_REFRESH_DAYS) - 1));
    if (an.daysBetween(from, today) + 1 > MAX_ANALYTICS_DAYS) throw new BadRequestException(`A refresh covers at most ${MAX_ANALYTICS_DAYS} days`);
    const { start, end } = an.periodWindow(from, today, tz), specs = rollupSpecs(orgId, tz, start, end);
    const rows = await this.tx(orgId, async (tx) => {
      const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`analytics:${orgId}`}, 0)) AS ok`;
      if (!lock?.ok) throw new ConflictException("A refresh is already running for this company");
      await tx.$executeRaw`DELETE FROM analytics_daily WHERE org_id = ${orgId}::uuid AND day >= ${from}::date AND day <= ${today}::date`;
      let total = 0;
      for (const s of specs) {
        total += await tx.$executeRaw(Prisma.sql`INSERT INTO analytics_daily (org_id, day, metric, dim, n, sum, hist)
          SELECT ${orgId}::uuid, r.day, ${s.metric}, COALESCE(r.dim, ''), r.n, r.sum, r.hist FROM (${s.rows}) r WHERE r.day >= ${from}::date AND r.day <= ${today}::date
          ON CONFLICT (org_id, day, metric, dim) DO UPDATE SET n = EXCLUDED.n, sum = EXCLUDED.sum, hist = EXCLUDED.hist, computed_at = now()`);
      }
      const st = await tx.analyticsState.findUnique({ where: { orgId } });
      const oldFrom = st?.coveredFrom?.toISOString().slice(0, 10), oldTo = st?.coveredTo?.toISOString().slice(0, 10);
      // The covered range grows only when the new window touches the old one; otherwise there would be a hole nobody rebuilt.
      const joins = !!st && st.timezone === tz && !!oldFrom && !!oldTo && an.addDays(from, 0) <= an.addDays(oldTo, 1) && oldFrom <= an.addDays(today, 1);
      const coveredFrom = joins && oldFrom! < from ? oldFrom! : from;
      const data = { refreshedAt: now, coveredFrom: new Date(`${coveredFrom}T00:00:00Z`), coveredTo: new Date(`${today}T00:00:00Z`), timezone: tz, durationMs: Date.now() - t0, rowCount: total };
      await tx.analyticsState.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
      return total;
    }, 300_000);
    this.insightCache.delete(orgId);
    return { timezone: tz, from, to: today, rows, durationMs: Date.now() - t0, metrics: specs.length };
  }

  /** The background refresh for every company: only the recent days, since older days do not change (except payments, which are counted live). */
  async refreshAll(o: { days?: number } = {}) {
    const orgs = await this.prisma.organisation.findMany({ select: { id: true } });
    let done = 0, skipped = 0, failed = 0;
    for (const { id } of orgs) {
      try { await this.refresh(id, { days: o.days ?? 3 }); done++; } catch (e) { if (e instanceof ConflictException) skipped++; else failed++; }
    }
    return { done, skipped, failed };
  }

  // ================================================================================================================ context
  private async context(orgId: string, q: IntelligenceQuery): Promise<{ ctx: Ctx; freshness: Freshness }> {
    const now = this.now(), tz = await this.timezone(orgId), today = an.localDay(now, tz);
    let to = q.to ?? today, clamped = false;
    if (to > today) { to = today; clamped = true; }
    const from = q.from ?? an.addDays(to, -29);
    if (from > to) throw new BadRequestException("from must not be after to");
    const days = an.daysBetween(from, to) + 1;
    if (days > MAX_ANALYTICS_DAYS) throw new BadRequestException(`The period can be at most ${MAX_ANALYTICS_DAYS} days`);
    const { start, end } = an.periodWindow(from, to, tz);
    // Fill in what the rollup does not yet cover. A first request does the work once; after that, the background refresh keeps it current.
    let st = await this.prisma.analyticsState.findUnique({ where: { orgId } });
    const cf = st?.coveredFrom?.toISOString().slice(0, 10), ct = st?.coveredTo?.toISOString().slice(0, 10);
    if (!st || st.timezone !== tz || !cf || !ct || from < cf || to > ct) {
      try { await this.refresh(orgId, { from: cf && st?.timezone === tz && from < cf ? from : an.addDays(today, -Math.max(an.daysBetween(from, today), DEFAULT_REFRESH_DAYS - 1)) }); } catch (e) { if (!(e instanceof ConflictException)) throw e; }
      st = await this.prisma.analyticsState.findUnique({ where: { orgId } });
    }
    const freshness: Freshness = { refreshedAt: st?.refreshedAt?.toISOString() ?? null, coveredFrom: st?.coveredFrom?.toISOString().slice(0, 10) ?? null, coveredTo: st?.coveredTo?.toISOString().slice(0, 10) ?? null,
      includesToday: to >= today, stale: !st?.refreshedAt || (to >= today && now.getTime() - st.refreshedAt.getTime() > STALE_MS) };
    return { ctx: { orgId, tz, from, to, today, days, start, end, clamped }, freshness };
  }

  private async rollup(orgId: string, c: Pick<Ctx, "from" | "to">, metrics: string[]): Promise<RRow[]> {
    return this.tx(orgId, (tx) => tx.$queryRaw<RRow[]>`SELECT to_char(day, 'YYYY-MM-DD') AS day, metric, dim, n::float8 AS n, sum, hist FROM analytics_daily
      WHERE org_id = ${orgId}::uuid AND day >= ${c.from}::date AND day <= ${c.to}::date AND metric IN (${Prisma.join(metrics)})`);
  }

  // ================================================================================================================ dashboards
  async dashboard(orgId: string, name: AnalyticsDashboard, q: IntelligenceQuery): Promise<DashboardResponse> {
    if (!(ANALYTICS_DASHBOARDS as readonly string[]).includes(name)) throw new BadRequestException(`Unknown dashboard "${name}"`);
    const { ctx, freshness } = await this.context(orgId, q);
    const out: DashboardResponse = { dashboard: name, period: { from: ctx.from, to: ctx.to, timezone: ctx.tz, days: ctx.days }, freshness, metrics: [], series: {}, tables: {}, notes: [] };
    if (ctx.clamped) out.notes.push(`The end date was after today in ${ctx.tz}, so it was shortened to ${ctx.to}.`);
    if (freshness.includesToday) out.notes.push(`Today is not finished: figures for ${ctx.today} are partial until the day ends. Rollup refreshed ${freshness.refreshedAt ?? "never"}.`);
    switch (name) {
      case "automation": await this.automation(ctx, q, out); break;
      case "production": await this.production(ctx, out); break;
      case "vendors": await this.vendors(ctx, q, out); break;
      case "delivery": await this.delivery(ctx, out); break;
      case "buyer-communication": await this.buyerComms(ctx, out); break;
      case "approvals": await this.approvals(ctx, out); break;
      case "exceptions": await this.exceptions(ctx, out); break;
    }
    return out;
  }

  // ---- folding helpers
  private agg(rows: RRow[], metric: string, ok: (dim: string) => boolean = () => true): Agg {
    const a: Agg = { n: 0, sum: 0, hist: {} }, hs: an.Histogram[] = [];
    for (const r of rows) if (r.metric === metric && ok(r.dim)) { a.n += num(r.n); a.sum += num(r.sum); if (r.hist) hs.push(r.hist); }
    a.hist = an.mergeHistograms(hs);
    return a;
  }
  private byDim(rows: RRow[], metric: string): Map<string, Agg> {
    const dims = new Set(rows.filter((r) => r.metric === metric).map((r) => r.dim)), m = new Map<string, Agg>();
    for (const d of dims) m.set(d, this.agg(rows, metric, (x) => x === d));
    return m;
  }
  private perDay(rows: RRow[], days: string[], metrics: Record<string, string>, ok: (m: string, d: string) => boolean = () => true) {
    const idx = new Map<string, Record<string, number>>(days.map((d) => [d, {}]));
    for (const r of rows) { const e = idx.get(r.day); const k = Object.entries(metrics).find(([, m]) => m === r.metric)?.[0]; if (e && k && ok(r.metric, r.dim)) e[k] = (e[k] ?? 0) + num(r.n); }
    return days.map((day) => ({ day, ...Object.fromEntries(Object.keys(metrics).map((k) => [k, idx.get(day)![k] ?? 0])) }));
  }
  private m(id: string, value: number | null, unit: MetricValue["unit"], basis: MetricValue["basis"], n: number): MetricValue { return { id, value, unit, basis, n }; }
  private hrs = (min: number | null) => (min === null ? null : min / 60);

  // ---- 1. automation performance
  private async automation(c: Ctx, q: IntelligenceQuery, out: DashboardResponse) {
    const rows = await this.rollup(c.orgId, c, ["exec.total", "exec.completed", "exec.failed", "exec.cancelled", "exec.inflight", "exec.retried", "exec.retried_done", "exec.retried_ok", "exec.manual", "exec.duration_ms", "job.queue_wait_ms", "appr.turnaround_ms", "appr.expired"]);
    const wf = q.workflowId, ex = (d: string) => !wf || d === wf, ap = (d: string) => d.startsWith("wf:") && (!wf || d === `wf:${wf}`);
    const g = (m: string) => this.agg(rows, m, ex).n, dur = this.agg(rows, "exec.duration_ms", ex), wait = this.agg(rows, "job.queue_wait_ms", ex), tr = this.agg(rows, "appr.turnaround_ms", ap);
    const counts: an.AutomationCounts = { ...an.emptyAutomationCounts(), total: g("exec.total"), completed: g("exec.completed"), failed: g("exec.failed"), cancelled: g("exec.cancelled"), inflight: g("exec.inflight"),
      retried: g("exec.retried"), retriedDone: g("exec.retried_done"), retriedOk: g("exec.retried_ok"), manual: g("exec.manual"), durN: dur.n, durSum: dur.sum, durHist: dur.hist, waitN: wait.n, waitSum: wait.sum, waitHist: wait.hist,
      apprN: tr.n, apprSum: tr.sum, apprHist: tr.hist, apprExpired: this.agg(rows, "appr.expired", ap).n };
    let exact: { duration?: number | null; wait?: number | null } | undefined;
    if (q.exact) {
      if (c.days > 93) throw new BadRequestException("exact=1 is limited to 93 days; use the rollup for longer periods");
      exact = await this.tx(c.orgId, async (tx) => {
        const w = wf ? Prisma.sql`AND e.workflow_id = ${wf}::uuid` : Prisma.empty;
        const [a] = await tx.$queryRaw<{ v: number | null }[]>`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM e.finished_at - e.started_at) * 1000)::float AS v FROM workflow_executions e
          WHERE e.org_id = ${c.orgId}::uuid AND NOT e.shadow AND e.created_at >= ${c.start} AND e.created_at < ${c.end} ${w} AND e.status::text IN ('COMPLETED','FAILED','TIMED_OUT') AND e.started_at IS NOT NULL AND e.finished_at >= e.started_at`;
        const [b] = await tx.$queryRaw<{ v: number | null }[]>`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY greatest(extract(epoch FROM j.started_at - j.available_at) * 1000, 0))::float AS v FROM automation_jobs j
          JOIN workflow_executions e ON e.org_id = j.org_id AND e.id = j.execution_id WHERE j.org_id = ${c.orgId}::uuid AND NOT e.shadow AND j.created_at >= ${c.start} AND j.created_at < ${c.end} ${w} AND j.started_at IS NOT NULL`;
        return { duration: a?.v ?? null, wait: b?.v ?? null };
      });
    }
    out.metrics = an.automationMetrics(counts, exact);
    out.series.perDay = this.perDay(rows, an.dayRange(c.from, c.to), { total: "exec.total", completed: "exec.completed", failed: "exec.failed" }, (_m, d) => ex(d));
    const names = new Map((await this.tx(c.orgId, (tx) => tx.$queryRaw<{ id: string; name: string }[]>`SELECT id::text, name FROM workflows WHERE org_id = ${c.orgId}::uuid`)).map((w) => [w.id, w.name]));
    const tot = this.byDim(rows, "exec.total");
    out.tables.workflows = [...tot.entries()].filter(([d]) => ex(d)).map(([d, t]) => {
      const f = (m: string) => this.agg(rows, m, (x) => x === d).n, done = f("exec.completed"), bad = f("exec.failed");
      return { workflowId: d, name: names.get(d) ?? "(deleted workflow)", total: t.n, completed: done, failed: bad, successRate: an.rate(done, done + bad), retried: f("exec.retried"), manual: f("exec.manual"), manualRate: an.rate(f("exec.manual"), t.n) };
    }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)).slice(0, 25);
    out.notes.push("Rehearsal (shadow) runs are not counted. These are the automation engine's own outcomes; see Delivery and Production for what happened to the business.",
      "Cancelled and still-running executions are in the total but not in the success or failure rate.", "Medians are estimated from a histogram unless the request asks for exact=1.");
  }

  // ---- 2. production intelligence
  private async production(c: Ctx, out: DashboardResponse) {
    const rows = await this.rollup(c.orgId, c, ["stage.duration_min", "scode.judged", "scode.delayed", "lot.completed", "lot.cycle_min", "bottleneck", "bottleneck.lots"]);
    const all = this.agg(rows, "stage.duration_min"), cyc = this.agg(rows, "lot.cycle_min");
    out.metrics = [this.m("proc.stage_duration", this.hrs(an.meanOf(all.sum, all.n)), "hours", "exact", all.n), this.m("proc.cycle_time", this.hrs(an.meanOf(cyc.sum, cyc.n)), "hours", "exact", cyc.n)];
    const names = new Map((await this.tx(c.orgId, (tx) => tx.$queryRaw<{ code: string; name: string }[]>`SELECT DISTINCT ON (code) code, name_en AS name FROM order_stages WHERE org_id = ${c.orgId}::uuid ORDER BY code, seq`)).map((s) => [s.code, s.name]));
    const dur = this.byDim(rows, "stage.duration_min"), judged = this.byDim(rows, "scode.judged"), late = this.byDim(rows, "scode.delayed"), bn = this.byDim(rows, "bottleneck"), lots = this.agg(rows, "bottleneck.lots").n;
    out.tables.stages = [...dur.entries()].map(([code, a]) => {
      const j = judged.get(code)?.n ?? 0, d = late.get(code)?.n ?? 0, b = bn.get(code)?.n ?? 0;
      return { code, name: names.get(code) ?? code, completed: a.n, meanHours: this.hrs(an.meanOf(a.sum, a.n)), medianHours: this.hrs(an.histogramQuantile(a.hist, 0.5)), p90Hours: this.hrs(an.histogramQuantile(a.hist, 0.9)),
        judged: j, delayed: d, delayFrequency: an.rate(d, j), bottleneckLots: b, bottleneckFrequency: an.rate(b, lots) };
    }).sort((x, y) => y.completed - x.completed || x.code.localeCompare(y.code));
    out.series.lotsCompleted = this.perDay(rows, an.dayRange(c.from, c.to), { lots: "lot.completed" });
    out.tables.workInProgress = await this.tx(c.orgId, (tx) => tx.$queryRaw<{ code: string; inProgress: number; waiting: number; pieces: number }[]>`
      SELECT os.code, count(*) FILTER (WHERE ls.status::text = 'in_progress')::int AS "inProgress", count(*) FILTER (WHERE ls.status::text = 'pending')::int AS waiting, coalesce(sum(ls.qty_in - ls.qty_done) FILTER (WHERE ls.status::text = 'in_progress'), 0)::int AS pieces
      FROM lot_stages ls JOIN order_stages os ON os.org_id = ls.org_id AND os.id = ls.order_stage_id JOIN lots l ON l.org_id = ls.org_id AND l.id = ls.lot_id
      WHERE ls.org_id = ${c.orgId}::uuid AND l.status::text = 'in_progress' AND ls.status::text IN ('in_progress', 'pending') GROUP BY os.code ORDER BY 2 DESC, 1 LIMIT 50`);
    out.notes.push("Durations are calendar hours between a stage's recorded start and completion, not working hours.",
      "Delayed means longer than quantity / planned rate per day plus 1 day; stages with no planned rate are not judged (this is derived from the plan, there is no per-stage due date).",
      "A bottleneck is the longest stage of a finished lot with at least two timed stages. It is a definition, not a measurement of queueing.", "Work in progress is as of now, not of the chosen period.");
  }

  // ---- 3. vendor performance
  private async vendors(c: Ctx, q: IntelligenceQuery, out: DashboardResponse) {
    const rows = await this.rollup(c.orgId, c, ["vendor.stages", "vendor.judged", "vendor.delayed", "vendor.qty"]);
    const ok = (d: string) => !q.vendorId || d === q.vendorId;
    const st = this.byDim(rows, "vendor.stages"), j = this.byDim(rows, "vendor.judged"), l = this.byDim(rows, "vendor.delayed"), qty = this.byDim(rows, "vendor.qty");
    const info = await this.tx(c.orgId, (tx) => tx.$queryRaw<{ id: string; name: string }[]>`SELECT id::text, display_name AS name FROM vendors WHERE org_id = ${c.orgId}::uuid`);
    const names = new Map(info.map((v) => [v.id, v.name]));
    const overdue = await this.overdueOpen(c);
    const open = new Map<string, number>(); for (const o of overdue) if (o.vendorId) open.set(o.vendorId, (open.get(o.vendorId) ?? 0) + 1);
    const ids = new Set([...st.keys(), ...open.keys()].filter(ok));
    out.tables.vendors = [...ids].map((id) => {
      const a = st.get(id) ?? { n: 0, sum: 0, hist: {} }, judged = j.get(id)?.n ?? 0, delayed = l.get(id)?.n ?? 0, q2 = qty.get(id);
      return { vendorId: id, name: names.get(id) ?? "(removed vendor)", stagesCompleted: a.n, meanHours: this.hrs(an.meanOf(a.sum, a.n)), medianHours: this.hrs(an.histogramQuantile(a.hist, 0.5)), judged, delayed, delayFrequency: an.rate(delayed, judged),
        piecesIn: q2?.n ?? 0, piecesRejected: q2?.sum ?? 0, rejectRate: an.rate(q2?.sum ?? 0, q2?.n ?? 0), openOverdue: open.get(id) ?? 0 };
    }).sort((x, y) => y.delayed + y.openOverdue - (x.delayed + x.openOverdue) || x.name.localeCompare(y.name));
    const J = this.agg(rows, "vendor.judged", ok), Dl = this.agg(rows, "vendor.delayed", ok);
    out.metrics = [this.m("proc.vendor_delay", an.rate(Dl.n, J.n), "rate", "derived", J.n)];
    out.tables.overdueNow = overdue.filter((o) => ok(o.vendorId ?? "")).slice(0, LIVE_LIMIT).map((o) => ({ ...o, vendor: o.vendorId ? names.get(o.vendorId) ?? null : null }));
    out.notes.push("Delay frequency is derived: a stage is delayed when it took longer than quantity / planned rate per day + 1 day. Stages with no planned rate are not judged.",
      "Reject rate = pieces rejected / pieces that entered the vendor's stages. 'Open overdue' is counted as of now.");
  }

  /** Open stages already past their expected time, as of now. */
  private async overdueOpen(c: Ctx, limit = 200) {
    const now = this.now();
    return this.tx(c.orgId, (tx) => tx.$queryRaw<{ lotStageId: string; code: string; vendorId: string | null; orderCode: string | null; hoursOver: number }[]>`
      SELECT ls.id::text AS "lotStageId", os.code, ls.vendor_id::text AS "vendorId", o.code AS "orderCode",
        round((extract(epoch FROM ${now}::timestamptz - ls.started_at) / 3600.0 - (ls.qty_in / os.planned_rate_per_day + ${R.delayGraceDays}) * 24)::numeric, 1)::float AS "hoursOver"
      FROM lot_stages ls JOIN order_stages os ON os.org_id = ls.org_id AND os.id = ls.order_stage_id JOIN lots l ON l.org_id = ls.org_id AND l.id = ls.lot_id
      LEFT JOIN order_lines ol ON ol.org_id = l.org_id AND ol.id = l.order_line_id LEFT JOIN orders o ON o.org_id = ol.org_id AND o.id = ol.order_id
      WHERE ls.org_id = ${c.orgId}::uuid AND ls.status::text = 'in_progress' AND ls.started_at IS NOT NULL AND os.planned_rate_per_day > 0 AND ls.qty_in > 0
        AND extract(epoch FROM ${now}::timestamptz - ls.started_at) / 86400.0 > ls.qty_in / os.planned_rate_per_day + ${R.delayGraceDays}
      ORDER BY "hoursOver" DESC LIMIT ${limit}`);
  }

  // ---- 4. delivery performance
  private async delivery(c: Ctx, out: DashboardResponse) {
    const rows = await this.rollup(c.orgId, c, ["order.shipped", "order.on_time", "order.late", "order.unpromised", "order.created"]);
    const g = (m: string) => this.agg(rows, m).n, onT = g("order.on_time"), late = g("order.late");
    out.metrics = [this.m("proc.throughput", g("order.shipped"), "count", "exact", g("order.shipped")), this.m("proc.on_time_delivery", an.rate(onT, onT + late), "rate", "derived", onT + late)];
    out.series.perDay = this.perDay(rows, an.dayRange(c.from, c.to), { created: "order.created", shipped: "order.shipped", onTime: "order.on_time", late: "order.late" });
    // Milestone payments: counted live by due date, because a payment may arrive long after the day it was due.
    const inv = await this.tx(c.orgId, (tx) => tx.$queryRaw<{ id: string; amount: string; due: string; code: string; receipts: { day: string; amount: string; voided: boolean }[] }[]>`
      SELECT i.id::text, i.amount_minor::text AS amount, to_char(i.due_date, 'YYYY-MM-DD') AS due, o.code,
        coalesce(json_agg(json_build_object('day', to_char(r.received_at, 'YYYY-MM-DD'), 'amount', r.amount_minor::text, 'voided', r.voided_at IS NOT NULL)) FILTER (WHERE r.id IS NOT NULL), '[]'::json) AS receipts
      FROM invoices i JOIN orders o ON o.org_id = i.org_id AND o.id = i.order_id LEFT JOIN invoice_receipts r ON r.org_id = i.org_id AND r.invoice_id = i.id
      WHERE i.org_id = ${c.orgId}::uuid AND i.due_date >= ${c.from}::date AND i.due_date <= ${c.to}::date GROUP BY i.id, o.code LIMIT 5001`);
    const capped = inv.length > 5000, states = inv.slice(0, 5000).map((i) => ({ i, s: an.paymentState({ amountMinor: BigInt(i.amount), dueDate: i.due }, i.receipts.map((r) => ({ day: r.day, amountMinor: BigInt(r.amount), voided: r.voided })), c.today) }));
    const cnt = (k: an.PaymentState) => states.filter((x) => x.s.state === k).length, judged = cnt("paid_on_time") + cnt("paid_late") + cnt("overdue");
    out.metrics.push(this.m("proc.payment_timeliness", an.rate(cnt("paid_on_time"), judged), "rate", "exact", judged));
    out.tables.payments = [{ paidOnTime: cnt("paid_on_time"), paidLate: cnt("paid_late"), overdue: cnt("overdue"), open: cnt("open"), noDueDate: cnt("no_due_date"),
      meanDaysLate: an.mean(states.filter((x) => x.s.state === "paid_late").map((x) => x.s.daysLate)) }];
    out.tables.overdueInvoices = states.filter((x) => x.s.state === "overdue").sort((a, b) => b.s.daysLate - a.s.daysLate).slice(0, LIVE_LIMIT).map((x) => ({ invoiceId: x.i.id, orderCode: x.i.code, dueDate: x.i.due, daysLate: x.s.daysLate }));
    if (capped) out.notes.push("More than 5000 invoices fall due in this period; the payment figures use the first 5000. Choose a shorter period.");
    // Where open orders stand now, from the latest stored delivery prediction of each (docs/DELIVERY_PROMISE_ENGINE.md).
    const risk = await this.tx(c.orgId, (tx) => tx.$queryRaw<{ orderId: string; code: string; risk: string | null; expected: string | null; promised: string | null }[]>`
      SELECT * FROM (SELECT DISTINCT ON (p.order_id) p.order_id::text AS "orderId", o.code, p.risk, to_char(p.expected_date, 'YYYY-MM-DD') AS expected, to_char(p.promised_ship_date, 'YYYY-MM-DD') AS promised
        FROM delivery_predictions p JOIN orders o ON o.org_id = p.org_id AND o.id = p.order_id
        WHERE p.org_id = ${c.orgId}::uuid AND p.status = 'ok' AND o.status::text IN ('confirmed', 'in_production', 'ready_to_ship') ORDER BY p.order_id, p.created_at DESC) l LIMIT 1000`);
    out.tables.riskNow = ["on_track", "at_risk", "late", "no_commitment"].map((k) => ({ risk: k, orders: risk.filter((r) => r.risk === k).length }));
    out.tables.atRiskOrders = risk.filter((r) => r.risk === "late" || r.risk === "at_risk").slice(0, LIVE_LIMIT);
    out.tables.lateShipments = await this.lateShipments(c, LIVE_LIMIT);
    out.notes.push("Throughput counts orders that moved to shipped (from the order.shipped events) on that day in the company's time zone.", "On-time compares the shipping day with the order's current promised date; the date may have been changed after shipping, so this is derived.",
      "Orders shipped without a promised date are not in the on-time figure.", "Payment timeliness is counted live by invoice due date. Open invoices not yet due are not in it.", "The risk table is the latest stored prediction per open order as of now; it is not part of the chosen period.");
  }
  private async lateShipments(c: Ctx, limit: number) {
    return this.tx(c.orgId, (tx) => tx.$queryRaw<{ orderId: string; code: string; promised: string; shipped: string; daysLate: number }[]>`
      SELECT o.id::text AS "orderId", o.code, to_char(o.promised_ship_date, 'YYYY-MM-DD') AS promised, to_char((x.created_at AT TIME ZONE ${c.tz})::date, 'YYYY-MM-DD') AS shipped,
        ((x.created_at AT TIME ZONE ${c.tz})::date - o.promised_ship_date)::int AS "daysLate"
      FROM outbox x JOIN orders o ON o.org_id = x.org_id AND o.id = x.aggregate_id::uuid
      WHERE x.org_id = ${c.orgId}::uuid AND x.topic = 'order.shipped' AND x.created_at >= ${c.start} AND x.created_at < ${c.end} AND o.promised_ship_date IS NOT NULL AND (x.created_at AT TIME ZONE ${c.tz})::date > o.promised_ship_date
      ORDER BY "daysLate" DESC, o.code LIMIT ${limit}`);
  }

  // ---- 5. buyer communication
  private async buyerComms(c: Ctx, out: DashboardResponse) {
    const rows = await this.rollup(c.orgId, c, ["report.created", "report.rejected", "report.approval_ms", "deliv.created", "deliv.sent", "deliv.failed", "deliv.latency_ms", "appr.turnaround_ms"]);
    const ba = this.agg(rows, "appr.turnaround_ms", (d) => d === "req:buyer_approval");
    out.metrics = [this.m("proc.buyer_approval_turnaround", an.meanOf(ba.sum, ba.n), "ms", "exact", ba.n)];
    const rc = this.byDim(rows, "report.created"), rr = this.byDim(rows, "report.rejected"), ra = this.byDim(rows, "report.approval_ms");
    out.tables.reports = [...rc.entries()].map(([kind, a]) => { const t = ra.get(kind); return { kind, created: a.n, rejected: rr.get(kind)?.n ?? 0, approved: t?.n ?? 0, meanApprovalMs: an.meanOf(t?.sum ?? 0, t?.n ?? 0), medianApprovalMsEstimated: an.histogramQuantile(t?.hist ?? {}, 0.5) }; });
    const dc = this.byDim(rows, "deliv.created"), ds = this.byDim(rows, "deliv.sent"), df = this.byDim(rows, "deliv.failed"), dl = this.byDim(rows, "deliv.latency_ms");
    out.tables.channels = [...dc.entries()].map(([channel, a]) => { const s = ds.get(channel)?.n ?? 0, f = df.get(channel)?.n ?? 0, t = dl.get(channel);
      return { channel, created: a.n, sent: s, failed: f, notYetSent: Math.max(0, a.n - s - f), sentRate: an.rate(s, s + f), meanSendMs: an.meanOf(t?.sum ?? 0, t?.n ?? 0), medianSendMsEstimated: an.histogramQuantile(t?.hist ?? {}, 0.5) }; }).sort((x, y) => y.created - x.created);
    out.series.perDay = this.perDay(rows, an.dayRange(c.from, c.to), { created: "deliv.created", sent: "deliv.sent", failed: "deliv.failed" });
    out.tables.failedDeliveries = await this.tx(c.orgId, (tx) => tx.$queryRaw<{ deliveryId: string; reportId: string; channel: string; error: string | null; at: string }[]>`
      SELECT d.id::text AS "deliveryId", d.report_id::text AS "reportId", d.channel::text AS channel, left(d.error, 160) AS error, to_char(d.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at FROM report_deliveries d
      WHERE d.org_id = ${c.orgId}::uuid AND d.status::text = 'failed' AND d.created_at >= ${c.start} AND d.created_at < ${c.end} ORDER BY d.created_at DESC LIMIT ${LIVE_LIMIT}`);
    out.notes.push("Counts what the company sent to buyers through reports. Sent rate = sent / (sent + failed); deliveries still queued are shown separately.", "Send time is created to sent, and includes the wait for a worker.",
      "Email sent through the email module (not through reports) is not counted here.");
  }

  // ---- 6. approval performance
  private async approvals(c: Ctx, out: DashboardResponse) {
    const rows = await this.rollup(c.orgId, c, ["appr.created", "appr.expired", "appr.turnaround_ms", "appr.sla_total", "appr.sla_met"]);
    const auto = (d: string) => d.startsWith("wf:"), req = (d: string) => d.startsWith("req:");
    const ta = this.agg(rows, "appr.turnaround_ms", auto), te = this.agg(rows, "appr.turnaround_ms", (d) => d === "req:evidence_verification"), tb = this.agg(rows, "appr.turnaround_ms", (d) => d === "req:buyer_approval"), sla = this.agg(rows, "appr.sla_total"), met = this.agg(rows, "appr.sla_met");
    out.metrics = [this.m("auto.approval_turnaround", an.meanOf(ta.sum, ta.n), "ms", "exact", ta.n), this.m("proc.evidence_turnaround", an.meanOf(te.sum, te.n), "ms", "exact", te.n),
      this.m("proc.buyer_approval_turnaround", an.meanOf(tb.sum, tb.n), "ms", "exact", tb.n), an.slaMetric(met.n, sla.n)];
    const kinds = new Set(rows.filter((r) => req(r.dim)).map((r) => r.dim)), line = (label: string, ok: (d: string) => boolean) => {
      const t = this.agg(rows, "appr.turnaround_ms", ok), created = this.agg(rows, "appr.created", ok).n, s = this.agg(rows, "appr.sla_total", ok).n, m = this.agg(rows, "appr.sla_met", ok).n;
      return { source: label, created, decided: t.n, expired: this.agg(rows, "appr.expired", ok).n, meanTurnaroundMs: an.meanOf(t.sum, t.n), medianTurnaroundMsEstimated: an.histogramQuantile(t.hist, 0.5), slaMet: m, slaTotal: s, slaCompliance: an.rate(m, s) };
    };
    out.tables.sources = [line("Workflow approval steps", auto), ...[...kinds].sort().map((k) => line(`Approval center: ${k.slice(4)}`, (d) => d === k))];
    out.series.perDay = this.perDay(rows, an.dayRange(c.from, c.to), { created: "appr.created", expired: "appr.expired" });
    out.notes.push("Turnaround = decided - created, over requests that were approved or rejected. Expired and cancelled requests are counted separately and are not averaged.",
      "SLA compliance counts only requests that have a recorded deadline (a workflow approval's due time, or an approval-center request's expiry); none is assumed.",
      "Approval steps designed into a workflow are counted as manual intervention in the Automation dashboard, but their turnaround is a people measure and sits here.",
      "Evidence verification has no figure until something creates verification requests; photos are recorded on progress events but nothing asks for their verification yet.");
  }

  // ---- 7. exception analysis (live, bounded)
  private async exceptions(c: Ctx, out: DashboardResponse) {
    const ex = Prisma.sql`e.org_id = ${c.orgId}::uuid AND NOT e.shadow AND e.created_at >= ${c.start} AND e.created_at < ${c.end} AND e.status::text IN ('FAILED', 'TIMED_OUT')`;
    await this.tx(c.orgId, async (tx) => {
      out.tables.failedByWorkflow = await tx.$queryRaw<Record<string, unknown>[]>`SELECT e.workflow_id::text AS "workflowId", w.name, count(*)::int AS failed, to_char(max(e.created_at), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "lastAt", (array_agg(e.id::text ORDER BY e.created_at DESC))[1] AS "latestExecutionId"
        FROM workflow_executions e JOIN workflows w ON w.org_id = e.org_id AND w.id = e.workflow_id WHERE ${ex} GROUP BY 1, 2 ORDER BY failed DESC, w.name LIMIT ${LIVE_LIMIT}`;
      out.tables.topErrors = await tx.$queryRaw<Record<string, unknown>[]>`SELECT left(e.error, 200) AS error, count(*)::int AS failed, (array_agg(e.id::text ORDER BY e.created_at DESC))[1] AS "latestExecutionId" FROM workflow_executions e WHERE ${ex} AND e.error IS NOT NULL GROUP BY 1 ORDER BY failed DESC, 1 LIMIT 10`;
      out.tables.failingSteps = await tx.$queryRaw<Record<string, unknown>[]>`SELECT n.node_type AS "nodeType", coalesce(n.error_kind, 'unknown') AS "errorKind", count(*)::int AS failed FROM node_executions n JOIN workflow_executions e ON e.org_id = n.org_id AND e.id = n.execution_id
        WHERE e.org_id = ${c.orgId}::uuid AND NOT e.shadow AND e.created_at >= ${c.start} AND e.created_at < ${c.end} AND n.status::text = 'FAILED' GROUP BY 1, 2 ORDER BY failed DESC, 1 LIMIT 10`;
      out.tables.deadLetters = await tx.$queryRaw<Record<string, unknown>[]>`SELECT d.id::text AS "deadLetterId", d.execution_id::text AS "executionId", left(d.reason, 160) AS reason, to_char(d.died_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "diedAt"
        FROM dead_letter_jobs d WHERE d.org_id = ${c.orgId}::uuid AND d.resolved_at IS NULL ORDER BY d.died_at DESC LIMIT ${LIVE_LIMIT}`;
      const [n] = await tx.$queryRaw<{ expiredAuto: number; expiredReq: number; unresolved: number }[]>`SELECT
        (SELECT count(*)::int FROM automation_approvals a WHERE a.org_id = ${c.orgId}::uuid AND a.status::text = 'EXPIRED' AND a.created_at >= ${c.start} AND a.created_at < ${c.end}) AS "expiredAuto",
        (SELECT count(*)::int FROM approval_requests r WHERE r.org_id = ${c.orgId}::uuid AND r.status::text = 'expired' AND r.created_at >= ${c.start} AND r.created_at < ${c.end}) AS "expiredReq",
        (SELECT count(*)::int FROM dead_letter_jobs d WHERE d.org_id = ${c.orgId}::uuid AND d.resolved_at IS NULL) AS unresolved`;
      out.tables.counts = [{ expiredWorkflowApprovals: n!.expiredAuto, expiredApprovalRequests: n!.expiredReq, unresolvedDeadLetters: n!.unresolved }];
    });
    const overdue = await this.overdueOpen(c, LIVE_LIMIT);
    out.tables.overdueStages = overdue;
    out.tables.lateShipments = await this.lateShipments(c, LIVE_LIMIT);
    out.tables.failedDeliveries = await this.tx(c.orgId, (tx) => tx.$queryRaw<Record<string, unknown>[]>`SELECT d.id::text AS "deliveryId", d.report_id::text AS "reportId", d.channel::text AS channel, left(d.error, 160) AS error FROM report_deliveries d
      WHERE d.org_id = ${c.orgId}::uuid AND d.status::text = 'failed' AND d.created_at >= ${c.start} AND d.created_at < ${c.end} ORDER BY d.created_at DESC LIMIT ${LIVE_LIMIT}`);
    out.notes.push(`Each list shows at most ${LIVE_LIMIT} records, newest or worst first; every row carries the id of its record. Unresolved dead letters and overdue stages are as of now.`);
  }

  // ================================================================================================================ insights
  /**
   * Findings that a rule flags, each with the ids of the records behind it. The rules and thresholds are in ANALYTICS_RULES and are returned with
   * each insight. A finding states what the records show; there are no recommendations. Counted live from bounded, indexed queries and cached for a few minutes.
   */
  async insights(orgId: string, q: IntelligenceQuery): Promise<{ period: Ctx["from"] extends string ? { from: string; to: string; timezone: string } : never; computedAt: string; cached: boolean; rules: typeof ANALYTICS_RULES; insights: Insight[] }> {
    const { ctx } = await this.context(orgId, q), key = `${orgId}|${ctx.from}|${ctx.to}`, hit = this.insightCache.get(key), t = this.now().getTime();
    const period = { from: ctx.from, to: ctx.to, timezone: ctx.tz };
    if (hit && t - hit.at < INSIGHT_TTL_MS) return { period, computedAt: new Date(hit.at).toISOString(), cached: true, rules: R, insights: hit.value };
    const p = { from: ctx.from, to: ctx.to }, value = [...await this.stageInsights(ctx, p), ...await this.executionInsights(ctx, p), ...await this.orderChangeInsights(ctx, p)];
    this.insightCache.set(key, { at: t, value });
    return { period, computedAt: new Date(t).toISOString(), cached: false, rules: R, insights: value };
  }

  /** Stages that can be judged: finished in the period, plus open ones already past expected (only when the period reaches today). */
  private judgedStages(c: Ctx): Prisma.Sql {
    const now = this.now(), late = Prisma.sql`extract(epoch FROM ls.completed_at - ls.started_at) / 86400.0 > ls.qty_in / os.planned_rate_per_day + ${R.delayGraceDays}`;
    const openPart = c.to >= c.today ? Prisma.sql`UNION ALL SELECT ls.id, os.code, os.name_en AS name, ls.vendor_id, TRUE AS delayed, ls.started_at AS at
      FROM lot_stages ls JOIN order_stages os ON os.org_id = ls.org_id AND os.id = ls.order_stage_id
      WHERE ls.org_id = ${c.orgId}::uuid AND ls.status::text = 'in_progress' AND ls.started_at IS NOT NULL AND os.planned_rate_per_day > 0 AND ls.qty_in > 0
        AND extract(epoch FROM ${now}::timestamptz - ls.started_at) / 86400.0 > ls.qty_in / os.planned_rate_per_day + ${R.delayGraceDays}` : Prisma.empty;
    return Prisma.sql`SELECT ls.id, os.code, os.name_en AS name, ls.vendor_id, (${late}) AS delayed, ls.completed_at AS at
      FROM lot_stages ls JOIN order_stages os ON os.org_id = ls.org_id AND os.id = ls.order_stage_id
      WHERE ls.org_id = ${c.orgId}::uuid AND ls.status::text = 'done' AND ls.started_at IS NOT NULL AND ls.completed_at >= ls.started_at AND ls.completed_at >= ${c.start} AND ls.completed_at < ${c.end}
        AND os.planned_rate_per_day > 0 AND ls.qty_in > 0 ${openPart}`;
  }
  private async stageInsights(c: Ctx, p: { from: string; to: string }): Promise<Insight[]> {
    const j = this.judgedStages(c);
    const [byCode, byVendor] = await this.tx(c.orgId, async (tx) => Promise.all([
      tx.$queryRaw<{ code: string; name: string; measurable: number; delayed: number; ids: string[] | null }[]>`SELECT j.code, max(j.name) AS name, count(*)::int AS measurable, count(*) FILTER (WHERE j.delayed)::int AS delayed,
        (array_agg(j.id::text ORDER BY j.at DESC) FILTER (WHERE j.delayed))[1:${R.evidenceMax}] AS ids FROM (${j}) j GROUP BY j.code HAVING count(*) FILTER (WHERE j.delayed) > 0`,
      tx.$queryRaw<{ vendorId: string; name: string; measurable: number; delayed: number; ids: string[] | null }[]>`SELECT j.vendor_id::text AS "vendorId", max(v.display_name) AS name, count(*)::int AS measurable, count(*) FILTER (WHERE j.delayed)::int AS delayed,
        (array_agg(j.id::text ORDER BY j.at DESC) FILTER (WHERE j.delayed))[1:${R.evidenceMax}] AS ids FROM (${j}) j JOIN vendors v ON v.org_id = ${c.orgId}::uuid AND v.id = j.vendor_id WHERE j.vendor_id IS NOT NULL
        GROUP BY j.vendor_id HAVING count(*) FILTER (WHERE j.delayed) > 0`]));
    return [...an.delayedStageInsights(byCode.map((r) => ({ code: r.code, name: r.name, measurable: r.measurable, delayed: r.delayed, lotStageIds: r.ids ?? [] })), p),
      ...an.vendorOverdueInsights(byVendor.map((r) => ({ vendorId: r.vendorId, name: r.name, measurable: r.measurable, delayed: r.delayed, lotStageIds: r.ids ?? [] })), p)];
  }
  private async executionInsights(c: Ctx, p: { from: string; to: string }): Promise<Insight[]> {
    const base = Prisma.sql`FROM workflow_executions e JOIN workflows w ON w.org_id = e.org_id AND w.id = e.workflow_id WHERE e.org_id = ${c.orgId}::uuid AND NOT e.shadow AND e.created_at >= ${c.start} AND e.created_at < ${c.end}`;
    const manual = Prisma.sql`(EXISTS (SELECT 1 FROM automation_approvals a WHERE a.org_id = e.org_id AND a.execution_id = e.id) OR EXISTS (SELECT 1 FROM dead_letter_jobs d WHERE d.org_id = e.org_id AND d.execution_id = e.id AND d.resolved_at IS NOT NULL))`;
    return this.tx(c.orgId, async (tx) => {
      const fails = await tx.$queryRaw<{ workflowId: string; name: string; failed: number; total: number; ids: string[] | null }[]>`SELECT e.workflow_id::text AS "workflowId", w.name, count(*) FILTER (WHERE e.status::text IN ('FAILED', 'TIMED_OUT'))::int AS failed, count(*)::int AS total,
        (array_agg(e.id::text ORDER BY e.created_at DESC) FILTER (WHERE e.status::text IN ('FAILED', 'TIMED_OUT')))[1:${R.evidenceMax}] AS ids ${base} GROUP BY 1, 2 HAVING count(*) FILTER (WHERE e.status::text IN ('FAILED', 'TIMED_OUT')) >= ${R.repeatedFailureMin}`;
      const errs = fails.length ? await tx.$queryRaw<{ workflowId: string; err: string; c: number }[]>`SELECT e.workflow_id::text AS "workflowId", left(e.error, 200) AS err, count(*)::int AS c ${base} AND e.status::text IN ('FAILED', 'TIMED_OUT') AND e.error IS NOT NULL
        AND e.workflow_id IN (${Prisma.join(fails.map((f) => Prisma.sql`${f.workflowId}::uuid`))}) GROUP BY 1, 2 ORDER BY c DESC` : [];
      const top = new Map<string, { err: string; c: number }>(); for (const e of errs) if (!top.has(e.workflowId)) top.set(e.workflowId, { err: e.err, c: e.c });
      const man = await tx.$queryRaw<{ workflowId: string; name: string; total: number; manual: number; ids: string[] | null }[]>`SELECT e.workflow_id::text AS "workflowId", w.name, count(*)::int AS total, count(*) FILTER (WHERE ${manual})::int AS manual,
        (array_agg(e.id::text ORDER BY e.created_at DESC) FILTER (WHERE ${manual}))[1:${R.evidenceMax}] AS ids ${base} GROUP BY 1, 2 HAVING count(*) >= ${R.manualWorkflowMinRuns}`;
      return [...an.repeatedFailureInsights(fails.map((f) => ({ workflowId: f.workflowId, name: f.name, failed: f.failed, total: f.total, topError: top.get(f.workflowId)?.err ?? null, topErrorCount: top.get(f.workflowId)?.c ?? 0, executionIds: f.ids ?? [] })), p),
        ...an.manualInterventionInsights(man.map((m) => ({ workflowId: m.workflowId, name: m.name, total: m.total, manual: m.manual, executionIds: m.ids ?? [] })), p)];
    });
  }
  private async orderChangeInsights(c: Ctx, p: { from: string; to: string }): Promise<Insight[]> {
    // An edit is a change to dates, amount, currency or PO number (the order.updated events list what changed); a plain status move is the order's life cycle, not a change.
    const rows = await this.tx(c.orgId, (tx) => tx.$queryRaw<{ orderId: string; code: string; changes: number; ids: string[] | null }[]>`SELECT o.id::text AS "orderId", o.code, count(*)::int AS changes, (array_agg(x.id::text ORDER BY x.created_at DESC))[1:${R.evidenceMax}] AS ids
      FROM outbox x JOIN orders o ON o.org_id = x.org_id AND o.id = (x.payload->>'orderId')::uuid
      WHERE x.org_id = ${c.orgId}::uuid AND x.created_at >= ${c.start} AND x.created_at < ${c.end}
        AND ((x.topic = 'order.updated' AND (x.payload->'changed') - 'status' <> '[]'::jsonb) OR x.topic = 'order.quantity_changed')
      GROUP BY o.id, o.code HAVING count(*) >= ${R.orderChangesMin}`);
    return an.orderChangeInsights(rows.map((r) => ({ orderId: r.orderId, code: r.code, changes: r.changes, eventIds: r.ids ?? [] })), p);
  }
}
