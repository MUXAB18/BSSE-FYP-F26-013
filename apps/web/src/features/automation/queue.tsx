"use client";

import { useState, type FormEvent } from "react";
import { DataTable, EmptyState, ErrorState, RowMenu, SelectField, Stat, StatSkeleton, StatusBadge, Toolbar, type Column } from "@/components/automation/kit";
import { Button, Field, Modal, PageHeader, Panel, Tabs } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { useLive } from "@/lib/automation/live";
import { count, dash, dateTime, duration, relative, shortId } from "@/lib/automation/format";
import { errorText, useCursorList, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { DeadLetterRow, JobRow, Queue, WorkerRow, Workers } from "@/lib/automation/types";

/** Queue and workers, refreshed every few seconds from the database: jobs by state, how long the oldest has waited, who is working, and what died. */
export function QueuePage() {
  const live = useLive();
  const { can } = useSession();
  const allowed = can("operations.read");
  const queue = useQuery<Queue>(allowed ? "/queue" : null, undefined, { poll: 5000 }), workers = useQuery<Workers>(allowed ? "/workers" : null, undefined, { poll: 5000 });
  const q = queue.data, j = q?.jobs ?? {};
  const [tab, setTab] = useState<"jobs" | "dead">("jobs");
  const refreshing = queue.refreshing || workers.refreshing;
  if (!allowed) return (<><PageHeader title="Queue & workers" /><Panel><EmptyState title="Your role cannot see the queue">Ask a company owner or manager for access.</EmptyState></Panel></>);
  return (
    <>
      <PageHeader title="Queue & workers" sub={refreshing ? "Updating…" : q ? `Updated ${relative(q.at)} · ${live ? "updates when something changes" : "refreshes every 5 s"}` : undefined} />
      {queue.error && !q ? <Panel><ErrorState error={queue.error} onRetry={queue.reload} /></Panel> : (
        <section aria-label="Queue" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {!q ? Array.from({ length: 6 }, (_, i) => <StatSkeleton key={i} />) : <>
            <Stat label="Active jobs" value={count(j.RUNNING ?? 0)} note="running now" />
            <Stat label="Pending jobs" value={count(j.QUEUED ?? 0)} note="waiting for a worker" />
            <Stat label="Failed jobs" value={count(j.DEAD ?? 0)} note="gave up after retries" tone={j.DEAD ? "danger" : undefined} />
            <Stat label="Queue latency" value={q.oldestWaitingMs ? duration(q.oldestWaitingMs) : "0 s"} note="oldest waiting job" tone={q.oldestWaitingMs > 60_000 ? "warn" : undefined} />
            <Stat label="Dead letters" value={count(q.unresolvedDeadLetters)} note="unresolved" tone={q.unresolvedDeadLetters ? "danger" : undefined} />
            <Stat label="Retry activity" value={count(q.retryingJobs)} note="jobs waiting to retry" tone={q.retryingJobs ? "warn" : undefined} />
          </>}
        </section>
      )}

      <Panel flush title="Workers" sub={workers.data ? lastShortRun(workers.data) ?? `${workers.data.summary.alive} of ${workers.data.summary.total} reporting · ${workers.data.summary.inFlight} of ${workers.data.summary.capacity} slots busy. Workers serve every company, so this is platform-wide.` : "Platform-wide: workers serve every company"} className="mt-4">
        <WorkerTable q={workers} />
      </Panel>

      <div className="mt-4">
        <div className="mb-3"><Tabs label="Queue view" value={tab} onChange={setTab} items={[["jobs", "Jobs"], ["dead", `Dead letters${q?.unresolvedDeadLetters ? ` (${q.unresolvedDeadLetters})` : ""}`]]} /></div>
        <Panel flush>{tab === "jobs" ? <Jobs /> : <DeadLetters canResolve={can("operations.manage")} onChanged={queue.reload} />}</Panel>
      </div>
    </>
  );
}

/** On a host with no always-on worker, the panel says when work last ran instead of counting workers. */
function lastShortRun(w: Workers): string | null {
  const run = w.summary.total === 0 ? w.items.find((x) => x.id === "short-runs") : undefined;
  if (!run?.lastHeartbeatAt) return null;
  return `No always-on worker. Last short run ${relative(run.lastHeartbeatAt)}: ${count(run.claimedTotal)} job${run.claimedTotal === 1 ? "" : "s"}, ${count(run.failedTotal)} failed. The row below shows that run.`;
}

function WorkerTable({ q }: { q: ReturnType<typeof useQuery<Workers>> }) {
  const cols: Column<WorkerRow>[] = [
    { key: "id", header: "Worker", cell: (w) => <span className="font-mono text-[13px]" title={w.id}>{w.id.slice(-22)}</span> },
    { key: "status", header: "Status", cell: (w) => <StatusBadge status={w.status} label={w.id === "short-runs" ? "Short run" : undefined} /> },
    { key: "load", header: "Load", cell: (w) => <span className="tabular-nums">{w.inFlight}/{w.concurrency}</span> },
    { key: "done", header: "Done / failed", hideBelow: "md", cell: (w) => <span className="tabular-nums">{count(w.succeededTotal)} / <span className={w.failedTotal ? "text-danger-ink" : ""}>{count(w.failedTotal)}</span></span> },
    { key: "hb", header: "Heartbeat", cell: (w) => <span className={w.alive || w.id === "short-runs" ? "" : "text-danger-ink"} title={dateTime(w.lastHeartbeatAt)}>{relative(w.lastHeartbeatAt)}</span> },
    { key: "up", header: "Started", hideBelow: "lg", cell: (w) => relative(w.startedAt) },
    { key: "err", header: "Last error", hideBelow: "lg", cell: (w) => (w.lastError ? <span className="block max-w-[220px] truncate text-danger-ink" title={w.lastError}>{w.lastError}</span> : <span className="text-muted">{dash}</span>) },
  ];
  return <DataTable caption="Workers" columns={cols} rowKey={(w) => w.id} rows={{ items: q.data?.items ?? [], loading: q.loading, error: q.error, reload: q.reload }}
    empty={<EmptyState title="No always-on worker">On the live site, work runs in short bursts right after a change and when the timer calls, so there is nothing to start. On your computer, start one with <code className="font-mono">npm run dev:flow-worker</code>.</EmptyState>} />;
}

const JOB_STATUS: [string, string][] = [["", "Any state"], ["QUEUED", "Queued"], ["RUNNING", "Running"], ["RETRYING", "Retrying"], ["COMPLETED", "Completed"], ["DEAD", "Failed (dead)"], ["CANCELLED", "Cancelled"]];
function Jobs() {
  const [status, setStatus] = useState("");
  const list = useCursorList<JobRow>("/queue/jobs", { limit: 15, status: status || undefined }, { poll: 5000 });
  const cols: Column<JobRow>[] = [
    { key: "id", header: "Job", cell: (r) => <span className="font-mono text-[13px]">{shortId(r.id)}</span> },
    { key: "kind", header: "Kind", cell: (r) => r.kind, hideBelow: "md" },
    { key: "status", header: "State", cell: (r) => <StatusBadge status={r.status} /> },
    { key: "att", header: "Attempts", cell: (r) => <span className="tabular-nums">{r.attempts}/{r.maxAttempts}</span> },
    { key: "exec", header: "Execution", hideBelow: "sm", cell: (r) => r.executionId ? <a href={`/automation/executions/${r.executionId}`} className="font-mono text-[13px] hover:underline">{shortId(r.executionId)}</a> : dash },
    { key: "created", header: "Created", hideBelow: "sm", cell: (r) => relative(r.createdAt) },
    { key: "err", header: "Last error", hideBelow: "lg", cell: (r) => (r.lastError ? <span className="block max-w-[260px] truncate text-danger-ink" title={r.lastError}>{r.lastError}</span> : dash) },
  ];
  return <><div className="pt-4"><Toolbar><SelectField label="Job state" value={status} onChange={setStatus} options={JOB_STATUS} /></Toolbar></div>
    <DataTable caption="Jobs" columns={cols} list={list} rowKey={(r) => r.id} empty={<EmptyState title={status ? "No jobs in this state" : "The queue has no jobs yet"} />} /></>;
}

function DeadLetters({ canResolve, onChanged }: { canResolve: boolean; onChanged: () => void }) {
  const [resolved, setResolved] = useState("false"), [target, setTarget] = useState<DeadLetterRow | null>(null);
  const list = useCursorList<DeadLetterRow>("/queue/dead-letters", { limit: 15, resolved }, { poll: 10_000 });
  const cols: Column<DeadLetterRow>[] = [
    { key: "id", header: "Dead letter", cell: (d) => <span className="font-mono text-[13px]">{shortId(d.id)}</span> },
    { key: "reason", header: "Reason", cell: (d) => <span className="block max-w-[260px] truncate" title={d.reason}>{d.reason}</span> },
    { key: "error", header: "Error", hideBelow: "md", cell: (d) => (d.error ? <span className="block max-w-[260px] truncate text-danger-ink" title={d.error}>{d.error}</span> : dash) },
    { key: "died", header: "Died", hideBelow: "sm", cell: (d) => relative(d.diedAt) },
    { key: "state", header: "State", cell: (d) => (d.resolvedAt ? <span title={d.resolution ?? ""}><StatusBadge status="RESOLVED" /></span> : <StatusBadge status="PENDING" label="Needs attention" />) },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (d) => <RowMenu label={`Actions for dead letter ${shortId(d.id)}`} items={[{ label: "Mark as resolved", hidden: !canResolve || !!d.resolvedAt, onSelect: () => setTarget(d) }]} /> },
  ];
  return <>
    <div className="pt-4"><Toolbar><SelectField label="Show" value={resolved} onChange={setResolved} options={[["false", "Needs attention"], ["true", "Resolved"]]} /></Toolbar></div>
    <DataTable caption="Dead letters" columns={cols} list={list} rowKey={(d) => d.id} empty={<EmptyState title={resolved === "true" ? "Nothing has been resolved yet" : "No dead letters"}>Jobs that fail every retry land here so nothing is lost silently.</EmptyState>} />
    {target && <ResolveDialog d={target} onClose={() => setTarget(null)} onDone={() => { setTarget(null); list.reload(); onChanged(); }} />}
  </>;
}

function ResolveDialog({ d, onClose, onDone }: { d: DeadLetterRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState(""), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!note.trim()) { setErr("Say what was done, so the record explains itself."); return; }
    setBusy(true); setErr(null);
    try { await api.post(`/queue/dead-letters/${d.id}/resolve`, { resolution: note.trim() }); toast.ok("Marked as resolved"); onDone(); } catch (x) { setErr(errorText(x)); setBusy(false); }
  };
  return (
    <Modal title="Resolve dead letter" onClose={onClose}>
      <form noValidate onSubmit={submit} className="space-y-4">
        <p className="text-[14px] text-muted">{d.reason}{d.error ? `: ${d.error}` : ""}</p>
        <p className="text-[13px] text-muted">This records that someone dealt with it. It does not run the job again.</p>
        <Field label="What was done">{(p) => <textarea {...p} rows={3} maxLength={500} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Mark as resolved</Button></div>
      </form>
    </Modal>
  );
}
