"use client";

import { Download, Printer } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Bars } from "@/components/charts";
import { Avatar, Button, Empty, PageHeader, Panel, Tabs } from "@/components/ui";
import { downloadCsv } from "@/lib/csv";
import { stageName } from "@/lib/demo/catalog";
import { orderBook, piecesStarted, productMix, queues, rejectsByStage } from "@/lib/domain/insights";
import { useStages } from "@/lib/settings";
import { isActive, producedPct } from "@/lib/domain/orders";
import { money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency } from "@/lib/types";
import { Chip, OutputBars } from "./dashboard-overview";
import { OrdersView, Revenue } from "./insights-views";
import { Group, Tile } from "./stat-tile";

const TABS = [["overview", "Overview"], ["revenue", "Revenue"], ["orders", "Orders"]] as const;
type TabKey = (typeof TABS)[number][0];
/** Rounded so the server and the browser print the same coordinates. */
const at = (n: number) => Math.round(n * 100) / 100;
const sum = (a: number[]) => a.reduce((t, x) => t + x, 0);
/** Two panels side by side that always end on the same line. */
const pair = "grid items-stretch gap-5 lg:grid-cols-2";

/** How the business is doing. Revenue and the order overview live here (and what is still to come on Forecast); Reports is only for the order reports sent to customers. */
export function Insights() {
  const LEAD_STAGES = useStages();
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
      {tab === "overview" && (
        <div className="space-y-9">
          <Headlines currency={currencies[0]} />
          <Group title="Production" sub="What is being made and how fast">
            <div className={pair}><Quota /><Goals /></div>
            <section aria-labelledby="ins-out" className="rounded-card bg-surface p-5"><OutputBars id="ins-out" /></section>
          </Group>
          <Group title="Customers" sub="Who is ordering and who is paying">
            <div className={pair}>
              <Progress />
              <Panel className="h-full" title="Orders by customer" sub="Each currency is kept separate" action={<Tabs inset label="Currency" value={currency} onChange={setCurrency} items={currencies.map((c) => [c, c])} />}>
                <Bars partLabel={["Still owed", "Received"]} rows={book.map((r) => ({ key: r.buyerId, label: buyerName(r.buyerId), value: r.value, part: r.paid, text: money(r.value, currency), note: `${money(r.paid, currency)} received, ${plural(r.orders, "order")}`, href: `/buyers?id=${r.buyerId}` }))} />
              </Panel>
            </div>
          </Group>
          <Group title="Quality and workload" sub="Where pieces go wrong and who is busiest">
            <div className={pair}>
              <Panel className="h-full" title="Where pieces are rejected" sub="Share of pieces rejected at each stage">
                {bad ? <Bars rows={rejects.filter((r) => r.rejected).map((r) => ({ key: r.code, label: stageName(r.code), value: r.pct, text: `${r.pct.toFixed(1)}%`, note: `${num(r.rejected)} of ${num(r.checked)} pieces`, href: `/production?stage=${r.code}` }))} /> : <p className="text-muted">No pieces have been rejected.</p>}
              </Panel>
              <Panel className="h-full" title="Who has the most work waiting" sub="Days to clear the queue at their current speed">
                <Bars rows={queue.slice(0, 7).map((r) => ({ key: r.assignee.id, label: assigneeName(r.assignee), value: r.days, text: `${r.days.toFixed(1)} days`, note: `${num(r.qty)} pieces, ${r.assignee.type === "vendor" ? "vendor" : "your department"}` }))} />
              </Panel>
            </div>
          </Group>
          <Group title="Sales and products" sub="How leads turn into customers and what you make">
            <div className={pair}>
              <Panel className="h-full" title="From lead to customer" sub="Leads that reached each step, lost ones left out"><Bars rows={reach.map((r) => ({ key: r.code, label: r.label, value: r.n, text: num(r.n), href: "/leads" }))} /></Panel>
              <Panel className="h-full" title="What you make" sub="Pieces ordered by product"><Bars rows={productMix(orders).map((r) => ({ key: r.name, label: r.name, value: r.qty, text: num(r.qty) }))} /></Panel>
            </div>
          </Group>
        </div>
      )}
    </>
  );
}

