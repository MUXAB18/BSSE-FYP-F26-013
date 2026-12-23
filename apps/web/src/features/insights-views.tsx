"use client";

import Link from "next/link";
import { useState } from "react";
import { Bars } from "@/components/charts";
import { Avatar, Meter, Panel, Pill, Tabs } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { orderBook } from "@/lib/domain/insights";
import { daysToPay, issuedOn } from "@/lib/domain/invoices";
import { isActive } from "@/lib/domain/orders";
import { milestoneStatus, orderTotal, outstanding, received } from "@/lib/domain/payments";
import { fmtDate, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Order, OrderStatus } from "@/lib/types";

const live = (o: Order) => o.status !== "draft" && o.status !== "cancelled";
const STATUS: [OrderStatus, string][] = [["draft", "Draft"], ["confirmed", "Confirmed"], ["in_production", "In production"], ["ready_to_ship", "Ready to ship"], ["on_hold", "On hold"], ["shipped", "Shipped"], ["closed", "Closed"], ["cancelled", "Cancelled"]];

/** The last twelve months, oldest first, ending in the month of today. */
function monthList() {
  const [y, m] = TODAY.split("-").map(Number);
  return Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - (11 - i), 1)); return { key: d.toISOString().slice(0, 7), name: d.toLocaleString("en", { month: "short", timeZone: "UTC" }) }; });
}

/** Small bars at the bottom right of a tile. The last bar is dark, like the dashboard tiles. */
function Spark({ values }: { values: number[] }) {
  const top = Math.max(1, ...values);
  return <span aria-hidden className="flex h-9 items-end gap-[3px]">{values.map((v, i) => <span key={i} className={`w-[5px] rounded-full ${i === values.length - 1 ? "bg-primary" : "bg-fg/20"}`} style={{ height: `${Math.max(12, (v / top) * 100)}%` }} />)}</span>;
}

function Tile({ label, value, chip, tone = "muted", spark }: { label: string; value: string; chip?: string; tone?: "ok" | "warn" | "danger" | "muted"; spark?: number[] }) {
  return (
    <div className="flex min-h-[112px] flex-col rounded-card bg-surface p-4">
      <p className="text-[12px] text-muted">{label}</p>
      <div className="mt-auto flex items-end justify-between gap-3 pt-3"><div className="min-w-0"><p className="figure truncate text-[26px] leading-none font-semibold tabular-nums">{value}</p>{chip && <p className="mt-2"><Pill tone={tone}>{chip}</Pill></p>}</div>{spark && <Spark values={spark} />}</div>
    </div>
  );
}

