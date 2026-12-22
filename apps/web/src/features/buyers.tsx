"use client";

import { ArrowLeft, AtSign, ChevronRight, ChevronUp, Download, Globe, Mail, MapPin, MessageCircle, Pencil, Phone, Plus, Star, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Avatar, btn, Button, Empty, Field, iconBtn, Meter, Modal, PageHeader, Panel, PayPill, PhotoPicker, Pill, RiskPill, StatusPill } from "@/components/ui";
import { downloadCsv } from "@/lib/csv";
import { TODAY } from "@/lib/demo/catalog";
import { isActive, producedPct } from "@/lib/domain/orders";
import { invoiceCode, daysToPay, issuedOn } from "@/lib/domain/invoices";
import { milestoneStatus, orderTotal, outstanding, PAYMENT_TERMS } from "@/lib/domain/payments";
import { diffDays, fmtDate, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Buyer, Currency, Disclosure, Incoterm, Order, ReportMode } from "@/lib/types";
import { contactError, ContactsPanel, MessagesPanel, TasksPanel } from "./crm-panels";

const MODE: Record<ReportMode, [string, string]> = { approve_first: ["Approve first", "You check each report before it goes out."], auto_send: ["Send automatically", "Reports go out as soon as a stage is finished."], digest_only: ["Digest only", "No report per stage, only a regular summary."] };
const SHARE: Record<Disclosure, [string, string]> = { private: ["Hide vendors", "The customer does not see that work is outsourced."], pseudonymous: ["Show an alias", "The customer sees a name like “Stitching Unit B”."], disclosed: ["Show real names", "The customer sees the vendor’s real name."] };
const INCOTERMS: Incoterm[] = ["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"];
const PORTAL = { active: ["ok", "Uses the portal"], invited: ["info", "Invited to the portal"], none: ["muted", "Not on the portal"] } as const;

/** One total per currency; currencies are never added together. */
function totals(orders: Order[], pick: (o: Order) => number) {
  const t = new Map<Currency, number>();
  for (const o of orders) { const v = pick(o); if (v) t.set(o.currency, (t.get(o.currency) ?? 0) + v); }
  return [...t].map(([c, v]) => money(v, c)).join(" + ");
}

