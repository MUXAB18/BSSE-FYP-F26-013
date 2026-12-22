"use client";

import { Check, Clock, Cog, Inbox, PackageX, Plus, Scale, ShieldAlert, Users, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Avatar, Button, chip, Empty, Field, Modal, PageHeader, Tabs } from "@/components/ui";
import { Chip, MiniCard } from "./dashboard-overview";
import { isActive } from "@/lib/domain/orders";
import { fmtDateTime, plural } from "@/lib/format";
import { nowIso, useApp } from "@/lib/store";
import type { Issue } from "@/lib/types";

const KINDS: Record<Issue["kind"], [string, LucideIcon]> = {
  labour: ["Workers", Users], machine: ["Machine", Cog], material: ["Material", PackageX], quality: ["Quality", ShieldAlert], count_mismatch: ["Counts do not match", Scale],
};
const SEVERITY = { high: ["danger", "High"], medium: ["warn", "Medium"], low: ["muted", "Low"] } as const;

const PRIORITY = { high: ["bg-danger-soft text-danger-ink", "bg-danger"], medium: ["bg-warn-soft text-warn-ink", "bg-amber"], low: ["bg-sunken text-muted", "bg-field"] } as const;

export function Issues() {
  const { issues, orders, promises, dispatch } = useApp();
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const [kind, setKind] = useState<Issue["kind"] | "">("");
  const router = useRouter();
  const add = useSearchParams().get("new") === "1";
  const setAdd = (on: boolean) => router.replace(on ? "/issues?new=1" : "/issues", { scroll: false });
  const open = issues.filter((i) => i.status === "open");
  const rank = { high: 0, medium: 1, low: 2 };
  const rows = issues.filter((i) => i.status === tab && (!kind || i.kind === kind)).sort((a, b) => rank[a.severity] - rank[b.severity] || b.reportedAt.localeCompare(a.reportedAt));
  const maxDelay = Math.max(...issues.map((i) => i.delayDays), 1);
  const byKind = (Object.keys(KINDS) as Issue["kind"][]).map((k) => ({ k, n: open.filter((i) => i.kind === k).length }));
  const people = [...new Set(issues.map((i) => i.reportedBy))].map((name) => ({ name, n: open.filter((i) => i.reportedBy === name).length, all: issues.filter((i) => i.reportedBy === name).length }));
  const orderCount = new Set(open.map((i) => i.orderId)).size;
  return (
    <>
      <PageHeader title="Issues" sub={`${open.length} open · ${open.filter((i) => i.severity === "high").length} high severity`} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs label="Issues" value={tab} onChange={setTab} items={[["open", "Open"], ["resolved", "Resolved"]]} />
        <div className="flex flex-wrap items-center gap-2">
          {(Object.keys(KINDS) as Issue["kind"][]).map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(kind === k ? "" : k)} className={chip(kind === k)}>{KINDS[k][0]}</button>)}
          <Button variant="primary" onClick={() => setAdd(true)}><Plus size={15} aria-hidden />New issue</Button>
        </div>
      </div>
      <div className="tile-row mb-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MiniCard icon={Inbox} label="Open issues" value={String(open.length)} chip={<Chip tone={open.some((i) => i.severity === "high") ? "danger" : "ok"}>{open.filter((i) => i.severity === "high").length} high</Chip>} href="/issues" visual={<span aria-hidden className="flex h-10 items-end gap-[3px]">{open.slice(0, 16).map((i) => <span key={i.id} className="w-[3px] rounded-full bg-fg last:bg-fg [&:not(:last-child)]:bg-fg/30" style={{ height: `${Math.max((i.delayDays / maxDelay) * 100, 14)}%` }} />)}</span>} />
        <MiniCard icon={Clock} label="Working days lost" value={String(open.reduce((t, i) => t + i.delayDays, 0))} chip={<Chip tone="warn">{plural(orderCount, "order")}</Chip>} href="/orders?risk=at_risk" visual={<span aria-hidden className="flex flex-col items-end gap-1">{open.slice(0, 4).map((i) => <span key={i.id} className="h-[3px] rounded-full bg-fg/40" style={{ width: `${Math.max(i.delayDays * 8, 10)}px` }} />)}</span>} />
        <MiniCard icon={Check} label="Resolved" value={String(issues.length - open.length)} chip={<Chip tone="ok">in the history</Chip>} href="/issues" visual={<span aria-hidden className="grid grid-cols-6 gap-[3px]">{issues.slice(0, 18).map((i) => <span key={i.id} className={`h-[7px] w-[7px] rounded-full ${i.status === "resolved" ? "bg-fg" : "bg-fg/25"}`} />)}</span>} />
        <MiniCard icon={ShieldAlert} label="Biggest cause" value={[...byKind].sort((a, b) => b.n - a.n)[0]?.n ? KINDS[[...byKind].sort((a, b) => b.n - a.n)[0].k][0] : "None"} chip={<Chip tone="muted">open now</Chip>} href="/issues" visual={<span aria-hidden />} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-labelledby="queue" className="rounded-card bg-surface p-5">
          <div className="mb-3 flex items-baseline gap-2"><h2 id="queue" className="text-[15px] font-semibold">Issue queue</h2><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{rows.length}</span></div>
          {!rows.length ? <Empty title={tab === "open" ? "No open issues here" : "No resolved issues here"}>{kind ? "Try another kind of issue." : "Problems reported by your team show up here."}</Empty> : (
            <div className="overflow-x-auto"><table className="w-full min-w-[760px]">
              <thead><tr>{["Issue", "Priority", "Status", "Delay", "Reported by", "When", ""].map((h, i) => <th key={i} className="th px-2! text-[11px]! tracking-wide uppercase">{h}</th>)}</tr></thead>
              <tbody>{rows.map((i, n) => { const o = orders.find((x) => x.id === i.orderId); const p = promises.get(i.orderId); const [label, Icon] = KINDS[i.kind]; const [pill, dot] = PRIORITY[i.severity]; return (
                <tr key={i.id} className={n % 2 ? "" : "bg-sunken/60"}>
                  <td className="rounded-l-[16px] px-2 py-2.5"><span className="flex items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-solid shadow-sm"><Icon size={16} aria-hidden /></span><span className="min-w-0"><Link href={`/issues/${i.id}`} className="block max-w-[300px] truncate text-[14px] font-semibold hover:underline">{i.description}</Link><span className="block text-[12px] text-muted"><Link href={`/orders/${i.orderId}`} className="hover:underline">{o?.code}</Link> · {label}{p?.risk === "late" ? " · late" : ""}</span></span></span></td>
                  <td className="px-2"><span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold ${pill}`}><span className={`h-1.5 w-1.5 rounded-full ${dot}`} />{SEVERITY[i.severity][1]}</span></td>
                  <td className="px-2"><span className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${i.status === "open" ? "bg-info-soft text-info-ink" : "bg-sunken text-muted"}`}>{i.status === "open" ? "Open" : "Resolved"}</span></td>
                  <td className="px-2"><span className="flex items-center gap-2 text-[12px] tabular-nums"><span className="h-[3px] w-14 overflow-hidden rounded-full bg-fg/10"><span className={`block h-full rounded-full ${i.severity === "high" ? "bg-danger" : "bg-fg"}`} style={{ width: `${Math.max((i.delayDays / maxDelay) * 100, i.delayDays ? 12 : 0)}%` }} /></span>{i.delayDays ? `${i.delayDays} d` : "none"}</span></td>
                  <td className="px-2"><span className="flex items-center gap-2 text-[13px]"><Avatar name={i.reportedBy} size={24} /><span className="max-w-[90px] truncate">{i.reportedBy}</span></span></td>
                  <td className="px-2 text-[12px] whitespace-nowrap text-muted">{fmtDateTime(i.reportedAt)}</td>
                  <td className="rounded-r-[16px] px-2 text-right">{i.status === "open" && <button type="button" onClick={() => dispatch({ type: "resolveIssue", issueId: i.id })} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-solid px-3 text-[12px] font-semibold shadow-sm hover:bg-primary hover:text-on-primary"><Check size={13} aria-hidden />Resolve</button>}</td>
                </tr>); })}</tbody></table></div>)}
        </section>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 2xl:grid-cols-1">
          <section aria-labelledby="bykind" className="rounded-card bg-surface p-5"><div className="flex items-baseline justify-between"><h2 id="bykind" className="text-[15px] font-semibold">By kind</h2><span className="text-[11px] text-muted">Open now</span></div>
            <div className="mt-3 flex h-2 gap-1" aria-hidden>{byKind.filter((x) => x.n).map((x, i) => <span key={x.k} className={`rounded-full ${["bg-fg", "bg-fg/55", "bg-fg/30", "bg-fg/15", "bg-fg/8"][i]}`} style={{ flexGrow: x.n, flexBasis: 0 }} />)}{!open.length && <span className="flex-1 rounded-full bg-sunken" />}</div>
            <ul className="mt-3 space-y-2.5">{byKind.map(({ k, n }) => { const [label, Icon] = KINDS[k]; return <li key={k} className="flex items-center gap-3 text-[13px]"><span className="grid h-8 w-8 place-items-center rounded-full bg-sunken"><Icon size={15} aria-hidden /></span><span className="flex-1 font-semibold">{label}</span><span className="font-bold tabular-nums">{n}</span></li>; })}</ul></section>
          <section aria-labelledby="who" className="rounded-card bg-surface p-5"><div className="flex items-baseline gap-2"><h2 id="who" className="text-[15px] font-semibold">Reported by</h2><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{people.length}</span></div>
            <ul className="mt-3 space-y-3">{people.map((p) => <li key={p.name} className="flex items-center gap-3"><Avatar name={p.name} size={34} /><span className="min-w-0 flex-1"><span className="flex justify-between text-[13px]"><span className="truncate font-semibold">{p.name}</span><span className="text-muted">{p.n} open</span></span><span className="mt-1 block h-1 overflow-hidden rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${(p.n / Math.max(p.all, 1)) * 100}%` }} /></span></span></li>)}{!people.length && <li className="text-[13px] text-muted">Nobody yet.</li>}</ul></section>
        </div>
      </div>
      {add && <ReportIssue onClose={() => setAdd(false)} orders={orders.filter(isActive).map((o) => [o.id, `${o.code}, ${o.description}`])} />}
    </>
  );
}

