"use client";

import {
  AlarmClock, ArrowRight, Banknote, ChevronLeft, ChevronRight, FileCheck2, Hand, PackageCheck, PhoneCall, Scissors, Shirt, TriangleAlert, Volleyball, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { OutputChart, PromiseTimeline, StageLoadChart } from "@/components/charts";
import { Avatar, btn, iconBtn, Meter, Panel, RiskPill, Stitches, Tabs } from "@/components/ui";
import { stageName, templateById, TODAY } from "@/lib/demo/catalog";
import { isOpen, nextTask, scoreLead } from "@/lib/domain/leads";
import { currentStageIndex, isActive, producedPct } from "@/lib/domain/orders";
import { milestoneStatus, outstanding, paidPct, unpaidBeforeShipment } from "@/lib/domain/payments";
import { stageLoads } from "@/lib/domain/wip";
import { addDays, diffDays, fmtDate, fmtDateTime, fmtLongDate, fmtRange, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Order } from "@/lib/types";

type Todo = { key: string; rank: number; icon: LucideIcon; tone: string; title: string; detail: string; href: string; cta: string };

const PRODUCT: Record<string, LucideIcon> = { Football: Volleyball, Gloves: Hand, Garment: Shirt, Surgical: Scissors };
const CARD = { late: "bg-danger-soft", at_risk: "bg-accent-soft", on_track: "bg-info-soft" };

export function Dashboard() {
  const app = useApp();
  const { orders, promises, reports, issues, buyerName, assigneeName, dailyOutput, leads, members } = app;
  const [all, setAll] = useState(false);
  const active = orders.filter(isActive);
  const running = orders.filter((o) => promises.has(o.id));
  const count = (r: string) => [...promises.values()].filter((p) => p.risk === r).length;
  const late = count("late"), atRisk = count("at_risk");
  const pending = reports.filter((r) => r.status === "pending_approval");
  const overall = active.length ? Math.round(active.reduce((t, o) => t + producedPct(o) * o.quantity, 0) / active.reduce((t, o) => t + o.quantity, 0)) : 0;
  const today = dailyOutput[dailyOutput.length - 1].qty;

  const overdue = active.concat(orders.filter((o) => o.status === "shipped")).flatMap((o) =>
    o.milestones.filter((m) => milestoneStatus(m, TODAY) === "overdue").map((m) => ({ o, m })));
  // Currencies are never added together.
  const owed = new Map<Currency, number>();
  for (const { o, m } of overdue) owed.set(o.currency, (owed.get(o.currency) ?? 0) + outstanding(m));

  const todos: Todo[] = [];
  for (const o of running) {
    const p = promises.get(o.id)!;
    if (p.risk === "on_track") continue;
    const who = p.critical ? `${p.critical.stageName} at ${assigneeName(p.critical.assignee)}` : "Waiting for dispatch";
    const pace = p.critical && p.critical.rateRatio < 0.95 ? `, running at ${Math.round(p.critical.rateRatio * 100)}% of usual speed` : " decides the date";
    todos.push({
      key: o.id, rank: p.risk === "late" ? 0 : 2, icon: p.risk === "late" ? AlarmClock : TriangleAlert, tone: p.risk === "late" ? "text-danger" : "text-warn",
      title: p.risk === "late" ? `${o.code} will miss ${fmtDate(o.promisedShipDate)}` : `${o.code} may miss ${fmtDate(o.promisedShipDate)}`,
      detail: `${who}${pace}`, href: `/orders/${o.id}?tab=lots`, cta: "Re-plan",
    });
  }
  for (const o of orders.filter((x) => x.status === "ready_to_ship" && unpaidBeforeShipment(x) > 0))
    todos.push({ key: `ship-${o.id}`, rank: 1, icon: PackageCheck, tone: "text-warn", title: `${o.code} is packed but not fully paid`, detail: `${money(unpaidBeforeShipment(o), o.currency)} from ${buyerName(o.buyerId)} is due before it ships`, href: `/orders/${o.id}?tab=payments`, cta: "Check payment" });
  for (const { o, m } of overdue)
    todos.push({ key: m.id, rank: 3, icon: Banknote, tone: "text-danger", title: `${m.label} overdue on ${o.code}`, detail: `${money(outstanding(m), o.currency)} from ${buyerName(o.buyerId)}, ${plural(diffDays(m.dueDate!, TODAY), "day")} late`, href: `/orders/${o.id}?tab=payments`, cta: "Open payment" });
  if (pending.length)
    todos.push({ key: "reports", rank: 1.5, icon: FileCheck2, tone: "text-info", title: `${plural(pending.length, "buyer report")} waiting for approval`, detail: [...new Set(pending.map((r) => buyerName(r.buyerId)))].join(", "), href: "/reports", cta: "Review" });
  for (const i of issues.filter((x) => x.status === "open")) {
    const o = orders.find((x) => x.id === i.orderId);
    todos.push({ key: i.id, rank: 4, icon: TriangleAlert, tone: "text-warn", title: i.description, detail: `${o?.code}, reported by ${i.reportedBy}`, href: `/orders/${i.orderId}?tab=timeline`, cta: "Open" });
  }
  const followUps = leads.filter((l) => isOpen(l) && (nextTask(l.crm.tasks)?.due ?? "9") <= TODAY);
  if (followUps.length)
    todos.push({ key: "leads", rank: 2.5, icon: PhoneCall, tone: "text-info", title: `${plural(followUps.length, "lead")} to follow up today`, detail: followUps.map((l) => l.company).join(", "), href: "/leads", cta: "Open leads" });
  todos.sort((a, b) => a.rank - b.rank);

  const openLeads = leads.filter(isOpen);
  const urgency = { late: 0, at_risk: 1, on_track: 2 };
  const ranked = [...running].filter((o) => o.status === "in_production").sort((a, b) => urgency[promises.get(a.id)!.risk] - urgency[promises.get(b.id)!.risk] || a.promisedShipDate!.localeCompare(b.promisedShipDate!));
  const [first, ...others] = ranked;
  const parts = [
    { name: "Late", n: late, cls: "bg-coral", href: "/orders?risk=late" }, { name: "At risk", n: atRisk, cls: "bg-accent", href: "/orders?risk=at_risk" },
    { name: "On track", n: count("on_track"), cls: "bg-lime", href: "/orders?risk=on_track" }, { name: "Draft", n: orders.filter((o) => o.status === "draft").length, cls: "tex-dots", href: "/orders?status=draft" },
    { name: "Shipped or closed", n: orders.filter((o) => o.status === "shipped" || o.status === "closed").length, cls: "tex-hatch", href: "/orders" },
  ].filter((p) => p.n);
  const figures = [
    { label: "Pieces finished today", value: num(today), note: "across all stages", href: "/production" },
    { label: "Open leads", value: num(openLeads.length), note: `${openLeads.filter((l) => scoreLead(l, TODAY).grade === "Hot").length} hot`, href: "/leads" },
    { label: "Reports to approve", value: num(pending.length), note: pending.length ? "before customers see them" : "all caught up", href: "/reports" },
    { label: "Overdue payments", value: num(overdue.length), note: [...owed].map(([c, v]) => money(v, c)).join(" + ") || "nothing overdue", href: "/payments" },
  ];
  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_350px]">
        <div className="min-w-0 space-y-5">
          <section className="rounded-card bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h1 className="text-[30px] leading-tight font-semibold tracking-tight">Hello, {members[0].name.split(" ")[0]}</h1><p className="mt-0.5 text-muted">{fmtLongDate(TODAY)}. {late ? `${plural(late, "order")} will be late` : "No order is late"} and {atRisk} {atRisk === 1 ? "is" : "are"} at risk.</p></div>
              <Link href="/orders" className={btn()}>See all orders</Link>
            </div>
            {first && <Featured o={first} />}
          </section>

          <section className="rounded-card bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
              <div><h2 className="text-muted">Active orders</h2><p className="mt-2 flex items-end gap-3"><span className="figure text-[64px]">{active.length}</span><span className="mb-1.5 rounded-full bg-accent px-2.5 py-1 text-[13px] leading-none font-semibold text-on-accent">{overall}% produced</span></p></div>
              <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">{parts.map((p) => <li key={p.name} className="flex items-center gap-2"><span className={`h-3 w-3 rounded-[4px] ${p.cls}`} />{p.name}</li>)}</ul>
            </div>
            <div className="mt-4 flex gap-1.5">{parts.map((p) => <Link key={p.name} href={p.href} aria-label={`${p.n} ${p.name.toLowerCase()}`} title={`${p.n} ${p.name.toLowerCase()}`} className="group min-w-8" style={{ flexGrow: p.n, flexBasis: 0 }}><span className="mb-1.5 block font-medium tabular-nums">{p.n}</span><span className={`block h-12 rounded-[16px] transition-opacity group-hover:opacity-80 ${p.cls}`} /></Link>)}</div>
            <div className="mt-7 grid grid-cols-2 gap-x-6 gap-y-6 lg:grid-cols-4">{figures.map((k) => (
              <Link key={k.label} href={k.href} className="group border-t border-line pt-4"><span className="block text-muted group-hover:text-fg">{k.label}</span><span className="figure mt-2.5 block text-[42px]">{k.value}</span><span className="mt-2 block text-[13px] text-muted">{k.note}</span></Link>))}</div>
          </section>

        <Panel title="Needs you today" flush action={todos.length > 5 && <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={btn()}>{all ? "Show fewer" : `Show all ${todos.length}`}</button>}>
          {todos.length ? <ul className="px-2 pb-2">{(all ? todos : todos.slice(0, 5)).map((t) => (
            <li key={t.key}><Link href={t.href} className="group flex items-center gap-3.5 rounded-[18px] px-3 py-2.5 transition-colors hover:bg-sunken">
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken group-hover:bg-surface ${t.tone}`}><t.icon size={18} aria-hidden /></span>
              <span className="min-w-0 flex-1"><span className="block font-medium">{t.title}</span><span className="block text-[13px] text-muted">{t.detail}</span></span>
              <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium max-sm:sr-only">{t.cta}<ArrowRight size={14} aria-hidden /></span></Link></li>))}</ul>
            : <p className="px-5 pb-5 text-muted">Nothing is waiting for you. New risks, approvals and issues show up here.</p>}
        </Panel>
          <section aria-labelledby="running"><div className="mb-3 flex items-center justify-between px-1"><h2 id="running" className="text-[17px] font-semibold tracking-tight">In production</h2><More href="/orders?status=in_production" label="All running orders" /></div>
            <div className="grid gap-4 md:grid-cols-3">{others.slice(0, 3).map((o) => <RunningCard key={o.id} o={o} />)}</div></section>
        </div>
        <div className="grid gap-5 md:max-xl:grid-cols-2">
          <Agenda />
          <Panel title="Leads to follow up" action={<More href="/leads" label="All leads" />} flush><ul className="px-2 pb-2">{openLeads.sort((a, b) => scoreLead(b, TODAY).score - scoreLead(a, TODAY).score).slice(0, 3).map((l) => { const s = scoreLead(l, TODAY); return (
            <li key={l.id}><Link href={`/leads?id=${l.id}`} className="flex items-center gap-3 rounded-[18px] px-3 py-2.5 transition-colors hover:bg-sunken"><Avatar name={l.crm.contacts[0]?.name ?? l.company} size={40} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{l.company}</span><span className="block truncate text-[13px] text-muted">{nextTask(l.crm.tasks)?.text ?? "Plan the next step"}</span></span><span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${s.grade === "Hot" ? "bg-accent text-on-accent" : "bg-sunken"}`}>{s.score}<span className="sr-only"> points</span></span></Link></li>); })}</ul></Panel>
          <Inbox />
        </div>
      </div>
      <Insights />
    </div>
  );
}

