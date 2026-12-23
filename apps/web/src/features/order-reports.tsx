"use client";

import { CalendarClock, ClipboardList, Gauge, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Avatar, Empty, Meter, Panel, Pill } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { isActive, producedPct } from "@/lib/domain/orders";
import { lotPositions, reportable, reportOrder, shipDate, STATUS_LABEL, summarise, whereNow } from "@/lib/domain/order-report";
import { fmtDate, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Order, Risk } from "@/lib/types";
import { ReportRow } from "./report-row";
import { ShareReport } from "./share-report";

export function RiskPill({ risk }: { risk: Risk | undefined }) {
  return risk === "late" ? <Pill tone="danger">Late</Pill> : risk === "at_risk" ? <Pill tone="warn">At risk</Pill> : risk === "on_track" ? <Pill tone="ok">On track</Pill> : null;
}

/** A small figure with a label, like the tiles on the dashboard. */
function Stat({ icon: Icon, label, value, note, tone = "muted" }: { icon: typeof Gauge; label: string; value: string; note?: ReactNode; tone?: "ok" | "warn" | "danger" | "muted" }) {
  return (
    <div className="flex min-h-[104px] flex-col rounded-card bg-surface p-4">
      <p className="flex items-center gap-1.5 text-[12px] text-muted"><Icon size={14} aria-hidden />{label}</p>
      <p className={`figure mt-auto pt-3 font-semibold tabular-nums ${value.length > 12 ? "line-clamp-2 text-[17px] leading-snug" : "truncate text-[24px] leading-none"}`}>{value}</p>
      {note && <p className={`mt-1.5 truncate text-[12px] ${tone === "danger" ? "text-danger-ink" : tone === "warn" ? "text-warn-ink" : tone === "ok" ? "text-ok-ink" : "text-muted"}`}>{note}</p>}
    </div>
  );
}

const rowCls = (active: boolean) => `block w-full px-4 py-3 text-left transition-colors ${active ? "bg-primary-soft" : "hover:bg-sunken"}`;

/** One customer: how all of their orders are going, and the update to send them. */
export function CustomerReports({ pick, onPick, onOpenOrder }: { pick?: string; onPick: (buyerId: string) => void; onOpenOrder: (orderId: string) => void }) {
  const { buyers, orders, promises, buyerName } = useApp();
  const risk = (id: string) => promises.get(id)?.risk;
  const rows = buyers.map((b) => ({ b, os: orders.filter((o) => o.buyerId === b.id && reportable(o)) })).map((r) => ({ ...r, s: summarise(r.os, risk) }))
    .sort((a, c) => (c.s.late + c.s.atRisk > 0 ? 1 : 0) - (a.s.late + a.s.atRisk > 0 ? 1 : 0) || c.s.open - a.s.open || a.b.name.localeCompare(c.b.name));
  const cur = rows.find((r) => r.b.id === pick) ?? rows.find((r) => r.os.length) ?? rows[0];
  if (!cur) return <Panel flush><Empty title="No customers yet">Customers appear here once you add them.</Empty></Panel>;
  const { b, os, s } = cur;
  const sorted = reportOrder(os, risk);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
      <Panel flush className="overflow-hidden"><ul aria-label="Customers" className="divide-y divide-line">{rows.map(({ b: x, os: xs, s: xsum }) => (
        <li key={x.id}><button type="button" aria-pressed={x.id === b.id} onClick={() => onPick(x.id)} className={`${rowCls(x.id === b.id)} flex items-center gap-3`}>
          <Avatar name={x.name} photo={x.photo} size={36} />
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{x.name}</span><span className="block truncate text-[12px] text-muted">{xs.length ? (xsum.open ? `${plural(xsum.open, "open order")}, ${xsum.madePct}% made` : "Nothing open") : "No orders yet"}</span></span>
          {xsum.late ? <Pill tone="danger">{xsum.late} late</Pill> : xsum.atRisk ? <Pill tone="warn">{xsum.atRisk} at risk</Pill> : xsum.open ? <Pill tone="ok">On track</Pill> : null}
        </button></li>))}</ul></Panel>
      <div className="min-w-0 space-y-4" key={b.id}>
        <div className="flex items-center gap-3"><Avatar name={b.name} photo={b.photo} size={44} /><div className="min-w-0"><h2 className="truncate text-[20px] leading-tight font-semibold">{b.name}</h2><p className="text-[13px] text-muted">Report as of {fmtDate(TODAY)}, from your order data</p></div></div>
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <Stat icon={ClipboardList} label="Open orders" value={String(s.open)} note={`of ${plural(os.length, "order")}`} />
          <Stat icon={Gauge} label="Made so far" value={s.open ? `${s.madePct}%` : "None open"} note={s.open ? `${num(s.made)} of ${num(s.pieces)} pieces` : undefined} tone="ok" />
          <Stat icon={CalendarClock} label="Next ship date" value={s.next ? fmtDate(s.next.date) : "None"} note={s.next?.order.code} />
          <Stat icon={TriangleAlert} label="Needs a look" value={String(s.late + s.atRisk)} note={s.late + s.atRisk ? `${s.late} late, ${s.atRisk} at risk` : s.open ? "all on time" : undefined} tone={s.late ? "danger" : s.atRisk ? "warn" : "ok"} />
        </div>
        <OrderTable orders={sorted} onOpenOrder={onOpenOrder} />
        {os.length ? <ShareReport key={b.id} buyerId={b.id} orders={os} /> : <Panel flush><Empty title="Nothing to report yet">{buyerName(b.id)} has no orders. A report appears here as soon as they have one.</Empty></Panel>}
      </div>
    </div>
  );
}