function ReportIssue({ onClose, orders }: { onClose: () => void; orders: [string, string][] }) {
  const { dispatch, members } = useApp();
  const [f, setF] = useState({ orderId: orders[0]?.[0] ?? "", kind: "machine" as Issue["kind"], severity: "medium" as Issue["severity"], description: "", delay: "1" });
  const [er, setEr] = useState<{ description?: string; delay?: string }>({});
  return (
    <Modal title="Report issue" onClose={onClose}><form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      const d = Number(f.delay);
      const x = { description: f.description.trim() ? undefined : "Say what happened.", delay: f.delay.trim() && Number.isInteger(d) && d >= 0 && d <= 60 ? undefined : "Enter whole days, 0 to 60." };
      setEr(x); if (x.description || x.delay || !f.orderId) return;
      dispatch({ type: "addIssue", issue: { id: crypto.randomUUID(), orderId: f.orderId, kind: f.kind, severity: f.severity, description: f.description.trim(), delayDays: d, reportedBy: members[0].name, reportedAt: nowIso(), status: "open" } });
      onClose();
    }}>
      <Field label="Order">{(p) => <select {...p} autoFocus value={f.orderId} onChange={(e) => setF({ ...f, orderId: e.target.value })}>{orders.map(([id, t]) => <option key={id} value={id}>{t}</option>)}</select>}</Field>
      <Field label="What happened?" error={er.description}>{(p) => <textarea {...p} rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>
      <div className="grid gap-4 sm:grid-cols-2"><Field label="Kind">{(p) => <select {...p} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Issue["kind"] })}>{Object.entries(KINDS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</select>}</Field>
        <Field label="Severity">{(p) => <select {...p} value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value as Issue["severity"] })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>}</Field></div>
      <Field label="Working days lost" error={er.delay} hint="Added to the expected delivery date at once">{(p) => <input {...p} inputMode="numeric" value={f.delay} onChange={(e) => setF({ ...f, delay: e.target.value })} />}</Field>
      <Button type="submit" variant="primary">Report issue</Button>
    </form></Modal>
  );
}
