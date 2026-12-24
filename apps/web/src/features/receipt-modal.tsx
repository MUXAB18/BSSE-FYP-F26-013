"use client";

import { Check, PartyPopper } from "lucide-react";
import { useState } from "react";
import { Button, Field, Modal } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { outstanding, received } from "@/lib/domain/payments";
import { money } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Milestone, Order } from "@/lib/types";

const chip = (on: boolean) => `min-h-9 rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap transition-colors ${on ? "bg-primary text-on-primary" : "bg-sunken text-muted hover:text-fg"}`;
const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Records money received. One tap fills the usual amounts and dates, and the bar shows what it will leave owing before saving. */
export function ReceiptModal({ order, milestone, onClose }: { order: Order; milestone: Milestone; onClose: () => void }) {
  const { dispatch } = useApp();
  const left = outstanding(milestone), had = received(milestone), total = milestone.amountMinor;
  const [amount, setAmount] = useState((left / 100).toFixed(2));
  const [date, setDate] = useState(TODAY);
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const cur = order.currency;
  const minor = Math.round(Number(amount.replace(/,/g, "")) * 100) || 0;
  const over = minor > left;
  const after = Math.max(0, left - Math.max(0, minor));
  const pct = (n: number) => (total ? Math.min(100, (n / total) * 100) : 0);
  const fill = (n: number) => { setAmount((n / 100).toFixed(2)); setError(""); };
  const amounts: [string, number][] = [["Full amount", left], ["Half", Math.round(left / 2)], ["Quarter", Math.round(left / 4)]];
  const dates: [string, string][] = [["Today", TODAY], ["Yesterday", dayBefore(TODAY)]];
  return (
    <Modal title="Record payment" onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        if (!(minor > 0)) return setError("Enter an amount above zero.");
        if (over) return setError(`Only ${money(left, cur)} is still owed on this payment.`);
        dispatch({ type: "receipt", orderId: order.id, milestoneId: milestone.id, amountMinor: minor, receivedAt: date || TODAY, reference: reference.trim() });
        onClose();
      }}>
        <div className="rounded-[18px] bg-sunken p-4">
          <p className="text-[12px] text-muted">{order.code} · {milestone.label}</p>
          <p className="mt-0.5 text-[26px] leading-tight font-bold tabular-nums">{money(left, cur)} <span className="text-[13px] font-medium text-muted">still owed</span></p>
          <div aria-hidden className="mt-3 flex h-2 overflow-hidden rounded-full bg-fg/10">
            <div className="bg-ok" style={{ width: `${pct(had)}%` }} />
            <div className="bg-ok/50 transition-[width] duration-300" style={{ width: `${pct(over ? 0 : Math.max(0, minor))}%` }} />
          </div>
          <p role="status" className={`mt-2 flex items-center gap-1.5 text-[13px] font-semibold ${over ? "text-danger-ink" : after === 0 ? "text-ok-ink" : "text-muted"}`}>
            {over ? `That is ${money(minor - left, cur)} more than is owed` : after === 0 ? <><PartyPopper size={14} aria-hidden />This pays it off in full</> : `${money(after, cur)} will still be owed`}
          </p>
        </div>

        <div>
          <Field label={`Amount received (${cur})`} error={error}>{(p) => <input {...p} className={`${p.className} !min-h-14 text-[24px] font-semibold tabular-nums`} autoFocus inputMode="decimal" value={amount} onFocus={(e) => e.target.select()} onChange={(e) => { setAmount(e.target.value); setError(""); }} />}</Field>
          <div role="group" aria-label="Quick amounts" className="mt-2 flex flex-wrap gap-2">{amounts.map(([name, n]) => <button key={name} type="button" aria-pressed={minor === n} onClick={() => fill(n)} className={chip(minor === n)}>{name}</button>)}</div>
        </div>

        <div>
          <p className="mb-1.5 text-[13px] font-medium">Date received</p>
          <div className="flex flex-wrap items-center gap-2">
            {dates.map(([name, d]) => <button key={name} type="button" aria-pressed={date === d} onClick={() => setDate(d)} className={chip(date === d)}>{name}</button>)}
            <label className="flex-1"><span className="sr-only">Another date</span><input type="date" max={TODAY} value={date} onChange={(e) => setDate(e.target.value)} className="field" /></label>
          </div>
        </div>

        <Field label="Bank reference (optional)" hint="The code on the bank slip, so you can find this payment later.">{(p) => <input {...p} placeholder="e.g. TT-72275" value={reference} onChange={(e) => setReference(e.target.value)} />}</Field>

        <Button type="submit" variant="primary" className="flex min-h-12 w-full items-center justify-center gap-2"><Check size={17} aria-hidden />{minor > 0 && !over ? `Record ${money(minor, cur)}` : "Record payment"}</Button>
      </form>
    </Modal>
  );
}
