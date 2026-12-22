"use client";

import Link from "next/link";
import { useState } from "react";
import { DataTable, EmptyState, StatusBadge, Toolbar, SelectField, type Column } from "@/components/automation/kit";
import { Button, Field, Modal, PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, dateTime, relative, titleCase } from "@/lib/automation/format";
import { errorText, useCursorList, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { ApprovalRow } from "@/lib/automation/types";

/** Approvals waiting on people. The API shows each person only the ones assigned to them or their role (owners see all). */
export function ApprovalsPage() {
  const { can } = useSession();
  const [status, setStatus] = useState("PENDING"), [open, setOpen] = useState<ApprovalRow | null>(null);
  const list = useCursorList<ApprovalRow>("/approvals", { limit: 15, status: status || undefined }, { poll: 15_000 });
  const cols: Column<ApprovalRow>[] = [
    { key: "title", header: "Request", cell: (a) => <span><span className="font-semibold">{a.title}</span><span className="block text-[12px] text-muted">{a.workflowName}</span></span> },
    { key: "status", header: "Status", cell: (a) => <StatusBadge status={a.status} /> },
    { key: "who", header: "Assigned to", hideBelow: "sm", cell: (a) => (a.assigneeRole ? titleCase(a.assigneeRole) : a.assigneeUserId ? "A named person" : dash) },
    { key: "due", header: "Due", hideBelow: "md", cell: (a) => (a.dueAt ? <span title={dateTime(a.dueAt)}>{relative(a.dueAt)}</span> : dash) },
    { key: "created", header: "Requested", hideBelow: "md", cell: (a) => relative(a.createdAt) },
  ];
  return (
    <>
      <PageHeader title="Approvals" sub="Decisions workflows are waiting for" />
      <Panel flush>
        <div className="pt-4"><Toolbar><SelectField label="Status" value={status} onChange={setStatus} options={[["PENDING", "Waiting for a decision"], ["", "All"], ["APPROVED", "Approved"], ["REJECTED", "Rejected"], ["EXPIRED", "Expired"], ["CANCELLED", "Cancelled"]]} /></Toolbar></div>
        <DataTable caption="Approvals" columns={cols} list={list} rowKey={(a) => a.id} onRow={setOpen}
          empty={<EmptyState title={status === "PENDING" ? "Nothing is waiting for you" : "No approvals here"}>Workflows with an approval step ask here.</EmptyState>} />
      </Panel>
      {open && <Decide id={open.id} canDecide={can("approvals.decide")} onClose={() => setOpen(null)} onDone={() => { setOpen(null); list.reload(); }} />}
    </>
  );
}

function Decide({ id, canDecide, onClose, onDone }: { id: string; canDecide: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const q = useQuery<ApprovalRow>(`/approvals/${id}`);
  const [comment, setComment] = useState(""), [busy, setBusy] = useState<"approved" | "rejected" | null>(null), [err, setErr] = useState<string | null>(null);
  const a = q.data;
  const decide = async (outcome: "approved" | "rejected") => {
    setBusy(outcome); setErr(null);
    try { await api.post(`/approvals/${id}/decision`, { outcome, ...(comment.trim() ? { comment: comment.trim() } : {}) }); toast.ok(outcome === "approved" ? "Approved" : "Rejected"); onDone(); } catch (e) { setErr(errorText(e)); setBusy(null); }
  };
  return (
    <Modal title={a?.title ?? "Approval"} onClose={onClose} wide>
      {q.error ? <p role="alert" className="text-danger-ink">{errorText(q.error)}</p> : !a ? <p className="text-muted">Loading…</p> : (
        <div className="space-y-4 text-[14px]">
          <p className="flex flex-wrap items-center gap-2"><StatusBadge status={a.status} /><span className="text-muted">{a.workflowName} · requested {relative(a.createdAt)}</span><Link href={`/automationengine/executions/${a.executionId}`} className="font-semibold hover:underline">View run</Link></p>
          {a.summary && <p className="whitespace-pre-wrap">{a.summary}</p>}
          {a.subject && <p className="text-muted">About: {a.subject.entity}{a.subject.id ? ` ${a.subject.id.slice(0, 8)}` : ""}</p>}
          <p className="text-muted">Needs {a.requiredCount} decision{a.requiredCount === 1 ? "" : "s"} from {a.assigneeRole ? `a ${titleCase(a.assigneeRole).toLowerCase()}` : "the assigned person"}. If nobody answers by {a.dueAt ? dateTime(a.dueAt) : "its deadline"}: {titleCase(a.onTimeout).toLowerCase()}.</p>
          {a.decisions?.length ? <ul className="space-y-1">{a.decisions.map((d, i) => <li key={i} className="rounded-field bg-sunken px-3 py-2"><b>{titleCase(d.outcome)}</b> {relative(d.at)}{d.comment ? `: ${d.comment}` : ""}</li>)}</ul> : null}
          {a.status === "PENDING" && canDecide && (
            <>
              <Field label="Comment (optional)">{(p) => <textarea {...p} rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
              {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
              <div className="flex justify-end gap-2"><Button variant="danger" disabled={!!busy} onClick={() => void decide("rejected")}>Reject</Button><Button variant="primary" disabled={!!busy} onClick={() => void decide("approved")}>Approve</Button></div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
