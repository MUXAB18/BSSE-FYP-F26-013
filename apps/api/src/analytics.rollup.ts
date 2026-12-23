import { Prisma } from "@exora/db";
import { analytics as an } from "@exora/domain";
import { ANALYTICS_RULES } from "@exora/shared";

/**
 * The daily rollup (docs/ANALYTICS.md section 4). One spec per stored measure: a SELECT over the real tables that yields (day, dim, n, sum, hist).
 * `day` is the calendar day in the company's time zone of the record's anchor time (created, completed, shipped...). A refresh deletes the
 * window's rows and inserts these again, so running it twice gives the same table. Every statement is bounded by org_id and a time window
 * that an index covers (see migration 20261223180000_analytics).
 *
 * Cohorts: an execution counts on the day it was created, a stage on the day it completed, a lot on the day its last stage completed,
 * an order on the day it shipped. A record that is still open is counted where it is (executions) or not yet (stages, lots, orders).
 */
type Q = Prisma.Sql;
export interface Spec { metric: string; rows: Q }

const GRACE = ANALYTICS_RULES.delayGraceDays;
/** Count rows (day, dim). */
const counted = (x: Q): Q => Prisma.sql`SELECT x.day, x.dim, count(*)::bigint AS n, 0::float8 AS sum, NULL::jsonb AS hist FROM (${x}) x GROUP BY 1, 2`;
/** Rows (day, dim, v): n, sum of v, and a quarter-octave log histogram of v (the same buckets as analytics/stats.ts bucketOf). */
const valued = (x: Q): Q => Prisma.sql`SELECT b.day, b.dim, sum(b.c)::bigint AS n, sum(b.s)::float8 AS sum, jsonb_object_agg(b.bk::text, b.c) AS hist
  FROM (SELECT x.day, x.dim, floor(ln(greatest(x.v, 1)) / ln(2) * ${an.BUCKETS_PER_OCTAVE})::int AS bk, count(*) AS c, sum(x.v) AS s FROM (${x}) x GROUP BY 1, 2, 3) b GROUP BY 1, 2`;

