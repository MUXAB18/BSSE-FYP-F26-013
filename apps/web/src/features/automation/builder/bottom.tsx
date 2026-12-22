"use client";

import { useState } from "react";
import { DataTable, EmptyState, ErrorState, SkeletonRows, StatusBadge, type Column } from "@/components/automation/kit";
import { Tabs } from "@/components/ui";
import { dash, dateTime, duration, relative, shortId } from "@/lib/automation/format";
import { errorText, useQuery } from "@/lib/automation/hooks";
import type { ExecutionRow, Issue, LogLine, NodeDetail, Page, PreviewOk, VersionRow } from "@/lib/automation/types";
import { Button } from "@/components/ui";
import { chipOf, DECISIONS, type Decision } from "./play-model";

/** The play's answer, the step whose data to show, and what the person may change from there. */
export interface PreviewControls { result: PreviewOk; nodeId: string | null; onEditExample: (id: string) => void; onUseDefault: (id: string) => void; onDecide: (id: string, d: Decision) => void }
export type BottomTab = "problems" | "runs" | "data" | "versions";
const Json = ({ value }: { value: unknown }) => <pre className="max-h-56 overflow-auto rounded-field bg-sunken p-3 font-mono text-[12px]">{value === null || value === undefined ? "—" : JSON.stringify(value, null, 2)}</pre>;

export interface BottomProps {
  tab: BottomTab; onTab: (t: BottomTab) => void;
  validation: { checking: boolean; error: string | null; issues: Issue[]; ok: boolean | null; errors: number; warnings: number; at: number | null } | null; onValidate: () => void; onFocusNode: (id: string) => void;
  workflowId: string; canRun: boolean; canTest: boolean; testHint: string | null; dirty: boolean;
  runId: string | null; onSelectRun: (id: string | null) => void; onTest: (payload: Record<string, unknown>, shadow: boolean) => Promise<void>;
  selectedNodeId: string | null;
  /** While the Play button is on: what it worked out, and the step whose data to show. */
  preview?: PreviewControls | null;
  versions: VersionRow[]; viewNo: number | null; canEdit: boolean; onOpenVersion: (no: number) => void; onRestore: (no: number) => void;
}

export function BottomPanel(p: BottomProps) {
  const errors = p.validation?.errors ?? 0, warns = p.validation?.warnings ?? 0;
  return (
    <section aria-label="Checks and test runs" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-3 border-b border-line px-3 py-1.5">
        <Tabs label="Bottom panel" value={p.tab} onChange={p.onTab} items={[["problems", `Problems${p.validation ? ` (${errors + warns})` : ""}`], ["runs", "Test & runs"], ["data", "Node data"], ["versions", "Versions"]]} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {p.tab === "problems" && <Problems {...p} />}
        {p.tab === "runs" && <Runs {...p} />}
        {p.tab === "data" && (p.preview ? <PreviewData {...p.preview} /> : <NodeData runId={p.runId} nodeId={p.selectedNodeId} />)}
        {p.tab === "versions" && <Versions {...p} />}
      </div>
    </section>
  );
}

