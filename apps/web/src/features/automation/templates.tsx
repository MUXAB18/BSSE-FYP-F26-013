"use client";

import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Confirm, DataTable, EmptyState, ErrorState, RowMenu, SearchField, SelectField, Skeleton, StatusBadge, Toolbar, type Column } from "@/components/automation/kit";
import { Button, Field, Modal, PageHeader, Panel, Pill } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { relative, titleCase } from "@/lib/automation/format";
import { errorText, useDebounced, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { LibraryCategory, LibrarySummary } from "@/lib/automation/library";
import type { GraphEdge, GraphNode, Page, TemplateRow, WorkflowBase, WorkflowRow } from "@/lib/automation/types";
import { LibraryShelf } from "./library";
import { useGo } from "./shared";

type TemplateList = { builtin: TemplateRow[]; items: TemplateRow[]; nextCursor: string | null; library?: LibrarySummary[]; libraryCategories?: LibraryCategory[] };
/** Templates: ready-made graphs that ship with the platform, and ones this company saved from its own workflows. */
export function TemplatesPage() {
  const { can } = useSession(), toast = useToast(), go = useGo();
  const [search, setSearch] = useState(""), [category, setCategory] = useState("");
  const q = useDebounced(search);
  const data = useQuery<TemplateList>("/workflow-templates", { limit: 100, q: q || undefined, category: category || undefined });
  const [dialog, setDialog] = useState<{ kind: "use" | "view" | "delete"; t: TemplateRow } | { kind: "save" } | null>(null);
  const rows = [...(data.data?.builtin ?? []), ...(data.data?.items ?? [])];
  const categories = [...new Set(rows.map((t) => t.category))].sort();
  const cols: Column<TemplateRow>[] = [
    { key: "name", header: "Template", cell: (t) => <span><span className="font-semibold">{t.name}</span>{t.description && <span className="block max-w-[420px] truncate text-[12px] text-muted" title={t.description}>{t.description}</span>}</span> },
    { key: "cat", header: "Category", hideBelow: "sm", cell: (t) => titleCase(t.category) },
    { key: "src", header: "Source", hideBelow: "md", cell: (t) => <Pill tone={t.source === "builtin" ? "info" : "muted"}>{t.source === "builtin" ? "Built in" : "This company"}</Pill> },
    { key: "made", header: "Saved", hideBelow: "lg", cell: (t) => relative(t.createdAt) },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (t) => <RowMenu label={`Actions for ${t.name}`} items={[
      { label: "View structure", onSelect: () => setDialog({ kind: "view", t }) },
      { label: "Create workflow from this", hidden: !can("workflows.write"), onSelect: () => setDialog({ kind: "use", t }) },
      { label: "Delete template", danger: true, hidden: t.source === "builtin" || !can("workflows.write"), onSelect: () => setDialog({ kind: "delete", t }) }] } /> },
  ];
  return (
    <>
      <PageHeader title="Templates" sub="Start a workflow from a proven pattern">
        {can("workflows.write") && <Button variant="primary" onClick={() => setDialog({ kind: "save" })}><Plus size={16} aria-hidden />Save a workflow as template</Button>}
      </PageHeader>
      <LibraryShelf items={data.data?.library ?? []} categories={data.data?.libraryCategories ?? []} canWrite={can("workflows.write")} />
      <Panel flush>
        <div className="pt-4"><Toolbar><SearchField value={search} onChange={setSearch} placeholder="Search templates" label="Search templates" /><SelectField label="Category" value={category} onChange={setCategory} options={[["", "All categories"], ...categories.map((c): [string, string] => [c, titleCase(c)])]} /></Toolbar></div>
        <DataTable caption="Templates" columns={cols} rowKey={(t) => t.id} rows={{ items: rows, loading: data.loading, error: data.error, reload: data.reload }} empty={<EmptyState title="No templates match" />} />
      </Panel>
      {dialog?.kind === "view" && <ViewDialog t={dialog.t} onClose={() => setDialog(null)} />}
      {dialog?.kind === "use" && <UseDialog t={dialog.t} onClose={() => setDialog(null)} onDone={(id) => { setDialog(null); toast.ok("Workflow created as a draft"); go(`/automation/builder?workflow=${id}`); }} />}
      {dialog?.kind === "save" && <SaveDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); toast.ok("Template saved"); data.reload(); }} />}
      {dialog?.kind === "delete" && <Confirm title={`Delete “${dialog.t.name}”?`} confirm="Delete template" danger onClose={() => setDialog(null)} onConfirm={async () => { await api.del(`/workflow-templates/${dialog.t.id}`); toast.ok("Template deleted"); data.reload(); }}>Workflows already made from it are not affected.</Confirm>}
    </>
  );
}

