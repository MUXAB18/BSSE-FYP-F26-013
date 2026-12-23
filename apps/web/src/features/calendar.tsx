"use client";

import { CalendarPlus, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, chip, iconBtn, PageHeader, Panel, Tabs } from "@/components/ui";
import { downloadFile } from "@/lib/csv";
import { TODAY } from "@/lib/demo/catalog";
import { agendaItems, toIcs, type AgendaItem, type AgendaKind } from "@/lib/domain/agenda";
import { addDays, diffDays, fmtLongDate, plural, startOfWeek, weekdayNames } from "@/lib/format";
import { useApp } from "@/lib/store";

export const KIND: Record<AgendaKind, { label: string; dot: string; cell: string }> = {
  shipment: { label: "Shipments", dot: "bg-info", cell: "bg-info-soft" }, payment: { label: "Payments", dot: "bg-amber", cell: "bg-warn-soft" },
  lead: { label: "Lead follow-ups", dot: "bg-ok", cell: "bg-ok-soft" }, customer: { label: "Customer tasks", dot: "bg-danger", cell: "bg-danger-soft" },
};
export const monthName = (iso: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
/** The first day of the week that holds `iso`, on the weekday the person chose in Settings > Regional. */
export const weekStart = startOfWeek;
const shiftMonth = (iso: string, n: number) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);

