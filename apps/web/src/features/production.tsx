"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { OutputChart, StageLoadChart } from "@/components/charts";
import { Empty, PageHeader, Panel, Pill } from "@/components/ui";
import { stageName } from "@/lib/demo/catalog";
import { currentStageIndex, remaining } from "@/lib/domain/orders";
import { stageLoads } from "@/lib/domain/wip";
import { num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";

export function Production() {
  const app = useApp();
  const { orders, assigneeName } = app;
  const router = useRouter();
  const asked = useSearchParams().get("stage");
  const loads = stageLoads(orders, app);
  const load = loads.find((l) => l.code === asked) ?? loads[0];
  if (!load) return <><PageHeader title="Production" /><Panel flush><Empty title="Nothing is in production">Confirm an order to start work.</Empty></Panel></>;
  const lots = orders.filter((o) => o.status === "in_production" || o.status === "confirmed").flatMap((o) => o.lots.flatMap((lot) => { const s = lot.stages[currentStageIndex(lot)]; return s?.code === load.code ? [{ o, lot, s }] : []; }));
  return (
    <>
      <PageHeader title="Production" sub={`Slowest to clear: ${stageName(loads[0].code).toLowerCase()} at ${assigneeName(loads[0].by[0].assignee)}, ${loads[0].daysToClear.toFixed(1)} days of work waiting`} />
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="space-y-5">
        <Panel title="Where work is waiting" sub="Choose a stage to see its lots"><StageLoadChart loads={loads} selected={load.code} onSelect={(c) => router.replace(`/production?stage=${c}`, { scroll: false })} /></Panel>
        <Panel title={`${stageName(load.code)}: who has it`} flush>
          <table className="w-full"><thead><tr><th className="th pl-5!">Who</th><th className="th text-right!">Pieces</th><th className="th pr-5! text-right!">Days to clear</th></tr></thead><tbody>{load.by.map((b) => <tr key={b.assignee.id}><td className="td pl-5!">{assigneeName(b.assignee)} {b.assignee.type === "vendor" && <Pill tone="muted">Vendor</Pill>}</td><td className="td text-right">{num(b.qty)}</td><td className="td pr-5! text-right font-medium">{b.days.toFixed(1)}</td></tr>)}</tbody></table>
        </Panel>
        </div>
        <Panel title="Daily output" sub="Pieces finished across all stages, last 14 days"><OutputChart /></Panel>
        <Panel className="lg:col-span-2" title={`${stageName(load.code)}: ${plural(lots.length, "lot")}`} flush>
          <div className="max-h-96 overflow-y-auto"><table className="w-full"><thead><tr><th className="th pl-5!">Lot</th><th className="th">With</th><th className="th pr-5! text-right!">Left</th></tr></thead><tbody>{lots.map(({ o, lot, s }) => <tr key={lot.id}><td className="td pl-5!"><Link href={`/orders/${o.id}?tab=lots`} className="inline-flex min-h-6 items-center font-medium hover:underline decoration-accent decoration-2 underline-offset-4">{o.code}, lot {lot.lotNo}</Link></td><td className="td">{assigneeName(s.assignee)}</td><td className="td pr-5! text-right">{num(remaining(s))}</td></tr>)}</tbody></table></div>
        </Panel>
      </div>
    </>
  );
}
