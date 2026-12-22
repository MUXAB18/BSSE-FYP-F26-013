"use client";

import { Bell, CircleDollarSign, Clock, Download, Hourglass, Plus, Wallet } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Avatar, btn, Button, Empty, Modal, PageHeader, Tabs } from "@/components/ui";
import { downloadCsv } from "@/lib/csv";
import { TODAY } from "@/lib/demo/catalog";
import { agingBucket, daysToPay, invoiceCode, invoiceStatus, issuedOn, reminderDue, type InvoiceStatus } from "@/lib/domain/invoices";
import { outstanding } from "@/lib/domain/payments";
import { addDays, diffDays, fmtDate, money, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Milestone, Order } from "@/lib/types";
import { Chip, MiniCard } from "./dashboard-overview";
import { InvoiceMenu, InvoicePill, useInvoiceActions } from "./invoice-actions";
import { ReceiptModal } from "./receipt-modal";

const sum = (a: number[]) => a.reduce((t, x) => t + x, 0);
type Tab = "all" | "draft" | "sent" | "overdue" | "paid";
const IN_TAB: Record<Tab, InvoiceStatus[]> = { all: [], draft: ["draft"], sent: ["sent", "due_today", "partially_paid"], overdue: ["overdue"], paid: ["paid"] };
const TITLE: Record<Tab, string> = { all: "All invoices", draft: "Drafts", sent: "Sent", overdue: "Overdue", paid: "Paid" };

