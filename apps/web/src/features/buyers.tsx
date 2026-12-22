"use client";

import { ArrowLeft, AtSign, Briefcase, ChevronUp, Download, MapPin, Pencil, Phone, Plus, Star, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Avatar, btn, Button, Empty, Field, iconBtn, Meter, Modal, PageHeader, Panel, PayPill, PhotoPicker, Pill, RiskPill, StatusPill } from "@/components/ui";
import { downloadCsv } from "@/lib/csv";
import { TODAY } from "@/lib/demo/catalog";
import { isActive, producedPct } from "@/lib/domain/orders";
import { invoiceCode, daysToPay, issuedOn } from "@/lib/domain/invoices";
import { milestoneStatus, orderTotal, outstanding, PAYMENT_TERMS } from "@/lib/domain/payments";
import { fmtDate, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Buyer, Currency, Disclosure, Incoterm, Order, ReportMode } from "@/lib/types";
import { contactError, ContactsPanel, MessagesPanel, QuickActions, TasksPanel } from "./crm-panels";

const MODE: Record<ReportMode, [string, string]> = { approve_first: ["Approve first", "You check each report before it goes out."], auto_send: ["Send automatically", "Reports go out as soon as a stage is finished."], digest_only: ["Digest only", "No report per stage, only a regular summary."] };
const SHARE: Record<Disclosure, [string, string]> = { private: ["Hide vendors", "The customer does not see that work is outsourced."], pseudonymous: ["Show an alias", "The customer sees a name like “Stitching Unit B”."], disclosed: ["Show real names", "The customer sees the vendor’s real name."] };
const INCOTERMS: Incoterm[] = ["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"];
const PORTAL = { active: ["ok", "Uses the portal"], invited: ["info", "Invited to the portal"], none: ["muted", "Not on the portal"] } as const;

/** One total per currency; currencies are never added together. */
function totals(orders: Order[], pick: (o: Order) => number) {
  const t = new Map<Currency, number>();
  for (const o of orders) { const v = pick(o); if (v) t.set(o.currency, (t.get(o.currency) ?? 0) + v); }
  return [...t].map(([c, v]) => money(v, c)).join(" + ");
}

export function Buyers() {
  const { buyers, orders } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const picked = buyers.find((b) => b.id === params.get("id"));
  const show = picked ?? buyers[0];
  const [q, setQ] = useState("");
  const add = params.has("new");
  const [shut, setShut] = useState<string[]>([]);
  const rows = buyers.filter((b) => `${b.name} ${b.country} ${b.city} ${b.crm.contacts.map((c) => c.name).join(" ")}`.toLowerCase().includes(q.trim().toLowerCase()));
  const groups: [string, Buyer[]][] = [["Favourites", rows.filter((b) => b.favourite)], ["All customers", rows.filter((b) => !b.favourite)]];
  const exportCsv = () => downloadCsv("exora-customers.csv", [["Company", "Country", "City", "Address", "Website", "Customer since", "Contact", "Job title", "Email", "Phone", "Orders"],
    ...buyers.flatMap((b) => (b.crm.contacts.length ? b.crm.contacts : [{ name: "", title: "", email: b.contactEmail, phone: "" }]).map((c) => [b.name, b.country, b.city, b.address, b.website, b.since, c.name, c.title, c.email, c.phone, orders.filter((o) => o.buyerId === b.id).length]))]);
  return (
    <>
      <PageHeader title="Customers" sub={`${plural(buyers.length, "customer")} in ${plural(new Set(buyers.map((b) => b.country)).size, "country", "countries")}`}>
        <Button onClick={exportCsv}><Download size={16} aria-hidden />Export CSV</Button><Link href="/buyers?new=1" scroll={false} className={btn("primary")}><Plus size={17} aria-hidden />Add customer</Link>
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        <Panel flush className={`lg:sticky lg:top-22 ${picked ? "max-lg:hidden" : ""}`}>
          <div className="p-3 pb-1"><input aria-label="Filter customers" placeholder="Filter customers" className="field field-soft" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {groups.filter(([, g]) => g.length).map(([name, g]) => { const open = !shut.includes(name); return <section key={name} className="px-2 pb-2">
            <h2><button type="button" aria-expanded={open} onClick={() => setShut(open ? [...shut, name] : shut.filter((x) => x !== name))} className="flex w-full items-center gap-3 rounded-[18px] p-2 text-left font-semibold hover:bg-sunken"><span className="grid h-10 w-10 place-items-center rounded-[13px] bg-sunken text-[13px]">{g.length}</span>{name}<ChevronUp size={17} aria-hidden className={`mr-2 ml-auto transition-transform ${open ? "" : "rotate-180"}`} /></button></h2>
            {open && <ul className="space-y-0.5">{g.map((b) => { const on = show?.id === b.id; return (
              <li key={b.id}><Link href={`/buyers?id=${b.id}`} scroll={false} aria-current={on ? "true" : undefined} className={`flex items-center gap-3 rounded-[18px] p-2 transition-colors ${on ? "lg:bg-accent-soft" : "hover:bg-sunken"}`}><Avatar name={b.name} photo={b.photo} size={40} /><span className="min-w-0"><span className="block truncate font-semibold">{b.name}</span><span className="block truncate text-[13px] text-muted">{b.crm.contacts[0]?.name ?? b.country}</span></span></Link></li>); })}</ul>}</section>; })}
          {!rows.length && <p className="px-5 py-6 text-center text-muted">No customer matches “{q}”</p>}
        </Panel>
        {show && <div className={picked ? "" : "max-lg:hidden"}><Profile key={show.id} b={show} /></div>}
      </div>
      {add && <BuyerModal onClose={() => router.replace("/buyers", { scroll: false })} onSaved={(id) => router.push(`/buyers?id=${id}`)} />}
    </>
  );
}

