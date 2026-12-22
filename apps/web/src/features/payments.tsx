"use client";

import { CircleDollarSign, Clock, Hourglass, Wallet } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Avatar, Button, Empty, PageHeader, PayPill, Tabs } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { producedPct } from "@/lib/domain/orders";
import { milestoneStatus, outstanding, paidPct } from "@/lib/domain/payments";
import { addDays, diffDays, fmtDate, money, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Milestone, Order } from "@/lib/types";
import { Chip, MiniCard } from "./dashboard-overview";
import { ReceiptModal } from "./receipt-modal";

const sum = (a: number[]) => a.reduce((t, x) => t + x, 0);

export function Payments() {
  const { orders, buyerName } = useApp();
  const [tab, setTab] = useState<"all" | "overdue" | "pending" | "paid">("all");
  const [pay, setPay] = useState<{ o: Order; m: Milestone } | null>(null);
  const all = orders.filter((o) => !["draft", "cancelled"].includes(o.status)).flatMap((o) => o.milestones.map((m) => ({ o, m, st: milestoneStatus(m, TODAY) })));
  // Currencies are never added together, so one is shown at a time.
  const currencies = (["EUR", "USD", "GBP"] as Currency[]).filter((c) => all.some((x) => x.o.currency === c));
  const [cur, setCur] = useState<Currency>(currencies[0] ?? "EUR");
  const mine = all.filter((x) => x.o.currency === cur);
  const open = mine.filter((x) => x.st !== "paid").sort((a, b) => (a.m.dueDate ?? "9").localeCompare(b.m.dueDate ?? "9"));
  const paid = mine.filter((x) => x.st === "paid");
  const issued = (o: Order) => o.events[0]?.at.slice(0, 10) ?? null;
  const rows = tab === "paid" ? paid : tab === "overdue" ? open.filter((x) => x.st === "overdue") : tab === "pending" ? open.filter((x) => x.st !== "overdue") : [...open, ...paid];
  const owed = sum(open.map((x) => outstanding(x.m)));
  const overdue = open.filter((x) => x.st === "overdue");
  const received = sum(mine.flatMap((x) => x.m.receipts.map((r) => r.amountMinor)));
  const lateDays = overdue.length ? Math.round(sum(overdue.map((x) => diffDays(x.m.dueDate!, TODAY))) / overdue.length) : 0;
  const age = [0, 0, 0];
  for (const { m } of open) { const late = m.dueDate ? diffDays(m.dueDate, TODAY) : 0; age[late <= 0 ? 0 : late <= 30 ? 1 : 2] += outstanding(m); }
  const maxAge = Math.max(...age, 1);
  const weeks = Array.from({ length: 6 }, (_, w) => ({ w, v: sum(open.filter((x) => x.m.dueDate && diffDays(TODAY, x.m.dueDate) >= w * 7 && diffDays(TODAY, x.m.dueDate) < w * 7 + 7).map((x) => outstanding(x.m))) }));
  const maxWeek = Math.max(...weeks.map((x) => x.v), 1);
  return (
    <>
      <PageHeader title="Payments" sub={`${plural(mine.length, "payment")} · ${money(owed, cur)} outstanding`} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs label="Payments" value={tab} onChange={setTab} items={[["all", "All"], ["overdue", "Overdue"], ["pending", "Not due yet"], ["paid", "Paid"]]} />
        {currencies.length > 1 && <Tabs inset label="Currency" value={cur} onChange={setCur} items={currencies.map((c) => [c, c])} />}
      </div>
      <div className="mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MiniCard icon={Wallet} label="Outstanding" value={money(owed, cur)} chip={<Chip tone="muted">{plural(open.length, "payment")}</Chip>} href="/payments" visual={<span aria-hidden className="flex h-10 items-end gap-[3px]">{open.slice(0, 14).map((x) => <span key={x.m.id} className="w-[3px] rounded-full bg-fg/35" style={{ height: `${Math.max((outstanding(x.m) / Math.max(...open.map((y) => outstanding(y.m)), 1)) * 100, 12)}%` }} />)}</span>} />
        <MiniCard icon={Clock} label="Overdue" value={money(sum(overdue.map((x) => outstanding(x.m))), cur)} chip={<Chip tone={overdue.length ? "danger" : "ok"}>{overdue.length ? `${overdue.length} overdue` : "none overdue"}</Chip>} href="/payments" visual={<span aria-hidden className="grid grid-cols-5 gap-[3px]">{overdue.slice(0, 10).map((x) => <span key={x.m.id} className="h-[7px] w-[7px] rounded-full bg-danger" />)}</span>} />
        <MiniCard icon={CircleDollarSign} label="Received" value={money(received, cur)} chip={<Chip tone="ok">{plural(paid.length, "payment")} settled</Chip>} href="/payments" visual={<span aria-hidden className="flex h-10 items-end gap-[3px]">{mine.slice(0, 14).map((x) => <span key={x.m.id} className={`w-[3px] rounded-full ${x.st === "paid" ? "bg-fg" : "bg-fg/25"}`} style={{ height: `${Math.max(paidPct(x.o), 12)}%` }} />)}</span>} />
        <MiniCard icon={Hourglass} label="Avg. days late" value={`${lateDays} days`} chip={<Chip tone="muted">overdue only</Chip>} href="/payments" visual={<span aria-hidden className="flex flex-col items-end gap-1">{overdue.slice(0, 4).map((x) => <span key={x.m.id} className="h-[3px] rounded-full bg-fg/40" style={{ width: `${Math.min(diffDays(x.m.dueDate!, TODAY) * 2 + 10, 90)}px` }} />)}</span>} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_330px]">
        <section aria-labelledby="pay-list" className="rounded-card bg-surface p-5">
          <div className="mb-3 flex items-baseline gap-2"><h2 id="pay-list" className="text-[15px] font-semibold">{{ all: "All payments", overdue: "Overdue", pending: "Not due yet", paid: "Paid" }[tab]}</h2><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{rows.length}</span></div>
          {!rows.length ? <Empty title={tab === "paid" ? "No payments completed yet" : tab === "overdue" ? "Nothing is overdue" : "Nothing here"} /> : <div className="overflow-x-auto"><table className="w-full min-w-[780px]">
            <thead><tr>{["Customer", "Payment", "Issued", "Due", "Amount", "Produced / paid", "Status", ""].map((h, i) => <th key={i} className={`th px-2! text-[11px]! tracking-wide uppercase ${i === 4 ? "text-right!" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>{rows.map(({ o, m, st }, n) => (
              <tr key={m.id} className={n % 2 ? "" : "bg-sunken/60"}>
                <td className="rounded-l-[16px] px-2 py-2.5"><Link href={`/orders/${o.id}?tab=payments`} className="flex items-center gap-3"><Avatar name={buyerName(o.buyerId)} size={32} /><span><span className="block text-[14px] font-semibold hover:underline">{buyerName(o.buyerId)}</span><span className="block text-[12px] text-muted">{o.code}</span></span></Link></td>
                <td className="px-2 text-[13px]"><Link href={`/payments/${m.id}`} className="font-semibold underline decoration-fg/30 underline-offset-4 hover:decoration-fg">{m.label}</Link></td>
                <td className="px-2 text-[13px] whitespace-nowrap text-muted">{fmtDate(issued(o))}</td>
                <td className={`px-2 text-[13px] whitespace-nowrap ${st === "overdue" ? "font-semibold text-danger-ink" : ""}`}>{fmtDate(m.dueDate)}</td>
                <td className="px-2 text-right text-[14px] font-bold tabular-nums">{money(st === "paid" ? m.amountMinor : outstanding(m), o.currency)}</td>
                <td className="px-2"><span className="grid w-28 grid-cols-[1fr_32px] items-center gap-x-2 gap-y-1 text-[11px] text-muted tabular-nums"><span className="h-1 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg/40" style={{ width: `${producedPct(o)}%` }} /></span>{producedPct(o)}%<span className="h-1 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${paidPct(o)}%` }} /></span>{paidPct(o)}%</span></td>
                <td className="px-2"><PayPill status={st} /></td>
                <td className="rounded-r-[16px] px-2 text-right">{st !== "paid" && <Button onClick={() => setPay({ o, m })}>Record</Button>}</td>
              </tr>))}</tbody></table></div>}
        </section>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-1">
          <section aria-labelledby="aging" className="rounded-card bg-surface p-5"><div className="flex items-baseline justify-between"><h2 id="aging" className="text-[15px] font-semibold">Receivables aging</h2><span className="text-[13px] font-bold tabular-nums">{money(owed, cur)}</span></div>
            <ul className="mt-4 space-y-3.5">{[["Not due yet", age[0]], ["1–30 days late", age[1]], ["Over 30 days late", age[2]]].map(([l, v], i) => <li key={String(l)}><span className="flex justify-between text-[13px]"><span>{l}</span><span className={`font-bold tabular-nums ${i && Number(v) ? "text-danger-ink" : ""}`}>{money(Number(v), cur)}</span></span><span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${i === 2 ? "bg-danger" : "bg-fg"}`} style={{ width: `${(Number(v) / maxAge) * 100}%` }} /></span></li>)}</ul></section>
          <section aria-labelledby="cash" className="rounded-card bg-surface p-5"><div className="flex items-baseline justify-between"><h2 id="cash" className="text-[15px] font-semibold">Expected cash</h2><span className="text-[11px] text-muted">next 6 weeks</span></div>
            <p className="figure mt-3 text-[30px] font-semibold tabular-nums">{money(sum(weeks.map((x) => x.v)), cur)}</p>
            <div className="mt-4 flex h-24 items-end gap-2">{weeks.map((x) => <span key={x.w} title={`${fmtDate(addDays(TODAY, x.w * 7))}: ${money(x.v, cur)}`} className="flex h-full flex-1 flex-col items-center justify-end gap-1"><span className={`w-full rounded-t-[6px] ${x.w === 0 ? "bg-fg" : "bg-fg/25"}`} style={{ height: `${Math.max((x.v / maxWeek) * 100, 4)}%` }} /><span className="text-[10px] text-muted">W{x.w + 1}</span></span>)}</div></section>
          {overdue.length > 0 && <Link href={`/payments/${overdue[0].m.id}`} className="flex items-center gap-3 rounded-card bg-danger-soft p-4 text-danger-ink"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-solid"><Clock size={16} aria-hidden /></span><span className="min-w-0 flex-1"><span className="block text-[13px] font-bold">{plural(overdue.length, "payment")} overdue</span><span className="block truncate text-[12px] opacity-80">{[...new Set(overdue.map((x) => buyerName(x.o.buyerId)))].join(", ")}</span></span><span className="text-[13px] font-bold">Review</span></Link>}
        </div>
      </div>
      {pay && <ReceiptModal order={pay.o} milestone={pay.m} onClose={() => setPay(null)} />}
    </>
  );
}
