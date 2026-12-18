"use client";

import { Check, Cog, PackageX, Plus, Scale, ShieldAlert, Users, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button, chip, Empty, Field, Modal, PageHeader, Panel, Pill, RiskPill, Tabs, Tile } from "@/components/ui";
import { isActive } from "@/lib/domain/orders";
import { fmtDateTime, plural } from "@/lib/format";
import { nowIso, useApp } from "@/lib/store";
import type { Issue } from "@/lib/types";

const KINDS: Record<Issue["kind"], [string, LucideIcon]> = {
  labour: ["Workers", Users], machine: ["Machine", Cog], material: ["Material", PackageX], quality: ["Quality", ShieldAlert], count_mismatch: ["Counts do not match", Scale],
};
const SEVERITY = { high: ["danger", "High"], medium: ["warn", "Medium"], low: ["muted", "Low"] } as const;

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
  return (
    <>
      <PageHeader title="Issues" sub="Problems on the floor. Open issues push the delivery date back until they are resolved."><Button variant="primary" onClick={() => setAdd(true)}><Plus size={16} aria-hidden />Report issue</Button></PageHeader>
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <Tile cls="bg-coral text-on-accent" label="Open now" value={open.length} note={`${open.filter((i) => i.severity === "high").length} high severity`} />
        <Tile cls="bg-amber text-on-accent" label="Working days added" value={open.reduce((t, i) => t + i.delayDays, 0)} note={`across ${plural(new Set(open.map((i) => i.orderId)).size, "order")}`} />
        <Tile cls="bg-lime text-on-accent" label="Resolved" value={issues.length - open.length} note="kept in the order history" />
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2"><Tabs label="Issues" value={tab} onChange={setTab} items={[["open", "Open"], ["resolved", "Resolved"]]} />
        {(Object.keys(KINDS) as Issue["kind"][]).map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(kind === k ? "" : k)} className={chip(kind === k)}>{KINDS[k][0]}</button>)}</div>
      {!rows.length ? <Panel flush><Empty title={tab === "open" ? "No open issues here" : "No resolved issues here"}>{kind ? "Try another kind of issue." : "Problems reported by your team show up here."}</Empty></Panel> : (
        <ul className="grid gap-4 lg:grid-cols-2">{rows.map((i) => { const o = orders.find((x) => x.id === i.orderId); const p = promises.get(i.orderId); const [label, Icon] = KINDS[i.kind]; const [tone, sev] = SEVERITY[i.severity]; return (
          <li key={i.id} className="flex flex-col rounded-card bg-surface p-5">
            <div className="flex items-start gap-4"><span className="grid h-12 w-12 shrink-0 place-items-center rounded-[16px] bg-primary text-on-primary"><Icon size={21} aria-hidden /></span>
              <div className="min-w-0 flex-1"><p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">{label}<Pill tone={tone}>{sev}</Pill></p><h2 className="mt-1 leading-snug font-semibold">{i.description}</h2><p className="mt-1 text-[13px] text-muted">{i.reportedBy}, {fmtDateTime(i.reportedAt)}</p></div></div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <span className="flex flex-wrap items-center gap-2"><Link href={`/orders/${i.orderId}`} className="font-semibold underline decoration-accent decoration-2 underline-offset-4">{o?.code}</Link>{p && <RiskPill risk={p.risk} />}<span className="text-[13px] text-muted">{i.delayDays ? `${i.status === "open" ? "Adds" : "Added"} ${plural(i.delayDays, "working day")}` : "No delay"}</span></span>
              {i.status === "open" && <Button onClick={() => dispatch({ type: "resolveIssue", issueId: i.id })}><Check size={16} aria-hidden />Mark resolved</Button>}</div>
          </li>); })}</ul>)}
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
