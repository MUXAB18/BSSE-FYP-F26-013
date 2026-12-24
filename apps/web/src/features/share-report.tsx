"use client";

import { Check, Copy, Mail, MessageCircle, Printer, RotateCcw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Avatar, btn, Button, Panel } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { buildCustomerReport } from "@/lib/domain/customer-report";
import { useApp } from "@/lib/store";
import type { Order } from "@/lib/types";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Opens the browser's print dialog for the message alone. "Save as PDF" is in that dialog. */
export function printReport(subject: string, body: string) {
  const f = document.createElement("iframe");
  f.setAttribute("aria-hidden", "true");
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(f);
  const d = f.contentDocument!;
  d.open();
  d.write(`<!doctype html><title>${esc(subject)}</title><style>body{font:14px/1.6 system-ui,sans-serif;color:#111;margin:48px auto;max-width:640px}h1{font-size:18px;margin:0 0 24px}pre{font:inherit;white-space:pre-wrap;margin:0}</style><h1>${esc(subject)}</h1><pre>${esc(body)}</pre>`);
  d.close();
  f.contentWindow!.focus();
  f.contentWindow!.print();
  setTimeout(() => f.remove(), 1500);
}

/** A ready-made update for one customer. It opens the person's own email or WhatsApp with the text filled in; nothing leaves Exora. */
export function ShareReport({ buyerId, orders }: { buyerId: string; orders: Order[] }) {
  const { buyers } = useApp();
  const buyer = buyers.find((b) => b.id === buyerId);
  const c = buyer?.crm.contacts[0];
  const built = buyer ? buildCustomerReport({ company: buyer.name, contact: c?.name, from: "Musab Industries", today: TODAY, orders }) : null;
  const [subject, setSubject] = useState(built?.subject ?? "");
  const [body, setBody] = useState(built?.body ?? "");
  const [copied, setCopied] = useState(false);
  if (!buyer || !built) return null;
  const email = c?.email || buyer.contactEmail;
  const wa = (c?.phone ?? "").replace(/\D/g, "");
  const edited = subject !== built.subject || body !== built.body;
  const copy = async () => { try { await navigator.clipboard.writeText(`${subject}\n\n${body}`); setCopied(true); setTimeout(() => setCopied(false), 2200); } catch { /* the text stays in the box to copy by hand */ } };
  const row = "flex min-h-11 w-full items-center justify-center gap-2";
  return (
    <Panel title="Ready to send" sub={`An update for ${buyer.name} with only what they may see. Nothing is sent from Exora: your own email or WhatsApp opens with the message filled in.`}
      action={edited ? <button type="button" onClick={() => { setSubject(built.subject); setBody(built.body); }} className="inline-flex min-h-6 items-center gap-1.5 text-[13px] font-medium text-muted hover:text-fg"><RotateCcw size={13} aria-hidden />Refresh from orders</button> : undefined}>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0 space-y-3">
          <label className="block"><span className="mb-1 block text-[12px] font-medium text-muted">Subject</span><input className="field" value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
          <label className="block"><span className="mb-1 block text-[12px] font-medium text-muted">Message, you can edit it</span><textarea className="field min-h-[300px] leading-relaxed" rows={14} value={body} onChange={(e) => setBody(e.target.value)} /></label>
        </div>
        <div className="space-y-3">
          <div className="flex items-center gap-3 rounded-[18px] bg-sunken p-3"><Avatar name={c?.name ?? buyer.name} size={40} /><div className="min-w-0 text-[13px]"><p className="truncate font-semibold">{c?.name ?? buyer.name}</p><p className="truncate text-muted">{email || "No email"}</p><p className="truncate text-muted">{c?.phone || "No phone"}</p></div></div>
          {email ? <a href={`mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} className={`${btn("primary")} ${row}`}><Mail size={17} aria-hidden />Send by email</a> : <Button disabled className={row}><Mail size={17} aria-hidden />No email on file</Button>}
          {wa ? <a href={`https://wa.me/${wa}?text=${encodeURIComponent(`${subject}\n\n${body}`)}`} target="_blank" rel="noreferrer" className={`${btn("secondary")} ${row}`}><MessageCircle size={17} aria-hidden />Send by WhatsApp</a> : <Button disabled className={row}><MessageCircle size={17} aria-hidden />No phone on file</Button>}
          <Button onClick={copy} className={row}>{copied ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />}{copied ? "Copied" : "Copy text"}</Button>
          <Button onClick={() => printReport(subject, body)} className={row}><Printer size={17} aria-hidden />Print or save as PDF</Button>
          <p role="status" className="sr-only">{copied ? "Copied to clipboard" : ""}</p>
          <p className="flex gap-2 rounded-[16px] bg-sunken px-3 py-2.5 text-[12px] text-muted"><ShieldCheck size={15} aria-hidden className="mt-0.5 shrink-0" />Status, progress, ship dates and payments only. Vendor names, workers and internal notes are never included.</p>
        </div>
      </div>
    </Panel>
  );
}