/** The numbers the Production and Customers sections are built from. */
function useFigures() {
  const { orders, promises, issues } = useApp();
  const active = orders.filter((o) => isActive(o));
  const pieces = sum(active.map((o) => o.quantity));
  const made = Math.round(sum(active.map((o) => (producedPct(o) / 100) * o.quantity)));
  const running = [...promises.values()];
  const onTrack = running.filter((p) => p.risk === "on_track").length;
  const started = piecesStarted(orders), bad = rejectsByStage(orders).reduce((t, r) => t + r.rejected, 0);
  const shipped = orders.filter((o) => ["shipped", "closed"].includes(o.status));
  const paidFirst = shipped.length ? Math.round((shipped.filter((o) => o.milestones.filter((m) => m.beforeShipment).every((m) => m.receipts.reduce((t, r) => t + r.amountMinor, 0) >= m.amountMinor)).length / shipped.length) * 100) : 100;
  const solved = issues.filter((i) => i.status === "resolved").length;
  return {
    active, pieces, made, pct: pieces ? Math.round((made / pieces) * 100) : 0,
    running: running.length, onTrack, atRisk: running.filter((p) => p.risk === "at_risk").length, late: running.filter((p) => p.risk === "late").length,
    started, bad, good: started ? Math.round(100 - (bad / started) * 100) : 100, shipped: shipped.length, paidFirst, solved, issues: issues.length,
  };
}

/** Four headline numbers: production, delivery, money in and sales. The tabs next to Overview go deeper on money and orders. */
function Headlines({ currency }: { currency?: Currency }) {
  const { orders, leads, dailyOutput } = useApp();
  const f = useFigures();
  const book = currency ? orderBook(orders, currency) : [];
  const value = sum(book.map((r) => r.value)), paid = sum(book.map((r) => r.paid));
  const open = leads.filter((l) => l.stage !== "won" && l.stage !== "lost").length;
  const delivery: [string, "ok" | "warn" | "danger"] = f.late ? [`${f.late} late`, "danger"] : f.atRisk ? [`${f.atRisk} at risk`, "warn"] : ["all on track", "ok"];
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Tile label="Made so far" value={`${f.pct}%`} chip={`${num(f.made)} of ${num(f.pieces)}`} spark={dailyOutput.map((d) => d.qty)} />
      <Tile label="Orders on track" value={`${f.onTrack} of ${f.running}`} chip={delivery[0]} tone={delivery[1]} />
      <Tile label={currency ? `Received (${currency})` : "Received"} value={currency ? money(paid, currency) : "None yet"} chip={currency ? `${money(Math.max(value - paid, 0), currency)} still owed` : undefined} />
      <Tile label="Open leads" value={String(open)} chip={`${plural(leads.filter((l) => l.stage === "won").length, "lead")} won`} />
    </div>
  );
}

/** The quota gauge: how many of the pieces in production are finished. */
function Quota() {
  const f = useFigures();
  const ticks = 60, filled = Math.round((f.pct / 100) * ticks);
  const pace = f.onTrack === f.running;
  return (
    <section aria-labelledby="quota" className="flex h-full flex-col rounded-card bg-surface p-5">
      <div className="flex items-start justify-between gap-3">
        <div><h2 id="quota" className="text-[15px] font-semibold">Production quota</h2><p className="text-[13px] text-muted">Pieces finished of the pieces in production</p></div>
        <Chip tone={pace ? "ok" : "warn"}><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />{pace ? "On pace" : "Watch"}</Chip>
      </div>
      <div className="my-auto flex flex-wrap items-center justify-center gap-x-12 gap-y-4 pt-4">
        <div className="relative h-[176px] w-[176px] shrink-0" role="meter" aria-label="Pieces produced" aria-valuenow={f.pct} aria-valuemin={0} aria-valuemax={100}>
          <svg viewBox="-100 -100 200 200" className="absolute inset-0" aria-hidden>{Array.from({ length: ticks }, (_, i) => { const a = (-210 + (i / (ticks - 1)) * 240) * (Math.PI / 180); const r1 = 92, r2 = i % 5 === 0 ? 74 : 80; return <line key={i} x1={at(Math.cos(a) * r1)} y1={at(Math.sin(a) * r1)} x2={at(Math.cos(a) * r2)} y2={at(Math.sin(a) * r2)} stroke="currentColor" strokeWidth={i < filled ? 2.2 : 1.4} strokeLinecap="round" opacity={i < filled ? 0.9 : 0.22} />; })}</svg>
          <span className="absolute inset-0 grid place-content-center text-center"><span className="figure text-[36px] font-semibold tabular-nums">{f.pct}%</span><span className="text-[12px] text-muted">of {num(f.pieces)}</span></span>
        </div>
        <dl className="grid grid-cols-1 gap-3">{[["Finished", num(f.made)], ["Still to make", num(f.pieces - f.made)], ["Orders on track", `${f.onTrack} of ${f.running}`]].map(([k, v]) => <div key={k}><dt className="text-[12px] text-muted">{k}</dt><dd className="text-[18px] leading-tight font-bold tabular-nums">{v}</dd></div>)}</dl>
      </div>
    </section>
  );
}