const VIEWS = [["dates", "Delivery dates"], ["output", "Daily output"], ["waiting", "Waiting work"], ["money", "Produced and paid"], ["vendors", "Vendor speed"], ["updates", "Latest updates"]] as [View, string][];
type View = "dates" | "output" | "waiting" | "money" | "vendors" | "updates";
const ABOUT: Record<View, string> = {
  dates: "When each order will really be ready, recalculated after every update", output: "Pieces finished across all stages, last 14 days", waiting: "Pieces at each stage, slowest to clear first",
  money: "Are you ahead of the money?", vendors: "Compared with each vendor’s usual rate", updates: "What was recorded last",
};
/** The detail behind the dashboard, one view at a time. */
function Insights() {
  const app = useApp();
  const { orders, promises, vendors } = app;
  const [view, setView] = useState<View>("dates");
  const running = orders.filter((o) => promises.has(o.id));
  const activity = orders.flatMap((o) => o.events.map((e) => ({ ...e, o }))).sort((a, b) => b.at.localeCompare(a.at) || b.seq - a.seq).slice(0, 7);
  return (
    <Panel flush title="Look closer" sub={ABOUT[view]} action={<Tabs inset label="Look closer" value={view} onChange={setView} items={VIEWS} />}>
      {view === "dates" && <PromiseTimeline orders={[...running].sort((a, b) => a.promisedShipDate!.localeCompare(b.promisedShipDate!))} />}
      {view === "output" && <div className="px-5 pt-3 pb-4"><OutputChart /></div>}
      {view === "waiting" && <div className="px-5 pb-4"><StageLoadChart loads={stageLoads(orders, app).slice(0, 6)} /></div>}
      {view === "money" && <div className="px-5 pb-5">
        <div className="mb-4 flex gap-5 text-[13px] text-muted"><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-1" />Produced</span><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-2" />Paid</span></div>
        <ul className="grid gap-x-10 gap-y-5 md:grid-cols-2">{running.filter((o) => producedPct(o) > 0).sort((a, b) => producedPct(b) - paidPct(b) - (producedPct(a) - paidPct(a))).slice(0, 6).map((o) => { const made = producedPct(o), paid = paidPct(o); return (
          <li key={o.id}><Link href={`/orders/${o.id}?tab=payments`} className="block rounded-sm hover:underline"><span className="mb-1 block font-semibold">{o.code}</span>
            <span className="grid grid-cols-[1fr_40px] items-center gap-x-3 gap-y-1 text-[13px] tabular-nums"><Meter value={made} label={`${o.code} produced`} /><span className="text-right">{made}%</span><Meter value={paid} tone="chart-2" label={`${o.code} paid`} /><span className="text-right">{paid}%</span></span></Link></li>); })}</ul></div>}
      {view === "vendors" && <table className="w-full"><thead><tr><th className="th pl-5!">Vendor</th><th className="th text-right!">Speed</th><th className="th pr-5! text-right!">On time</th></tr></thead>
        <tbody>{[...vendors].sort((a, b) => a.rateRatio - b.rateRatio).slice(0, 6).map((v) => (
          <tr key={v.id}><td className="td pl-5!"><span className="block font-semibold">{v.name}</span><span className="block text-[13px] text-muted">{v.capabilities.map(stageName).join(", ")}</span></td>
            <td className={`td text-right ${v.rateRatio < 0.75 ? "text-danger-ink" : v.rateRatio < 0.9 ? "text-warn-ink" : ""}`}>{Math.round(v.rateRatio * 100)}%</td><td className="td pr-5! text-right">{v.onTimePct === null ? "New" : `${v.onTimePct}%`}</td></tr>))}</tbody></table>}
      {view === "updates" && <ul>{activity.map((e) => (
        <li key={`${e.o.id}-${e.seq}`} className="border-t border-line"><Link href={`/orders/${e.o.id}?tab=timeline`} className="block px-5 py-2.5 hover:bg-sunken"><span className="block">{e.text}</span><span className="block text-[13px] text-muted">{e.o.code}, {e.actor}, {fmtDateTime(e.at)}</span></Link></li>))}</ul>}
    </Panel>
  );
}

