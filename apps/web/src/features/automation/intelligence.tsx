"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { METRIC_BY_ID, type DashboardResponse, type Insight, type MetricValue } from "@exora/shared";
import { fillDays, TrendChart } from "@/components/automation/charts";
import { EmptyState, ErrorState, SelectField, SkeletonRows, Stat, StatSkeleton } from "@/components/automation/kit";
import { Button, PageHeader, Panel, Tabs } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { count, dash, duration, percent, relative, shortId } from "@/lib/automation/format";
import { errorText, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { recordHref } from "./intelligence-links";
import type { Page, WorkflowRow } from "@/lib/automation/types";

/*
 * Process intelligence (docs/ANALYTICS.md). Seven dashboards and a findings view, all read from /v1/analytics. Automation performance (what the engine did)
 * is kept apart from business process performance (what happened to orders, stages, payments). Every figure says how it was obtained: exact, estimated
 * (from a histogram), or derived (from a plan, not a recorded deadline), and the definitions are listed under each dashboard.
 */
const VIEWS = ["automation", "production", "vendors", "delivery", "buyer-communication", "approvals", "exceptions", "insights"] as const;
type View = (typeof VIEWS)[number];
const TITLES: Record<View, string> = { automation: "Automation", production: "Production", vendors: "Vendors", delivery: "Delivery", "buyer-communication": "Buyers", approvals: "Approvals", exceptions: "Exceptions", insights: "Findings" };
const SUBS: Record<View, string> = {
  automation: "How the automations performed: executions, retries, waiting and manual work. Not about orders.",
  production: "How production went: stage duration, cycle time and where lots wait longest.",
  vendors: "How each vendor performed on the stages they were given.",
  delivery: "Orders shipped against their promised date, and milestone payments against their due date.",
  "buyer-communication": "Reports and messages sent to buyers: how long approval and sending took, and what failed.",
  approvals: "How long people took to decide, and whether they decided before the deadline.",
  exceptions: "What failed, why, and what is still open. Lists are the newest or worst 20.",
  insights: "Findings a rule flagged in the records, each with the records behind it. These are findings, not advice.",
};
const RANGES = { "7": 7, "30": 30, "90": 90, custom: 0 } as const;
type Range = keyof typeof RANGES;

type Fmt = "text" | "int" | "pct" | "hours" | "ms" | "date" | "id";
type Col = [field: string, header: string, fmt?: Fmt];
interface TableDef { key: string; title: string; sub?: string; cols: Col[]; empty: string }
const TABLES: Partial<Record<View, TableDef[]>> = {
  automation: [{ key: "workflows", title: "By workflow", sub: "Most runs first", empty: "No executions in this period", cols: [["name", "Workflow"], ["total", "Runs", "int"], ["completed", "Done", "int"], ["failed", "Failed", "int"], ["successRate", "Success", "pct"], ["retried", "Retried", "int"], ["manual", "Manual", "int"], ["manualRate", "Manual rate", "pct"]] }],
  production: [
    { key: "stages", title: "By stage", sub: "Hours are calendar hours between start and finish", empty: "No stage was completed in this period", cols: [["name", "Stage"], ["completed", "Done", "int"], ["meanHours", "Mean", "hours"], ["medianHours", "Median (est.)", "hours"], ["p90Hours", "Slowest 10% (est.)", "hours"], ["judged", "Judged", "int"], ["delayed", "Delayed", "int"], ["delayFrequency", "Delay freq.", "pct"], ["bottleneckFrequency", "Bottleneck freq.", "pct"]] },
    { key: "workInProgress", title: "Work in progress now", sub: "As of now, not the period", empty: "Nothing is in progress", cols: [["code", "Stage"], ["inProgress", "In progress", "int"], ["waiting", "Waiting", "int"], ["pieces", "Pieces", "int"]] },
  ],
  vendors: [
    { key: "vendors", title: "By vendor", sub: "Most delayed first", empty: "No vendor completed a stage in this period", cols: [["name", "Vendor"], ["stagesCompleted", "Stages", "int"], ["meanHours", "Mean", "hours"], ["judged", "Judged", "int"], ["delayed", "Delayed", "int"], ["delayFrequency", "Delay freq.", "pct"], ["rejectRate", "Reject rate", "pct"], ["openOverdue", "Overdue now", "int"]] },
    { key: "overdueNow", title: "Open stages already past their time", sub: "As of now", empty: "No open stage is past its time", cols: [["vendor", "Vendor"], ["code", "Stage"], ["orderCode", "Order"], ["hoursOver", "Hours over", "hours"], ["lotStageId", "Record", "id"]] },
  ],
  delivery: [
    { key: "payments", title: "Milestone payments", sub: "By due date inside the period", empty: "No invoice fell due in this period", cols: [["paidOnTime", "On time", "int"], ["paidLate", "Late", "int"], ["overdue", "Overdue", "int"], ["open", "Not yet due", "int"], ["meanDaysLate", "Mean days late"]] },
    { key: "lateShipments", title: "Shipped after the promised date", empty: "No late shipment in this period", cols: [["code", "Order"], ["promised", "Promised", "date"], ["shipped", "Shipped", "date"], ["daysLate", "Days late", "int"]] },
    { key: "overdueInvoices", title: "Overdue invoices", empty: "No invoice is overdue", cols: [["orderCode", "Order"], ["dueDate", "Due", "date"], ["daysLate", "Days late", "int"]] },
    { key: "riskNow", title: "Open orders by risk now", sub: "Latest stored prediction per open order", empty: "No predictions yet", cols: [["risk", "Risk"], ["orders", "Orders", "int"]] },
    { key: "atRiskOrders", title: "Orders at risk or late", empty: "No open order is at risk", cols: [["code", "Order"], ["risk", "Risk"], ["promised", "Promised", "date"], ["expected", "Expected", "date"]] },
  ],
  "buyer-communication": [
    { key: "channels", title: "By channel", empty: "Nothing was sent to buyers in this period", cols: [["channel", "Channel"], ["created", "Created", "int"], ["sent", "Sent", "int"], ["failed", "Failed", "int"], ["notYetSent", "Waiting", "int"], ["sentRate", "Sent rate", "pct"], ["meanSendMs", "Mean send time", "ms"]] },
    { key: "reports", title: "Reports", empty: "No report was created in this period", cols: [["kind", "Kind"], ["created", "Created", "int"], ["approved", "Approved", "int"], ["rejected", "Rejected", "int"], ["meanApprovalMs", "Mean approval time", "ms"]] },
    { key: "failedDeliveries", title: "Failed deliveries", empty: "No delivery failed", cols: [["channel", "Channel"], ["error", "Error"], ["at", "When", "date"], ["deliveryId", "Record", "id"]] },
  ],
  approvals: [{ key: "sources", title: "By source", empty: "No approval was asked for in this period", cols: [["source", "Source"], ["created", "Asked", "int"], ["decided", "Decided", "int"], ["expired", "Expired", "int"], ["meanTurnaroundMs", "Mean time", "ms"], ["slaMet", "Met deadline", "int"], ["slaTotal", "With deadline", "int"], ["slaCompliance", "Compliance", "pct"]] }],
  exceptions: [
    { key: "failedByWorkflow", title: "Failed executions by workflow", empty: "No execution failed in this period", cols: [["name", "Workflow"], ["failed", "Failed", "int"], ["lastAt", "Last", "date"], ["latestExecutionId", "Latest", "id"]] },
    { key: "topErrors", title: "Most common errors", empty: "No recorded error", cols: [["error", "Error"], ["failed", "Times", "int"], ["latestExecutionId", "Latest", "id"]] },
    { key: "failingSteps", title: "Steps that fail", empty: "No step failed", cols: [["nodeType", "Step type"], ["errorKind", "Kind"], ["failed", "Times", "int"]] },
    { key: "deadLetters", title: "Unresolved dead letters", sub: "As of now", empty: "No dead letter is waiting", cols: [["reason", "Reason"], ["diedAt", "When", "date"], ["executionId", "Execution", "id"]] },
    { key: "overdueStages", title: "Stages past their time", sub: "As of now", empty: "No open stage is past its time", cols: [["orderCode", "Order"], ["code", "Stage"], ["hoursOver", "Hours over", "hours"], ["lotStageId", "Record", "id"]] },
    { key: "lateShipments", title: "Late shipments", empty: "No late shipment in this period", cols: [["code", "Order"], ["promised", "Promised", "date"], ["shipped", "Shipped", "date"], ["daysLate", "Days late", "int"]] },
    { key: "failedDeliveries", title: "Failed deliveries to buyers", empty: "No delivery failed", cols: [["channel", "Channel"], ["error", "Error"], ["deliveryId", "Record", "id"]] },
  ],
};
/** Ids whose table is the heading of a row link. */
const LINK: Record<string, (v: string) => string | null> = { latestExecutionId: (v) => `/automation/executions/${v}`, executionId: (v) => `/automation/executions/${v}` };

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return day(d); };
const hours = (h: number | null | undefined) => (h === null || h === undefined ? dash : h >= 100 ? `${Math.round(h)} h` : `${Math.round(h * 10) / 10} h`);
const LABEL: Record<string, string> = { "auto.queue_wait_median": "Median queue waiting time" };
const label = (id: string) => METRIC_BY_ID[id]?.label ?? LABEL[id] ?? id;
const BASIS_NOTE: Record<MetricValue["basis"], string | null> = { exact: null, estimated: "Estimated", derived: "Derived from the plan" };

