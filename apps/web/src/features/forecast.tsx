"use client";

import { CalendarClock, Target, TrendingUp, Truck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { PageHeader, Tabs } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { useStages } from "@/lib/settings";
import { milestoneStatus, outstanding } from "@/lib/domain/payments";
import { money, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, LeadStage } from "@/lib/types";
import { Chip, MiniCard } from "./dashboard-overview";

/** Rough chance a lead at each step becomes an order. A planning guess, shown as such. */
const ODDS: Partial<Record<LeadStage, number>> = { new: 0.1, contacted: 0.25, sampling: 0.45, quoted: 0.7 };
const MONTHS = 6;
const sum = (a: number[]) => a.reduce((t, x) => t + x, 0);
const monthKey = (iso: string) => iso.slice(0, 7);
const addMonths = (key: string, n: number) => { const d = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const label = (key: string) => new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(new Date(`${key}-01T00:00:00Z`));

export function Forecast() {
  const LEAD_STAGES = useStages();
  const { orders, leads, buyerName } = useApp();
  const live = orders.filter((o) => !["draft", "cancelled"].includes(o.status));
  const currencies = (["EUR", "USD", "GBP"] as Currency[]).filter((c) => live.some((o) => o.currency === c) || leads.some((l) => l.currency === c));
  const [cur, setCur] = useState<Currency>(currencies[0] ?? "EUR");
  const [hov, setHov] = useState<number | null>(null);
  const start = monthKey(TODAY);
  const keys = Array.from({ length: MONTHS }, (_, i) => addMonths(start, i));
  const slot = (iso: string | null) => { if (!iso) return -1; const i = keys.indexOf(monthKey(iso)); return iso < TODAY ? 0 : i; };

  const owed = live.filter((o) => o.currency === cur).flatMap((o) => o.milestones.filter((m) => milestoneStatus(m, TODAY) !== "paid").map((m) => ({ o, m })));
  const cash = keys.map((_, i) => sum(owed.filter(({ m }) => slot(m.dueDate) === i).map(({ m }) => outstanding(m))));
  const ships = keys.map((_, i) => sum(live.filter((o) => o.currency === cur && !["shipped", "closed"].includes(o.status) && slot(o.promisedShipDate ?? o.requestedShipDate) === i).map((o) => o.quantity * o.unitPriceMinor)));
  const shipCount = live.filter((o) => o.currency === cur && !["shipped", "closed"].includes(o.status) && slot(o.promisedShipDate ?? o.requestedShipDate) >= 0).length;
  const stages = LEAD_STAGES.filter((s) => ODDS[s.code]).map((s) => { const ls = leads.filter((l) => l.stage === s.code && l.currency === cur); const v = sum(ls.map((l) => l.valueMinor)); return { ...s, n: ls.length, v, w: Math.round(v * (ODDS[s.code] ?? 0)), odds: ODDS[s.code] ?? 0 }; });
  const weighted = sum(stages.map((s) => s.w));
  const lateCash = cash[0] && owed.some(({ m }) => milestoneStatus(m, TODAY) === "overdue") ? sum(owed.filter(({ m }) => milestoneStatus(m, TODAY) === "overdue").map(({ m }) => outstanding(m))) : 0;
  const top = Math.max(...cash, ...ships, 1);
  const upcoming = owed.filter(({ m }) => slot(m.dueDate) >= 0).sort((a, b) => (a.m.dueDate ?? "").localeCompare(b.m.dueDate ?? "")).slice(0, 6);
  return (
    <>
      <PageHeader title="Forecast" sub={`Next ${MONTHS} months · ${cur}`} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted">Built from payment due dates, promised ship dates and lead steps. Currencies are never added together.</p>
        {currencies.length > 1 && <Tabs inset label="Currency" value={cur} onChange={setCur} items={currencies.map((c) => [c, c])} />}
      </div>
      <div className="tile-row mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MiniCard icon={CalendarClock} label="Cash expected" value={money(sum(cash), cur)} chip={<Chip tone="muted">{plural(owed.length, "payment")}</Chip>} href="/payments" visual={<span aria-hidden className="flex h-10 items-end gap-[3px]">{cash.map((v, i) => <span key={i} className="w-[5px] rounded-full bg-fg" style={{ height: `${Math.max((v / top) * 100, 10)}%`, opacity: i === 0 ? 1 : 0.3 }} />)}</span>} />
        <MiniCard icon={TrendingUp} label="Already overdue" value={money(lateCash, cur)} chip={<Chip tone={lateCash ? "danger" : "ok"}>{lateCash ? "chase now" : "none"}</Chip>} href="/payments" visual={<span aria-hidden />} />
        <MiniCard icon={Truck} label="Shipping value" value={money(sum(ships), cur)} chip={<Chip tone="muted">{plural(shipCount, "order")}</Chip>} href="/orders" visual={<span aria-hidden className="flex h-10 items-end gap-[3px]">{ships.map((v, i) => <span key={i} className="w-[5px] rounded-full bg-fg/40" style={{ height: `${Math.max((v / top) * 100, 10)}%` }} />)}</span>} />
        <MiniCard icon={Target} label="Likely new orders" value={money(weighted, cur)} chip={<Chip tone="muted">weighted leads</Chip>} href="/leads?view=pipeline" visual={<span aria-hidden />} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-labelledby="months" className="rounded-card bg-surface p-5">
          <div className="flex items-baseline justify-between gap-3"><h2 id="months" className="text-[15px] font-semibold">Month by month</h2><span className="flex items-center gap-3 text-[11px] text-muted"><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-fg" />Cash due</span><span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-fg/30" />Orders shipping</span></span></div>
          <div className="relative mt-5 grid h-[220px] grid-cols-6 gap-3" onMouseLeave={() => setHov(null)}>
            {hov !== null && <span role="status" aria-live="polite" className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-[14px] bg-primary px-3 py-2 whitespace-nowrap text-on-primary shadow-float" style={{ left: `${((hov + 0.5) / keys.length) * 100}%` }}>
              <span className="block text-[10px] opacity-70">{hov === 0 ? "Now and earlier" : label(keys[hov])}{ships[hov] ? ` · ${money(ships[hov], cur)} shipping` : ""}</span><span className="block text-[15px] leading-tight font-bold tabular-nums">{money(cash[hov], cur)} due</span></span>}
            {keys.map((k, i) => (
            <div key={k} tabIndex={0} aria-label={`${label(k)}: ${money(cash[i], cur)} cash due, ${money(ships[i], cur)} shipping`} onMouseEnter={() => setHov(i)} onFocus={() => setHov(i)} onBlur={() => setHov(null)} className={`flex flex-col items-center justify-end gap-2 rounded-[14px] pt-12 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-fg/40 ${hov === i ? "bg-sunken/70" : ""}`}><div className="flex h-full w-full items-end justify-center gap-1.5">
              <span className={`w-full max-w-[26px] rounded-t-[8px] transition-colors ${hov === null || hov === i ? "bg-fg" : "bg-fg/40"}`} style={{ height: `${Math.max((cash[i] / top) * 100, cash[i] ? 3 : 0)}%` }} />
              <span className="w-full max-w-[26px] rounded-t-[8px] bg-fg/30" style={{ height: `${Math.max((ships[i] / top) * 100, ships[i] ? 3 : 0)}%` }} /></div>
              <span className={`text-[11px] ${hov === i ? "font-bold text-fg" : "text-muted"}`}>{i === 0 ? "Now" : label(k)}</span></div>))}</div>
          <details className="mt-4 text-[13px]"><summary className="cursor-pointer text-muted">Show as table</summary>
            <table className="mt-2 w-full"><thead><tr><th className="th pl-0!">Month</th><th className="th text-right!">Cash due</th><th className="th text-right!">Orders shipping</th></tr></thead><tbody>{keys.map((k, i) => <tr key={k}><td className="td pl-0!">{i === 0 ? `${label(k)} and earlier` : label(k)}</td><td className="td text-right tabular-nums">{money(cash[i], cur)}</td><td className="td text-right tabular-nums">{money(ships[i], cur)}</td></tr>)}</tbody></table></details>
        </section>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-1">
          <section aria-labelledby="leads" className="rounded-card bg-surface p-5"><div className="flex items-baseline justify-between"><h2 id="leads" className="text-[15px] font-semibold">Lead forecast</h2><Link href="/leads?view=pipeline" className="text-[12px] font-semibold text-info-ink hover:underline">Pipeline</Link></div>
            <ul className="mt-4 space-y-3.5">{stages.map((s) => <li key={s.code}><span className="flex justify-between text-[13px]"><span className="font-semibold">{s.label} <span className="font-normal text-muted">· {s.n} · {Math.round(s.odds * 100)}% likely</span></span><span className="font-bold tabular-nums">{money(s.w, cur)}</span></span><span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${s.odds * 100}%` }} /></span><span className="mt-0.5 block text-[11px] text-muted">of {money(s.v, cur)} asked for</span></li>)}</ul>
            <p className="mt-4 rounded-[14px] bg-sunken px-3 py-2 text-[11px] text-muted">The percentages are planning guesses, not measured win rates.</p></section>
          <section aria-labelledby="next" className="rounded-card bg-surface p-5"><h2 id="next" className="text-[15px] font-semibold">Next payments due</h2>
            {upcoming.length ? <ul className="mt-3 divide-y divide-line">{upcoming.map(({ o, m }) => <li key={m.id} className="flex items-center justify-between gap-3 py-2.5 text-[13px]"><span className="min-w-0"><Link href={`/payments/${m.id}`} className="block truncate font-semibold hover:underline">{buyerName(o.buyerId)}</Link><span className="text-[11px] text-muted">{m.label} · {o.code}</span></span><span className="text-right"><span className="block font-bold tabular-nums">{money(outstanding(m), cur)}</span><span className={`text-[11px] ${milestoneStatus(m, TODAY) === "overdue" ? "text-danger-ink" : "text-muted"}`}>{m.dueDate && m.dueDate < TODAY ? "overdue" : m.dueDate?.slice(5)}</span></span></li>)}</ul> : <p className="mt-3 text-[13px] text-muted">Nothing is due in {cur}.</p>}</section>
        </div>
      </div>
    </>
  );
}
