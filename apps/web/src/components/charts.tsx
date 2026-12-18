"use client";

import Link from "next/link";
import { useState } from "react";
import { stageName, TODAY } from "@/lib/demo/catalog";
import type { StageLoad } from "@/lib/domain/wip";
import { addDays, diffDays, fmtDate, fmtRange, num } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Order } from "@/lib/types";
import { RiskPill } from "./ui";

/** Pieces finished per day. Hover or focus a column for its value; the table below holds every value. */
export function OutputChart() {
  const { dailyOutput } = useApp();
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.ceil(Math.max(...dailyOutput.map((d) => d.qty), 1) / 2000) * 2000;
  const ticks = [top, top / 2, 0];
  const shown = hover === null ? null : dailyOutput[hover];
  const last = dailyOutput.length - 1;
  return (
    <figure>
      <div className="flex h-48 gap-2" onMouseLeave={() => setHover(null)}>
        <div className="flex flex-col justify-between pb-5 text-right text-xs text-muted tabular-nums" aria-hidden>{ticks.map((t) => <span key={t} className="-my-2">{num(t)}</span>)}</div>
        <div className="relative flex-1">
          <div className="absolute inset-x-0 top-0 bottom-5 flex flex-col justify-between" aria-hidden>{ticks.map((t) => <div key={t} className="h-px bg-line" />)}</div>
          <div className="absolute inset-0 flex">
            {dailyOutput.map((d, i) => (
              <button key={d.date} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                aria-label={`${fmtDate(d.date)}: ${d.qty ? `${num(d.qty)} pieces` : "closed"}`} className="flex h-full min-w-0 flex-1 cursor-default! flex-col justify-end rounded-sm">
                <span className="flex min-h-0 flex-1 items-end justify-center"><span className={`w-[62%] max-w-6 rounded-t-[4px] bg-chart-1 transition-opacity ${i === last || hover === i ? "" : "opacity-55"}`} style={{ height: `${(d.qty / top) * 100}%` }} /></span>
                <span className={`h-5 pt-1 text-center text-xs tabular-nums ${i === last ? "font-semibold" : "text-muted"}`}>{i % 2 === last % 2 ? Number(d.date.slice(8)) : ""}</span>
              </button>
            ))}
          </div>
          {shown && hover !== null && (
            <div role="status" className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 rounded-field bg-surface px-2.5 py-1.5 text-center shadow-float" style={{ left: `${Math.min(88, Math.max(12, ((hover + 0.5) / dailyOutput.length) * 100))}%` }}>
              <span className="block font-semibold whitespace-nowrap">{shown.qty ? num(shown.qty) : "Closed"}</span><span className="block text-xs whitespace-nowrap text-muted">{fmtDate(shown.date)}</span>
            </div>
          )}
        </div>
      </div>
      <details className="mt-3 text-[13px]"><summary className="w-fit text-muted hover:text-fg">Show as table</summary>
        <table className="mt-2 w-full"><thead><tr><th className="th px-0!">Day</th><th className="th px-0! text-right!">Pieces</th></tr></thead>
          <tbody>{dailyOutput.map((d) => <tr key={d.date}><td className="border-t border-line py-1">{fmtDate(d.date)}</td><td className="border-t border-line py-1 text-right">{d.qty ? num(d.qty) : "Closed"}</td></tr>)}</tbody></table>
      </details>
    </figure>
  );
}

