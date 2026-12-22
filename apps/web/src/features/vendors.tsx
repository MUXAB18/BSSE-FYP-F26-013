"use client";

import { ArrowLeft, ChevronRight, Download, MapPin, MessageCircle, Phone, Plus, Search, ShieldAlert, ShieldCheck, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Avatar, btn, Button, Empty, Field, iconBtn, Meter, Modal, PageHeader, Panel, Pill, Tabs } from "@/components/ui";
import { downloadCsv } from "@/lib/csv";
import { stageName, templates, TODAY } from "@/lib/demo/catalog";
import { activeLoad } from "@/lib/domain/dpe";
import { currentStageIndex, remaining } from "@/lib/domain/orders";
import { diffDays, fmtDate, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Order, Vendor } from "@/lib/types";

const OUT = [...new Set(templates.flatMap((t) => t.stages.filter((s) => s.outsourceable).map((s) => s.code)))];
const APP = { joined: ["ok", "Uses the app"], invited: ["info", "Invited"], offline: ["muted", "You update for them"] } as const;
const PAPERS = ["No child labour", "Fair wage", "Fire safety", "Social audit"];

const SORT = {
  name: ["Name", (a: Vendor, b: Vendor) => a.name.localeCompare(b.name)], speed: ["Fastest first", (a: Vendor, b: Vendor) => b.rateRatio - a.rateRatio],
  time: ["Best on time", (a: Vendor, b: Vendor) => (b.onTimePct ?? -1) - (a.onTimePct ?? -1)], load: ["Most work waiting", () => 0],
} as const satisfies Record<string, [string, (a: Vendor, b: Vendor) => number]>;
const CHIPS = [["all", "All"], ["attention", "Needs attention"], ["free", "Free now"], ["app", "On the app"]] as const;

/** Lots a vendor is working on right now, from the orders in production. */
function heldLots(orders: Order[], id: string) {
  return orders.filter((o) => o.status === "in_production").flatMap((o) => o.lots.flatMap((l) => { const s = l.stages[currentStageIndex(l)]; return s?.assignee.id === id ? [{ o, l, s, left: remaining(s) }] : []; }));
}
const expiring = (v: Vendor) => v.attestations.filter((a) => diffDays(TODAY, a.validUntil) < 30);
const phoneDigits = (p: string) => p.replace(/\D/g, "");
const callable = (v: Vendor) => /\d{6}/.test(phoneDigits(v.phone));
/** Slow, often late, or papers about to run out. */
const needsAttention = (v: Vendor) => v.rateRatio < 0.75 || (v.onTimePct !== null && v.onTimePct < 80) || expiring(v).length > 0;

