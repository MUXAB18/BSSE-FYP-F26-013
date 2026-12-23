"use client";

import { ArrowDown, ArrowUp, CalendarCheck, CircleDollarSign, ClipboardList, Gauge, Package, Timer, Trophy, TriangleAlert, Users, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Avatar, Tabs } from "@/components/ui";
import { stageName, TODAY } from "@/lib/demo/catalog";
import { agendaItems, type AgendaKind } from "@/lib/domain/agenda";
import { isActive, producedPct } from "@/lib/domain/orders";
import { stageLoads } from "@/lib/domain/wip";
import { diffDays, fmtDate, fmtLongDate, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";

/** The glass card used across the overview. */
const card = "rounded-card bg-surface p-5";
const sum = (a: number[]) => a.reduce((t, x) => t + x, 0);

export function Chip({ children, tone = "ok" }: { children: ReactNode; tone?: "ok" | "warn" | "danger" | "muted" }) {
  const cls = { ok: "bg-ok-soft text-ok-ink", warn: "bg-warn-soft text-warn-ink", danger: "bg-danger-soft text-danger-ink", muted: "bg-sunken text-muted" }[tone];
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] leading-none font-bold whitespace-nowrap ${cls}`}>{children}</span>;
}
export function Head({ icon: Icon, label, chip }: { icon: LucideIcon; label: string; chip?: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sunken"><Icon size={15} aria-hidden /></span>
      <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-muted">{label}</h2>{chip}
    </div>
  );
}
const delta = (now: number, before: number) => (before ? Math.round(((now - before) / before) * 100) : 0);
const Delta = ({ pct, suffix = "%" }: { pct: number; suffix?: string }) => (
  <Chip tone={pct < 0 ? "danger" : "ok"}>{pct < 0 ? <ArrowDown size={10} aria-hidden /> : <ArrowUp size={10} aria-hidden />}{pct > 0 ? "+" : ""}{pct}{suffix}</Chip>
);

export function Overview() {
  const { orders, promises, buyers, leads, dailyOutput, buyerName, vendors, sections } = useApp();
  const [hover, setHover] = useState<number | null>(null);
  const active = orders.filter(isActive);
  const running = orders.filter((o) => promises.has(o.id));
  const risk = (r: string) => running.filter((o) => promises.get(o.id)!.risk === r).length;
  const pieces = sum(active.map((o) => o.quantity));
  const made = sum(active.map((o) => (producedPct(o) / 100) * o.quantity));
  const overall = pieces ? Math.round((made / pieces) * 100) : 0;
  const qty = dailyOutput.map((d) => d.qty);
  const total = sum(qty);
  const last7 = sum(qty.slice(-7)), prev7 = sum(qty.slice(-14, -7));
  const workDays = dailyOutput.filter((d) => d.qty > 0);
  const cum = qty.reduce<number[]>((a, q) => [...a, (a.at(-1) ?? 0) + q], []);
  const onTrack = risk("on_track"), late = risk("late"), atRisk = risk("at_risk");
  const rate = running.length ? Math.round((onTrack / running.length) * 100) : 0;
  const left = running.flatMap((o) => (o.promisedShipDate ? [{ o, d: diffDays(TODAY, o.promisedShipDate) }] : [])).sort((a, b) => a.d - b.d);
  const avgLeft = left.length ? Math.round(sum(left.map((x) => x.d)) / left.length) : 0;
  const withOrders = new Set(active.map((o) => o.buyerId));
  const openLeads = leads.filter((l) => l.stage !== "won" && l.stage !== "lost").length;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)]">
      {/* Pieces finished: the headline number and one stem per day. */}
      <section aria-labelledby="ov-out" className={`${card} md:col-span-2 xl:col-span-1 xl:row-span-2`}>
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sunken"><Package size={15} aria-hidden /></span>
          <h2 id="ov-out" className="flex-1 text-[13px] font-semibold text-muted">Pieces finished · last 14 days</h2><Delta pct={delta(last7, prev7)} />
        </div>
        <p className="mt-6 flex items-baseline gap-2"><span className="figure text-[52px] font-semibold tabular-nums sm:text-[58px]">{num(total)}</span><span className="text-[13px] text-muted">of {num(pieces)} in production</span></p>
        <p className="mt-1 text-[12px] text-muted">{overall}% of the pieces in production are finished · {num(Math.round(pieces - made))} to go</p>
        <div className="relative mt-6 h-[150px]" onMouseLeave={() => setHover(null)}>
          {(() => { const hi = hover ?? dailyOutput.length - 1, hd = dailyOutput[hi], hc = cum[hi]; return (
            <span role="status" aria-live="polite" className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-[14px] bg-primary px-3 py-2 whitespace-nowrap text-on-primary shadow-float transition-[left,bottom] duration-150" style={{ bottom: `calc(${(hc / total) * 86}% + 18px)`, left: `${Math.min(88, Math.max(12, ((hi + 0.5) / dailyOutput.length) * 100))}%` }}>
              <span className="block text-[10px] opacity-70">{hover === null ? "Now" : fmtDate(hd.date)}{hd.qty ? ` · +${num(hd.qty)} that day` : " · closed"}</span><span className="block text-[15px] leading-tight font-bold tabular-nums">{num(hc)} pieces</span></span>); })()}
          <div className="flex h-full items-end gap-[5px]">{dailyOutput.map((d, i) => {
            const lastOne = i === dailyOutput.length - 1, c = cum[i], on = (hover ?? dailyOutput.length - 1) === i;
            return (
              <span key={d.date} tabIndex={0} aria-label={`${fmtDate(d.date)}: ${num(c)} pieces so far (${d.qty ? `${num(d.qty)} that day` : "closed"})`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-md outline-none focus-visible:ring-2 focus-visible:ring-fg/40">
                {d.qty === 0 && !on && <span className="absolute -translate-y-1 rounded-full bg-sunken px-1.5 py-0.5 text-[9px] font-semibold text-muted" style={{ bottom: `calc(${(c / total) * 86}% + 12px)` }}>closed</span>}
                <span className={`w-px transition-colors ${on ? "bg-fg" : "bg-fg/30"}`} style={{ height: `${Math.max((c / total) * 86, 3)}%` }} />
                <span className={`shrink-0 rounded-full transition-all ${on ? "h-2.5 w-2.5 bg-fg" : lastOne ? "h-[7px] w-[7px] bg-fg" : "h-[7px] w-[7px] bg-fg/70"}`} style={{ order: -1 }} />
              </span>);
          })}</div>
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-muted"><span>{fmtDate(dailyOutput[0].date)}</span><span>{fmtDate(dailyOutput[7].date)}</span><span className="font-bold text-fg">Today</span></div>
      </section>

      <MiniCard icon={ClipboardList} label="Active orders" value={String(active.length)} chip={<Chip tone={late ? "danger" : "ok"}>{late ? `${late} late` : "none late"}</Chip>} href="/orders" visual={
        <span aria-hidden className="flex h-10 items-end gap-[3px]">{active.slice(0, 18).map((o) => <span key={o.id} className="w-[3px] rounded-full bg-fg/30 last:bg-fg" style={{ height: `${Math.max(producedPct(o), 8)}%` }} />)}</span>} />
      <MiniCard icon={Gauge} label="On-track rate" value={`${rate}%`} chip={<Chip tone={atRisk ? "warn" : "ok"}>{atRisk} at risk</Chip>} href="/orders?risk=at_risk" visual={
        <span aria-hidden className="flex h-10 items-end gap-[3px]">{running.slice(0, 18).map((o) => <span key={o.id} className={`w-[3px] rounded-full ${promises.get(o.id)!.risk === "on_track" ? "bg-fg" : "bg-fg/25"}`} style={{ height: `${Math.max(producedPct(o), 12)}%` }} />)}</span>} />
      <MiniCard icon={Timer} label="Days to ship" value={`${avgLeft} ${Math.abs(avgLeft) === 1 ? "day" : "days"}`} chip={<Chip tone="muted">average</Chip>} href="/calendar" visual={
        <span aria-hidden className="flex flex-col items-end gap-1">{left.slice(0, 4).map(({ o, d }, i, a) => <span key={o.id} className={`h-[3px] rounded-full ${i === a.length - 1 ? "bg-fg" : "bg-fg/25"}`} style={{ width: `${Math.min(Math.max(d, 1) * 3 + 14, 100)}px` }} />)}</span>} />
      <MiniCard icon={Users} label="Active customers" value={num(withOrders.size)} chip={<Chip tone="ok">{openLeads} open leads</Chip>} href="/buyers" visual={
        <span aria-hidden className="grid grid-cols-8 gap-[3px]">{buyers.slice(0, 24).map((b) => <span key={b.id} className={`h-[7px] w-[7px] rounded-full ${withOrders.has(b.id) ? "bg-fg" : "bg-fg/25"}`} />)}</span>} />

      <TodayCard />

      <section aria-labelledby="ov-bars" className={`${card} md:col-span-2`}><OutputBars id="ov-bars" /></section>

      <section aria-labelledby="ov-pipe" className={card}>
        <PipelineCard id="ov-pipe" late={late} atRisk={atRisk} pieces={pieces} workDays={workDays.length} qty={qty} data={stageLoads(orders, { vendors, sections })} orderCount={active.length} />
      </section>

      <section aria-labelledby="ov-top" className={card}><TopCustomers id="ov-top" buyerName={buyerName} pieces={pieces} overall={overall} /></section>
    </div>
  );
}

export function MiniCard({ icon, label, value, chip, visual, href }: { icon: LucideIcon; label: string; value: string; chip: ReactNode; visual: ReactNode; href: string }) {
  return (
    <Link href={href} className="rounded-card flex min-h-[132px] flex-col bg-surface p-4 transition-shadow hover:shadow-float">
      <Head icon={icon} label={label} />
      <span className="mt-auto flex items-end justify-between gap-2 pt-3"><span className="min-w-0">{value.includes(" · ") ? <span className="figure block text-[20px] leading-[26px] font-semibold tabular-nums">{value.split(" · ").map((v) => <span key={v} className="block">{v}</span>)}</span> : <span className="figure block text-[28px] font-semibold tabular-nums">{value}</span>}<span className="mt-1.5 block">{chip}</span></span>{visual}</span>
    </Link>
  );
}

const KIND_LABEL: Record<AgendaKind, string> = { shipment: "Ship", payment: "Money", lead: "Lead", customer: "Task" };
function TodayCard() {
  const app = useApp();
  const all = agendaItems(app);
  const upcoming = all.filter((x) => x.date >= TODAY);
  const items = upcoming.slice(0, 4);
  const today = upcoming.filter((x) => x.date === TODAY).length;
  return (
    <section aria-labelledby="ov-today" className="rounded-card bg-surface p-4 md:col-span-2 xl:col-span-1 xl:col-start-4 xl:row-start-1 xl:row-span-2">
      <div className="flex items-baseline gap-2 px-1"><h2 id="ov-today" className="text-[15px] font-bold">{today ? "Today" : "Next up"}</h2><span className="text-[12px] text-muted">{fmtLongDate(TODAY).split(" ").slice(0, 3).join(" ")}</span><span className="ml-auto text-[12px] text-muted">{plural(today || items.length, "event")}</span></div>
      <ul className="mt-3 space-y-2">{items.map((x, i) => {
        const sooner = diffDays(TODAY, x.date);
        return (
          <li key={x.key}><Link href={x.href} className={`flex items-center gap-3 rounded-[18px] p-3 transition-colors ${i === 0 ? "bg-primary text-on-primary" : "bg-sunken hover:bg-primary-soft"}`}>
            <span className="w-10 shrink-0"><span className="block text-[13px] leading-tight font-bold">{KIND_LABEL[x.kind]}</span><span className={`block text-[11px] ${i === 0 ? "opacity-70" : "text-muted"}`}>{sooner === 0 ? "today" : sooner === 1 ? "tomorrow" : fmtDate(x.date)}</span></span>
            <span aria-hidden className={`h-8 w-px shrink-0 ${i === 0 ? "bg-white/25" : "bg-line"}`} />
            <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold">{x.text}</span><span className={`block truncate text-[12px] ${i === 0 ? "opacity-70" : "text-muted"}`}>{x.detail}</span></span>
            {x.detail && <Avatar name={x.detail} size={28} />}
          </Link></li>);
      })}{!items.length && <li className="px-1 py-6 text-[13px] text-muted">Nothing is planned. Ship dates, payments and follow-ups appear here.</li>}</ul>
      <Link href="/calendar" className="mt-3 inline-flex min-h-6 items-center gap-1.5 px-1 text-[12px] font-semibold hover:underline"><CalendarCheck size={14} aria-hidden />Open calendar</Link>
    </section>
  );
}

/** Daily output as soft grey bars; the latest day is black and the hovered day shows a dark tooltip. */
export function OutputBars({ id }: { id: string }) {
  const { dailyOutput } = useApp();
  const [span, setSpan] = useState<"7" | "14">("14");
  const [hover, setHover] = useState<number | null>(null);
  const days = dailyOutput.slice(span === "7" ? -7 : -14);
  const working = days.filter((d) => d.qty > 0);
  const t = sum(days.map((d) => d.qty));
  const avg = working.length ? Math.round(t / working.length) : 0;
  const best = working.reduce((b, d) => (d.qty > b.qty ? d : b), working[0] ?? { date: TODAY, qty: 0 });
  const above = working.filter((d) => d.qty >= avg).length;
  const top = Math.max(Math.ceil(Math.max(...days.map((d) => d.qty), 1) / 2000) * 2000, 2000);
  const ticks = [top, top / 2, 0];
  const stats: [string, string, ReactNode?][] = [["Total", num(t)], ["Daily average", num(avg)], ["Best day", `${fmtDate(best.date)} · ${num(best.qty)}`], ["Days above average", `${above} of ${working.length}`]];
  const last = days.length - 1;
  const h = hover ?? last;
  const shown = days[h];
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 id={id} className="text-[15px] font-semibold">Daily output</h2><p className="text-[12px] text-muted">Pieces finished across all stages</p></div>
        <span className="flex items-center gap-3"><span className="flex items-center gap-1.5 text-[11px] text-muted"><span className="h-2.5 w-2.5 rounded-[3px] bg-fg" />Pieces</span><Tabs inset label="Range" value={span} onChange={(v) => { setSpan(v); setHover(null); }} items={[["14", "14 days"], ["7", "7 days"]]} /></span>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">{stats.map(([k, v]) => <div key={k} className="border-l border-line pl-3 first:border-0 first:pl-0 max-sm:nth-3:border-0 max-sm:nth-3:pl-0"><dt className="text-[11px] text-muted">{k}</dt><dd className="mt-0.5 text-[15px] font-bold tabular-nums">{v}</dd></div>)}</dl>
      <figure className="mt-4">
        <div className="flex h-[216px] gap-2" onMouseLeave={() => setHover(null)}>
          <div className="flex flex-col justify-between pb-6 text-right text-[11px] text-muted tabular-nums" aria-hidden>{ticks.map((x) => <span key={x} className="-my-1.5">{num(x)}</span>)}</div>
          <div className="relative flex-1">
            <div className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between" aria-hidden>{ticks.map((x) => <div key={x} className="h-px bg-line" />)}</div>
            <div className="absolute inset-0 flex gap-1.5">{days.map((d, i) => (
              <button key={d.date} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} aria-label={`${fmtDate(d.date)}: ${d.qty ? `${num(d.qty)} pieces` : "closed"}`} className="relative flex h-full min-w-0 flex-1 cursor-default! flex-col justify-end rounded-md">
                {h === i && <span aria-hidden className="pointer-events-none absolute top-0 bottom-6 left-1/2 w-px border-l border-dashed border-fg/30" />}
                <span className="flex min-h-0 flex-1 items-end"><span className={`w-full rounded-t-[8px] transition-colors ${h === i || i === last ? "bg-fg" : "bg-fg/25"} ${d.qty ? "" : "border border-dashed border-fg/30 bg-transparent!"}`} style={{ height: `${Math.max((d.qty / top) * 100, d.qty ? 1.5 : 4)}%` }} /></span>
                <span className={`h-6 pt-1.5 text-center text-[11px] tabular-nums ${h === i ? "font-bold text-fg" : "text-muted"}`}>{days.length > 8 && i % 2 !== last % 2 ? "" : fmtDate(d.date).split(" ")[0]}</span>
              </button>))}</div>
            {shown && <div role="status" aria-live="polite" className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-[14px] bg-primary px-3 py-2 whitespace-nowrap text-on-primary shadow-float" style={{ left: `${Math.min(86, Math.max(14, ((h + 0.5) / days.length) * 100))}%` }}>
              <span className="block text-[10px] opacity-70">{fmtDate(shown.date)}{shown.qty && avg ? ` · ${delta(shown.qty, avg) > 0 ? "+" : ""}${delta(shown.qty, avg)}% vs average` : ""}</span><span className="block text-[15px] leading-tight font-bold tabular-nums">{shown.qty ? `${num(shown.qty)} pieces` : "Closed"}</span></div>}
          </div>
        </div>
        <details className="mt-2 text-[12px]"><summary className="w-fit text-muted hover:text-fg">Show as table</summary>
          <table className="mt-2 w-full"><thead><tr><th className="th px-0!">Day</th><th className="th px-0! text-right!">Pieces</th></tr></thead>
            <tbody>{days.map((d) => <tr key={d.date}><td className="border-t border-line py-1">{fmtDate(d.date)}</td><td className="border-t border-line py-1 text-right">{d.qty ? num(d.qty) : "Closed"}</td></tr>)}</tbody></table></details>
      </figure>
    </>
  );
}

function PipelineCard({ id, late, atRisk, pieces, qty, workDays, data, orderCount }: { id: string; late: number; atRisk: number; pieces: number; qty: number[]; workDays: number; data: ReturnType<typeof stageLoads>; orderCount: number }) {
  const rows = data.slice(0, 5);
  const max = Math.max(...rows.map((r) => r.total), 1);
  const wait = sum(data.map((r) => r.total));
  const rate = workDays ? Math.round(sum(qty) / workDays) : 0;
  return (
    <>
      <div className="flex items-baseline gap-2"><h2 id={id} className="text-[15px] font-semibold">Pipeline</h2><span className="text-[12px] text-muted">{plural(data.reduce((t, r) => t + r.lots, 0), "lot")}</span><span className="ml-auto text-[15px] font-bold tabular-nums">{num(wait)}</span></div>
      <ul className="mt-4 space-y-3.5">{rows.map((r) => (
        <li key={r.code}><Link href={`/production?stage=${r.code}`} className="group block">
          <span className="flex items-baseline gap-2 text-[13px]"><span className="font-semibold">{stageName(r.code)}</span><span className="text-[11px] text-muted">{plural(r.lots, "lot")}</span><span className="ml-auto font-bold tabular-nums">{num(r.total)}</span></span>
          <span className="mt-1.5 block h-2 overflow-hidden rounded-full bg-sunken"><span className="block h-full rounded-full bg-fg/45 transition-colors group-hover:bg-fg" style={{ width: `${(r.total / max) * 100}%` }} /></span>
          <span className="mt-1 block text-right text-[11px] text-muted tabular-nums">{r.daysToClear < 0.1 ? "clears today" : `${r.daysToClear.toFixed(1)} days to clear`}</span>
        </Link></li>))}
        {!rows.length && <li className="text-[13px] text-muted">Nothing is in production.</li>}</ul>
      <p className="mt-3 flex items-center gap-2 rounded-[14px] bg-sunken px-3 py-2 text-[12px]">{late + atRisk ? <TriangleAlert size={14} aria-hidden className="shrink-0" /> : <CircleDollarSign size={14} aria-hidden className="shrink-0" />}{late + atRisk ? `${late} late and ${atRisk} at risk out of ${plural(orderCount, "order")}` : `All ${plural(orderCount, "order")} are on track`}</p>
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        <div className="rounded-[14px] bg-sunken px-3 py-2.5"><span className="block text-[15px] font-bold tabular-nums">{num(orderCount ? Math.round(pieces / orderCount) : 0)}</span><span className="text-[11px] text-muted">Avg. order size</span></div>
        <div className="rounded-[14px] bg-sunken px-3 py-2.5"><span className="block text-[15px] font-bold tabular-nums">{num(rate)} / day</span><span className="text-[11px] text-muted">Output rate</span></div>
      </div>
    </>
  );
}

function TopCustomers({ id, buyerName, pieces, overall }: { id: string; buyerName: (id: string) => string; pieces: number; overall: number }) {
  const { orders, buyers } = useApp();
  const by = new Map<string, { qty: number; n: number }>();
  for (const o of orders.filter(isActive)) { const r = by.get(o.buyerId) ?? { qty: 0, n: 0 }; r.qty += o.quantity; r.n += 1; by.set(o.buyerId, r); }
  const ranked = [...by].map(([bid, r]) => ({ bid, ...r })).sort((a, b) => b.qty - a.qty);
  const [first, ...rest] = ranked;
  const top = rest.slice(0, 5);
  const photo = (bid: string) => buyers.find((b) => b.id === bid)?.photo;
  return (
    <>
      <div className="flex items-baseline justify-between"><h2 id={id} className="text-[15px] font-semibold">Top customers</h2><span className="text-[11px] text-muted">In production</span></div>
      {first ? (
        <Link href={`/buyers?id=${first.bid}`} className="mt-3 flex items-center gap-3 rounded-[18px] bg-solid/70 p-3 ring-1 ring-white/80 transition-shadow hover:shadow-float dark:ring-line">
          <span className="relative shrink-0"><Avatar name={buyerName(first.bid)} photo={photo(first.bid)} size={46} className="ring-2 ring-fg" /><span aria-hidden className="absolute -top-1 -right-1 grid h-[18px] w-[18px] place-items-center rounded-full bg-primary text-on-primary"><Trophy size={10} /></span></span>
          <span className="min-w-0 flex-1"><span className="block text-[11px] text-muted">#1 · {pieces ? Math.round((first.qty / pieces) * 100) : 0}% of pieces · {plural(first.n, "order")}</span><span className="block truncate text-[15px] font-bold">{buyerName(first.bid)}</span><span className="block text-[18px] leading-tight font-bold tabular-nums">{num(first.qty)}</span></span>
        </Link>
      ) : <p className="mt-3 text-[13px] text-muted">No customer has an order in production.</p>}
      <ul className="mt-3 space-y-2.5">{top.map((r, i) => (
        <li key={r.bid}><Link href={`/buyers?id=${r.bid}`} className="flex items-center gap-3 rounded-[12px] hover:bg-sunken">
          <span className="w-3 text-center text-[11px] text-muted tabular-nums">{i + 2}</span><Avatar name={buyerName(r.bid)} photo={photo(r.bid)} size={28} />
          <span className="min-w-0 flex-1"><span className="flex justify-between gap-2 text-[13px]"><span className="truncate font-semibold">{buyerName(r.bid)}</span><span className="font-bold tabular-nums">{num(r.qty)}</span></span><span className="mt-1 block h-1 overflow-hidden rounded-full bg-sunken"><span className="block h-full rounded-full bg-fg" style={{ width: `${(r.qty / first.qty) * 100}%` }} /></span></span>
        </Link></li>))}</ul>
      <div className="mt-4 rounded-[14px] bg-sunken px-3 py-2.5"><span className="flex justify-between text-[12px]"><span className="font-semibold">All active orders</span><span className="font-bold tabular-nums">{num(pieces)} · {overall}%</span></span><span role="meter" aria-label="Produced" aria-valuenow={overall} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${overall}%` }} /></span></div>
    </>
  );
}

