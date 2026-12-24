"use client";

import { createOrderBody, type CustomerOption, type OrderDetailDto, type OrderStatusValue, type OrderSummaryDto, type ProgressEntryDto, type CompanyProfileDto } from "@exora/shared";
import Link from "next/link";
import { useState } from "react";
import { DataTable, EmptyState, ErrorState, SkeletonRows, StatusBadge, type Column } from "@/components/automation/kit";
import { Button, Field, Modal, PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, dateTime, relative, titleCase } from "@/lib/automation/format";
import { errorText, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import { money } from "@/lib/format";
import type { Currency } from "@/lib/types";
import { useAct, useGo } from "./shared";

const amount = (minor: number, currency: string) => money(minor, currency as Currency);

/** Orders saved in the database (not the demo orders in the Exora app). Creating one here starts the order workflows. */
export function OrdersPage() {
  const { can } = useSession();
  const go = useGo();
  const [adding, setAdding] = useState(false);
  const q = useQuery<OrderSummaryDto[]>("/orders", undefined, { poll: 30_000 });
  const cols: Column<OrderSummaryDto>[] = [
    { key: "code", header: "Order", cell: (o) => <span><span className="font-semibold">{o.code}</span><span className="block text-[12px] text-muted">{o.buyerPoNo}</span></span> },
    { key: "status", header: "Status", cell: (o) => <StatusBadge status={o.status} /> },
    { key: "customer", header: "Customer", cell: (o) => o.customerName },
    { key: "qty", header: "Pieces", hideBelow: "sm", cell: (o) => o.quantity.toLocaleString("en-US") },
    { key: "total", header: "Value", hideBelow: "md", cell: (o) => amount(o.totalAmountMinor, o.currency) },
    { key: "ship", header: "Ship by", hideBelow: "md", cell: (o) => o.requestedShipDate ?? dash },
  ];
  return (
    <>
      <PageHeader title="Orders" sub="Real orders and their production">{can("orders.write") && <Button variant="primary" onClick={() => setAdding(true)}>New order</Button>}</PageHeader>
      <Panel flush>
        <DataTable caption="Orders" columns={cols} rowKey={(o) => o.id} onRow={(o) => go(`/automation/orders/${o.id}`)}
          rows={{ items: q.data ?? [], loading: q.loading, error: q.error, reload: q.reload }}
          empty={<EmptyState title="No orders yet">Add your first order to start production tracking.</EmptyState>} />
      </Panel>
      {adding && <NewOrder onClose={() => setAdding(false)} onDone={(id) => go(`/automation/orders/${id}`)} />}
    </>
  );
}

const EMPTY = { customerId: "", newCustomer: "", buyerPoNo: "", description: "", quantity: "", lotSize: "500", unitPrice: "", currency: "USD", requestedShipDate: "", notes: "" };

function NewOrder({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const { can } = useSession();
  const customers = useQuery<CustomerOption[]>("/customers");
  const profile = useQuery<CompanyProfileDto>("/company/profile");
  const [f, setF] = useState(EMPTY), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const put = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    const adding = f.customerId === "new";
    // Checked with the server's own schema before anything is sent, so a new customer is not saved for an order that would be refused.
    const draft = {
      customerId: adding ? "00000000-0000-4000-8000-000000000000" : f.customerId, buyerPoNo: f.buyerPoNo, currency: f.currency,
      ...(f.requestedShipDate ? { requestedShipDate: f.requestedShipDate } : {}), ...(f.notes.trim() ? { notes: f.notes } : {}),
      lines: [{ description: f.description, quantity: Number(f.quantity), unitPriceMinor: Math.round(Number(f.unitPrice || 0) * 100), lotSize: Number(f.lotSize) }],
    };
    const check = createOrderBody.safeParse(draft);
    if (!f.customerId || (adding && !f.newCustomer.trim())) return setError("Choose a customer.");
    if (!check.success) { const i = check.error.issues[0]!; return setError(`${titleCase(String(i.path.at(-1) ?? "order"))}: ${i.message}`); }
    setBusy(true);
    try {
      let customerId = f.customerId;
      if (adding) {
        customerId = (await api.post<CustomerOption>("/customers", { name: f.newCustomer })).id;
        setF((x) => ({ ...x, customerId, newCustomer: "" }));
        customers.reload();
      }
      const o = await api.post<OrderDetailDto>("/orders", { ...draft, customerId });
      toast.ok(`${o.code} saved as a draft`);
      onDone(o.id);
    } catch (err) { setError(errorText(err)); setBusy(false); }
  };
  return (
    <Modal title="New order" onClose={onClose} wide>
      <form noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer">{(p) => <select {...p} value={f.customerId} onChange={put("customerId")}><option value="">Choose a customer</option>{customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}{can("customers.manage") && <option value="new">+ Add a customer</option>}</select>}</Field>
        {f.customerId === "new" && <Field label="New customer name">{(p) => <input {...p} value={f.newCustomer} onChange={put("newCustomer")} />}</Field>}
        <Field label="PO number">{(p) => <input {...p} value={f.buyerPoNo} onChange={put("buyerPoNo")} />}</Field>
        <Field label="Product">{(p) => <input {...p} value={f.description} onChange={put("description")} placeholder="Hand stitched match ball, size 5" />}</Field>
        <Field label="Quantity (pieces)">{(p) => <input {...p} inputMode="numeric" value={f.quantity} onChange={put("quantity")} />}</Field>
        <Field label="Lot size" hint="The quantity is split into lots of this size">{(p) => <input {...p} inputMode="numeric" value={f.lotSize} onChange={put("lotSize")} />}</Field>
        <Field label="Price per piece">{(p) => <input {...p} inputMode="decimal" value={f.unitPrice} onChange={put("unitPrice")} />}</Field>
        <Field label="Currency">{(p) => <select {...p} value={f.currency} onChange={put("currency")}>{["USD", "EUR", "GBP", "PKR"].map((c) => <option key={c}>{c}</option>)}</select>}</Field>
        <Field label="Ship by">{(p) => <input {...p} type="date" value={f.requestedShipDate} onChange={put("requestedShipDate")} />}</Field>
        {!!profile.data?.largestOrderQty && Number(f.quantity) > profile.data.largestOrderQty && <p role="status" className="text-[13px] font-semibold sm:col-span-2">This is more than the largest order you said you can take ({profile.data.largestOrderQty.toLocaleString("en-US")} pieces). You can still save it.</p>}
        <Field label="Notes">{(p) => <input {...p} value={f.notes} onChange={put("notes")} />}</Field>
        {error && <p role="alert" className="text-[13px] text-danger-ink sm:col-span-2">{error}</p>}
        <div className="flex justify-end gap-2 sm:col-span-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? "Saving…" : "Save draft"}</Button></div>
      </form>
    </Modal>
  );
}

const MOVE_LABEL: Partial<Record<OrderStatusValue, string>> = { confirmed: "Confirm", in_production: "Start production", ready_to_ship: "Mark ready to ship", shipped: "Mark shipped", closed: "Close", on_hold: "Put on hold", cancelled: "Cancel order" };

export function OrderPage({ id }: { id: string }) {
  const { can } = useSession();
  const act = useAct();
  const q = useQuery<OrderDetailDto>(`/orders/${encodeURIComponent(id)}`, undefined, { poll: 15_000 });
  const [busy, setBusy] = useState(false), [asking, setAsking] = useState<OrderStatusValue | null>(null);
  const o = q.data;
  if (q.error && !o) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!o) return <SkeletonRows />;
  const move = async (status: OrderStatusValue) => {
    setBusy(true);
    if (await act(() => api.post(`/orders/${o.id}/status`, { status }), `${o.code} is now ${titleCase(status).toLowerCase()}`)) q.reload();
    setBusy(false); setAsking(null);
  };
  return (
    <>
      <PageHeader title={o.code} sub={`${o.customerName} · PO ${o.buyerPoNo ?? "none"}`}>
        <StatusBadge status={o.status} />
        {can("orders.write") && o.nextStatuses.map((s) => <Button key={s} variant={s === "cancelled" ? "danger" : "secondary"} disabled={busy} onClick={() => (s === "cancelled" || s === "closed" ? setAsking(s) : move(s))}>{MOVE_LABEL[s] ?? titleCase(s)}</Button>)}
      </PageHeader>
      <p className="mb-4 text-muted"><Link href="/automation/orders" className="font-semibold hover:underline">All orders</Link> · {o.quantity.toLocaleString("en-US")} pieces · {amount(o.totalAmountMinor, o.currency)}{o.requestedShipDate ? ` · ship by ${o.requestedShipDate}` : ""}</p>
      {o.lines.map((l) => (
        <Panel key={l.id} title={l.description} sub={`${l.quantity.toLocaleString("en-US")} pieces in ${l.lots.length} ${l.lots.length === 1 ? "lot" : "lots"}`} className="mb-5" flush>
          <div className="overflow-x-auto"><table className="w-full min-w-[480px] text-[14px]">
            <caption className="sr-only">Production by stage</caption>
            <thead><tr>{["Stage", "Lots finished", "Pieces done", "Rejected"].map((h) => <th key={h} scope="col" className="th">{h}</th>)}</tr></thead>
            <tbody>{l.stages.map((s) => <tr key={s.name}><td className="td font-semibold">{s.name}</td><td className="td">{s.lotsDone} of {s.lots}</td><td className="td">{s.qtyDone.toLocaleString("en-US")}</td><td className="td">{s.qtyRejected.toLocaleString("en-US")}</td></tr>)}</tbody>
          </table></div>
        </Panel>
      ))}
      <Panel title="Production updates" sub="Sent from the floor. Photo reports are checked before they count as verified.">
        {o.progress.length ? <ul className="space-y-3">{o.progress.map((p) => <Entry key={p.id} p={p} reload={q.reload} />)}</ul> : <EmptyState title="Nothing yet">Updates appear here when workers report progress from the mobile app.</EmptyState>}
      </Panel>
      {asking && (
        <Modal title={`${MOVE_LABEL[asking]} ${o.code}?`} onClose={() => setAsking(null)}>
          <p className="mb-4 text-muted">This cannot be undone.</p>
          <div className="flex justify-end gap-2"><Button onClick={() => setAsking(null)}>Keep it</Button><Button variant="danger" disabled={busy} onClick={() => move(asking)}>{MOVE_LABEL[asking]}</Button></div>
        </Modal>
      )}
    </>
  );
}