/** Every payment of every order as an invoice: send it, chase it, record the money, print it. */
export function Payments() {
  const { orders, buyerName } = useApp();
  const [tab, setTab] = useState<Tab>("all");
  const [sort, setSort] = useState<"due" | "amount" | "customer">("due");
  const [who, setWho] = useState("");
  const [pay, setPay] = useState<{ o: Order; m: Milestone } | null>(null);
  const [remind, setRemind] = useState<{ o: Order; m: Milestone }[] | null>(null);
  const all = orders.filter((o) => !["draft", "cancelled"].includes(o.status)).flatMap((o) => o.milestones.map((m) => ({ o, m, ...invoiceStatus(m, TODAY) })));
  // Currencies are never added together, so one is shown at a time.
  const currencies = (["EUR", "USD", "GBP"] as Currency[]).filter((c) => all.some((x) => x.o.currency === c));
  const [cur, setCur] = useState<Currency>(currencies[0] ?? "EUR");
  const mine = all.filter((x) => x.o.currency === cur);
  const people = [...new Set(mine.map((x) => x.o.buyerId))];
  const scoped = who ? mine.filter((x) => x.o.buyerId === who) : mine;
  const open = scoped.filter((x) => x.status !== "paid");
  const paid = scoped.filter((x) => x.status === "paid");
  const overdue = open.filter((x) => x.status === "overdue");
  const count = (t: Tab) => (t === "all" ? scoped.length : scoped.filter((x) => IN_TAB[t].includes(x.status)).length);
  const rows = (tab === "all" ? scoped : scoped.filter((x) => IN_TAB[tab].includes(x.status))).sort((a, b) =>
    sort === "amount" ? b.m.amountMinor - a.m.amountMinor : sort === "customer" ? buyerName(a.o.buyerId).localeCompare(buyerName(b.o.buyerId)) : (a.status === "paid" ? 1 : 0) - (b.status === "paid" ? 1 : 0) || (a.m.dueDate ?? "9").localeCompare(b.m.dueDate ?? "9"));
  const owed = sum(open.map((x) => outstanding(x.m)));
  const month = TODAY.slice(0, 7);
  const thisMonth = scoped.flatMap((x) => x.m.receipts.filter((r) => r.receivedAt.startsWith(month)));
  const toPay = paid.flatMap((x) => { const d = daysToPay(x.o, x.m); return d === null ? [] : [d]; });
  const avgPay = toPay.length ? Math.round(sum(toPay) / toPay.length) : null;
  const age = [0, 0, 0, 0];
  for (const { m } of open) age[agingBucket(m, TODAY)] += outstanding(m);
  const maxAge = Math.max(...age, 1);
  const weeks = Array.from({ length: 6 }, (_, w) => sum(open.filter((x) => x.m.dueDate && diffDays(TODAY, x.m.dueDate) >= w * 7 && diffDays(TODAY, x.m.dueDate) < w * 7 + 7).map((x) => outstanding(x.m))));
  const maxWeek = Math.max(...weeks, 1);
  const chase = open.filter((x) => reminderDue(x.m, TODAY));
  const oldest = overdue.length ? Math.max(...overdue.map((x) => x.days)) : 0;
  const exportRows = () => downloadCsv("exora-invoices.csv", [["Invoice", "Customer", "Order", "Issued", "Due", "Amount", "Still owed", "Currency", "Status"], ...scoped.map((x) => [invoiceCode(x.o, x.m), buyerName(x.o.buyerId), x.o.code, issuedOn(x.o) ?? "", x.m.dueDate ?? "", x.m.amountMinor / 100, outstanding(x.m) / 100, x.o.currency, x.status])]);
  return (
    <>
      <PageHeader title="Payments" sub={`${plural(mine.length, "invoice")} · ${money(sum(mine.filter((x) => x.status !== "paid").map((x) => outstanding(x.m))), cur)} outstanding`}>
        <select aria-label="Customer" value={who} onChange={(e) => setWho(e.target.value)} className="min-h-[42px] rounded-full bg-surface px-4 text-sm font-semibold ring-1 ring-white/80 ring-inset dark:ring-line"><option value="">All customers</option>{people.map((p) => <option key={p} value={p}>{buyerName(p)}</option>)}</select>
        <Button onClick={exportRows} disabled={!scoped.length}><Download size={15} aria-hidden />Export</Button>
        <Link href="/orders/new" className={btn("primary")}><Plus size={16} aria-hidden />New order</Link>
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs label="Invoices" value={tab} onChange={setTab} items={(Object.keys(TITLE) as Tab[]).map((t) => [t, t === "all" ? "All" : `${TITLE[t]} ${count(t)}`] as [Tab, string])} />
        {currencies.length > 1 && <Tabs inset label="Currency" value={cur} onChange={(c) => { setCur(c); setWho(""); }} items={currencies.map((c) => [c, c])} />}
      </div>
      <div className="tile-row mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MiniCard icon={Wallet} label="Outstanding" value={money(owed, cur)} chip={<Chip tone="muted">{plural(open.length, "open invoice")}</Chip>} href="/payments" visual={<span aria-hidden className="flex h-10 items-end gap-[3px]">{open.slice(0, 14).map((x) => <span key={x.m.id} className="w-[3px] rounded-full bg-fg/40" style={{ height: `${Math.max((outstanding(x.m) / Math.max(...open.map((y) => y.m.amountMinor), 1)) * 100, 12)}%` }} />)}</span>} />
        <MiniCard icon={Clock} label="Overdue" value={money(sum(overdue.map((x) => outstanding(x.m))), cur)} chip={<Chip tone={overdue.length ? "danger" : "ok"}>{overdue.length ? plural(overdue.length, "invoice") : "none overdue"}</Chip>} href="/payments" visual={<span aria-hidden className="text-right text-[11px] text-muted">{overdue.length ? `oldest ${oldest}d` : ""}</span>} />
        <MiniCard icon={CircleDollarSign} label="Paid this month" value={money(sum(thisMonth.map((r) => r.amountMinor)), cur)} chip={<Chip tone="ok">{plural(thisMonth.length, "payment")}</Chip>} href="/payments" visual={<span aria-hidden className="flex h-10 items-end gap-[3px]">{thisMonth.slice(0, 12).map((r) => <span key={r.id} className="w-[3px] rounded-full bg-fg" style={{ height: `${Math.max((r.amountMinor / Math.max(...thisMonth.map((y) => y.amountMinor), 1)) * 100, 15)}%` }} />)}</span>} />
        <MiniCard icon={Hourglass} label="Avg. days to pay" value={avgPay === null ? "–" : `${avgPay} days`} chip={<Chip tone="muted">{plural(toPay.length, "paid invoice")}</Chip>} href="/payments" visual={<span aria-hidden />} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_330px]">
        <section aria-labelledby="pay-list" className="rounded-card bg-surface p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><span className="flex items-baseline gap-2"><h2 id="pay-list" className="text-[15px] font-semibold">{TITLE[tab]}</h2><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{rows.length}</span></span>
            <select aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="rounded-full bg-sunken px-3 py-1.5 text-[12px] font-semibold"><option value="due">Due date</option><option value="amount">Amount</option><option value="customer">Customer</option></select></div>
          {!rows.length ? <Empty title={tab === "paid" ? "No invoices paid yet" : tab === "overdue" ? "Nothing is overdue" : tab === "draft" ? "No drafts" : "Nothing here"} /> : <div className="overflow-x-auto"><table className="w-full min-w-[720px]">
            <thead><tr>{["Invoice", "Issued", "Due", "Amount", "Status", ""].map((h, i) => <th key={i} className={`th px-2! text-[11px]! tracking-wide uppercase ${i === 3 ? "text-right!" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>{rows.map(({ o, m, status, days }, n) => (
              <tr key={m.id} className={n % 2 ? "" : "bg-sunken/60"}>
                <td className="rounded-l-[16px] px-2 py-2.5"><Link href={`/payments/${m.id}`} className="flex items-center gap-3"><Avatar name={buyerName(o.buyerId)} size={32} /><span className="min-w-0"><span className="block truncate text-[14px] font-semibold hover:underline">{buyerName(o.buyerId)}</span><span className="block truncate text-[12px] text-muted">{invoiceCode(o, m)} · {m.label}</span></span></Link></td>
                <td className="px-2 text-[13px] whitespace-nowrap text-muted">{fmtDate(issuedOn(o))}</td>
                <td className={`px-2 text-[13px] whitespace-nowrap ${status === "overdue" ? "font-semibold text-danger-ink" : ""}`} title={status === "overdue" ? `${days} days late` : undefined}>{fmtDate(m.dueDate)}</td>
                <td className="px-2 text-right text-[14px] font-bold tabular-nums">{money(m.amountMinor, o.currency)}{status === "partially_paid" && <span className="block text-[11px] font-normal text-muted">{money(outstanding(m), o.currency)} left</span>}</td>
                <td className="px-2"><InvoicePill m={m} /></td>
                <td className="rounded-r-[16px] px-2 text-right"><InvoiceMenu o={o} m={m} onRecord={() => setPay({ o, m })} /></td>
              </tr>))}</tbody></table></div>}
        </section>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-1">
          <section aria-labelledby="aging" className="rounded-card bg-surface p-5"><div className="flex items-baseline justify-between"><h2 id="aging" className="text-[15px] font-semibold">Receivables aging</h2><span className="text-[13px] font-bold tabular-nums">{money(owed, cur)}</span></div>
            <ul className="mt-4 space-y-3.5">{[["Current", age[0]], ["1–30 days late", age[1]], ["31–60 days late", age[2]], ["Over 60 days late", age[3]]].map(([l, v], i) => <li key={String(l)}><span className="flex justify-between text-[13px]"><span>{l}</span><span className={`font-semibold tabular-nums ${i && Number(v) ? "text-danger-ink" : ""}`}>{money(Number(v), cur)}</span></span><span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${i ? "bg-danger" : "bg-fg"}`} style={{ width: `${(Number(v) / maxAge) * 100}%` }} /></span></li>)}</ul></section>
          <section aria-labelledby="cash" className="rounded-card bg-surface p-5"><div className="flex items-baseline justify-between"><h2 id="cash" className="text-[15px] font-semibold">Expected cash in</h2><span className="text-[11px] text-muted">next 6 weeks</span></div>
            <p className="figure mt-3 text-[30px] font-semibold tabular-nums">{money(sum(weeks), cur)}</p>
            <div className="mt-4 flex h-24 items-end gap-2">{weeks.map((v, w) => <span key={w} title={`${fmtDate(addDays(TODAY, w * 7))}: ${money(v, cur)}`} className="flex h-full flex-1 flex-col items-center justify-end gap-1"><span className={`w-full rounded-t-[6px] ${w === 0 ? "bg-fg" : "bg-fg/30"}`} style={{ height: `${Math.max((v / maxWeek) * 100, v ? 6 : 2)}%` }} /><span className="text-[10px] text-muted">W{w + 1}</span></span>)}</div></section>
          {chase.length > 0 && <div className="flex items-center gap-3 rounded-card bg-danger-soft p-4 text-danger-ink"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-solid"><Bell size={16} aria-hidden /></span><span className="min-w-0 flex-1"><span className="block text-[13px] font-bold">{plural(chase.length, "reminder")} due today</span><span className="block truncate text-[12px] opacity-80">{[...new Set(chase.map((x) => buyerName(x.o.buyerId)))].join(", ")}</span></span><button type="button" onClick={() => setRemind(chase.map((x) => ({ o: x.o, m: x.m })))} className="rounded-full bg-solid px-3.5 py-1.5 text-[13px] font-bold">Send</button></div>}
        </div>
      </div>
      {pay && <ReceiptModal order={pay.o} milestone={pay.m} onClose={() => setPay(null)} />}
      {remind && <ReminderModal items={remind} onClose={() => setRemind(null)} />}
    </>
  );
}

/** One line per late invoice. Opening the e-mail also notes that a reminder went out, so it is not offered again for a week. */
function ReminderModal({ items, onClose }: { items: { o: Order; m: Milestone }[]; onClose: () => void }) {
  const { buyerName } = useApp();
  const a = useInvoiceActions();
  const [sent, setSent] = useState<string[]>([]);
  return (
    <Modal title="Send payment reminders" onClose={onClose}>
      <p className="mb-3 text-muted">Each button opens an e-mail in your mail app, ready to send. Exora does not send it for you.</p>
      <ul className="divide-y divide-line">{items.map(({ o, m }) => (
        <li key={m.id} className="flex items-center gap-3 py-3"><Avatar name={buyerName(o.buyerId)} size={36} /><span className="min-w-0 flex-1"><span className="block truncate font-semibold">{buyerName(o.buyerId)}</span><span className="block truncate text-[12px] text-muted">{invoiceCode(o, m)} · {money(outstanding(m), o.currency)} · due {fmtDate(m.dueDate)}</span></span>
          {sent.includes(m.id) ? <span className="text-[13px] font-semibold text-ok-ink">Prepared</span> : <a href={a.mailTo(o, m, true)} onClick={() => { a.record(o, m, true); setSent([...sent, m.id]); }} className={btn("primary")}>Open email</a>}</li>))}</ul>
    </Modal>
  );
}
