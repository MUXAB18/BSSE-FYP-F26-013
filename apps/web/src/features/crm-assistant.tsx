"use client";

import { Bot, Check, Mail, MessageCircle, Play, Plus, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Button, Empty, Field, PageHeader, Panel, Pill, Tabs, Tile } from "@/components/ui";
import { templateById, templates, TODAY } from "@/lib/demo/catalog";
import { customerHealth, draftErrors, draftText, planAutomation, readLeadText, leadDraftGaps, RULES, suggestions, type LeadDraft, type Suggestion } from "@/lib/domain/crm-ai";
import { addDays, fmtDateTime, plural } from "@/lib/format";
import { nowIso, useApp } from "@/lib/store";
import type { Currency, Lead } from "@/lib/types";

type Tab = "today" | "rules" | "health" | "paste";
const digits = (p: string) => p.replace(/[^\d+]/g, "");
const href = (s: Suggestion) => (s.on.kind === "lead" ? `/leads?id=${s.on.id}` : `/buyers?id=${s.on.id}`);
const KIND: Record<Suggestion["kind"], string> = {
  reply: "Waiting for you", quote: "Quote", sample: "Samples", nudge: "Gone quiet", convert: "Ready?", payment: "Payment", overdue: "Late step", plan: "No plan", reengage: "Win back",
};

