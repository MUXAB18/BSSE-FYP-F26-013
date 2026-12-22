"use client";

import { ArrowRight, CalendarClock, CircleAlert, Gauge, Layers, PackageCheck, Plus, Truck, Wallet } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Avatar, btn, Button, Modal, ORDER_STATUS, RiskPill } from "@/components/ui";
import { stageName, TODAY } from "@/lib/demo/catalog";
import { allLotsDone, canTransition, currentStageIndex, ORDER_TRANSITIONS, producedPct } from "@/lib/domain/orders";
import { orderTotal, outstanding, paidPct, unpaidBeforeShipment } from "@/lib/domain/payments";
import { diffDays, fmtDate, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Order, OrderStatus } from "@/lib/types";
import { Chip, MiniCard } from "./dashboard-overview";
import { CellModal, StatusModal } from "./order-detail";

/** One column per step an order goes through. Shipped and closed orders share the last column. */
const COLS: { key: string; label: string; statuses: OrderStatus[]; drop: OrderStatus | null; dot: string; empty: string }[] = [
  { key: "draft", label: "Draft", statuses: ["draft"], drop: null, dot: "bg-fg/30", empty: "New orders start here" },
  { key: "confirmed", label: "Confirmed", statuses: ["confirmed"], drop: "confirmed", dot: "bg-info", empty: "Drop a draft here to confirm it" },
  { key: "in_production", label: "In production", statuses: ["in_production"], drop: "in_production", dot: "bg-fg", empty: "Starts when the first stage is recorded" },
  { key: "ready_to_ship", label: "Ready to ship", statuses: ["ready_to_ship"], drop: "ready_to_ship", dot: "bg-ok", empty: "Shows once every lot is packed" },
  { key: "shipped", label: "Shipped", statuses: ["shipped", "closed"], drop: "shipped", dot: "bg-ok", empty: "Shipped orders move here" },
  { key: "on_hold", label: "On hold", statuses: ["on_hold"], drop: "on_hold", dot: "bg-warn", empty: "Orders you pause wait here" },
];
const ADVANCE: Partial<Record<OrderStatus, { to: OrderStatus; label: string }>> = {
  draft: { to: "confirmed", label: "Confirm" }, on_hold: { to: "in_production", label: "Resume" }, ready_to_ship: { to: "shipped", label: "Mark shipped" }, shipped: { to: "closed", label: "Close" },
};

const day = (o: Order) => o.events[0]?.at.slice(0, 10) ?? TODAY;
const age = (o: Order) => Math.max(0, diffDays(day(o), TODAY));
/** Money per currency, never added across currencies. */
const totals = (rows: Order[]) => {
  const by = new Map<Currency, number>();
  for (const o of rows) by.set(o.currency, (by.get(o.currency) ?? 0) + orderTotal(o));
  return [...by].map(([c, v]) => money(v, c)).join(" · ") || "–";
};
/** The stage most lots of the order are at right now. */
function nowAt(o: Order): { code: string; lots: number } | null {
  const at = new Map<string, number>();
  for (const l of o.lots) { const s = l.stages[currentStageIndex(l)]; if (s) at.set(s.code, (at.get(s.code) ?? 0) + 1); }
  const top = [...at].sort((a, b) => b[1] - a[1])[0];
  return top ? { code: top[0], lots: top[1] } : null;
}