function VendorCard({ v, holding }: { v: Vendor; holding: number }) {
  const { dispatch } = useApp();
  const [tone, label] = APP[v.appStatus];
  const speed = Math.round(v.rateRatio * 100);
  const ending = expiring(v);
  return (
    <li className="relative flex flex-col rounded-card bg-surface p-5 transition-shadow focus-within:shadow-float hover:shadow-float">
      <div className="flex items-start gap-4"><Avatar name={v.name} size={60} /><div className="min-w-0 flex-1"><h2 className="text-[17px] leading-snug font-semibold"><Link href={`/vendors?id=${v.id}`} className="after:absolute after:inset-0 after:rounded-card hover:underline">{v.name}</Link></h2><p className="mt-0.5 flex items-center gap-1 text-[13px] text-muted"><MapPin size={13} aria-hidden />{v.area}{v.contactPerson && ` · ${v.contactPerson}`}</p></div>
        <span className="relative z-10 flex shrink-0 gap-1.5"><button type="button" aria-pressed={!!v.favourite} aria-label={`${v.favourite ? "Remove from" : "Add to"} favourites`} title="Favourite" onClick={() => dispatch({ type: "updateVendor", vendorId: v.id, patch: { favourite: !v.favourite } })} className={iconBtn}><Star size={16} fill={v.favourite ? "currentColor" : "none"} /></button>
          {callable(v) && <a href={`tel:${v.phone.replace(/[^+\d]/g, "")}`} aria-label={`Call ${v.name}`} title={v.phone} className={iconBtn}><Phone size={16} /></a>}</span></div>
      <p className="mt-4 flex flex-wrap gap-1.5">{v.capabilities.map((c) => <Pill key={c} tone="muted">{stageName(c)}</Pill>)}<Pill tone={tone}>{label}</Pill></p>
      <dl className="mt-5 grid grid-cols-3 gap-2">{([["Speed", `${speed}%`, speed < 75 ? "bg-danger-soft" : speed < 90 ? "bg-warn-soft" : "bg-ok-soft"], ["On time", v.onTimePct === null ? "New" : `${v.onTimePct}%`, v.onTimePct !== null && v.onTimePct < 80 ? "bg-warn-soft" : "bg-sunken"], ["Rejects", v.rejectPct === null ? "New" : `${v.rejectPct}%`, v.rejectPct !== null && v.rejectPct > 3 ? "bg-warn-soft" : "bg-sunken"]] as const).map(([k, x, cls]) => <div key={k} className={`flex flex-col-reverse rounded-[18px] p-3 ${cls}`}><dt className="text-[13px]">{k}</dt><dd className="figure text-[26px]">{x}</dd></div>)}</dl>
      <div className="mt-5"><p className="mb-1.5 flex justify-between gap-3 text-[13px]"><span>{holding ? `${plural(holding, "piece")} waiting` : "Free now"}</span><span className="text-muted">{num(v.capacityPerDay)} a day</span></p><Meter value={Math.min(100, Math.round((holding / (v.capacityPerDay * v.rateRatio * 6)) * 100))} label={`${v.name}: share of a week’s capacity in use`} />
        <p className="mt-1.5 text-[13px] text-muted">{holding ? `About ${plural(Math.max(1, Math.ceil(holding / (v.capacityPerDay * v.rateRatio))), "working day")} to clear` : "No work with them today"}</p></div>
      <p className="mt-auto flex items-center gap-1.5 pt-4 text-[13px]">{!v.attestations.length ? <span className="text-muted">No compliance papers on file</span> : ending.length ? <><ShieldAlert size={15} className="shrink-0 text-warn" aria-hidden />{ending.map((a) => `${a.kind} ${a.validUntil < TODAY ? "expired" : "ends"} ${fmtDate(a.validUntil)}`).join(", ")}</> : <><ShieldCheck size={15} className="shrink-0 text-ok" aria-hidden />Papers valid until {fmtDate([...v.attestations].sort((a, b) => a.validUntil.localeCompare(b.validUntil))[0].validUntil)}</>}<ChevronRight size={16} aria-hidden className="ml-auto shrink-0 text-muted" /></p>
    </li>
  );
}