export function Inbox() {
  const { buyers, leads } = useApp();
  const rows = buyers.flatMap((b) => b.crm.messages.map((m) => ({ ...m, who: b.crm.contacts[0]?.name ?? b.name, href: `/buyers?id=${b.id}` })))
    .concat(leads.flatMap((l) => l.crm.messages.map((m) => ({ ...m, who: l.crm.contacts[0]?.name ?? l.company, href: `/leads?id=${l.id}` }))))
    .filter((m) => m.from === "them").sort((a, b) => b.at.localeCompare(a.at)).slice(0, 3);
  return (
    <Panel title="Inbox" flush><ul className="space-y-1.5 px-3 pb-3">{rows.map((m, i) => (
      <li key={m.id}><Link href={m.href} className={`flex gap-3 rounded-[20px] p-3 transition-colors ${i === 0 ? "bg-primary text-white dark:text-on-primary" : "bg-sunken hover:bg-primary-soft"}`}><Avatar name={m.who} size={40} /><span className="min-w-0"><span className="block font-semibold">{m.who}</span><span className="line-clamp-2 text-[13px]">{m.text}</span><span className={`block text-[13px] ${i === 0 ? "opacity-80" : "text-muted"}`}>{m.channel}, {fmtDateTime(m.at)}</span></span></Link></li>))}
      {!rows.length && <li className="px-2 pb-2 text-muted">No messages yet.</li>}</ul></Panel>
  );
}
const More = ({ href, label }: { href: string; label: string }) => <Link href={href} className="mt-0.5 text-[13px] font-medium hover:underline">{label}</Link>;

