"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Empty, PageHeader, Panel, PayPill, Tabs } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { producedPct } from "@/lib/domain/orders";
import { milestoneStatus, outstanding, paidPct } from "@/lib/domain/payments";
import { diffDays, fmtDate, money } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Milestone, Order } from "@/lib/types";
import { ReceiptModal } from "./receipt-modal";

const AGES = ["Not due yet", "1–30 days late", "Over 30 days late"] as const;
export function Payments() {
  const { orders, buyerName } = useApp();
  const [tab, setTab] = useState<"open" | "paid">("open");
  const [pay, setPay] = useState<{ o: Order; m: Milestone } | null>(null);
  const all = orders.filter((o) => !["draft", "cancelled"].includes(o.status)).flatMap((o) => o.milestones.map((m) => ({ o, m, st: milestoneStatus(m, TODAY) })));
  const open = all.filter((x) => x.st !== "paid").sort((a, b) => (a.m.dueDate ?? "9").localeCompare(b.m.dueDate ?? "9"));
  const rows = tab === "open" ? open : all.filter((x) => x.st === "paid");
  const ageing = new Map<Currency, number[]>();
  for (const { o, m } of open) {
    const late = m.dueDate ? diffDays(m.dueDate, TODAY) : 0;
    const row = ageing.get(o.currency) ?? [0, 0, 0];
    row[late <= 0 ? 0 : late <= 30 ? 1 : 2] += outstanding(m);
    ageing.set(o.currency, row);
  }
  return (
    <>
      <PageHeader title="Payments" sub="Money owed by buyers, next to how far each order has been produced"><Tabs label="Payments" value={tab} onChange={setTab} items={[["open", "Still owed"], ["paid", "Paid"]]} /></PageHeader>
      {tab === "open" && ageing.size > 0 && <Panel className="mb-6" flush title="Owed by age" sub="Each currency is kept separate"><div className="overflow-x-auto"><table className="w-full min-w-[520px]"><thead><tr><th className="th pl-5!">Currency</th>{AGES.map((a) => <th key={a} className="th text-right!">{a}</th>)}<th className="th pr-5! text-right!">Total</th></tr></thead><tbody>{[...ageing].map(([c, v]) => <tr key={c}><th scope="row" className="td pl-5! text-left font-medium">{c}</th>{v.map((x, i) => <td key={i} className={`td text-right ${i && x ? "font-medium text-danger-ink" : ""}`}>{x ? money(x, c) : "–"}</td>)}<td className="td pr-5! text-right font-semibold">{money(v[0] + v[1] + v[2], c)}</td></tr>)}</tbody></table></div></Panel>}
      <Panel flush>{!rows.length ? <Empty title={tab === "open" ? "Nothing is owed" : "No payments completed yet"} /> : <div className="relative overflow-x-auto"><table className="w-full min-w-[860px]">
        <thead><tr><th className="th pl-5!">Order</th><th className="th">Payment</th><th className="th">Due</th><th className="th">Status</th><th className="th text-right!">Produced</th><th className="th text-right!">Paid</th><th className="th text-right!">{tab === "open" ? "Owed" : "Amount"}</th>{tab === "open" && <th className="th pr-5!"><span className="sr-only">Action</span></th>}</tr></thead>
        <tbody>{rows.map(({ o, m, st }) => <tr key={m.id}><td className="td pl-5!"><Link href={`/orders/${o.id}?tab=payments`} className="font-medium hover:underline decoration-accent decoration-2 underline-offset-4">{o.code}</Link><span className="block text-[13px] text-muted">{buyerName(o.buyerId)}</span></td><td className="td">{m.label}</td><td className="td whitespace-nowrap">{fmtDate(m.dueDate)}</td><td className="td"><PayPill status={st} /></td><td className="td text-right">{producedPct(o)}%</td><td className="td text-right">{paidPct(o)}%</td><td className="td text-right font-medium">{money(tab === "open" ? outstanding(m) : m.amountMinor, o.currency)}</td>{tab === "open" && <td className="td pr-5! text-right"><Button onClick={() => setPay({ o, m })}>Record payment</Button></td>}</tr>)}</tbody>
      </table></div>}</Panel>
      {pay && <ReceiptModal order={pay.o} milestone={pay.m} onClose={() => setPay(null)} />}
    </>
  );
}
