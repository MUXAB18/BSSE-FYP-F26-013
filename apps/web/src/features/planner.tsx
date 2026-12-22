"use client";

import { ArrowRight, Factory, Split, Truck, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useDeferredValue, useMemo, useState } from "react";
import { btn, Button, Field, PageHeader, Panel, Pill, RiskPill } from "@/components/ui";
import { stageName, templateById, templates, TODAY } from "@/lib/demo/catalog";
import { lotSizeFor, mostBy, quotePlans, type PlanKey } from "@/lib/domain/planner";
import { addDays, diffDays, fmtDate, fmtRange, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";

const PLAN: Record<PlanKey, { name: string; note: string; icon: LucideIcon }> = {
  own: { name: "Your departments only", note: "No vendors involved", icon: Factory },
  mix: { name: "Departments and vendors", note: "Lots shared between both", icon: Split },
  vendors: { name: "Vendors where possible", note: "Frees your own halls", icon: Truck },
};
const VERDICT = { on_track: ["Yes, you can take it", "bg-lime text-on-accent"], at_risk: ["Possible, but tight", "bg-amber text-on-accent"], late: ["Not by this date", "bg-coral text-on-accent"] } as const;

export function OrderPlanner() {
  const { orders, vendors, sections, issues } = useApp();
  const [templateId, setTemplate] = useState("fb-hand");
  const [qtyText, setQty] = useState("3000");
  const [date, setDate] = useState("2027-03-25");
  const quantity = Number(qtyText);
  const badQty = !Number.isInteger(quantity) || quantity < 1 || quantity > 100_000;
  const badDate = !date || date <= TODAY;
  const q = useDeferredValue(badQty || badDate ? null : `${templateId}|${quantity}|${date}`);
  const ctx = useMemo(() => ({ orders, vendors, sections, issues, today: TODAY }), [orders, vendors, sections, issues]);
  const result = useMemo(() => {
    if (!q) return null;
    const [t, n, d] = q.split("|");
    return { plans: quotePlans({ templateId: t, quantity: Number(n), shipDate: d }, ctx), most: mostBy(t, d, ctx) };
  }, [q, ctx]);
  const best = result?.plans[0];
  return (
    <>
      <PageHeader title="Order planner" sub="Check if you can deliver before you say yes to a buyer. Nothing is saved here." />
      <div className="grid items-start gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
        <Panel title="What is the buyer asking for?" className="lg:sticky lg:top-21">
          <div className="space-y-4">
            <Field label="Product type" hint={`${templateById(templateId).stages.length} stages`}>{(p) => <select {...p} value={templateId} onChange={(e) => setTemplate(e.target.value)}>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field>
            <Field label="Quantity" error={badQty ? "Enter a whole number from 1 to 100,000." : undefined}>{(p) => <input {...p} inputMode="numeric" value={qtyText} onChange={(e) => setQty(e.target.value.replace(/[,\s]/g, ""))} />}</Field>
            <div role="group" aria-label="Quick quantities" className="flex flex-wrap gap-1.5">{[1000, 3000, 5000, 10000].map((n) => <button key={n} type="button" aria-pressed={quantity === n} onClick={() => setQty(String(n))} className={`min-h-9 rounded-full px-3.5 text-[13px] font-semibold ${quantity === n ? "bg-primary text-on-primary" : "bg-sunken hover:bg-primary-soft"}`}>{num(n)}</button>)}</div>
            <Field label="Ship date" error={badDate ? "Choose a date after today." : undefined}>{(p) => <input {...p} type="date" min={addDays(TODAY, 1)} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
            <div className="flex gap-1.5"><Button disabled={badDate || addDays(date, -7) <= TODAY} onClick={() => setDate(addDays(date, -7))}>1 week sooner</Button><Button disabled={badDate} onClick={() => setDate(addDays(date, 7))}>1 week later</Button></div>
          </div>
        </Panel>
        {!best || !result ? <Panel><p className="text-muted">Enter a quantity and a ship date to see the answer.</p></Panel> : (
          <div className="min-w-0 space-y-5" aria-live="polite">
            <section className={`rounded-card p-6 ${VERDICT[best.promise.risk][1]}`}>
              <h2 className="text-[34px] leading-tight font-semibold tracking-tight">{VERDICT[best.promise.risk][0]}</h2>
              <p className="mt-1">{best.promise.risk === "on_track" ? `85% sure to be ready by ${fmtDate(best.promise.p85)}, ${plural(diffDays(best.promise.p85, date), "day")} to spare.` : `The quickest plan is ready ${fmtRange(best.promise.p50, best.promise.p85)}. Offer ${fmtDate(best.promise.p85)} to be safe.`}</p>
              <div className="mt-7 flex flex-wrap items-end justify-between gap-4">
                <p><span className="figure block text-[56px]">{result.most >= 100_000 ? "100,000+" : num(result.most)}</span><span className="mt-1 block">pieces is the most you can promise for {fmtDate(date)}</span></p>
                <div className="flex flex-wrap gap-2">{best.promise.risk !== "on_track" && <Button onClick={() => setDate(best.promise.p85)} className="text-fg">Use {fmtDate(best.promise.p85)}</Button>}
                  <Link href={`/orders/new?template=${templateId}&quantity=${quantity}&lot=${lotSizeFor(quantity)}&date=${date}`} className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-[#22252b] px-5 text-sm font-semibold text-white">Create this order<ArrowRight size={16} aria-hidden /></Link></div>
              </div>
            </section>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">{result.plans.map(({ key, promise: p, vendors: used }, i) => { const P = PLAN[key]; return (
              <section key={key} className="flex flex-col rounded-card bg-surface p-5">
                <div className="flex items-start justify-between gap-2"><span className="grid h-12 w-12 place-items-center rounded-[16px] bg-primary text-on-primary"><P.icon size={21} aria-hidden /></span><span className="flex flex-wrap justify-end gap-1.5">{i === 0 && result.plans.length > 1 && <Pill tone="info">Quickest</Pill>}<RiskPill risk={p.risk} /></span></div>
                <h3 className="mt-4 font-semibold">{P.name}</h3><p className="text-[13px] text-muted">{P.note}</p>
                <p className="figure mt-5 text-[26px] whitespace-nowrap">{fmtRange(p.p50, p.p85)}</p><p className="mt-1.5 text-[13px] text-muted">50% to 85% sure</p>
                <p className="mt-4 border-t border-line pt-3 text-[13px]">{p.critical ? `${p.critical.stageName} takes the longest.` : ""}</p>
                {Object.keys(used).length > 0 && <ul className="mt-2 space-y-1 text-[13px] text-muted">{Object.entries(used).map(([c, ids]) => <li key={c}><b className="text-fg">{stageName(c)}:</b> {ids.map((id) => vendors.find((v) => v.id === id)?.name).join(", ")}</li>)}</ul>}
              </section>); })}</div>
            <p className="px-1 text-[13px] text-muted">Based on today’s capacity, the orders already running and each vendor’s recent speed. Vendors below 80% speed are left out. A new order starts with your own departments, so assign vendors to its lots after you save it. <Link href="/production" className={`${btn("ghost")} min-h-0! px-1! py-0! underline`}>See the work waiting</Link></p>
          </div>)}
      </div>
    </>
  );
}
