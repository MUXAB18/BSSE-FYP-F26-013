"use client";

import { ArrowLeft, Check, Cog, Lightbulb, NotebookPen, PackageX, Scale, Send, ShieldAlert, Users, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Avatar, Button, Empty, PageHeader, RiskPill } from "@/components/ui";
import { fmtDate, fmtDateTime, plural } from "@/lib/format";
import { nowIso, useApp } from "@/lib/store";
import { useStored } from "@/lib/prefs";
import type { Issue } from "@/lib/types";

const KINDS: Record<Issue["kind"], [string, LucideIcon, string]> = {
  labour: ["Workers", Users, "Check who is absent, move a trained worker across, and tell the line leader today."],
  machine: ["Machine", Cog, "Ask the vendor for a repair time. If it is more than two days, move the job to another machine."],
  material: ["Material", PackageX, "Confirm the new delivery date with the supplier and tell the customer if it passes the promise."],
  quality: ["Quality", ShieldAlert, "Hold the affected batch, count the rejects and have the checker sign off before it moves on."],
  count_mismatch: ["Counts do not match", Scale, "Recount the batch with the next stage before anything else is booked."],
};
const SEV = { high: "bg-danger-soft text-danger-ink", medium: "bg-warn-soft text-warn-ink", low: "bg-sunken text-muted" } as const;
interface Note { id: string; at: string; by: string; text: string }
const isNotes = (v: unknown): v is Record<string, Note[]> => typeof v === "object" && v !== null && !Array.isArray(v);
const NONE: Record<string, Note[]> = {};

