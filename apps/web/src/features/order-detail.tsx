"use client";

import { Check, CircleX, Printer, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { btn, Button, Empty, Field, Meter, Modal, PageHeader, Panel, PayPill, RiskPill, StatusPill, Tabs } from "@/components/ui";
import { stageName, templateById, TODAY } from "@/lib/demo/catalog";
import { allLotsDone, applyProgress, canTransition, currentStageIndex, producedPct, remaining } from "@/lib/domain/orders";
import { milestoneStatus, orderTotal, outstanding, paidPct, received, unpaidBeforeShipment } from "@/lib/domain/payments";
import { buildChain, firstBroken } from "@/lib/domain/trace";
import { diffDays, fmtDate, fmtDateTime, fmtRange, money, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Lot, Milestone, Order, OrderStatus } from "@/lib/types";
import { ReceiptModal } from "./receipt-modal";
import { ReportRow } from "./reports";

type Tab = "lots" | "timeline" | "promise" | "payments" | "reports" | "trace";
const TABS: [Tab, string][] = [["lots", "Lots"], ["timeline", "Timeline"], ["promise", "Promise"], ["payments", "Payments"], ["reports", "Reports"], ["trace", "Trace"]];
const NEXT: { to: OrderStatus; label: string; from?: OrderStatus }[] = [
  { to: "confirmed", label: "Confirm order" }, { to: "in_production", label: "Resume production", from: "on_hold" },
  { to: "shipped", label: "Mark as shipped" }, { to: "closed", label: "Close order" },
];

export function OrderDetail({ id }: { id: string }) {
  const { orders, promises, buyerName, dispatch } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const o = orders.find((x) => x.id === id);
  const [ask, setAsk] = useState<OrderStatus | null>(null);
  if (!o) return <Panel flush><Empty title="Order not found"><p>Orders you add in this demo are cleared when the page reloads.</p><Link href="/orders" className="font-medium underline decoration-accent decoration-2 underline-offset-4">Back to orders</Link></Empty></Panel>;

  const tab = TABS.find(([k]) => k === params.get("tab"))?.[0] ?? "lots";
  const p = promises.get(o.id);
  const unpaid = unpaidBeforeShipment(o);
  const next = NEXT.find((n) => canTransition(o.status, n.to) && (!n.from || n.from === o.status));
  const closeBlocked = next?.to === "closed" && o.milestones.some((m) => outstanding(m) > 0);
  const go = (to: OrderStatus) => (to === "shipped" && unpaid > 0) || to === "on_hold" || to === "cancelled" ? setAsk(to) : dispatch({ type: "setStatus", orderId: o.id, to });

  return (
    <>
      <PageHeader title={<span className="flex flex-wrap items-center gap-x-3 gap-y-2">{o.code}<StatusPill status={o.status} />{p && <RiskPill risk={p.risk} />}</span>} sub={`${o.description}, for ${buyerName(o.buyerId)}`}>
        {canTransition(o.status, "cancelled") && <Button variant="danger" onClick={() => go("cancelled")}>Cancel order</Button>}
        {canTransition(o.status, "on_hold") && <Button onClick={() => go("on_hold")}>Put on hold</Button>}
        {o.lots.length > 0 && <Link href={`/orders/${o.id}/tags`} className={btn()}><Printer size={16} aria-hidden />QR tags</Link>}
        {next && <Button variant="primary" disabled={closeBlocked} title={closeBlocked ? "All payments must be settled first" : undefined} onClick={() => go(next.to)}>{next.label}</Button>}
      </PageHeader>

      <Steps o={o} />
      <dl className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-card bg-line lg:grid-cols-5 [&>div]:bg-surface [&>div]:px-5 [&>div]:py-3.5 [&_dd]:mt-0.5 [&_dd]:text-base [&_dd]:font-semibold [&_dt]:text-[13px] [&_dt]:text-muted">
        <div><dt>Expected ready</dt><dd>{p ? fmtRange(p.p50, p.p85) : "–"}</dd></div>
        <div><dt>{o.promisedShipDate ? "Promised" : "Requested"}</dt><dd>{fmtDate(o.promisedShipDate ?? o.requestedShipDate)}</dd></div>
        <div><dt>Quantity</dt><dd>{num(o.quantity)} in {plural(o.lots.length, "lot")}</dd></div>
        <div><dt>Value, {o.incoterm}</dt><dd>{money(orderTotal(o), o.currency)}</dd></div>
        <div className="max-lg:col-span-2"><dt>Produced / paid</dt><dd>{producedPct(o)}% / {paidPct(o)}%</dd></div>
      </dl>
      {o.notes && <p className="mb-6 rounded-card bg-warn-soft px-5 py-3 text-warn-ink">{o.notes}</p>}

      <div className="mb-4"><Tabs label="Order sections" value={tab} items={TABS} onChange={(t) => router.replace(`/orders/${o.id}?tab=${t}`, { scroll: false })} /></div>
      {tab === "lots" && <LotsTab o={o} />}
      {tab === "timeline" && <TimelineTab o={o} />}
      {tab === "promise" && <PromiseTab o={o} />}
      {tab === "payments" && <PaymentsTab o={o} />}
      {tab === "reports" && <ReportsTab o={o} />}
      {tab === "trace" && <TraceTab key={o.events.length} o={o} />}
      {ask && <StatusModal o={o} to={ask} unpaid={unpaid} onClose={() => setAsk(null)} />}
    </>
  );
}

const STEPS: [OrderStatus, string][] = [["draft", "Draft"], ["confirmed", "Confirmed"], ["in_production", "In production"], ["ready_to_ship", "Ready to ship"], ["shipped", "Shipped"], ["closed", "Closed"]];
/** The same steps as the pipeline board, with the current one marked. A paused or cancelled order says so instead. */
function Steps({ o }: { o: Order }) {
  const at = STEPS.findIndex(([k]) => k === o.status);
  const side = o.status === "on_hold" || o.status === "cancelled";
  // A held order was in production; show how far it had got.
  const reached = side ? (o.status === "on_hold" ? 2 : -1) : at;
  return (
    <nav aria-label="Order steps" className="rounded-card mb-4 bg-surface p-4">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-2">
        {STEPS.map(([k, label], i) => (
          <li key={k} aria-current={i === at ? "step" : undefined} className="flex items-center gap-2">
            <span className={`inline-flex min-h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold ${i === at ? "bg-primary text-on-primary" : i < reached || (i === reached && side) ? "bg-ok-soft text-ok-ink" : "bg-sunken text-muted"}`}>{i < reached ? <Check size={13} aria-hidden /> : null}{label}</span>
            {i < STEPS.length - 1 && <span aria-hidden className={`h-px w-4 ${i < reached ? "bg-ok" : "bg-fg/20"}`} />}
          </li>))}
        {side && <li className={`inline-flex min-h-8 items-center rounded-full px-3.5 text-[13px] font-semibold ${o.status === "on_hold" ? "bg-warn-soft text-warn-ink" : "bg-danger-soft text-danger-ink"}`}>{o.status === "on_hold" ? "On hold" : "Cancelled"}</li>}
      </ol>
    </nav>
  );
}

export function StatusModal({ o, to, unpaid, onClose }: { o: Order; to: OrderStatus; unpaid: number; onClose: () => void }) {
  const { dispatch } = useApp();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const ship = to === "shipped";
  return (
    <Modal title={ship ? "Ship before full payment?" : to === "on_hold" ? "Put order on hold" : "Cancel this order?"} onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!reason.trim()) return setError("Add a short reason. It goes in the order history."); dispatch({ type: "setStatus", orderId: o.id, to, reason: reason.trim() }); onClose(); }}>
        {ship && <p>{money(unpaid, o.currency)} was due before shipment and has not arrived.</p>}
        {to === "cancelled" && <p>A cancelled order cannot be reopened.</p>}
        <Field label="Reason" error={error}>{(p) => <input {...p} autoFocus value={reason} onChange={(e) => { setReason(e.target.value); setError(""); }} />}</Field>
        <Button type="submit" variant={ship || to === "on_hold" ? "primary" : "danger"}>{ship ? "Ship anyway" : to === "on_hold" ? "Put on hold" : "Cancel order"}</Button>
      </form>
    </Modal>
  );
}