export function Vendors() {
  const { vendors: every, orders } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const picked = every.find((v) => v.id === params.get("id"));
  const [add, setAdd] = useState(false);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [work, setWork] = useState("");
  const [sort, setSort] = useState<keyof typeof SORT>("name");
  const [chip, setChip] = useState<(typeof CHIPS)[number][0]>("all");
  const [q, setQ] = useState("");
  const load = activeLoad(orders);
  const holding = (id: string) => heldLots(orders, id).reduce((t, x) => t + x.left, 0);
  const needle = q.trim().toLowerCase();
  const vendors = every
    .filter((v) => !work || v.capabilities.includes(work))
    .filter((v) => !needle || `${v.name} ${v.area} ${v.contactPerson ?? ""}`.toLowerCase().includes(needle))
    .filter((v) => chip === "all" || (chip === "attention" ? needsAttention(v) : chip === "free" ? holding(v.id) === 0 : v.appStatus === "joined"))
    .sort((a, b) => (sort === "load" ? holding(b.id) / b.capacityPerDay - holding(a.id) / a.capacityPerDay : SORT[sort][1](a, b)))
    .sort((a, b) => Number(!!b.favourite) - Number(!!a.favourite));
  const waiting = every.reduce((t, v) => t + holding(v.id), 0);
  const papers = every.reduce((t, v) => t + expiring(v).length, 0);
  const avg = every.length ? Math.round((every.reduce((t, v) => t + v.rateRatio, 0) / every.length) * 100) : 0;
  const exportCsv = () => downloadCsv("exora-vendors.csv", [["Vendor", "Area", "Phone", "Work", "Capacity per day", "Speed %", "On time %", "Rejects %", "Pieces waiting", "Papers"],
    ...every.map((v) => [v.name, v.area, v.phone, v.capabilities.map(stageName).join(" / "), v.capacityPerDay, Math.round(v.rateRatio * 100), v.onTimePct ?? "", v.rejectPct ?? "", holding(v.id), v.attestations.map((a) => `${a.kind} until ${a.validUntil}`).join("; ")])]);
  if (picked) return <VendorDetail v={picked} onBack={() => router.push("/vendors", { scroll: false })} />;
  return (
    <>
      <PageHeader title="Vendors" sub="Private to you. Buyers see an alias unless you choose to share the name.">
        <Button onClick={exportCsv}><Download size={16} aria-hidden />Export CSV</Button><Button variant="primary" onClick={() => setAdd(true)}><Plus size={16} aria-hidden />Add vendor</Button></PageHeader>
      <div className="tile-row mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {([["Vendors", String(every.length), `${every.filter((v) => v.appStatus === "joined").length} use the app`, "bg-sunken"], ["Work with vendors", num(waiting), "pieces waiting", "bg-sunken"], ["Average speed", `${avg}%`, "of the planned rate", avg < 90 ? "bg-warn-soft" : "bg-ok-soft"], ["Papers to renew", String(papers), papers ? "expired or ending within 30 days" : "all valid", papers ? "bg-warn-soft" : "bg-ok-soft"]] as const).map(([k, v, n, cls]) => (
          <div key={k} className="rounded-card bg-surface p-4"><p className="text-[12px] text-muted">{k}</p><p className="figure mt-1 text-[26px] leading-tight font-semibold">{v}</p><p className="mt-1.5"><span className={`rounded-full px-2.5 py-0.5 text-[12px] ${cls}`}>{n}</span></p></div>))}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2"><Tabs label="View" value={view} onChange={setView} items={[["cards", "Cards"], ["table", "Table"]]} />
        <label className="relative"><Search size={15} aria-hidden className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" /><input type="search" aria-label="Search vendors" placeholder="Search vendors" value={q} onChange={(e) => setQ(e.target.value)} className="field field-soft w-48! bg-surface! pl-10!" /></label>
        <select aria-label="Kind of work" className="field field-soft w-auto! bg-surface! font-semibold" value={work} onChange={(e) => setWork(e.target.value)}><option value="">All work</option>{OUT.map((c) => <option key={c} value={c}>{stageName(c)}</option>)}</select>
        <select aria-label="Sort by" className="field field-soft w-auto! bg-surface! font-semibold" value={sort} onChange={(e) => setSort(e.target.value as keyof typeof SORT)}>{Object.entries(SORT).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</select></div>
      <div role="group" aria-label="Show" className="mb-4 flex flex-wrap gap-1.5">{CHIPS.map(([k, t]) => <button key={k} type="button" aria-pressed={chip === k} onClick={() => setChip(k)} className={`min-h-9 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${chip === k ? "bg-primary text-on-primary" : "bg-surface text-muted hover:text-fg"}`}>{t}{k === "attention" && every.filter(needsAttention).length ? ` · ${every.filter(needsAttention).length}` : ""}</button>)}</div>
      {!vendors.length ? <Panel flush><Empty title="No vendor matches">Change the search or the filters, or add a vendor.</Empty></Panel> : view === "cards" ? <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 2xl:grid-cols-3 [&>li]:h-full">{vendors.map((v) => <VendorCard key={v.id} v={v} holding={holding(v.id)} />)}</ul> :
      <Panel flush><div className="overflow-x-auto"><table className="w-full min-w-[1020px]">
        <thead><tr><th className="th pl-5!">Vendor</th><th className="th">Work</th><th className="th text-right!">Holding now</th><th className="th text-right!">Capacity / day</th><th className="th text-right!">Speed</th><th className="th text-right!">On time</th><th className="th text-right!">Rejects</th><th className="th pr-5!">Compliance</th></tr></thead>
        <tbody>{vendors.map((v) => { const [tone, label] = APP[v.appStatus]; return (
          <tr key={v.id} className="hover:bg-sunken"><td className="td pl-5!"><Link href={`/vendors?id=${v.id}`} className="block font-medium hover:underline">{v.name}</Link><span className="block text-[13px] text-muted">{v.area}, {v.phone}</span><span className="mt-1 block"><Pill tone={tone}>{label}</Pill></span></td>
            <td className="td">{v.capabilities.map(stageName).join(", ")}</td><td className="td text-right">{num(holding(v.id))}<span className="block text-[13px] text-muted">{plural(load.get(`vendor:${v.id}`) ?? 0, "order")}</span></td><td className="td text-right">{num(v.capacityPerDay)}</td>
            <td className={`td text-right font-medium ${v.rateRatio < 0.75 ? "text-danger-ink" : v.rateRatio < 0.9 ? "text-warn-ink" : ""}`}>{Math.round(v.rateRatio * 100)}%</td><td className="td text-right">{v.onTimePct === null ? "–" : `${v.onTimePct}%`}</td><td className="td text-right">{v.rejectPct === null ? "–" : `${v.rejectPct}%`}</td>
            <td className="td pr-5!">{v.attestations.length ? <ul className="space-y-1">{v.attestations.map((a) => { const d = diffDays(TODAY, a.validUntil); return <li key={a.kind} className="flex items-center gap-1.5 text-[13px] whitespace-nowrap">{d < 30 ? <ShieldAlert size={14} className={d < 0 ? "text-danger" : "text-warn"} aria-hidden /> : <ShieldCheck size={14} className="text-ok" aria-hidden />}{a.kind}, {d < 0 ? "expired" : "until"} {fmtDate(a.validUntil)}</li>; })}</ul> : <span className="text-[13px] text-muted">None on file</span>}</td></tr>); })}</tbody>
      </table></div></Panel>}
      {add && <AddVendor onClose={() => setAdd(false)} />}
    </>
  );
}

