"use client";

import { ArrowLeft, CalendarCheck, Check, ExternalLink, Funnel, Gauge, MapPin, Plus, Scale, Search, TriangleAlert, UserCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Avatar, btn, Button, Field, Modal, PageHeader, Panel, Tabs } from "@/components/ui";
import { templateById, templates, TODAY } from "@/lib/demo/catalog";
import { canConvert, isOpen, LEAD_STAGES, nextTask, scoreLead, stageLabel } from "@/lib/domain/leads";
import { addDays, diffDays, fmtDate, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Lead, LeadStage } from "@/lib/types";
import { Chip, MiniCard } from "./dashboard-overview";
import { ODDS } from "./deal";
import { contactError, ContactsPanel, MessagesPanel, QuickActions, TasksPanel } from "./crm-panels";

const grade = { Hot: "bg-amber text-on-accent", Warm: "bg-lime text-on-accent", Cold: "bg-sunken text-muted" };
function ScoreDot({ lead }: { lead: Lead }) {
  const s = scoreLead(lead, TODAY);
  return <span title={`${s.grade} lead`} className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${grade[s.grade]}`}>{s.score}<span className="sr-only"> points, {s.grade}</span></span>;
}

export function Leads() {
  const { leads } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const view = params.get("view") === "pipeline" ? "pipeline" : "list";
  const [search, setSearch] = useState("");
  const asked = params.get("view");
  useEffect(() => { if (asked === "forecast") router.replace("/forecast"); }, [asked, router]);
  const picked = leads.find((l) => l.id === params.get("id"));
  const add = params.has("new");
  const needle = search.trim().toLowerCase();
  const matches = (l: Lead) => !needle || `${l.company} ${l.city} ${l.country} ${l.crm.contacts.map((c) => c.name).join(" ")}`.toLowerCase().includes(needle);
  const open = leads.filter((l) => isOpen(l) && matches(l)).sort((a, b) => (nextTask(a.crm.tasks)?.due ?? "9").localeCompare(nextTask(b.crm.tasks)?.due ?? "9"));
  const show = picked ?? open[0] ?? leads[0];
  const due = (l: Lead) => nextTask(l.crm.tasks)?.due;
  const groups: [string, Lead[]][] = [
    ["Late", open.filter((l) => (due(l) ?? "9") < TODAY)], ["Today", open.filter((l) => due(l) === TODAY)],
    ["Coming up", open.filter((l) => (due(l) ?? "") > TODAY)], ["No next step", open.filter((l) => !due(l))], ["Won and lost", leads.filter((l) => !isOpen(l) && matches(l))],
  ];
  return (
    <>
      <PageHeader title="Leads" sub={`${plural(open.length, "open lead")}, ${open.filter((l) => scoreLead(l, TODAY).grade === "Hot").length} hot`}>
        <Tabs label="View" value={view} onChange={(v) => (v === "forecast" ? router.push("/forecast") : router.replace(v === "pipeline" ? "/leads?view=pipeline" : "/leads", { scroll: false }))} items={[["list", "List"], ["pipeline", "Board"], ["forecast", "Forecast"]]} />
        <Link href="/leads?new=1" scroll={false} className={btn("primary")}><Plus size={17} aria-hidden />Add lead</Link>
      </PageHeader>
      {view === "pipeline" ? <Pipeline /> : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
          <div className={`space-y-4 lg:sticky lg:top-22 lg:max-h-[calc(100dvh-104px)] lg:overflow-y-auto lg:rounded-card ${picked ? "max-lg:hidden" : ""}`}>
            <label className="relative block"><Search size={15} aria-hidden className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" /><input type="search" aria-label="Search leads" placeholder="Search leads" value={search} onChange={(e) => setSearch(e.target.value)} className="min-h-[42px] w-full rounded-full bg-surface pr-4 pl-10 text-[14px] ring-1 ring-white/80 outline-none ring-inset focus:ring-2 focus:ring-fg dark:ring-line" /></label>
            {!groups.some(([, g]) => g.length) && <p className="rounded-card bg-surface p-4 text-[13px] text-muted">No lead matches “{search}”.</p>}
            {groups.filter(([, g]) => g.length).map(([name, g]) => (
              <section key={name}><h2 className="mb-2 flex items-center gap-2 px-2 font-semibold">{name}<span className="grid h-6 min-w-6 place-items-center rounded-full bg-surface px-1.5 text-[13px]">{g.length}</span></h2>
                <ul className="space-y-2">{g.map((l) => { const on = show?.id === l.id; const n = nextTask(l.crm.tasks); return (
                  <li key={l.id}><Link href={`/leads?id=${l.id}`} scroll={false} aria-current={on ? "true" : undefined} className={`flex items-center gap-3 rounded-[20px] p-3 transition-colors ${on ? "lg:bg-primary lg:text-white lg:dark:text-on-primary max-lg:bg-surface" : "bg-surface hover:bg-sunken"}`}>
                    <Avatar name={l.crm.contacts[0]?.name ?? l.company} size={42} />
                    <span className="min-w-0 flex-1"><span className="flex items-baseline justify-between gap-2"><span className="truncate font-medium">{l.company}</span><span className={`shrink-0 text-[12px] tabular-nums ${on ? "max-lg:text-muted lg:opacity-80" : "text-muted"}`}>{money(l.valueMinor, l.currency)}</span></span><span className={`block truncate text-[12px] ${on ? "max-lg:text-muted lg:opacity-80" : "text-muted"}`}>{stageLabel(l.stage)}{isOpen(l) ? ` · ${n?.text ?? "Plan the next step"}` : ""}</span></span><ScoreDot lead={l} />
                  </Link></li>); })}</ul></section>))}
          </div>
          {show && <div className={picked ? "" : "max-lg:hidden"}><LeadDetail key={show.id} lead={show} /></div>}
        </div>)}
      {add && <AddLead onClose={() => router.replace("/leads", { scroll: false })} onAdded={(id) => router.push(`/leads?id=${id}`)} />}
    </>
  );
}

function LeadDetail({ lead: l }: { lead: Lead }) {
  const { dispatch } = useApp();
  const router = useRouter();
  const [lose, setLose] = useState(false);
  const c = l.crm.contacts[0];
  const at = LEAD_STAGES.findIndex((s) => s.code === l.stage);
  const on = { kind: "lead", id: l.id } as const;
  const convert = () => { const id = crypto.randomUUID(); dispatch({ type: "convertLead", leadId: l.id, buyerId: id }); router.push(`/buyers?id=${id}`); };
  return (
    <div className="space-y-5">
      <Link href="/leads" className="inline-flex items-center gap-1.5 font-medium lg:hidden"><ArrowLeft size={16} />All leads</Link>
      <section className="wash rounded-card p-5 sm:p-6">
        <div className="flex flex-wrap items-start gap-4">
          <Avatar name={c?.name ?? l.company} size={72} />
          <div className="min-w-0 flex-1"><h2 className="text-[28px] leading-tight font-semibold tracking-tight">{l.company}</h2><p>{c ? `${c.name}${c.title ? `, ${c.title}` : ""}` : "No contact yet"}</p><p className="mt-1 flex items-center gap-1.5 text-[13px] text-muted"><MapPin size={14} aria-hidden />{l.city}, {l.country}</p></div>
          <div className="flex flex-wrap gap-2">
            <Link href={`/leads/${l.id}`} className={btn()}><ExternalLink size={15} aria-hidden />Full page</Link>
            {isOpen(l) && <Button variant="danger" onClick={() => setLose(true)}>Mark lost</Button>}
            {l.buyerId ? <Link href={`/buyers?id=${l.buyerId}`} className={btn("primary")}>Open customer</Link> : isOpen(l) && <Button variant="primary" disabled={!canConvert(l)} title={canConvert(l) ? undefined : "Move the lead to Quoted first"} onClick={convert}><UserCheck size={17} aria-hidden />Make customer</Button>}
            {l.stage === "lost" && <Button onClick={() => dispatch({ type: "moveLead", leadId: l.id, to: "contacted" })}>Reopen lead</Button>}
          </div>
        </div>
        {l.stage === "lost" ? <p className="mt-5 rounded-field bg-surface/70 px-4 py-3">Lost: {l.lostReason ?? "no reason given"}</p> : (
          <ol className="relative mt-6 flex gap-1 overflow-x-auto rounded-full bg-surface/65 p-1" aria-label="Sales process">
            {LEAD_STAGES.map((s, i) => { const locked = !!l.buyerId || s.code === "won"; const done = i < at || l.stage === "won"; return (
              <li key={s.code} className="flex-1"><button type="button" disabled={locked} aria-current={i === at ? "step" : undefined} onClick={() => dispatch({ type: "moveLead", leadId: l.id, to: s.code })}
                className={`flex min-h-10 w-full items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium whitespace-nowrap transition-colors ${i === at ? "bg-primary text-on-primary" : done ? "bg-surface" : "text-muted enabled:hover:bg-surface"}`}>{done && i !== at && <Check size={14} aria-label="Done" />}{s.label}</button></li>); })}
          </ol>)}
      </section>
      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">{([["Deal value", money(l.valueMinor, l.currency)], ["Chance to win", isOpen(l) ? `${Math.round(ODDS[l.stage] * 100)}%` : l.stage === "won" ? "Won" : "Lost"], ["Next step", nextTask(l.crm.tasks) ? (nextTask(l.crm.tasks)!.due < TODAY ? "Late, " : "") + fmtDate(nextTask(l.crm.tasks)!.due) : "None planned"], ["Handled by", l.owner]] as const).map(([k, v]) => <div key={k} className="rounded-card bg-surface px-4 py-3"><dt className="text-[12px] text-muted">{k}</dt><dd className="figure mt-0.5 truncate text-[18px] font-semibold">{v}</dd></div>)}</dl>
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
        <div className="space-y-5"><Score lead={l} />
        <Panel title="What they want"><dl className="space-y-3">{([["Product", templateById(l.templateId).name], ["Quantity", `${num(l.quantity)} pieces`], ["Found us through", l.source], ["Added", fmtDate(l.createdAt)]]).map(([k, v]) => <div key={k} className="flex justify-between gap-4 border-b border-line pb-3 last:border-0 last:pb-0"><dt className="text-muted">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}</dl><div className="mt-5"><QuickActions c={c} /></div></Panel>
        </div>
        <div className="space-y-5"><TasksPanel on={on} crm={l.crm} title="Up next" /><ContactsPanel on={on} crm={l.crm} /><MessagesPanel on={on} crm={l.crm} name={c?.name ?? l.company} /></div>
      </div>
      {lose && <LoseModal lead={l} onClose={() => setLose(false)} />}
    </div>
  );
}

function Score({ lead }: { lead: Lead }) {
  const s = scoreLead(lead, TODAY);
  const ticks = 56;
  return (
    <Panel title="Lead score" action={<span className={`rounded-full px-3 py-1 text-[13px] font-semibold ${grade[s.grade]}`}>{s.grade}</span>}>
      <div className="relative mx-auto aspect-square w-44">
        <svg viewBox="0 0 100 100" aria-hidden className="h-full w-full">{Array.from({ length: ticks }, (_, i) => { const on = i < Math.round((s.score / 100) * ticks); return <line key={i} x1="50" y1="4" x2="50" y2={on ? 14 : 11} strokeWidth="2.4" strokeLinecap="round" transform={`rotate(${(i / ticks) * 360} 50 50)`} className={on ? "stroke-fg" : "stroke-chart-track"} />; })}</svg>
        <p className="figure absolute inset-0 grid place-items-center text-[52px]">{s.score}<span className="sr-only"> out of 100</span></p>
      </div>
      <ul className="mt-4 space-y-2">{s.reasons.map((r) => <li key={r.text} className="flex justify-between gap-3"><span>{r.text}</span><span className="text-muted tabular-nums">{r.points} of {r.max}</span></li>)}</ul>
    </Panel>
  );
}

/** Money per currency, never added across currencies. */
const weighted = (ls: Lead[]) => {
  const m = new Map<Currency, number>();
  for (const l of ls) m.set(l.currency, (m.get(l.currency) ?? 0) + Math.round(l.valueMinor * ODDS[l.stage]));
  return [...m].map(([c, v]) => money(v, c)).join(" · ") || "–";
};
const totals = (ls: Lead[]) => {
  const m = new Map<Currency, number>();
  for (const l of ls) m.set(l.currency, (m.get(l.currency) ?? 0) + l.valueMinor);
  return [...m].map(([c, v]) => money(v, c)).join(" · ") || "–";
};

function Pipeline() {
  const { leads: everyone, dispatch } = useApp();
  const [src, setSrc] = useState("");
  const leads = src ? everyone.filter((l) => l.source === src) : everyone;
  const owners = [...new Set(everyone.map((l) => l.owner))];
  const [over, setOver] = useState<LeadStage | null>(null);
  const open = leads.filter(isOpen);
  const won = leads.filter((l) => l.stage === "won"), lost = leads.filter((l) => l.stage === "lost");
  const rate = won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 100) : null;
  const late = open.filter((l) => (nextTask(l.crm.tasks)?.due ?? "9") < TODAY);
  const month = TODAY.slice(0, 7);
  const closing = open.filter((l) => (nextTask(l.crm.tasks)?.due ?? "").startsWith(month));
  const sizes = new Map<Currency, number[]>();
  for (const l of open) sizes.set(l.currency, [...(sizes.get(l.currency) ?? []), l.valueMinor]);
  const avg = [...sizes].map(([c, v]) => money(Math.round(v.reduce((t, x) => t + x, 0) / v.length), c)).join(" · ") || "–";
  const bars = (items: number[], on?: (i: number) => boolean) => <span aria-hidden className="flex h-10 items-end gap-[3px]">{items.slice(0, 16).map((v, i) => <span key={i} className={`w-[3px] rounded-full ${on?.(i) ? "bg-fg" : "bg-fg/30"}`} style={{ height: `${Math.max((v / Math.max(...items, 1)) * 100, 12)}%` }} />)}</span>;
  const max = Math.max(...LEAD_STAGES.map((s) => leads.filter((l) => l.stage === s.code).length), 1);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-2"><span className="flex -space-x-2" aria-label={`Handled by ${owners.join(", ")}`}>{owners.map((o) => <Avatar key={o} name={o} size={30} className="ring-2 ring-white dark:ring-line" />)}</span><span className="text-[12px] text-muted">{plural(owners.length, "person", "people")} working leads</span></span>
        <select aria-label="Where the lead came from" value={src} onChange={(e) => setSrc(e.target.value)} className="min-h-[38px] rounded-full bg-surface px-4 text-[13px] font-semibold ring-1 ring-white/80 ring-inset dark:ring-line"><option value="">All sources</option>{["Trade fair", "Website", "Referral", "LinkedIn", "Marketplace"].map((x) => <option key={x}>{x}</option>)}</select>
      </div>
      <div className="tile-row mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <MiniCard icon={Funnel} label="Open pipeline" value={totals(open)} chip={<Chip tone="muted">{plural(open.length, "lead")}</Chip>} href="/leads?view=pipeline" visual={bars(open.map((l) => l.valueMinor), (i) => i === 0)} />
        <MiniCard icon={Scale} label="Weighted" value={weighted(open)} chip={<Chip tone="muted">by stage chance</Chip>} href="/forecast" visual={bars(LEAD_STAGES.filter((x) => ODDS[x.code] > 0 && ODDS[x.code] < 1).map((x) => ODDS[x.code]), () => true)} />
        <MiniCard icon={CalendarCheck} label="Next step this month" value={String(closing.length)} chip={<Chip tone="ok">{plural(closing.length, "lead")}</Chip>} href="/calendar" visual={<span aria-hidden className="grid grid-cols-5 gap-[3px]">{open.slice(0, 15).map((l) => <span key={l.id} className={`h-[7px] w-[7px] rounded-full ${closing.includes(l) ? "bg-fg" : "bg-fg/25"}`} />)}</span>} />
        <MiniCard icon={TriangleAlert} label="Stalled" value={String(late.length)} chip={<Chip tone={late.length ? "danger" : "ok"}>{late.length ? "follow up late" : "all on time"}</Chip>} href="/leads" visual={bars(late.length ? late.map((l) => l.valueMinor) : [1], () => true)} />
        <MiniCard icon={Gauge} label="Avg. lead size" value={avg} chip={<Chip tone="muted">{rate === null ? "no wins yet" : `${rate}% win rate`}</Chip>} href="/leads" visual={<span aria-hidden />} />
      </div>
      <div className="relative flex gap-4 overflow-x-auto pb-3" tabIndex={0} role="region" aria-label="Lead pipeline">
        {LEAD_STAGES.map((s) => { const rows = leads.filter((l) => l.stage === s.code); const drop = s.code !== "won"; return (
          <section key={s.code} aria-label={s.label} onDragOver={(e) => { if (drop) { e.preventDefault(); setOver(s.code); } }} onDragLeave={() => setOver(null)} onDrop={(e) => { setOver(null); if (drop) dispatch({ type: "moveLead", leadId: e.dataTransfer.getData("text/plain"), to: s.code }); }}
            className={`flex min-h-64 w-72 shrink-0 flex-col rounded-card bg-surface p-3 transition-shadow xl:w-auto xl:min-w-52 xl:flex-1 ${over === s.code ? "ring-2 ring-fg" : ""}`}>
            <h2 className="flex items-center justify-between px-1.5 pt-1 text-[14px] font-semibold">{s.label}<span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{rows.length}</span></h2>
            <p className="mt-0.5 truncate px-1.5 text-[12px] text-muted tabular-nums">{totals(rows)}</p>
            <span aria-hidden className="mx-1.5 mt-2.5 mb-3 block h-1 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${s.code === "won" ? "bg-ok" : "bg-fg"}`} style={{ width: `${(rows.length / max) * 100}%` }} /></span>
            <ul className="space-y-2.5">{rows.map((l) => { const sc = scoreLead(l, TODAY); const n = nextTask(l.crm.tasks); const isLate = isOpen(l) && n && n.due < TODAY; return (
              <li key={l.id} draggable={isOpen(l)} onDragStart={(e) => e.dataTransfer.setData("text/plain", l.id)} className={`rounded-[18px] bg-solid p-3.5 shadow-[0_6px_18px_-12px_rgb(40_52_100/0.5)] ring-1 ring-white/80 dark:ring-line ${isOpen(l) ? "cursor-grab active:cursor-grabbing" : ""}`}>
                <div className="flex items-start gap-2.5"><Avatar name={l.crm.contacts[0]?.name ?? l.company} size={32} /><span className="min-w-0 flex-1"><Link href={`/leads/${l.id}`} className="line-clamp-2 text-[14px] leading-tight font-semibold hover:underline">{l.company}</Link><span className="block truncate text-[12px] text-muted">{templateById(l.templateId).name}</span></span>
                  <span title={`${sc.grade} lead`} className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${sc.grade === "Hot" ? "bg-danger-soft text-danger-ink" : sc.grade === "Warm" ? "bg-warn-soft text-warn-ink" : "bg-sunken text-muted"}`}>{sc.score}<span className="sr-only"> points, {sc.grade}</span></span></div>
                <div className="mt-3 flex items-end justify-between gap-2"><span className="figure text-[18px] font-semibold tabular-nums">{money(l.valueMinor, l.currency)}</span><span className="text-[11px] text-muted">{num(l.quantity)} pcs</span></div>
                {isOpen(l) && <span className="mt-2.5 flex items-center gap-2" title={`${Math.round(ODDS[l.stage] * 100)}% chance, a planning guess by step`}><span aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${ODDS[l.stage] * 100}%` }} /></span><span className="text-[11px] font-semibold text-muted tabular-nums">{Math.round(ODDS[l.stage] * 100)}%</span></span>}
                {isOpen(l) && <p className={`mt-2 truncate text-[11px] ${isLate ? "font-semibold text-danger-ink" : "text-muted"}`}>{n ? `${isLate ? "Late: " : ""}${n.text}, ${fmtDate(n.due)}` : "No next step"}</p>}
                {isOpen(l) && <select aria-label={`Move ${l.company}`} value={l.stage} onChange={(e) => dispatch({ type: "moveLead", leadId: l.id, to: e.target.value as LeadStage })} className="mt-2.5 min-h-8 w-full rounded-full bg-sunken px-3 text-[12px]">{LEAD_STAGES.filter((x) => x.code !== "won").map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select>}
              </li>); })}{!rows.length && <li className="rounded-[18px] border border-dashed border-fg/20 p-4 text-center text-[12px] text-muted">{drop ? "No leads at this step" : "Quoted leads you make customers show here"}</li>}</ul>
            {isOpen({ stage: s.code } as Lead) && <Link href="/leads?new=1" scroll={false} className="mt-3 flex min-h-9 items-center justify-center gap-1.5 rounded-full text-[12px] font-semibold text-muted hover:bg-sunken hover:text-fg"><Plus size={13} aria-hidden />Add lead</Link>}
            <div className="mt-auto flex items-end justify-between gap-2 border-t border-line/60 px-1.5 pt-3 text-[11px] text-muted"><span>{s.code === "won" ? "Won" : "Weighted"}<b className="figure mt-0.5 block text-[14px] text-fg tabular-nums">{s.code === "won" ? totals(rows) : weighted(rows)}</b></span><span className="text-right">Avg age<b className="mt-0.5 block text-[14px] text-fg tabular-nums">{rows.length ? `${Math.round(rows.reduce((t, l) => t + diffDays(l.createdAt, TODAY), 0) / rows.length)}d` : "–"}</b></span></div>
          </section>); })}
      </div>
    </>
  );
}