function LotsTab({ o }: { o: Order }) {
  const { assigneeName } = useApp();
  const tpl = templateById(o.templateId);
  const [cell, setCell] = useState<{ lotId: string; code: string } | null>(null);
  const [bulk, setBulk] = useState(false);
  const editable = ["confirmed", "in_production"].includes(o.status);
  if (!o.lots.length) return <Panel flush><Empty title="No lots yet">Lots of 500 are made when you confirm this order.</Empty></Panel>;
  const lot = o.lots.find((l) => l.id === cell?.lotId);
  return (
    <Panel flush title="Lots by stage" sub={editable ? "Choose a cell to record progress or change who does the work." : "Progress can be recorded once the order is confirmed and running."} action={editable && <Button onClick={() => setBulk(true)}>Assign a stage</Button>}>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Lots by stage">
        <table className="w-full" style={{ minWidth: 130 + tpl.stages.length * 118 }}>
          <thead><tr><th className="th sticky left-0 z-10 bg-surface pl-5!">Lot</th>{tpl.stages.map((s) => <th key={s.code} className="th">{s.name}</th>)}</tr></thead>
          <tbody>{o.lots.map((l) => (
            <tr key={l.id}>
              <th scope="row" className="td sticky left-0 z-10 bg-surface pl-5! text-left font-medium whitespace-nowrap">Lot {l.lotNo}<span className="block text-[13px] font-normal text-muted">{num(l.quantity)}</span></th>
              {l.stages.map((s) => {
                const pct = s.qtyIn ? Math.floor(((s.qtyDone + s.qtyRejected) / s.qtyIn) * 100) : s.status === "done" ? 100 : 0;
                const who = assigneeName(s.assignee);
                return (
                  <td key={s.code} className="border-t border-line p-1">
                    <button type="button" disabled={!editable || s.status === "done"} onClick={() => setCell({ lotId: l.id, code: s.code })} title={who}
                      aria-label={`Lot ${l.lotNo}, ${stageName(s.code)}: ${s.status === "done" ? "done" : s.status === "pending" ? "pending" : `${pct}%`}, ${who}`}
                      className={`block w-full rounded-md px-2 py-1.5 text-left text-[13px] transition-colors enabled:hover:ring-1 enabled:hover:ring-primary ${s.status === "done" ? "text-ok-ink" : s.status === "in_progress" ? "bg-info-soft text-info-ink" : "text-muted"}`}>
                      <span className="flex items-center gap-1 font-medium">{s.status === "done" ? <><Check size={13} aria-hidden />{num(s.qtyDone)}</> : s.status === "in_progress" ? `${pct}%` : "Pending"}</span>
                      <span className="block max-w-[104px] truncate text-xs text-muted">{who}</span>
                    </button>
                  </td>);
              })}
            </tr>))}</tbody>
        </table>
      </div>
      {lot && cell && <CellModal o={o} lot={lot} code={cell.code} onClose={() => setCell(null)} />}
      {bulk && <BulkModal o={o} onClose={() => setBulk(false)} />}
    </Panel>
  );
}

