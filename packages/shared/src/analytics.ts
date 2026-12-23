import { z } from "zod";

/**
 * Analytics and process intelligence (Chunk 16, F-ANA-01). Every figure is computed from stored records; nothing here is a sample.
 *
 * Two families, kept apart on purpose:
 *  - "automation": how the automation engine performed (executions, jobs, approvals the engine asked for).
 *  - "process": how the business performed (production, vendors, delivery, buyers, payments). An automation can run perfectly
 *    while the business slips, and the reverse, so no figure mixes the two.
 */

export const ANALYTICS_DASHBOARDS = ["automation", "production", "vendors", "delivery", "buyer-communication", "approvals", "exceptions"] as const;
export type AnalyticsDashboard = (typeof ANALYTICS_DASHBOARDS)[number];

/** exact: a count, sum or mean of the records. estimated: read off a stored histogram (within about 19% of the observed values at that rank). derived: depends on a stated assumption. */
export const BASES = ["exact", "estimated", "derived"] as const;
export type Basis = (typeof BASES)[number];

export interface MetricDef {
  id: string;
  family: "automation" | "process";
  label: string;
  unit: "count" | "rate" | "ms" | "hours" | "days";
  /** The formula in words and symbols. Shown in the console next to the number. */
  formula: string;
  /** The tables the figure is counted from. */
  source: string;
  basis: Basis;
  /** How it is served: a background rollup, or counted live from the records (small, indexed). */
  served: "rollup" | "live";
  /** What the records cannot say. */
  caveat?: string;
}

/** Tunable limits used by delay and insight rules. Returned with every insight, so the reader sees what was applied. */
export const ANALYTICS_RULES = {
  /** A stage is delayed when it took longer than quantity / planned rate per day, plus this many days. */
  delayGraceDays: 1,
  /** Insights need at least this much evidence, so one bad day does not read as a pattern. */
  delayedStageMin: 3, delayedStageShare: 0.3,
  repeatedFailureMin: 3,
  manualWorkflowMinRuns: 5, manualWorkflowShare: 0.5,
  vendorOverdueMin: 3,
  orderChangesMin: 3,
  /** At most this many record links are attached to one insight (the full count is always given). */
  evidenceMax: 25,
} as const;

