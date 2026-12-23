import { ANALYTICS_RULES, type Insight, type MetricValue, type RecordLink } from "@exora/shared";
import { histogramQuantile, type Histogram, rate } from "./stats";

/** Counts for one period, summed from the daily rollup (or counted live). Everything the automation formulas need, and nothing else. */
export interface AutomationCounts {
  total: number; completed: number; failed: number; cancelled: number; inflight: number;
  retried: number; retriedDone: number; retriedOk: number; manual: number;
  durN: number; durSum: number; durHist: Histogram;
  waitN: number; waitSum: number; waitHist: Histogram;
  apprN: number; apprSum: number; apprHist: Histogram; apprExpired: number; slaMet: number; slaTotal: number;
}
export const emptyAutomationCounts = (): AutomationCounts => ({ total: 0, completed: 0, failed: 0, cancelled: 0, inflight: 0, retried: 0, retriedDone: 0, retriedOk: 0, manual: 0, durN: 0, durSum: 0, durHist: {}, waitN: 0, waitSum: 0, waitHist: {}, apprN: 0, apprSum: 0, apprHist: {}, apprExpired: 0, slaMet: 0, slaTotal: 0 });

const mv = (id: string, value: number | null, unit: MetricValue["unit"], basis: MetricValue["basis"], n: number): MetricValue => ({ id, value, unit, basis, n });
const avg = (sum: number, n: number) => (n > 0 ? sum / n : null);

/** The automation formulas, in one place. Each id is defined in METRICS (packages/shared/src/analytics.ts). `exactMedian` replaces the estimated median when it was counted live. */
export function automationMetrics(c: AutomationCounts, exactMedian?: { duration?: number | null; wait?: number | null }): MetricValue[] {
  const finished = c.completed + c.failed;
  return [
    mv("auto.total", c.total, "count", "exact", c.total),
    mv("auto.successful", c.completed, "count", "exact", c.total),
    mv("auto.failed", c.failed, "count", "exact", c.total),
    mv("auto.success_rate", rate(c.completed, finished), "rate", "exact", finished),
    mv("auto.failure_rate", rate(c.failed, finished), "rate", "exact", finished),
    mv("auto.retry_rate", rate(c.retried, c.total), "rate", "exact", c.total),
    mv("auto.recovery_rate", rate(c.retriedOk, c.retriedDone), "rate", "exact", c.retriedDone),
    mv("auto.duration_avg", avg(c.durSum, c.durN), "ms", "exact", c.durN),
    exactMedian?.duration !== undefined ? mv("auto.duration_median", exactMedian.duration, "ms", "exact", c.durN) : mv("auto.duration_median", histogramQuantile(c.durHist, 0.5), "ms", "estimated", c.durN),
    mv("auto.queue_wait", avg(c.waitSum, c.waitN), "ms", "exact", c.waitN),
    mv("auto.queue_wait_median", exactMedian?.wait !== undefined ? exactMedian.wait : histogramQuantile(c.waitHist, 0.5), "ms", exactMedian?.wait !== undefined ? "exact" : "estimated", c.waitN),
    mv("auto.manual_rate", rate(c.manual, c.total), "rate", "exact", c.total),
    mv("auto.approval_turnaround", avg(c.apprSum, c.apprN), "ms", "exact", c.apprN),
  ];
}

/** SLA compliance is a business measure (a person met or missed a recorded deadline), so it is not part of the automation list. */
export const slaMetric = (met: number, total: number): MetricValue => mv("proc.sla", rate(met, total), "rate", "exact", total);
/** A mean in the unit of the stored sum (the caller converts minutes to hours). */
export const meanOf = (sum: number, n: number) => avg(sum, n);

// ================================================================================================================ insights
// Each builder takes counted rows (with the ids of the records they were counted from) and returns findings only when the rule's threshold is met.
// A finding states what the records show. It never says what to do about it.

const R = ANALYTICS_RULES;
const links = (type: RecordLink["type"], ids: readonly string[], label?: (id: string) => string | undefined): RecordLink[] => ids.slice(0, R.evidenceMax).map((id) => ({ type, id, ...(label?.(id) ? { label: label(id) } : {}) }));
const pct = (x: number) => `${Math.round(x * 100)}%`;
interface Period { from: string; to: string }
const id = (kind: string, subject: string, p: Period) => `${kind}:${subject}:${p.from}:${p.to}`;