function Profile({ b }: { b: Buyer }) {
  const { orders, promises, dispatch } = useApp();
  const [tab, setTab] = useState<"overview" | "orders" | "invoices" | "people" | "details" | "settings">("overview");
  const [edit, setEdit] = useState(false);
  const mine = orders.filter((o) => o.buyerId === b.id);
  const live = mine.filter((o) => o.status !== "draft" && o.status !== "cancelled");
  const active = mine.filter(isActive);
  const late = active.filter((o) => promises.get(o.id)?.risk === "late").length, risk = active.filter((o) => promises.get(o.id)?.risk === "at_risk").length;
  const overdue = live.flatMap((o) => o.milestones.filter((m) => milestoneStatus(m, TODAY) === "overdue"));
  const c = b.crm.contacts[0];
  const on = { kind: "buyer", id: b.id } as const;
  const [tone, label] = PORTAL[b.portalStatus];
  const milestones = live.flatMap((o) => o.milestones);
  const last = live.map((o) => issuedOn(o)).filter((d): d is string => !!d).sort().at(-1);
  const payDays = live.flatMap((o) => o.milestones.map((m) => daysToPay(o, m)).filter((d): d is number => d !== null));
  const paid = milestones.filter((m) => milestoneStatus(m, TODAY) === "paid").length;
  const overdueSum = totals(live, (o) => o.milestones.filter((m) => milestoneStatus(m, TODAY) === "overdue").reduce((t, m) => t + outstanding(m), 0));
  const facts = [[Phone, "Phone number", c?.phone || "Not set"], [AtSign, "Email", b.contactEmail || "Not set"], [MapPin, "Location", b.address || `${b.city}, ${b.country}`], [Briefcase, "Contact", c ? `${c.name}${c.title ? `, ${c.title}` : ""}` : "No contact yet"]] as [LucideIcon, string, string][];
  return (
    <div className="grid items-start gap-5 2xl:grid-cols-[minmax(0,1fr)_350px]">
      <div className="min-w-0 space-y-5">
        <Link href="/buyers" className="inline-flex items-center gap-1.5 font-medium lg:hidden"><ArrowLeft size={16} />All customers</Link>
        <section className="rounded-card bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-start gap-x-7 gap-y-6">
            <PhotoPicker name={b.name} photo={b.photo} size={148} onPick={(photo) => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { photo } })} />
            <div className="min-w-0 flex-1 basis-72">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h2 className="text-[28px] leading-tight font-semibold tracking-tight">{b.name}</h2><p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-muted"><Pill tone={tone}>{label}</Pill>Customer since {b.since.slice(0, 4)}{b.website && `, ${b.website}`}</p></div>
                <div className="flex gap-2"><button type="button" aria-pressed={b.favourite} aria-label="Favourite" title="Favourite" onClick={() => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { favourite: !b.favourite } })} className={iconBtn}><Star size={17} fill={b.favourite ? "currentColor" : "none"} /></button><button type="button" aria-label="Edit customer" title="Edit" onClick={() => setEdit(true)} className={iconBtn}><Pencil size={16} /></button></div>
              </div>
              <dl className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-x-6 gap-y-4">{facts.map(([Icon, k, v]) => <div key={k} className="flex items-center gap-3"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] bg-sunken"><Icon size={17} aria-hidden /></span><div className="min-w-0"><dt className="text-[13px] text-muted">{k}</dt><dd className="leading-snug font-semibold [overflow-wrap:anywhere]">{v}</dd></div></div>)}</dl>
              <div className="mt-6 flex flex-wrap items-center gap-2"><QuickActions c={c} /><Link href={`/orders/new?buyer=${b.id}`} className={`${btn("primary")} ml-auto`}><Plus size={17} aria-hidden />New order</Link></div>
            </div>
          </div>
        </section>
        <div>
          <div role="group" aria-label="Customer sections" className="flex gap-1 overflow-x-auto">{([["overview", "Overview"], ["orders", `Orders · ${mine.length}`], ["invoices", `Invoices · ${milestones.length}`], ["people", `People · ${b.crm.contacts.length}`], ["details", "Business details"], ["settings", "Reports and privacy"]] as const).map(([k, text]) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className={`min-h-12 flex-1 rounded-t-[22px] px-3 text-[14px] font-semibold whitespace-nowrap transition-colors ${tab === k ? "bg-surface" : "bg-surface/45 text-muted hover:text-fg"}`}>{text}</button>))}</div>
          <div className="[&>section]:rounded-t-none">
        {tab === "overview" && <Panel>
          <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
            <div><p className="text-muted">Total ordered</p><p className="figure mt-2 text-[34px]">{totals(live, orderTotal) || "Nothing yet"}</p></div>
            <div><p className="text-muted">Still owed</p><p className="figure mt-2 text-[34px]">{totals(live, (o) => o.milestones.reduce((t, m) => t + outstanding(m), 0)) || "Nothing"}</p></div>
          </div>
          <div className="mt-7 grid gap-x-6 gap-y-7 sm:grid-cols-3">
            <Block label="Active orders" n={active.length} of={mine.length} cls="bg-amber" note={`of ${plural(mine.length, "order")}`} />
            <Block label="Late or at risk" n={late + risk} of={active.length} cls="bg-coral" note={late + risk ? `${late} late, ${risk} at risk` : "all on time"} />
            <Block label="Payments received" n={paid} of={milestones.length} cls="bg-lime" note={overdue.length ? `${overdueSum} overdue` : `of ${milestones.length}, none overdue`} />
          </div>
          <dl className="mt-7 grid grid-cols-2 gap-3 border-t border-line pt-5 lg:grid-cols-4">{([["Average order", live.length ? totals(live, (o) => Math.round(orderTotal(o) / live.length)) : "None yet"], ["Last order", last ? fmtDate(last) : "None yet"], ["Pays in about", payDays.length ? `${Math.round(payDays.reduce((t, d) => t + d, 0) / payDays.length)} days` : "No payments yet"], ["Payment terms", b.paymentTerms ?? "Not set"]] as const).map(([k, v]) => <div key={k} className="rounded-[18px] bg-sunken px-4 py-3"><dt className="text-[12px] text-muted">{k}</dt><dd className="figure mt-0.5 text-[17px] font-semibold">{v}</dd></div>)}</dl>
          {(b.notes || b.tags?.length) && <div className="mt-5 rounded-[18px] bg-sunken p-4">{!!b.tags?.length && <p className="mb-2 flex flex-wrap gap-1.5">{b.tags.map((t) => <Pill key={t} tone="muted">{t}</Pill>)}</p>}{b.notes && <p className="text-[14px] leading-relaxed">{b.notes}</p>}</div>}</Panel>}
        {tab === "invoices" && <Panel flush>{milestones.length ? <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-[14px]"><thead className="text-[12px] text-muted"><tr><th className="px-5 py-3 font-medium">Invoice</th><th className="px-3 py-3 font-medium">Order</th><th className="px-3 py-3 font-medium">Due</th><th className="px-3 py-3 text-right font-medium">Amount</th><th className="px-3 py-3 text-right font-medium">Still owed</th><th className="px-5 py-3 font-medium">Status</th></tr></thead><tbody>{live.flatMap((o) => o.milestones.map((m) => <tr key={m.id} className="border-t border-line hover:bg-sunken"><td className="px-5 py-3"><Link href={`/payments/${m.id}`} className="font-semibold hover:underline">{invoiceCode(o, m)}</Link><span className="block text-[12px] text-muted">{m.label}</span></td><td className="px-3 py-3"><Link href={`/orders/${o.id}`} className="hover:underline">{o.code}</Link></td><td className="px-3 py-3">{m.dueDate ? fmtDate(m.dueDate) : "Not set"}</td><td className="figure px-3 py-3 text-right">{money(m.amountMinor, o.currency)}</td><td className="figure px-3 py-3 text-right">{money(outstanding(m), o.currency)}</td><td className="px-5 py-3"><PayPill status={milestoneStatus(m, TODAY)} /></td></tr>))}</tbody></table></div> : <Empty title="No invoices yet">Invoices appear here once this customer has a confirmed order.</Empty>}</Panel>}
        {tab === "details" && <Details b={b} />}
        {tab === "people" && <ContactsPanel on={on} crm={b.crm} />}
        {tab === "orders" && <Panel flush>{mine.length ? <ul className="[&>li:first-child]:border-t-0">{mine.map((o) => { const p = promises.get(o.id); const pay = o.milestones.map((m) => milestoneStatus(m, TODAY)); return <li key={o.id} className="border-t border-line"><Link href={`/orders/${o.id}`} className="grid items-center gap-x-5 gap-y-2 px-5 py-4 hover:bg-sunken sm:grid-cols-[minmax(0,1fr)_120px_auto]"><span><span className="block font-medium">{o.code}</span><span className="block text-[13px] text-muted">{o.description}, {num(o.quantity)}</span></span><span><Meter value={producedPct(o)} label={`${o.code} produced`} /><span className="text-[13px] text-muted">{producedPct(o)}% produced</span></span><span className="flex flex-wrap gap-1.5 sm:w-52 sm:justify-end"><StatusPill status={o.status} />{p && p.risk !== "on_track" && <RiskPill risk={p.risk} />}{pay.includes("overdue") && o.status !== "draft" && <PayPill status="overdue" />}</span></Link></li>; })}</ul> : <Empty title="No orders yet">Start the first one with New order.</Empty>}</Panel>}
        {tab === "settings" && <Panel title="Reports and privacy"><div className="grid gap-5 sm:grid-cols-2">
          <Field label="Progress reports" hint={MODE[b.reportMode][1]}>{(p) => <select {...p} value={b.reportMode} onChange={(e) => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { reportMode: e.target.value as ReportMode } })}>{Object.entries(MODE).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>}</Field>
          <Field label="Vendor names" hint={SHARE[b.disclosure][1]}>{(p) => <select {...p} value={b.disclosure} onChange={(e) => dispatch({ type: "updateBuyer", buyerId: b.id, patch: { disclosure: e.target.value as Disclosure } })}>{Object.entries(SHARE).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>}</Field></div></Panel>}
          </div>
        </div>
      </div>
      <div className="grid gap-5 md:max-2xl:grid-cols-2"><TasksPanel on={on} crm={b.crm} /><MessagesPanel on={on} crm={b.crm} name={c?.name ?? b.name} /></div>
      {edit && <BuyerModal buyer={b} onClose={() => setEdit(false)} />}
    </div>
  );
}
/** Business details used on quotes and invoices. Saved when the button is pressed. */
function Details({ b }: { b: Buyer }) {
  const { dispatch } = useApp();
  const [f, setF] = useState({ taxId: b.taxId ?? "", paymentTerms: b.paymentTerms ?? "", incoterm: b.incoterm ?? "", billingEmail: b.billingEmail ?? "", website: b.website, address: b.address, tags: (b.tags ?? []).join(", "), notes: b.notes ?? "" });
  const [saved, setSaved] = useState(false);
  const set = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setSaved(false); };
  const bad = f.billingEmail.trim() !== "" && !/^\S+@\S+\.\S+$/.test(f.billingEmail.trim());
  const text = (k: keyof typeof f, label: string, hint?: string, type = "text") => <Field label={label} hint={hint} error={k === "billingEmail" && bad ? "Enter a full email address, like accounts@company.com." : undefined}>{(p) => <input {...p} type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} />}</Field>;
  return (
    <Panel title="Business details" action={saved ? <span role="status" className="text-[13px] text-muted">Saved</span> : undefined}>
      <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (bad) return; dispatch({ type: "updateBuyer", buyerId: b.id, patch: { taxId: f.taxId.trim() || undefined, paymentTerms: f.paymentTerms || undefined, incoterm: (f.incoterm || undefined) as Incoterm | undefined, billingEmail: f.billingEmail.trim() || undefined, website: f.website.trim(), address: f.address.trim(), tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean), notes: f.notes.trim() || undefined } }); setSaved(true); }}>
        {text("taxId", "Tax or VAT number", "Printed on invoices.")}{text("billingEmail", "Invoice email", "Invoices and reminders go here.", "email")}
        <Field label="Usual payment terms" hint="Used when you start a new order.">{(p) => <select {...p} value={f.paymentTerms} onChange={(e) => set("paymentTerms", e.target.value)}><option value="">Not set</option>{Object.keys(PAYMENT_TERMS).map((t) => <option key={t}>{t}</option>)}</select>}</Field>
        <Field label="Usual delivery term">{(p) => <select {...p} value={f.incoterm} onChange={(e) => set("incoterm", e.target.value)}><option value="">Not set</option>{INCOTERMS.map((t) => <option key={t}>{t}</option>)}</select>}</Field>
        <div className="sm:col-span-2">{text("address", "Address")}</div>{text("website", "Website")}{text("tags", "Tags", "Separate with commas, like Football, Retail chain.")}
        <div className="sm:col-span-2"><Field label="Notes" hint="Only you see these. Never shared with the customer.">{(p) => <textarea {...p} rows={4} value={f.notes} onChange={(e) => set("notes", e.target.value)} />}</Field></div>
        <div className="sm:col-span-2"><Button type="submit" variant="primary">Save details</Button></div>
      </form>
    </Panel>
  );
}
/** A count with a bar that shows its share of the whole. */
function Block({ label, n, of, cls, note }: { label: string; n: number; of: number; cls: string; note: string }) {
  const share = of ? n / of : 0;
  return (
    <div><p className="text-muted">{label}</p><p className="figure mt-2 text-[56px]">{num(n)}</p>
      <div className="mt-3 flex h-9 gap-1" aria-hidden>{share > 0 && <span className={`rounded-[10px] ${cls}`} style={{ flexGrow: share }} />}{share < 1 && <span className="tex-hatch rounded-[10px] opacity-60" style={{ flexGrow: 1 - share }} />}</div>
      <p className="mt-2 text-[13px] text-muted">{note}</p></div>
  );
}