export const METRICS: readonly MetricDef[] = [
  // ---- automation performance
  { id: "auto.total", family: "automation", label: "Total executions", unit: "count", served: "rollup", basis: "exact", source: "workflow_executions",
    formula: "count of executions created in the period (rehearsal runs excluded)" },
  { id: "auto.successful", family: "automation", label: "Successful executions", unit: "count", served: "rollup", basis: "exact", source: "workflow_executions",
    formula: "count where status = COMPLETED" },
  { id: "auto.failed", family: "automation", label: "Failed executions", unit: "count", served: "rollup", basis: "exact", source: "workflow_executions",
    formula: "count where status is FAILED or TIMED_OUT" },
  { id: "auto.success_rate", family: "automation", label: "Success rate", unit: "rate", served: "rollup", basis: "exact", source: "workflow_executions",
    formula: "successful / finished, where finished = successful + failed (cancelled and still-running executions are not in the denominator). Empty when finished = 0.",
    caveat: "Executions still running when the period ends are not counted until they finish." },
  { id: "auto.failure_rate", family: "automation", label: "Failure rate", unit: "rate", served: "rollup", basis: "exact", source: "workflow_executions",
    formula: "failed / finished. Success rate + failure rate = 1." },
  { id: "auto.retry_rate", family: "automation", label: "Retry rate", unit: "rate", served: "rollup", basis: "exact", source: "workflow_executions, automation_jobs",
    formula: "executions with at least one job that ran more than once / executions in the period" },
  { id: "auto.recovery_rate", family: "automation", label: "Recovery rate", unit: "rate", served: "rollup", basis: "exact", source: "workflow_executions, automation_jobs",
    formula: "retried executions that ended COMPLETED / retried executions that finished. A retry that is still going is not counted yet." },
  { id: "auto.duration_avg", family: "automation", label: "Average execution time", unit: "ms", served: "rollup", basis: "exact", source: "workflow_executions",
    formula: "sum(finished_at - started_at) / count, over finished executions that have both times" },
  { id: "auto.duration_median", family: "automation", label: "Median execution time", unit: "ms", served: "rollup", basis: "estimated", source: "workflow_executions",
    formula: "the 50th percentile of finished_at - started_at. From the rollup it is read off a log-scale histogram (within about 19% of the observed values at that rank); ask for exact=1 for the exact value.",
    caveat: "Estimated from a histogram unless exact=1." },
  { id: "auto.queue_wait", family: "automation", label: "Queue waiting time", unit: "ms", served: "rollup", basis: "exact", source: "automation_jobs",
    formula: "mean of (job started_at - job available_at) over jobs that started. The median is estimated the same way as the median execution time.",
    caveat: "Time spent waiting for a retry delay is included, because the job is available again only after it." },
  { id: "auto.manual_rate", family: "automation", label: "Manual intervention rate", unit: "rate", served: "rollup", basis: "exact", source: "workflow_executions, automation_approvals, dead_letter_jobs",
    formula: "executions that asked a person for an approval, or whose dead-lettered job a person resolved / executions in the period. An approval step is counted as intervention even though it is designed in." },
  { id: "auto.approval_turnaround", family: "automation", label: "Approval turnaround", unit: "ms", served: "rollup", basis: "exact", source: "automation_approvals, approval_requests",
    formula: "mean of (decided_at - created_at) over approvals that were approved or rejected. Expired and cancelled requests are counted separately, not averaged." },
  // ---- business process performance
  { id: "proc.stage_duration", family: "process", label: "Stage duration", unit: "hours", served: "rollup", basis: "exact", source: "lot_stages",
    formula: "mean of (completed_at - started_at) over lot stages that were started and completed, by stage code",
    caveat: "Calendar hours, not working hours: nights, Fridays and holidays are included." },
  { id: "proc.cycle_time", family: "process", label: "Production cycle time", unit: "hours", served: "rollup", basis: "exact", source: "lot_stages",
    formula: "per lot: latest stage completed_at - earliest stage started_at, for lots whose stages are all done or skipped. Reported as the mean.",
    caveat: "Calendar hours. A lot with no recorded start on any stage is left out." },
  { id: "proc.throughput", family: "process", label: "Order throughput", unit: "count", served: "rollup", basis: "exact", source: "outbox (order.shipped)",
    formula: "orders that moved to shipped, counted on the day of the move (in the company's time zone)",
    caveat: "Read from the order.shipped events; an order that was shipped, reopened and shipped again counts twice." },
  { id: "proc.vendor_delay", family: "process", label: "Vendor delay frequency", unit: "rate", served: "rollup", basis: "derived", source: "lot_stages, order_stages, vendors",
    formula: "vendor stages that took longer than expected + grace / vendor stages that can be judged. Expected days = quantity in / planned rate per day. Grace = 1 day.",
    caveat: "Derived: there is no per-stage due date, so 'expected' comes from the stage's planned rate. Stages with no planned rate are not judged." },
  { id: "proc.bottleneck", family: "process", label: "Bottleneck frequency", unit: "rate", served: "rollup", basis: "derived", source: "lot_stages",
    formula: "for each completed lot with at least two timed stages, the stage with the longest duration is its bottleneck. Frequency = lots where this stage was the bottleneck / such lots.",
    caveat: "Derived: longest-duration is a definition, not a measurement of queueing." },
  { id: "proc.sla", family: "process", label: "SLA compliance", unit: "rate", served: "rollup", basis: "exact", source: "automation_approvals, approval_requests",
    formula: "requests decided at or before their recorded deadline / requests that have a deadline and were decided or expired. Only deadlines that exist in the records count; none is assumed.",
    caveat: "Automation approvals use due_at; approval-center requests use expires_at. Requests with no deadline are not in the denominator." },
  { id: "proc.on_time_delivery", family: "process", label: "On-time delivery", unit: "rate", served: "rollup", basis: "derived", source: "outbox (order.shipped), orders",
    formula: "orders shipped on or before promised_ship_date / shipped orders that have a promised date (day compared in the company's time zone)",
    caveat: "Derived: the promised date is today's value; it may have been changed after the order shipped." },
  { id: "proc.evidence_turnaround", family: "process", label: "Evidence verification turnaround", unit: "ms", served: "rollup", basis: "exact", source: "approval_requests (kind evidence_verification)",
    formula: "mean of (decided_at - created_at) over evidence verification requests that were approved or rejected",
    caveat: "Photos are stored on progress events but nothing in the application creates a verification request for them yet, so this is empty until something does." },
  { id: "proc.buyer_approval_turnaround", family: "process", label: "Buyer approval turnaround", unit: "ms", served: "rollup", basis: "exact", source: "approval_requests (kind buyer_approval)",
    formula: "mean of (decided_at - created_at) over buyer approval requests that were approved or rejected" },
  { id: "proc.payment_timeliness", family: "process", label: "Milestone payment timeliness", unit: "rate", served: "live", basis: "exact", source: "invoices, invoice_receipts",
    formula: "invoices (milestones) that were paid in full on or before their due date / invoices whose due date has passed or that are paid in full. Paid = sum of receipts that are not voided >= invoice amount; date paid = the receipt date that completed it.",
    caveat: "Counted live, by due date, because a payment can arrive long after the day it was due." },
] as const;

