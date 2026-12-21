"use client";

import { Check, Link2, Link2Off, Mail, Send, ShieldCheck, Table2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Button, Field, Modal, PageHeader, Panel, Pill } from "@/components/ui";
import { credentialProblems, PROVIDERS, provider, type ProviderInfo } from "@/lib/domain/flows";
import { useApp } from "@/lib/store";
import type { ProviderId } from "@/lib/types";

const DETAIL: Record<string, string> = { facebook_page: "Musab Industries Page", instagram: "@musab.industries", whatsapp_cloud: "WhatsApp number +92 300 0000000" };

export function Connections() {
  const { links, dispatch } = useApp();
  const [flow, setFlow] = useState<"facebook" | "gmail" | "sheets" | "telegram" | null>(null);
  const [adding, setAdding] = useState<ProviderInfo | null>(null);
  const limitLine = PROVIDERS.filter((p) => p.dailyLimit).map((p) => `${p.name.split(" ")[0]} ${p.dailyLimit} a day`).join(", ");
  const has = (id: string) => links.accounts.some((a) => a.provider === id);
  const big = "flex w-full items-center gap-4 rounded-card bg-surface p-5 text-left shadow-sm transition hover:shadow-float focus-visible:outline-2";
  return (
    <>
      <PageHeader title="Connect your accounts" sub="Log in once. After that your reports, alerts and posts go out by themselves." />
      <p className="mb-5 flex items-start gap-2 rounded-card bg-ok-soft px-4 py-3 text-[14px] text-ok-ink"><Check size={16} className="mt-0.5 shrink-0" aria-hidden /><span><b>Everything here is free to use.</b> Exora keeps daily sending under each service&apos;s free limit ({limitLine}) so your accounts never get blocked.</span></p>
      {links.accounts.length > 0 && (
        <Panel title="Connected" className="mb-5">
          <ul className="divide-y divide-line">{links.accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <Pill tone={a.status === "connected" ? "ok" : "warn"} icon={a.status === "connected" ? Check : TriangleAlert}>{a.status === "connected" ? "Connected" : "Needs attention"}</Pill>
              <span className="min-w-0 flex-1"><span className="font-medium">{provider(a.provider).name}</span><span className="text-muted">, {a.detail}</span></span>
              <Button variant="ghost" aria-label={`Disconnect ${a.label}`} onClick={() => dispatch({ type: "unlinkAccount", id: a.id })}><Link2Off size={15} aria-hidden />Disconnect</Button>
            </li>))}</ul>
        </Panel>)}
      <div className="grid gap-4 md:grid-cols-2">
        <button type="button" className={big} onClick={() => setFlow("facebook")}>
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#1877F2] text-xl font-bold text-white" aria-hidden>f</span>
          <span><span className="block text-[17px] font-semibold">Continue with Facebook</span><span className="block text-[14px] text-muted">Facebook Page and Instagram in one login (WhatsApp is optional)</span></span>
        </button>
        <button type="button" className={big} onClick={() => setFlow("gmail")}>
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#EA4335] text-white" aria-hidden><Mail size={22} /></span>
          <span><span className="block text-[17px] font-semibold">Continue with Gmail</span><span className="block text-[14px] text-muted">Send reports and emails to your clients from your own address</span></span>
        </button>
        <button type="button" className={big} onClick={() => setFlow("sheets")}>
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#0F9D58] text-white" aria-hidden><Table2 size={22} /></span>
          <span><span className="block text-[17px] font-semibold">Continue with Google Sheets</span><span className="block text-[14px] text-muted">Add a row to your sheet for every update</span></span>
        </button>
        <button type="button" className={big} onClick={() => setFlow("telegram")}>
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#27A7E7] text-white" aria-hidden><Send size={22} /></span>
          <span><span className="block text-[17px] font-semibold">Telegram</span><span className="block text-[14px] text-muted">Get alerts in a Telegram group. Three easy steps</span></span>
        </button>
      </div>
      <details className="mt-6 rounded-card bg-surface p-5">
        <summary className="cursor-pointer text-[15px] font-semibold">More options (Outlook or company email, n8n, Zapier)</summary>
        <p className="mt-2 text-[14px] text-muted">For people who already use these tools.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {PROVIDERS.filter((p) => p.id === "email_smtp" || p.id === "webhook").map((p) => <Button key={p.id} onClick={() => setAdding(p)}><Link2 size={15} aria-hidden />{p.id === "webhook" ? "n8n, Zapier or Make" : "Other email (Outlook, company mail)"}{has(p.id) ? " (add another)" : ""}</Button>)}
        </div>
      </details>
      <p className="mt-5 flex gap-2 text-[13px] text-muted"><ShieldCheck size={16} className="shrink-0" aria-hidden />You never copy keys or codes. Logins are stored encrypted, and you can disconnect any time. Customer names show in messages only where you put them; suppliers, workers and prices never do. This demo links nothing for real.</p>
      {flow === "facebook" && <FacebookFlow onClose={() => setFlow(null)} />}
      {(flow === "gmail" || flow === "sheets") && <GoogleFlow kind={flow} onClose={() => setFlow(null)} />}
      {flow === "telegram" && <TelegramFlow onClose={() => setFlow(null)} />}
      {adding && <Connect info={adding} onClose={() => setAdding(null)} />}
    </>
  );
}