/** One row per order: light line = work left, solid bar = P50–P85 range, gold tick = promised date. */
export function PromiseTimeline({ orders }: { orders: Order[] }) {
  const { promises, buyerName } = useApp();
  const rows = orders.flatMap((o) => { const p = promises.get(o.id); return p && o.promisedShipDate ? [{ o, p, promised: o.promisedShipDate }] : []; });
  if (!rows.length) return <p className="text-muted">No orders are running.</p>;
  const span = Math.max(...rows.map((r) => Math.max(diffDays(TODAY, r.p.p85), diffDays(TODAY, r.promised)))) + 2;
  const x = (d: string) => Math.max(0, (diffDays(TODAY, d) / span) * 100);
  const weeks = Array.from({ length: Math.floor((span - 1) / 7) + 1 }, (_, i) => i * 7);
  const grid = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 md:grid-cols-[190px_minmax(0,1fr)_124px_88px]";
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 px-5 text-[13px] text-muted max-md:hidden">
        <span className="flex items-center gap-2"><span className="h-2.5 w-6 rounded-full bg-chart-1" />Expected, 50% to 85% sure</span>
        <span className="flex items-center gap-2"><span className="h-4 w-[3px] rounded-full bg-chart-2" />Promised to buyer</span>
      </div>
      <div className={`${grid} px-5 pb-1 text-xs text-muted max-md:hidden`}>
        <span>Order</span>
        <span className="relative h-4" aria-hidden>{weeks.map((w) => <span key={w} className={`absolute whitespace-nowrap ${w ? "-translate-x-1/2" : ""}`} style={{ left: `${(w / span) * 100}%` }}>{w ? fmtDate(addDays(TODAY, w)) : "Today"}</span>)}</span>
        <span>Expected</span><span>Promised</span>
      </div>
      <ul>
        {rows.map(({ o, p, promised }) => (
          <li key={o.id}>
            <Link href={`/orders/${o.id}`} className={`${grid} items-center border-t border-line px-5 py-2.5 transition-colors hover:bg-sunken`}>
              <span className="min-w-0"><span className="flex items-center gap-2 font-medium">{o.code}</span><span className="block truncate text-[13px] text-muted">{buyerName(o.buyerId)}</span></span>
              <span className="relative h-8 max-md:hidden" aria-hidden>
                {weeks.map((w) => <span key={w} className="absolute inset-y-0 w-px bg-line" style={{ left: `${(w / span) * 100}%` }} />)}
                <span className="absolute top-1/2 left-0 h-1 -translate-y-1/2 rounded-l-full bg-chart-track" style={{ width: `${x(p.p50)}%` }} />
                <span className="absolute top-1/2 h-2.5 min-w-2.5 -translate-y-1/2 rounded-full bg-chart-1" style={{ left: `${x(p.p50)}%`, width: `${x(p.p85) - x(p.p50)}%` }} />
                <span className="absolute inset-y-1 w-[3px] -translate-x-1/2 rounded-full bg-chart-2 ring-2 ring-surface" style={{ left: `${x(promised)}%` }} />
              </span>
              <span className="tabular-nums max-md:text-right"><span className="md:hidden"><RiskPill risk={p.risk} /></span><span className="block whitespace-nowrap max-md:mt-0.5 max-md:text-[13px]">{fmtRange(p.p50, p.p85)}</span></span>
              <span className="text-muted tabular-nums max-md:hidden"><span className="block whitespace-nowrap">{fmtDate(promised)}</span><RiskPill risk={p.risk} /></span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Pieces waiting per stage, split by who holds them. */
export function StageLoadChart({ loads, selected, onSelect }: { loads: StageLoad[]; selected?: string; onSelect?: (code: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const max = Math.max(...loads.map((l) => l.total), 1);
  if (!loads.length) return <p className="text-muted">Nothing is in production.</p>;
  return (
    <div>
      <div className="mb-3 flex gap-5 text-[13px] text-muted">
        <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-1" />In-house</span>
        <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-2" />At vendors</span>
      </div>
      <ul className="-mx-2">
        {loads.map((l) => {
          const body = (
            <>
              <span className="truncate text-left">{stageName(l.code)}</span>
              <span className="flex items-center gap-2">
                <span className="flex h-4 gap-0.5 [&>span:last-child]:rounded-r-[4px]" style={{ width: `${(l.total / max) * 74}%` }}>
                  {l.inHouse > 0 && <span className="min-w-1 bg-chart-1" style={{ flexGrow: l.inHouse }} />}
                  {l.vendor > 0 && <span className="min-w-1 bg-chart-2" style={{ flexGrow: l.vendor }} />}
                </span>
                <span className="font-medium tabular-nums">{num(l.total)}</span>
              </span>
              {hover === l.code && (
                <span role="status" className="pointer-events-none absolute right-2 bottom-full z-10 rounded-field bg-surface px-3 py-2 text-left text-[13px] whitespace-nowrap shadow-float">
                  <span className="block"><b>{num(l.inHouse)}</b> in-house</span><span className="block"><b>{num(l.vendor)}</b> at vendors</span><span className="block text-muted">{l.daysToClear.toFixed(1)} days to clear</span>
                </span>
              )}
            </>
          );
          const cls = `relative grid w-full grid-cols-[128px_minmax(0,1fr)] items-center gap-3 rounded-field px-2 py-1.5 ${selected === l.code ? "bg-primary-soft" : "hover:bg-sunken"}`;
          const on = { onMouseEnter: () => setHover(l.code), onMouseLeave: () => setHover(null), onFocus: () => setHover(l.code), onBlur: () => setHover(null), className: cls };
          return <li key={l.code}>{onSelect
            ? <button type="button" aria-pressed={selected === l.code} onClick={() => onSelect(l.code)} {...on}>{body}</button>
            : <Link href={`/production?stage=${l.code}`} {...on}>{body}</Link>}</li>;
        })}
      </ul>
    </div>
  );
}

/** Horizontal bars in one colour. Every bar shows its value; an optional darker part shows a share of it. */
export function Bars({ rows, partLabel }: { rows: { key: string; label: string; value: number; text: string; note?: string; part?: number; href?: string }[]; partLabel?: [whole: string, part: string] }) {
  const max = Math.max(...rows.map((r) => r.value), 0.0001);
  return (
    <div>
      {partLabel && <div className="mb-3 flex gap-5 text-[13px] text-muted"><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-1" />{partLabel[1]}</span><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-1/35" />{partLabel[0]}</span></div>}
      <ul className="-mx-2">{rows.map((r) => {
        const body = <><span className="flex items-baseline justify-between gap-3"><span className="truncate">{r.label}</span><span className="shrink-0 font-semibold tabular-nums">{r.text}</span></span>
          <span className="mt-1.5 block h-3 overflow-hidden rounded-r-[4px] bg-sunken"><span className={`block h-full rounded-r-[4px] transition-[width] duration-500 ${r.part === undefined ? "bg-chart-1" : "bg-chart-1/35"}`} style={{ width: `${(r.value / max) * 100}%` }}>{r.part !== undefined && <span className="block h-full bg-chart-1" style={{ width: `${r.value ? (r.part / r.value) * 100 : 0}%` }} />}</span></span>
          {r.note && <span className="mt-1 block text-[13px] text-muted">{r.note}</span>}</>;
        return <li key={r.key}>{r.href ? <Link href={r.href} className="block rounded-field px-2 py-2 transition-colors hover:bg-sunken">{body}</Link> : <div className="px-2 py-2">{body}</div>}</li>;
      })}</ul>
    </div>
  );
}