export function OrderPipeline({ rows }: { rows: Order[] }) {
  const { promises, dispatch, buyerName } = useApp();
  const [over, setOver] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ o: Order; to: OrderStatus } | null>(null);
  const [stages, setStages] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  /** Every way an order can change step goes through here, so the board follows the same rules as the order page. */
  const move = (o: Order, to: OrderStatus) => {
    setNote(null);
    if (o.status === to) return;
    if (!canTransition(o.status, to)) return setNote(`${o.code} cannot go from ${ORDER_STATUS[o.status][2]} to ${ORDER_STATUS[to][2]}. ${ORDER_TRANSITIONS[o.status].length ? `It can go to: ${ORDER_TRANSITIONS[o.status].map((s) => ORDER_STATUS[s][2]).join(", ")}.` : "It is final."}`);
    if (to === "ready_to_ship" && !allLotsDone(o)) return setNote(`${o.code} still has lots in production. It becomes ready to ship by itself when the last lot is packed.`);
    if (to === "closed" && o.milestones.some((m) => outstanding(m) > 0)) return setNote(`${o.code} still has payments to settle before it can be closed.`);
    if ((to === "shipped" && unpaidBeforeShipment(o) > 0) || to === "on_hold" || to === "cancelled") return setAsk({ o, to });
    dispatch({ type: "setStatus", orderId: o.id, to });
  };

  const open = rows.filter((o) => !["draft", "closed", "cancelled", "shipped"].includes(o.status));
  const running = rows.filter((o) => o.status === "in_production");
  const lateOnes = rows.filter((o) => { const r = promises.get(o.id)?.risk; return ["confirmed", "in_production", "on_hold"].includes(o.status) && (r === "late" || r === "at_risk"); });
  const soon = rows.filter((o) => ["confirmed", "in_production", "ready_to_ship"].includes(o.status) && o.promisedShipDate && diffDays(TODAY, o.promisedShipDate) >= 0 && diffDays(TODAY, o.promisedShipDate) <= 14);
  const waiting = rows.filter((o) => o.status === "ready_to_ship" && unpaidBeforeShipment(o) > 0);
  const avgMade = running.length ? Math.round(running.reduce((t, o) => t + producedPct(o), 0) / running.length) : 0;
  const bars = (v: number[]) => <span aria-hidden className="flex h-10 items-end gap-[3px]">{v.slice(0, 14).map((x, i) => <span key={i} className="w-[3px] rounded-full bg-fg/40" style={{ height: `${Math.max((x / Math.max(...v, 1)) * 100, 14)}%` }} />)}</span>;
  const stageOrder = rows.find((o) => o.id === stages);

  return (
    <>
      <div className="tile-row mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <MiniCard icon={Layers} label="Open orders" value={totals(open)} chip={<Chip tone="muted">{plural(open.length, "order")}</Chip>} href="/orders" visual={bars(open.map((o) => orderTotal(o)))} />
        <MiniCard icon={Gauge} label="In production" value={String(running.length)} chip={<Chip tone="muted">{running.length ? `${avgMade}% made on average` : "nothing running"}</Chip>} href="/production" visual={bars(running.map((o) => producedPct(o)))} />
        <MiniCard icon={CalendarClock} label="Shipping in 14 days" value={String(soon.length)} chip={<Chip tone="ok">{soon.length ? plural(soon.reduce((t, o) => t + o.quantity, 0), "piece") : "none due"}</Chip>} href="/delivery" visual={bars(soon.map((o) => o.quantity))} />
        <MiniCard icon={CircleAlert} label="Needs attention" value={String(lateOnes.length)} chip={<Chip tone={lateOnes.length ? "danger" : "ok"}>{lateOnes.length ? "late or at risk" : "all on track"}</Chip>} href="/orders?risk=attention" visual={bars(lateOnes.length ? lateOnes.map((o) => orderTotal(o)) : [1])} />
        <MiniCard icon={Wallet} label="Ready, not paid" value={String(waiting.length)} chip={<Chip tone={waiting.length ? "warn" : "ok"}>{waiting.length ? "payment due first" : "nothing waiting"}</Chip>} href="/payments" visual={<span aria-hidden />} />
      </div>
      {note && <p role="status" className="mb-3 flex items-start justify-between gap-3 rounded-card bg-warn-soft px-4 py-3 text-[13px] text-warn-ink"><span>{note}</span><button type="button" onClick={() => setNote(null)} className="font-semibold underline">Dismiss</button></p>}
      <div className="relative flex gap-4 overflow-x-auto pb-3" tabIndex={0} role="region" aria-label="Order pipeline">
        {COLS.map((c) => {
          const here = rows.filter((o) => c.statuses.includes(o.status));
          if (c.key === "on_hold" && !here.length && over !== c.key) return null;
          const made = here.length ? Math.round(here.reduce((t, o) => t + producedPct(o), 0) / here.length) : 0;
          return (
            <section key={c.key} aria-label={c.label}
              onDragOver={(e) => { if (c.drop) { e.preventDefault(); setOver(c.key); } }} onDragLeave={() => setOver(null)}
              onDrop={(e) => { setOver(null); const o = rows.find((x) => x.id === e.dataTransfer.getData("text/plain")); if (o && c.drop) move(o, c.drop); }}
              className={`flex min-h-72 w-72 shrink-0 flex-col rounded-card bg-surface p-3 transition-shadow xl:w-auto xl:min-w-56 xl:flex-1 ${over === c.key ? "ring-2 ring-fg" : ""}`}>
              <h2 className="flex items-center justify-between px-1.5 pt-1 text-[14px] font-semibold"><span className="flex items-center gap-2"><span aria-hidden className={`h-2 w-2 rounded-full ${c.dot}`} />{c.label}</span><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{here.length}</span></h2>
              <p className="mt-0.5 truncate px-1.5 text-[12px] text-muted tabular-nums">{totals(here)}</p>
              <span aria-hidden className="mx-1.5 mt-2.5 mb-3 block h-1 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${c.dot}`} style={{ width: `${rows.length ? (here.length / rows.length) * 100 : 0}%` }} /></span>
              <ul className="space-y-2.5">
                {here.map((o) => <Card key={o.id} o={o} buyer={buyerName(o.buyerId)} risk={promises.get(o.id)?.risk} move={move} onStages={() => setStages(o.id)} />)}
                {!here.length && <li className="rounded-[18px] border border-dashed border-fg/20 p-4 text-center text-[12px] text-muted">{c.empty}</li>}
              </ul>
              {c.key === "draft" && <Link href="/orders/new" className="mt-3 flex min-h-9 items-center justify-center gap-1.5 rounded-full text-[12px] font-semibold text-muted hover:bg-sunken hover:text-fg"><Plus size={13} aria-hidden />Add order</Link>}
              <div className="mt-auto flex items-end justify-between gap-2 border-t border-line/60 px-1.5 pt-3 text-[11px] text-muted">
                <span>{c.key === "shipped" ? "Shipped" : "Value"}<b className="figure mt-0.5 block max-w-[130px] truncate text-[14px] text-fg tabular-nums">{totals(here)}</b></span>
                <span className="text-right">{["in_production", "confirmed"].includes(c.key) ? "Avg made" : "Avg age"}<b className="figure mt-0.5 block text-[14px] text-fg tabular-nums">{here.length ? (["in_production", "confirmed"].includes(c.key) ? `${made}%` : `${Math.round(here.reduce((t, o) => t + age(o), 0) / here.length)}d`) : "–"}</b></span>
              </div>
            </section>);
        })}
      </div>
      {ask && <StatusModal o={ask.o} to={ask.to} unpaid={unpaidBeforeShipment(ask.o)} onClose={() => setAsk(null)} />}
      {stageOrder && <StagesModal o={stageOrder} onClose={() => setStages(null)} />}
    </>
  );
}