function LoseModal({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const { dispatch } = useApp();
  const [reason, setReason] = useState("");
  return <Modal title={`Mark ${lead.company} as lost`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); dispatch({ type: "moveLead", leadId: lead.id, to: "lost", reason: reason.trim() || undefined }); onClose(); }}><Field label="Why did it not work out? (optional)">{(p) => <input {...p} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />}</Field><Button type="submit" variant="danger">Mark lost</Button></form></Modal>;
}

function AddLead({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const { dispatch, members } = useApp();
  const [f, setF] = useState({ company: "", city: "", country: "", name: "", title: "", email: "", phone: "", source: "Trade fair", templateId: templates[0].id, quantity: "", value: "", currency: "USD" });
  const [er, setEr] = useState<Record<string, string | undefined>>({});
  const put = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setEr({ ...er, [k]: undefined }); };
  return (
    <Modal wide title="Add lead" onClose={onClose}>
      <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault();
        const x: typeof er = { ...contactError(f) };
        const q = Number(f.quantity), v = Math.round(Number(f.value) * 100);
        if (!f.company.trim()) x.company = "Enter the company name.";
        if (!f.country.trim()) x.country = "Enter the country.";
        if (!Number.isInteger(q) || q < 1) x.quantity = "Enter a whole number, 1 or more.";
        if (!(v >= 0)) x.value = "Enter an amount.";
        setEr(x); if (Object.values(x).some(Boolean)) return;
        const id = crypto.randomUUID();
        dispatch({ type: "addLead", lead: { id, company: f.company.trim(), city: f.city.trim() || "City not set", country: f.country.trim(), source: f.source as Lead["source"], stage: "new", templateId: f.templateId, quantity: q, valueMinor: v, currency: f.currency as Currency, owner: members[0].name, createdAt: TODAY, buyerId: null,
          crm: { contacts: [{ id: crypto.randomUUID(), name: f.name.trim(), title: f.title.trim(), email: f.email.trim(), phone: f.phone.trim() }], tasks: [{ id: crypto.randomUUID(), text: "Make first contact", due: addDays(TODAY, 1), done: false }], messages: [] } } });
        onClose(); onAdded(id);
      }}>
        <div className="sm:col-span-2"><Field label="Company" error={er.company}>{(p) => <input {...p} autoFocus value={f.company} onChange={put("company")} />}</Field></div>
        <Field label="City">{(p) => <input {...p} value={f.city} onChange={put("city")} />}</Field><Field label="Country" error={er.country}>{(p) => <input {...p} value={f.country} onChange={put("country")} />}</Field>
        <Field label="Contact name" error={er.name}>{(p) => <input {...p} value={f.name} onChange={put("name")} />}</Field><Field label="Job title">{(p) => <input {...p} value={f.title} onChange={put("title")} />}</Field>
        <Field label="Email" error={er.email}>{(p) => <input {...p} type="email" value={f.email} onChange={put("email")} />}</Field><Field label="Phone" error={er.phone}>{(p) => <input {...p} type="tel" value={f.phone} onChange={put("phone")} />}</Field>
        <Field label="Product">{(p) => <select {...p} value={f.templateId} onChange={put("templateId")}>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field><Field label="Quantity" error={er.quantity}>{(p) => <input {...p} inputMode="numeric" value={f.quantity} onChange={put("quantity")} />}</Field>
        <Field label="Expected value" error={er.value}>{(p) => <input {...p} inputMode="decimal" value={f.value} onChange={put("value")} />}</Field><Field label="Currency">{(p) => <select {...p} value={f.currency} onChange={put("currency")}>{["USD", "EUR", "GBP"].map((c) => <option key={c}>{c}</option>)}</select>}</Field>
        <Field label="Found us through">{(p) => <select {...p} value={f.source} onChange={put("source")}>{["Trade fair", "Website", "Referral", "LinkedIn", "Marketplace"].map((c) => <option key={c}>{c}</option>)}</select>}</Field>
        <div className="sm:col-span-2"><Button type="submit" variant="primary">Add lead</Button></div>
      </form>
    </Modal>
  );
}