function where(o: Order) {
  const at = o.lots.map((l) => l.stages[currentStageIndex(l)]?.code).filter(Boolean);
  const top = at.sort((a, b) => at.filter((x) => x === b).length - at.filter((x) => x === a).length)[0];
  return top ? stageName(top) : "All packed";
}
function ProductTile({ o }: { o: Order }) {
  const Icon = PRODUCT[templateById(o.templateId).category] ?? Volleyball;
  return <span className="grid h-14 w-14 shrink-0 place-items-center rounded-[18px] bg-primary text-on-primary"><Icon size={26} strokeWidth={1.6} aria-hidden /></span>;
}

/** The order that needs attention most. */
function Featured({ o }: { o: Order }) {
  const { promises, buyerName } = useApp();
  const p = promises.get(o.id)!;
  const made = producedPct(o);
  return (
    <Link href={`/orders/${o.id}`} className="mt-5 grid bg-sunken items-center gap-x-6 gap-y-4 rounded-[22px] p-4 transition-shadow hover:shadow-float lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_auto]">
      <span className="flex min-w-0 items-center gap-4"><ProductTile o={o} /><span className="min-w-0"><span className="flex flex-wrap items-center gap-2"><span className="font-semibold">{o.code}</span><RiskPill risk={p.risk} /></span><span className="block truncate">{o.description}</span><span className="block truncate text-[13px] text-muted">{buyerName(o.buyerId)}</span></span></span>
      <span><Stitches value={made} label={`${o.code} produced`} /><span className="mt-1.5 flex justify-between gap-3 text-[13px] whitespace-nowrap"><span className="font-semibold">{made}% produced</span><span className="truncate text-muted">at {where(o).toLowerCase()}</span></span></span>
      <span className="flex gap-6 lg:block lg:text-right"><span className="block text-[13px] text-muted">Ready <b className="text-fg">{fmtRange(p.p50, p.p85)}</b></span><span className="block text-[13px] text-muted">Promised <b className="text-fg">{fmtDate(o.promisedShipDate)}</b></span></span>
    </Link>
  );
}