/** Money in and out: what was ordered, what has come in, what is still owed, by month and by customer. What is still to come is on the Forecast page. */
export function Revenue() {
  const { orders, buyers, buyerName } = useApp();
  const currencies = (["EUR", "USD", "GBP"] as Currency[]).filter((c) => orderBook(orders, c).length);
  const [pick, setPick] = useState<Currency>("EUR");
  const cur = currencies.includes(pick) ? pick : currencies[0] ?? "EUR";
  const mine = orders.filter((o) => live(o) && o.currency === cur);
  const months = monthList();
  const ordered = months.map((m) => mine.filter((o) => issuedOn(o)?.startsWith(m.key)).reduce((t, o) => t + orderTotal(o), 0));
  const got = months.map((m) => mine.flatMap((o) => o.milestones.flatMap((x) => x.receipts)).filter((r) => r.receivedAt.startsWith(m.key)).reduce((t, r) => t + r.amountMinor, 0));
  const count = months.map((m) => mine.filter((o) => issuedOn(o)?.startsWith(m.key)).length);
  const total = mine.reduce((t, o) => t + orderTotal(o), 0);
  const paid = mine.reduce((t, o) => t + o.milestones.reduce((s, x) => s + received(x), 0), 0);
  const owed = mine.reduce((t, o) => t + o.milestones.reduce((s, x) => s + outstanding(x), 0), 0);
  const days = mine.flatMap((o) => o.milestones.map((x) => daysToPay(o, x)).filter((d): d is number => d !== null));
  const book = orderBook(orders, cur);
  const top = Math.max(1, ...ordered, ...got);
  const coming = orders.filter((o) => live(o) && o.currency === cur).flatMap((o) => o.milestones.filter((m) => milestoneStatus(m, TODAY) !== "paid" && m.dueDate).map((m) => ({ o, m }))).sort((a, b) => (a.m.dueDate ?? "").localeCompare(b.m.dueDate ?? "")).slice(0, 5);
  return (
    <div className="space-y-4">
      {currencies.length > 1 && <div className="flex justify-end"><Tabs inset label="Currency" value={cur} onChange={setPick} items={currencies.map((c) => [c, c])} /></div>}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Ordered" value={money(total, cur)} chip={plural(mine.length, "order")} spark={ordered} />
        <Tile label="Received" value={money(paid, cur)} chip={days.length ? `pays in about ${Math.round(days.reduce((t, d) => t + d, 0) / days.length)} days` : "no payments yet"} tone="ok" spark={got} />
        <Tile label="Still owed" value={money(owed, cur)} chip={total ? `${Math.round((owed / total) * 100)}% of ordered` : "nothing"} tone={owed ? "warn" : "ok"} spark={months.map((_, i) => Math.max(0, ordered[i] - got[i]))} />
        <Tile label="Average order" value={mine.length ? money(Math.round(total / mine.length), cur) : "None yet"} chip={`${num(mine.reduce((t, o) => t + o.quantity, 0))} pieces`} spark={count} />
      </div>
      <div className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <Panel title="Ordered and received by month" sub={`Last 12 months, in ${cur}`} action={<span className="flex items-center gap-4 text-[12px] text-muted"><span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-fg/25" />Ordered</span><span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-primary" />Received</span></span>}>
          <div className="flex h-52 items-end gap-2" role="img" aria-label={`Ordered and received per month in ${cur}`}>{months.map((m, i) => (
            <div key={m.key} title={`${m.name}: ordered ${money(ordered[i], cur)}, received ${money(got[i], cur)}`} className="flex h-full flex-1 items-end justify-center gap-[3px]">
              <span className="w-full max-w-[14px] rounded-t-[6px] bg-fg/25" style={{ height: `${ordered[i] ? Math.max(6, (ordered[i] / top) * 100) : 3}%` }} />
              <span className="w-full max-w-[14px] rounded-t-[6px] bg-primary" style={{ height: `${got[i] ? Math.max(6, (got[i] / top) * 100) : 3}%` }} /></div>))}</div>
          <div className="mt-2 flex gap-2 text-[11px] text-muted">{months.map((m) => <span key={m.key} className="flex-1 text-center">{m.name}</span>)}</div>
        </Panel>
        <Panel title="Share of orders by customer" sub="Of all value ordered">
          <Bars rows={book.map((r) => ({ key: r.buyerId, label: buyerName(r.buyerId), value: r.value, text: `${total ? Math.round((r.value / total) * 100) : 0}%`, note: `${money(r.value, cur)}, ${plural(r.orders, "order")}`, href: `/buyers?id=${r.buyerId}` }))} />
        </Panel>
      </div>
      <div className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <Panel title="Customer leaderboard" sub={`By value ordered, in ${cur}`} flush>
          {book.length ? <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left text-[14px]"><thead className="text-[12px] text-muted"><tr><th className="px-5 py-2.5 font-medium">Customer</th><th className="px-3 py-2.5 text-right font-medium">Ordered</th><th className="px-3 py-2.5 text-right font-medium">Orders</th><th className="px-5 py-2.5 font-medium">Paid</th></tr></thead>
            <tbody>{[...book].sort((a, b) => b.value - a.value).map((r) => { const b = buyers.find((x) => x.id === r.buyerId); const pct = r.value ? Math.round((r.paid / r.value) * 100) : 0; return (
              <tr key={r.buyerId} className="border-t border-line hover:bg-sunken"><td className="px-5 py-3"><Link href={`/buyers?id=${r.buyerId}`} className="flex items-center gap-3 font-medium hover:underline"><Avatar name={buyerName(r.buyerId)} photo={b?.photo} size={32} />{buyerName(r.buyerId)}</Link></td><td className="figure px-3 py-3 text-right">{money(r.value, cur)}</td><td className="figure px-3 py-3 text-right">{r.orders}</td><td className="w-40 px-5 py-3"><Meter value={pct} label={`${buyerName(r.buyerId)} paid`} /><span className="text-[12px] text-muted">{pct}% paid</span></td></tr>); })}</tbody></table></div> : <p className="px-5 py-8 text-center text-muted">No orders in {cur} yet.</p>}
        </Panel>
        <Panel title="Coming up" sub="The next payments due" action={<Link href="/forecast" className="text-[12px] font-semibold text-info-ink hover:underline">Full forecast</Link>}>
          {coming.length ? <ul className="divide-y divide-line">{coming.map(({ o, m }) => <li key={m.id} className="flex items-center justify-between gap-3 py-2.5 text-[13px]"><span className="min-w-0"><Link href={`/payments/${m.id}`} className="block truncate font-semibold hover:underline">{buyerName(o.buyerId)}</Link><span className="text-[11px] text-muted">{m.label} · {o.code}</span></span><span className="text-right"><span className="block font-bold tabular-nums">{money(outstanding(m), cur)}</span><span className={`text-[11px] ${milestoneStatus(m, TODAY) === "overdue" ? "text-danger-ink" : "text-muted"}`}>{milestoneStatus(m, TODAY) === "overdue" ? "overdue, " : ""}{fmtDate(m.dueDate!)}</span></span></li>)}</ul> : <p className="py-6 text-center text-muted">Nothing is due in {cur}.</p>}
        </Panel>
      </div>
    </div>
  );
}

