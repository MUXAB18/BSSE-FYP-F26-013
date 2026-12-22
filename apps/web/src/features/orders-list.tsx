"use client";

import { Bookmark, Download, Plus, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { PromiseTimeline } from "@/components/charts";
import { btn, Button, Empty, Field, Modal, Meter, ORDER_STATUS, PageHeader, Panel, RiskPill, StatusPill, Tabs } from "@/components/ui";
import { downloadCsv } from "@/lib/csv";
import { stageName } from "@/lib/demo/catalog";
import { currentStageIndex, isActive, producedPct } from "@/lib/domain/orders";
import { orderTotal, paidPct } from "@/lib/domain/payments";
import { fmtDate, fmtRange, money, num, plural } from "@/lib/format";
import { useStored } from "@/lib/prefs";
import { useApp } from "@/lib/store";
import type { Order, OrderStatus } from "@/lib/types";
import { RunningCard } from "./dashboard";
import { OrderPipeline } from "./order-pipeline";

type View = "pipeline" | "table" | "cards" | "board" | "dates";
const VIEWS: [View, string][] = [["pipeline", "Pipeline"], ["table", "Table"], ["cards", "Cards"], ["board", "By production stage"], ["dates", "Delivery dates"]];
/** The view shown when the address names none. */
const HOME: View = "pipeline";
interface Saved { name: string; query: string; }
const NONE: Saved[] = [];
const isSaved = (v: unknown): v is Saved[] => Array.isArray(v) && v.every((x) => typeof x?.name === "string" && typeof x?.query === "string");
const PRESETS: Saved[] = [{ name: "Needs attention", query: "risk=attention" }, { name: "Running now", query: "status=in_production&sort=promised" }, { name: "Ready to ship", query: "status=ready_to_ship" }, { name: "Biggest orders", query: "sort=quantity" }];
const same = (a: string, b: string) => { const k = (s: string) => [...new URLSearchParams(s)].map(String).sort().join("&"); return k(a) === k(b); };

export function OrdersList() {
  const { orders, promises, buyers, buyerName } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const get = (k: string) => params.get(k) ?? "";
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params.toString());
    if (v) p.set(k, v); else p.delete(k);
    router.replace(`/orders${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const view = VIEWS.find(([v]) => v === get("view"))?.[0] ?? HOME;
  const sort = get("sort");
  // The box keeps its own text, because the URL updates too late for fast typing.
  const [q, setQ] = useState(get("q"));
  const go = (query: string) => { setQ(new URLSearchParams(query).get("q") ?? ""); router.replace(`/orders${query ? `?${query}` : ""}`, { scroll: false }); };
  const [saved, setSaved] = useStored("order-views", NONE, isSaved);
  const [naming, setNaming] = useState(false);
  const [buyer, status, risk] = [get("buyer"), get("status"), get("risk")];
  const rows = orders.filter((o) => {
    const r = promises.get(o.id)?.risk;
    return (!buyer || o.buyerId === buyer) && (!status || (status === "active" ? isActive(o) : o.status === status))
      && (!risk || (risk === "attention" ? r === "late" || r === "at_risk" : r === risk))
      && (!q || `${o.code} ${o.description} ${o.buyerPoNo} ${buyerName(o.buyerId)}`.toLowerCase().includes(q.toLowerCase()));
  }).sort((a, b) => sort === "promised" ? (a.promisedShipDate ?? "9").localeCompare(b.promisedShipDate ?? "9") : sort === "quantity" ? b.quantity - a.quantity : sort === "produced" ? producedPct(b) - producedPct(a) : sort === "customer" ? buyerName(a.buyerId).localeCompare(buyerName(b.buyerId)) : 0);
  const here = params.toString();

  const exportCsv = () => {
    const head = ["Order", "Buyer", "PO", "Product", "Quantity", "Status", "Produced %", "Paid %", "Promised", "P50", "P85", "Risk"];
    const body = rows.map((o) => { const p = promises.get(o.id); return [o.code, buyerName(o.buyerId), o.buyerPoNo, o.description, o.quantity, o.status, producedPct(o), paidPct(o), o.promisedShipDate ?? "", p?.p50 ?? "", p?.p85 ?? "", p?.risk ?? ""]; });
    downloadCsv("exora-orders.csv", [head, ...body]);
  };

  return (
    <>
      <PageHeader title="Orders" sub={`${plural(rows.length, "order")} shown`}>
        <Button onClick={exportCsv} disabled={!rows.length}><Download size={16} aria-hidden />Export CSV</Button>
        <Link href="/orders/new" className={btn("primary")}><Plus size={16} aria-hidden />New order</Link>
      </PageHeader>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs label="View" value={view} onChange={(v) => set("view", v === HOME ? "" : v)} items={VIEWS} />
        <div className="flex w-full flex-wrap items-center gap-2">
        <label className="relative min-w-[200px] max-w-[320px] flex-1"><Search size={16} aria-hidden className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" /><input type="search" aria-label="Search orders" placeholder="Search orders" value={q} onChange={(e) => { setQ(e.target.value); set("q", e.target.value); }} className="field field-soft w-48! bg-surface! pl-10!" /></label>
        <select aria-label="Customer" className="field field-soft w-auto! bg-surface! font-semibold" value={buyer} onChange={(e) => set("buyer", e.target.value)}><option value="">All customers</option>{buyers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <select aria-label="Status" className="field field-soft w-auto! bg-surface! font-semibold" value={status} onChange={(e) => set("status", e.target.value)}><option value="">All statuses</option><option value="active">Active</option>{(Object.keys(ORDER_STATUS) as OrderStatus[]).map((s) => <option key={s} value={s}>{ORDER_STATUS[s][2]}</option>)}</select>
        <select aria-label="Delivery risk" className="field field-soft w-auto! bg-surface! font-semibold" value={risk} onChange={(e) => set("risk", e.target.value)}><option value="">Any risk</option><option value="attention">Late or at risk</option><option value="late">Late</option><option value="at_risk">At risk</option><option value="on_track">On track</option></select>
        <select aria-label="Sort by" className="field field-soft w-auto! bg-surface! font-semibold" value={sort} onChange={(e) => set("sort", e.target.value)}><option value="">Newest first</option><option value="promised">Ship date</option><option value="quantity">Quantity</option><option value="produced">Most produced</option><option value="customer">Customer</option></select>
        {(buyer || status || risk || q || sort) && <><Button variant="ghost" onClick={() => go(view === HOME ? "" : `view=${view}`)}>Clear filters</Button><Button onClick={() => setNaming(true)}><Bookmark size={16} aria-hidden />Save this view</Button></>}
        </div>
      </div>
      <div role="group" aria-label="Saved views" className="mb-4 flex flex-wrap items-center gap-2 text-[13px]">
        {PRESETS.map((v) => <button key={v.name} type="button" aria-pressed={same(v.query, here)} onClick={() => go(v.query)} className={viewChip(same(v.query, here))}>{v.name}</button>)}
        {saved.map((v) => <span key={v.name} className={`${viewChip(same(v.query, here))} pr-1!`}><button type="button" aria-pressed={same(v.query, here)} onClick={() => go(v.query)}>{v.name}</button><button type="button" aria-label={`Remove view ${v.name}`} onClick={() => setSaved(saved.filter((x) => x !== v))} className="grid h-7 w-7 place-items-center rounded-full hover:bg-sunken hover:text-fg"><X size={14} /></button></span>)}
      </div>
      {!rows.length ? <Panel flush><Empty title="No orders match these filters">Clear a filter to see more orders.</Empty></Panel>
        : view === "pipeline" ? <OrderPipeline rows={rows} /> : view === "board" ? <Board rows={rows} /> : view === "cards" ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{rows.map((o) => <RunningCard key={o.id} o={o} />)}</div>
        : view === "dates" ? <Panel flush title="Delivery dates" sub="When each running order will really be ready"><PromiseTimeline orders={rows} /></Panel> : <Table rows={rows} />}
      {naming && <SaveView taken={[...PRESETS, ...saved].map((v) => v.name)} onClose={() => setNaming(false)} onSave={(name) => setSaved([...saved, { name, query: here }])} />}
    </>
  );
}

const viewChip = (on: boolean) => `inline-flex min-h-9 items-center gap-1 rounded-full px-3.5 font-semibold transition-colors ${on ? "bg-accent text-on-accent" : "bg-primary-soft text-muted hover:text-fg"}`;

function SaveView({ taken, onSave, onClose }: { taken: string[]; onSave: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  return (
    <Modal title="Save this view" onClose={onClose}><form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      const n = name.trim();
      if (!n || taken.includes(n)) { setError(n ? "You already have a view with this name." : "Enter a name."); return; }
      onSave(n); onClose();
    }}>
      <Field label="Name" error={error} hint="Keeps the filters, sorting and layout you see now">{(p) => <input {...p} autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Button type="submit" variant="primary">Save view</Button>
    </form></Modal>
  );
}

function Table({ rows }: { rows: Order[] }) {
  const { promises, buyerName } = useApp();
  return (
    <Panel flush>
      <ul className="md:hidden">{rows.map((o) => { const p = promises.get(o.id); return (
        <li key={o.id} className="border-t border-line first:border-t-0"><Link href={`/orders/${o.id}`} className="block px-4 py-3.5">
          <span className="flex items-center justify-between gap-2"><span className="font-medium">{o.code}</span>{p ? <RiskPill risk={p.risk} /> : <StatusPill status={o.status} />}</span>
          <span className="mt-0.5 block text-[13px] text-muted">{buyerName(o.buyerId)}, {o.description}</span>
          <span className="mt-2 grid grid-cols-[1fr_auto] items-center gap-3 text-[13px]"><Meter value={producedPct(o)} label={`${o.code} produced`} /><span>{producedPct(o)}%{p && `, ${fmtRange(p.p50, p.p85)}`}</span></span>
        </Link></li>); })}</ul>
      <div className="overflow-x-auto max-md:hidden">
        <table className="w-full min-w-[880px]">
          <thead><tr><th className="th pl-5!">Order</th><th className="th">Product</th><th className="th text-right!">Quantity</th><th className="th text-right!">Value</th><th className="th">Status</th><th className="th w-36">Produced</th><th className="th">Ship date</th><th className="th pr-5!">Delivery</th></tr></thead>
          <tbody>{rows.map((o) => { const p = promises.get(o.id); const made = producedPct(o); return (
            <tr key={o.id} className="transition-colors hover:bg-sunken">
              <td className="td pl-5!"><Link href={`/orders/${o.id}`} className="font-medium whitespace-nowrap hover:underline decoration-accent decoration-2 underline-offset-4">{o.code}</Link><span className="block text-[13px] text-muted">{buyerName(o.buyerId)}</span></td>
              <td className="td max-w-[200px]"><span className="line-clamp-1">{o.description}</span><span className="block text-[13px] text-muted">{o.buyerPoNo}</span></td>
              <td className="td text-right">{num(o.quantity)}</td><td className="td text-right whitespace-nowrap">{money(orderTotal(o), o.currency)}</td><td className="td"><StatusPill status={o.status} /></td>
              <td className="td"><span className="grid grid-cols-[1fr_34px] items-center gap-2"><Meter value={made} label={`${o.code} produced`} /><span className="text-right">{made}%</span></span></td>
              <td className="td whitespace-nowrap"><span className="block font-medium">{fmtDate(o.promisedShipDate)}</span><span className="block text-[13px] text-muted">{p ? `Expected ${fmtRange(p.p50, p.p85)}` : "No estimate"}</span></td>
              <td className="td pr-5!">{p ? <RiskPill risk={p.risk} /> : <span className="text-muted">–</span>}</td>
            </tr>); })}</tbody>
        </table>
      </div>
    </Panel>
  );
}

/** Each lot sits in the column of the stage it is at now; lots of one order are grouped in a card. */
function Board({ rows }: { rows: Order[] }) {
  const { promises, buyerName } = useApp();
  const cols = new Map<string, Map<string, { o: Order; lots: number[]; qty: number }>>();
  const order: string[] = [];
  for (const o of rows) for (const lot of o.lots) {
    if (!isActive(o)) continue;
    const s = lot.stages[currentStageIndex(lot)];
    const key = s?.code ?? "READY";
    if (!cols.has(key)) { cols.set(key, new Map()); order.push(key); }
    const card = cols.get(key)!.get(o.id) ?? { o, lots: [], qty: 0 };
    card.lots.push(lot.lotNo); card.qty += lot.quantity;
    cols.get(key)!.set(o.id, card);
  }
  const rank = ["MATERIAL", "FORGING", "LAMINATION", "CUTTING", "GRINDING", "HEAT", "PRINTING", "STITCH_HAND", "STITCH_MACHINE", "BONDING", "PADDING", "POLISHING", "BLADDER", "FINISHING", "QC", "PACKING", "READY"];
  order.sort((a, b) => rank.indexOf(a) - rank.indexOf(b));
  if (!order.length) return <Panel flush><Empty title="No lots in production">Draft and shipped orders are not on the board.</Empty></Panel>;
  return (
    <div className="flex gap-4 overflow-x-auto pb-4" tabIndex={0} role="region" aria-label="Orders by stage">
      {order.map((code) => {
        const cards = [...cols.get(code)!.values()];
        return (
          <section key={code} className="w-60 shrink-0">
            <h2 className="mb-2 flex justify-between text-[13px] font-semibold">{code === "READY" ? "Ready to ship" : stageName(code)}<span className="font-normal text-muted">{num(cards.reduce((t, c) => t + c.qty, 0))} pcs</span></h2>
            <ul className="space-y-2">{cards.map(({ o, lots, qty }) => { const p = promises.get(o.id); return (
              <li key={o.id}><Link href={`/orders/${o.id}`} className="block rounded-field border border-line bg-surface p-3 transition-colors hover:border-primary">
                <span className="flex items-center justify-between gap-2"><span className="font-medium">{o.code.slice(3)}</span>{p && <RiskPill risk={p.risk} />}</span>
                <span className="mt-1 block truncate text-[13px] text-muted">{buyerName(o.buyerId)}</span>
                <span className="mt-1.5 block text-[13px]">{lots.length === 1 ? `Lot ${lots[0]}` : `${lots.length} lots`}, {num(qty)} pcs</span>
              </Link></li>); })}</ul>
          </section>);
      })}
    </div>
  );
}