export function RunningCard({ o }: { o: Order }) {
  const { promises, buyerName } = useApp();
  const p = promises.get(o.id)!;
  const made = producedPct(o);
  const left = diffDays(TODAY, o.promisedShipDate!);
  return (
    <Link href={`/orders/${o.id}`} className={`flex flex-col rounded-card p-5 transition-shadow hover:shadow-float ${CARD[p.risk]}`}>
      <span className="flex items-center justify-between gap-2"><span className="rounded-full bg-surface/70 px-3 py-1.5 text-[13px] leading-none font-medium">{fmtDate(o.promisedShipDate)}</span><span className="rounded-full bg-surface/70"><RiskPill risk={p.risk} /></span></span>
      <span className="mt-4 block font-semibold">{o.description}</span><span className="block text-[13px]">{buyerName(o.buyerId)}, <span className="whitespace-nowrap">{o.code}</span></span>
      <span className="mt-auto pt-5"><span className="mb-1.5 flex justify-between text-[13px]"><span>{where(o)}</span><b>{made}%</b></span><Meter value={made} label={`${o.code} produced`} /><span className="mt-3 flex justify-between text-[13px]"><span>{plural(o.lots.length, "lot")}</span><span>{left >= 0 ? `${plural(left, "day")} left` : `${plural(-left, "day")} over`}</span></span></span>
    </Link>
  );
}

