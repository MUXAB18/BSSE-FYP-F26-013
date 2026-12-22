"use client";

import { Ban, Check, CircleDollarSign, EllipsisVertical, Eye, Mail, Printer, RotateCcw, Send } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { TODAY } from "@/lib/demo/catalog";
import { invoiceMail, invoiceStatus, type InvoiceStatus } from "@/lib/domain/invoices";
import { outstanding } from "@/lib/domain/payments";
import { fmtDate, money } from "@/lib/format";
import { nowIso, useApp } from "@/lib/store";
import type { Milestone, Order } from "@/lib/types";

const PILL: Record<InvoiceStatus, [dot: string, cls: string, label: string]> = {
  draft: ["bg-muted", "bg-sunken text-muted", "Draft"],
  sent: ["bg-info", "bg-info-soft text-info-ink", "Sent"],
  due_today: ["bg-amber", "bg-warn-soft text-warn-ink", "Due today"],
  overdue: ["bg-danger", "bg-danger-soft text-danger-ink", "Overdue"],
  partially_paid: ["bg-amber", "bg-warn-soft text-warn-ink", "Partly paid"],
  paid: ["bg-ok", "bg-ok-soft text-ok-ink", "Paid"],
};
export function InvoicePill({ m }: { m: Milestone }) {
  const { status, days } = invoiceStatus(m, TODAY);
  const [dot, cls, label] = PILL[status];
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] leading-none font-bold whitespace-nowrap ${cls}`}><span aria-hidden className={`h-1.5 w-1.5 rounded-full ${dot}`} />{label}{status === "overdue" ? ` ${days}d` : ""}</span>;
}

/** What can be done to one invoice. Mail opens in the person's own mail app; Exora sends nothing. */
export function useInvoiceActions() {
  const { buyers, dispatch } = useApp();
  const mailTo = (o: Order, m: Milestone, reminder: boolean) => {
    const b = buyers.find((x) => x.id === o.buyerId);
    return invoiceMail(o, m, b?.crm.contacts[0]?.email || b?.contactEmail || "", "Exora Exports", reminder, (x) => money(x, o.currency), fmtDate(m.dueDate));
  };
  const record = (o: Order, m: Milestone, reminder: boolean) => dispatch({ type: "invoiceSent", orderId: o.id, milestoneId: m.id, at: nowIso(), reminder });
  return {
    mailTo, record,
    markPaid: (o: Order, m: Milestone) => { const left = outstanding(m); if (left > 0) dispatch({ type: "receipt", orderId: o.id, milestoneId: m.id, amountMinor: left, receivedAt: TODAY, reference: "Marked as paid" }); },
    markUnpaid: (o: Order, m: Milestone) => dispatch({ type: "receiptReverse", orderId: o.id, milestoneId: m.id }),
  };
}

/** The "⋯" menu on a row. */
export function InvoiceMenu({ o, m, onRecord }: { o: Order; m: Milestone; onRecord: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const a = useInvoiceActions();
  const { status } = invoiceStatus(m, TODAY);
  const paid = status === "paid";
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item = "flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2 text-left text-[13px] font-medium hover:bg-sunken";
  const done = (f: () => void) => () => { f(); setOpen(false); };
  const reminder = status === "overdue" || status === "due_today" || status === "partially_paid";
  return (
    <div ref={box} className="relative inline-block text-left">
      <button type="button" aria-label="Invoice actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className="grid h-8 w-8 place-items-center rounded-full text-muted hover:bg-sunken hover:text-fg"><EllipsisVertical size={16} aria-hidden /></button>
      {open && <div role="menu" className="glass-strong absolute top-9 right-0 z-30 w-56 rounded-[18px] p-1.5 shadow-float">
        <Link role="menuitem" href={`/payments/${m.id}`} className={item}><Eye size={15} aria-hidden />Open invoice</Link>
        {!paid && <a role="menuitem" href={a.mailTo(o, m, reminder)} onClick={done(() => a.record(o, m, reminder))} className={item}>{reminder ? <Mail size={15} aria-hidden /> : <Send size={15} aria-hidden />}{reminder ? "Send reminder" : m.sentAt ? "Send again" : "Send invoice"}</a>}
        {!paid && <button role="menuitem" type="button" onClick={done(onRecord)} className={item}><CircleDollarSign size={15} aria-hidden />Record payment</button>}
        {!paid && <button role="menuitem" type="button" onClick={done(() => a.markPaid(o, m))} className={item}><Check size={15} aria-hidden />Mark as paid</button>}
        {paid && <button role="menuitem" type="button" onClick={done(() => a.markUnpaid(o, m))} className={item}><RotateCcw size={15} aria-hidden />Mark as unpaid</button>}
        <Link role="menuitem" href={`/payments/${m.id}?print=1`} className={item}><Printer size={15} aria-hidden />Print or save as PDF</Link>
        {status === "draft" && <span className="flex items-center gap-2.5 px-3 py-2 text-[11px] text-muted"><Ban size={12} aria-hidden />Not sent to the customer yet</span>}
      </div>}
    </div>
  );
}