/** One row per order: where it is, how far along, when it ships and whether that date holds. */
function OrderTable({ orders, onOpenOrder }: { orders: Order[]; onOpenOrder: (id: string) => void }) {
  const { promises } = useApp();
  if (!orders.length) return null;
  return (
    <Panel title="Orders" sub="How each one is going" flush>
      <div className="overflow-x-auto"><table className="w-full min-w-[680px] text-left text-[14px]">
        <thead className="text-[12px] text-muted"><tr><th className="px-5 py-2.5 font-medium">Order</th><th className="px-3 py-2.5 font-medium">Where it is</th><th className="px-3 py-2.5 font-medium">Made</th><th className="px-3 py-2.5 font-medium">Ships</th><th className="px-3 py-2.5 font-medium">Date holds?</th><th className="px-5 py-2.5"><span className="sr-only">Report</span></th></tr></thead>
        <tbody>{orders.map((o) => { const pct = producedPct(o); return (
          <tr key={o.id} className="border-t border-line hover:bg-sunken">
            <td className="px-5 py-3"><Link href={`/orders/${o.id}`} className="font-medium hover:underline">{o.code}</Link><span className="block max-w-[220px] truncate text-[12px] text-muted">{o.description}</span></td>
            <td className="px-3 py-3"><span className="block">{whereNow(o)}</span><span className="text-[12px] text-muted">{STATUS_LABEL[o.status]}</span></td>
            <td className="w-36 px-3 py-3"><Meter value={pct} label={`${o.code} made`} /><span className="text-[12px] text-muted">{pct}%</span></td>
            <td className="px-3 py-3 whitespace-nowrap">{fmtDate(shipDate(o))}</td>
            <td className="px-3 py-3">{isActive(o) ? <RiskPill risk={promises.get(o.id)?.risk} /> : <span className="text-[13px] text-muted">{STATUS_LABEL[o.status]}</span>}</td>
            <td className="px-5 py-3 text-right"><button type="button" onClick={() => onOpenOrder(o.id)} className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-info-ink hover:bg-sunken">Order report</button></td>
          </tr>); })}</tbody></table></div>
    </Panel>
  );
}

/** One order: where it is, whether the date holds, the messages already made for it, and the update to send. */
export function OrderReports({ pick, customer, onPick, onCustomer }: { pick?: string; customer?: string; onPick: (orderId: string) => void; onCustomer: (buyerId: string | undefined) => void }) {
  const { buyers, orders, promises, reports, buyerName } = useApp();
  const risk = (id: string) => promises.get(id)?.risk;
  const list = reportOrder(orders.filter((o) => !customer || o.buyerId === customer), risk);
  const o = list.find((x) => x.id === pick) ?? list[0];
  const sel = "min-h-10 w-full rounded-full bg-surface px-4 text-[14px] font-medium ring-1 ring-white/80 outline-none focus-visible:ring-2 focus-visible:ring-fg dark:ring-line";
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
      <div className="space-y-3">
        <select aria-label="Customer" className={sel} value={customer ?? ""} onChange={(e) => onCustomer(e.target.value || undefined)}><option value="">All customers</option>{buyers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <Panel flush className="overflow-hidden">{list.length ? <ul aria-label="Orders" className="divide-y divide-line">{list.map((x) => (
          <li key={x.id}><button type="button" aria-pressed={x.id === o?.id} onClick={() => onPick(x.id)} className={rowCls(x.id === o?.id)}>
            <span className="flex items-center justify-between gap-2"><span className="font-medium">{x.code}</span>{isActive(x) ? <RiskPill risk={risk(x.id)} /> : <Pill tone="muted">{STATUS_LABEL[x.status]}</Pill>}</span>
            <span className="block truncate text-[13px]">{buyerName(x.buyerId)}</span><span className="block truncate text-[12px] text-muted">{whereNow(x)}, ships {fmtDate(shipDate(x))}</span>
          </button></li>))}</ul> : <Empty title="No orders">{customer ? "This customer has no orders to report on." : "Orders appear here once they are confirmed."}</Empty>}</Panel>
      </div>
      {o ? <OrderReport key={o.id} o={o} reports={reports.filter((r) => r.orderId === o.id)} /> : <Panel flush><Empty title="Pick an order">Its report appears here.</Empty></Panel>}
    </div>
  );
}