function AssigneeSelect({ code, value, onChange, field }: { code: string; value: string; onChange: (v: string) => void; field: object }) {
  const { vendors, sections, } = useApp();
  return (
    <select {...field} value={value} onChange={(e) => onChange(e.target.value)}>
      <optgroup label="In-house">{sections.filter((s) => s.stageCodes.includes(code)).map((s) => <option key={s.id} value={`section:${s.id}`}>{s.name}</option>)}</optgroup>
      <optgroup label="Vendors">{vendors.filter((v) => v.capabilities.includes(code)).map((v) => <option key={v.id} value={`vendor:${v.id}`}>{v.name} ({Math.round(v.rateRatio * 100)}% speed)</option>)}</optgroup>
    </select>
  );
}
const parseAssignee = (v: string) => { const [type, id] = v.split(":"); return { type: type as "vendor" | "section", id }; };

export function CellModal({ o, lot, code, onClose }: { o: Order; lot: Lot; code: string; onClose: () => void }) {
  const { dispatch, assigneeName } = useApp();
  const i = lot.stages.findIndex((s) => s.code === code);
  const s = lot.stages[i];
  const isCurrent = currentStageIndex(lot) === i;
  const [done, setDone] = useState("");
  const [rej, setRej] = useState("");
  const [error, setError] = useState("");
  const [who, setWho] = useState(`${s.assignee.type}:${s.assignee.id}`);
  const save = (d: number, r: number) => {
    const res = applyProgress(lot, code, d, r);
    if ("error" in res) return setError(res.error);
    dispatch({ type: "progress", orderId: o.id, lotId: lot.id, code, done: d, rejected: r });
    onClose();
  };
  return (
    <Modal title={`Lot ${lot.lotNo}, ${stageName(code)}`} onClose={onClose}>
      <p className="mb-4 text-muted">{isCurrent ? `${num(remaining(s))} of ${num(s.qtyIn)} pieces left, with ${assigneeName(s.assignee)}` : `Waiting for ${stageName(lot.stages[currentStageIndex(lot)].code).toLowerCase()} to finish`}</p>
      {isCurrent && (
        <form noValidate onSubmit={(e) => { e.preventDefault(); save(Number(done || 0), Number(rej || 0)); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Done now" error={error}>{(p) => <input {...p} autoFocus inputMode="numeric" value={done} onChange={(e) => { setDone(e.target.value); setError(""); }} />}</Field>
            <Field label="Rejected now">{(p) => <input {...p} inputMode="numeric" value={rej} onChange={(e) => { setRej(e.target.value); setError(""); }} />}</Field>
          </div>
          <div className="mt-4 flex flex-wrap gap-2"><Button type="submit" variant="primary">Save progress</Button><Button onClick={() => save(remaining(s), 0)}>Finish all {num(remaining(s))}</Button></div>
        </form>
      )}
      <div className={isCurrent ? "mt-5 border-t border-line pt-5" : ""}>
        <Field label="Who does this stage">{(p) => <AssigneeSelect field={p} code={code} value={who} onChange={setWho} />}</Field>
        <Button className="mt-3" disabled={who === `${s.assignee.type}:${s.assignee.id}`} onClick={() => { dispatch({ type: "assign", orderId: o.id, code, lotIds: [lot.id], assignee: parseAssignee(who) }); onClose(); }}>Change assignment</Button>
      </div>
    </Modal>
  );
}

function BulkModal({ o, onClose }: { o: Order; onClose: () => void }) {
  const { dispatch, sections, vendors } = useApp();
  const open = templateById(o.templateId).stages.filter((t) => o.lots.some((l) => l.stages.find((s) => s.code === t.code)!.status !== "done"));
  const firstFor = (code: string) => { const sec = sections.find((s) => s.stageCodes.includes(code)); return sec ? `section:${sec.id}` : `vendor:${vendors.find((v) => v.capabilities.includes(code))?.id}`; };
  const start = open.find((t) => t.outsourceable)?.code ?? open[0]?.code ?? "";
  const [code, setCode] = useState(start);
  const [who, setWho] = useState(firstFor(start));
  const lots = o.lots.filter((l) => l.stages.find((s) => s.code === code)?.status !== "done");
  const [off, setOff] = useState<Set<string>>(new Set());
  const chosen = lots.filter((l) => !off.has(l.id));
  return (
    <Modal title="Assign a stage" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); dispatch({ type: "assign", orderId: o.id, code, lotIds: chosen.map((l) => l.id), assignee: parseAssignee(who) }); onClose(); }}>
        <Field label="Stage">{(p) => <select {...p} value={code} onChange={(e) => { setCode(e.target.value); setWho(firstFor(e.target.value)); setOff(new Set()); }}>{open.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select>}</Field>
        <Field label="Give it to" hint="The delivery promise updates as soon as you save.">{(p) => <AssigneeSelect field={p} code={code} value={who} onChange={setWho} />}</Field>
        <fieldset><legend className="mb-1.5 text-[13px] font-medium">Lots</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">{lots.map((l) => <label key={l.id} className="flex min-h-8 items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={!off.has(l.id)} onChange={() => setOff((x) => { const n = new Set(x); if (!n.delete(l.id)) n.add(l.id); return n; })} />Lot {l.lotNo}</label>)}</div></fieldset>
        <Button type="submit" variant="primary" disabled={!chosen.length}>Assign {plural(chosen.length, "lot")}</Button>
      </form>
    </Modal>
  );
}