export function rollupSpecs(orgId: string, tz: string, start: Date, end: Date): Spec[] {
  const D = (col: string): Q => Prisma.sql`((${Prisma.raw(col)}) AT TIME ZONE ${tz})::date`;
  const org = Prisma.sql`${orgId}::uuid`;
  const specs: Spec[] = [];
  const add = (metric: string, rows: Q) => specs.push({ metric, rows });

  // ---------------------------------------------------------------------------------------------------- automation: executions
  // Rehearsal (shadow) runs are not real outcomes and are left out everywhere.
  const EX = Prisma.sql`FROM workflow_executions e WHERE e.org_id = ${org} AND NOT e.shadow AND e.created_at >= ${start} AND e.created_at < ${end}`;
  const retried = Prisma.sql`EXISTS (SELECT 1 FROM automation_jobs j WHERE j.org_id = e.org_id AND j.execution_id = e.id AND j.attempts > 1)`;
  const finished = Prisma.sql`e.status::text IN ('COMPLETED', 'FAILED', 'TIMED_OUT')`;
  const exec = (metric: string, cond: Q) => add(metric, counted(Prisma.sql`SELECT ${D("e.created_at")} AS day, e.workflow_id::text AS dim ${EX} AND ${cond}`));
  exec("exec.total", Prisma.sql`TRUE`);
  exec("exec.completed", Prisma.sql`e.status::text = 'COMPLETED'`);
  exec("exec.failed", Prisma.sql`e.status::text IN ('FAILED', 'TIMED_OUT')`);
  exec("exec.cancelled", Prisma.sql`e.status::text = 'CANCELLED'`);
  exec("exec.inflight", Prisma.sql`e.status::text NOT IN ('COMPLETED', 'FAILED', 'TIMED_OUT', 'CANCELLED')`);
  exec("exec.retried", retried);
  exec("exec.retried_done", Prisma.sql`${retried} AND ${finished}`);
  exec("exec.retried_ok", Prisma.sql`${retried} AND e.status::text = 'COMPLETED'`);
  exec("exec.manual", Prisma.sql`(EXISTS (SELECT 1 FROM automation_approvals a WHERE a.org_id = e.org_id AND a.execution_id = e.id)
    OR EXISTS (SELECT 1 FROM dead_letter_jobs d WHERE d.org_id = e.org_id AND d.execution_id = e.id AND d.resolved_at IS NOT NULL))`);
  add("exec.duration_ms", valued(Prisma.sql`SELECT ${D("e.created_at")} AS day, e.workflow_id::text AS dim, extract(epoch FROM e.finished_at - e.started_at) * 1000 AS v
    ${EX} AND ${finished} AND e.started_at IS NOT NULL AND e.finished_at IS NOT NULL AND e.finished_at >= e.started_at`));
  add("job.queue_wait_ms", valued(Prisma.sql`SELECT ${D("j.created_at")} AS day, e.workflow_id::text AS dim, greatest(extract(epoch FROM j.started_at - j.available_at) * 1000, 0) AS v
    FROM automation_jobs j JOIN workflow_executions e ON e.org_id = j.org_id AND e.id = j.execution_id
    WHERE j.org_id = ${org} AND NOT e.shadow AND j.created_at >= ${start} AND j.created_at < ${end} AND j.started_at IS NOT NULL`));

  // ---------------------------------------------------------------------------------------------------- approvals
  // Automation approvals (a workflow's Human approval step): dim wf:<workflow>. Approval-center requests: dim req:<kind>.
  const AA = Prisma.sql`FROM automation_approvals a JOIN workflow_executions e ON e.org_id = a.org_id AND e.id = a.execution_id
    WHERE a.org_id = ${org} AND NOT e.shadow AND a.created_at >= ${start} AND a.created_at < ${end}`;
  const aaDim = Prisma.sql`'wf:' || e.workflow_id::text`;
  const RQ = Prisma.sql`FROM approval_requests r WHERE r.org_id = ${org} AND r.created_at >= ${start} AND r.created_at < ${end}`;
  const rqDim = Prisma.sql`'req:' || r.kind::text`;
  add("appr.created", counted(Prisma.sql`SELECT ${D("a.created_at")} AS day, ${aaDim} AS dim ${AA} UNION ALL SELECT ${D("r.created_at")}, ${rqDim} ${RQ}`));
  add("appr.expired", counted(Prisma.sql`SELECT ${D("a.created_at")} AS day, ${aaDim} AS dim ${AA} AND a.status::text = 'EXPIRED' UNION ALL SELECT ${D("r.created_at")}, ${rqDim} ${RQ} AND r.status::text = 'expired'`));
  add("appr.turnaround_ms", valued(Prisma.sql`SELECT ${D("a.created_at")} AS day, ${aaDim} AS dim, extract(epoch FROM a.decided_at - a.created_at) * 1000 AS v ${AA}
      AND a.status::text IN ('APPROVED', 'REJECTED') AND a.decided_at IS NOT NULL AND a.decided_at >= a.created_at
    UNION ALL SELECT ${D("r.created_at")}, ${rqDim}, extract(epoch FROM r.decided_at - r.created_at) * 1000 ${RQ}
      AND r.status::text IN ('approved', 'rejected') AND r.decided_at IS NOT NULL AND r.decided_at >= r.created_at`));
  // A deadline counts only where the record has one: due_at on an automation approval, expires_at on an approval-center request.
  add("appr.sla_total", counted(Prisma.sql`SELECT ${D("a.created_at")} AS day, ${aaDim} AS dim ${AA} AND a.due_at IS NOT NULL AND a.status::text IN ('APPROVED', 'REJECTED', 'EXPIRED')
    UNION ALL SELECT ${D("r.created_at")}, ${rqDim} ${RQ} AND r.status::text IN ('approved', 'rejected', 'expired')`));
  add("appr.sla_met", counted(Prisma.sql`SELECT ${D("a.created_at")} AS day, ${aaDim} AS dim ${AA} AND a.due_at IS NOT NULL AND a.status::text IN ('APPROVED', 'REJECTED') AND a.decided_at <= a.due_at
    UNION ALL SELECT ${D("r.created_at")}, ${rqDim} ${RQ} AND r.status::text IN ('approved', 'rejected') AND r.decided_at <= r.expires_at`));

  // ---------------------------------------------------------------------------------------------------- production: stages
  const DONE = Prisma.sql`FROM lot_stages ls JOIN order_stages os ON os.org_id = ls.org_id AND os.id = ls.order_stage_id
    WHERE ls.org_id = ${org} AND ls.status::text = 'done' AND ls.started_at IS NOT NULL AND ls.completed_at IS NOT NULL AND ls.completed_at >= ls.started_at
      AND ls.completed_at >= ${start} AND ls.completed_at < ${end}`;
  const judged = Prisma.sql`os.planned_rate_per_day > 0 AND ls.qty_in > 0`;
  const late = Prisma.sql`extract(epoch FROM ls.completed_at - ls.started_at) / 86400.0 > ls.qty_in / os.planned_rate_per_day + ${GRACE}`;
  const minutes = Prisma.sql`extract(epoch FROM ls.completed_at - ls.started_at) / 60.0`;
  add("stage.duration_min", valued(Prisma.sql`SELECT ${D("ls.completed_at")} AS day, os.code AS dim, ${minutes} AS v ${DONE}`));
  add("scode.judged", counted(Prisma.sql`SELECT ${D("ls.completed_at")} AS day, os.code AS dim ${DONE} AND ${judged}`));
  add("scode.delayed", counted(Prisma.sql`SELECT ${D("ls.completed_at")} AS day, os.code AS dim ${DONE} AND ${judged} AND ${late}`));
  add("vendor.stages", valued(Prisma.sql`SELECT ${D("ls.completed_at")} AS day, ls.vendor_id::text AS dim, ${minutes} AS v ${DONE} AND ls.vendor_id IS NOT NULL`));
  add("vendor.judged", counted(Prisma.sql`SELECT ${D("ls.completed_at")} AS day, ls.vendor_id::text AS dim ${DONE} AND ls.vendor_id IS NOT NULL AND ${judged}`));
  add("vendor.delayed", counted(Prisma.sql`SELECT ${D("ls.completed_at")} AS day, ls.vendor_id::text AS dim ${DONE} AND ls.vendor_id IS NOT NULL AND ${judged} AND ${late}`));
  // n = pieces that entered the vendor's stages, sum = pieces rejected there.
  add("vendor.qty", Prisma.sql`SELECT ${D("ls.completed_at")} AS day, ls.vendor_id::text AS dim, sum(ls.qty_in)::bigint AS n, sum(ls.qty_rejected)::float8 AS sum, NULL::jsonb AS hist
    ${DONE} AND ls.vendor_id IS NOT NULL GROUP BY 1, 2`);

  // ---------------------------------------------------------------------------------------------------- production: lots
  // A lot is finished when every stage is done or skipped and at least one is done; its day is the day its last stage completed.
  const LOTS = Prisma.sql`WITH lot AS (
      SELECT ls.lot_id AS id, max(ls.completed_at) FILTER (WHERE ls.status::text = 'done') AS ended, min(ls.started_at) FILTER (WHERE ls.status::text = 'done') AS began
      FROM lot_stages ls
      WHERE ls.org_id = ${org} AND ls.lot_id IN (SELECT w.lot_id FROM lot_stages w WHERE w.org_id = ${org} AND w.completed_at >= ${start} AND w.completed_at < ${end})
      GROUP BY ls.lot_id
      HAVING bool_and(ls.status::text IN ('done', 'skipped')) AND count(*) FILTER (WHERE ls.status::text = 'done') > 0
         AND max(ls.completed_at) >= ${start} AND max(ls.completed_at) < ${end})`;
  add("lot.completed", counted(Prisma.sql`${LOTS} SELECT ${D("lot.ended")} AS day, ''::text AS dim FROM lot`));
  add("lot.cycle_min", valued(Prisma.sql`${LOTS} SELECT ${D("lot.ended")} AS day, ''::text AS dim, extract(epoch FROM lot.ended - lot.began) / 60.0 AS v FROM lot WHERE lot.began IS NOT NULL AND lot.ended >= lot.began`));
  const bott = Prisma.sql`${LOTS}, t AS (
      SELECT ls.lot_id, os.code, os.seq, extract(epoch FROM ls.completed_at - ls.started_at) AS dur FROM lot_stages ls JOIN order_stages os ON os.org_id = ls.org_id AND os.id = ls.order_stage_id
      WHERE ls.org_id = ${org} AND ls.lot_id IN (SELECT id FROM lot) AND ls.status::text = 'done' AND ls.started_at IS NOT NULL AND ls.completed_at >= ls.started_at),
    b AS (SELECT t.lot_id, (array_agg(t.code ORDER BY t.dur DESC, t.seq ASC))[1] AS code FROM t GROUP BY t.lot_id HAVING count(*) >= 2)`;
  add("bottleneck", counted(Prisma.sql`${bott} SELECT ${D("lot.ended")} AS day, b.code AS dim FROM b JOIN lot ON lot.id = b.lot_id`));
  add("bottleneck.lots", counted(Prisma.sql`${bott} SELECT ${D("lot.ended")} AS day, ''::text AS dim FROM b JOIN lot ON lot.id = b.lot_id`));

  // ---------------------------------------------------------------------------------------------------- delivery
  const SH = Prisma.sql`FROM outbox x JOIN orders o ON o.org_id = x.org_id AND o.id = x.aggregate_id::uuid
    WHERE x.org_id = ${org} AND x.topic = 'order.shipped' AND x.created_at >= ${start} AND x.created_at < ${end}`;
  const shipDay = D("x.created_at");
  add("order.shipped", counted(Prisma.sql`SELECT ${shipDay} AS day, ''::text AS dim ${SH}`));
  add("order.on_time", counted(Prisma.sql`SELECT ${shipDay} AS day, ''::text AS dim ${SH} AND o.promised_ship_date IS NOT NULL AND ${shipDay} <= o.promised_ship_date`));
  add("order.late", counted(Prisma.sql`SELECT ${shipDay} AS day, ''::text AS dim ${SH} AND o.promised_ship_date IS NOT NULL AND ${shipDay} > o.promised_ship_date`));
  add("order.unpromised", counted(Prisma.sql`SELECT ${shipDay} AS day, ''::text AS dim ${SH} AND o.promised_ship_date IS NULL`));
  add("order.created", counted(Prisma.sql`SELECT ${D("o.created_at")} AS day, ''::text AS dim FROM orders o WHERE o.org_id = ${org} AND o.created_at >= ${start} AND o.created_at < ${end}`));

  // ---------------------------------------------------------------------------------------------------- buyer communication
  const RP = Prisma.sql`FROM reports r WHERE r.org_id = ${org} AND r.created_at >= ${start} AND r.created_at < ${end}`;
  add("report.created", counted(Prisma.sql`SELECT ${D("r.created_at")} AS day, r.kind::text AS dim ${RP}`));
  add("report.rejected", counted(Prisma.sql`SELECT ${D("r.created_at")} AS day, r.kind::text AS dim ${RP} AND r.status::text = 'rejected'`));
  add("report.approval_ms", valued(Prisma.sql`SELECT ${D("r.created_at")} AS day, r.kind::text AS dim, extract(epoch FROM r.approved_at - r.created_at) * 1000 AS v ${RP}
    AND r.status::text = 'approved' AND r.approved_at IS NOT NULL AND r.approved_at >= r.created_at`));
  const DL = Prisma.sql`FROM report_deliveries d WHERE d.org_id = ${org} AND d.created_at >= ${start} AND d.created_at < ${end}`;
  add("deliv.created", counted(Prisma.sql`SELECT ${D("d.created_at")} AS day, d.channel::text AS dim ${DL}`));
  add("deliv.sent", counted(Prisma.sql`SELECT ${D("d.created_at")} AS day, d.channel::text AS dim ${DL} AND d.status::text IN ('sent', 'delivered')`));
  add("deliv.failed", counted(Prisma.sql`SELECT ${D("d.created_at")} AS day, d.channel::text AS dim ${DL} AND d.status::text = 'failed'`));
  add("deliv.latency_ms", valued(Prisma.sql`SELECT ${D("d.created_at")} AS day, d.channel::text AS dim, greatest(extract(epoch FROM d.sent_at - d.created_at) * 1000, 0) AS v ${DL} AND d.sent_at IS NOT NULL`));
  return specs;
}

/** The metric names a refresh owns: used to clear the window before it is rebuilt. */
export const ROLLUP_METRICS = (): string[] => rollupSpecs("00000000-0000-0000-0000-000000000000", "UTC", new Date(0), new Date(1)).map((s) => s.metric);