export interface DelayedStageRow { code: string; name: string; measurable: number; delayed: number; lotStageIds: string[] }
export function delayedStageInsights(rows: readonly DelayedStageRow[], p: Period): Insight[] {
  return rows.filter((r) => r.delayed >= R.delayedStageMin && r.measurable > 0 && r.delayed / r.measurable >= R.delayedStageShare).sort((a, b) => b.delayed - a.delayed || a.code.localeCompare(b.code)).map((r) => ({
    id: id("delayed_stage", r.code, p), kind: "delayed_stage", family: "process", basis: "derived", count: r.delayed,
    finding: `${r.delayed} of ${r.measurable} ${r.name} stage(s) took longer than expected (${pct(r.delayed / r.measurable)}).`,
    rule: `Flagged when at least ${R.delayedStageMin} stages and at least ${pct(R.delayedStageShare)} of the stages that can be judged ran past quantity / planned rate per day + ${R.delayGraceDays} day.`,
    subject: { type: "stage", id: r.code, label: r.name }, evidence: links("lot_stage", r.lotStageIds),
  }));
}

export interface FailureRow { workflowId: string; name: string; failed: number; total: number; topError: string | null; topErrorCount: number; executionIds: string[] }
export function repeatedFailureInsights(rows: readonly FailureRow[], p: Period): Insight[] {
  return rows.filter((r) => r.failed >= R.repeatedFailureMin).sort((a, b) => b.failed - a.failed || a.name.localeCompare(b.name)).map((r) => ({
    id: id("repeated_failure", r.workflowId, p), kind: "repeated_failure", family: "automation", basis: "exact", count: r.failed,
    finding: `${r.name} failed ${r.failed} of ${r.total} time(s)${r.topError ? `; ${r.topErrorCount} with the same error: "${r.topError.slice(0, 160)}"` : ""}.`,
    rule: `Flagged when a workflow has at least ${R.repeatedFailureMin} failed or timed-out executions in the period.`,
    subject: { type: "workflow", id: r.workflowId, label: r.name }, evidence: links("execution", r.executionIds),
  }));
}

export interface ManualRow { workflowId: string; name: string; total: number; manual: number; executionIds: string[] }
export function manualInterventionInsights(rows: readonly ManualRow[], p: Period): Insight[] {
  return rows.filter((r) => r.total >= R.manualWorkflowMinRuns && r.manual / r.total >= R.manualWorkflowShare).sort((a, b) => b.manual / b.total - a.manual / a.total || a.name.localeCompare(b.name)).map((r) => ({
    id: id("manual_intervention", r.workflowId, p), kind: "manual_intervention", family: "automation", basis: "exact", count: r.manual,
    finding: `${r.manual} of ${r.total} execution(s) of ${r.name} needed a person (${pct(r.manual / r.total)}).`,
    rule: `Flagged when a workflow ran at least ${R.manualWorkflowMinRuns} times and at least ${pct(R.manualWorkflowShare)} needed an approval or a manually resolved failure.`,
    subject: { type: "workflow", id: r.workflowId, label: r.name }, evidence: links("execution", r.executionIds),
  }));
}

export interface VendorOverdueRow { vendorId: string; name: string; measurable: number; delayed: number; lotStageIds: string[] }
export function vendorOverdueInsights(rows: readonly VendorOverdueRow[], p: Period): Insight[] {
  return rows.filter((r) => r.delayed >= R.vendorOverdueMin).sort((a, b) => b.delayed - a.delayed || a.name.localeCompare(b.name)).map((r) => ({
    id: id("vendor_overdue", r.vendorId, p), kind: "vendor_overdue", family: "process", basis: "derived", count: r.delayed,
    finding: `${r.name} had ${r.delayed} stage(s) past the expected time, out of ${r.measurable} that could be judged.`,
    rule: `Flagged when a vendor has at least ${R.vendorOverdueMin} stages (finished late or still open past expected) beyond quantity / planned rate per day + ${R.delayGraceDays} day.`,
    subject: { type: "vendor", id: r.vendorId, label: r.name }, evidence: links("lot_stage", r.lotStageIds),
  }));
}

export interface OrderChangeRow { orderId: string; code: string; changes: number; eventIds: string[] }
export function orderChangeInsights(rows: readonly OrderChangeRow[], p: Period): Insight[] {
  return rows.filter((r) => r.changes >= R.orderChangesMin).sort((a, b) => b.changes - a.changes || a.code.localeCompare(b.code)).map((r) => ({
    id: id("order_changes", r.orderId, p), kind: "order_changes", family: "process", basis: "exact", count: r.changes,
    finding: `Order ${r.code} was changed ${r.changes} time(s) in the period.`,
    rule: `Flagged when an order has at least ${R.orderChangesMin} recorded changes (order edits and line quantity changes) in the period.`,
    subject: { type: "order", id: r.orderId, label: r.code }, evidence: links("event", r.eventIds),
  }));
}