export function AgendaRow({ x, late }: { x: AgendaItem; late?: boolean }) {
  return (
    <Link href={x.href} className="flex items-start gap-3 rounded-field px-2 py-2 transition-colors hover:bg-sunken"><span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${KIND[x.kind].dot}`} aria-hidden />
      <span className="min-w-0"><span className="block font-medium">{x.text}</span><span className="block text-[13px] text-muted">{x.detail}{late && <span className="font-semibold text-danger-ink">, {plural(diffDays(x.date, TODAY), "day")} late</span>}</span></span></Link>
  );
}

export function CalendarPage() {
  const app = useApp();
  const [month, setMonth] = useState(`${TODAY.slice(0, 7)}-01`);
  const [day, setDay] = useState(TODAY);
  const [off, setOff] = useState<AgendaKind[]>([]);
  const [view, setView] = useState<"month" | "week">("month");
  const all = agendaItems(app);
  const items = all.filter((x) => !off.includes(x.kind));
  const on = (d: string) => items.filter((x) => x.date === d);
  const first = weekStart(month);
  const last = addDays(shiftMonth(month, 1), -1);
  const days = Array.from({ length: Math.ceil((diffDays(first, last) + 1) / 7) * 7 }, (_, i) => addDays(first, i));
  const overdue = items.filter((x) => x.date < TODAY);
  const wk = weekStart(day);
  const wdays = Array.from({ length: 7 }, (_, i) => addDays(wk, i));
  const goWeek = (n: number) => { const d = addDays(day, n * 7); setDay(d); setMonth(`${d.slice(0, 7)}-01`); };
  const go = (n: number) => { const m = shiftMonth(month, n); setMonth(m); setDay(m.slice(0, 7) === TODAY.slice(0, 7) ? TODAY : m); };
  return (
    <>
      <PageHeader title="Calendar" sub="Ship dates, payments and follow-ups in one place">
        <Tabs label="Calendar view" value={view} onChange={setView} items={[["month", "Month"], ["week", "Week"]]} />
        <Button onClick={() => downloadFile("exora-calendar.ics", "text/calendar", toIcs(items, TODAY))} disabled={!items.length}><CalendarPlus size={16} aria-hidden />Save calendar file</Button>
      </PageHeader>
      <div role="group" aria-label="Show on the calendar" className="mb-4 flex flex-wrap gap-2">{(Object.keys(KIND) as AgendaKind[]).map((k) => { const shown = !off.includes(k); return (
        <button key={k} type="button" aria-pressed={shown} onClick={() => setOff(shown ? [...off, k] : off.filter((x) => x !== k))} className={chip(shown)}><span className={`h-2.5 w-2.5 rounded-full ${KIND[k].dot}`} aria-hidden />{KIND[k].label}<span className="tabular-nums">{all.filter((x) => x.kind === k).length}</span></button>); })}</div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        {view === "week" && <Panel title={`${fmtLongDate(wdays[0])} to ${fmtLongDate(wdays[6])}`} action={<span className="flex items-center gap-1.5"><Button onClick={() => { setDay(TODAY); setMonth(`${TODAY.slice(0, 7)}-01`); }}>Today</Button><button type="button" className={iconBtn} aria-label="Previous week" onClick={() => goWeek(-1)}><ChevronLeft size={18} /></button><button type="button" className={iconBtn} aria-label="Next week" onClick={() => goWeek(1)}><ChevronRight size={18} /></button></span>}>
          <div className="grid gap-2 md:grid-cols-7">{wdays.map((d) => { const list = on(d); return (
            <section key={d} aria-label={fmtLongDate(d)} className={`min-w-0 rounded-[18px] p-2 ${d === TODAY ? "bg-sunken ring-2 ring-primary ring-inset" : "bg-sunken/50"}`}>
              <button type="button" onClick={() => setDay(d)} className="mb-2 flex w-full items-center justify-between px-1 text-left"><span className="text-[12px] text-muted">{new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`))}</span><span className={`grid h-7 w-7 place-items-center rounded-full text-[13px] font-semibold tabular-nums ${d === TODAY ? "bg-primary text-on-primary" : ""}`}>{Number(d.slice(8))}</span></button>
              <ul className="space-y-1.5">{list.map((x) => <li key={x.key}><Link href={x.href} className={`block rounded-[12px] px-2 py-1.5 text-[12px] leading-snug ${KIND[x.kind].cell}`}><span className="block font-semibold [overflow-wrap:anywhere]">{x.text}</span><span className="block truncate opacity-70">{x.detail}</span></Link></li>)}{!list.length && <li className="px-1 py-3 text-center text-[12px] text-muted/70">Free</li>}</ul>
            </section>); })}</div>
        </Panel>}
        {view === "month" && <Panel title={monthName(month)} action={<span className="flex items-center gap-1.5"><Button onClick={() => { setMonth(`${TODAY.slice(0, 7)}-01`); setDay(TODAY); }}>Today</Button><button type="button" className={iconBtn} aria-label="Previous month" onClick={() => go(-1)}><ChevronLeft size={17} /></button><button type="button" className={iconBtn} aria-label="Next month" onClick={() => go(1)}><ChevronRight size={17} /></button></span>}>
          <div className="grid grid-cols-7 gap-1 pb-1.5 text-[13px] text-muted" aria-hidden>{weekdayNames().map((d) => <span key={d} className="px-2 max-sm:text-center">{d}</span>)}</div>
          <div className="grid grid-cols-7 gap-1 sm:gap-1.5">{days.map((d) => { const list = on(d); const inside = d.slice(0, 7) === month.slice(0, 7); return (
            <button key={d} type="button" aria-pressed={d === day} aria-label={`${fmtLongDate(d)}, ${plural(list.length, "item")}`} onClick={() => setDay(d)}
              className={`flex min-h-14 min-w-0 flex-col gap-1 rounded-[18px] p-1.5 text-left transition-colors sm:min-h-28 sm:p-2 max-sm:items-center ${d === day ? "bg-sunken ring-2 ring-primary ring-inset" : "bg-sunken hover:bg-primary-soft"} ${inside ? "" : "opacity-50"}`}>
              <span className={`grid h-7 w-7 place-items-center rounded-full text-[13px] font-semibold tabular-nums ${d === TODAY ? "bg-accent text-on-accent" : ""}`}>{Number(d.slice(8))}</span>
              {list.slice(0, 2).map((x) => <span key={x.key} className={`w-full truncate rounded-[8px] px-1.5 py-0.5 text-xs font-medium max-sm:hidden ${KIND[x.kind].cell}`}>{x.text}</span>)}
              {list.length > 2 && <span className="px-1.5 text-xs font-medium text-muted max-sm:hidden">{list.length - 2} more</span>}
              {list.length > 0 && <span className="flex gap-0.5 sm:hidden">{list.slice(0, 3).map((x) => <span key={x.key} className={`h-1.5 w-1.5 rounded-full ${KIND[x.kind].dot}`} />)}</span>}
            </button>); })}</div>
        </Panel>}
        <div className="grid gap-5 md:max-xl:grid-cols-2">
          <Panel title={fmtLongDate(day)} flush><ul className="px-3 pb-3">{on(day).map((x) => <li key={x.key}><AgendaRow x={x} /></li>)}{!on(day).length && <li className="px-2 pb-2 text-muted">Nothing planned for this day.</li>}</ul></Panel>
          <Panel title="Past their date" sub={overdue.length ? plural(overdue.length, "item") : undefined} flush><ul className="max-h-96 overflow-y-auto px-3 pb-3">{overdue.map((x) => <li key={x.key}><AgendaRow x={x} late /></li>)}{!overdue.length && <li className="px-2 pb-2 text-muted">Nothing is past its date.</li>}</ul></Panel>
        </div>
      </div>
    </>
  );
}