/** One week of ship dates, payments, lead follow-ups and customer tasks. */
export function Agenda() {
  const { orders, leads, buyers } = useApp();
  const [day, setDay] = useState(TODAY);
  const monday = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const items = [
    ...orders.filter((o) => isActive(o) && o.promisedShipDate).map((o) => ({ key: `s${o.id}`, date: o.promisedShipDate!, text: `${o.code} promised to ship`, kind: "Shipment", dot: "bg-chart-1", href: `/orders/${o.id}` })),
    ...orders.filter((o) => isActive(o)).flatMap((o) => o.milestones.filter((m) => outstanding(m) > 0 && m.dueDate).map((m) => ({ key: m.id, date: m.dueDate!, text: `${m.label}, ${o.code}`, kind: "Payment", dot: "bg-accent", href: `/orders/${o.id}?tab=payments` }))),
    ...leads.filter(isOpen).flatMap((l) => l.crm.tasks.filter((t) => !t.done).map((t) => ({ key: t.id + l.id, date: t.due, text: t.text, kind: l.company, dot: "bg-info", href: `/leads?id=${l.id}` }))),
    ...buyers.flatMap((b) => b.crm.tasks.filter((t) => !t.done).map((t) => ({ key: t.id + b.id, date: t.due, text: t.text, kind: b.name, dot: "bg-danger", href: `/buyers?id=${b.id}` }))),
  ];
  const on = items.filter((x) => x.date === day);
  return (
    <Panel title={new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`))}
      action={<span className="flex gap-1.5"><button type="button" aria-label="Previous week" className={iconBtn} onClick={() => setDay(addDays(day, -7))}><ChevronLeft size={17} /></button><button type="button" aria-label="Next week" className={iconBtn} onClick={() => setDay(addDays(day, 7))}><ChevronRight size={17} /></button></span>}>
      <div className="grid grid-cols-7 gap-1 text-center">{week.map((d, i) => { const n = items.filter((x) => x.date === d).length; return (
        <button key={d} type="button" aria-pressed={d === day} aria-label={`${fmtLongDate(d)}, ${plural(n, "item")}`} onClick={() => setDay(d)} className="rounded-field py-1">
          <span className="block text-[13px] text-muted">{["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"][i]}</span>
          <span className={`mx-auto mt-1 grid h-9 w-9 place-items-center rounded-full font-medium tabular-nums ${d === day ? "bg-accent text-on-accent" : d === TODAY ? "ring-2 ring-accent ring-inset" : "bg-sunken"}`}>{Number(d.slice(8))}</span>
          <span className={`mx-auto mt-1 block h-1.5 w-1.5 rounded-full ${n ? "bg-fg" : ""}`} /></button>); })}</div>
      <ul className="mt-3 space-y-1">{on.map((x) => <li key={x.key}><Link href={x.href} className="flex items-start gap-3 rounded-field px-2 py-1.5 hover:bg-sunken"><span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${x.dot}`} aria-hidden /><span><span className="block font-medium">{x.text}</span><span className="block text-[13px] text-muted">{x.kind}</span></span></Link></li>)}{!on.length && <li className="px-2 py-2 text-muted">Nothing planned for this day.</li>}</ul>
    </Panel>
  );
}