export function CrmAssistant() {
  const app = useApp();
  const { leads, buyers, orders, vendors, crmAuto, dispatch } = app;
  const [tab, setTab] = useState<Tab>("today");
  const all = useMemo(() => suggestions({ leads, buyers, orders }, TODAY).filter((s) => !crmAuto.dismissed.includes(s.key)), [leads, buyers, orders, crmAuto.dismissed]);
  const pending = useMemo(() => planAutomation({ leads, buyers, orders }, crmAuto.rules, TODAY), [leads, buyers, orders, crmAuto.rules]);
  const health = useMemo(() => buyers.map((b) => ({ b, h: customerHealth(b, { orders }, TODAY) })).sort((x, y) => x.h.score - y.h.score), [buyers, orders]);
  const risky = health.filter((x) => x.h.grade === "At risk").length;
  return (
    <>
      <PageHeader title="CRM assistant" sub="Suggests what to do next, drafts the messages and keeps follow-ups from slipping. You approve everything; nothing is sent from Exora.">
        <Tabs label="Section" value={tab} onChange={setTab} items={[["today", `Today (${all.length})`], ["rules", "Automations"], ["health", "Customer health"], ["paste", "Paste a message"]]} />
      </PageHeader>
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Tile cls="bg-primary text-on-primary" label="Suggestions" value={all.length} note="things worth doing today" />
        <Tile cls="bg-amber text-on-accent" label="Waiting for you" value={all.filter((s) => s.kind === "reply").length} note="people who wrote and have no answer" />
        <Tile cls="bg-sky text-on-accent" label="Steps to add" value={pending.length} note="by the automations that are on" />
        <Tile cls="bg-peach text-on-accent" label="Customers at risk" value={risky} note="by the health score" />
      </div>
      {tab === "today" && (all.length ? <div className="grid items-start gap-4 xl:grid-cols-2">{all.map((s) => <Card key={s.key} s={s} vendorNames={vendors.map((v) => v.name)} />)}</div>
        : <Empty title="Nothing to do right now">Every lead and customer has a next step and no one is waiting for an answer.</Empty>)}
      {tab === "rules" && (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <Panel title="Automations" sub="Each one adds a step to a lead or customer. Switch off what you do not want.">
            <ul className="space-y-2">{RULES.map((r) => (
              <li key={r.id}><label className="flex cursor-pointer items-start gap-3 rounded-field bg-sunken px-3 py-3">
                <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={crmAuto.rules[r.id]} onChange={(e) => dispatch({ type: "crmRule", rule: r.id, on: e.target.checked })} />
                <span><span className="block font-medium">{r.label}</span><span className="block text-[13px] text-muted">{r.text}</span></span>
              </label></li>))}</ul>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button variant="primary" disabled={!pending.length} onClick={() => dispatch({ type: "crmRun" })}><Play size={16} aria-hidden />Run now ({pending.length})</Button>
              <span className="text-[13px] text-muted">Running twice never adds the same step again.</span>
            </div>
            {pending.length > 0 && <ul className="mt-3 space-y-1 text-[13px]">{pending.map((p) => <li key={p.task.id} className="text-muted"><span className="font-medium text-fg">{p.name}:</span> {p.task.text}</li>)}</ul>}
          </Panel>
          <Panel title="What the automations did" sub="Newest first">
            {crmAuto.log.length ? <ol className="space-y-2">{crmAuto.log.map((l) => (
              <li key={l.id} className="rounded-field bg-sunken px-3 py-2.5"><p className="font-medium">{l.text}</p><p className="text-[13px] text-muted">{l.name}, {RULES.find((r) => r.id === l.rule)?.label}, {fmtDateTime(l.at)}</p></li>))}</ol>
              : <p className="text-muted">Nothing has run yet.</p>}
          </Panel>
        </div>
      )}
      {tab === "health" && (
        <Panel title="Customer health" sub="A score out of 100. The parts shown always add up to it.">
          <ul className="divide-y divide-line">{health.map(({ b, h }) => (
            <li key={b.id} className="py-3"><details>
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3">
                <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${h.grade === "Healthy" ? "bg-lime text-on-accent" : h.grade === "Watch" ? "bg-amber text-on-accent" : "bg-danger-soft text-danger-ink"}`}>{h.score}</span>
                <Link href={`/buyers?id=${b.id}`} className="inline-flex min-h-6 min-w-0 flex-1 items-center font-medium hover:underline">{b.name}</Link>
                <Pill tone={h.grade === "Healthy" ? "ok" : h.grade === "Watch" ? "warn" : "danger"}>{h.grade}</Pill>
              </summary>
              <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">{h.reasons.map((r) => <li key={r.text} className="flex justify-between gap-3 rounded-field bg-sunken px-3 py-2 text-[13px]"><span>{r.text}</span><span className="font-medium">{r.points} / {r.max}</span></li>)}</ul>
            </details></li>))}</ul>
        </Panel>
      )}
      {tab === "paste" && <Paste />}
    </>
  );
}

function Card({ s, vendorNames }: { s: Suggestion; vendorNames: string[] }) {
  const { leads, buyers, dispatch } = useApp();
  const c = (s.on.kind === "lead" ? leads.find((l) => l.id === s.on.id)?.crm : buyers.find((b) => b.id === s.on.id)?.crm)?.contacts[0];
  const errors = s.draft ? draftErrors(s.draft, vendorNames) : [];
  const text = s.draft && !errors.length ? draftText(s.draft) : "";
  const done = () => dispatch({ type: "crmDismiss", key: s.key });
  const send = () => {
    if (!s.draft || !c) return;
    const url = s.draft.channel === "WhatsApp" && c.phone ? `https://wa.me/${digits(c.phone).slice(1)}?text=${encodeURIComponent(text)}` : `mailto:${c.email}?subject=${encodeURIComponent(s.title)}&body=${encodeURIComponent(text)}`;
    window.open(url, "_blank", "noopener,noreferrer");
    dispatch({ type: "addMessage", on: s.on, message: { id: crypto.randomUUID(), at: nowIso(), from: "us", channel: s.draft.channel === "WhatsApp" && c.phone ? "WhatsApp" : "Email", text } });
    done();
  };
  const reachable = s.draft?.channel === "WhatsApp" ? Boolean(c?.phone || c?.email) : Boolean(c?.email || c?.phone);
  return (
    <article className="rounded-card bg-surface p-5">
      <div className="mb-1 flex flex-wrap items-center gap-2"><Pill tone="info" icon={Sparkles}>{KIND[s.kind]}</Pill><Link href={href(s)} className="text-[13px] text-muted hover:underline">{s.name}</Link></div>
      <h2 className="text-[17px] font-semibold tracking-tight">{s.title}</h2>
      <p className="text-[13px] text-muted">{s.why}</p>
      {s.draft && (errors.length ? <p className="mt-3 rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">This draft was held back: {errors[0]}</p>
        : <blockquote className="mt-3 rounded-field bg-sunken px-3.5 py-3 text-[14px] whitespace-pre-wrap" aria-label={`Draft ${s.draft.channel} message`}>{text}</blockquote>)}
      <div className="mt-4 flex flex-wrap gap-2">
        {s.draft && !errors.length && <Button variant="primary" disabled={!reachable} onClick={send}>{s.draft.channel === "WhatsApp" ? <MessageCircle size={16} aria-hidden /> : <Mail size={16} aria-hidden />}Open in {s.draft.channel} and log</Button>}
        <Button onClick={() => { dispatch({ type: "addTask", on: s.on, task: { id: `ai-${s.key}-${TODAY}`, text: s.task.text, due: s.task.due, done: false } }); done(); }}><Plus size={16} aria-hidden />Add as step</Button>
        <Button variant="ghost" onClick={done}><X size={16} aria-hidden />Not now</Button>
      </div>
    </article>
  );
}

function Paste() {
  const { dispatch, members } = useApp();
  const [text, setText] = useState("");
  const [d, setD] = useState<LeadDraft | null>(null);
  const [source, setSource] = useState<Lead["source"]>("Website");
  const [currency, setCurrency] = useState<Currency>("USD");
  const [added, setAdded] = useState<string | null>(null);
  const gaps = d ? leadDraftGaps(d) : [];
  const set = <K extends keyof LeadDraft>(k: K, v: LeadDraft[K]) => d && setD({ ...d, [k]: v });
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Panel title="Paste a message" sub="From WhatsApp, email or a trade-fair note. Exora reads it and fills in a lead for you to check.">
        <textarea aria-label="Message to read" rows={9} className="field field-soft w-full" placeholder={"Hi, I'm Mia Harrington from Southern Cross Kits in Australia. Do you make sublimated rugby kits in runs of 1,500 pieces? mia@sckits.example"} value={text} onChange={(e) => { setText(e.target.value); setAdded(null); }} />
        <div className="mt-3"><Button variant="primary" disabled={!text.trim()} onClick={() => { const r = readLeadText(text); setD(templates.some((t) => t.id === r.templateId) ? r : { ...r, templateId: templates[0].id }); }}><Bot size={16} aria-hidden />Read message</Button></div>
      </Panel>
      <Panel title="Check the lead" sub={d ? "Fix anything that is wrong, then add it." : "Nothing read yet."}>
        {added ? <p className="flex items-center gap-2"><Check size={18} aria-hidden />Lead added. <Link className="underline" href={`/leads?id=${added}`}>Open it</Link></p>
          : d ? (
            <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => {
              e.preventDefault();
              if (gaps.length) return;
              const id = crypto.randomUUID();
              dispatch({ type: "addLead", lead: { id, company: d.company.trim(), city: "City not set", country: d.country.trim() || "Country not set", source, stage: "new", templateId: d.templateId, quantity: d.quantity!, valueMinor: 0, currency, owner: members[0].name, createdAt: TODAY, buyerId: null,
                crm: { contacts: [{ id: crypto.randomUUID(), name: d.contact.trim() || d.company.trim(), title: "", email: d.email.trim(), phone: d.phone.trim() }], tasks: [{ id: crypto.randomUUID(), text: "Make first contact", due: addDays(TODAY, 1), done: false }], messages: [{ id: crypto.randomUUID(), at: nowIso(), from: "them", channel: d.email ? "Email" : "WhatsApp", text: text.trim() }] } } });
              setAdded(id); setD(null); setText("");
            }}>
              <Field label="Company">{(p) => <input {...p} value={d.company} onChange={(e) => set("company", e.target.value)} />}</Field>
              <Field label="Contact person">{(p) => <input {...p} value={d.contact} onChange={(e) => set("contact", e.target.value)} />}</Field>
              <Field label="Email">{(p) => <input {...p} type="email" value={d.email} onChange={(e) => set("email", e.target.value)} />}</Field>
              <Field label="Phone">{(p) => <input {...p} type="tel" value={d.phone} onChange={(e) => set("phone", e.target.value)} />}</Field>
              <Field label="Country">{(p) => <input {...p} value={d.country} onChange={(e) => set("country", e.target.value)} />}</Field>
              <Field label="Pieces">{(p) => <input {...p} inputMode="numeric" value={d.quantity ?? ""} onChange={(e) => set("quantity", Number(e.target.value.replace(/\D/g, "")) || null)} />}</Field>
              <Field label="Product">{(p) => <select {...p} value={d.templateId} onChange={(e) => set("templateId", e.target.value)}>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field>
              <Field label="Source">{(p) => <select {...p} value={source} onChange={(e) => setSource(e.target.value as Lead["source"])}>{(["Website", "Trade fair", "Referral", "LinkedIn", "Marketplace"] as const).map((x) => <option key={x}>{x}</option>)}</select>}</Field>
              <Field label="Currency">{(p) => <select {...p} value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>{(["USD", "EUR", "GBP"] as const).map((x) => <option key={x}>{x}</option>)}</select>}</Field>
              <div className="sm:col-span-2">
                {gaps.length > 0 && <p className="mb-2 text-[13px] text-danger-ink">Still missing: {gaps.join(", ")}.</p>}
                <Button type="submit" variant="primary" disabled={gaps.length > 0}>Add lead ({templateById(d.templateId).name})</Button>
              </div>
            </form>) : <p className="text-muted">{plural(0, "field")} read.</p>}
      </Panel>
    </div>
  );
}