function TimelineTab({ o }: { o: Order }) {
  const { issues, dispatch } = useApp();
  const open = issues.filter((i) => i.orderId === o.id && i.status === "open");
  return (
    <div className="space-y-6">
      {open.length > 0 && <Panel title="Open issues" flush><ul>{open.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3"><span><span className="block font-medium">{i.description}</span><span className="block text-[13px] text-muted">{i.reportedBy}, {fmtDateTime(i.reportedAt)}{i.delayDays ? `. Adds ${plural(i.delayDays, "day")} to the promise` : ""}</span></span><Button onClick={() => dispatch({ type: "resolveIssue", issueId: i.id })}>Mark resolved</Button></li>))}</ul></Panel>}
      <Panel title="Timeline" sub="Newest first. Entries are never edited or removed." flush>
        <ol>{[...o.events].reverse().map((e) => <li key={e.seq} className="grid gap-x-4 border-t border-line px-5 py-2.5 sm:grid-cols-[120px_1fr]"><span className="text-[13px] text-muted tabular-nums">{fmtDateTime(e.at)}</span><span>{e.text}<span className="block text-[13px] text-muted">{e.actor}</span></span></li>)}</ol>
      </Panel>
    </div>
  );
}

function PromiseTab({ o }: { o: Order }) {
  const { promises, assigneeName } = useApp();
  const p = promises.get(o.id);
  if (!p) return <Panel flush><Empty title="No live promise">{o.status === "draft" ? "Confirm the order to get a promise date." : "This order has left production."}</Empty></Panel>;
  const gap = diffDays(p.p85, o.promisedShipDate ?? o.requestedShipDate);
  const pace = p.critical && Math.round(p.critical.rateRatio * 100);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Panel title="Expected dates">
        <dl className="space-y-3">
          {([["Even chance (P50)", fmtDate(p.p50)], ["Safe date (P85)", fmtDate(p.p85)], [o.promisedShipDate ? "Promised to buyer" : "Requested by buyer", fmtDate(o.promisedShipDate ?? o.requestedShipDate)], ["Room on the safe date", gap >= 0 ? `${plural(gap, "day")} spare` : `${plural(-gap, "day")} short`]]).map(([k, v]) => <div key={k} className="flex justify-between gap-4 border-b border-line pb-3 last:border-0 last:pb-0"><dt className="text-muted">{k}</dt><dd className="font-semibold">{v}</dd></div>)}
        </dl>
      </Panel>
      <Panel title="What decides the date">
        <ul className="space-y-3">
          {p.critical ? <li><b className="font-semibold">{p.critical.stageName}</b> at {assigneeName(p.critical.assignee)} takes the most time on the longest path{pace !== 100 ? `, at ${pace}% of usual speed` : ""}.</li> : <li>All lots are packed. Only dispatch is left.</li>}
          {p.issueDelayDays > 0 && <li>Open issues add {plural(p.issueDelayDays, "working day")}.</li>}
          <li>{producedPct(o)}% of the work is finished.</li>
          <li className="text-[13px] text-muted">Sundays are off. The safe date is the even-chance date plus a fixed buffer, until vendor history is available.</li>
        </ul>
        {p.critical && !allLotsDone(o) && <Link href={`/orders/${o.id}?tab=lots`} className={`${btn()} mt-4`}>Move lots to someone else</Link>}
      </Panel>
    </div>
  );
}

function PaymentsTab({ o }: { o: Order }) {
  const [m, setM] = useState<Milestone | null>(null);
  const made = producedPct(o), paid = paidPct(o);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
      <Panel title={`Payments, ${o.paymentTerms}`} flush>
        <ul>{o.milestones.map((x) => (
          <li key={x.id} className="border-t border-line px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><p className="flex flex-wrap items-center gap-2 font-medium">{x.label}<PayPill status={milestoneStatus(x, TODAY)} /></p><p className="text-[13px] text-muted">{o.status === "draft" ? "Date set on confirmation" : `Due ${fmtDate(x.dueDate)}`}{x.beforeShipment ? ", before shipment" : ", after shipment"}</p></div>
              <div className="flex items-center gap-4"><p className="text-right tabular-nums"><span className="font-semibold">{money(x.amountMinor, o.currency)}</span>{received(x) > 0 && outstanding(x) > 0 && <span className="block text-[13px] text-muted">{money(outstanding(x), o.currency)} owed</span>}</p>{outstanding(x) > 0 && !["draft", "cancelled"].includes(o.status) && <Button onClick={() => setM(x)}>Record payment</Button>}</div>
            </div>
            {x.receipts.map((r) => <p key={r.id} className="mt-2 text-[13px] text-muted">{money(r.amountMinor, o.currency)} received {fmtDate(r.receivedAt)}{r.reference && `, ${r.reference}`}</p>)}
          </li>))}</ul>
      </Panel>
      <Panel title="Produced and paid">
        <div className="space-y-3"><div><p className="mb-1 flex justify-between"><span>Produced</span><b>{made}%</b></p><Meter value={made} label="Produced" /></div><div><p className="mb-1 flex justify-between"><span>Paid</span><b>{paid}%</b></p><Meter value={paid} tone="chart-2" label="Paid" /></div></div>
      </Panel>
      {m && <ReceiptModal order={o} milestone={m} onClose={() => setM(null)} />}
    </div>
  );
}

