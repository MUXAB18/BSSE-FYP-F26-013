"use client";

import { CircleX, Check, Clock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, Empty, Field, Modal, PageHeader, Panel, Pill, Tabs } from "@/components/ui";
import { segments, validateReport } from "@/lib/domain/reports";
import { fmtDateTime, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Report } from "@/lib/types";

const KIND = { stage: "Progress report", delay: "Delay notice", payment_reminder: "Payment reminder" };
const FACT: Record<string, string> = { stage: "Stage", lotNo: "Lot", po: "PO number", qtyDone: "Pieces passed", totalQty: "Order quantity", promised: "Promised date", balance: "Balance", due: "Due date" };
function ReportPill({ status }: { status: Report["status"] }) {
  return status === "sent" ? <Pill tone="ok" icon={Check}>Sent</Pill> : status === "rejected" ? <Pill tone="danger" icon={CircleX}>Rejected</Pill> : <Pill tone="warn" icon={Clock}>To approve</Pill>;
}
export function ReportRow({ r, href, onClick, active }: { r: Report; href?: string; onClick?: () => void; active?: boolean }) {
  const { buyerName, orders } = useApp();
  const body = (<><span className="flex items-center justify-between gap-2"><span className="font-medium">{KIND[r.kind]}</span><ReportPill status={r.status} /></span>
    <span className="block">{buyerName(r.buyerId)}, {orders.find((o) => o.id === r.orderId)?.code}</span><span className="block text-[13px] text-muted">{r.trigger}, {fmtDateTime(r.createdAt)}</span></>);
  const cls = `block w-full px-5 py-3 text-left transition-colors ${active ? "bg-primary-soft" : "hover:bg-sunken"}`;
  return <li className="border-t border-line">{href ? <Link href={href} className={cls}>{body}</Link> : <button type="button" aria-pressed={active} onClick={onClick} className={cls}>{body}</button>}</li>;
}

export function Reports() {
  const { reports } = useApp();
  const [tab, setTab] = useState<"inbox" | "history">("inbox");
  const [pick, setPick] = useState<string | null>(null);
  const pending = reports.filter((r) => r.status === "pending_approval");
  const rows = tab === "inbox" ? pending : reports.filter((r) => r.status !== "pending_approval");
  const r = rows.find((x) => x.id === pick) ?? rows[0];
  return (
    <>
      <PageHeader title="Buyer reports" sub={pending.length ? `${plural(pending.length, "report")} waiting for approval` : "Nothing is waiting for approval"}>
        <Tabs label="Reports" value={tab} onChange={(t) => { setTab(t); setPick(null); }} items={[["inbox", "To approve"], ["history", "Sent and rejected"]]} />
      </PageHeader>
      {!r ? <Panel flush><Empty title={tab === "inbox" ? "All caught up" : "No reports sent yet"}>{tab === "inbox" && "When a lot finishes a stage, its report appears here for buyers set to “Approve first”."}</Empty></Panel> : (
        <div className="grid items-start gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
          <Panel flush className="overflow-hidden"><ul className="[&>li:first-child]:border-t-0">{rows.map((x) => <ReportRow key={x.id} r={x} active={x.id === r.id} onClick={() => setPick(x.id)} />)}</ul></Panel>
          <Detail key={r.id} r={r} />
        </div>)}
    </>
  );
}

function Detail({ r }: { r: Report }) {
  const { buyers, orders, vendors, dispatch } = useApp();
  const buyer = buyers.find((b) => b.id === r.buyerId);
  const o = orders.find((x) => x.id === r.orderId);
  const [draft, setDraft] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const names = vendors.map((v) => v.name);
  const problems = validateReport(draft ?? r.template, r.facts, names);
  const waiting = r.status === "pending_approval";
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_220px]">
      <Panel title={KIND[r.kind]} sub={<>To {buyer?.contactEmail} about <Link href={`/orders/${r.orderId}`} className="font-medium underline decoration-accent decoration-2 underline-offset-4">{o?.code}</Link></>} action={<ReportPill status={r.status} />}>
        {draft === null
          ? <div className="rounded-field border border-line bg-bg p-5 leading-relaxed whitespace-pre-wrap">{segments(r.template, r.facts).map((s, i) => s.kind === "text" ? <span key={i}>{s.text}</span> : <mark key={i} title={`From order data: ${FACT[s.key] ?? s.key}`} className="rounded bg-primary-soft px-1 font-medium text-fg">{s.value ?? `missing ${s.key}`}</mark>)}</div>
          : <Field label="Message" hint="Keep names in {{double brackets}}. They are replaced with order data, so typed numbers are not allowed.">{(p) => <textarea {...p} rows={12} autoFocus className="field leading-relaxed" value={draft} onChange={(e) => setDraft(e.target.value)} />}</Field>}
        {problems.length > 0 && <ul role="alert" className="mt-3 rounded-field bg-danger-soft px-4 py-3 text-danger-ink">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {r.rejectReason && <p className="mt-3 text-muted">Rejected: {r.rejectReason}</p>}
        {waiting && <div className="mt-4 flex flex-wrap gap-2">
          {draft === null ? <>
            <Button variant="primary" disabled={problems.length > 0} onClick={() => dispatch({ type: "approveReport", reportId: r.id })}>Approve and send</Button>
            <Button onClick={() => setDraft(r.template)}>Edit text</Button><Button variant="danger" onClick={() => setRejecting(true)}>Reject</Button>
          </> : <><Button variant="primary" disabled={problems.length > 0} onClick={() => { dispatch({ type: "editReport", reportId: r.id, template: draft }); setDraft(null); }}>Save text</Button><Button onClick={() => setDraft(null)}>Discard changes</Button></>}
        </div>}
        {waiting && <p className="mt-3 text-[13px] text-muted">Demo: approving updates the status here. No email leaves the app.</p>}
      </Panel>
      <Panel title="Facts used" sub="From order data, highlighted in the text">
        <dl className="space-y-2.5">{Object.entries(r.facts).map(([k, v]) => <div key={k}><dt className="text-[13px] text-muted">{FACT[k] ?? k}{draft !== null && <code className="ml-1.5 font-mono text-xs">{`{{${k}}}`}</code>}</dt><dd className="font-medium">{v}</dd></div>)}</dl>
      </Panel>
      {rejecting && <Modal title="Reject this report" onClose={() => setRejecting(false)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); dispatch({ type: "rejectReport", reportId: r.id, reason: reason.trim() || "No reason given" }); }}><Field label="Reason (optional)">{(p) => <input {...p} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />}</Field><Button type="submit" variant="danger">Reject report</Button></form></Modal>}
    </div>
  );
}