function show(v: unknown, fmt: Fmt = "text"): string {
  if (v === null || v === undefined || v === "") return dash;
  if (fmt === "id") return shortId(String(v));
  if (fmt === "date") { const s = String(v); return s.length > 10 ? relative(s) : s; }
  if (typeof v !== "number") return String(v);
  return fmt === "pct" ? percent(v) : fmt === "hours" ? hours(v) : fmt === "ms" ? duration(v) : fmt === "int" ? count(v) : count(Math.round(v * 10) / 10);
}
function value(m: MetricValue): string {
  if (m.value === null) return dash;
  return m.unit === "rate" ? percent(m.value) : m.unit === "ms" ? duration(m.value) : m.unit === "hours" ? hours(m.value) : m.unit === "days" ? `${Math.round(m.value * 10) / 10} d` : count(m.value);
}

export function IntelligencePage() {
  const { can } = useSession();
  const [view, setView] = useState<View>("automation"), [range, setRange] = useState<Range>("30"), [workflowId, setWorkflowId] = useState(""), [exact, setExact] = useState(false);
  const [custom, setCustom] = useState({ from: "", to: "" }), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const today = useMemo(() => day(new Date()), []);
  const query = useMemo(() => {
    if (range === "custom") return { from: custom.from || undefined, to: custom.to || undefined };
    return { from: addDays(today, -(RANGES[range] - 1)) };          // the company's own today ends the period (the server decides which day that is)
  }, [range, custom, today]);
  const wfs = useQuery<Page<WorkflowRow>>(view === "automation" ? "/workflows" : null, { limit: 100, includeArchived: true });
  const dashboard = useQuery<DashboardResponse>(view === "insights" ? null : `/analytics/dashboards/${view}`, { ...query, ...(view === "automation" && workflowId ? { workflowId } : {}), ...(view === "automation" && exact ? { exact: "1" } : {}) }, { poll: 120_000 });
  const findings = useQuery<{ period: { from: string; to: string; timezone: string }; computedAt: string; cached: boolean; insights: Insight[] }>(view === "insights" ? "/analytics/insights" : null, query);
  const active = view === "insights" ? findings : dashboard, d = dashboard.data, f = findings.data;
  const period = view === "insights" ? f?.period : d?.period;
  const refresh = async () => {
    setBusy(true); setProblem(null);
    try { await api.post("/analytics/refresh", { days: 45 }); active.reload(); } catch (e) { setProblem(errorText(e)); } finally { setBusy(false); }
  };
  const defs = d ? [...new Set(d.metrics.map((m) => m.id))].map((id) => METRIC_BY_ID[id]).filter((m): m is NonNullable<typeof m> => !!m) : [];
  return (
    <>
      <PageHeader title="Process intelligence" sub={SUBS[view]}>
        <Tabs label="Period" value={range} onChange={setRange} items={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["custom", "Dates"]]} />
        {can("analytics.manage") && <Button onClick={refresh} disabled={busy}><RefreshCw size={14} aria-hidden className={busy ? "animate-spin" : ""} /> {busy ? "Recounting…" : "Recount now"}</Button>}
      </PageHeader>
      <div className="mb-3 overflow-x-auto"><Tabs label="Dashboard" value={view} onChange={setView} items={VIEWS.map((v): [View, string] => [v, TITLES[v]])} /></div>
      {range === "custom" && (
        <div className="mb-3 flex flex-wrap items-end gap-3 text-[13px]">
          <label className="grid gap-1">From<input type="date" className="field" value={custom.from} max={custom.to || today} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
          <label className="grid gap-1">To<input type="date" className="field" value={custom.to} min={custom.from || undefined} max={today} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></label>
          <p className="max-w-[360px] text-muted">Whole days in your company&apos;s time zone, both ends included. At most a year.</p>
        </div>
      )}
      {view === "automation" && (
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <SelectField label="Workflow" value={workflowId} onChange={setWorkflowId} options={[["", "All workflows"], ...(wfs.data?.items ?? []).map((w): [string, string] => [w.id, w.name])]} />
          <label className="flex items-center gap-2 pb-2 text-[13px]"><input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} /> Exact medians (slower, up to 93 days)</label>
        </div>
      )}
      {problem && <p role="alert" className="mb-3 text-[13px] text-danger">{problem}</p>}
      <Freshness period={period} freshness={d?.freshness} computedAt={f?.computedAt} cached={f?.cached} insights={view === "insights"} />
      {active.error && !(view === "insights" ? f : d) ? <Panel><ErrorState error={active.error} onRetry={active.reload} /></Panel> : view === "insights" ? <Findings data={f} /> : (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Figures">
            {!d ? Array.from({ length: 4 }, (_, i) => <StatSkeleton key={i} />) : d.metrics.map((m) => (
              <Stat key={m.id} label={label(m.id)} value={value(m)} note={<>{m.value === null ? "No records" : `from ${count(m.n)} ${m.unit === "count" ? "records" : "records"}`}{BASIS_NOTE[m.basis] && <span className="ml-1.5 rounded-full bg-sunken px-1.5 py-0.5 text-[11px] font-semibold">{BASIS_NOTE[m.basis]}</span>}</>} />
            ))}
          </section>
          {d && Object.entries(d.series).map(([k, rows]) => <Series key={k} name={k} rows={rows} from={d.period.from} to={d.period.to} />)}
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {(TABLES[view] ?? []).map((t) => <Panel flush key={t.key} title={t.title} sub={t.sub}>{!d ? <SkeletonRows rows={3} cols={3} /> : <DataTable def={t} rows={d.tables[t.key] ?? []} />}</Panel>)}
          </div>
          {d && (
            <Panel title="How these are counted" sub={`${defs.length} definitions`} className="mt-4">
              <ul className="grid gap-3 text-[13px]">
                {defs.map((m) => (
                  <li key={m.id}><span className="font-semibold">{m.label}</span> <span className="text-muted">({m.basis}; from {m.source})</span><br />{m.formula}{m.caveat && <span className="block text-muted">{m.caveat}</span>}</li>
                ))}
                {d.notes.map((n, i) => <li key={`n${i}`} className="text-muted">{n}</li>)}
              </ul>
            </Panel>
          )}
        </>
      )}
    </>
  );
}