export function GraphSummary({ graph }: { graph: { nodes: GraphNode[]; edges: GraphEdge[] } }) {
  return (
    <div className="space-y-3 text-[14px]">
      <div><h3 className="mb-1 text-[13px] font-semibold">Steps ({graph.nodes.length})</h3>
        <ul className="space-y-1">{graph.nodes.map((n) => <li key={n.id} className="flex flex-wrap items-center gap-2 rounded-field bg-sunken px-3 py-1.5"><b>{n.name ?? n.id}</b><code className="font-mono text-[12px] text-muted">{n.type}</code>{n.enabled === false && <StatusBadge status="PAUSED" label="Switched off" />}</li>)}</ul></div>
      <div><h3 className="mb-1 text-[13px] font-semibold">Connections ({graph.edges.length})</h3>
        <ul className="space-y-0.5 text-[13px]">{graph.edges.map((e, i) => <li key={i}><code className="font-mono">{e.from}</code> → <code className="font-mono">{e.to}</code>{e.fromHandle && e.fromHandle !== "default" ? <span className="text-muted"> when {e.fromHandle}</span> : null}</li>)}</ul></div>
    </div>
  );
}
function ViewDialog({ t, onClose }: { t: TemplateRow; onClose: () => void }) {
  const q = useQuery<TemplateRow & { graph: { nodes: GraphNode[]; edges: GraphEdge[] } }>(`/workflow-templates/${encodeURIComponent(t.id)}`);
  return <Modal title={t.name} onClose={onClose} wide>{q.error ? <ErrorState compact error={q.error} onRetry={q.reload} /> : !q.data ? <Skeleton className="h-24 w-full" /> : <>{t.description && <p className="mb-3 text-[14px] text-muted">{t.description}</p>}<GraphSummary graph={q.data.graph} /></>}</Modal>;
}
export function UseDialog({ t, onClose, onDone }: { t: TemplateRow; onClose: () => void; onDone: (id: string) => void }) {
  const [name, setName] = useState(t.name), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setErr("Give the workflow a name."); return; }
    setBusy(true); setErr(null);
    try { onDone((await api.post<{ workflow: WorkflowBase }>(`/workflow-templates/${encodeURIComponent(t.id)}/instantiate`, { name: name.trim() })).workflow.id); } catch (x) { setErr(errorText(x)); setBusy(false); }
  };
  return <Modal title="Create workflow from template" onClose={onClose}><form noValidate onSubmit={submit} className="space-y-4">
    <p className="text-[14px] text-muted">Makes a draft copy of “{t.name}”. Nothing runs until you activate it.</p>
    <Field label="Workflow name">{(p) => <input {...p} autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
    {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
    <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Create workflow</Button></div></form></Modal>;
}
function SaveDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const wfs = useQuery<Page<WorkflowRow>>("/workflows", { limit: 100 });
  const [f, setF] = useState({ workflowId: "", name: "", category: "general", description: "" }), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.workflowId || !f.name.trim()) { setErr("Choose a workflow and name the template."); return; }
    setBusy(true); setErr(null);
    try { await api.post("/workflow-templates", { name: f.name.trim(), category: f.category.trim() || "general", ...(f.description.trim() ? { description: f.description.trim() } : {}), fromWorkflowId: f.workflowId }); onDone(); } catch (x) { setErr(errorText(x)); setBusy(false); }
  };
  return <Modal title="Save a workflow as template" onClose={onClose}><form noValidate onSubmit={submit} className="space-y-4">
    <Field label="Workflow" hint="Its newest saved version is copied.">{(p) => <select {...p} value={f.workflowId} onChange={(e) => setF({ ...f, workflowId: e.target.value, name: f.name || (wfs.data?.items.find((w) => w.id === e.target.value)?.name ?? "") })}><option value="">Choose…</option>{(wfs.data?.items ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}</Field>
    <Field label="Template name">{(p) => <input {...p} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
    <Field label="Category">{(p) => <input {...p} maxLength={40} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} />}</Field>
    <Field label="Description (optional)">{(p) => <textarea {...p} rows={2} maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>
    {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
    <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Save template</Button></div></form></Modal>;
}