/** Where the orders stand: counts by status, ship dates ahead and what is late or at risk. */
export function OrdersView() {
  const { orders, promises, buyerName } = useApp();
  const active = orders.filter(isActive);
  const risky = active.filter((o) => { const r = promises.get(o.id)?.risk; return r === "late" || r === "at_risk"; });
  const months = monthList().slice(-6).map((m, i) => ({ ...m, key: (() => { const [y, mo] = TODAY.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + i, 1)).toISOString().slice(0, 7); })() }));
  const ships = months.map((m) => ({ ...m, name: new Date(`${m.key}-01T00:00:00Z`).toLocaleString("en", { month: "short", timeZone: "UTC" }), n: active.filter((o) => (o.promisedShipDate ?? o.requestedShipDate).startsWith(m.key)).length }));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Open orders" value={String(active.length)} chip={`of ${plural(orders.length, "order")}`} />
        <Tile label="In production" value={String(orders.filter((o) => o.status === "in_production").length)} chip="being made" />
        <Tile label="Ready to ship" value={String(orders.filter((o) => o.status === "ready_to_ship").length)} chip="waiting for pickup" tone="ok" />
        <Tile label="Late or at risk" value={String(risky.length)} chip={risky.length ? "needs attention" : "all on time"} tone={risky.length ? "danger" : "ok"} />
      </div>
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <Panel title="Orders by status" sub="Every order, all time"><Bars rows={STATUS.map(([k, t]) => ({ key: k, label: t, value: orders.filter((o) => o.status === k).length, text: String(orders.filter((o) => o.status === k).length), href: "/orders" }))} /></Panel>
        <Panel title="Ship dates ahead" sub="Open orders due to ship, next 6 months"><Bars rows={ships.map((s) => ({ key: s.key, label: s.name, value: s.n, text: String(s.n) }))} /></Panel>
      </div>
      <Panel title="Needs attention" sub="Open orders that are late or at risk" flush>{risky.length ? <ul>{risky.map((o) => <li key={o.id} className="border-t border-line first:border-t-0"><Link href={`/orders/${o.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-sunken"><span className="min-w-0 flex-1"><span className="block font-medium">{o.code} · {buyerName(o.buyerId)}</span><span className="block truncate text-[12px] text-muted">{o.description}</span></span><span className="text-[13px] text-muted">Ships {fmtDate(o.promisedShipDate ?? o.requestedShipDate)}</span><Pill tone={promises.get(o.id)?.risk === "late" ? "danger" : "warn"}>{promises.get(o.id)?.risk === "late" ? "Late" : "At risk"}</Pill></Link></li>)}</ul> : <p className="px-5 py-8 text-center text-muted">Nothing is late or at risk.</p>}</Panel>
    </div>
  );
}
