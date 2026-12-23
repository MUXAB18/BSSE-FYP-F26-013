"use client";

import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Button, Panel } from "@/components/ui";
import { cleanList, DEFAULT_CRM, STAGE_NAME_MAX, STANDARD_STAGE } from "@/lib/crm-prefs";
import { useApp } from "@/lib/store";
import { useCrm } from "@/lib/settings";
import type { LeadStage } from "@/lib/types";
import { Note } from "./settings-ui";

const STEPS = Object.keys(STANDARD_STAGE) as Exclude<LeadStage, "lost">[];
const FOLLOW_UP = [[0, "Same day"], [1, "Next day"], [2, "In 2 days"], [3, "In 3 days"], [5, "In 5 days"], [7, "In a week"]] as const;

/** How leads are named, sourced, followed up and scored. Existing leads keep their data; only the words and rules change. */
export function CrmSettings() {
  const [crm, setCrm] = useCrm();
  const { leads } = useApp();
  const [draft, setDraft] = useState("");
  const used = (s: string) => leads.filter((l) => l.source === s).length;
  const add = () => { const next = cleanList([...crm.sources, draft]); if (next.length > crm.sources.length) setCrm({ ...crm, sources: next }); setDraft(""); };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
      <Panel title="Pipeline steps" sub="Call the steps what your team calls them. Leave a box empty to use the standard name.">
        <ol className="space-y-3">{STEPS.map((code, i) => (
          <li key={code} className="flex items-center gap-3">
            <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sunken text-[13px] font-semibold">{i + 1}</span>
            <label className="min-w-0 flex-1"><span className="sr-only">Name for step {i + 1}, standard name {STANDARD_STAGE[code]}</span>
              <input className="field" maxLength={STAGE_NAME_MAX} placeholder={STANDARD_STAGE[code]} value={crm.stageNames[code] ?? ""} onChange={(e) => setCrm({ ...crm, stageNames: { ...crm.stageNames, [code]: e.target.value } })} />
            </label>
          </li>
        ))}</ol>
        <Button className="mt-4" disabled={!Object.keys(crm.stageNames).length} onClick={() => setCrm({ ...crm, stageNames: {} })}>Use the standard names</Button>
        <Note>The names show on Leads, the pipeline board, Insights and Forecast. The order of the steps stays the same.</Note>
      </Panel>
      <Panel title="Where leads come from" sub="The list you pick from when you add a lead, and filter by on the pipeline.">
        <ul className="flex flex-wrap gap-2" aria-label="Lead sources">{crm.sources.map((s) => (
          <li key={s} className="flex items-center gap-1 rounded-full bg-sunken py-1 pr-1 pl-4 font-medium">{s}{used(s) > 0 && <span title={`${used(s)} leads`} className="rounded-full bg-surface px-2 text-[12px] font-semibold tabular-nums">{used(s)}</span>}
            <button type="button" aria-label={`Remove ${s}`} disabled={crm.sources.length <= 1} onClick={() => setCrm({ ...crm, sources: crm.sources.filter((x) => x !== s) })} className="grid h-8 w-8 place-items-center rounded-full hover:bg-surface disabled:opacity-30"><X size={14} aria-hidden /></button>
          </li>
        ))}</ul>
        <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <label className="min-w-0 flex-1"><span className="sr-only">New lead source</span><input className="field" maxLength={24} placeholder="Add a source, such as Exhibition" value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
          <Button type="submit" disabled={!draft.trim()}><Plus size={16} aria-hidden />Add</Button>
        </form>
        <Note>Leads you already have keep their source even if you remove it here.</Note>
      </Panel>
      <Panel title="Follow-up and scoring" className="lg:col-span-2">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-3">
          <label className="block"><span className="mb-1.5 block font-semibold">First follow-up for a new lead</span>
            <select className="field" value={crm.followUpDays} onChange={(e) => setCrm({ ...crm, followUpDays: Number(e.target.value) })}>{FOLLOW_UP.map(([d, l]) => <option key={d} value={d}>{l}</option>)}</select>
            <span className="mt-1.5 block text-[13px] text-muted">The task “Make first contact” is set this far ahead.</span></label>
          <label className="block"><span className="mb-1.5 flex justify-between font-semibold">A lead is Hot from <b className="tabular-nums">{crm.hot} points</b></span>
            <input type="range" min={crm.warm + 5} max={95} step={5} value={crm.hot} onChange={(e) => setCrm({ ...crm, hot: Number(e.target.value) })} className="w-full accent-[var(--primary)]" />
            <span className="mt-1.5 block text-[13px] text-muted">Hot leads show first in “Leads to follow up”.</span></label>
          <label className="block"><span className="mb-1.5 flex justify-between font-semibold">A lead is Warm from <b className="tabular-nums">{crm.warm} points</b></span>
            <input type="range" min={20} max={crm.hot - 5} step={5} value={crm.warm} onChange={(e) => setCrm({ ...crm, warm: Number(e.target.value) })} className="w-full accent-[var(--primary)]" />
            <span className="mt-1.5 block text-[13px] text-muted">Below this a lead counts as Cold. Scores run from 0 to 100.</span></label>
        </div>
        <Button className="mt-5" onClick={() => setCrm(DEFAULT_CRM)}>Reset all CRM settings</Button>
      </Panel>
    </div>
  );
}