function Entry({ p, reload }: { p: ProgressEntryDto; reload: () => void }) {
  const { can } = useSession();
  const act = useAct();
  const [photos, setPhotos] = useState<string[] | null>(null), [busy, setBusy] = useState(false), [reason, setReason] = useState<string | null>(null);
  const v = p.verification;
  const show = () => act(async () => {
    const files = await Promise.all(p.photoFileIds.map((f) => api.get<{ mime: string; base64: string }>(`/files/${f}`)));
    setPhotos(files.map((f) => `data:${f.mime};base64,${f.base64}`));
  }, "Photos loaded");
  const decide = async (path: "approve" | "reject", body: object) => {
    if (!v) return;
    setBusy(true);
    if (await act(() => api.post(`/approval-requests/${v.approvalId}/${path}`, body), path === "approve" ? "Verified" : "Rejected")) { setReason(null); reload(); }
    setBusy(false);
  };
  return (
    <li className="rounded-field bg-sunken p-3">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Lot {p.lotNo} · {p.stageName}: {p.kind === "complete" ? "stage finished" : `${p.qty.toLocaleString("en-US")} ${p.kind === "reject" ? "rejected" : "done"}`}</span>
        {v && <StatusBadge status={v.status} label={v.status === "approved" ? "Verified" : v.status === "pending" ? "Waiting for check" : undefined} />}
        <span className="text-[13px] text-muted" title={dateTime(p.occurredAt)}>{relative(p.occurredAt)}</span>
      </p>
      {p.note && <p className="mt-1 text-muted">{p.note}</p>}
      {v?.comment && <p className="mt-1 text-[13px] text-muted">Reviewer: {v.comment}</p>}
      {photos && <div className="mt-2 flex flex-wrap gap-2">{photos.map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element -- a data URL from our own API, nothing for the image optimiser to do
        <img key={i} src={src} alt={`Photo ${i + 1} for lot ${p.lotNo}`} className="max-h-48 rounded-field" />
      ))}</div>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {p.photoFileIds.length > 0 && !photos && <Button onClick={show}>Show {p.photoFileIds.length === 1 ? "photo" : `${p.photoFileIds.length} photos`}</Button>}
        {v?.status === "pending" && can("approvals.decide") && (reason === null
          ? <><Button variant="primary" disabled={busy} onClick={() => decide("approve", {})}>Verify</Button><Button disabled={busy} onClick={() => setReason("")}>Reject</Button></>
          : <><input aria-label="Why is it rejected?" placeholder="Why is it rejected?" className="field max-w-xs" value={reason} onChange={(e) => setReason(e.target.value)} />
              <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => decide("reject", { comment: reason.trim() })}>Reject</Button><Button onClick={() => setReason(null)}>Back</Button></>)}
      </div>
    </li>
  );
}