function ReportsTab({ o }: { o: Order }) {
  const { reports } = useApp();
  const rows = reports.filter((r) => r.orderId === o.id);
  return <Panel flush>{rows.length ? <ul className="[&>li:first-child]:border-t-0">{rows.map((r) => <ReportRow key={r.id} r={r} href="/reports?tab=buyer" />)}</ul> : <Empty title="No reports yet">A report is drafted each time a lot finishes a stage.</Empty>}</Panel>;
}

function TraceTab({ o }: { o: Order }) {
  const [hashes, setHashes] = useState<string[]>([]);
  const [result, setResult] = useState<{ broken: number | null; tampered: boolean } | null>(null);
  useEffect(() => { let on = true; buildChain(o.events).then((h) => { if (on) setHashes(h); }); return () => { on = false; }; }, [o.events]);
  const verify = async (tampered: boolean) => {
    const events = tampered ? o.events.map((e, i) => (i === Math.floor(o.events.length / 2) ? { ...e, text: `${e.text} (edited)` } : e)) : o.events;
    setResult({ tampered, broken: await firstBroken(events, hashes) });
  };
  return (
    <Panel flush title="Trace record" sub="Every event is sealed with the one before it, so a later edit shows." action={<div className="flex flex-wrap gap-2"><Button onClick={() => verify(true)} disabled={!hashes.length}>Try with an edited event</Button><Button variant="primary" onClick={() => verify(false)} disabled={!hashes.length}><ShieldCheck size={16} aria-hidden />Verify history</Button></div>}>
      <div role="status">{result && (result.broken === null
        ? <p className="mx-5 mb-4 flex items-center gap-2 rounded-field bg-ok-soft px-4 py-2.5 text-ok-ink"><Check size={16} aria-hidden />{plural(o.events.length, "event")} verified, unchanged since recorded</p>
        : <p className="mx-5 mb-4 flex items-center gap-2 rounded-field bg-danger-soft px-4 py-2.5 text-danger-ink"><CircleX size={16} aria-hidden />Check failed at event {result.broken}.{result.tampered && " This was a test on a copy, the real record is unchanged."}</p>)}</div>
      <ol>{o.events.map((e, i) => <li key={e.seq} className="grid grid-cols-[32px_minmax(0,1fr)] items-baseline gap-x-3 border-t border-line px-5 py-2 sm:grid-cols-[32px_minmax(0,1fr)_auto]"><span className="text-[13px] text-muted tabular-nums">{e.seq}</span><span>{e.text}</span><code className="font-mono text-xs text-muted max-sm:col-start-2">{hashes[i]?.slice(0, 12) ?? "…"}</code></li>)}</ol>
    </Panel>
  );
}
