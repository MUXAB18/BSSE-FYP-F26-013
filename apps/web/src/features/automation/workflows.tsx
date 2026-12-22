"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Confirm, DataTable, EmptyState, RowMenu, SearchField, SelectField, StatusBadge, Toolbar, type Column } from "@/components/automation/kit";
import { Button, Field, Modal, PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, percent, relative } from "@/lib/automation/format";
import { errorText, useCursorList, useDebounced, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { TemplateRow, WorkflowBase, WorkflowRow } from "@/lib/automation/types";
import { BLANK_GRAPH, TRIGGER_LABEL, TRIGGER_OPTIONS, useGo } from "./shared";
import { Starters } from "./starters";

type Dialog =
  | { kind: "create" } | { kind: "edit"; w: WorkflowRow } | { kind: "duplicate"; w: WorkflowRow }
  | { kind: "run" | "activate" | "pause" | "archive" | "delete"; w: WorkflowRow };

const STATUS_OPTIONS: [string, string][] = [["", "All except archived"], ["ACTIVE", "Active"], ["DRAFT", "Draft"], ["PAUSED", "Paused"], ["ARCHIVED", "Archived"]];
const SORT_OPTIONS: [string, string][] = [["created", "Newest first"], ["updated", "Recently updated"], ["name", "Name A–Z"]];

/** Workflow management: real workflows, with the statistics the API computes from their runs, and every lifecycle action. */
export function WorkflowsPage() {
  const { can } = useSession(), toast = useToast(), go = useGo();
  const [search, setSearch] = useState(""), [status, setStatus] = useState(""), [trigger, setTrigger] = useState(""), [sort, setSort] = useState("created");
  const q = useDebounced(search);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // "New workflow" in the rail, the Create menu and the palette arrive here as ?new=1 and open the dialog; closing it clears the mark.
  const router = useRouter(), wantsNew = useSearchParams().get("new") === "1" && can("workflows.write");
  const creating = dialog?.kind === "create" || wantsNew;
  const closeCreate = () => { setDialog(null); if (wantsNew) router.replace("/automation/workflows"); };
  const list = useCursorList<WorkflowRow>("/workflows", { limit: 15, q: q || undefined, status: status || undefined, trigger: trigger || undefined, sort });
  const done = () => { setDialog(null); list.reload(); };
  const draftOnly = (w: WorkflowRow) => w.status === "DRAFT" && w.activeVersionNo === null && w.stats.runs === 0;

  const columns: Column<WorkflowRow>[] = [
    { key: "name", header: "Workflow", cell: (w) => <Link href={`/automation/builder?workflow=${w.id}`} className="font-semibold hover:underline">{w.name}</Link>, className: "max-w-[260px]" },
    { key: "status", header: "Status", cell: (w) => <StatusBadge status={w.status} /> },
    { key: "trigger", header: "Trigger", hideBelow: "md", cell: (w) => (w.triggerKinds.length ? w.triggerKinds.map((k) => TRIGGER_LABEL[k]).join(", ") : <span className="text-muted">{dash}</span>) },
    { key: "last", header: "Last execution", hideBelow: "sm", cell: (w) => w.stats.lastRunAt ? (
      <span className="flex items-center gap-2"><Link href={`/automation/executions/${w.stats.lastExecutionId}`} className="hover:underline">{relative(w.stats.lastRunAt)}</Link>{w.stats.lastRunStatus && <StatusBadge status={w.stats.lastRunStatus} />}</span>
    ) : <span className="text-muted">Never run</span> },
    { key: "rate", header: "Success rate", hideBelow: "md", cell: (w) => <span className="tabular-nums">{percent(w.stats.successRate)}<span className="ml-1.5 text-[12px] text-muted">{w.stats.runs} runs</span></span> },
    { key: "owner", header: "Owner", hideBelow: "lg", cell: (w) => w.ownerName ?? dash },
    { key: "updated", header: "Updated", hideBelow: "lg", cell: (w) => <span title={w.updatedAt}>{relative(w.updatedAt)}</span> },
    { key: "actions", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (w) => (
      <RowMenu label={`Actions for ${w.name}`} items={[
        { label: "Open in builder", onSelect: () => go(`/automation/builder?workflow=${w.id}`) },
        { label: "Run now", hidden: !(w.status === "ACTIVE" && can("workflows.run") && w.triggerKinds.includes("MANUAL")), onSelect: () => setDialog({ kind: "run", w }) },
        { label: "Edit details", hidden: !can("workflows.write") || w.status === "ARCHIVED", onSelect: () => setDialog({ kind: "edit", w }) },
        { label: "Duplicate", hidden: !can("workflows.write"), onSelect: () => setDialog({ kind: "duplicate", w }) },
        { label: w.status === "PAUSED" ? "Resume" : "Activate", hidden: !can("workflows.publish") || !(w.status === "DRAFT" || w.status === "PAUSED"), onSelect: () => setDialog({ kind: "activate", w }) },
        { label: "Pause", hidden: !can("workflows.publish") || w.status !== "ACTIVE", onSelect: () => setDialog({ kind: "pause", w }) },
        { label: "Archive", hidden: !can("workflows.publish") || w.status === "ARCHIVED", onSelect: () => setDialog({ kind: "archive", w }) },
        { label: "Delete", danger: true, hidden: !can("workflows.publish") || !draftOnly(w), onSelect: () => setDialog({ kind: "delete", w }) },
      ]} />
    ) },
  ];
  const filtered = !!(q || status || trigger);
  return (
    <>
      <PageHeader title="Workflows" sub="Create, run and manage this company's automations">
        {can("workflows.write") && <Button variant="primary" onClick={() => setDialog({ kind: "create" })}><Plus size={16} aria-hidden />Create workflow</Button>}
      </PageHeader>
      <Panel flush>
        <div className="pt-4"><Toolbar>
          <SearchField value={search} onChange={setSearch} placeholder="Search workflows" label="Search workflows by name" />
          <SelectField label="Status" value={status} onChange={setStatus} options={STATUS_OPTIONS} />
          <SelectField label="Trigger type" value={trigger} onChange={setTrigger} options={TRIGGER_OPTIONS} />
          <SelectField label="Sort by" value={sort} onChange={setSort} options={SORT_OPTIONS} />
        </Toolbar></div>
        <DataTable caption="Workflows" columns={columns} list={list} rowKey={(w) => w.id}
          empty={filtered ? <EmptyState title="No workflows match">Try a different search or clear a filter.</EmptyState> : <Starters canWrite={can("workflows.write")} onBlank={() => setDialog({ kind: "create" })} />} />
      </Panel>

      {creating && <CreateDialog onClose={closeCreate} onDone={(id) => { done(); go(`/automation/builder?workflow=${id}`); }} />}
      {dialog?.kind === "edit" && <EditDialog w={dialog.w} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === "duplicate" && <DuplicateDialog w={dialog.w} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === "run" && <Confirm title={`Run “${dialog.w.name}” now?`} confirm="Run now" onClose={() => setDialog(null)} onConfirm={async () => { const r = await api.post<{ executionId: string }>(`/workflows/${dialog.w.id}/executions`, {}); toast.ok("Execution started"); done(); go(`/automation/executions/${r.executionId}`); }}>
        This starts one real execution of the live version (v{dialog.w.activeVersionNo}). Anything the workflow sends or changes will happen.
      </Confirm>}
      {dialog?.kind === "activate" && <Confirm title={`${dialog.w.status === "PAUSED" ? "Resume" : "Activate"} “${dialog.w.name}”?`} confirm={dialog.w.status === "PAUSED" ? "Resume" : "Activate"} onClose={() => setDialog(null)}
        onConfirm={async () => { await api.post(`/workflows/${dialog.w.id}/${dialog.w.status === "PAUSED" ? "resume" : "publish"}`); toast.ok(dialog.w.status === "PAUSED" ? "Workflow resumed" : "Workflow activated"); done(); }}>
        {dialog.w.status === "PAUSED" ? "Its triggers switch back on and new runs can start." : "The draft is checked, published as a new version and its triggers are switched on. If the check finds problems, nothing changes and they are listed here."}
      </Confirm>}
      {dialog?.kind === "pause" && <Confirm title={`Pause “${dialog.w.name}”?`} confirm="Pause" onClose={() => setDialog(null)} onConfirm={async () => { await api.post(`/workflows/${dialog.w.id}/pause`); toast.ok("Workflow paused"); done(); }}>
        New runs stop starting and its triggers switch off. Runs already in progress carry on. You can resume it any time.
      </Confirm>}
      {dialog?.kind === "archive" && <Confirm title={`Archive “${dialog.w.name}”?`} confirm="Archive" danger onClose={() => setDialog(null)} onConfirm={async () => { await api.post(`/workflows/${dialog.w.id}/archive`); toast.ok("Workflow archived"); done(); }}>
        It stops running and can no longer be edited. Its history stays readable. This cannot be undone.
      </Confirm>}
      {dialog?.kind === "delete" && <Confirm title={`Delete “${dialog.w.name}”?`} confirm="Delete permanently" danger onClose={() => setDialog(null)} onConfirm={async () => { await api.del(`/workflows/${dialog.w.id}`); toast.ok("Workflow deleted"); done(); }}>
        This draft was never published and has never run, so it can be removed completely. This cannot be undone. A workflow that has been published can only be archived.
      </Confirm>}
    </>
  );
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: "", description: "", template: "" });
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const tpl = useQuery<{ builtin: TemplateRow[]; items: TemplateRow[] }>("/workflow-templates", { limit: 100 });
  const options = [...(tpl.data?.builtin ?? []), ...(tpl.data?.items ?? [])];
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.name.trim()) { setErr("Give the workflow a name."); return; }
    setBusy(true); setErr(null);
    try {
      let id: string;
      if (f.template) { id = (await api.post<{ workflow: WorkflowBase }>(`/workflow-templates/${encodeURIComponent(f.template)}/instantiate`, { name: f.name.trim() })).workflow.id; }
      else id = (await api.post<{ workflow: WorkflowBase }>("/workflows", { name: f.name.trim(), ...(f.description.trim() ? { description: f.description.trim() } : {}), graph: BLANK_GRAPH })).workflow.id;
      toast.ok("Workflow created");
      onDone(id);
    } catch (x) { setErr(errorText(x)); setBusy(false); }
  };
  return (
    <Modal title="Create workflow" onClose={onClose}>
      <form noValidate onSubmit={submit} className="space-y-4">
        <Field label="Name">{(p) => <input {...p} autoFocus maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Start from" hint={f.template ? "A copy of the template's graph, saved as a draft." : "A manual start that ends straight away, ready to be filled in."}>{(p) => (
          <select {...p} value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })}>
            <option value="">Blank workflow</option>
            {options.map((t) => <option key={t.id} value={t.id}>{t.name}{t.source === "builtin" ? " (built in)" : ""}</option>)}
          </select>)}</Field>
        {!f.template && <Field label="Description (optional)">{(p) => <textarea {...p} rows={2} maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>}
        {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Create</Button></div>
      </form>
    </Modal>
  );
}

