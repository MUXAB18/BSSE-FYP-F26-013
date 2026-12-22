"use client";

import { Check, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Confirm, DataTable, EmptyState, ErrorState, RowMenu, Skeleton, SkeletonRows, StatusBadge, type Column } from "@/components/automation/kit";
import { Button, PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, dateTime } from "@/lib/automation/format";
import { errorText, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { Issue, Page, VersionDetail, VersionRow, WorkflowBase, WorkflowRow } from "@/lib/automation/types";
import { GraphSummary } from "./templates";
import { useGo } from "./shared";

/**
 * The builder page. The drag-and-drop editor is not built yet, so this shows what is stored: the graph of any version, whether it
 * passes the same check that runs on activation, and the version history (an old version can be restored as the new draft).
 */
export function BuilderPage() {
  const id = useSearchParams().get("workflow"), go = useGo();
  const all = useQuery<Page<WorkflowRow>>(id ? null : "/workflows", { limit: 100 });
  if (!id) {
    const cols: Column<WorkflowRow>[] = [
      { key: "name", header: "Workflow", cell: (w) => <span className="font-semibold">{w.name}</span> }, { key: "status", header: "Status", cell: (w) => <StatusBadge status={w.status} /> },
      { key: "v", header: "Versions", hideBelow: "sm", cell: (w) => `live ${w.activeVersionNo ? `v${w.activeVersionNo}` : dash}${w.draftVersionNo ? `, draft v${w.draftVersionNo}` : ""}` },
    ];
    return (<><PageHeader title="Builder" sub="Choose a workflow to inspect" /><BuilderNote />
      <Panel flush className="mt-4"><DataTable caption="Workflows" columns={cols} rowKey={(w) => w.id} onRow={(w) => go(`/automationengine/builder?workflow=${w.id}`)} rows={{ items: all.data?.items ?? [], loading: all.loading, error: all.error, reload: all.reload }} empty={<EmptyState title="No workflows to open">Create one on the Workflows page first.</EmptyState>} /></Panel></>);
  }
  return <Inspector id={id} />;
}
const BuilderNote = () => <p className="rounded-field bg-info-soft px-4 py-2.5 text-[13px] text-info-ink">The visual editor is the next piece of work. Until then you can create workflows from a template or a copy, check them, restore an older version as a draft, and activate them.</p>;

function Inspector({ id }: { id: string }) {
  const { can } = useSession(), toast = useToast();
  const wf = useQuery<WorkflowBase>(`/workflows/${id}`), versions = useQuery<VersionRow[]>(`/workflows/${id}/versions`);
  const [pick, setPick] = useState<number | null>(null), [restore, setRestore] = useState<number | null>(null);
  const [issues, setIssues] = useState<{ ok: boolean; issues: Issue[] } | null>(null), [checking, setChecking] = useState(false), [checkErr, setCheckErr] = useState<string | null>(null);
  const vs = versions.data ?? [];
  const shown = pick ?? vs.find((v) => v.status === "DRAFT")?.versionNo ?? vs.find((v) => v.active)?.versionNo ?? vs[0]?.versionNo ?? null;
  const graph = useQuery<VersionDetail>(shown ? `/workflows/${id}/versions/${shown}` : null);
  const check = async () => {
    setChecking(true); setCheckErr(null);
    try { setIssues(await api.post<{ ok: boolean; issues: Issue[] }>(`/workflows/${id}/validate`, {})); } catch (e) { setCheckErr(errorText(e)); } finally { setChecking(false); }
  };
  const cols: Column<VersionRow>[] = [
    { key: "no", header: "Version", cell: (v) => <button type="button" onClick={() => setPick(v.versionNo)} className={`font-semibold hover:underline ${v.versionNo === shown ? "underline" : ""}`}>v{v.versionNo}</button> },
    { key: "st", header: "State", cell: (v) => <StatusBadge status={v.active ? "ACTIVE" : v.status} label={v.active ? "Live" : v.status === "DRAFT" ? "Draft" : "Older"} /> },
    { key: "note", header: "Note", hideBelow: "sm", cell: (v) => v.changeNote ?? dash },
    { key: "when", header: "Published", hideBelow: "md", cell: (v) => (v.publishedAt ? dateTime(v.publishedAt) : dash) },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (v) => <RowMenu label={`Actions for version ${v.versionNo}`} items={[{ label: "Show structure", onSelect: () => setPick(v.versionNo) }, { label: "Restore as new draft", hidden: !can("workflows.write") || v.status === "DRAFT" || wf.data?.status === "ARCHIVED", onSelect: () => setRestore(v.versionNo) }] } /> },
  ];
  if (wf.error && !wf.data) return <><PageHeader title="Builder" /><Panel><ErrorState error={wf.error} onRetry={wf.reload} /></Panel></>;
  return (
    <>
      <PageHeader title={wf.data?.name ?? "Builder"} sub={wf.data?.description ?? undefined}>
        <Link href="/automationengine/builder" className="text-[13px] font-semibold hover:underline">All workflows</Link>
        <Link href="/automationengine/workflows" className="text-[13px] font-semibold hover:underline">Manage</Link>
        {wf.data && <StatusBadge status={wf.data.status} />}
      </PageHeader>
      <BuilderNote />
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title={shown ? `Structure of v${shown}` : "Structure"} sub={vs.find((v) => v.versionNo === shown)?.status === "DRAFT" ? "The draft that will be published next" : undefined}>
          {graph.error ? <ErrorState compact error={graph.error} onRetry={graph.reload} /> : !graph.data ? <Skeleton className="h-28 w-full" /> : <GraphSummary graph={graph.data.graph} />}
        </Panel>
        <Panel title="Check" sub="The same check that runs when you activate"
          action={<Button onClick={() => void check()} disabled={checking || !wf.data}>{checking ? "Checking…" : "Check workflow"}</Button>}>
          {checkErr ? <p role="alert" className="text-danger-ink">{checkErr}</p> : !issues ? <p className="text-[13px] text-muted">Press “Check workflow” to test the saved draft (or the live version if there is no draft).</p> : issues.ok && !issues.issues.length ? <p className="flex items-center gap-2 text-ok"><Check size={16} aria-hidden />No problems found.</p> : (
            <ul className="space-y-1.5 text-[14px]">{issues.issues.map((i, k) => <li key={k} className={`flex gap-2 rounded-field px-3 py-2 ${i.level === "error" ? "bg-danger-soft text-danger-ink" : "bg-warn-soft text-warn-ink"}`}><TriangleAlert size={15} aria-hidden className="mt-0.5 shrink-0" /><span>{i.message}{i.nodeId ? ` (step ${i.nodeId})` : ""}</span></li>)}</ul>
          )}
        </Panel>
      </div>
      <Panel flush title="Versions" className="mt-4">
        {versions.error && !versions.data ? <ErrorState compact error={versions.error} onRetry={versions.reload} /> : versions.loading ? <SkeletonRows rows={3} cols={4} /> : <DataTable caption="Versions" columns={cols} rowKey={(v) => String(v.versionNo)} rows={{ items: vs, loading: false, error: null, reload: versions.reload }} empty={<EmptyState title="No versions yet" />} />}
      </Panel>
      {restore !== null && <Confirm title={`Restore v${restore} as a new draft?`} confirm="Restore" onClose={() => setRestore(null)} onConfirm={async () => { await api.post(`/workflows/${id}/versions/${restore}/restore`); toast.ok(`v${restore} restored as a draft`); setPick(null); versions.reload(); wf.reload(); }}>
        A new draft is made from v{restore}. The live version does not change until you activate the draft.</Confirm>}
    </>
  );
}