export const METRIC_BY_ID: Readonly<Record<string, MetricDef>> = Object.fromEntries(METRICS.map((m) => [m.id, m]));

// ============================================================================================================== query

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine((s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s); }, "Not a real date");
/** Days are whole days in the company's time zone, both ends included. */
export const intelligenceQuery = z.object({
  from: day.optional(), to: day.optional(),
  workflowId: z.string().uuid().optional(), vendorId: z.string().uuid().optional(),
  /** Count durations exactly from the records instead of reading the rollup (slower; automation dashboard only). */
  exact: z.enum(["1", "true", "0", "false"]).optional().transform((v) => v === "1" || v === "true"),
}).strict();
export type IntelligenceQuery = z.infer<typeof intelligenceQuery>;

export const MAX_ANALYTICS_DAYS = 366;

export const analyticsRefreshBody = z.object({
  /** How many days back to recompute, ending today. */
  days: z.number().int().min(1).max(MAX_ANALYTICS_DAYS).default(45),
}).strict();

export const analyticsTimezoneBody = z.object({ timezone: z.string().min(1).max(64) }).strict();
/** A name the runtime knows (for example Asia/Karachi). */
export const isTimeZone = (tz: string) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };

// ============================================================================================================== output

export interface MetricValue { id: string; value: number | null; unit: MetricDef["unit"]; basis: Basis; /** The number of records the value rests on. */ n: number }
export interface Freshness { refreshedAt: string | null; coveredFrom: string | null; coveredTo: string | null; includesToday: boolean; stale: boolean }
export interface RecordLink { type: "execution" | "lot_stage" | "order" | "vendor" | "approval" | "approval_request" | "delivery" | "job" | "event" | "invoice"; id: string; label?: string }
export interface Insight {
  /** Stable for the same finding in the same period. */
  id: string;
  kind: "delayed_stage" | "repeated_failure" | "manual_intervention" | "vendor_overdue" | "order_changes";
  family: "automation" | "process";
  /** What the records show, as a statement. Never advice. */
  finding: string;
  /** The rule that flagged it and its numbers, so it can be checked. */
  rule: string;
  subject: { type: string; id: string; label: string };
  count: number;
  /** Links to the records behind the finding; at most ANALYTICS_RULES.evidenceMax, the full count is `count`. */
  evidence: RecordLink[];
  basis: Basis;
}
export interface DashboardResponse {
  dashboard: AnalyticsDashboard;
  period: { from: string; to: string; timezone: string; days: number };
  freshness: Freshness;
  metrics: MetricValue[];
  series: Record<string, Record<string, unknown>[]>;
  tables: Record<string, Record<string, unknown>[]>;
  /** Plain statements about what the numbers cannot say. */
  notes: string[];
}
