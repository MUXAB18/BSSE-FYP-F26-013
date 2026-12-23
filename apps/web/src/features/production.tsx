"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Empty, PageHeader, Panel, Pill } from "@/components/ui";
import { stageName } from "@/lib/demo/catalog";
import { piecesStarted, rejectsByStage } from "@/lib/domain/insights";
import { currentStageIndex, remaining } from "@/lib/domain/orders";
import { stageLoads, type StageLoad } from "@/lib/domain/wip";
import { num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import { OutputBars } from "./dashboard-overview";
import { Group, Tile } from "./stat-tile";

const sum = (a: number[]) => a.reduce((t, x) => t + x, 0);

/** Where work is waiting: the headline numbers, the stages to pick from, who holds the picked stage and which lots are in it, then the daily output. */
export function Production() {
  const app = useApp();
  const { orders, assigneeName, buyerName, dailyOutput } = app;
  const router = useRouter();
  const asked = useSearchParams().get("stage");
  const loads = stageLoads(orders, app);
  const load = loads.find((l) => l.code === asked) ?? loads[0];
  if (!load) return <><PageHeader title="Production" /><Panel flush><Empty title="Nothing is in production">Confirm an order to start work.</Empty></Panel></>;

  const lots = orders.filter((o) => o.status === "in_production" || o.status === "confirmed").flatMap((o) => o.lots.flatMap((lot) => { const s = lot.stages[currentStageIndex(lot)]; return s?.code === load.code ? [{ o, lot, s }] : []; }));
  const slowest = loads[0];
  const waiting = sum(loads.map((l) => l.total)), lotCount = sum(loads.map((l) => l.lots));
  const qty = dailyOutput.map((d) => d.qty);
  const last7 = sum(qty.slice(-7)), prev7 = sum(qty.slice(-14, -7));
  const change = prev7 ? Math.round(((last7 - prev7) / prev7) * 100) : 0;
  const bad = rejectsByStage(orders).reduce((t, r) => t + r.rejected, 0), started = piecesStarted(orders);
  const select = (code: string) => {
    router.replace(`/production?stage=${code}`, { scroll: false });
    if (window.matchMedia("(max-width: 1023px)").matches) setTimeout(() => document.getElementById("stage-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  const slowDays = Math.max(...load.by.map((b) => b.days), 0.0001);

  return (
    <>
      <PageHeader title="Production" sub="Where work is waiting, who has it and what is finished" />
      <div className="space-y-9">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Tile label="Pieces waiting" value={num(waiting)} chip={`${plural(lotCount, "lot")} in ${plural(loads.length, "stage")}`} />
          <Tile label="Slowest to clear" value={`${slowest.daysToClear.toFixed(1)} days`} chip={stageName(slowest.code)} tone={slowest.daysToClear >= 3 ? "warn" : "muted"} />
          <Tile label="Finished, last 7 days" value={num(last7)} chip={prev7 ? `${change > 0 ? "+" : ""}${change}% vs last week` : "first week"} tone={!prev7 ? "muted" : change < 0 ? "danger" : "ok"} spark={qty.slice(-14)} />
          <Tile label="Pieces rejected" value={num(bad)} chip={started ? `${((bad / started) * 100).toFixed(1)}% of pieces` : "none started"} tone={started && bad / started > 0.03 ? "warn" : "muted"} />
        </div>

        <Group title="Where work is waiting" sub="Choose a stage to see who has it and which lots are in it">
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <Panel title="Stages" sub="Pieces waiting, most blocked first" flush>
              <div className="mb-2 flex gap-5 px-5 text-[12px] text-muted"><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-1" />In-house</span><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-chart-2" />At vendors</span></div>
              <StageList loads={loads} selected={load.code} onSelect={select} />
            </Panel>

            <section id="stage-detail" aria-labelledby="stage-title" className="min-w-0 scroll-mt-4 overflow-hidden rounded-card bg-surface pb-1">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pt-5 pb-4">
                <div><h2 id="stage-title" className="text-[17px] font-semibold tracking-tight">{stageName(load.code)}</h2><p className="text-[13px] text-muted">{plural(lots.length, "lot")} · {num(load.total)} pieces waiting</p></div>
                <Pill tone={load === slowest ? "warn" : "muted"}>{load.daysToClear < 0.1 ? "Clears today" : `${load.daysToClear.toFixed(1)} days to clear`}</Pill>
              </div>

              <h3 className="border-t border-line px-5 pt-4 pb-1 text-[13px] font-semibold text-muted">Who has it</h3>
              <table className="w-full"><thead><tr><th className="th pl-5!">Who</th><th className="th text-right!">Pieces</th><th className="th pr-5! text-right!">Days to clear</th></tr></thead>
                <tbody>{load.by.map((b) => (
                  <tr key={b.assignee.id}>
                    <td className="td pl-5!"><span className="flex flex-wrap items-center gap-2"><span className="font-medium">{assigneeName(b.assignee)}</span>{b.assignee.type === "vendor" && <Pill tone="muted">Vendor</Pill>}</span><span aria-hidden className="mt-1.5 block h-1 max-w-48 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg/60" style={{ width: `${(b.days / slowDays) * 100}%` }} /></span></td>
                    <td className="td text-right tabular-nums">{num(b.qty)}</td>
                    <td className="td pr-5! text-right font-medium tabular-nums">{b.days.toFixed(1)}</td>
                  </tr>))}</tbody></table>

              <h3 className="mt-2 border-t border-line px-5 pt-4 pb-1 text-[13px] font-semibold text-muted">Lots at this stage</h3>
              {lots.length ? (
                <div className="max-h-96 overflow-y-auto"><table className="w-full"><thead><tr><th className="th pl-5!">Lot</th><th className="th max-sm:hidden">Customer</th><th className="th">With</th><th className="th pr-5! text-right!">Left</th></tr></thead>
                  <tbody>{lots.map(({ o, lot, s }) => (
                    <tr key={lot.id}>
                      <td className="td pl-5!"><Link href={`/orders/${o.id}?tab=lots`} className="inline-flex min-h-6 items-center font-medium decoration-accent decoration-2 underline-offset-4 hover:underline">{o.code}, lot {lot.lotNo}</Link></td>
                      <td className="td max-sm:hidden">{buyerName(o.buyerId)}</td>
                      <td className="td">{assigneeName(s.assignee)}</td>
                      <td className="td pr-5! text-right tabular-nums">{num(remaining(s))}</td>
                    </tr>))}</tbody></table></div>
              ) : <p className="px-5 pt-2 pb-4 text-[13px] text-muted">No lot is at this stage.</p>}
            </section>
          </div>
        </Group>

        <Group title="Output" sub="How many pieces were finished each day">
          <section aria-labelledby="prod-out" className="rounded-card bg-surface p-5"><OutputBars id="prod-out" /></section>
        </Group>
      </div>
    </>
  );
}

/** One selectable card per stage: its pieces split by in-house and vendor, and how long the slowest holder needs to clear it. */
function StageList({ loads, selected, onSelect }: { loads: StageLoad[]; selected: string; onSelect: (code: string) => void }) {
  const max = Math.max(...loads.map((l) => l.total), 1);
  return (
    <ul className="space-y-1 px-3 pb-3">{loads.map((l, i) => {
      const on = l.code === selected;
      return (
        <li key={l.code}>
          <button type="button" aria-pressed={on} onClick={() => onSelect(l.code)} className={`block w-full rounded-[18px] px-3.5 py-3 text-left transition-colors ${on ? "bg-primary-soft ring-1 ring-fg/10" : "hover:bg-sunken"}`}>
            <span className="flex items-baseline gap-2">
              <span className="min-w-0 truncate text-[14px] font-semibold">{stageName(l.code)}</span>
              {i === 0 && <Pill tone="warn">Slowest</Pill>}
              <span className="ml-auto text-[15px] font-bold tabular-nums">{num(l.total)}</span>
            </span>
            <span aria-hidden className="mt-2 block h-2 overflow-hidden rounded-full bg-fg/10"><span className="flex h-full gap-0.5 overflow-hidden rounded-full" style={{ width: `${(l.total / max) * 100}%` }}>
              {l.inHouse > 0 && <span className="min-w-1 bg-chart-1" style={{ flexGrow: l.inHouse }} />}
              {l.vendor > 0 && <span className="min-w-1 bg-chart-2" style={{ flexGrow: l.vendor }} />}
            </span></span>
            <span className="mt-1.5 flex justify-between gap-3 text-[12px] text-muted"><span>{plural(l.lots, "lot")}{l.vendor > 0 && ` · ${num(l.vendor)} at vendors`}</span><span className="tabular-nums">{l.daysToClear < 0.1 ? "clears today" : `${l.daysToClear.toFixed(1)} days to clear`}</span></span>
          </button>
        </li>);
    })}</ul>
  );
}
