"use client";

import { Calendar, Check, ClipboardCheck, ListChecks, Mail, MessageCircle, Phone, Send, Sparkles, UserCheck, Users, Activity, FileText } from "lucide-react";
import Link from "next/link";
import { notFound, useRouter } from "next/navigation";
import { useState } from "react";
import { Avatar, btn, Button, Empty, PageHeader } from "@/components/ui";
import { templateById, TODAY } from "@/lib/demo/catalog";
import { canConvert, isOpen, nextTask } from "@/lib/domain/leads";
import { useScorer, useStages } from "@/lib/settings";
import { fmtDate, fmtDateTime, money, num } from "@/lib/format";
import { nowIso, useApp } from "@/lib/store";
import type { CrmMessage, LeadStage } from "@/lib/types";
import { Chip, Head } from "./dashboard-overview";
import { QuickActions } from "./crm-panels";

export const ODDS: Record<LeadStage, number> = { new: 0.1, contacted: 0.25, sampling: 0.45, quoted: 0.7, won: 1, lost: 0 };
export const CHANNEL = { WhatsApp: MessageCircle, Email: Mail, Call: Phone } as const;
const glass = "rounded-card bg-surface p-5";

/** One lead as a full page: where it stands, the best next move, and everything said so far. */
export function Deal({ id }: { id: string }) {
  const stages = useStages();
  const score = useScorer();
  const { leads, dispatch } = useApp();
  const router = useRouter();
  const l = leads.find((x) => x.id === id);
  const [text, setText] = useState("");
  const [channel, setChannel] = useState<CrmMessage["channel"]>("WhatsApp");
  if (!l) return notFound();
  const c = l.crm.contacts[0];
  const at = stages.findIndex((s) => s.code === l.stage);
  const sc = score(l);
  const n = nextTask(l.crm.tasks);
  const on = { kind: "lead", id: l.id } as const;
  const feed = [
    ...l.crm.messages.map((m) => ({ key: m.id, at: m.at, kind: "msg" as const, m })),
    ...l.crm.tasks.filter((t) => t.done).map((t) => ({ key: t.id, at: `${t.due}T00:00`, kind: "task" as const, t })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const convert = () => { const b = crypto.randomUUID(); dispatch({ type: "convertLead", leadId: l.id, buyerId: b }); router.push(`/buyers?id=${b}`); };
  const send = (e: React.FormEvent) => { e.preventDefault(); if (!text.trim()) return; dispatch({ type: "addMessage", on, message: { id: crypto.randomUUID(), at: nowIso(), from: "us", channel, text: text.trim() } }); setText(""); };
  const suggestion = n ? n.text : l.stage === "quoted" ? "Ask for a decision and agree a first order." : l.stage === "sampling" ? "Check the samples arrived and ask for feedback." : "Reply and agree the next step with a date.";
  const mail = c?.email ? `mailto:${c.email}?subject=${encodeURIComponent(`${templateById(l.templateId).name} for ${l.company}`)}` : undefined;
  return (
    <>
      <PageHeader title={l.company} sub={`${templateById(l.templateId).name} · ${num(l.quantity)} pieces`}>
        <Link href="/leads?view=pipeline" className={btn("secondary")}>All leads</Link>
        {isOpen(l) && <Button variant="danger" onClick={() => dispatch({ type: "moveLead", leadId: l.id, to: "lost", reason: "Marked lost from the deal page" })}>Mark lost</Button>}
        {l.buyerId ? <Link href={`/buyers?id=${l.buyerId}`} className={btn("primary")}>Open customer</Link> : isOpen(l) && <Button variant="primary" disabled={!canConvert(l)} title={canConvert(l) ? undefined : "Move the lead to Quoted first"} onClick={convert}><UserCheck size={16} aria-hidden />Make customer</Button>}
      </PageHeader>
      {l.stage !== "lost" && <ol aria-label="Sales process" className="mb-4 flex gap-1 overflow-x-auto rounded-full bg-surface p-1">
        {stages.map((s, i) => { const locked = !!l.buyerId || s.code === "won"; const done = i < at || l.stage === "won"; return (
          <li key={s.code} className="min-w-0 flex-1"><button type="button" disabled={locked} aria-current={i === at ? "step" : undefined} onClick={() => dispatch({ type: "moveLead", leadId: l.id, to: s.code })} className={`flex min-h-10 w-full items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-semibold whitespace-nowrap transition-colors ${i === at ? "bg-primary text-on-primary" : done ? "text-fg" : "text-muted enabled:hover:bg-sunken"}`}>{done && i !== at && <Check size={14} aria-label="Done" />}{s.label}</button></li>); })}
      </ol>}
      {l.stage === "lost" && <p className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card bg-danger-soft px-5 py-3 text-danger-ink">Lost: {l.lostReason ?? "no reason given"}<Button onClick={() => dispatch({ type: "moveLead", leadId: l.id, to: "contacted" })}>Reopen lead</Button></p>}
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[["Deal value", money(l.valueMinor, l.currency), `${sc.grade} lead · ${sc.score} points`], ["Chance to win", `${Math.round(ODDS[l.stage] * 100)}%`, "A planning guess by step"], ["Next step due", n ? fmtDate(n.due) : "Not set", n && n.due < TODAY ? "Late" : n ? "On time" : "Add a next step"], ["Handled by", l.owner, `${l.city}, ${l.country}`]].map(([k, v, s]) => (
          <div key={k} className="rounded-card bg-surface p-4"><p className="text-[12px] text-muted">{k}</p><p className="figure mt-1 truncate text-[22px] font-semibold tabular-nums">{v}</p><p className="mt-0.5 truncate text-[12px] text-muted">{s}</p></div>))}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          {isOpen(l) && <section className={`${glass} bg-solid`} aria-label="Next best step">
            <div className="flex items-center gap-2 text-[13px] font-semibold"><span className="grid h-7 w-7 place-items-center rounded-full bg-primary text-on-primary"><Sparkles size={14} aria-hidden /></span>Next best step<Chip>Suggested</Chip></div>
            <p className="mt-3 text-[15px]">{suggestion}</p>
            <div className="mt-4 flex flex-wrap gap-2">{mail && <a href={mail} className={btn("primary")}><Mail size={16} aria-hidden />Draft email</a>}{n && <Button onClick={() => dispatch({ type: "toggleTask", on, taskId: n.id })}><ClipboardCheck size={16} aria-hidden />Mark step done</Button>}</div>
          </section>}
          <section className={glass} aria-label="Activity">
            <Head icon={Activity} label="Activity" />
            <form onSubmit={send} className="mt-3 flex items-center gap-2 rounded-full bg-sunken py-1.5 pr-1.5 pl-4">
              <input aria-label="Log a call or note" placeholder="Log a call, add a note…" className="min-w-0 flex-1 bg-transparent py-1.5 outline-none" value={text} onChange={(e) => setText(e.target.value)} />
              <select aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value as CrmMessage["channel"])} className="rounded-full bg-surface px-2.5 py-1.5 text-[12px] font-semibold">{(["WhatsApp", "Email", "Call"] as const).map((x) => <option key={x}>{x}</option>)}</select>
              <button type="submit" aria-label="Log" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-on-primary"><Send size={15} aria-hidden /></button>
            </form>
            {feed.length ? <ol className="mt-4 space-y-1">{feed.map((f) => { const Icon = f.kind === "msg" ? CHANNEL[f.m.channel] : Check; return (
              <li key={f.key} className="flex gap-3 rounded-[16px] px-2 py-2.5 hover:bg-sunken/70"><span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sunken text-muted"><Icon size={15} aria-hidden /></span>
                <div className="min-w-0 flex-1"><p className="text-[14px] font-medium">{f.kind === "msg" ? (f.m.from === "us" ? `You, by ${f.m.channel}` : `${c?.name ?? l.company}, by ${f.m.channel}`) : "Step done"}</p><p className="text-[13px] text-muted [overflow-wrap:anywhere]">{f.kind === "msg" ? f.m.text : f.t.text}</p></div>
                <span className="shrink-0 text-[12px] text-muted">{f.kind === "msg" ? fmtDateTime(f.m.at) : fmtDate(f.at.slice(0, 10))}</span></li>); })}</ol> : <div className="mt-4"><Empty title="Nothing logged yet" /></div>}
          </section>
        </div>
        <aside className="min-w-0 space-y-4">
          <section className={glass}><Head icon={Users} label="People on this deal" />
            <ul className="mt-3 space-y-3">{l.crm.contacts.map((p, i) => <li key={p.id} className="flex items-center gap-3"><Avatar name={p.name} size={38} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.name}</span><span className="block truncate text-[12px] text-muted">{p.title || "No job title"}</span></span>{i === 0 && <Chip>Main</Chip>}</li>)}{!l.crm.contacts.length && <li className="text-muted">No one added yet.</li>}</ul>
            <div className="mt-4"><QuickActions c={c} /></div>
          </section>
          <section className={glass}><Head icon={FileText} label="Deal details" />
            <dl className="mt-3 space-y-2.5 text-[14px]">{[["Product", templateById(l.templateId).name], ["Quantity", `${num(l.quantity)} pieces`], ["Value", money(l.valueMinor, l.currency)], ["Found us through", l.source], ["Added", fmtDate(l.createdAt)]].map(([k, v]) => <div key={k} className="flex justify-between gap-3 border-b border-line/60 pb-2 last:border-0"><dt className="text-muted">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}</dl>
          </section>
          <section className={glass}><Head icon={ListChecks} label="Open steps" />
            <ul className="mt-3 space-y-2">{l.crm.tasks.filter((t) => !t.done).map((t) => <li key={t.id}><button type="button" onClick={() => dispatch({ type: "toggleTask", on, taskId: t.id })} className="flex w-full items-start gap-3 rounded-[14px] bg-sunken px-3 py-2.5 text-left"><Calendar size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden /><span className="min-w-0 flex-1 text-[13px]">{t.text}</span><span className={`shrink-0 text-[12px] ${t.due < TODAY ? "font-semibold text-danger-ink" : "text-muted"}`}>{fmtDate(t.due)}</span></button></li>)}{!l.crm.tasks.some((t) => !t.done) && <li className="text-[13px] text-muted">No open steps.</li>}</ul>
          </section>
        </aside>
      </div>
    </>
  );
}
