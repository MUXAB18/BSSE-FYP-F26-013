"use client";

import { Check, ClipboardList, Search, Send } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Avatar, Empty, PageHeader } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { nextTask } from "@/lib/domain/leads";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { nowIso, useApp, type CrmRef } from "@/lib/store";
import type { CrmMessage, CrmRecord } from "@/lib/types";
import { Head } from "./dashboard-overview";
import { CHANNEL } from "./deal";

interface Thread { key: string; on: CrmRef; name: string; person: string; href: string; crm: CrmRecord; kind: "Lead" | "Customer"; last: CrmMessage; waiting: boolean }

/** Every conversation we have logged, newest first. Messages are logged here, nothing is sent from Exora. */
export function Inbox() {
  const { leads, buyers, dispatch } = useApp();
  const [pick, setPick] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [text, setText] = useState("");
  const [channel, setChannel] = useState<CrmMessage["channel"]>("WhatsApp");
  const [only, setOnly] = useState<"all" | "waiting">("all");
  const threads = useMemo<Thread[]>(() => {
    const out: Thread[] = [];
    for (const l of leads) if (l.crm.messages.length && l.stage !== "lost") out.push({ key: `lead-${l.id}`, on: { kind: "lead", id: l.id }, name: l.company, person: l.crm.contacts[0]?.name ?? l.company, href: `/leads/${l.id}`, crm: l.crm, kind: "Lead", last: l.crm.messages[l.crm.messages.length - 1], waiting: false });
    for (const b of buyers) if (b.crm.messages.length) out.push({ key: `buyer-${b.id}`, on: { kind: "buyer", id: b.id }, name: b.name, person: b.crm.contacts[0]?.name ?? b.name, href: `/buyers?id=${b.id}`, crm: b.crm, kind: "Customer", last: b.crm.messages[b.crm.messages.length - 1], waiting: false });
    return out.map((t) => ({ ...t, waiting: t.last.from === "them" })).sort((a, b) => b.last.at.localeCompare(a.last.at));
  }, [leads, buyers]);
  const shown = threads.filter((t) => (only === "all" || t.waiting) && (t.name + t.person).toLowerCase().includes(q.trim().toLowerCase()));
  const cur = threads.find((t) => t.key === pick) ?? shown[0];
  const waiting = threads.filter((t) => t.waiting).length;
  const send = (e: React.FormEvent) => { e.preventDefault(); if (!cur || !text.trim()) return; dispatch({ type: "addMessage", on: cur.on, message: { id: crypto.randomUUID(), at: nowIso(), from: "us", channel, text: text.trim() } }); setText(""); };
  const n = cur && nextTask(cur.crm.tasks);
  const sugg = cur?.waiting ? ["Thank you, I will send details today.", "Can we speak on a call tomorrow?"] : ["Just checking in on this.", "Any news on the order?"];
  return (
    <>
      <PageHeader title="Inbox" sub={`${threads.length} conversations · ${waiting} waiting for you`} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[300px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)_300px]">
        <section className="rounded-card bg-surface p-3" aria-label="Conversations">
          <div className="flex items-center gap-2 rounded-full bg-sunken px-3"><Search size={15} className="text-muted" aria-hidden /><input aria-label="Search conversations" placeholder="Search" className="min-w-0 flex-1 bg-transparent py-2.5 outline-none" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <div className="mt-2 flex gap-1" role="group" aria-label="Show">{([["all", "All"], ["waiting", `Waiting ${waiting}`]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(k)} className={`rounded-full px-3 py-1.5 text-[12px] font-semibold ${only === k ? "bg-primary text-on-primary" : "text-muted hover:bg-sunken"}`}>{l}</button>)}</div>
          <ul className="mt-2 max-h-[560px] space-y-0.5 overflow-y-auto">{shown.map((t) => (
            <li key={t.key}><button type="button" aria-current={cur?.key === t.key} onClick={() => setPick(t.key)} className={`flex w-full items-start gap-3 rounded-[16px] px-2.5 py-2.5 text-left transition-colors ${cur?.key === t.key ? "bg-sunken" : "hover:bg-sunken/60"}`}>
              <Avatar name={t.person} size={36} /><span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className="truncate text-[14px] font-semibold">{t.person}</span><span className="shrink-0 text-[11px] text-muted">{fmtDate(t.last.at.slice(0, 10))}</span></span><span className="block truncate text-[12px] text-muted">{t.name}</span><span className="mt-0.5 block truncate text-[12px]">{t.last.from === "us" ? "You: " : ""}{t.last.text}</span></span>
              {t.waiting && <span aria-label="Waiting for your reply" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-danger" />}</button></li>))}
            {!shown.length && <li><Empty title="No conversations" /></li>}</ul>
        </section>
        {cur ? <section className="flex min-h-[420px] min-w-0 flex-col rounded-card bg-surface p-4" aria-label="Conversation">
          <div className="mb-3 flex items-center gap-3"><Avatar name={cur.person} size={40} /><div className="min-w-0 flex-1"><p className="truncate font-semibold">{cur.person}</p><p className="truncate text-[12px] text-muted">{cur.name} · {cur.kind}</p></div><Link href={cur.href} className="rounded-full bg-sunken px-3.5 py-2 text-[13px] font-semibold hover:bg-primary hover:text-on-primary">Open {cur.kind.toLowerCase()}</Link></div>
          <ol className="flex-1 space-y-2.5 overflow-y-auto" tabIndex={0} aria-label="Messages">{cur.crm.messages.map((m) => { const Icon = CHANNEL[m.channel]; return (
            <li key={m.id} className={`flex flex-col ${m.from === "us" ? "items-end" : "items-start"}`}><div className={`max-w-[82%] rounded-[18px] px-4 py-2.5 ${m.from === "us" ? "rounded-br-md bg-primary text-white dark:text-on-primary" : "rounded-bl-md bg-sunken"}`}><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p></div><span className="mt-1 flex items-center gap-1 px-1 text-[11px] text-muted"><Icon size={11} aria-hidden />{fmtDateTime(m.at)}</span></li>); })}</ol>
          <div className="mt-3 flex flex-wrap gap-1.5"><span className="self-center text-[12px] text-muted">Suggested</span>{sugg.map((s) => <button key={s} type="button" onClick={() => setText(s)} className="rounded-full bg-sunken px-3 py-1.5 text-[12px] font-medium hover:bg-line">{s}</button>)}</div>
          <form onSubmit={send} className="mt-2 flex items-center gap-2 rounded-full bg-sunken py-1.5 pr-1.5 pl-4"><input aria-label="Message to log" placeholder={`Log a message to ${cur.person}`} className="min-w-0 flex-1 bg-transparent py-1.5 outline-none" value={text} onChange={(e) => setText(e.target.value)} />
            <select aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value as CrmMessage["channel"])} className="rounded-full bg-surface px-2.5 py-1.5 text-[12px] font-semibold">{(["WhatsApp", "Email", "Call"] as const).map((x) => <option key={x}>{x}</option>)}</select>
            <button type="submit" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-[13px] font-semibold text-on-primary"><Send size={14} aria-hidden />Log</button></form>
        </section> : <Empty title="No conversation selected" />}
        {cur && <aside className="space-y-4 max-xl:hidden">
          <section className="rounded-card bg-surface p-5"><Head icon={ClipboardList} label="Next step" />{n ? <><p className="mt-3 text-[14px] font-medium">{n.text}</p><p className={`mt-1 text-[12px] ${n.due < TODAY ? "font-semibold text-danger-ink" : "text-muted"}`}>{n.due < TODAY ? "Late, " : "Due "}{fmtDate(n.due)}</p></> : <p className="mt-3 text-[13px] text-muted">No open steps.</p>}</section>
          <section className="rounded-card bg-surface p-5"><Head icon={Check} label="Recent activity" /><ul className="mt-3 space-y-2.5">{[...cur.crm.messages].reverse().slice(0, 5).map((m) => { const Icon = CHANNEL[m.channel]; return <li key={m.id} className="flex items-center gap-2.5 text-[13px]"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-sunken text-muted"><Icon size={13} aria-hidden /></span><span className="min-w-0 flex-1 truncate">{m.from === "us" ? "You sent" : "They wrote"} by {m.channel}</span><span className="shrink-0 text-[11px] text-muted">{fmtDate(m.at.slice(0, 10))}</span></li>; })}</ul></section>
        </aside>}
      </div>
    </>
  );
}