/** One issue as a thread: what was reported, what it did to the order, and the team's notes. */
export function IssueThread({ id }: { id: string }) {
  const { issues, orders, promises, members, dispatch } = useApp();
  const [all, setAll] = useStored("issue-notes", NONE, isNotes);
  const [text, setText] = useState("");
  const issue = issues.find((i) => i.id === id);
  if (!issue) return <><PageHeader title="Issue" /><Empty title="This issue does not exist"><Link href="/issues" className="underline">Back to issues</Link></Empty></>;
  const order = orders.find((o) => o.id === issue.orderId);
  const p = promises.get(issue.orderId);
  const [label, Icon, advice] = KINDS[issue.kind];
  const notes = all[id] ?? [];
  const me = members[0]?.name ?? "You";
  const siblings = issues.filter((i) => i.orderId === issue.orderId && i.id !== id);
  const send = () => { const t = text.trim(); if (!t) return; setAll({ ...all, [id]: [...notes, { id: crypto.randomUUID(), at: nowIso(), by: me, text: t }] }); setText(""); };
  const row = "flex gap-3";
  return (
    <>
      <PageHeader title={label} sub={`${order?.code ?? ""} · ${issue.status === "open" ? "Open" : "Resolved"}`} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link href="/issues" className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-surface px-4.5 text-sm font-semibold ring-1 ring-white/80 ring-inset hover:bg-solid dark:ring-line"><ArrowLeft size={15} aria-hidden />Issues</Link>
        {issue.status === "open" && <Button variant="primary" onClick={() => dispatch({ type: "resolveIssue", issueId: id })}><Check size={15} aria-hidden />Mark resolved</Button>}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-label="Thread" className="rounded-card bg-surface p-5 sm:p-6">
          <p className="mb-5 text-center text-[11px] text-muted">{fmtDate(issue.reportedAt.slice(0, 10))}</p>
          <ol className="space-y-5">
            <li className={row}><Avatar name={issue.reportedBy} size={34} /><div className="min-w-0 max-w-[560px]"><p className="text-[12px] text-muted"><span className="font-semibold text-fg">{issue.reportedBy}</span> reported · {fmtDateTime(issue.reportedAt)}</p><p className="mt-1 rounded-[18px] rounded-tl-[6px] bg-solid px-4 py-3 text-[14px] leading-relaxed shadow-sm ring-1 ring-white/80 dark:ring-line">{issue.description}</p></div></li>
            <li className="flex justify-center"><p className="max-w-[460px] rounded-full bg-sunken px-4 py-1.5 text-center text-[12px] text-muted">{issue.delayDays ? `Adds ${plural(issue.delayDays, "working day")} to ${order?.code}. ` : "No delay added. "}{p ? `Likely delivery ${fmtDate(p.p50)}.` : ""}</p></li>
            {notes.map((n) => <li key={n.id} className={`${row} flex-row-reverse`}><Avatar name={n.by} size={34} /><div className="min-w-0 max-w-[560px]"><p className="text-right text-[12px] text-muted"><span className="font-semibold text-fg">{n.by}</span> · note · {fmtDateTime(n.at)}</p><p className="mt-1 rounded-[18px] rounded-tr-[6px] bg-primary px-4 py-3 text-[14px] leading-relaxed whitespace-pre-wrap text-on-primary">{n.text}</p></div></li>)}
            {issue.status === "resolved" && <li className="flex justify-center"><p className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft px-4 py-1.5 text-[12px] font-semibold text-ok-ink"><Check size={13} aria-hidden />Resolved. The delay was taken off the delivery date.</p></li>}
          </ol>
          {issue.status === "open" && <div className="mt-6 rounded-[18px] bg-warn-soft/70 p-4"><p className="flex items-center gap-2 text-[12px] font-bold text-warn-ink"><Lightbulb size={14} aria-hidden />Suggested next step</p><p className="mt-1 text-[14px]">{advice}</p><button type="button" onClick={() => setText(advice)} className="mt-2 text-[12px] font-semibold underline">Use as a note</button></div>}
          <form className="mt-6 rounded-[20px] bg-solid p-3 shadow-sm ring-1 ring-white/80 dark:ring-line" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <label className="sr-only" htmlFor="note">Add a note for your team</label>
            <textarea id="note" rows={3} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} placeholder="Add a note for your team…" className="w-full resize-none bg-transparent px-2 py-1 text-[14px] outline-none" />
            <div className="flex items-center justify-between gap-3 pt-1"><span className="inline-flex items-center gap-1.5 text-[11px] text-muted"><NotebookPen size={13} aria-hidden />Team note, kept on this device. Buyers never see it.</span><Button type="submit" variant="primary" disabled={!text.trim()}><Send size={14} aria-hidden />Add note</Button></div>
          </form>
        </section>
        <aside className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-1">
          <section aria-labelledby="props" className="rounded-card bg-surface p-5"><h2 id="props" className="text-[15px] font-semibold">Properties</h2>
            <dl className="mt-3 space-y-3 text-[13px]">
              <div className="flex items-center justify-between"><dt className="text-muted">Kind</dt><dd className="flex items-center gap-1.5 font-semibold"><Icon size={14} aria-hidden />{label}</dd></div>
              <div className="flex items-center justify-between"><dt className="text-muted">Priority</dt><dd><span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold capitalize ${SEV[issue.severity]}`}>{issue.severity}</span></dd></div>
              <div className="flex items-center justify-between"><dt className="text-muted">Status</dt><dd className="font-semibold">{issue.status === "open" ? "Open" : "Resolved"}</dd></div>
              <div className="flex items-center justify-between"><dt className="text-muted">Delay</dt><dd className="font-semibold tabular-nums">{issue.delayDays ? plural(issue.delayDays, "working day") : "None"}</dd></div>
              <div className="flex items-center justify-between"><dt className="text-muted">Reported by</dt><dd className="font-semibold">{issue.reportedBy}</dd></div>
              <div className="flex items-center justify-between"><dt className="text-muted">Order</dt><dd><Link href={`/orders/${issue.orderId}`} className="font-semibold underline decoration-fg/30 underline-offset-4">{order?.code}</Link></dd></div>
              {p && <div className="flex items-center justify-between"><dt className="text-muted">Delivery</dt><dd><RiskPill risk={p.risk} /></dd></div>}
            </dl></section>
          <section aria-labelledby="more" className="rounded-card bg-surface p-5"><h2 id="more" className="text-[15px] font-semibold">Other issues on this order</h2>
            {siblings.length ? <ul className="mt-3 space-y-2">{siblings.map((s) => <li key={s.id}><Link href={`/issues/${s.id}`} className="block rounded-[14px] bg-sunken px-3 py-2.5 hover:bg-sunken/70"><span className="block truncate text-[13px] font-semibold">{s.description}</span><span className="text-[11px] text-muted">{KINDS[s.kind][0]} · {s.status === "open" ? "Open" : "Resolved"}</span></Link></li>)}</ul> : <p className="mt-3 text-[13px] text-muted">None.</p>}</section>
        </aside>
      </div>
    </>
  );
}
