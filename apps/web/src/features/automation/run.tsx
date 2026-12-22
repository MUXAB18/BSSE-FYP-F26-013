"use client";

import { useState } from "react";
import { Confirm, DataTable, DateField, EmptyState, ErrorState, RowMenu, SelectField, SkeletonRows, StatusBadge, Toolbar, type Column } from "@/components/automation/kit";
import { Button, Modal, PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, dateTime, duration, endOfDayIso, relative, shortDateTime, shortId, startOfDayIso, titleCase } from "@/lib/automation/format";
import { useCursorList, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { EventDetail, EventRow, ScheduleRow, ScheduleRun, TriggerRow } from "@/lib/automation/types";
import { Json } from "./executions";
import { TRIGGER_LABEL, TRIGGER_OPTIONS } from "./shared";

/** Triggers: what starts each workflow. Switch them on and off, and rotate a webhook's secret or address. */
export function TriggersPage() {
  const { can } = useSession(), toast = useToast();
  const [kind, setKind] = useState(""), [enabled, setEnabled] = useState("");
  const [reveal, setReveal] = useState<{ title: string; label: string; value: string; note?: string } | null>(null), [confirm, setConfirm] = useState<{ t: TriggerRow; what: "secret" | "url" } | null>(null);
  const list = useCursorList<TriggerRow>("/flow-triggers", { limit: 20, kind: kind || undefined, enabled: enabled || undefined });
  const toggle = async (t: TriggerRow) => {
    try { await api.post(`/flow-triggers/${t.id}/${t.enabled ? "disable" : "enable"}`, {}); toast.ok(t.enabled ? "Trigger switched off" : "Trigger switched on"); list.reload(); } catch (e) { toast.fail(e instanceof Error ? e.message : "Could not change the trigger"); }
  };
  const cols: Column<TriggerRow>[] = [
    { key: "wf", header: "Workflow", cell: (t) => <span><span className="font-semibold">{t.workflowName}</span><span className="ml-1.5 text-[12px] text-muted">v{t.versionNo}{t.current ? "" : " (older version)"}</span></span> },
    { key: "kind", header: "Type", cell: (t) => TRIGGER_LABEL[t.kind] },
    { key: "detail", header: "Starts on", hideBelow: "md", cell: (t) => t.topic ?? (t.schedule ? `${titleCase(t.schedule.kind)} schedule${t.schedule.nextFireAt ? `, next ${shortDateTime(t.schedule.nextFireAt)}` : ""}` : t.webhook ? `Webhook call (limit ${t.webhook.ratePerMinute}/min)` : t.kind === "MANUAL" ? "A person pressing Run" : dash) },
    { key: "last", header: "Last fired", hideBelow: "sm", cell: (t) => relative(t.lastFiredAt) },
    { key: "on", header: "Switched on", cell: (t) => <button type="button" role="switch" aria-checked={t.enabled} aria-label={`${t.workflowName} trigger`} disabled={!can("workflows.publish")} onClick={() => void toggle(t)} className={`relative h-6 w-11 rounded-full transition-colors disabled:opacity-50 ${t.enabled ? "bg-ok" : "bg-field/50"}`}><span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${t.enabled ? "translate-x-5" : ""}`} /></button> },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (t) => <RowMenu label={`Actions for ${t.workflowName} trigger`} items={[
      { label: "Rotate webhook secret", hidden: t.kind !== "WEBHOOK" || !can("integrations.manage"), onSelect: () => setConfirm({ t, what: "secret" }) },
      { label: "Rotate webhook address", hidden: t.kind !== "WEBHOOK" || !can("integrations.manage"), onSelect: () => setConfirm({ t, what: "url" }) }] } />,
    },
  ];
  return (
    <>
      <PageHeader title="Triggers" sub="What starts each workflow" />
      <Panel flush>
        <div className="pt-4"><Toolbar><SelectField label="Type" value={kind} onChange={setKind} options={TRIGGER_OPTIONS} /><SelectField label="State" value={enabled} onChange={setEnabled} options={[["", "On or off"], ["true", "Switched on"], ["false", "Switched off"]]} /></Toolbar></div>
        <DataTable caption="Triggers" columns={cols} list={list} rowKey={(t) => t.id} empty={<EmptyState title="No triggers">Triggers are created when a workflow with a trigger node is activated.</EmptyState>} />
      </Panel>
      {confirm && <Confirm title={confirm.what === "secret" ? "Rotate the webhook secret?" : "Rotate the webhook address?"} confirm="Rotate" danger onClose={() => setConfirm(null)} onConfirm={async () => {
        if (confirm.what === "secret") { const r = await api.post<{ secret: string; previousSecretValidUntil: string | null }>(`/flow-triggers/${confirm.t.id}/rotate-secret`, {}); setReveal({ title: "New webhook secret", label: "Secret", value: r.secret, note: r.previousSecretValidUntil ? `The old secret keeps working until ${dateTime(r.previousSecretValidUntil)}.` : "The old secret stops working now." }); }
        else { const r = await api.post<{ url: string }>(`/flow-triggers/${confirm.t.id}/rotate-url`, {}); setReveal({ title: "New webhook address", label: "Address", value: r.url, note: "The old address stops working now." }); }
        list.reload();
      }}>Anything that calls this webhook must be updated with the new {confirm.what === "secret" ? "secret" : "address"}. It is shown once and cannot be looked up again.</Confirm>}
      {reveal && <Modal title={reveal.title} onClose={() => setReveal(null)}>
        <p className="text-[13px] text-muted">Copy it now. It is not stored where it can be shown again.</p>
        <label className="mt-3 block text-[13px] font-medium">{reveal.label}<input readOnly value={reveal.value} onFocus={(e) => e.currentTarget.select()} className="field mt-1 font-mono text-[13px]" /></label>
        {reveal.note && <p className="mt-2 text-[13px] text-muted">{reveal.note}</p>}
        <div className="mt-4 flex justify-end gap-2"><Button onClick={() => void navigator.clipboard?.writeText(reveal.value).then(() => toast.ok("Copied"))}>Copy</Button><Button variant="primary" onClick={() => setReveal(null)}>Done</Button></div>
      </Modal>}
    </>
  );
}

/** Schedules: the clock-driven triggers, with when each fires next and what happened the last times. */
export function SchedulesPage() {
  const { can } = useSession(), toast = useToast();
  const q = useQuery<ScheduleRow[]>("/flow-schedules", undefined, { poll: 30_000 });
  const [hist, setHist] = useState<ScheduleRow | null>(null);
  const act = async (s: ScheduleRow, what: "pause" | "resume") => { try { await api.post(`/flow-schedules/${s.id}/${what}`, {}); toast.ok(what === "pause" ? "Schedule paused" : "Schedule resumed"); q.reload(); } catch (e) { toast.fail(e instanceof Error ? e.message : "Could not change the schedule"); } };
  const rows = [...(q.data ?? [])].sort((a, b) => (a.nextFireAt ?? "9").localeCompare(b.nextFireAt ?? "9"));
  const state = (s: ScheduleRow) => (s.completed ? "ARCHIVED" : s.paused ? "PAUSED" : s.enabled ? "ACTIVE" : "DRAFT");
  const cols: Column<ScheduleRow>[] = [
    { key: "wf", header: "Workflow", cell: (s) => <span className="font-semibold">{s.workflowName ?? shortId(s.workflowId)}</span> },
    { key: "when", header: "Repeats", cell: (s) => <span>{s.cron ? <code className="font-mono text-[13px]">{s.cron}</code> : titleCase(s.kind)}<span className="ml-1.5 text-[12px] text-muted">{s.timezone}</span></span> },
    { key: "next", header: "Next run", cell: (s) => (s.nextFireAt ? <span title={dateTime(s.nextFireAt)}>{shortDateTime(s.nextFireAt)} <span className="text-[12px] text-muted">{relative(s.nextFireAt)}</span></span> : dash) },
    { key: "last", header: "Last run", hideBelow: "md", cell: (s) => relative(s.lastFiredAt) },
    { key: "state", header: "State", cell: (s) => <StatusBadge status={state(s)} label={s.completed ? "Finished" : s.paused ? "Paused" : s.enabled ? "Running" : "Switched off"} /> },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (s) => <RowMenu label={`Actions for ${s.workflowName ?? "schedule"}`} items={[
      { label: "Run history", onSelect: () => setHist(s) },
      { label: "Pause", hidden: !can("workflows.publish") || s.paused || s.completed, onSelect: () => void act(s, "pause") },
      { label: "Resume", hidden: !can("workflows.publish") || !s.paused || s.completed, onSelect: () => void act(s, "resume") }] } /> },
  ];
  return (
    <>
      <PageHeader title="Schedules" sub="Time-based triggers, soonest first" />
      <Panel flush><DataTable caption="Schedules" columns={cols} rowKey={(s) => s.id} rows={{ items: rows, loading: q.loading, error: q.error, reload: q.reload }} empty={<EmptyState title="No schedules">Activate a workflow with a schedule trigger and it appears here.</EmptyState>} /></Panel>
      {hist && <History s={hist} onClose={() => setHist(null)} />}
    </>
  );
}
function History({ s, onClose }: { s: ScheduleRow; onClose: () => void }) {
  const list = useCursorList<ScheduleRun>(`/flow-schedules/${s.id}/history`, { limit: 10 });
  const cols: Column<ScheduleRun>[] = [
    { key: "at", header: "Due", cell: (h) => dateTime(h.fireAt) }, { key: "st", header: "Result", cell: (h) => <StatusBadge status={h.status} /> },
    { key: "late", header: "Late by", hideBelow: "sm", cell: (h) => (h.lateMs === null ? dash : duration(h.lateMs)) },
    { key: "ex", header: "Execution", cell: (h) => (h.executionId ? <a href={`/automationengine/executions/${h.executionId}`} className="font-mono text-[13px] hover:underline">{shortId(h.executionId)}</a> : <span className="text-muted">{h.note ?? dash}</span>) },
  ];
  return <Modal title={`Run history: ${s.workflowName ?? "schedule"}`} onClose={onClose} wide><DataTable caption="Schedule run history" columns={cols} list={list} rowKey={(h) => h.fireAt} empty={<EmptyState title="Has not fired yet" />} /></Modal>;
}

/** Events: the business events the platform received, and what each one set off. */
export function EventsPage() {
  const [status, setStatus] = useState(""), [type, setType] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState(""), [open, setOpen] = useState<string | null>(null);
  const catalog = useQuery<{ events?: { type: string }[] } | { type: string }[]>("/event-catalog");
  const types = Array.isArray(catalog.data) ? catalog.data : (catalog.data?.events ?? []);
  const list = useCursorList<EventRow>("/flow-events", { limit: 20, status: status || undefined, type: type || undefined, from: from ? startOfDayIso(from) : undefined, to: to ? endOfDayIso(to) : undefined }, { poll: 15_000 });
  const cols: Column<EventRow>[] = [
    { key: "type", header: "Event", cell: (e) => <span className="font-semibold">{e.type}</span> },
    { key: "status", header: "Status", cell: (e) => <StatusBadge status={e.status} /> },
    { key: "about", header: "About", hideBelow: "md", cell: (e) => (e.entity ? `${e.entity}${e.entityId ? ` ${shortId(e.entityId)}` : ""}` : dash) },
    { key: "recv", header: "Received", hideBelow: "sm", cell: (e) => <span title={dateTime(e.receivedAt)}>{relative(e.receivedAt)}</span> },
    { key: "err", header: "Problem", hideBelow: "lg", cell: (e) => (e.lastError ? <span className="block max-w-[260px] truncate text-danger-ink" title={e.lastError}>{e.lastError}</span> : dash) },
  ];
  return (
    <>
      <PageHeader title="Events" sub="Business events the platform has received" />
      <Panel flush>
        <div className="pt-4"><Toolbar>
          <SelectField label="Status" value={status} onChange={setStatus} options={[["", "Any status"], ["RECEIVED", "Received"], ["MATCHED", "Matched"], ["PROCESSED", "Processed"], ["FAILED", "Failed"], ["IGNORED", "Ignored"]]} />
          <SelectField label="Event type" value={type} onChange={setType} options={[["", "Any event"], ...types.map((t): [string, string] => [t.type, t.type])]} />
          <DateField label="From" value={from} onChange={setFrom} /><DateField label="To" value={to} onChange={setTo} />
        </Toolbar></div>
        <DataTable caption="Events" columns={cols} list={list} rowKey={(e) => e.id} onRow={(e) => setOpen(e.id)} empty={<EmptyState title="No events">Events appear when something happens, such as an order being confirmed.</EmptyState>} />
      </Panel>
      {open && <EventModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
function EventModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery<EventDetail>(`/flow-events/${id}`);
  const e = q.data;
  return (
    <Modal title={e?.type ?? "Event"} onClose={onClose} wide>
      {q.error ? <ErrorState compact error={q.error} onRetry={q.reload} /> : !e ? <SkeletonRows rows={3} cols={2} /> : (
        <div className="space-y-4 text-[14px]">
          <p className="flex flex-wrap items-center gap-2"><StatusBadge status={e.status} /><span className="text-muted">received {dateTime(e.receivedAt)}</span></p>
          {e.lastError && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-danger-ink">{e.lastError}</p>}
          <div><h3 className="mb-1 text-[13px] font-semibold">What it set off</h3>
            {e.deliveries.length ? <ul className="space-y-1">{e.deliveries.map((d) => <li key={d.triggerId} className="flex flex-wrap items-center gap-2 rounded-field bg-sunken px-3 py-2"><b>{d.workflowName}</b><StatusBadge status={d.status} />{d.executionId && <a href={`/automationengine/executions/${d.executionId}`} className="font-semibold hover:underline">View run</a>}{d.lastError && <span className="text-danger-ink">{d.lastError}</span>}</li>)}</ul> : <p className="text-muted">No workflow was waiting for this event.</p>}</div>
          <div><h3 className="mb-1 text-[13px] font-semibold">Payload</h3><Json value={e.payload} /></div>
        </div>
      )}
    </Modal>
  );
}
