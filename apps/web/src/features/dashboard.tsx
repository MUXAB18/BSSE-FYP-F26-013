"use client";

import {
  AlarmClock, ArrowDown, ArrowRight, ArrowUp, Banknote, ChevronLeft, ChevronRight, Download, FileCheck2, Hand, PackageCheck, PhoneCall, Plus, Scissors, Shirt, SlidersHorizontal, TriangleAlert, Volleyball, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { Fragment, useState, useSyncExternalStore, type ReactNode } from "react";
import { OutputChart, PromiseTimeline, StageLoadChart } from "@/components/charts";
import { Avatar, btn, Button, iconBtn, Meter, Modal, PageHeader, Panel, RiskPill, StatusPill, Stitches, Tabs } from "@/components/ui";
import { stageName, templateById, TODAY } from "@/lib/demo/catalog";
import { agendaItems } from "@/lib/domain/agenda";
import { isOpen, nextTask, scoreLead } from "@/lib/domain/leads";
import { currentStageIndex, isActive, producedPct } from "@/lib/domain/orders";
import { milestoneStatus, outstanding, paidPct, unpaidBeforeShipment } from "@/lib/domain/payments";
import { stageLoads } from "@/lib/domain/wip";
import { addDays, diffDays, fmtDate, fmtDateTime, fmtLongDate, fmtRange, money, plural } from "@/lib/format";
import { downloadCsv } from "@/lib/csv";
import { useStored } from "@/lib/prefs";
import { useApp } from "@/lib/store";
import type { Currency, Order } from "@/lib/types";
import { Overview } from "./dashboard-overview";
import { AgendaRow, KIND, monthName, weekStart } from "./calendar";

type Todo = { key: string; rank: number; icon: LucideIcon; tone: string; title: string; detail: string; href: string; cta: string };

const PRODUCT: Record<string, LucideIcon> = { Football: Volleyball, Gloves: Hand, Garment: Shirt, Surgical: Scissors };
const CARD = { late: "bg-danger-soft", at_risk: "bg-accent-soft", on_track: "bg-info-soft" };

/** The cards a person can hide or move. The first group is the wide column, the second the side column. */
const CARDS = {
  main: { todos: "Needs you today", running: "In production", closer: "Look closer" },
  side: { leads: "Leads to follow up", inbox: "Inbox", agenda: "Calendar week" },
} as const;
type Column = keyof typeof CARDS;
interface Layout { order: string[]; hidden: string[]; }
const EVERY = Object.values(CARDS).flatMap((c) => Object.keys(c));
const DEFAULT_LAYOUT: Layout = { order: EVERY, hidden: ["agenda"] };
const isLayout = (v: unknown): v is Layout => {
  const l = v as Layout | null;
  return !!l && Array.isArray(l.order) && Array.isArray(l.hidden) && EVERY.every((k) => l.order.includes(k));
};
const inColumn = (l: Layout, c: Column) => l.order.filter((k) => k in CARDS[c]);

function Customise({ layout, save, onClose }: { layout: Layout; save: (l: Layout) => void; onClose: () => void }) {
  const move = (c: Column, k: string, by: number) => {
    const col = inColumn(layout, c); const i = col.indexOf(k);
    [col[i], col[i + by]] = [col[i + by], col[i]];
    save({ ...layout, order: (Object.keys(CARDS) as Column[]).flatMap((x) => (x === c ? col : inColumn(layout, x))) });
  };
  return (
    <Modal title="Customise your dashboard" onClose={onClose}>
      <p className="-mt-2 mb-4 text-muted">Choose what you see and in which order. Saved in this browser.</p>
      {(["main", "side"] as const).map((c) => (
        <fieldset key={c} className="mb-4"><legend className="mb-1.5 text-[13px] font-semibold">{{ main: "Main column", side: "Side column" }[c]}</legend>
          <ul className="space-y-1.5">{inColumn(layout, c).map((k, i, all) => { const name = (CARDS[c] as Record<string, string>)[k]; const shown = !layout.hidden.includes(k); return (
            <li key={k} className="flex items-center gap-1 rounded-[18px] bg-sunken py-1.5 pr-1.5 pl-4">
              <label className="flex min-h-9 flex-1 items-center gap-3"><input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={shown} onChange={() => save({ ...layout, hidden: shown ? [...layout.hidden, k] : layout.hidden.filter((x) => x !== k) })} /><span className={`font-medium ${shown ? "" : "text-muted"}`}>{name}</span></label>
              {all.length > 1 && <><button type="button" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => move(c, k, -1)} className={`${iconBtn} disabled:opacity-30`}><ArrowUp size={16} /></button><button type="button" aria-label={`Move ${name} down`} disabled={i === all.length - 1} onClick={() => move(c, k, 1)} className={`${iconBtn} disabled:opacity-30`}><ArrowDown size={16} /></button></>}
            </li>); })}</ul></fieldset>))}
      <Button onClick={() => save(DEFAULT_LAYOUT)}>Reset to default</Button>
    </Modal>
  );
}