function BuyerModal({ buyer, onClose, onSaved }: { buyer?: Buyer; onClose: () => void; onSaved?: (id: string) => void }) {
  const { dispatch } = useApp();
  const [f, setF] = useState({ company: buyer?.name ?? "", country: buyer?.country ?? "", city: buyer?.city ?? "", address: buyer?.address ?? "", website: buyer?.website ?? "", email: buyer?.contactEmail ?? "", name: "", title: "", phone: "" });
  const [er, setEr] = useState<Record<string, string | undefined>>({});
  const input = (k: keyof typeof f, label: string, type = "text", first = false) => <Field label={label} error={er[k]}>{(p) => <input {...p} type={type} autoFocus={first} value={f[k]} onChange={(e) => { setF({ ...f, [k]: e.target.value }); setEr({ ...er, [k]: undefined }); }} />}</Field>;
  return (
    <Modal wide title={buyer ? "Edit customer" : "Add customer"} onClose={onClose}>
      <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault();
        const x: typeof er = buyer ? (/^\S+@\S+\.\S+$/.test(f.email.trim()) ? {} : { email: "Enter a full email address, like name@company.com." }) : { ...contactError(f) };
        if (!f.company.trim()) x.company = "Enter the company name.";
        if (!f.country.trim()) x.country = "Enter the country.";
        setEr(x); if (Object.values(x).some(Boolean)) return;
        const base = { name: f.company.trim(), country: f.country.trim(), city: f.city.trim(), address: f.address.trim(), website: f.website.trim(), contactEmail: f.email.trim() };
        if (buyer) dispatch({ type: "updateBuyer", buyerId: buyer.id, patch: base });
        else {
          const id = crypto.randomUUID();
          dispatch({ type: "addBuyer", buyer: { ...base, id, since: TODAY, favourite: false, reportMode: "approve_first", disclosure: "private", portalStatus: "none", crm: { contacts: [{ id: crypto.randomUUID(), name: f.name.trim(), title: f.title.trim(), email: f.email.trim(), phone: f.phone.trim() }], tasks: [], messages: [] } } });
          onSaved?.(id);
        }
        onClose();
      }}>
        <div className="sm:col-span-2">{input("company", "Company", "text", true)}</div>{input("city", "City")}{input("country", "Country")}<div className="sm:col-span-2">{input("address", "Address")}</div>{input("website", "Website")}{input("email", buyer ? "Email for reports" : "Email", "email")}
        {!buyer && <>{input("name", "Contact name")}{input("title", "Job title")}{input("phone", "Phone", "tel")}</>}
        <div className="sm:col-span-2"><Button type="submit" variant="primary">{buyer ? "Save changes" : "Add customer"}</Button></div>
      </form>
    </Modal>
  );
}