export function Buyers() {
  const { buyers, orders } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const picked = buyers.find((b) => b.id === params.get("id"));
  const show = picked ?? buyers[0];
  const [q, setQ] = useState("");
  const add = params.has("new");
  const [shut, setShut] = useState<string[]>([]);
  const rows = buyers.filter((b) => `${b.name} ${b.country} ${b.city} ${b.crm.contacts.map((c) => c.name).join(" ")}`.toLowerCase().includes(q.trim().toLowerCase()));
  const groups: [string, Buyer[]][] = [["Favourites", rows.filter((b) => b.favourite)], ["All customers", rows.filter((b) => !b.favourite)]];
  const exportCsv = () => downloadCsv("exora-customers.csv", [["Company", "Country", "City", "Address", "Website", "Customer since", "Contact", "Job title", "Email", "Phone", "Orders"],
    ...buyers.flatMap((b) => (b.crm.contacts.length ? b.crm.contacts : [{ name: "", title: "", email: b.contactEmail, phone: "" }]).map((c) => [b.name, b.country, b.city, b.address, b.website, b.since, c.name, c.title, c.email, c.phone, orders.filter((o) => o.buyerId === b.id).length]))]);
  return (
    <>
      <PageHeader title="Customers" sub={`${plural(buyers.length, "customer")} in ${plural(new Set(buyers.map((b) => b.country)).size, "country", "countries")}`}>
        <Button onClick={exportCsv}><Download size={16} aria-hidden />Export CSV</Button><Link href="/buyers?new=1" scroll={false} className={btn("primary")}><Plus size={17} aria-hidden />Add customer</Link>
      </PageHeader>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        <Panel flush className={`lg:sticky lg:top-22 ${picked ? "max-lg:hidden" : ""}`}>
          <div className="p-3 pb-1"><input aria-label="Filter customers" placeholder="Filter customers" className="field field-soft" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {groups.filter(([, g]) => g.length).map(([name, g]) => { const open = !shut.includes(name); return <section key={name} className="px-2 pb-2">
            <h2><button type="button" aria-expanded={open} onClick={() => setShut(open ? [...shut, name] : shut.filter((x) => x !== name))} className="flex w-full items-center gap-3 rounded-[18px] p-2 text-left font-semibold hover:bg-sunken"><span className="grid h-10 w-10 place-items-center rounded-[13px] bg-sunken text-[13px]">{g.length}</span>{name}<ChevronUp size={17} aria-hidden className={`mr-2 ml-auto transition-transform ${open ? "" : "rotate-180"}`} /></button></h2>
            {open && <ul className="space-y-0.5">{g.map((b) => { const on = show?.id === b.id; return (
              <li key={b.id}><Link href={`/buyers?id=${b.id}`} scroll={false} aria-current={on ? "true" : undefined} className={`flex items-center gap-3 rounded-[18px] p-2 transition-colors ${on ? "lg:bg-accent-soft" : "hover:bg-sunken"}`}><Avatar name={b.name} photo={b.photo} size={40} /><span className="min-w-0"><span className="block truncate font-semibold">{b.name}</span><span className="block truncate text-[13px] text-muted">{b.crm.contacts[0]?.name ?? b.country}</span></span></Link></li>); })}</ul>}</section>; })}
          {!rows.length && <p className="px-5 py-6 text-center text-muted">No customer matches “{q}”</p>}
        </Panel>
        {show && <div className={picked ? "" : "max-lg:hidden"}><Profile key={show.id} b={show} /></div>}
      </div>
      {add && <BuyerModal onClose={() => router.replace("/buyers", { scroll: false })} onSaved={(id) => router.push(`/buyers?id=${id}`)} />}
    </>
  );
}

const FILTERS = [["all", "All"], ["active", "Active"], ["done", "Shipped or closed"], ["other", "Draft or cancelled"]] as const;
const digits = (p: string) => p.replace(/[^\d+]/g, "");