function FacebookFlow({ onClose }: { onClose: () => void }) {
  const { links, dispatch } = useApp();
  const options = [["facebook_page", "Facebook Page", "Post updates on your Page"], ["instagram", "Instagram", "Post on your business Instagram"], ["whatsapp_cloud", "WhatsApp (optional, Meta may charge)", "Message your customers. Meta can charge for some messages, so it is off unless you tick it"]] as const;
  const [pick, setPick] = useState<string[]>(options.map((o) => o[0]).filter((id) => id !== "whatsapp_cloud" && !links.accounts.some((a) => a.provider === id)));
  return (
    <Modal title="Continue with Facebook" onClose={onClose}>
      <p className="mb-3 text-[14px] text-muted">A Facebook window opens. Log in, tick the Page you want to use, and press Continue. That is all.</p>
      <p className="mb-2 text-[13px] font-medium">What should Exora use?</p>
      <ul className="mb-4 space-y-2">{options.map(([id, name, why]) => {
        const done = links.accounts.some((a) => a.provider === id);
        return (<li key={id}><label className="flex items-start gap-3 rounded-field bg-sunken px-3.5 py-3"><input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" disabled={done} checked={done || pick.includes(id)} onChange={(e) => setPick(e.target.checked ? [...pick, id] : pick.filter((x) => x !== id))} /><span><span className="block font-medium">{name}{done ? " (already connected)" : ""}</span><span className="block text-[13px] text-muted">{why}</span></span></label></li>);
      })}</ul>
      <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!pick.length} onClick={() => { pick.forEach((id) => dispatch({ type: "linkAccount", provider: id as ProviderId, label: "", detail: DETAIL[id]! })); onClose(); }}>Pretend to log in with Facebook</Button></div>
    </Modal>
  );
}

function GoogleFlow({ kind, onClose }: { kind: "gmail" | "sheets"; onClose: () => void }) {
  const { dispatch } = useApp();
  const mail = kind === "gmail";
  return (
    <Modal title={mail ? "Continue with Gmail" : "Continue with Google Sheets"} onClose={onClose}>
      <p className="mb-2 text-[14px] text-muted">A Google window opens. Log in and press Allow.</p>
      <p className="mb-4 text-[14px] text-muted">{mail ? "Exora can then send emails from your address, such as your report emails to clients. It cannot read your inbox." : "Exora can then add rows to your Sheets. It cannot read your other files."}</p>
      <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => { dispatch({ type: "linkAccount", provider: mail ? "gmail" : "google_sheets", label: "", detail: mail ? "musab@gmail.com" : "Musab Industries sheets" }); onClose(); }}>Pretend to log in with Google</Button></div>
    </Modal>
  );
}

function TelegramFlow({ onClose }: { onClose: () => void }) {
  const { dispatch } = useApp();
  const [token, setToken] = useState(""), [errors, setErrors] = useState<string[]>([]);
  return (
    <Modal title="Connect Telegram" onClose={onClose}>
      <ol className="mb-4 list-decimal space-y-1.5 pl-5 text-[14px]">
        <li>Open Telegram and search for <b>@BotFather</b>. Send it <b>/newbot</b> and follow the questions.</li>
        <li>It replies with a long code. Copy it and paste it below.</li>
        <li>Add your new bot to the group where you want alerts.</li>
      </ol>
      <Field label="The code from BotFather">{(p) => <input {...p} type="password" autoComplete="off" placeholder="123456789:AAH..." value={token} onChange={(e) => setToken(e.target.value)} />}</Field>
      {errors.length > 0 && <ul role="alert" className="mt-2 list-disc pl-5 text-[14px] text-danger-ink">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
      <div className="mt-4 flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={() => { const e = credentialProblems("telegram_bot", { botToken: token }); setErrors(e); if (!e.length) { dispatch({ type: "linkAccount", provider: "telegram_bot", label: "", detail: `bot ${token.split(":")[0]}` }); onClose(); } }}>Connect</Button></div>
    </Modal>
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