function Freshness({ period, freshness, computedAt, cached, insights }: { period?: { from: string; to: string; timezone: string }; freshness?: DashboardResponse["freshness"]; computedAt?: string; cached?: boolean; insights: boolean }) {
  if (!period) return null;
  return (
    <p className="mb-3 text-[13px] text-muted">
      {period.from} to {period.to}, days counted in {period.timezone}.{" "}
      {insights ? `Findings computed ${relative(computedAt)}${cached ? " (kept for a few minutes)" : ""}.` : freshness?.refreshedAt ? `Counted ${relative(freshness.refreshedAt)}${freshness.stale ? ", so it may be behind" : ""}.` : "Not counted yet."}
      {freshness?.includesToday && " Today is partial."}
    </p>
  );
}

function Series({ name, rows, from, to }: { name: string; rows: Record<string, unknown>[]; from: string; to: string }) {
  if (name === "perDay" && rows.length && "completed" in rows[0]) {
    const days = fillDays(rows as never, from, to);
    return <Panel title="Executions per day" className="mt-4">{days.every((x) => !x.total) ? <EmptyState title="No executions in this period" /> : <TrendChart days={days} />}</Panel>;
  }
  const keys = rows.length ? Object.keys(rows[0]).filter((k) => k !== "day") : [];
  const top = Math.max(1, ...rows.flatMap((r) => keys.map((k) => Number(r[k]) || 0)));
  const title = name === "lotsCompleted" ? "Lots finished per day" : "Per day";
  if (!rows.length || top === 1 && rows.every((r) => keys.every((k) => !Number(r[k])))) return <Panel title={title} className="mt-4"><EmptyState title="Nothing in this period" /></Panel>;
  return (
    <Panel title={title} className="mt-4" sub={keys.join(", ")}>
      <div role="img" aria-label={`${title}: ${keys.map((k) => `${k} ${rows.reduce((n, r) => n + (Number(r[k]) || 0), 0)}`).join(", ")}`} className="flex h-24 items-end gap-0.5">
        {rows.map((r) => <div key={String(r.day)} title={`${r.day}: ${keys.map((k) => `${k} ${r[k]}`).join(", ")}`} className="flex h-full flex-1 items-end gap-px">{keys.map((k, i) => <span key={k} className={`w-full rounded-t-sm ${i % 3 === 0 ? "bg-ok" : i % 3 === 1 ? "bg-danger" : "bg-muted"}`} style={{ height: `${Math.max(((Number(r[k]) || 0) / top) * 100, Number(r[k]) ? 3 : 0)}%` }} />)}</div>)}
      </div>
    </Panel>
  );
}