function EditDialog({ w, onClose, onDone }: { w: WorkflowRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: w.name, description: w.description ?? "" });
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.name.trim()) { setErr("The name cannot be empty."); return; }
    setBusy(true); setErr(null);
    try { await api.patch(`/workflows/${w.id}`, { name: f.name.trim(), description: f.description.trim() || null }); toast.ok("Details saved"); onDone(); } catch (x) { setErr(errorText(x)); setBusy(false); }
  };
  return (
    <Modal title="Edit details" onClose={onClose}>
      <form noValidate onSubmit={submit} className="space-y-4">
        <Field label="Name">{(p) => <input {...p} autoFocus maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Description">{(p) => <textarea {...p} rows={3} maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>
        {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

function DuplicateDialog({ w, onClose, onDone }: { w: WorkflowRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(`${w.name} (copy)`);
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setErr("Give the copy a name."); return; }
    setBusy(true); setErr(null);
    try { await api.post(`/workflows/${w.id}/duplicate`, { name: name.trim() }); toast.ok("Copy created as a draft"); onDone(); } catch (x) { setErr(errorText(x)); setBusy(false); }
  };
  return (
    <Modal title="Duplicate workflow" onClose={onClose}>
      <form noValidate onSubmit={submit} className="space-y-4">
        <p className="text-[14px] text-muted">Copies the graph of “{w.name}” into a new draft. It is not activated, and its history does not come with it.</p>
        <Field label="Name of the copy">{(p) => <input {...p} autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Duplicate</Button></div>
      </form>
    </Modal>
  );
}