/** Four promises the business makes, each with how well it is keeping them. */
function Goals() {
  const f = useFigures();
  const goals: [string, string, number][] = [
    ["Orders on track", `${f.onTrack} of ${f.running} running orders`, f.running ? Math.round((f.onTrack / f.running) * 100) : 100],
    ["Good pieces", `${num(f.bad)} rejected of ${num(f.started)} started`, f.good],
    ["Paid before shipping", `${plural(f.shipped, "shipped or closed order")}`, f.paidFirst],
    ["Issues resolved", `${f.solved} of ${f.issues} reported`, f.issues ? Math.round((f.solved / f.issues) * 100) : 100],
  ];
  return (
    <section aria-labelledby="goals" className="flex h-full flex-col rounded-card bg-surface p-5">
      <div><h2 id="goals" className="text-[15px] font-semibold">Team goals</h2><p className="text-[13px] text-muted">How well the business keeps its promises</p></div>
      <ul className="my-auto space-y-5 pt-4">{goals.map(([t, d, v]) => (
        <li key={t}>
          <div className="flex items-baseline justify-between gap-3"><span className="min-w-0"><span className="block truncate text-[14px] font-semibold">{t}</span><span className="block truncate text-[12px] text-muted">{d}</span></span><span className={`text-[16px] font-bold tabular-nums ${v < 50 ? "text-warn-ink" : ""}`}>{v}%</span></div>
          <span role="meter" aria-label={t} aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} className="mt-2 block h-2 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${v >= 100 ? "bg-ok" : v < 50 ? "bg-warn" : "bg-fg"}`} style={{ width: `${v}%` }} /></span>
        </li>))}</ul>
    </section>
  );
}

/** How far each customer's open orders are from finished. */
function Progress() {
  const { buyerName, buyers } = useApp();
  const f = useFigures();
  const rows = [...new Set(f.active.map((o) => o.buyerId))].map((id) => {
    const os = f.active.filter((o) => o.buyerId === id), q = sum(os.map((o) => o.quantity));
    const m = Math.round(sum(os.map((o) => (producedPct(o) / 100) * o.quantity)));
    return { id, q, m, n: os.length, pct: q ? Math.round((m / q) * 100) : 0 };
  }).sort((a, b) => b.q - a.q).slice(0, 7);
  return (
    <Panel className="h-full" title="Progress by customer" sub="Pieces finished of pieces ordered, orders in production">
      {rows.length ? <ul className="-mx-2">{rows.map((r) => (
        <li key={r.id}><Link href={`/buyers?id=${r.id}`} className="block rounded-field px-2 py-2.5 transition-colors hover:bg-sunken">
          <span className="flex items-center gap-3">
            <Avatar name={buyerName(r.id)} photo={buyers.find((x) => x.id === r.id)?.photo} size={34} />
            <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{buyerName(r.id)}</span><span className="block text-[13px] text-muted">{plural(r.n, "order")}, {num(r.q)} pieces ordered</span></span>
            <span className="text-right"><span className="block font-semibold tabular-nums">{num(r.m)}</span><span className={`block text-[12px] font-bold tabular-nums ${r.pct < 60 ? "text-danger-ink" : "text-ok-ink"}`}>{r.pct}%</span></span>
          </span>
          <span role="meter" aria-label={`${buyerName(r.id)} finished`} aria-valuenow={r.pct} aria-valuemin={0} aria-valuemax={100} className="mt-2 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${r.pct < 60 ? "bg-danger" : "bg-fg"}`} style={{ width: `${r.pct}%` }} /></span>
        </Link></li>))}</ul> : <Empty title="Nothing in production">No customer has an order in production.</Empty>}
    </Panel>
  );
}