function DataTable({ def, rows }: { def: TableDef; rows: Record<string, unknown>[] }) {
  if (!rows.length) return <EmptyState title={def.empty} />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[14px]">
        <thead><tr>{def.cols.map(([, h], i) => <th key={h} className={`th ${i ? "text-right!" : ""}`}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>{def.cols.map(([f, , fmt], j) => {
            const text = show(r[f], fmt), href = LINK[f]?.(String(r[f] ?? ""));
            return <td key={f} className={`td ${j ? "text-right tabular-nums" : "max-w-[260px] truncate"}`}>{href && r[f] ? <Link href={href} className="font-medium underline-offset-2 hover:underline">{text}</Link> : text}</td>;
          })}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

const KIND: Record<Insight["kind"], string> = { delayed_stage: "Stage often late", repeated_failure: "Repeated failures", manual_intervention: "Needs people often", vendor_overdue: "Vendor recurring overdue", order_changes: "Order changed repeatedly" };
const subjectHref = (i: Insight): string | null => i.subject.type === "workflow" ? `/automation/builder?workflow=${i.subject.id}` : i.subject.type === "order" ? `/orders/${i.subject.id}` : null;

function Findings({ data }: { data: { insights: Insight[] } | null }) {
  if (!data) return <SkeletonRows rows={4} cols={2} />;
  if (!data.insights.length) return <Panel><EmptyState title="No finding in this period">A finding appears only when a rule is met by enough records. Nothing here means nothing met a rule.</EmptyState></Panel>;
  return (
    <ul className="grid gap-3" aria-label="Findings">
      {data.insights.map((i) => {
        const href = subjectHref(i);
        return (
          <li key={i.id}>
            <Panel title={KIND[i.kind]} sub={`${i.family === "automation" ? "Automation" : "Business process"} · ${i.basis}`}>
              <p className="text-[15px]">{href ? <Link href={href} className="font-semibold underline-offset-2 hover:underline">{i.subject.label}</Link> : <span className="font-semibold">{i.subject.label}</span>}: {i.finding}</p>
              <p className="mt-1 text-[12px] text-muted">Rule: {i.rule}</p>
              <details className="mt-2 text-[13px]">
                <summary className="cursor-pointer font-medium">Records behind it ({i.evidence.length}{i.count > i.evidence.length ? ` of ${count(i.count)}` : ""})</summary>
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {i.evidence.map((e) => { const h = recordHref(e), t = `${e.label ?? e.type.replace(/_/g, " ")} ${shortId(e.id)}`; return <li key={`${e.type}${e.id}`}>{h ? <Link href={h} className="rounded-full bg-sunken px-2 py-0.5 hover:underline">{t}</Link> : <span title={e.id} className="rounded-full bg-sunken px-2 py-0.5">{t}</span>}</li>; })}
                </ul>
                {i.count > i.evidence.length && <p className="mt-1.5 text-muted">Showing the {i.evidence.length} most recent of {count(i.count)}.</p>}
              </details>
            </Panel>
          </li>
        );
      })}
    </ul>
  );
}
