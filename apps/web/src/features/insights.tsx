"use client";

import { Download, Printer } from "lucide-react";
import { useState } from "react";
import { Bars, OutputChart } from "@/components/charts";
import { Button, PageHeader, Panel, Tabs, Tile } from "@/components/ui";
import { downloadCsv } from "@/lib/csv";
import { stageName } from "@/lib/demo/catalog";
import { orderBook, piecesStarted, productMix, queues, rejectsByStage } from "@/lib/domain/insights";
import { isOpen, LEAD_STAGES } from "@/lib/domain/leads";
import { money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency } from "@/lib/types";

export function Insights() {
  const app = useApp();
  const { orders, promises, leads, buyerName, assigneeName, dailyOutput } = app;
  const currencies = (["EUR", "USD", "GBP"] as Currency[]).filter((c) => orderBook(orders, c).length);
  const [currency, setCurrency] = useState<Currency>("EUR");
  const book = orderBook(orders, currency);
  const rejects = rejectsByStage(orders);
  const started = piecesStarted(orders), bad = rejects.reduce((t, r) => t + r.rejected, 0);
  const queue = queues(app);
  const days = dailyOutput.slice(0, -1).filter((d) => d.qty);
  const running = [...promises.values()];
  const open = leads.filter(isOpen);
  const reach = LEAD_STAGES.map((s, i) => ({ ...s, n: leads.filter((l) => l.stage !== "lost" && LEAD_STAGES.findIndex((x) => x.code === l.stage) >= i).length }));
  const csv = () => downloadCsv("exora-insights.csv", [
    ["Section", "Name", "Value", "Unit"],
    ...currencies.flatMap((c) => orderBook(orders, c).flatMap((r) => [["Order value", buyerName(r.buyerId), r.value / 100, c], ["Received", buyerName(r.buyerId), r.paid / 100, c]])),
    ...rejects.map((r) => ["Rejects", stageName(r.code), r.pct.toFixed(2), "%"]), ...queue.map((r) => ["Work waiting", assigneeName(r.assignee), r.days.toFixed(1), "days"]),
    ...productMix(orders).map((r) => ["Pieces ordered", r.name, r.qty, "pieces"]), ...dailyOutput.map((d) => ["Daily output", d.date, d.qty, "pieces"]),
  ]);
  return (
    <>
      <PageHeader title="Insights" sub="How the business is doing, from your own order data"><Button onClick={() => window.print()}><Printer size={16} aria-hidden />Print</Button><Button onClick={csv}><Download size={16} aria-hidden />Export CSV</Button></PageHeader>
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Tile cls="bg-lime text-on-accent" label="On track" value={`${running.filter((p) => p.risk === "on_track").length} of ${running.length}`} note="running orders that meet their date" />
        <Tile cls="bg-sky text-on-accent" label="Good pieces" value={started ? `${(100 - (bad / started) * 100).toFixed(1)}%` : "–"} note={`${num(bad)} rejected of ${num(started)} started`} />
        <Tile cls="bg-peach text-on-accent" label="Average per day" value={days.length ? num(Math.round(days.reduce((t, d) => t + d.qty, 0) / days.length)) : "–"} note="pieces across all stages, working days" />
        <Tile cls="bg-primary text-on-primary" label="Open leads" value={open.length} note={`${num(open.reduce((t, l) => t + l.quantity, 0))} pieces asked for`} />
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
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
      </div>
    </>
  );
}