function Profile({ b }: { b: Buyer }) {
  const { orders, promises, dispatch } = useApp();
  const [tab, setTab] = useState<"overview" | "orders" | "invoices" | "people" | "details" | "settings">("overview");
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [edit, setEdit] = useState(false);
  const mine = orders.filter((o) => o.buyerId === b.id);
  const live = mine.filter((o) => o.status !== "draft" && o.status !== "cancelled");
  const active = mine.filter(isActive);
  const late = active.filter((o) => promises.get(o.id)?.risk === "late").length, risk = active.filter((o) => promises.get(o.id)?.risk === "at_risk").length;
  const overdue = live.flatMap((o) => o.milestones.filter((m) => milestoneStatus(m, TODAY) === "overdue"));
  const c = b.crm.contacts[0];
  const on = { kind: "buyer", id: b.id } as const;
  const [tone, label] = PORTAL[b.portalStatus];
  const milestones = live.flatMap((o) => o.milestones);
  const paidCount = milestones.filter((m) => milestoneStatus(m, TODAY) === "paid").length;
  const payDays = live.flatMap((o) => o.milestones.map((m) => daysToPay(o, m)).filter((d): d is number => d !== null));
  const overdueSum = totals(live, (o) => o.milestones.filter((m) => milestoneStatus(m, TODAY) === "overdue").reduce((t, m) => t + outstanding(m), 0));
  const history = [...mine].sort((x, y) => (issuedOn(y) ?? "").localeCompare(issuedOn(x) ?? ""));
  const shown = history.filter((o) => filter === "all" || (filter === "active" ? isActive(o) : filter === "done" ? o.status === "shipped" || o.status === "closed" : o.status === "draft" || o.status === "cancelled"));
  const lastTalk = b.crm.messages.map((m) => m.at).sort().at(-1);
  const sinceTalk = lastTalk ? diffDays(lastTalk.slice(0, 10), TODAY) : null;
  const talkText = sinceTalk === null ? "Never" : sinceTalk === 0 ? "Today" : sinceTalk === 1 ? "Yesterday" : `${sinceTalk} days ago`;
  const nextStep = b.crm.tasks.filter((t) => !t.done).sort((x, y) => x.due.localeCompare(y.due))[0];
  // Order value per month for the main currency, last 12 months.
  const cur = ([...live.reduce((m, o) => m.set(o.currency, (m.get(o.currency) ?? 0) + 1), new Map<Currency, number>())].sort((x, y) => y[1] - x[1])[0]?.[0]) ?? "EUR";
  const [ty, tm] = TODAY.split("-").map(Number);
  const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(ty, tm - 1 - (11 - i), 1)); const key = d.toISOString().slice(0, 7); return { key, name: d.toLocaleString("en", { month: "short", timeZone: "UTC" }), value: live.filter((o) => o.currency === cur && issuedOn(o)?.startsWith(key)).reduce((t, o) => t + orderTotal(o), 0) }; });
  const top = Math.max(1, ...months.map((m) => m.value));
  // A plain, explainable score: payments, delivery, contact and history.
  const health = Math.max(0, Math.min(100, 50 + (overdue.length ? -15 : 15) + (late + risk ? -10 : 10) + (sinceTalk === null ? -5 : sinceTalk <= 14 ? 15 : 0) + Math.min(live.length, 3) * 5));
  const healthWord = health >= 75 ? "Strong" : health >= 50 ? "Steady" : "Needs care";
  const ticks = 48;
  const act = "grid min-h-[58px] place-items-center gap-0.5 rounded-[16px] bg-sunken px-2 py-2 text-[12px] font-medium hover:bg-sunken/70";
  const about: [LucideIcon, string, string | undefined][] = [[AtSign, "Email", b.contactEmail], [Phone, "Phone", c?.phone], [MapPin, "Address", b.address || `${b.city}, ${b.country}`], [Globe, "Website", b.website]];
  return (
    <div className="min-w-0 space-y-4">
      <Link href="/buyers" className="inline-flex items-center gap-1.5 font-medium lg:hidden"><ArrowLeft size={16} />All customers</Link>
      <div role="group" aria-label="Customer sections" className="flex gap-1 overflow-x-auto rounded-full bg-surface p-1">{([["overview", "Overview"], ["orders", `Orders · ${mine.length}`], ["invoices", `Invoices · ${milestones.length}`], ["people", `People · ${b.crm.contacts.length}`], ["details", "Business details"], ["settings", "Reports and privacy"]] as const).map(([k, text]) => (
        <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className={`min-h-10 flex-1 rounded-full px-3 text-[14px] font-semibold whitespace-nowrap transition-colors ${tab === k ? "bg-primary text-on-primary" : "text-muted hover:text-fg"}`}>{text}</button>))}</div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[290px_minmax(0,1fr)]">
        <aside className="min-w-0 space-y-4">
          <section className="rounded-card bg-surface p-5 text-center">
            <div className="flex justify-center"><PhotoPicker name={b.name} photo={b.photo} size={92} onPick={(photo) => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { photo } })} /></div>
            <h2 className="mt-3 text-[20px] leading-tight font-semibold">{b.name}</h2>
            <p className="mt-0.5 text-[13px] text-muted">{b.city}, {b.country} · since {b.since.slice(0, 4)}</p>
            <p className="mt-2 flex flex-wrap items-center justify-center gap-1.5"><Pill tone={tone}>{label}</Pill>{b.favourite && <Pill tone="warn">Favourite</Pill>}</p>
            <div className="mt-4 grid grid-cols-4 gap-2">
              {c?.email ? <a href={`mailto:${c.email}`} className={act}><Mail size={17} aria-hidden />Email</a> : <span className={`${act} opacity-40`}><Mail size={17} aria-hidden />Email</span>}
              {c?.phone ? <a href={`tel:${digits(c.phone)}`} className={act}><Phone size={17} aria-hidden />Call</a> : <span className={`${act} opacity-40`}><Phone size={17} aria-hidden />Call</span>}
              {c?.phone ? <a href={`https://wa.me/${digits(c.phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer" className={act}><MessageCircle size={17} aria-hidden />Chat</a> : <span className={`${act} opacity-40`}><MessageCircle size={17} aria-hidden />Chat</span>}
              <Link href={`/orders/new?buyer=${b.id}`} className={act}><Plus size={17} aria-hidden />Order</Link>
            </div>
          </section>
          <section className="rounded-card bg-surface p-5">
            <div className="mb-3 flex items-center justify-between"><h3 className="text-[13px] font-semibold">About</h3><span className="flex gap-1.5"><button type="button" aria-pressed={b.favourite} aria-label="Favourite" title="Favourite" onClick={() => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { favourite: !b.favourite } })} className={iconBtn}><Star size={16} fill={b.favourite ? "currentColor" : "none"} /></button><button type="button" aria-label="Edit customer" title="Edit" onClick={() => setEdit(true)} className={iconBtn}><Pencil size={15} /></button></span></div>
            <ul className="space-y-2.5 text-[13px]">{about.map(([Icon, k, v]) => <li key={k} className="flex items-start gap-3"><Icon size={15} aria-hidden className="mt-0.5 shrink-0 text-muted" /><span className="min-w-0"><span className="sr-only">{k}: </span><span className="[overflow-wrap:anywhere]">{v || "Not set"}</span></span></li>)}</ul>
          </section>
          <section className="rounded-card bg-surface p-5">
            <button type="button" onClick={() => setTab("people")} className="flex w-full items-center gap-3 rounded-[16px] bg-sunken p-3 text-left hover:bg-sunken/70"><Avatar name={c?.name ?? b.name} size={38} /><span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-medium">{c?.name ?? "No contact yet"}</span><span className="block truncate text-[12px] text-muted">{c?.title || "Main contact"}{b.crm.contacts.length > 1 ? ` · +${b.crm.contacts.length - 1} more` : ""}</span></span><ChevronRight size={16} aria-hidden className="text-muted" /></button>
            <h3 className="mt-4 mb-2 text-[13px] font-semibold">Next step</h3>
            {nextStep ? <p className="rounded-[16px] bg-sunken p-3 text-[13px]"><span className="block font-medium">{nextStep.text}</span><span className="text-muted">{nextStep.due < TODAY ? "Late, " : ""}{fmtDate(nextStep.due)}</span></p> : <p className="text-[13px] text-muted">Nothing planned.</p>}
            {(!!b.tags?.length || b.paymentTerms || b.incoterm) && <p className="mt-4 flex flex-wrap gap-1.5">{[...(b.tags ?? []), b.paymentTerms, b.incoterm].filter(Boolean).map((t) => <Pill key={t} tone="muted">{t}</Pill>)}</p>}
          </section>
        </aside>
        <div className="min-w-0 space-y-4">
          {tab === "overview" && <>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{[["Lifetime value", totals(live, orderTotal) || "Nothing yet", plural(live.length, "order")], ["Open orders", String(active.length), late + risk ? `${late} late, ${risk} at risk` : "all on time"], ["Still owed", totals(live, (o) => o.milestones.reduce((t, m) => t + outstanding(m), 0)) || "Nothing", overdue.length ? `${overdueSum} overdue` : "none overdue"], ["Last contact", talkText, lastTalk ? fmtDate(lastTalk.slice(0, 10)) : "No messages yet"]].map(([k, v, n]) => (
              <div key={k} className="rounded-card bg-surface p-4"><p className="text-[12px] text-muted">{k}</p><p className="figure mt-1 truncate text-[22px] font-semibold tabular-nums">{v}</p><p className="mt-0.5 truncate text-[12px] text-muted">{n}</p></div>))}</div>
            <div className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_250px]">
              <Panel title="Orders by month" sub={`Value ordered, last 12 months, in ${cur}`}>
                <div className="flex h-36 items-end gap-1.5" role="img" aria-label={`Order value per month in ${cur}, last 12 months`}>{months.map((m) => <div key={m.key} title={`${m.name}: ${money(m.value, cur)}`} className="flex h-full flex-1 items-end"><span className={`w-full rounded-t-[8px] ${m.value ? "bg-primary" : "bg-sunken"}`} style={{ height: `${m.value ? Math.max(8, (m.value / top) * 100) : 4}%` }} /></div>)}</div>
                <div className="mt-1.5 flex gap-1.5 text-[11px] text-muted">{months.map((m) => <span key={m.key} className="flex-1 text-center">{m.name}</span>)}</div>
              </Panel>
              <Panel title="Relationship health">
                <div className="relative mx-auto aspect-square w-32"><svg viewBox="0 0 100 100" aria-hidden className="h-full w-full">{Array.from({ length: ticks }, (_, i) => <line key={i} x1="50" y1="5" x2="50" y2={i < Math.round((health / 100) * ticks) ? 15 : 12} strokeWidth="2.4" strokeLinecap="round" stroke="currentColor" transform={`rotate(${(i / ticks) * 360} 50 50)`} className={i < Math.round((health / 100) * ticks) ? "text-fg" : "text-line"} />)}</svg>
                  <p className="figure absolute inset-0 grid place-items-center text-[34px]">{health}<span className="sr-only"> out of 100, {healthWord}</span></p></div>
                <p className="mt-1 text-center text-[13px] font-semibold">{healthWord}</p>
                <dl className="mt-3 grid grid-cols-3 gap-1.5 text-center text-[11px]">{[["Paid", milestones.length ? `${paidCount}/${milestones.length}` : "–"], ["On time", active.length ? `${active.length - late - risk}/${active.length}` : "–"], ["Pays in", payDays.length ? `${Math.round(payDays.reduce((t, d) => t + d, 0) / payDays.length)}d` : "–"]].map(([k, v]) => <div key={k} className="rounded-[12px] bg-sunken px-1 py-1.5"><dt className="text-muted">{k}</dt><dd className="figure text-[14px] font-semibold">{v}</dd></div>)}</dl>
              </Panel>
            </div>
            {!!mine.length && <Panel title="Recent orders" action={<button type="button" onClick={() => setTab("orders")} className="inline-flex min-h-6 items-center gap-1 text-[13px] font-medium hover:underline">Full history<ChevronRight size={14} aria-hidden /></button>}>
              <ul className="space-y-2">{history.slice(0, 3).map((o) => <li key={o.id}><Link href={`/orders/${o.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[16px] bg-sunken px-4 py-3 hover:bg-sunken/70"><span className="min-w-0 flex-1"><span className="block truncate font-medium">{o.code}</span><span className="block truncate text-[12px] text-muted">{o.description}</span></span><span className="figure text-[14px]">{money(orderTotal(o), o.currency)}</span><StatusPill status={o.status} /></Link></li>)}</ul></Panel>}
            {b.notes && <Panel title="Notes"><p className="text-[14px] leading-relaxed">{b.notes}</p></Panel>}
            <div className="grid items-start gap-4 lg:grid-cols-2"><TasksPanel on={on} crm={b.crm} /><MessagesPanel on={on} crm={b.crm} name={c?.name ?? b.name} /></div>
          </>}
          {tab === "orders" && <>
            <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-[13px] text-muted">{plural(mine.length, "order")} in total · {totals(live, orderTotal) || "nothing ordered yet"}</p><div role="group" aria-label="Filter orders" className="flex flex-wrap gap-1.5">{FILTERS.map(([k, t]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className={`min-h-9 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${filter === k ? "bg-primary text-on-primary" : "bg-surface text-muted hover:text-fg"}`}>{t}</button>)}</div></div>
            <Panel flush>{shown.length ? <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-[14px]"><thead className="text-[12px] text-muted"><tr><th className="px-5 py-3 font-medium">Order</th><th className="px-3 py-3 font-medium">Ordered</th><th className="px-3 py-3 font-medium whitespace-nowrap">Ship date</th><th className="px-3 py-3 text-right font-medium">Value</th><th className="px-3 py-3 font-medium">Made</th><th className="px-3 py-3 font-medium">Payments</th><th className="px-5 py-3 font-medium">Status</th></tr></thead>
              <tbody>{shown.map((o) => { const p = promises.get(o.id); const pay = o.milestones.map((m) => milestoneStatus(m, TODAY)); const paid = pay.filter((x) => x === "paid").length; return (
                <tr key={o.id} className="border-t border-line align-top hover:bg-sunken"><td className="px-5 py-3"><Link href={`/orders/${o.id}`} className="font-semibold hover:underline">{o.code}</Link><span className="block max-w-[230px] truncate text-[12px] text-muted">PO {o.buyerPoNo} · {num(o.quantity)} pcs · {o.description}</span></td>
                  <td className="px-3 py-3 whitespace-nowrap">{issuedOn(o) ? fmtDate(issuedOn(o)) : "Not set"}</td><td className="px-3 py-3 whitespace-nowrap">{fmtDate(o.promisedShipDate ?? o.requestedShipDate)}</td><td className="figure px-3 py-3 text-right">{money(orderTotal(o), o.currency)}</td>
                  <td className="w-28 px-3 py-3"><Meter value={producedPct(o)} label={`${o.code} produced`} /><span className="text-[12px] text-muted">{producedPct(o)}%</span></td>
                  <td className="px-3 py-3">{o.milestones.length ? <span className="flex flex-col gap-1"><span className="text-[13px]">{paid} of {o.milestones.length} paid</span>{pay.includes("overdue") && <Pill tone="danger">Overdue</Pill>}</span> : "–"}</td>
                  <td className="px-5 py-3"><span className="flex flex-wrap gap-1.5"><StatusPill status={o.status} />{p && p.risk !== "on_track" && isActive(o) && <RiskPill risk={p.risk} />}</span></td></tr>); })}</tbody></table></div> : <Empty title={mine.length ? "No orders in this view" : "No orders yet"}>{mine.length ? "Try another filter." : "Create the first order for this customer."}</Empty>}</Panel>
            {!!shown.length && <Panel title="Order and payment history"><ol className="space-y-1">{shown.flatMap((o) => o.events.filter((e) => /^(order|payment|invoice)\./.test(e.type)).map((e) => ({ o, e }))).sort((x, y) => y.e.at.localeCompare(x.e.at)).slice(0, 12).map(({ o, e }) => <li key={`${o.id}-${e.seq}`} className="flex gap-3 rounded-[14px] px-2 py-2 text-[13px] hover:bg-sunken/70"><span className="w-24 shrink-0 text-muted">{fmtDate(e.at.slice(0, 10))}</span><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{e.text}</span><Link href={`/orders/${o.id}`} className="shrink-0 text-muted hover:underline">{o.code.slice(3)}</Link></li>)}</ol></Panel>}
          </>}
          {tab === "invoices" && <Panel flush>{milestones.length ? <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-[14px]"><thead className="text-[12px] text-muted"><tr><th className="px-5 py-3 font-medium">Invoice</th><th className="px-3 py-3 font-medium">Order</th><th className="px-3 py-3 font-medium">Due</th><th className="px-3 py-3 text-right font-medium">Amount</th><th className="px-3 py-3 text-right font-medium">Still owed</th><th className="px-5 py-3 font-medium">Status</th></tr></thead><tbody>{live.flatMap((o) => o.milestones.map((m) => <tr key={m.id} className="border-t border-line hover:bg-sunken"><td className="px-5 py-3"><Link href={`/payments/${m.id}`} className="font-semibold hover:underline">{invoiceCode(o, m)}</Link><span className="block text-[12px] text-muted">{m.label}</span></td><td className="px-3 py-3"><Link href={`/orders/${o.id}`} className="hover:underline">{o.code}</Link></td><td className="px-3 py-3">{m.dueDate ? fmtDate(m.dueDate) : "Not set"}</td><td className="figure px-3 py-3 text-right">{money(m.amountMinor, o.currency)}</td><td className="figure px-3 py-3 text-right">{money(outstanding(m), o.currency)}</td><td className="px-5 py-3"><PayPill status={milestoneStatus(m, TODAY)} /></td></tr>))}</tbody></table></div> : <Empty title="No invoices yet">Invoices appear here once this customer has a confirmed order.</Empty>}</Panel>}
        {tab === "details" && <Details b={b} />}
        {tab === "people" && <ContactsPanel on={on} crm={b.crm} />}
          {tab === "settings" && <Panel title="Reports and privacy"><div className="grid gap-5 sm:grid-cols-2">
          <Field label="Progress reports" hint={MODE[b.reportMode][1]}>{(p) => <select {...p} value={b.reportMode} onChange={(e) => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { reportMode: e.target.value as ReportMode } })}>{Object.entries(MODE).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>}</Field>
          <Field label="Vendor names" hint={SHARE[b.disclosure][1]}>{(p) => <select {...p} value={b.disclosure} onChange={(e) => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { disclosure: e.target.value as Disclosure } })}>{Object.entries(SHARE).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>}</Field></div></Panel>}
        </div>
      </div>
      {edit && <BuyerModal buyer={b} onClose={() => setEdit(false)} />}
    </div>
  );
}
/** Business details used on quotes and invoices. Saved when the button is pressed. */
function Details({ b }: { b: Buyer }) {
  const { dispatch } = useApp();
  const [f, setF] = useState({ taxId: b.taxId ?? "", paymentTerms: b.paymentTerms ?? "", incoterm: b.incoterm ?? "", billingEmail: b.billingEmail ?? "", website: b.website, address: b.address, tags: (b.tags ?? []).join(", "), notes: b.notes ?? "" });
  const [saved, setSaved] = useState(false);
  const set = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setSaved(false); };
  const bad = f.billingEmail.trim() !== "" && !/^\S+@\S+\.\S+$/.test(f.billingEmail.trim());
  const text = (k: keyof typeof f, label: string, hint?: string, type = "text") => <Field label={label} hint={hint} error={k === "billingEmail" && bad ? "Enter a full email address, like accounts@company.com." : undefined}>{(p) => <input {...p} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} />}</Field>;
  return (
    <Panel title="Business details" action={saved ? <span role="status" className="text-[13px] text-muted">Saved</span> : undefined}>
      <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (bad) return; dispatch({ type: "updateBuyer", buyerId: b.id, patch: { taxId: f.taxId.trim() || undefined, paymentTerms: f.paymentTerms || undefined, incoterm: (f.incoterm || undefined) as Incoterm | undefined, billingEmail: f.billingEmail.trim() || undefined, website: f.website.trim(), address: f.address.trim(), tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean), notes: f.notes.trim() || undefined } }); setSaved(true); }}>
        {text("taxId", "Tax or VAT number", "Printed on invoices.")}{text("billingEmail", "Invoice email", "Invoices and reminders go here.", "email")}
        <Field label="Usual payment terms" hint="Used when you start a new order.">{(p) => <select {...p} value={f.paymentTerms} onChange={(e) => set("paymentTerms", e.target.value)}><option value="">Not set</option>{Object.keys(PAYMENT_TERMS).map((t) => <option key={t}>{t}</option>)}</select>}</Field>
        <Field label="Usual delivery term">{(p) => <select {...p} value={f.incoterm} onChange={(e) => set("incoterm", e.target.value)}><option value="">Not set</option>{INCOTERMS.map((t) => <option key={t}>{t}</option>)}</select>}</Field>
        <div className="sm:col-span-2">{text("address", "Address")}</div>{text("website", "Website")}{text("tags", "Tags", "Separate with commas, like Football, Retail chain.")}
        <div className="sm:col-span-2"><Field label="Notes" hint="Only you see these. Never shared with the customer.">{(p) => <textarea {...p} rows={4} value={f.notes} onChange={(e) => set("notes", e.target.value)} />}</Field></div>
        <div className="sm:col-span-2"><Button type="submit" variant="primary">Save details</Button></div>
      </form>
    </Panel>
  );
}
function BuyerModal({ buyer, onClose, onSaved }: { buyer?: Buyer; onClose: () => void; onSaved?: (id: string) => void }) {
  const { dispatch } = useApp();
  const [f, setF] = useState({ company: buyer?.name ?? "", country: buyer?.country ?? "", city: buyer?.city ?? "", address: buyer?.address ?? "", website: buyer?.website ?? "", email: buyer?.contactEmail ?? "", name: "", title: "", phone: "" });
  const [er, setEr] = useState<Record<string, string | undefined>>({});
  const input = (k: keyof typeof f, label: string, type = "text", first = false) => <Field label={label} error={er[k]}>{(p) => <input {...p} type={type} autoFocus={first} value={f[k]} onChange={(e) => { setF({ ...f, [k]: e.target.value }); setEr({ ...er, [k]: undefined }); }} />}</Field>;
  return (
    <Modal wide title={buyer ? "Edit customer" : "Add customer"} onClose={onClose}>
      <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault();
        const x: typeof er = buyer ? (/^\S+@\S+\.\S+$/.test(f.email.trim()) ? {} : { email: "Enter a full email address, like name@company.com." }) : { ...contactError(f) };
        if (!f.company.trim()) x.company = "Enter the company name.";
        if (!f.country.trim()) x.country = "Enter the country.";
        setEr(x); if (Object.values(x).some(Boolean)) return;
        const base = { name: f.company.trim(), country: f.country.trim(), city: f.city.trim(), address: f.address.trim(), website: f.website.trim(), contactEmail: f.email.trim() };
        if (buyer) dispatch({ type: "updateBuyer", buyerId: buyer.id, patch: base });
        else {
          const id = crypto.randomUUID();
          dispatch({ type: "addBuyer", buyer: { ...base, id, since: TODAY, favourite: false, reportMode: "approve_first", disclosure: "private", portalStatus: "none", crm: { contacts: [{ id: crypto.randomUUID(), name: f.name.trim(), title: f.title.trim(), email: f.email.trim(), phone: f.phone.trim() }], tasks: [], messages: [] } } });
          onSaved?.(id);
        }
        onClose();
      }}>
        <div className="sm:col-span-2">{input("company", "Company", "text", true)}</div>{input("city", "City")}{input("country", "Country")}<div className="sm:col-span-2">{input("address", "Address")}</div>{input("website", "Website")}{input("email", buyer ? "Email for reports" : "Email", "email")}
        {!buyer && <>{input("name", "Contact name")}{input("title", "Job title")}{input("phone", "Phone", "tel")}</>}
        <div className="sm:col-span-2"><Button type="submit" variant="primary">{buyer ? "Save changes" : "Add customer"}</Button></div>
      </form>
    </Modal>
  );
}
