"use client";

import { Check, Mail, MessageCircle, Pencil, Phone, Plus, Send, UserPlus } from "lucide-react";
import { useState } from "react";
import { Avatar, Button, Field, iconBtn, Modal, Panel } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { nowIso, useApp, type CrmRef } from "@/lib/store";
import type { Contact, CrmMessage, CrmRecord } from "@/lib/types";

const digits = (p: string) => p.replace(/[^\d+]/g, "");
/** Opens the person's own phone, mail or WhatsApp app. Nothing is sent from Exora. */
export function QuickActions({ c }: { c?: Contact }) {
  if (!c) return null;
  return (
    <div className="flex gap-2">
      {c.phone && <a href={`tel:${digits(c.phone)}`} className={iconBtn} aria-label={`Call ${c.name}`} title="Call"><Phone size={17} /></a>}
      {c.email && <a href={`mailto:${c.email}`} className={iconBtn} aria-label={`Email ${c.name}`} title="Email"><Mail size={17} /></a>}
      {c.phone && <a href={`https://wa.me/${digits(c.phone).slice(1)}`} target="_blank" rel="noreferrer" className={iconBtn} aria-label={`WhatsApp ${c.name}`} title="WhatsApp"><MessageCircle size={17} /></a>}
    </div>
  );
}

export function TasksPanel({ on, crm, title = "Next steps" }: { on: CrmRef; crm: CrmRecord; title?: string }) {
  const { dispatch } = useApp();
  const [text, setText] = useState("");
  const [due, setDue] = useState(TODAY);
  const tasks = [...crm.tasks].sort((a, b) => Number(a.done) - Number(b.done) || a.due.localeCompare(b.due));
  return (
    <Panel title={title} sub={`${tasks.filter((t) => !t.done).length} open`}>
      {tasks.length > 0 && <ul className="mb-3 space-y-1.5">{tasks.map((t) => {
        const late = !t.done && t.due < TODAY;
        return (
          <li key={t.id}><label className={`flex cursor-pointer items-start gap-3 rounded-field px-3 py-2.5 ${!t.done && t.due <= TODAY ? "bg-accent-soft" : "bg-sunken"}`}>
            <input type="checkbox" checked={t.done} onChange={() => dispatch({ type: "toggleTask", on, taskId: t.id })} className="peer sr-only" />
            <span aria-hidden className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border border-field bg-surface text-transparent peer-checked:border-accent peer-checked:bg-accent peer-checked:text-on-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary"><Check size={14} strokeWidth={3} /></span>
            <span className={`flex-1 ${t.done ? "text-muted line-through" : "font-medium"}`}>{t.text}</span>
            <span className={`shrink-0 text-[13px] ${late ? "font-medium text-danger-ink" : "text-muted"}`}>{late ? `Late, ${fmtDate(t.due)}` : t.due === TODAY ? "Today" : fmtDate(t.due)}</span>
          </label></li>);
      })}</ul>}
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; dispatch({ type: "addTask", on, task: { id: crypto.randomUUID(), text: text.trim(), due: due || TODAY, done: false } }); setText(""); }}>
        <input aria-label="New step" placeholder="Add a step" className="field field-soft min-w-32 flex-1" value={text} onChange={(e) => setText(e.target.value)} />
        <input aria-label="Due date" type="date" min={TODAY} className="field field-soft w-auto!" value={due} onChange={(e) => setDue(e.target.value)} />
        <button type="submit" aria-label="Add step" className={iconBtn}><Plus size={18} /></button>
      </form>
    </Panel>
  );
}

