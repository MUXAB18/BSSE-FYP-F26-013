"use client";

import { useState } from "react";
import { Button, Field, Modal } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { outstanding } from "@/lib/domain/payments";
import { money } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Milestone, Order } from "@/lib/types";

export function ReceiptModal({ order, milestone, onClose }: { order: Order; milestone: Milestone; onClose: () => void }) {
  const { dispatch } = useApp();
  const left = outstanding(milestone);
  const [amount, setAmount] = useState((left / 100).toFixed(2));
  const [date, setDate] = useState(TODAY);
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  return (
    <Modal title={`Record payment, ${milestone.label}`} onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        const minor = Math.round(Number(amount.replace(/,/g, "")) * 100);
        if (!(minor > 0)) return setError("Enter an amount above zero.");
        if (minor > left) return setError(`Only ${money(left, order.currency)} is still owed on this payment.`);
        dispatch({ type: "receipt", orderId: order.id, milestoneId: milestone.id, amountMinor: minor, receivedAt: date || TODAY, reference: reference.trim() });
        onClose();
      }}>
        <p className="text-muted">{order.code}. {money(left, order.currency)} still owed.</p>
        <Field label={`Amount received (${order.currency})`} error={error}>{(p) => <input {...p} autoFocus inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setError(""); }} />}</Field>
        <Field label="Date received">{(p) => <input {...p} type="date" max={TODAY} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Bank reference (optional)">{(p) => <input {...p} value={reference} onChange={(e) => setReference(e.target.value)} />}</Field>
        <Button type="submit" variant="primary">Record payment</Button>
      </form>
    </Modal>
  );
}
