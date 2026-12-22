"use client";

import { CircleAlert, RotateCcw, Square } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Confirm, DataTable, DateField, EmptyState, ErrorState, Pager, SearchField, SelectField, Skeleton, SkeletonRows, StatusBadge, Toolbar, type Column } from "@/components/automation/kit";
import { Button, Modal, PageHeader, Panel, Pill } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, dateTime, duration, endOfDayIso, relative, shortDateTime, shortId, startOfDayIso } from "@/lib/automation/format";
import { useCursorList, useDebounced, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { ExecutionDetail, ExecutionRow, LogLine, NodeDetail, Page, WorkflowRow } from "@/lib/automation/types";
import { EXECUTION_STATUS_OPTIONS, TRIGGER_LABEL, TRIGGER_OPTIONS, useGo } from "./shared";

/** The execution explorer: every run of every workflow, searchable and filterable, each row opening the full record. */
export function ExecutionsPage() {
  const go = useGo(), params = useSearchParams();
  const [search, setSearch] = useState(""), [status, setStatus] = useState(""), [trigger, setTrigger] = useState("");
  const [workflowId, setWorkflowId] = useState(params.get("workflowId") ?? ""), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const q = useDebounced(search);
  const workflows = useQuery<Page<WorkflowRow>>("/workflows", { limit: 100, status: undefined, includeArchived: true });
  const list = useCursorList<ExecutionRow>("/executions", { limit: 20, q: q || undefined, status: status || undefined, triggerKind: trigger || undefined, workflowId: workflowId || undefined, from: from ? startOfDayIso(from) : undefined, to: to ? endOfDayIso(to) : undefined }, { poll: 15_000 });
  const filtered = !!(q || status || trigger || workflowId || from || to);
  const columns: Column<ExecutionRow>[] = [
    { key: "id", header: "Execution", cell: (e) => <span className="font-mono text-[13px]" title={e.id}>{shortId(e.id)}</span> },
    { key: "wf", header: "Workflow", cell: (e) => <span className="font-medium">{e.workflowName ?? dash}<span className="ml-1.5 text-[12px] font-normal text-muted">v{e.versionNo}</span></span>, className: "max-w-[240px] truncate" },
    { key: "trigger", header: "Trigger", hideBelow: "md", cell: (e) => <span className="flex items-center gap-2">{TRIGGER_LABEL[e.triggerKind]}{e.shadow && <Pill tone="info">Rehearsal</Pill>}</span> },
    { key: "status", header: "Status", cell: (e) => <StatusBadge status={e.status} /> },
    { key: "start", header: "Started", hideBelow: "sm", cell: (e) => <span title={dateTime(e.startedAt ?? e.createdAt)}>{shortDateTime(e.startedAt ?? e.createdAt)}</span> },
    { key: "dur", header: "Duration", hideBelow: "sm", cell: (e) => <span className="tabular-nums">{duration(e.durationMs)}</span> },
    { key: "err", header: "Error", cell: (e) => e.error ? <span className="flex max-w-[220px] items-center gap-1.5 text-danger-ink" title={e.error}><CircleAlert size={15} aria-label="Has an error" className="shrink-0" /><span className="truncate text-[13px]">{e.error}</span></span> : <span className="text-muted" aria-label="No error">{dash}</span> },
  ];
  return (
    <>
      <PageHeader title="Executions" sub="Every run, newest first" />
      <Panel flush>
        <div className="pt-4"><Toolbar>
          <SearchField value={search} onChange={setSearch} placeholder="Workflow name or execution ID" label="Search executions by workflow name or full execution ID" />
          <SelectField label="Status" value={status} onChange={setStatus} options={EXECUTION_STATUS_OPTIONS} />
          <SelectField label="Workflow" value={workflowId} onChange={setWorkflowId} options={[["", "All workflows"], ...(workflows.data?.items ?? []).map((w): [string, string] => [w.id, w.name])]} />
          <SelectField label="Trigger" value={trigger} onChange={setTrigger} options={TRIGGER_OPTIONS} />
          <DateField label="From" value={from} onChange={setFrom} /><DateField label="To" value={to} onChange={setTo} />
          {filtered && <Button variant="ghost" onClick={() => { setSearch(""); setStatus(""); setTrigger(""); setWorkflowId(""); setFrom(""); setTo(""); }}>Clear filters</Button>}
        </Toolbar></div>
        <DataTable caption="Executions" columns={columns} list={list} rowKey={(e) => e.id} onRow={(e) => go(`/automationengine/executions/${e.id}`)}
          empty={filtered ? <EmptyState title="No executions match">Try a wider date range or clear a filter.</EmptyState> : <EmptyState title="No executions yet">Runs appear here as soon as a workflow starts.</EmptyState>} />
      </Panel>
    </>
  );
}

/** One execution: what it was, how each node went, and the controls to stop or repeat it. */
export function ExecutionDetailPage({ id }: { id: string }) {
  const { can } = useSession(), toast = useToast(), go = useGo();
  const ex = useQuery<ExecutionDetail>(`/executions/${id}`, undefined, { poll: 5_000 });
  const [node, setNode] = useState<string | null>(null), [dialog, setDialog] = useState<"cancel" | "replay" | null>(null);
  const e = ex.data;
  const live = e && ["PENDING", "QUEUED", "RUNNING", "WAITING_APPROVAL", "RETRYING"].includes(e.status);
  if (ex.error && !e) return <><PageHeader title="Execution" /><Panel><ErrorState error={ex.error} onRetry={ex.reload} /></Panel></>;
  return (
    <>
      <PageHeader title={e ? `Execution ${shortId(e.id)}` : "Execution"} sub={e?.workflowName ?? undefined}>
        <Link href="/automationengine/executions" className="text-[13px] font-semibold hover:underline">All executions</Link>
        {e && can("workflows.run") && live && <Button variant="danger" onClick={() => setDialog("cancel")}><Square size={14} aria-hidden />Cancel run</Button>}
        {e && can("workflows.run") && <Button onClick={() => setDialog("replay")}><RotateCcw size={14} aria-hidden />Replay</Button>}
      </PageHeader>
      {!e ? <Panel><SkeletonRows rows={5} cols={3} /></Panel> : (
        <div className="space-y-4">
          <Panel>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-[14px] md:grid-cols-4">
              <Fact label="Status"><StatusBadge status={e.status} />{e.shadow && <span className="ml-2"><Pill tone="info">Rehearsal</Pill></span>}</Fact>
              <Fact label="Workflow"><Link href={`/automationengine/builder?workflow=${e.workflowId}`} className="font-medium hover:underline">{e.workflowName}</Link> <span className="text-muted">v{e.versionNo}</span></Fact>
              <Fact label="Trigger">{TRIGGER_LABEL[e.triggerKind]}</Fact>
              <Fact label="Duration">{duration(e.durationMs)}</Fact>
              <Fact label="Created">{dateTime(e.createdAt)}</Fact>
              <Fact label="Started">{dateTime(e.startedAt)}</Fact>
              <Fact label="Finished">{dateTime(e.finishedAt)}</Fact>
              <Fact label="Correlation"><span className="font-mono text-[13px] break-all">{e.correlationId ?? dash}</span></Fact>
            </dl>
            {e.error && <p role="alert" className="mt-4 rounded-field bg-danger-soft px-3 py-2 text-[14px] text-danger-ink"><b>Error: </b>{e.error}</p>}
          </Panel>
          <Panel flush title="Nodes" sub="In the order the workflow plans them. Open one for its input, output and attempts.">
            <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-[14px]"><caption className="sr-only">Nodes of this execution</caption>
              <thead><tr><th className="th">Node</th><th className="th">Type</th><th className="th">Status</th><th className="th max-sm:hidden">Attempt</th><th className="th max-sm:hidden">Duration</th></tr></thead>
              <tbody>{e.nodes.map((n) => (
                <tr key={n.id} className="hover:bg-sunken/70"><td className="td"><button type="button" onClick={() => setNode(n.id)} className="font-semibold hover:underline">{n.id}</button></td>
                  <td className="td font-mono text-[13px]">{n.type}</td><td className="td"><StatusBadge status={n.status} /></td><td className="td tabular-nums max-sm:hidden">{n.attempt}</td>
                  <td className="td tabular-nums max-sm:hidden">{n.startedAt && n.finishedAt ? duration(new Date(n.finishedAt).getTime() - new Date(n.startedAt).getTime()) : dash}</td></tr>))}</tbody></table></div>
            {!e.nodes.length && <EmptyState title="No nodes have run yet" />}
          </Panel>
          {e.approvals.length > 0 && (
            <Panel title="Approvals" sub="Waiting on a person">
              <ul>{e.approvals.map((a) => <li key={a.id} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0"><span className="flex-1">{a.title}</span><StatusBadge status={a.status} /><Link href="/automationengine/approvals" className="text-[13px] font-semibold hover:underline">Open</Link></li>)}</ul>
            </Panel>
          )}
          <Logs executionId={id} />
          <div className="grid gap-4 md:grid-cols-2">
            <Panel title="Input"><Json value={e.input} /></Panel>
            <Panel title="Output"><Json value={e.output} /></Panel>
          </div>
        </div>
      )}
      {node && <NodeModal executionId={id} nodeKey={node} onClose={() => setNode(null)} />}
      {dialog === "cancel" && <Confirm title="Cancel this run?" confirm="Cancel run" danger onClose={() => setDialog(null)} onConfirm={async () => { await api.post(`/executions/${id}/cancel`, {}); toast.ok("Run cancelled"); ex.reload(); }}>Nodes that have not started will not run. Work already done is kept and stays in the history.</Confirm>}
      {dialog === "replay" && <Confirm title="Replay this run?" confirm="Replay" onClose={() => setDialog(null)} onConfirm={async () => { const r = await api.post<{ executionId: string }>(`/executions/${id}/replay`, {}); toast.ok("Replay started"); go(`/automationengine/executions/${r.executionId}`); }}>
        This starts a new run with the same input on the same version. The original stays as it is. Anything the workflow sends or changes will happen again.</Confirm>}
    </>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="min-w-0"><dt className="text-[13px] text-muted">{label}</dt><dd className="mt-0.5">{children}</dd></div>;
export function Json({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <p className="text-[13px] text-muted">Nothing recorded</p>;
  return <pre className="max-h-72 overflow-auto rounded-field bg-sunken p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</pre>;
}

function Logs({ executionId }: { executionId: string }) {
  const [level, setLevel] = useState("");
  const [after, setAfter] = useState<number[]>([0]);
  const cur = after[after.length - 1];
  const q = useQuery<{ items: LogLine[]; next: number | null }>(`/executions/${executionId}/logs`, { limit: 50, after: cur, level: level || undefined }, { poll: after.length === 1 ? 5000 : undefined });
  const list = { items: q.data?.items ?? [], loading: q.loading, refreshing: q.refreshing, page: after.length, hasPrev: after.length > 1, hasNext: !!q.data?.next, next: () => q.data?.next && setAfter([...after, q.data.next]), prev: () => setAfter(after.slice(0, -1)) };
  return (
    <Panel flush title="Log" action={<SelectField label="Level" value={level} onChange={(v) => { setLevel(v); setAfter([0]); }} options={[["", "All levels"], ["INFO", "Info"], ["WARN", "Warnings"], ["ERROR", "Errors"], ["DEBUG", "Debug"]]} />}>
      {q.error && !q.data ? <ErrorState compact error={q.error} onRetry={q.reload} /> : q.loading ? <SkeletonRows rows={3} cols={3} /> : !list.items.length ? <EmptyState title="No log lines" /> : (
        <><ul className="divide-y divide-line px-5 font-mono text-[12.5px]">{list.items.map((l) => <li key={l.id} className="flex gap-3 py-1.5"><span className="shrink-0 text-muted">{dateTime(l.at).split(", ")[1]}</span><span className={`w-12 shrink-0 font-semibold ${l.level === "ERROR" ? "text-danger-ink" : l.level === "WARN" ? "text-warn-ink" : "text-muted"}`}>{l.level}</span><span className="min-w-0 break-words">{l.message}</span></li>)}</ul><Pager list={list} noun="lines" /></>
      )}
    </Panel>
  );
}

function NodeModal({ executionId, nodeKey, onClose }: { executionId: string; nodeKey: string; onClose: () => void }) {
  const q = useQuery<NodeDetail>(`/executions/${executionId}/nodes/${encodeURIComponent(nodeKey)}`);
  const n = q.data;
  return (
    <Modal title={`Node: ${nodeKey}`} onClose={onClose} wide>
      {q.error ? <ErrorState compact error={q.error} onRetry={q.reload} /> : !n ? <Skeleton className="h-32 w-full" /> : (
        <div className="space-y-4 text-[14px]">
          <p className="flex flex-wrap items-center gap-2"><StatusBadge status={n.status} /><span className="font-mono text-[13px]">{n.type}</span><span className="text-muted">attempt {n.attempt}</span>{n.startedAt && <span className="text-muted">· {relative(n.startedAt)}</span>}</p>
          {n.error && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-danger-ink">{n.errorKind ? <b>{n.errorKind}: </b> : null}{n.error}</p>}
          <div className="grid gap-3 sm:grid-cols-2"><div><h3 className="mb-1 text-[13px] font-semibold">Input</h3><Json value={n.input} /></div><div><h3 className="mb-1 text-[13px] font-semibold">Output</h3><Json value={n.output} /></div></div>
          {n.attempts.length > 0 && <div><h3 className="mb-1 text-[13px] font-semibold">Attempts</h3><ul className="space-y-1 text-[13px]">{n.attempts.map((a) => <li key={`${a.jobId}-${a.attemptNo}`} className="flex flex-wrap gap-x-3"><span>#{a.attemptNo}</span><StatusBadge status={a.outcome} />{a.error && <span className="text-danger-ink">{a.error}</span>}</li>)}</ul></div>}
          {n.logs.length > 0 && <div><h3 className="mb-1 text-[13px] font-semibold">Log</h3><ul className="font-mono text-[12.5px]">{n.logs.map((l) => <li key={l.id}><span className="text-muted">{l.level}</span> {l.message}</li>)}</ul></div>}
        </div>
      )}
    </Modal>
  );
}