export function MessagesPanel({ on, crm, name }: { on: CrmRef; crm: CrmRecord; name: string }) {
  const { dispatch } = useApp();
  const [text, setText] = useState("");
  const [channel, setChannel] = useState<CrmMessage["channel"]>("WhatsApp");
  return (
    <Panel title="Messages" sub="Log what was said. Nothing is sent from here.">
      {crm.messages.length ? <ol className="mb-3 max-h-80 space-y-3 overflow-y-auto" tabIndex={0} aria-label="Message history">{crm.messages.map((x) => (
        <li key={x.id} className={`flex items-end gap-2 ${x.from === "us" ? "flex-row-reverse" : ""}`}>
          {x.from === "them" && <Avatar name={name} size={28} />}
          <div className={`max-w-[84%] rounded-[18px] px-3.5 py-2.5 ${x.from === "us" ? "rounded-br-md bg-primary text-white dark:text-on-primary" : "rounded-bl-md bg-sunken"}`}><p className="whitespace-pre-wrap">{x.text}</p><p className={`mt-1 text-xs ${x.from === "us" ? "opacity-80" : "text-muted"}`}>{x.channel}, {fmtDateTime(x.at)}</p></div>
        </li>))}</ol> : <p className="mb-3 text-muted">No messages logged yet.</p>}
      <form onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; dispatch({ type: "addMessage", on, message: { id: crypto.randomUUID(), at: nowIso(), from: "us", channel, text: text.trim() } }); setText(""); }}>
        <div className="flex gap-2"><input aria-label="Message to log" placeholder="Log a message or call" className="field field-soft min-w-0 flex-1" value={text} onChange={(e) => setText(e.target.value)} />
          <button type="submit" aria-label="Log message" className="grid h-[42px] w-[42px] shrink-0 place-items-center rounded-full bg-accent text-on-accent"><Send size={17} /></button></div>
        <div role="group" aria-label="Channel" className="mt-2 flex gap-1">{(["WhatsApp", "Email", "Call"] as const).map((c) => <button key={c} type="button" aria-pressed={channel === c} onClick={() => setChannel(c)} className={`rounded-full px-3 py-1 text-[13px] ${channel === c ? "bg-primary text-on-primary" : "bg-sunken text-muted"}`}>{c}</button>)}</div>
      </form>
    </Panel>
  );
}

export function ContactsPanel({ on, crm }: { on: CrmRef; crm: CrmRecord }) {
  const [edit, setEdit] = useState<Contact | "new" | null>(null);
  return (
    <Panel title="People" action={<button type="button" onClick={() => setEdit("new")} aria-label="Add person" title="Add person" className={iconBtn}><UserPlus size={17} /></button>}>
      <ul className="space-y-4">{crm.contacts.map((c) => (
        <li key={c.id} className="flex items-start gap-3"><Avatar name={c.name} size={42} />
          <div className="min-w-0 flex-1"><p className="font-medium">{c.name}</p><p className="text-[13px] text-muted">{c.title || "No job title"}</p><p className="mt-1 text-[13px] break-words">{c.email || "No email"}</p><p className="text-[13px]">{c.phone || "No phone"}</p></div>
          <button type="button" onClick={() => setEdit(c)} aria-label={`Edit ${c.name}`} className="rounded-full p-2 text-muted hover:bg-sunken hover:text-fg"><Pencil size={15} /></button></li>))}
        {!crm.contacts.length && <li className="text-muted">No people added yet.</li>}</ul>
      {edit && <ContactModal on={on} contact={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </Panel>
  );
}

export function contactError(f: { name: string; email: string; phone: string }) {
  if (!f.name.trim()) return { name: "Enter a name." };
  if (f.email.trim() && !/^\S+@\S+\.\S+$/.test(f.email.trim())) return { email: "Enter a full email address, like name@company.com." };
  if (f.phone.trim() && !/^\+[\d\s-]{8,}$/.test(f.phone.trim())) return { phone: "Start with the country code, like +49." };
  if (!f.email.trim() && !f.phone.trim()) return { email: "Add an email address or a phone number." };
  return null;
}
function ContactModal({ on, contact, onClose }: { on: CrmRef; contact: Contact | null; onClose: () => void }) {
  const { dispatch } = useApp();
  const [f, setF] = useState(contact ?? { id: "", name: "", title: "", email: "", phone: "" });
  const [er, setEr] = useState<{ name?: string; email?: string; phone?: string }>({});
  const put = (k: "name" | "title" | "email" | "phone") => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={contact ? "Edit person" : "Add person"} onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); const x = contactError(f); if (x) return setEr(x); dispatch({ type: "saveContact", on, contact: { ...f, id: f.id || crypto.randomUUID(), name: f.name.trim(), email: f.email.trim(), phone: f.phone.trim() } }); onClose(); }}>
        <Field label="Name" error={er.name}>{(p) => <input {...p} autoFocus value={f.name} onChange={put("name")} />}</Field>
        <Field label="Job title">{(p) => <input {...p} value={f.title} onChange={put("title")} />}</Field>
        <Field label="Email" error={er.email}>{(p) => <input {...p} type="email" value={f.email} onChange={put("email")} />}</Field>
        <Field label="Phone" error={er.phone}>{(p) => <input {...p} type="tel" value={f.phone} onChange={put("phone")} />}</Field>
        <Button type="submit" variant="primary">Save person</Button>
      </form>
    </Modal>
  );
}
