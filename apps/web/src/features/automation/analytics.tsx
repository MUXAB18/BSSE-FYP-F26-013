"use client";

import { useMemo, useState } from "react";
import { fillDays, SplitBar, TrendChart } from "@/components/automation/charts";
import { EmptyState, ErrorState, SelectField, SkeletonRows, Stat, StatSkeleton } from "@/components/automation/kit";
import { PageHeader, Panel, Tabs } from "@/components/ui";
import { count, dash, duration, percent, titleCase } from "@/lib/automation/format";
import { useQuery } from "@/lib/automation/hooks";
import type { Analytics, Page, WorkflowRow } from "@/lib/automation/types";

const DAYS = { "7": 7, "30": 30, "90": 90 } as const;
/** Analytics: counted from stored executions, node runs, approvals, events and schedule history for the chosen period. */
export function AnalyticsPage() {
  const [range, setRange] = useState<keyof typeof DAYS>("30"), [workflowId, setWorkflowId] = useState("");
  const window = useMemo(() => { const to = new Date(); return { from: new Date(to.getTime() - DAYS[range] * 86_400_000).toISOString(), to: to.toISOString() }; }, [range]);
  const wfs = useQuery<Page<WorkflowRow>>("/workflows", { limit: 100, includeArchived: true });
  const q = useQuery<Analytics>("/automation-analytics", { ...window, workflowId: workflowId || undefined }, { poll: 60_000 });
  const a = q.data, e = a?.executions;
  return (
    <>
      <PageHeader title="Analytics" sub="What the automations did">
        <SelectField label="Workflow" value={workflowId} onChange={setWorkflowId} options={[["", "All workflows"], ...(wfs.data?.items ?? []).map((w): [string, string] => [w.id, w.name])]} />
        <Tabs label="Period" value={range} onChange={setRange} items={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"]]} />
      </PageHeader>
      {q.error && !a ? <Panel><ErrorState error={q.error} onRetry={q.reload} /></Panel> : (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-5" aria-label="Summary">
            {!e ? Array.from({ length: 5 }, (_, i) => <StatSkeleton key={i} />) : <>
              <Stat label="Executions" value={count(e.total)} /><Stat label="Success rate" value={percent(e.successRate)} tone={e.successRate !== null && e.successRate < 0.9 ? "warn" : undefined} />
              <Stat label="Average duration" value={duration(e.durationMs.avg)} /><Stat label="Median (p50)" value={duration(e.durationMs.p50)} /><Stat label="Slowest 5% (p95)" value={duration(e.durationMs.p95)} />
            </>}
          </section>
          <div className="mt-4 grid gap-4 xl:grid-cols-3">
            <Panel title="Executions per day" className="xl:col-span-2">{!a ? <SkeletonRows rows={4} cols={1} /> : e!.total === 0 ? <EmptyState title="No executions in this period" /> : <TrendChart days={fillDays(a.perDay, a.period.from, a.period.to)} />}</Panel>
            <Panel title="Outcomes">{!e ? <SkeletonRows rows={3} cols={1} /> : <SplitBar empty="No executions in this period." parts={[{ label: "Completed", value: e.completed, className: "bg-ok" }, { label: "Failed", value: e.failed, className: "bg-danger" }, { label: "Timed out", value: e.timedOut, className: "bg-warn" }, { label: "Cancelled", value: e.cancelled, className: "bg-field" }, { label: "In progress", value: e.inProgress + e.waitingApproval, className: "bg-info" }]} />}</Panel>
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Panel flush title="Workflows by volume">{!a ? <SkeletonRows rows={4} cols={3} /> : !a.topWorkflows.length ? <EmptyState title="No runs in this period" /> : <Table head={["Workflow", "Runs", "Failed", "Success"]} rows={a.topWorkflows.map((w) => [w.name, count(w.total), count(w.failed), percent(w.completed + w.failed ? w.completed / (w.completed + w.failed) : null)])} />}</Panel>
            <Panel flush title="What started the runs">{!a ? <SkeletonRows rows={3} cols={2} /> : !a.byTrigger.length ? <EmptyState title="No runs in this period" /> : <Table head={["Trigger", "Runs"]} rows={a.byTrigger.map((t) => [titleCase(t.kind), count(t.total)])} />}</Panel>
            <Panel flush title="Step types that fail" sub="Node types with at least one failed run">{!a ? <SkeletonRows rows={3} cols={3} /> : !a.failingNodes.length ? <EmptyState title="No step failures in this period" /> : <Table head={["Step type", "Failed", "Runs"]} rows={a.failingNodes.map((n) => [n.type, count(n.failed), count(n.runs)])} />}</Panel>
            <Panel flush title="Approvals">{!a ? <SkeletonRows rows={3} cols={2} /> : !a.approvals.total ? <EmptyState title="No approvals in this period" /> : <Table head={["", "Count"]} rows={[["Requested", count(a.approvals.total)], ["Approved", count(a.approvals.approved)], ["Rejected", count(a.approvals.rejected)], ["Expired", count(a.approvals.expired)], ["Waiting", count(a.approvals.pending)], ["Average time to decide", duration(a.approvals.avgDecisionMs)]]} />}</Panel>
            <Panel flush title="Events received">{!a ? <SkeletonRows rows={3} cols={2} /> : !Object.keys(a.events).length ? <EmptyState title="No events in this period" /> : <Table head={["Status", "Events"]} rows={Object.entries(a.events).map(([k, v]) => [titleCase(k), count(v)])} />}</Panel>
            <Panel flush title="Schedules and webhooks">{!a ? <SkeletonRows rows={3} cols={2} /> : !a.schedules.length && !Object.keys(a.webhooks).length ? <EmptyState title="No scheduled or webhook activity" /> : <Table head={["", "Count"]} rows={[...a.schedules.map((s): [string, string] => [`Schedule ${s.status.toLowerCase()}${s.avgLateMs ? ` (avg ${duration(s.avgLateMs)} late)` : ""}`, count(s.total)]), ...Object.entries(a.webhooks).map(([k, v]): [string, string] => [`Webhook ${titleCase(k).toLowerCase()}`, count(v)])]} />}</Panel>
          </div>
        </>
      )}
    </>
  );
}
function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return <div className="overflow-x-auto"><table className="w-full text-[14px]"><thead><tr>{head.map((h, i) => <th key={i} className={`th ${i ? "text-right!" : ""}`}>{h || <span className="sr-only">Item</span>}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={`td ${j ? "text-right tabular-nums" : "max-w-[260px] truncate"}`}>{c || dash}</td>)}</tr>)}</tbody></table></div>;
}