function Card({ o, buyer, risk, move, onStages }: { o: Order; buyer: string; risk?: Parameters<typeof RiskPill>[0]["risk"]; move: (o: Order, to: OrderStatus) => void; onStages: () => void }) {
  const made = producedPct(o), paid = paidPct(o), at = nowAt(o), adv = ADVANCE[o.status];
  const ship = o.promisedShipDate, left = ship ? diffDays(TODAY, ship) : null;
  const running = o.status === "confirmed" || o.status === "in_production";
  const exits = ORDER_TRANSITIONS[o.status];
  const done = o.status === "closed" || o.status === "shipped";
  return (
    <li draggable={exits.length > 0} onDragStart={(e) => e.dataTransfer.setData("text/plain", o.id)}
      className={`rounded-[18px] bg-solid p-3.5 shadow-[0_6px_18px_-12px_rgb(40_52_100/0.5)] ring-1 ring-white/80 dark:ring-line ${exits.length ? "cursor-grab active:cursor-grabbing" : ""}`}>
      <div className="flex items-start gap-2.5"><Avatar name={buyer} size={32} />
        <span className="min-w-0 flex-1"><Link href={`/orders/${o.id}`} className="block truncate text-[14px] font-semibold hover:underline">{buyer}</Link><span className="block truncate text-[12px] text-muted">{o.code.slice(3)} · {o.description}</span></span>
        {risk && !done && <RiskPill risk={risk} />}</div>
      <div className="mt-3 flex items-end justify-between gap-2"><span className="figure text-[18px] font-semibold tabular-nums">{money(orderTotal(o), o.currency)}</span><span className="text-[11px] text-muted">{num(o.quantity)} pcs</span></div>
      {o.status !== "draft" && <span className="mt-2.5 flex items-center gap-2" title={`${made}% of the production work is finished`}><span aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${made}%` }} /></span><span className="text-[11px] font-semibold text-muted tabular-nums">{made}%</span></span>}
      {running && at && <p className="mt-2 truncate text-[12px] text-muted">Now: <b className="font-semibold text-fg">{stageName(at.code)}</b>, {plural(at.lots, "lot")}</p>}
      <p className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted">
        <span className={`inline-flex items-center gap-1 ${left !== null && left < 0 && !done ? "font-semibold text-danger-ink" : ""}`}>{done ? <PackageCheck size={12} aria-hidden /> : <Truck size={12} aria-hidden />}{ship ? `${fmtDate(ship)}${!done && left !== null ? (left < 0 ? `, ${-left}d late` : left === 0 ? ", today" : `, in ${left}d`) : ""}` : "No ship date"}</span>
        <span title="Share of the money received" className={`inline-flex items-center gap-1 ${o.milestones.length && paid < 100 && unpaidBeforeShipment(o) > 0 ? "font-semibold text-warn-ink" : ""}`}><Wallet size={12} aria-hidden />{paid}% paid</span></p>
      <div className="mt-3 flex items-center gap-2">
        {adv && <button type="button" onClick={() => move(o, adv.to)} className="inline-flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary px-3 text-[12px] font-semibold text-on-primary hover:bg-primary-hover">{adv.label}<ArrowRight size={12} aria-hidden /></button>}
        {running && o.lots.length > 0 && <button type="button" onClick={onStages} className="inline-flex min-h-8 flex-1 items-center justify-center rounded-full bg-sunken px-3 text-[12px] font-semibold hover:bg-fg/10">Stages</button>}
      </div>
      {exits.length > 0 && <select aria-label={`Move ${o.code}`} value="" onChange={(e) => { if (e.target.value) move(o, e.target.value as OrderStatus); }} className="mt-2 min-h-8 w-full rounded-full bg-sunken px-3 text-[12px]"><option value="">Move to…</option>{exits.map((s) => <option key={s} value={s}>{ORDER_STATUS[s][2]}</option>)}</select>}
    </li>);
}

/** Every lot with the stage it is at, and a button to record the work done there. */
function StagesModal({ o, onClose }: { o: Order; onClose: () => void }) {
  const { orders, assigneeName } = useApp();
  const live = orders.find((x) => x.id === o.id) ?? o;
  const [cell, setCell] = useState<{ lotId: string; code: string } | null>(null);
  const lot = live.lots.find((l) => l.id === cell?.lotId);
  return (
    <Modal wide title={`${live.code}: stages`} onClose={onClose}>
      <p className="mb-3 text-[13px] text-muted">Each lot works through its stages in order. Record what was finished at the stage it is at now.</p>
      <ul className="divide-y divide-line">{live.lots.map((l) => {
        const i = currentStageIndex(l), s = l.stages[i];
        const pct = s?.qtyIn ? Math.floor(((s.qtyDone + s.qtyRejected) / s.qtyIn) * 100) : 0;
        return (
          <li key={l.id} className="flex flex-wrap items-center gap-3 py-3">
            <span className="w-24 shrink-0"><b className="block text-[14px]">Lot {l.lotNo}</b><span className="text-[12px] text-muted">{num(l.quantity)} pcs</span></span>
            {s ? <><span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold">{stageName(s.code)}</span><span className="block truncate text-[12px] text-muted">{assigneeName(s.assignee)} · {i + 1} of {l.stages.length}</span>
              <span aria-hidden className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${pct}%` }} /></span></span>
              <span className="w-10 text-right text-[13px] font-semibold tabular-nums">{pct}%</span>
              <Button onClick={() => setCell({ lotId: l.id, code: s.code })}>Record</Button></>
              : <span className="flex-1 text-[14px] font-semibold text-ok-ink">All stages finished</span>}
          </li>); })}</ul>
      <div className="mt-4 flex justify-between gap-2"><Link href={`/orders/${live.id}`} className={btn()}>Open full order</Link><Button variant="ghost" onClick={onClose}>Done</Button></div>
      {lot && cell && <CellModal o={live} lot={lot} code={cell.code} onClose={() => setCell(null)} />}
    </Modal>
  );
}
