"use client";

import { MapPin, Phone, Plus, ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Avatar, Button, Empty, Field, Meter, Modal, PageHeader, Panel, Pill, Tabs } from "@/components/ui";
import { stageName, templates, TODAY } from "@/lib/demo/catalog";
import { activeLoad } from "@/lib/domain/dpe";
import { currentStageIndex, remaining } from "@/lib/domain/orders";
import { diffDays, fmtDate, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Vendor } from "@/lib/types";

const OUT = [...new Set(templates.flatMap((t) => t.stages.filter((s) => s.outsourceable).map((s) => s.code)))];
const APP = { joined: ["ok", "Uses the app"], invited: ["info", "Invited"], offline: ["muted", "You update for them"] } as const;

const SORT = {
  name: ["Name", (a: Vendor, b: Vendor) => a.name.localeCompare(b.name)], speed: ["Fastest first", (a: Vendor, b: Vendor) => b.rateRatio - a.rateRatio],
  time: ["Best on time", (a: Vendor, b: Vendor) => (b.onTimePct ?? -1) - (a.onTimePct ?? -1)], load: ["Most work waiting", () => 0],
} as const satisfies Record<string, [string, (a: Vendor, b: Vendor) => number]>;

function VendorCard({ v, holding }: { v: Vendor; holding: number }) {
  const [tone, label] = APP[v.appStatus];
  const speed = Math.round(v.rateRatio * 100);
  const expiring = v.attestations.filter((a) => diffDays(TODAY, a.validUntil) < 30);
  const callable = /\d{6}/.test(v.phone.replace(/\D/g, ""));
  return (
    <li className="flex flex-col rounded-card bg-surface p-5">
      <div className="flex items-start gap-4"><Avatar name={v.name} size={60} /><div className="min-w-0 flex-1"><h2 className="text-[17px] leading-snug font-semibold">{v.name}</h2><p className="mt-0.5 flex items-center gap-1 text-[13px] text-muted"><MapPin size={13} aria-hidden />{v.area}</p></div>
        {callable && <a href={`tel:${v.phone.replace(/[^+\d]/g, "")}`} aria-label={`Call ${v.name}`} title={v.phone} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken hover:bg-primary hover:text-on-primary"><Phone size={17} /></a>}</div>
      <p className="mt-4 flex flex-wrap gap-1.5">{v.capabilities.map((c) => <Pill key={c} tone="muted">{stageName(c)}</Pill>)}<Pill tone={tone}>{label}</Pill></p>
      <dl className="mt-5 grid grid-cols-3 gap-2">{([["Speed", `${speed}%`, speed < 75 ? "bg-danger-soft" : speed < 90 ? "bg-warn-soft" : "bg-ok-soft"], ["On time", v.onTimePct === null ? "New" : `${v.onTimePct}%`, "bg-sunken"], ["Rejects", v.rejectPct === null ? "New" : `${v.rejectPct}%`, "bg-sunken"]] as const).map(([k, x, cls]) => <div key={k} className={`flex flex-col-reverse rounded-[18px] p-3 ${cls}`}><dt className="mt-1.5 text-[13px]">{k}</dt><dd className="figure text-[26px]">{x}</dd></div>)}</dl>
      <div className="mt-5"><p className="mb-1.5 flex justify-between gap-3 text-[13px]"><span>{holding ? `${plural(holding, "piece")} waiting` : "Free now"}</span><span className="text-muted">{num(v.capacityPerDay)} a day</span></p><Meter value={Math.min(100, Math.round((holding / (v.capacityPerDay * v.rateRatio * 6)) * 100))} label={`${v.name}: share of a week’s capacity in use`} /><p className="mt-1.5 text-[13px] text-muted">{holding ? `About ${plural(Math.ceil(holding / (v.capacityPerDay * v.rateRatio)), "working day")} to clear` : "No work with them today"}</p></div>
      <p className="mt-auto flex items-center gap-1.5 pt-4 text-[13px]">{!v.attestations.length ? <span className="text-muted">No compliance papers on file</span> : expiring.length ? <><ShieldAlert size={15} className="shrink-0 text-warn" aria-hidden />{expiring.map((a) => `${a.kind} ${a.validUntil < TODAY ? "expired" : "ends"} ${fmtDate(a.validUntil)}`).join(", ")}</> : <><ShieldCheck size={15} className="shrink-0 text-ok" aria-hidden />{plural(v.attestations.length, "compliance paper")} valid</>}</p>
    </li>
  );
}

export function Vendors() {
  const { vendors: every, orders } = useApp();
  const [add, setAdd] = useState(false);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [work, setWork] = useState("");
  const [sort, setSort] = useState<keyof typeof SORT>("name");
  const load = activeLoad(orders);
  const holding = (id: string) => orders.filter((o) => o.status === "in_production").reduce((t, o) => t + o.lots.reduce((n, l) => { const s = l.stages[currentStageIndex(l)]; return s?.assignee.id === id ? n + remaining(s) : n; }, 0), 0);
  const vendors = every.filter((v) => !work || v.capabilities.includes(work)).sort((a, b) => (sort === "load" ? holding(b.id) / b.capacityPerDay - holding(a.id) / a.capacityPerDay : SORT[sort][1](a, b)));
  return (
    <>
      <PageHeader title="Vendors" sub="Private to you. Buyers see an alias unless you choose to share the name."><Button variant="primary" onClick={() => setAdd(true)}><Plus size={16} aria-hidden />Add vendor</Button></PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-2"><Tabs label="View" value={view} onChange={setView} items={[["cards", "Cards"], ["table", "Table"]]} />
        <select aria-label="Kind of work" className="field field-soft w-auto! bg-surface! font-semibold" value={work} onChange={(e) => setWork(e.target.value)}><option value="">All work</option>{OUT.map((c) => <option key={c} value={c}>{stageName(c)}</option>)}</select>
        <select aria-label="Sort by" className="field field-soft w-auto! bg-surface! font-semibold" value={sort} onChange={(e) => setSort(e.target.value as keyof typeof SORT)}>{Object.entries(SORT).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</select></div>
      {!vendors.length ? <Panel flush><Empty title="No vendor does this work yet">Add one, or choose another kind of work.</Empty></Panel> : view === "cards" ? <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3 [&>li]:h-full">{vendors.map((v) => <VendorCard key={v.id} v={v} holding={holding(v.id)} />)}</ul> :
      <Panel flush><div className="overflow-x-auto"><table className="w-full min-w-[1020px]">
        <thead><tr><th className="th pl-5!">Vendor</th><th className="th">Work</th><th className="th text-right!">Holding now</th><th className="th text-right!">Capacity / day</th><th className="th text-right!">Speed</th><th className="th text-right!">On time</th><th className="th text-right!">Rejects</th><th className="th pr-5!">Compliance</th></tr></thead>
        <tbody>{vendors.map((v) => { const [tone, label] = APP[v.appStatus]; return (
          <tr key={v.id}><td className="td pl-5!"><span className="block font-medium">{v.name}</span><span className="block text-[13px] text-muted">{v.area}, {v.phone}</span><span className="mt-1 block"><Pill tone={tone}>{label}</Pill></span></td>
            <td className="td">{v.capabilities.map(stageName).join(", ")}</td><td className="td text-right">{num(holding(v.id))}<span className="block text-[13px] text-muted">{plural(load.get(`vendor:${v.id}`) ?? 0, "order")}</span></td><td className="td text-right">{num(v.capacityPerDay)}</td>
            <td className={`td text-right font-medium ${v.rateRatio < 0.75 ? "text-danger-ink" : v.rateRatio < 0.9 ? "text-warn-ink" : ""}`}>{Math.round(v.rateRatio * 100)}%</td><td className="td text-right">{v.onTimePct === null ? "–" : `${v.onTimePct}%`}</td><td className="td text-right">{v.rejectPct === null ? "–" : `${v.rejectPct}%`}</td>
            <td className="td pr-5!">{v.attestations.length ? <ul className="space-y-1">{v.attestations.map((a) => { const d = diffDays(TODAY, a.validUntil); return <li key={a.kind} className="flex items-center gap-1.5 text-[13px] whitespace-nowrap">{d < 30 ? <ShieldAlert size={14} className={d < 0 ? "text-danger" : "text-warn"} aria-hidden /> : <ShieldCheck size={14} className="text-ok" aria-hidden />}{a.kind}, {d < 0 ? "expired" : "until"} {fmtDate(a.validUntil)}</li>; })}</ul> : <span className="text-muted">None on file</span>}</td></tr>); })}</tbody>
      </table></div></Panel>}
      {add && <AddVendor onClose={() => setAdd(false)} />}
    </>
  );
}

function AddVendor({ onClose }: { onClose: () => void }) {
  const { dispatch } = useApp();
  const [f, setF] = useState({ name: "", area: "", phone: "", capacity: "", invite: true });
  const [caps, setCaps] = useState<string[]>([]);
  const [er, setEr] = useState<Record<string, string>>({});
  return (
    <Modal title="Add vendor" onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        const cap = Number(f.capacity); const x: Record<string, string> = {};
        if (!f.name.trim()) x.name = "Enter the vendor’s name.";
        if (!Number.isInteger(cap) || cap < 1) x.capacity = "Enter pieces per day, 1 or more.";
        if (!caps.length) x.caps = "Choose at least one kind of work.";
        if (f.invite && !/^\+?[\d\s-]{10,}$/.test(f.phone.trim())) x.phone = "Enter a phone number to send the invite to.";
        setEr(x); if (Object.keys(x).length) return;
        dispatch({ type: "addVendor", vendor: { id: `v-${crypto.randomUUID()}`, name: f.name.trim(), area: f.area.trim() || "Sialkot", phone: f.phone.trim() || "No phone", capabilities: caps, capacityPerDay: cap, rateRatio: 1, onTimePct: null, rejectPct: null, appStatus: f.invite ? "invited" : "offline", attestations: [] } });
        onClose();
      }}>
        <Field label="Name" error={er.name}>{(p) => <input {...p} autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <div className="grid grid-cols-2 gap-3"><Field label="Area">{(p) => <input {...p} value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} />}</Field><Field label="Pieces per day" error={er.capacity}>{(p) => <input {...p} inputMode="numeric" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} />}</Field></div>
        <Field label="Phone" error={er.phone}>{(p) => <input {...p} type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />}</Field>
        <fieldset aria-describedby={er.caps ? "caps-e" : undefined}><legend className="mb-1.5 text-[13px] font-medium">Work they do</legend><div className="grid grid-cols-2 gap-x-3">{OUT.map((c) => <label key={c} className="flex min-h-8 items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={caps.includes(c)} onChange={() => setCaps(caps.includes(c) ? caps.filter((x) => x !== c) : [...caps, c])} />{stageName(c)}</label>)}</div>{er.caps && <p id="caps-e" className="mt-1 text-[13px] text-danger-ink">{er.caps}</p>}</fieldset>
        <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={f.invite} onChange={(e) => setF({ ...f, invite: e.target.checked })} />Mark as invited to the worker app</label>
        <Button type="submit" variant="primary">Add vendor</Button>
      </form>
    </Modal>
  );
}
