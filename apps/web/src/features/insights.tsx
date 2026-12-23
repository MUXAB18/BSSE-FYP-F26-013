"use client";

import { Download, Printer } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Bars, OutputChart } from "@/components/charts";
import { Avatar, Button, PageHeader, Panel, Tabs } from "@/components/ui";
import { producedPct } from "@/lib/domain/orders";
import { downloadCsv } from "@/lib/csv";
import { stageName } from "@/lib/demo/catalog";
import { orderBook, piecesStarted, productMix, queues, rejectsByStage } from "@/lib/domain/insights";
import { isActive } from "@/lib/domain/orders";
import { LEAD_STAGES } from "@/lib/domain/leads";
import { money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency } from "@/lib/types";
import { OrdersView, Revenue } from "./insights-views";

const TABS = [["overview", "Overview"], ["revenue", "Revenue"], ["orders", "Orders"]] as const;
type TabKey = (typeof TABS)[number][0];

/** How the business is doing. Revenue and the order overview live here (and what is still to come on Forecast); Reports is only for the order reports sent to customers. */
export function Insights() {
  const router = useRouter();
  const asked = useSearchParams().get("tab");
  const tab: TabKey = TABS.some(([k]) => k === asked) ? (asked as TabKey) : "overview";
  const app = useApp();
  const { orders, leads, buyerName, assigneeName, dailyOutput } = app;
  const currencies = (["EUR", "USD", "GBP"] as Currency[]).filter((c) => orderBook(orders, c).length);
  const [currency, setCurrency] = useState<Currency>("EUR");
  const book = orderBook(orders, currency);
  const rejects = rejectsByStage(orders);
  const bad = rejects.reduce((t, r) => t + r.rejected, 0);
  const queue = queues(app);
  const reach = LEAD_STAGES.map((s, i) => ({ ...s, n: leads.filter((l) => l.stage !== "lost" && LEAD_STAGES.findIndex((x) => x.code === l.stage) >= i).length }));
  const csv = () => downloadCsv("exora-insights.csv", [
    ["Section", "Name", "Value", "Unit"],
    ...currencies.flatMap((c) => orderBook(orders, c).flatMap((r) => [["Order value", buyerName(r.buyerId), r.value / 100, c], ["Received", buyerName(r.buyerId), r.paid / 100, c]])),
    ...rejects.map((r) => ["Rejects", stageName(r.code), r.pct.toFixed(2), "%"]), ...queue.map((r) => ["Work waiting", assigneeName(r.assignee), r.days.toFixed(1), "days"]),
    ...productMix(orders).map((r) => ["Pieces ordered", r.name, r.qty, "pieces"]), ...dailyOutput.map((d) => ["Daily output", d.date, d.qty, "pieces"]),
  ]);
  return (
    <>
      <PageHeader title="Insights" sub="How the business is doing, from your own order data"><Tabs label="Insights view" value={tab} onChange={(t) => router.replace(t === "overview" ? "/insights" : `/insights?tab=${t}`, { scroll: false })} items={TABS.map(([k, t]) => [k, t])} /><Button onClick={() => window.print()}><Printer size={16} aria-hidden />Print</Button><Button onClick={csv}><Download size={16} aria-hidden />Export CSV</Button></PageHeader>
      {tab === "revenue" && <Revenue />}
      {tab === "orders" && <OrdersView />}
      {tab === "overview" && <Goals />}
      {tab === "overview" && <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel title="Orders by customer" sub="Each currency is kept separate" action={<Tabs inset label="Currency" value={currency} onChange={setCurrency} items={currencies.map((c) => [c, c])} />}>
          <Bars partLabel={["Still owed", "Received"]} rows={book.map((r) => ({ key: r.buyerId, label: buyerName(r.buyerId), value: r.value, part: r.paid, text: money(r.value, currency), note: `${money(r.paid, currency)} received, ${plural(r.orders, "order")}`, href: `/buyers?id=${r.buyerId}` }))} />
        </Panel>
        <Panel title="Daily output" sub="Pieces finished across all stages, last 14 days"><OutputChart /></Panel>
        <Panel title="Where pieces are rejected" sub="Share of pieces rejected at each stage">
          {bad ? <Bars rows={rejects.filter((r) => r.rejected).map((r) => ({ key: r.code, label: stageName(r.code), value: r.pct, text: `${r.pct.toFixed(1)}%`, note: `${num(r.rejected)} of ${num(r.checked)} pieces`, href: `/production?stage=${r.code}` }))} /> : <p className="text-muted">No pieces have been rejected.</p>}
        </Panel>
        <Panel title="Who has the most work waiting" sub="Days to clear the queue at their current speed">
          <Bars rows={queue.slice(0, 7).map((r) => ({ key: r.assignee.id, label: assigneeName(r.assignee), value: r.days, text: `${r.days.toFixed(1)} days`, note: `${num(r.qty)} pieces, ${r.assignee.type === "vendor" ? "vendor" : "your department"}` }))} />
        </Panel>
        <Panel title="From lead to customer" sub="Leads that reached each step, lost ones left out"><Bars rows={reach.map((r) => ({ key: r.code, label: r.label, value: r.n, text: num(r.n), href: "/leads" }))} /></Panel>
        <Panel title="What you make" sub="Pieces ordered by product"><Bars rows={productMix(orders).map((r) => ({ key: r.name, label: r.name, value: r.qty, text: num(r.qty) }))} /></Panel>
      </div>}
    </>
  );
}

