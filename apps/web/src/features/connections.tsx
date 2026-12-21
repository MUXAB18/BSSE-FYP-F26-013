"use client";

import { Check, Link2, Link2Off, ShieldCheck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, Empty, Field, Modal, PageHeader, Panel, Pill } from "@/components/ui";
import { credentialProblems, PROVIDERS, type ProviderInfo } from "@/lib/domain/flows";
import { fmtDateTime } from "@/lib/format";
import { useApp } from "@/lib/store";

const CAN: Record<string, string> = { send_message: "send messages", post_page: "post updates", append_row: "add rows to a sheet", call_webhook: "call n8n, Zapier or Make" };
const GROUPS = ["Messaging", "Social", "Data", "Automation"];

export function Connections() {
  const { links, dispatch } = useApp();
  const [adding, setAdding] = useState<ProviderInfo | null>(null);
  return (
    <>
      <PageHeader title="Connections" sub="Link your own accounts once. Reports, alerts, posts and sheet rows then go out by themselves. This demo links nothing for real: the live version stores keys encrypted and checks them in the background." />
      <div role="note" className="mb-5 flex gap-3 rounded-card bg-info-soft px-4 py-3 text-[14px] text-info-ink">
        <ShieldCheck size={18} className="mt-0.5 shrink-0" aria-hidden />
        <p>Keys and tokens are encrypted, shown once and never displayed again. Customer names appear in messages only where you put them; vendors, workers and prices can never be used in a message.</p>
      </div>
      {GROUPS.map((g) => (
        <section key={g} className="mb-6">
          <h2 className="mb-3 text-[15px] font-semibold">{g}</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {PROVIDERS.filter((p) => p.group === g).map((p) => {
              const mine = links.accounts.filter((a) => a.provider === p.id);
              return (
                <Panel key={p.id} title={p.name} sub={`Can ${p.can.map((c) => CAN[c]).join(" and ")}`}>
                  {mine.length ? (
                    <ul className="mb-3 space-y-2">{mine.map((a) => (
                      <li key={a.id} className="flex items-center gap-2 text-[14px]">
                        <Pill tone={a.status === "connected" ? "ok" : "warn"} icon={a.status === "connected" ? Check : TriangleAlert}>{a.status === "connected" ? "Connected" : "Needs attention"}</Pill>
                        <span className="min-w-0 flex-1 truncate"><span className="font-medium">{a.label}</span><span className="text-muted">, {a.detail}, {fmtDateTime(a.at)}</span></span>
                        <Button variant="ghost" aria-label={`Disconnect ${a.label}`} onClick={() => dispatch({ type: "unlinkAccount", id: a.id })}><Link2Off size={15} aria-hidden />Disconnect</Button>
                      </li>))}</ul>
                  ) : <p className="mb-3 text-[14px] text-muted">Not connected yet.</p>}
                  <Button variant={mine.length ? "secondary" : "primary"} onClick={() => setAdding(p)}><Link2 size={15} aria-hidden />{mine.length ? "Add another" : "Connect"}</Button>
                </Panel>);
            })}
          </div>
        </section>
      ))}
      {!links.accounts.length && <Empty title="Nothing connected">Connect an account above, then build automations on the <Link href="/automations" className="underline">Automations</Link> page.</Empty>}
      {adding && <Connect info={adding} onClose={() => setAdding(null)} />}
    </>
  );
}

function Connect({ info, onClose }: { info: ProviderInfo; onClose: () => void }) {
  const { dispatch } = useApp();
  const [label, setLabel] = useState(""), [v, setV] = useState<Record<string, string>>({}), [errors, setErrors] = useState<string[]>([]);
  const finish = (detail: string) => { dispatch({ type: "linkAccount", provider: info.id, label: label.trim(), detail }); onClose(); };
  return (
    <Modal title={`Connect ${info.name}`} onClose={onClose} wide>
      <div className="mb-4 rounded-field bg-sunken px-3.5 py-3 text-[14px]">
        <p className="mb-1.5 font-medium">Before you start</p>
        <ul className="list-disc space-y-1 pl-5 text-muted">{info.prerequisites.map((x) => <li key={x}>{x}</li>)}</ul>
      </div>
      <div className="space-y-3">
        <Field label="A name you will recognise" hint={`For example "${info.name.split(" (")[0]} for orders"`}>{(p) => <input {...p} value={label} onChange={(e) => setLabel(e.target.value)} />}</Field>
        {info.auth === "credentials" && info.fields.map((f) => (
          <Field key={f.key} label={f.label} hint={f.hint}>{(p) => <input {...p} type={f.secret ? "password" : "text"} autoComplete="off" value={v[f.key] ?? ""} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />}</Field>))}
        {info.auth === "oauth" && (
          <p className="text-[14px] text-muted">{info.build === "needs-your-app-registration" ? "The real sign-in needs your own developer app and approval from the provider (see docs/INTEGRATIONS.md). Until then this demo can only pretend to sign in." : ""}</p>)}
      </div>
      {errors.length > 0 && <ul role="alert" className="mt-3 list-disc pl-5 text-[14px] text-danger-ink">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        {info.auth === "credentials"
          ? <Button variant="primary" onClick={() => { const e = credentialProblems(info.id, v); setErrors(e); if (!e.length) finish(info.id === "telegram_bot" ? `bot ${v.botToken!.split(":")[0]}` : info.id === "webhook" ? new URL(v.url!.trim()).hostname : info.id === "email_smtp" ? v.user! : `number ${v.phoneNumberId}`); }}>Connect</Button>
          : <Button variant="primary" onClick={() => finish("Signed in as Musab Iftikhar (demo)")}>Pretend to sign in</Button>}
      </div>
    </Modal>
  );
}
