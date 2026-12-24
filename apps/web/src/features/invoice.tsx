"use client";

import { LogoMark } from "@/components/logo";
import { ArrowLeft, Bell, Check, CircleDollarSign, Copy, FileText, Mail, Printer, RotateCcw, Send, Share2, Wallet } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button, Empty, PageHeader, Tabs } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { invoiceCode, invoiceStatus, issuedOn, receiptMessage } from "@/lib/domain/invoices";
import { outstanding, received } from "@/lib/domain/payments";
import { diffDays, fmtDate, fmtDateTime, money } from "@/lib/format";
import { useApp } from "@/lib/store";
import { InvoicePill, useInvoiceActions } from "./invoice-actions";
import { ReceiptModal } from "./receipt-modal";
import { ShareReceipt } from "./share-receipt";

/** One payment of an order shown as an invoice: the document, what is still owed, and what happened to it. */
export function Invoice({ id }: { id: string }) {
  const { orders, buyers, buyerName } = useApp();
  const [tab, setTab] = useState<"preview" | "payments" | "activity">("preview");
  const [pay, setPay] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  const act = useInvoiceActions();
  const wantsPrint = useSearchParams().get("print") === "1";
  useEffect(() => { if (!wantsPrint) return; const t = window.setTimeout(() => window.print(), 600); return () => window.clearTimeout(t); }, [wantsPrint]);
  const order = orders.find((o) => o.milestones.some((m) => m.id === id));
  const m = order?.milestones.find((x) => x.id === id);
  if (!order || !m) return <><PageHeader title="Invoice" /><Empty title="This invoice does not exist"><Link href="/payments" className="underline">Back to payments</Link></Empty></>;
  const buyer = buyers.find((b) => b.id === order.buyerId);
  const contact = buyer?.crm.contacts[0];
  const code = invoiceCode(order, m);
  const issued = issuedOn(order) ?? TODAY;
  const total = order.quantity * order.unitPriceMinor;
  const share = total ? Math.round((m.amountMinor / total) * 100) : 0;
  const got = received(m), owed = outstanding(m);
  const paidOn = m.receipts.at(-1);
  const { status: st } = invoiceStatus(m, TODAY);
  const late = st === "overdue" || st === "due_today" || st === "partially_paid";
  const left = m.dueDate ? diffDays(TODAY, m.dueDate) : null;
  const cur = order.currency;
  const timeline: { at: string; text: string; icon: typeof Check }[] = [
    { at: issued, text: `Order ${order.code} confirmed`, icon: FileText },
    ...(m.sentAt ? [{ at: m.sentAt.slice(0, 10), text: "Invoice sent to the customer", icon: Mail }] : []),
    ...(m.reminders ?? []).map((r) => ({ at: r.slice(0, 10), text: "Payment reminder sent", icon: Bell })),
    ...(m.dueDate ? [{ at: m.dueDate, text: `${m.label} due${m.beforeShipment ? " before shipping" : ""}`, icon: Send }] : []),
    ...m.receipts.map((r) => ({ at: r.receivedAt, text: `${money(r.amountMinor, cur)} received${r.reference ? `, ref ${r.reference}` : ""}`, icon: CircleDollarSign })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const receipt = receiptMessage(order, m, { code, from: "Exora Exports", contact: contact?.name, owedMinor: owed, dueDate: m.dueDate ?? undefined, money: (x) => money(x, cur), date: fmtDate });
  const receiptDoc = {
    number: code, issued: fmtDate(paidOn?.receivedAt ?? TODAY), from: { name: "Exora Exports", place: "Sialkot, Pakistan" },
    to: { name: buyerName(order.buyerId), contact: contact?.name, address: [buyer?.address, buyer?.city, buyer?.country].filter(Boolean).join(", ") },
    order: { code: order.code, po: order.buyerPoNo, description: order.description }, label: m.label,
    payments: m.receipts.map((r) => ({ date: fmtDate(r.receivedAt), reference: r.reference && r.reference !== "Marked as paid" ? r.reference : "-", amount: money(r.amountMinor, cur) })),
    total: money(got, cur), due: money(owed, cur), paidInFull: owed === 0, dueDate: m.dueDate ? fmtDate(m.dueDate) : undefined,
  };
  const copy = () => { navigator.clipboard?.writeText(window.location.href).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }); };
  return (
    <>
      <PageHeader title={code} sub={`${buyerName(order.buyerId)} · ${money(m.amountMinor, cur)} · due ${fmtDate(m.dueDate)}`} />
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs label="Invoice" value={tab} onChange={setTab} items={[["preview", "Preview"], ["payments", "Payments"], ["activity", "Activity"]]} />
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/payments" className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-surface px-4.5 text-sm font-semibold ring-1 ring-white/80 ring-inset hover:bg-solid dark:ring-line"><ArrowLeft size={15} aria-hidden />Payments</Link>
          <Button onClick={() => window.print()}><Printer size={15} aria-hidden />PDF</Button>
          <Link href={`/orders/${order.id}?tab=payments`} className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-surface px-4.5 text-sm font-semibold ring-1 ring-white/80 ring-inset hover:bg-solid dark:ring-line">Order</Link>
          {owed > 0 && <a href={act.mailTo(order, m, late)} onClick={() => act.record(order, m, late)} className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-full bg-primary px-4.5 py-2 text-sm font-semibold whitespace-nowrap text-on-primary hover:bg-primary-hover">{late ? <Bell size={15} aria-hidden /> : <Send size={15} aria-hidden />}{late ? "Send reminder" : m.sentAt ? "Send again" : "Send invoice"}</a>}
        </div>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="rounded-card bg-sunken p-4 sm:p-8">
          {tab === "preview" && (
            <article aria-label={`Invoice ${code}`} className="relative mx-auto max-w-[640px] rounded-[10px] bg-white p-8 text-[#0e1118] shadow-[0_20px_50px_-20px_rgb(40_52_100/0.45)]">
              <header className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-3"><LogoMark className="h-10 w-10 rounded-[12px]" /><div><p className="font-bold">Exora Exports</p><p className="text-[11px] text-[#5d6578]">Sialkot, Pakistan</p></div></div>
                <div className="text-right"><p className="text-[10px] tracking-widest text-[#5d6578]">INVOICE</p><p className="text-[16px] font-bold">{code}</p></div>
              </header>
              <div className="mt-7 grid grid-cols-2 gap-6 text-[12px]">
                <div><p className="text-[10px] text-[#5d6578]">Billed to</p><p className="mt-1 font-bold">{buyerName(order.buyerId)}</p>{contact && <p className="text-[#5d6578]">{contact.name}</p>}<p className="text-[#5d6578]">{[buyer?.address, buyer?.city, buyer?.country].filter(Boolean).join(", ")}</p>{buyer?.taxId && <p className="text-[#5d6578]">Tax no. {buyer.taxId}</p>}</div>
                <div><p className="text-[10px] text-[#5d6578]">Details</p><dl className="mt-1 space-y-0.5"><div className="flex gap-2"><dt className="text-[#5d6578]">Issued</dt><dd className="font-semibold">{fmtDate(issued)}</dd></div><div className="flex gap-2"><dt className="text-[#5d6578]">Due</dt><dd className="font-semibold">{fmtDate(m.dueDate)}</dd></div><div className="flex gap-2"><dt className="text-[#5d6578]">Terms</dt><dd>{order.paymentTerms}</dd></div><div className="flex gap-2"><dt className="text-[#5d6578]">PO</dt><dd>{order.buyerPoNo}</dd></div></dl></div>
              </div>
              <table className="mt-7 w-full text-[12px]"><thead><tr className="text-left text-[10px] text-[#5d6578]"><th className="pb-2 font-normal">Item</th><th className="pb-2 text-right font-normal">Qty</th><th className="pb-2 text-right font-normal">Rate</th><th className="pb-2 text-right font-normal">Amount</th></tr></thead>
                <tbody><tr className="border-t border-[#e8ebf3]"><td className="py-3"><span className="block font-semibold">{order.description}</span><span className="text-[11px] text-[#5d6578]">{order.code} · {order.incoterm}</span></td><td className="text-right tabular-nums">{order.quantity.toLocaleString("en-US")}</td><td className="text-right tabular-nums">{money(order.unitPriceMinor, cur)}</td><td className="text-right font-semibold tabular-nums">{money(total, cur)}</td></tr>
                  <tr className="border-t border-[#e8ebf3]"><td className="py-3"><span className="block font-semibold">{m.label}</span><span className="text-[11px] text-[#5d6578]">{share}% of the order value</span></td><td className="text-right">1</td><td className="text-right tabular-nums">{money(m.amountMinor, cur)}</td><td className="text-right font-semibold tabular-nums">{money(m.amountMinor, cur)}</td></tr></tbody></table>
              <dl className="mt-5 ml-auto w-56 space-y-1.5 text-[12px]"><div className="flex justify-between"><dt className="text-[#5d6578]">Order value</dt><dd className="tabular-nums">{money(total, cur)}</dd></div><div className="flex justify-between"><dt className="text-[#5d6578]">This payment</dt><dd className="tabular-nums">{money(m.amountMinor, cur)}</dd></div><div className="flex justify-between"><dt className="text-[#5d6578]">Received</dt><dd className="tabular-nums">−{money(got, cur)}</dd></div><div className="flex items-baseline justify-between border-t border-[#e8ebf3] pt-2"><dt className="font-bold">Total due</dt><dd className="text-[18px] font-bold tabular-nums">{money(owed, cur)}</dd></div></dl>
              <p className="mt-6 flex items-center gap-2 rounded-[10px] bg-[#f3f5fa] px-3 py-2.5 text-[11px] text-[#5d6578]"><Wallet size={14} aria-hidden />Pay by bank transfer and quote {code}.</p>
              {owed > 0 && <span aria-label={got > 0 ? `Part paid, ${money(owed, cur)} still due` : `Unpaid, ${money(owed, cur)} due`} className="pointer-events-none absolute bottom-[15%] left-[7%] -rotate-12 rounded-[14px] border-[5px] border-[#d64545]/80 px-6 py-1.5 text-center text-[#d64545]/85"><span className="block text-[44px] leading-none font-extrabold tracking-[0.12em]">{got > 0 ? "PART PAID" : "UNPAID"}</span><span className="block text-[10px] font-bold tracking-widest uppercase">{left !== null && left < 0 ? `Overdue ${-left} days` : left === 0 ? "Due today" : m.dueDate ? `Due ${fmtDate(m.dueDate)}` : `${money(owed, cur)} due`}</span></span>}
              {owed === 0 && paidOn && <span aria-label={`Paid ${fmtDate(paidOn.receivedAt)}`} className="pointer-events-none absolute bottom-[15%] left-[7%] -rotate-12 rounded-[14px] border-[5px] border-[#2e9e6a]/80 px-6 py-1.5 text-center text-[#2e9e6a]/85"><span className="block text-[44px] leading-none font-extrabold tracking-[0.12em]">PAID</span><span className="block text-[10px] font-bold tracking-widest uppercase">{fmtDate(paidOn.receivedAt)}{paidOn.reference ? ` · ${paidOn.reference}` : ""}</span></span>}
            </article>)}
          {tab === "payments" && (
            <div className="mx-auto max-w-[640px] rounded-card bg-surface p-5"><h2 className="text-[15px] font-semibold">Payments received</h2>
              {m.receipts.length ? <ul className="mt-3 divide-y divide-line">{m.receipts.map((r) => <li key={r.id} className="flex items-center justify-between gap-3 py-3 text-[14px]"><span><span className="block font-semibold">{money(r.amountMinor, cur)}</span><span className="text-[12px] text-muted">{fmtDate(r.receivedAt)}{r.reference ? ` · ${r.reference}` : ""}</span></span><Check size={16} className="text-ok" aria-hidden /></li>)}</ul> : <p className="mt-3 text-[13px] text-muted">Nothing has been received yet.</p>}</div>)}
          {tab === "activity" && (
            <div className="mx-auto max-w-[640px] rounded-card bg-surface p-5"><h2 className="text-[15px] font-semibold">Order activity</h2>
              <ul className="mt-3 divide-y divide-line">{order.events.slice(-8).reverse().map((e) => <li key={e.seq} className="py-2.5 text-[13px]"><span className="block">{e.text}</span><span className="text-[12px] text-muted">{e.actor}, {fmtDateTime(e.at)}</span></li>)}</ul></div>)}
        </div>

        <aside className="no-print grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-1">
          <section aria-labelledby="due" className="rounded-card bg-surface p-5">
            <div className="flex items-center justify-between"><h2 id="due" className="text-[13px] text-muted">Amount due</h2><InvoicePill m={m} /></div>
            <p className="figure mt-2 text-[34px] font-semibold tabular-nums">{money(owed, cur)}</p>
            <div role="meter" aria-label="Paid" aria-valuenow={m.amountMinor ? Math.round((got / m.amountMinor) * 100) : 0} aria-valuemin={0} aria-valuemax={100} className="mt-3 h-1.5 overflow-hidden rounded-full bg-fg/10"><div className="h-full rounded-full bg-ok" style={{ width: `${m.amountMinor ? (got / m.amountMinor) * 100 : 0}%` }} /></div>
            <p className="mt-1.5 flex justify-between text-[11px] text-muted"><span className="font-semibold text-ok-ink">{money(got, cur)} paid</span><span>{left === null ? "No due date" : owed === 0 ? "Done" : left >= 0 ? `${left} days left` : `${-left} days late`}</span></p>
            <div className="mt-4 grid gap-2">{owed > 0 ? <Button variant="primary" onClick={() => act.markPaid(order, m)}><Check size={15} aria-hidden />Mark as paid</Button> : <span className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-full bg-primary text-sm font-semibold text-on-primary"><Check size={15} aria-hidden />Paid in full</span>}
              <Button onClick={() => setSharing(true)}><Share2 size={15} aria-hidden />{m.receipts.length ? "Share receipt" : "Share unpaid invoice"}</Button>
              <div className="grid grid-cols-2 gap-2">{owed > 0 ? <Button onClick={() => setPay(true)}><Wallet size={14} aria-hidden className="shrink-0" />Record payment</Button> : <Button onClick={() => act.markUnpaid(order, m)}><RotateCcw size={14} aria-hidden className="shrink-0" />Mark as unpaid</Button>}<Button onClick={copy}><Copy size={14} aria-hidden />{copied ? "Copied" : "Copy link"}</Button></div></div>
          </section>
          <section aria-labelledby="recorded" className="rounded-card bg-surface p-5">
            <div className="flex items-center justify-between gap-3"><h2 id="recorded" className="text-[15px] font-semibold">Payments recorded</h2>{m.receipts.length > 0 && <span className="text-[13px] font-semibold text-ok-ink tabular-nums">{money(got, cur)}</span>}</div>
            {m.receipts.length ? <ul className="mt-3 divide-y divide-line">{m.receipts.map((r) => <li key={r.id} className="flex items-center justify-between gap-3 py-2.5"><span className="min-w-0"><span className="block text-[13px] font-semibold tabular-nums">{money(r.amountMinor, cur)}</span><span className="block truncate text-[11px] text-muted">{fmtDate(r.receivedAt)}{r.reference ? ` · ${r.reference}` : ""}</span></span><Check size={15} className="shrink-0 text-ok" aria-hidden /></li>)}</ul>
              : <p className="mt-2 text-[13px] text-muted">None yet. Use Record payment and it will show here.</p>}
          </section>
          <section aria-labelledby="tl" className="rounded-card bg-surface p-5"><h2 id="tl" className="text-[15px] font-semibold">Timeline</h2>
            <ol className="mt-4 space-y-4">{timeline.map((t, i) => <li key={i} className="flex items-start gap-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sunken"><t.icon size={14} aria-hidden /></span><span><span className="block text-[13px] font-semibold">{t.text}</span><span className="text-[11px] text-muted">{fmtDate(t.at)}</span></span></li>)}</ol></section>
        </aside>
      </div>
      {sharing && <ShareReceipt {...receipt} doc={receiptDoc} email={contact?.email || buyer?.contactEmail} phone={contact?.phone} onClose={() => setSharing(false)} />}
      {pay && <ReceiptModal order={order} milestone={m} onClose={() => setPay(false)} />}
    </>
  );
}