/** One vendor: the work they hold, how they perform, their papers and the terms agreed. */
function VendorDetail({ v, onBack }: { v: Vendor; onBack: () => void }) {
  const { orders, dispatch } = useApp();
  const [tab, setTab] = useState<"work" | "performance" | "papers" | "terms">("work");
  const lots = heldLots(orders, v.id);
  const left = lots.reduce((t, x) => t + x.left, 0);
  const speed = Math.round(v.rateRatio * 100);
  const [tone, label] = APP[v.appStatus];
  const rate = v.capacityPerDay * v.rateRatio;
  const patch = (p: Partial<Omit<Vendor, "id">>) => dispatch({ type: "updateVendor", vendorId: v.id, patch: p });
  const [kind, setKind] = useState(PAPERS[0]);
  const [until, setUntil] = useState("");
  const [f, setF] = useState({ name: v.name, area: v.area, phone: v.phone, capacity: String(v.capacityPerDay), contactPerson: v.contactPerson ?? "", paymentTerms: v.paymentTerms ?? "", notes: v.notes ?? "" });
  const [saved, setSaved] = useState(false);
  const cap = Number(f.capacity);
  const bad = !f.name.trim() || !Number.isInteger(cap) || cap < 1;
  const set = (k: keyof typeof f, x: string) => { setF({ ...f, [k]: x }); setSaved(false); };
  const advice = speed < 75 ? "Slower than planned. Give them less work, or find out what is holding them up." : speed < 90 ? "A little slower than planned. Keep an eye on their next lots." : "Working at or above the planned rate.";
  return (
    <>
      <PageHeader title={v.name} sub={`${v.area} · ${v.capabilities.map(stageName).join(", ")}`}>
        <button type="button" onClick={onBack} className={btn("secondary")}><ArrowLeft size={16} aria-hidden />All vendors</button>
      </PageHeader>
      <section className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-card bg-surface p-5">
        <Avatar name={v.name} size={64} />
        <div className="min-w-0 flex-1 basis-56"><p className="flex flex-wrap items-center gap-2"><Pill tone={tone}>{label}</Pill>{needsAttention(v) && <Pill tone="warn">Needs attention</Pill>}</p><p className="mt-1.5 text-[13px] text-muted">{v.contactPerson ? `${v.contactPerson} · ` : ""}{v.phone}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={!!v.favourite} aria-label="Favourite" title="Favourite" onClick={() => patch({ favourite: !v.favourite })} className={iconBtn}><Star size={16} fill={v.favourite ? "currentColor" : "none"} /></button>
          {callable(v) && <a href={`tel:${v.phone.replace(/[^+\d]/g, "")}`} className={btn("secondary")}><Phone size={16} aria-hidden />Call</a>}
          {callable(v) && <a href={`https://wa.me/${phoneDigits(v.phone)}?text=${encodeURIComponent(`Hello ${v.contactPerson ?? v.name}, `)}`} target="_blank" rel="noreferrer" className={btn("secondary")}><MessageCircle size={16} aria-hidden />WhatsApp</a>}
          {v.appStatus === "offline" && <Button variant="primary" onClick={() => patch({ appStatus: "invited" })}>Invite to the app</Button>}
        </div>
      </section>
      <div className="tile-row mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {([["Speed", `${speed}%`, "of the planned rate"], ["On time", v.onTimePct === null ? "New" : `${v.onTimePct}%`, "lots finished by the date"], ["Rejects", v.rejectPct === null ? "New" : `${v.rejectPct}%`, "pieces sent back"], ["Capacity", `${num(v.capacityPerDay)} a day`, `about ${num(Math.round(rate))} at their speed`]] as const).map(([k, x, n]) => <div key={k} className="rounded-card bg-surface p-4"><p className="text-[12px] text-muted">{k}</p><p className="figure mt-1 text-[24px] leading-tight font-semibold">{x}</p><p className="mt-0.5 text-[12px] text-muted">{n}</p></div>)}
      </div>
      <Tabs label="Vendor sections" value={tab} onChange={setTab} items={[["work", `Work now · ${lots.length}`], ["performance", "Performance"], ["papers", `Papers · ${v.attestations.length}`], ["terms", "Terms and notes"]]} />
      <div className="mt-4">
        {tab === "work" && <Panel title="Work they hold" sub={left ? `${plural(left, "piece")} waiting, about ${plural(Math.max(1, Math.ceil(left / rate)), "working day")} to clear` : "Nothing is waiting with this vendor"} flush>{lots.length ? <ul>{lots.map(({ o, l, s, left: n }) => <li key={`${o.id}${l.lotNo}`} className="border-t border-line first:border-t-0"><Link href={`/orders/${o.id}`} className="grid items-center gap-x-4 gap-y-1 px-5 py-3.5 hover:bg-sunken sm:grid-cols-[minmax(0,1fr)_auto_auto]"><span className="min-w-0"><span className="block font-medium">{o.code} · lot {l.lotNo}</span><span className="block truncate text-[13px] text-muted">{stageName(s.code)} · {o.description}</span></span><span className="figure text-[15px]">{num(n)} pieces</span><span className="text-[13px] text-muted">Ships {fmtDate(o.promisedShipDate ?? o.requestedShipDate)}</span></Link></li>)}</ul> : <Empty title="Free now">Assign a lot to this vendor from the order page.</Empty>}</Panel>}
        {tab === "performance" && <Panel title="How they perform" sub="Compared with the planned rate, from their finished lots">
          <div className="grid gap-5 sm:grid-cols-3">{([["Speed", Math.min(100, speed), `${speed}% of plan`], ["On time", v.onTimePct ?? 0, v.onTimePct === null ? "No finished lots yet" : `${v.onTimePct}% of lots`], ["Quality", v.rejectPct === null ? 0 : Math.max(0, Math.round(100 - v.rejectPct * 10)), v.rejectPct === null ? "No finished lots yet" : `${v.rejectPct}% rejected`]] as const).map(([k, val, n]) => <div key={k}><p className="mb-1.5 flex justify-between text-[13px]"><span className="font-medium">{k}</span><span className="text-muted">{n}</span></p><Meter value={val} label={`${v.name}: ${k}`} /></div>)}</div>
          <p className="mt-5 rounded-[16px] bg-sunken px-4 py-3 text-[14px]">{advice}</p>
        </Panel>}
        {tab === "papers" && <Panel title="Compliance papers" sub="Child labour, fire safety and other papers you keep on file" flush>
          {v.attestations.length ? <ul>{v.attestations.map((a) => { const d = diffDays(TODAY, a.validUntil); return <li key={a.kind} className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3.5 first:border-t-0"><span className="grid h-10 w-10 place-items-center rounded-full bg-sunken">{d < 30 ? <ShieldAlert size={18} className={d < 0 ? "text-danger" : "text-warn"} aria-hidden /> : <ShieldCheck size={18} className="text-ok" aria-hidden />}</span><span className="min-w-0 flex-1"><span className="block font-medium">{a.kind}</span><span className="block text-[13px] text-muted">{d < 0 ? `Expired ${fmtDate(a.validUntil)}` : `Valid until ${fmtDate(a.validUntil)}`}</span></span><Pill tone={d < 0 ? "danger" : d < 30 ? "warn" : "ok"}>{d < 0 ? "Expired" : d < 30 ? `${plural(d, "day")} left` : "Valid"}</Pill><button type="button" aria-label={`Remove ${a.kind}`} title="Remove" onClick={() => patch({ attestations: v.attestations.filter((x) => x.kind !== a.kind) })} className={iconBtn}><Trash2 size={15} /></button></li>; })}</ul> : <Empty title="No papers on file">Add the first one below.</Empty>}
          <form className="flex flex-wrap items-end gap-3 border-t border-line p-5" onSubmit={(e) => { e.preventDefault(); if (!until) return; patch({ attestations: [...v.attestations.filter((a) => a.kind !== kind), { kind, validUntil: until }] }); setUntil(""); }}>
            <Field label="Paper">{(p) => <select {...p} value={kind} onChange={(e) => setKind(e.target.value)}>{PAPERS.map((x) => <option key={x}>{x}</option>)}</select>}</Field>
            <Field label="Valid until">{(p) => <input {...p} type="date" value={until} onChange={(e) => setUntil(e.target.value)} />}</Field>
            <Button type="submit" variant="primary" disabled={!until}>Add or renew</Button>
          </form>
        </Panel>}
        {tab === "terms" && <Panel title="Terms and notes" sub="Only you see this. Never shared with buyers." action={saved ? <span role="status" className="text-[13px] text-muted">Saved</span> : undefined}>
          <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (bad) return; patch({ name: f.name.trim(), area: f.area.trim(), phone: f.phone.trim(), capacityPerDay: cap, contactPerson: f.contactPerson.trim() || undefined, paymentTerms: f.paymentTerms.trim() || undefined, notes: f.notes.trim() || undefined }); setSaved(true); }}>
            <Field label="Name" error={!f.name.trim() ? "Enter the vendor’s name." : undefined}>{(p) => <input {...p} value={f.name} onChange={(e) => set("name", e.target.value)} />}</Field>
            <Field label="Contact person">{(p) => <input {...p} value={f.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} />}</Field>
            <Field label="Area">{(p) => <input {...p} value={f.area} onChange={(e) => set("area", e.target.value)} />}</Field>
            <Field label="Phone">{(p) => <input {...p} type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} />}</Field>
            <Field label="Pieces per day" error={!Number.isInteger(cap) || cap < 1 ? "Enter pieces per day, 1 or more." : undefined}>{(p) => <input {...p} inputMode="numeric" value={f.capacity} onChange={(e) => set("capacity", e.target.value)} />}</Field>
            <Field label="Payment terms" hint="For example, paid weekly, or 50% in advance.">{(p) => <input {...p} value={f.paymentTerms} onChange={(e) => set("paymentTerms", e.target.value)} />}</Field>
            <div className="sm:col-span-2"><Field label="Notes">{(p) => <textarea {...p} rows={4} value={f.notes} onChange={(e) => set("notes", e.target.value)} />}</Field></div>
            <div className="sm:col-span-2"><Button type="submit" variant="primary" disabled={bad}>Save changes</Button></div>
          </form>
        </Panel>}
      </div>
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