function Problems(p: BottomProps) {
  const v = p.validation;
  return (
    <div className="p-3 text-[13px]">
      <p className="mb-2 flex flex-wrap items-center gap-2 text-muted">
        {v?.checking ? "Checking with the server…" : v?.at ? `Checked by the server ${relative(new Date(v.at).toISOString())}${p.dirty ? " (changes since then are not yet checked)" : ""}` : "Not checked yet."}
        <button type="button" onClick={p.onValidate} className="rounded-full bg-sunken px-2.5 py-1 font-semibold text-fg hover:bg-sunken/70">Validate now</button>
      </p>
      {v?.error && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-danger-ink">{v.error}</p>}
      {v && !v.error && v.ok === true && !v.issues.length && <p className="text-ok">The server found no problems. This graph can be published.</p>}
      {v && !v.error && v.ok === true && v.issues.length > 0 && <p className="mb-1 text-muted">No errors; the warnings below do not block publishing.</p>}
      {v && v.ok === false && <p className="mb-1 font-semibold text-danger-ink">{v.errors} error{v.errors === 1 ? "" : "s"} must be fixed before this can be published.</p>}
      <ul className="space-y-1">
        {(v?.issues ?? []).map((i, k) => (
          <li key={k}>
            <button type="button" disabled={!i.nodeId} onClick={() => i.nodeId && p.onFocusNode(i.nodeId)} className={`w-full rounded-field px-3 py-1.5 text-left ${i.level === "error" ? "bg-danger-soft text-danger-ink" : "bg-warn-soft text-warn-ink"} ${i.nodeId ? "hover:opacity-90" : "cursor-default"}`}>
              <span className="font-semibold">{i.level === "error" ? "Error" : "Warning"}</span>{i.nodeId ? <span className="font-mono"> [{i.nodeId}]</span> : ""} {i.message}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Runs(p: BottomProps) {
  const [payload, setPayload] = useState(""), [shadow, setShadow] = useState(true), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const list = useQuery<Page<ExecutionRow>>(`/executions`, { workflowId: p.workflowId, limit: 10 }, { poll: 4000 });
  const start = async () => {
    setErr(null);
    let parsed: Record<string, unknown> = {};
    if (payload.trim()) { try { const j = JSON.parse(payload); if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error(); parsed = j; } catch { setErr("The test data must be a JSON object, e.g. {\"orderId\": \"123\"}"); return; } }
    setBusy(true);
    try { await p.onTest(parsed, shadow); list.reload(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const cols: Column<ExecutionRow>[] = [
    { key: "id", header: "Run", cell: (r) => <button type="button" onClick={() => p.onSelectRun(r.id === p.runId ? null : r.id)} className={`font-mono text-[13px] hover:underline ${r.id === p.runId ? "font-bold underline" : ""}`}>{shortId(r.id)}</button> },
    { key: "st", header: "Status", cell: (r) => <StatusBadge status={r.status} /> },
    { key: "v", header: "Version", cell: (r) => `v${r.versionNo ?? "?"}${r.shadow ? " · rehearsal" : ""}` },
    { key: "at", header: "Started", cell: (r) => <span title={dateTime(r.startedAt)}>{relative(r.startedAt ?? r.createdAt)}</span> },
    { key: "d", header: "Took", cell: (r) => duration(r.durationMs) },
  ];
  return (
    <div className="grid gap-4 p-3 text-[13px] lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
      <div className="space-y-2">
        <h3 className="font-semibold">Manual test</h3>
        <p className="text-muted">{p.testHint ?? "Runs the published version (not unsaved changes) from its manual start step."}</p>
        <label className="block"><span className="font-medium">Test data (optional JSON)</span><textarea rows={3} value={payload} onChange={(e) => setPayload(e.target.value)} disabled={!p.canTest || busy} placeholder='{"orderId": "123"}' className="field mt-1 w-full font-mono text-[12px]" spellCheck={false} /></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={shadow} onChange={(e) => setShadow(e.target.checked)} disabled={!p.canTest} />Rehearsal (no real outside effects)</label>
        {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-1.5 text-danger-ink">{err}</p>}
        <button type="button" disabled={!p.canTest || busy} onClick={() => void start()} className="rounded-full bg-fg px-4 py-1.5 font-semibold text-bg disabled:opacity-50">{busy ? "Starting…" : "Run test"}</button>
        {!p.canRun && <p className="text-muted">Your role cannot start runs.</p>}
      </div>
      <div>
        <h3 className="mb-1 font-semibold">Recent runs <span className="font-normal text-muted">— select one to see it on the canvas</span></h3>
        {list.error && !list.data ? <ErrorState compact error={list.error} onRetry={list.reload} /> : list.loading ? <SkeletonRows rows={3} cols={4} /> : <DataTable caption="Recent runs of this workflow" columns={cols} rowKey={(r) => r.id} rows={{ items: list.data?.items ?? [], loading: false, error: null, reload: list.reload }} empty={<EmptyState title="No runs yet" />} />}
        {p.runId && <p className="mt-2"><button type="button" onClick={() => p.onSelectRun(null)} className="font-semibold hover:underline">Back to editing view</button></p>}
      </div>
    </div>
  );
}

function NodeData({ runId, nodeId }: { runId: string | null; nodeId: string | null }) {
  const q = useQuery<NodeDetail>(runId && nodeId ? `/executions/${runId}/nodes/${nodeId}` : null);
  if (!runId) return <div className="p-3 text-[13px] text-muted">Press Play to watch data move through this flow, or select a run in “Test & runs”, then click a step to see what went into it and came out.</div>;
  if (!nodeId) return <div className="p-3 text-[13px] text-muted">Click a step on the canvas to see its data for this run.</div>;
  if (q.error && !q.data) return <div className="p-3"><ErrorState compact error={q.error} onRetry={q.reload} /></div>;
  if (!q.data) return <div className="p-3"><SkeletonRows rows={3} cols={2} /></div>;
  const n = q.data;
  return (
    <div className="grid gap-3 p-3 text-[13px] md:grid-cols-2">
      <div className="space-y-2 md:col-span-2">
        <p className="flex flex-wrap items-center gap-2"><b className="font-mono">{n.id}</b><StatusBadge status={n.status} /><span className="text-muted">attempt {n.attempt + 1} · {n.startedAt ? dateTime(n.startedAt) : dash} · took {n.startedAt && n.finishedAt ? duration(new Date(n.finishedAt).getTime() - new Date(n.startedAt).getTime()) : dash}</span></p>
        {n.error && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-danger-ink">{n.errorKind ? `${n.errorKind}: ` : ""}{n.error}</p>}
      </div>
      <div><h4 className="mb-1 font-semibold">Input</h4><Json value={n.input} /></div>
      <div><h4 className="mb-1 font-semibold">Output</h4><Json value={n.output} /></div>
      {n.logs.length > 0 && <div className="md:col-span-2"><h4 className="mb-1 font-semibold">Log</h4><ul className="space-y-0.5 font-mono text-[12px]">{n.logs.map((l: LogLine) => <li key={l.id}><span className="text-muted">{l.at ? new Date(l.at).toLocaleTimeString("en-GB") : ""}</span> <span className={l.level === "error" ? "text-danger-ink" : ""}>{l.level}</span> {l.message}</li>)}</ul></div>}
      <p className="text-[12px] text-muted md:col-span-2">Data is shown as the server returns it for your role; secret values are removed by the server.</p>
    </div>
  );
}

const KIND_NOTE: Record<string, string> = {
  trigger: "The start of the flow.", computed: "Really worked out from the data above it.", decision: "Decided by the flow from the data it was given.",
  sample: "Not called. The result is an example so the steps after it have something to work with.", person: "A real run waits for a person here. The play assumes approved.", engine: "A step the flow handles itself.",
};
/** The data at one step of a play: what came in, what went out. */
function PreviewData({ result, nodeId, onEditExample, onUseDefault, onDecide }: PreviewControls) {
  const s = result.steps.find((x) => x.nodeId === nodeId);
  if (!nodeId) return <div className="p-3 text-[13px] text-muted">Click a step on the canvas to see the data that went into it and came out.</div>;
  if (!s) return <div className="p-3 text-[13px] text-muted">The data did not reach <b className="font-mono">{nodeId}</b> this time, so it has no data. Change the data it starts with to see another path.</div>;
  return (
    <div className="grid gap-3 p-3 text-[13px] md:grid-cols-2">
      <div className="space-y-1 md:col-span-2">
        <p className="flex flex-wrap items-center gap-2"><b>{s.name}</b><span className="font-mono text-[12px] text-muted">{s.nodeId}</span><span className="rounded-full bg-sunken px-2 py-0.5 text-[12px] font-semibold">{chipOf(s)}</span></p>
        <p className="text-muted">{s.overridden ? (s.kind === "person" ? "A real run waits for a person here. You chose what they decide." : "Not called. The result is the example you set.") : KIND_NOTE[s.kind]}</p>
        {s.error && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-danger-ink">{s.error}</p>}
        {s.kind === "sample" && (
          <p className="flex flex-wrap items-center gap-2 pt-1"><Button onClick={() => onEditExample(s.nodeId)}>Change this example</Button>{s.overridden && <button type="button" onClick={() => onUseDefault(s.nodeId)} className="font-semibold underline">Use the made-up one again</button>}<span className="text-muted">to see where the data goes with a different result</span></p>
        )}
        {s.kind === "person" && (
          <div role="group" aria-label="What a person decides here" className="flex flex-wrap items-center gap-2 pt-1">
            <span className="font-medium">If a person decides:</span>
            <span className="flex rounded-full bg-sunken p-0.5">{DECISIONS.map(([d, label]) => <button key={d} type="button" aria-pressed={s.ports[0] === d} onClick={() => onDecide(s.nodeId, d)} className={`rounded-full px-3 py-1 text-[12px] font-semibold ${s.ports[0] === d ? "bg-solid shadow-sm" : "text-muted hover:text-fg"}`}>{label}</button>)}</span>
          </div>
        )}
      </div>
      <div><h4 className="mb-1 font-semibold">Came in</h4><Json value={s.kind === "trigger" ? result.trigger.data : s.input} /></div>
      <div><h4 className="mb-1 font-semibold">Went out</h4><Json value={s.output} /></div>
    </div>
  );
}

function Versions(p: BottomProps) {
  const cols: Column<VersionRow>[] = [
    { key: "no", header: "Version", cell: (v) => <button type="button" onClick={() => p.onOpenVersion(v.versionNo)} className={`font-semibold hover:underline ${v.versionNo === p.viewNo ? "underline" : ""}`}>v{v.versionNo}</button> },
    { key: "st", header: "State", cell: (v) => <StatusBadge status={v.active ? "ACTIVE" : v.status} label={v.active ? "Live" : v.status === "DRAFT" ? "Draft" : "Older"} /> },
    { key: "note", header: "Note", cell: (v) => v.changeNote ?? dash },
    { key: "when", header: "Published", cell: (v) => (v.publishedAt ? dateTime(v.publishedAt) : dash) },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "text-right", cell: (v) => (
      <span className="flex justify-end gap-3">
        <button type="button" onClick={() => p.onOpenVersion(v.versionNo)} className="font-semibold hover:underline">View</button>
        {p.canEdit && v.status !== "DRAFT" && <button type="button" onClick={() => p.onRestore(v.versionNo)} className="font-semibold hover:underline">Edit as new draft</button>}
      </span>
    ) },
  ];
  return <DataTable caption="Versions" columns={cols} rowKey={(v) => String(v.versionNo)} rows={{ items: p.versions, loading: false, error: null, reload: () => undefined }} empty={<EmptyState title="No versions yet" />} />;
}