function OrderReport({ o, reports }: { o: Order; reports: ReturnType<typeof useApp>["reports"] }) {
  const { buyerName, buyers, promises } = useApp();
  const p = promises.get(o.id), pct = producedPct(o), lots = lotPositions(o), open = isActive(o);
  const asked = o.requestedShipDate, ships = shipDate(o);
  const gap = ships > asked ? "later than asked" : ships < asked ? "earlier than asked" : "as asked";
  const buyer = buyers.find((b) => b.id === o.buyerId);
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-3"><Avatar name={buyerName(o.buyerId)} photo={buyer?.photo} size={44} /><div className="min-w-0 flex-1 basis-48"><h2 className="truncate text-[20px] leading-tight font-semibold"><Link href={`/orders/${o.id}`} className="hover:underline">{o.code}</Link> <span className="font-normal text-muted">for {buyerName(o.buyerId)}</span></h2><p className="truncate text-[13px] text-muted">{o.description}, {num(o.quantity)} pieces, PO {o.buyerPoNo}</p></div><Pill tone={o.status === "on_hold" ? "warn" : "info"}>{STATUS_LABEL[o.status]}</Pill>{open && <RiskPill risk={p?.risk} />}</div>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat icon={Gauge} label="Made so far" value={`${pct}%`} note={`${num(Math.round((pct / 100) * o.quantity))} of ${num(o.quantity)} pieces`} tone="ok" />
        <Stat icon={ClipboardList} label="Where it is" value={whereNow(o)} note={plural(o.lots.length, "lot")} />
        <Stat icon={CalendarClock} label="Ships" value={fmtDate(ships)} note={`${gap}${gap === "as asked" ? "" : `, they asked ${fmtDate(asked)}`}`} tone={ships > asked ? "warn" : "muted"} />
        <Stat icon={TriangleAlert} label="Date holds?" value={!open ? STATUS_LABEL[o.status] : p?.risk === "late" ? "Late" : p?.risk === "at_risk" ? "At risk" : "On track"} note={open && p && p.risk !== "on_track" ? (p.critical ? `Slowest at ${p.critical.stageName}` : p.issueDelayDays ? `${plural(p.issueDelayDays, "day")} lost to issues` : undefined) : open ? "no delay expected" : undefined} tone={p?.risk === "late" ? "danger" : p?.risk === "at_risk" ? "warn" : "ok"} />
      </div>
      {lots.length > 0 && <Panel title="Where each lot is" sub="How far along, and the stage it is at now" flush>
        <ul className="divide-y divide-line">{lots.map((l) => <li key={l.lotNo} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)] items-center gap-4 px-5 py-3 text-[14px]"><span><span className="font-medium">Lot {l.lotNo}</span><span className="block text-[12px] text-muted">{num(l.quantity)} pieces</span></span><span><Meter value={l.madePct} label={`Lot ${l.lotNo} made`} /></span><span className="text-right"><span className="block font-medium">{l.stage ?? "Finished"}</span><span className="text-[12px] text-muted">{l.madePct}%</span></span></li>)}</ul>
      </Panel>}
      <Panel title="Messages for this order" sub="Written when a lot finishes a stage, or when the date slips" flush>
        {reports.length ? <ul className="[&>li:first-child]:border-t-0">{reports.map((r) => <ReportRow key={r.id} r={r} href={`/reports?tab=buyer&order=${o.id}`} />)}</ul> : <p className="px-5 py-6 text-center text-muted">No message has been made for this order yet.</p>}
      </Panel>
      <ShareReport key={o.id} buyerId={o.buyerId} orders={[o]} />
    </div>
  );
}
