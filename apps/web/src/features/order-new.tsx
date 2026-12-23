"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button, Field, PageHeader, Panel, Pill, Tabs } from "@/components/ui";
import { templateById, templates, TODAY } from "@/lib/demo/catalog";
import { extractOrder } from "@/lib/domain/intake";
import { splitIntoLots } from "@/lib/domain/orders";
import { buildMilestones, PAYMENT_TERMS } from "@/lib/domain/payments";
import { addDays, fmtDate, getRegional, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Currency, Incoterm } from "@/lib/types";

const EMPTY = { buyerId: "", buyerPoNo: "", templateId: "fb-hand", description: "", quantity: "", lotSize: "500", unitPrice: "", currency: "USD", incoterm: "FOB", paymentTerms: "TT 30/70", requestedShipDate: "", notes: "" };
type Form = typeof EMPTY;
const SAMPLE = "Hi Usman, please book PO NB-88120: 3,500 pcs hand stitched match balls size 5, €9.40 each FOB Karachi. We need them shipped by 20 March. Thanks, Jonas";

export function NewOrder() {
  const { buyers, dispatch } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const asked = params.get("buyer");
  const [mode, setMode] = useState<"form" | "paste">(() => (params.get("paste") ? "paste" : "form"));
  const [f, setF] = useState<Form>(() => ({
    ...EMPTY, currency: getRegional().currency, buyerId: buyers.some((b) => b.id === asked) ? asked! : "",
    paymentTerms: buyers.find((b) => b.id === asked)?.paymentTerms ?? EMPTY.paymentTerms, incoterm: buyers.find((b) => b.id === asked)?.incoterm ?? EMPTY.incoterm,
    // Values handed over by the order planner.
    templateId: templates.find((t) => t.id === params.get("template"))?.id ?? EMPTY.templateId, quantity: params.get("quantity") ?? "",
    lotSize: params.get("lot") ?? EMPTY.lotSize, requestedShipDate: /^\d{4}-\d\d-\d\d$/.test(params.get("date") ?? "") ? params.get("date")! : "",
  }));
  const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const [text, setText] = useState("");
  const [check, setCheck] = useState<Set<string>>(new Set());
  const [found, setFound] = useState<number | null>(null);
  const put = (k: keyof Form, v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined }));
    setCheck((c) => { const n = new Set(c); n.delete(k); return n; });
  };
  const qty = Number(f.quantity), lot = Number(f.lotSize);
  const priceMinor = Math.round(Number(f.unitPrice) * 100);
  const lots = splitIntoLots(qty, lot);
  const total = qty > 0 && priceMinor > 0 ? qty * priceMinor : 0;
  const cur = f.currency as Currency;

  const read = () => {
    const d = extractOrder(text, TODAY);
    // A product outside this exporter's line cannot be ordered here.
    if (d.templateId && !templates.some((t) => t.id === d.templateId!.value)) delete d.templateId;
    const next: Form = { ...f };
    const low = new Set<string>();
    const take = (k: keyof Form, x?: { value: string | number; confidence: string }) => { if (x) { next[k] = String(x.value); if (x.confidence === "low") low.add(k); } };
    take("buyerPoNo", d.buyerPoNo); take("quantity", d.quantity); take("unitPrice", d.unitPrice); take("currency", d.currency);
    take("requestedShipDate", d.requestedShipDate); take("templateId", d.templateId); take("incoterm", d.incoterm);
    setF(next); setCheck(low); setErrors({}); setFound(Object.keys(d).length);
  };
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const er: typeof errors = {};
    if (!f.buyerId) er.buyerId = "Choose a customer.";
    if (!f.buyerPoNo.trim()) er.buyerPoNo = "Enter the buyer’s PO number.";
    if (!f.description.trim()) er.description = "Describe the product.";
    if (!Number.isInteger(qty) || qty < 1 || qty > 1_000_000) er.quantity = "Enter a whole number from 1 to 1,000,000.";
    if (!Number.isInteger(lot) || lot < 1) er.lotSize = "Enter a lot size of 1 or more.";
    else if (lots.length > 60) er.lotSize = `That makes ${num(lots.length)} lots. Use a larger size, 60 lots at most.`;
    if (!(priceMinor > 0)) er.unitPrice = "Enter a price above zero.";
    if (!f.requestedShipDate) er.requestedShipDate = "Choose a ship date.";
    else if (f.requestedShipDate <= TODAY) er.requestedShipDate = "Choose a date after today.";
    setErrors(er);
    if (Object.keys(er).length) {
      const form = e.currentTarget;
      setTimeout(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
      return;
    }
    const id = crypto.randomUUID();
    dispatch({ type: "createOrder", id, order: { ...f, buyerPoNo: f.buyerPoNo.trim(), description: f.description.trim(), quantity: qty, lotSize: lot, unitPriceMinor: priceMinor, currency: cur, incoterm: f.incoterm as Incoterm } });
    router.push(`/orders/${id}`);
  };
  const hint = (k: keyof Form, other?: string) => (check.has(k) ? <span className="font-medium text-warn-ink">Please check this value</span> : other);
  const amber = (k: keyof Form) => (check.has(k) ? { style: { borderColor: "var(--warn)", borderWidth: 2 } } : {});

  return (
    <>
      <PageHeader title="New order" sub="Saved as a draft. The delivery promise is set when you confirm it."><Tabs label="How to enter the order" value={mode} onChange={setMode} items={[["form", "Fill in the form"], ["paste", "Paste a message"]]} /></PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <form noValidate onSubmit={submit} className="space-y-6 max-lg:order-2">
          <Panel title="Order">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Customer" error={errors.buyerId}>{(p) => <select {...p} value={f.buyerId} onChange={(e) => { const b = buyers.find((x) => x.id === e.target.value); setF((c) => ({ ...c, buyerId: e.target.value, paymentTerms: b?.paymentTerms ?? c.paymentTerms, incoterm: b?.incoterm ?? c.incoterm })); }}><option value="">Choose a customer</option>{buyers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
              <Field label="PO number" error={errors.buyerPoNo} hint={hint("buyerPoNo")}>{(p) => <input {...p} {...amber("buyerPoNo")} value={f.buyerPoNo} onChange={(e) => put("buyerPoNo", e.target.value)} />}</Field>
              <Field label="Product type" hint={hint("templateId", `${templateById(f.templateId).stages.length} stages`)}>{(p) => <select {...p} {...amber("templateId")} value={f.templateId} onChange={(e) => put("templateId", e.target.value)}>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field>
              <Field label="Description" error={errors.description} hint="Size, colour, material">{(p) => <input {...p} value={f.description} onChange={(e) => put("description", e.target.value)} />}</Field>
              <Field label="Quantity" error={errors.quantity} hint={hint("quantity")}>{(p) => <input {...p} {...amber("quantity")} inputMode="numeric" value={f.quantity} onChange={(e) => put("quantity", e.target.value)} />}</Field>
              <Field label="Pieces per lot" error={errors.lotSize}>{(p) => <input {...p} inputMode="numeric" value={f.lotSize} onChange={(e) => put("lotSize", e.target.value)} />}</Field>
            </div>
          </Panel>
          <Panel title="Price and delivery">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Unit price" error={errors.unitPrice} hint={hint("unitPrice")}>{(p) => <input {...p} {...amber("unitPrice")} inputMode="decimal" value={f.unitPrice} onChange={(e) => put("unitPrice", e.target.value)} />}</Field>
              <Field label="Currency">{(p) => <select {...p} value={f.currency} onChange={(e) => put("currency", e.target.value)}>{["USD", "EUR", "GBP"].map((c) => <option key={c}>{c}</option>)}</select>}</Field>
              <Field label="Payment terms">{(p) => <select {...p} value={f.paymentTerms} onChange={(e) => put("paymentTerms", e.target.value)}>{Object.keys(PAYMENT_TERMS).map((c) => <option key={c}>{c}</option>)}</select>}</Field>
              <Field label="Incoterm">{(p) => <select {...p} value={f.incoterm} onChange={(e) => put("incoterm", e.target.value)}>{["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"].map((c) => <option key={c}>{c}</option>)}</select>}</Field>
              <Field label="Requested ship date" error={errors.requestedShipDate} hint={hint("requestedShipDate")}>{(p) => <input {...p} {...amber("requestedShipDate")} type="date" min={addDays(TODAY, 1)} value={f.requestedShipDate} onChange={(e) => put("requestedShipDate", e.target.value)} />}</Field>
              <div className="sm:col-span-2"><Field label="Notes (optional)">{(p) => <textarea {...p} rows={3} value={f.notes} onChange={(e) => put("notes", e.target.value)} />}</Field></div>
            </div>
          </Panel>
          <div className="flex gap-2"><Button type="submit" variant="primary">Save draft order</Button><Button onClick={() => router.push("/orders")}>Cancel</Button></div>
        </form>
        <div className="space-y-6 max-lg:order-1 lg:sticky lg:top-21">
          {mode === "paste" && (
            <Panel title="Paste a message" sub="From WhatsApp or email. Found values go into the form for you to check.">
              <label htmlFor="msg" className="sr-only">Message from the buyer</label>
              <textarea id="msg" rows={7} className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the buyer’s message here" />
              <div className="mt-3 flex flex-wrap items-center gap-2"><Button variant="primary" disabled={!text.trim()} onClick={read}>Read message</Button><Button variant="ghost" onClick={() => setText(SAMPLE)}>Use an example</Button></div>
              <p role="status" className="mt-3 text-[13px]">{found === null ? "" : found === 0 ? "No order details found. Fill in the form by hand." : `${plural(found, "value")} filled in.${check.size ? ` Check the ${plural(check.size, "field")} outlined in amber.` : ""} Choose the customer and add a description.`}</p>
              <p className="mt-2 text-[13px] text-muted">This demo uses simple text matching. The AI reader connects here once the API is built.</p>
            </Panel>
          )}
          <Panel title="What this creates">
            <dl className="space-y-3">
              <div><dt className="text-[13px] text-muted">Order value</dt><dd className="text-2xl font-semibold">{total ? money(total, cur) : "–"}</dd></div>
              <div><dt className="text-[13px] text-muted">Lots</dt><dd>{lots.length ? `${plural(lots.length, "lot")} of ${num(lot)}${lots.at(-1) !== lot ? `, last one ${num(lots.at(-1)!)}` : ""}` : "Enter a quantity and lot size"}</dd></div>
              <div><dt className="text-[13px] text-muted">Payments</dt><dd>{total && f.requestedShipDate ? <ul>{buildMilestones(f.paymentTerms, total, TODAY, f.requestedShipDate, "p").map((m) => <li key={m.id} className="flex justify-between gap-3"><span>{m.label}, {fmtDate(m.dueDate)}</span><span className="tabular-nums">{money(m.amountMinor, cur)}</span></li>)}</ul> : f.paymentTerms}</dd></div>
              <div><dt className="mb-1.5 text-[13px] text-muted">Stages</dt><dd className="flex flex-wrap gap-1.5">{templateById(f.templateId).stages.map((s) => <Pill key={s.code} tone="muted">{s.name}</Pill>)}</dd></div>
            </dl>
          </Panel>
        </div>
      </div>
    </>
  );
}