/** Team quota gauge, one tile per customer, goals with progress and the daily output bars. */
function Goals() {
  const { orders, promises, buyerName, buyers, dailyOutput, issues } = useApp();
  const active = orders.filter((o) => isActive(o));
  const pieces = active.reduce((t, o) => t + o.quantity, 0);
  const made = Math.round(active.reduce((t, o) => t + (producedPct(o) / 100) * o.quantity, 0));
  const pct = pieces ? Math.round((made / pieces) * 100) : 0;
  const running = [...promises.values()];
  const onTrack = running.filter((p) => p.risk === "on_track").length;
  const started = piecesStarted(orders), bad = rejectsByStage(orders).reduce((t, r) => t + r.rejected, 0);
  const good = started ? Math.round(100 - (bad / started) * 100) : 100;
  const shipped = orders.filter((o) => ["shipped", "closed"].includes(o.status));
  const paidFirst = shipped.length ? Math.round((shipped.filter((o) => o.milestones.filter((m) => m.beforeShipment).every((m) => m.receipts.reduce((t, r) => t + r.amountMinor, 0) >= m.amountMinor)).length / shipped.length) * 100) : 100;
  const solved = issues.length ? Math.round((issues.filter((i) => i.status === "resolved").length / issues.length) * 100) : 100;
  const goals: [string, string, number][] = [
    ["Orders on track", `${onTrack} of ${running.length} running orders`, running.length ? Math.round((onTrack / running.length) * 100) : 100],
    ["Good pieces", `${num(bad)} rejected of ${num(started)} started`, good],
    ["Paid before shipping", `${shipped.length} shipped or closed orders`, paidFirst],
    ["Issues resolved", `${issues.filter((i) => i.status === "resolved").length} of ${issues.length} reported`, solved],
  ];
  const buyersRows = [...new Set(active.map((o) => o.buyerId))].map((id) => {
    const os = active.filter((o) => o.buyerId === id), q = os.reduce((t, o) => t + o.quantity, 0);
    const m = Math.round(os.reduce((t, o) => t + (producedPct(o) / 100) * o.quantity, 0));
    return { id, q, m, pct: q ? Math.round((m / q) * 100) : 0 };
  }).sort((a, b) => b.q - a.q).slice(0, 6);
  const top = Math.max(...dailyOutput.map((d) => d.qty), 1);
  const ticks = 60, filled = Math.round((pct / 100) * ticks);
  return (
    <div className="mb-5 grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
      <section aria-labelledby="quota" className="rounded-card bg-surface p-5">
        <div className="flex items-center justify-between"><h2 id="quota" className="text-[15px] font-semibold">Production quota</h2><span className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft px-2.5 py-1 text-[11px] font-bold text-ok-ink"><span className="h-1.5 w-1.5 rounded-full bg-ok" />{onTrack === running.length ? "On pace" : "Watch"}</span></div>
        <div className="mt-3 flex items-center gap-5">
          <div className="relative h-[170px] w-[170px] shrink-0" role="meter" aria-label="Pieces produced" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <svg viewBox="-100 -100 200 200" className="absolute inset-0" aria-hidden>{Array.from({ length: ticks }, (_, i) => { const a = (-210 + (i / (ticks - 1)) * 240) * (Math.PI / 180); const r1 = 92, r2 = i % 5 === 0 ? 74 : 80; return <line key={i} x1={Math.cos(a) * r1} y1={Math.sin(a) * r1} x2={Math.cos(a) * r2} y2={Math.sin(a) * r2} stroke="currentColor" strokeWidth={i < filled ? 2.2 : 1.4} strokeLinecap="round" opacity={i < filled ? 0.9 : 0.22} />; })}</svg>
            <span className="absolute inset-0 grid place-content-center text-center"><span className="figure text-[36px] font-semibold tabular-nums">{pct}%</span><span className="text-[12px] text-muted">of {num(pieces)}</span></span>
          </div>
          <dl className="space-y-2.5 text-[13px]">{[["Finished", num(made)], ["Waiting", num(pieces - made)], ["Orders on track", `${onTrack} of ${running.length}`]].map(([k, v]) => <div key={k}><dt className="text-[11px] text-muted">{k}</dt><dd className="text-[16px] font-bold tabular-nums">{v}</dd></div>)}<div><dt className="text-[11px] text-muted">Gap to plan</dt><dd className="text-[16px] font-bold text-warn-ink tabular-nums">{num(pieces - made)}</dd></div></dl>
        </div>
      </section>
      <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-4 sm:grid-cols-2 xl:grid-cols-3">{buyersRows.map((b) => (
        <Link key={b.id} href={`/buyers?id=${b.id}`} className="rounded-card flex min-h-[132px] flex-col bg-surface p-4 transition-shadow hover:shadow-float">
          <span className="flex items-center gap-2.5"><Avatar name={buyerName(b.id)} photo={buyers.find((x) => x.id === b.id)?.photo} size={32} /><span className="min-w-0"><span className="block truncate text-[13px] font-semibold">{buyerName(b.id)}</span><span className="block text-[11px] text-muted">ordered {num(b.q)}</span></span></span>
          <span className="mt-auto flex items-end justify-between pt-5"><span className="figure text-[26px] font-semibold tabular-nums">{num(b.m)}</span><span className={`text-[12px] font-bold ${b.pct < 60 ? "text-danger-ink" : "text-ok-ink"}`}>{b.pct}%</span></span>
          <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${b.pct < 60 ? "bg-danger" : "bg-fg"}`} style={{ width: `${b.pct}%` }} /></span>
        </Link>))}</div>
      <section aria-labelledby="goals" className="rounded-card bg-surface p-5"><div className="flex items-baseline gap-2"><h2 id="goals" className="text-[15px] font-semibold">Team goals</h2><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{goals.length}</span></div>
        <ul className="mt-4 space-y-4">{goals.map(([t, d, v]) => <li key={t} className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)_44px] items-center gap-3"><span className="min-w-0"><span className="block truncate text-[13px] font-semibold">{t}</span><span className="block truncate text-[11px] text-muted">{d}</span></span><span role="meter" aria-label={t} aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${v >= 100 ? "bg-ok" : "bg-fg"}`} style={{ width: `${v}%` }} /></span><span className="text-right text-[13px] font-bold tabular-nums">{v}%</span></li>)}</ul></section>
      <section aria-labelledby="weekly" className="rounded-card bg-surface p-5"><div className="flex items-baseline justify-between"><h2 id="weekly" className="text-[15px] font-semibold">Daily output</h2><span className="text-[11px] text-muted">Last 14 days · pieces</span></div>
        <div className="mt-3 flex h-[150px] items-end gap-1.5">{dailyOutput.map((d, i) => <span key={d.date} title={`${d.date}: ${num(d.qty)}`} className="flex-1 rounded-t-[6px] bg-fg" style={{ height: `${Math.max((d.qty / top) * 100, 3)}%`, opacity: i === dailyOutput.length - 1 ? 1 : 0.2 + (d.qty / top) * 0.35 }} />)}</div></section>
    </div>
  );
}