export function Dashboard() {
  const app = useApp();
  const { orders, promises, reports, issues, buyerName, assigneeName, leads, members } = app;
  const [all, setAll] = useState(false);
  const [layout, setLayout] = useStored("dashboard", DEFAULT_LAYOUT, isLayout);
  const [customise, setCustomise] = useState(false);
  const greeting = useSyncExternalStore(() => () => {}, () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; }, () => "Hello");
  const active = orders.filter(isActive);
  const running = orders.filter((o) => promises.has(o.id));
  const count = (r: string) => [...promises.values()].filter((p) => p.risk === r).length;
  const late = count("late"), atRisk = count("at_risk");
  const pending = reports.filter((r) => r.status === "pending_approval");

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
    todos.push({ key: "reports", rank: 1.5, icon: FileCheck2, tone: "text-info", title: `${plural(pending.length, "buyer report")} waiting for approval`, detail: [...new Set(pending.map((r) => buyerName(r.buyerId)))].join(", "), href: "/reports?tab=buyer", cta: "Review" });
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
  const cards: Record<string, ReactNode> = {
    todos: <Panel title={<span className="flex items-center gap-2">Needs you today<span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{todos.length}</span></span>} flush action={todos.length > 5 && <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={btn()}>{all ? "Show fewer" : `Show all ${todos.length}`}</button>}>
          {todos.length ? <ul className="px-2 pb-2">{(all ? todos : todos.slice(0, 5)).map((t) => (
            <li key={t.key}><Link href={t.href} className="group flex items-center gap-3.5 rounded-[18px] px-3 py-2.5 transition-colors hover:bg-sunken">
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken group-hover:bg-surface ${t.tone}`}><t.icon size={18} aria-hidden /></span>
              <span className="min-w-0 flex-1"><span className="block font-medium">{t.title}</span><span className="block text-[13px] text-muted">{t.detail}</span></span>
              <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium max-sm:sr-only">{t.cta}<ArrowRight size={14} aria-hidden /></span></Link></li>))}</ul>
            : <p className="px-5 pb-5 text-muted">Nothing is waiting for you. New risks, approvals and issues show up here.</p>}
        </Panel>,
    running: others.length > 0 && <section aria-labelledby="running"><div className="mb-3 flex items-center justify-between px-1"><h2 id="running" className="text-[17px] font-semibold tracking-tight">In production</h2><More href="/orders?status=in_production" label="All running orders" /></div>
            <div className="grid gap-4 md:grid-cols-3">{others.slice(0, 3).map((o) => <RunningCard key={o.id} o={o} />)}</div></section>,
    agenda: <Agenda />,
    leads: <Panel title="Leads to follow up" action={<More href="/leads" label="All leads" />} flush><ul className="px-2 pb-2">{openLeads.sort((a, b) => scoreLead(b, TODAY).score - scoreLead(a, TODAY).score).slice(0, 3).map((l) => { const s = scoreLead(l, TODAY); return (
            <li key={l.id}><Link href={`/leads?id=${l.id}`} className="flex items-center gap-3 rounded-[18px] px-3 py-2.5 transition-colors hover:bg-sunken"><Avatar name={l.crm.contacts[0]?.name ?? l.company} size={40} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{l.company}</span><span className="block truncate text-[13px] text-muted">{nextTask(l.crm.tasks)?.text ?? "Plan the next step"}</span></span><span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${s.grade === "Hot" ? "bg-accent text-on-accent" : "bg-sunken"}`}>{s.score}<span className="sr-only"> points</span></span></Link></li>); })}</ul></Panel>,
    inbox: <Inbox />,
    closer: <LookCloser />,
  };
  const show = (c: Column) => inColumn(layout, c).filter((k) => !layout.hidden.includes(k));
  const column = (c: Column) => show(c).map((k) => <Fragment key={k}>{cards[k]}</Fragment>);
  const main = show("main").length > 0, side = show("side").length > 0;
  return (
    <div className="space-y-4">
      <PageHeader title={`${greeting}, ${members[0].name.split(" ")[0]}`} sub={`${fmtLongDate(TODAY)} · ${late ? plural(late, "order") + " late" : "No order is late"}, ${atRisk} at risk`} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Dashboard views" className="glass flex max-w-full gap-0.5 overflow-x-auto rounded-full p-1">{[["/dashboard", "Overview"], ["/orders", "Orders"], ["/production", "Production"], ["/payments", "Payments"], ["/insights", "Insights"]].map(([href, label]) => (
          <Link key={href} href={href} aria-current={href === "/dashboard" ? "page" : undefined} className={`rounded-full px-3.5 py-1.5 text-[13px] font-semibold ${href === "/dashboard" ? "bg-solid shadow-[0_1px_3px_rgb(40_52_100/0.18)]" : "text-muted hover:text-fg"}`}>{label}</Link>))}</nav>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setCustomise(true)}><SlidersHorizontal size={15} aria-hidden />Customise</Button>
          <Button onClick={() => downloadCsv("exora-active-orders.csv", [["Order", "Customer", "Status", "Pieces", "Produced %", "Promised ship date"], ...active.map((o) => [o.code, buyerName(o.buyerId), o.status, o.quantity, producedPct(o), o.promisedShipDate ?? ""])])}><Download size={15} aria-hidden />Export</Button>
          <Link href="/orders/new" className={`${btn("primary")} shadow-[0_8px_20px_-8px_rgb(14_16_22/0.6)]`}><Plus size={15} aria-hidden />New order</Link>
        </div>
      </div>
      <Overview />
      {first && <Featured o={first} />}
      {(main || side) && <div className={`grid grid-cols-[minmax(0,1fr)] items-start gap-4 ${main && side ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
        {main && <div className="min-w-0 space-y-4">{column("main")}</div>}
        {side && <div className={`grid grid-cols-[minmax(0,1fr)] gap-4 ${main ? "md:max-lg:grid-cols-2" : "md:grid-cols-2 xl:grid-cols-3"}`}>{column("side")}</div>}
      </div>}
      {customise && <Customise layout={layout} save={setLayout} onClose={() => setCustomise(false)} />}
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
function LookCloser() {
  const app = useApp();
  const { orders, promises, vendors } = app;
  const [view, setView] = useState<View>("dates");
  const running = orders.filter((o) => promises.has(o.id));
  const activity = orders.flatMap((o) => o.events.map((e) => ({ ...e, o }))).sort((a, b) => b.at.localeCompare(a.at) || b.seq - a.seq).slice(0, 7);
  return (
    <Panel flush title="Look closer" sub={ABOUT[view]} action={<span className="flex max-w-full flex-wrap items-center gap-3"><Tabs inset label="Look closer" value={view} onChange={setView} items={VIEWS} /><More href="/insights" label="All insights" /></span>}>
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
const More = ({ href, label }: { href: string; label: string }) => <Link href={href} className="inline-flex min-h-6 items-center text-[13px] font-medium hover:underline">{label}</Link>;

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
    <Link href={`/orders/${o.id}`} data-theme="dark" className="grid items-center gap-x-6 gap-y-4 rounded-[24px] bg-[#0e1016] p-4 text-fg transition-shadow hover:shadow-float sm:p-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_auto]">
      <span className="flex min-w-0 items-center gap-4"><ProductTile o={o} /><span className="min-w-0"><span className="flex flex-wrap items-center gap-2"><span className="font-semibold">{o.code}</span><RiskPill risk={p.risk} /></span><span className="block truncate">{o.description}</span><span className="block truncate text-[13px] text-muted">{buyerName(o.buyerId)}</span></span></span>
      <span><Stitches value={made} label={`${o.code} produced`} /><span className="mt-1.5 flex justify-between gap-3 text-[13px] whitespace-nowrap"><span className="font-semibold">{made}% produced</span><span className="truncate text-muted">at {where(o).toLowerCase()}</span></span></span>
      <span className="flex gap-6 lg:block lg:text-right"><span className="block text-[13px] text-muted">Ready <b className="text-fg">{fmtRange(p.p50, p.p85)}</b></span><span className="block text-[13px] text-muted">Promised <b className="text-fg">{fmtDate(o.promisedShipDate)}</b></span></span>
    </Link>
  );
}

export function RunningCard({ o }: { o: Order }) {
  const { promises, buyerName } = useApp();
  const p = o.status === "on_hold" ? undefined : promises.get(o.id);
  const made = producedPct(o);
  const date = o.promisedShipDate ?? o.requestedShipDate;
  const left = diffDays(TODAY, date);
  const closed = o.status === "shipped" || o.status === "closed";
  return (
    <Link href={`/orders/${o.id}`} className={`flex flex-col rounded-card p-5 transition-[box-shadow,translate] hover:-translate-y-0.5 hover:shadow-float ${p ? CARD[p.risk] : "bg-surface"}`}>
      <span className="flex items-center justify-between gap-2"><span className={`rounded-full px-3 py-1.5 text-[13px] leading-none font-medium ${p ? "bg-surface/70" : "bg-sunken"}`}>{fmtDate(date)}</span><span className="rounded-full bg-surface/70">{p ? <RiskPill risk={p.risk} /> : <StatusPill status={o.status} />}</span></span>
      <span className="mt-4 block font-semibold">{o.description}</span><span className="block text-[13px]">{buyerName(o.buyerId)}, <span className="whitespace-nowrap">{o.code}</span></span>
      <span className="mt-auto pt-5"><span className="mb-1.5 flex justify-between text-[13px]"><span>{o.lots.length ? where(o) : "Not started"}</span><b>{made}%</b></span><Meter value={made} label={`${o.code} produced`} /><span className="mt-3 flex justify-between text-[13px]"><span>{plural(o.quantity, "piece")}</span><span>{closed ? "Shipped" : left >= 0 ? `${plural(left, "day")} left` : `${plural(-left, "day")} over`}</span></span></span>
    </Link>
  );
}

/** One week of ship dates, payments, lead follow-ups and customer tasks. */
export function Agenda() {
  const app = useApp();
  const [day, setDay] = useState(TODAY);
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart(day), i));
  const items = agendaItems(app);
  const on = items.filter((x) => x.date === day);
  return (
    <Panel title={monthName(day)} action={<span className="flex gap-1.5"><button type="button" aria-label="Previous week" className={iconBtn} onClick={() => setDay(addDays(day, -7))}><ChevronLeft size={17} /></button><button type="button" aria-label="Next week" className={iconBtn} onClick={() => setDay(addDays(day, 7))}><ChevronRight size={17} /></button></span>}>
      <div className="grid grid-cols-7 gap-1 text-center">{week.map((d, i) => { const list = items.filter((x) => x.date === d); return (
        <button key={d} type="button" aria-pressed={d === day} aria-label={`${fmtLongDate(d)}, ${plural(list.length, "item")}`} onClick={() => setDay(d)} className="rounded-field py-1">
          <span className="block text-[13px] text-muted">{["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"][i]}</span>
          <span className={`mx-auto mt-1 grid h-9 w-9 place-items-center rounded-full font-medium tabular-nums ${d === day ? "bg-accent text-on-accent" : d === TODAY ? "ring-2 ring-accent ring-inset" : "bg-sunken"}`}>{Number(d.slice(8))}</span>
          <span className="mt-1 flex h-1.5 justify-center gap-0.5">{list.slice(0, 3).map((x) => <span key={x.key} className={`h-1.5 w-1.5 rounded-full ${KIND[x.kind].dot}`} />)}</span></button>); })}</div>
      <ul className="mt-3 space-y-1">{on.slice(0, 4).map((x) => <li key={x.key}><AgendaRow x={x} /></li>)}{!on.length && <li className="px-2 py-2 text-muted">Nothing planned for this day.</li>}</ul>
      <Link href="/calendar" className="mt-2 ml-2 inline-block text-[13px] font-medium hover:underline">{on.length > 4 ? `${on.length - 4} more in the calendar` : "Open calendar"}</Link>
    </Panel>
  );
}
