"use client";

import { TEMPLATE_VARIABLES, type EmailAccountDto, type RuleBody, type RuleDto, type RuleEvent, type TemplateDto } from "@exora/shared";
import { Plus, Trash2, Zap } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Empty, Field, Panel, Pill } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { timeAgo } from "@/lib/email/plain";
import { useEmailSession } from "@/lib/email/session";
import { problemText, useList } from "@/lib/email/use";
import { IssueNote, Problem, Success } from "./bits";
import { isEmail } from "./recipients";

const LABEL = new Map<string, string>(TEMPLATE_VARIABLES.map((v) => [v.name, v.label.toLowerCase()]));
type Who = "customer" | "me" | "other";

/** "When this happens, send that email." Four choices, one button. No workflows, no code. */
export function Rules() {
  const { can, state } = useEmailSession();
  const router = useRouter();
  const events = useList<RuleEvent[]>("/email/rules/events");
  const rules = useList<RuleDto[]>("/email/rules");
  const templates = useList<TemplateDto[]>("/email/templates");
  const accounts = useList<EmailAccountDto[]>("/email/accounts");
  const [editing, setEditing] = useState<RuleDto | "new" | null>(null);
  const [err, setErr] = useState<string | null>(null), [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canMake = can("email.rules");
  const list = rules.data ?? [];
  const run = async (id: string, fn: () => Promise<void>, done?: string) => { setBusy(id); setErr(null); setOk(null); try { await fn(); if (done) setOk(done); rules.reload(); } catch (e) { setErr(problemText(e)); } finally { setBusy(null); } };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-[14px] text-muted">Send an email automatically when something happens, for example when a report is approved. Each rule uses a template and one of your email accounts.</p>
        {canMake && !editing && <Button variant="primary" onClick={() => setEditing("new")}><Plus size={16} aria-hidden />New rule</Button>}
      </div>
      {err && <Problem>{err}</Problem>}{ok && <Success>{ok}</Success>}{rules.error && <Problem>{rules.error}</Problem>}

      {editing && events.data && (
        <Builder events={events.data} templates={templates.data ?? []} accounts={(accounts.data ?? []).filter((a) => a.status === "connected" && a.phase === "ready")} myEmail={state.phase === "ready" ? state.me.user.email : ""}
          rule={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); setOk(m); rules.reload(); }} />
      )}

      <Panel flush>
        {rules.loading && !rules.data ? <p className="px-5 py-10 text-center text-muted" aria-busy>Loading…</p>
          : !list.length ? <Empty title="No automatic emails yet">{canMake ? "Create a rule and Exora will send the email for you." : "Ask your company owner to set one up."}</Empty>
          : <ul>{list.map((r) => (
            <li key={r.id} className="space-y-3 border-t border-line px-5 py-4 first:border-t-0">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-sunken"><Zap size={16} aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-semibold">{r.name}</p>
                  <p className="text-[14px] text-muted">{sentence(r.eventLabel, r.templateName, r.accountLabel, r.to)}</p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                    <Pill tone={r.enabled ? "ok" : "muted"}>{r.enabled ? "On" : "Off"}</Pill>
                    {r.lastRun ? <>Last ran {timeAgo(r.lastRun.at)}{r.lastRun.status === "failed" && <Pill tone="danger">Didn&apos;t go out</Pill>}</> : "Hasn't run yet"}
                  </p>
                </div>
                {canMake && (
                  <div className="flex flex-wrap gap-1.5">
                    <Button disabled={busy === r.id} onClick={() => void run(r.id, async () => { await api.patch(`/email/rules/${r.id}`, { enabled: !r.enabled }); }, r.enabled ? "Turned off." : "Turned on.")}>{r.enabled ? "Turn off" : "Turn on"}</Button>
                    <Button disabled={busy === r.id} onClick={() => setEditing(r)}>Edit</Button>
                    <Button variant="danger" disabled={busy === r.id} aria-label={`Delete ${r.name}`} onClick={() => { if (window.confirm(`Delete the rule “${r.name}”? Emails already sent are not affected.`)) void run(r.id, async () => { await api.del(`/email/rules/${r.id}`); }, "Deleted."); }}><Trash2 size={14} aria-hidden /></Button>
                  </div>
                )}
              </div>
              {r.lastRun?.note && <p className="text-[13px] text-danger-ink">{r.lastRun.note}</p>}
              {r.issue && <IssueNote issue={r.issue} compact onAction={r.issue.action === "reconnect" || r.issue.action === "connect" ? () => router.push("/settings?tab=email") : r.issue.action === "edit" && canMake ? () => setEditing(r) : undefined} />}
            </li>))}</ul>}
      </Panel>
    </div>
  );
}

const sentence = (event: string, template: string | null, account: string | null, to: string) =>
  `When ${event.charAt(0).toLowerCase()}${event.slice(1)}, send “${template ?? "a deleted template"}” from ${account ?? "an account that was removed"} to ${to === "customer" ? "the customer" : to}.`;

function Builder({ events, templates, accounts, myEmail, rule, onClose, onSaved }: { events: RuleEvent[]; templates: TemplateDto[]; accounts: EmailAccountDto[]; myEmail: string; rule: RuleDto | null; onClose: () => void; onSaved: (m: string) => void }) {
  const first = events.find((e) => e.available);
  const [event, setEvent] = useState(rule?.event ?? first?.topic ?? "");
  const [who, setWho] = useState<Who>(rule ? (rule.to === "customer" ? "customer" : rule.to === myEmail ? "me" : "other") : "customer");
  const [other, setOther] = useState(rule && rule.to !== "customer" && rule.to !== myEmail ? rule.to : "");
  const [templateId, setTemplateId] = useState(rule?.templateId ?? "");
  const [accountId, setAccountId] = useState(rule?.accountId ?? accounts.find((a) => a.isDefault)?.id ?? accounts[0]?.id ?? "");
  const [name, setName] = useState(rule?.name ?? "");
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const ev = events.find((e) => e.topic === event);
  const lacks = (t: TemplateDto) => t.variables.filter((v) => !(ev?.variables ?? []).includes(v));
  // The customer's address only exists for some events; fall back to "me" rather than leave an impossible choice selected.
  const whoNow: Who = who === "customer" && ev && !ev.toCustomer ? "me" : who;
  const to = whoNow === "customer" ? "customer" : whoNow === "me" ? myEmail : other.trim().toLowerCase();
  const tpl = templates.find((t) => t.id === templateId), acct = accounts.find((a) => a.id === accountId);
  const preview = ev && tpl && acct ? sentence(ev.label, tpl.name, acct.address ?? acct.label, to || "…") : null;

  async function save() {
    setErr(null);
    if (!ev) { setErr("Choose when the email should be sent."); return; }
    if (!templateId) { setErr("Choose which email to send."); return; }
    if (!accountId) { setErr("Choose which of your email accounts to send from."); return; }
    if (whoNow === "other" && !isEmail(to)) { setErr("Enter the email address to send it to."); return; }
    if (whoNow === "me" && !myEmail) { setErr("We don't know your email address. Choose another address."); return; }
    setBusy(true);
    const body: RuleBody = { name: name.trim() || `${tpl!.name}: ${ev.label}`.slice(0, 100), event, templateId, accountId, to, enabled: rule?.enabled ?? true };
    try {
      if (rule) await api.put(`/email/rules/${rule.id}`, body); else await api.post("/email/rules", body);
      onSaved("Saved. Exora will send this email automatically.");
    } catch (e) { setErr(e instanceof ApiError && e.problems.length ? `${e.message} ${e.problems.join(" ")}` : problemText(e)); } finally { setBusy(false); }
  }

  if (!templates.length || !accounts.length) return (
    <Panel title={rule ? "Edit rule" : "New rule"}>
      <p className="text-[14px] text-muted">{!accounts.length ? "Connect an email account first." : "Create a template first: it is the email this rule will send."}</p>
      <div className="mt-4 flex gap-2"><Link href={!accounts.length ? "/settings?tab=email" : "/email?tab=templates"} className="inline-flex min-h-[44px] items-center rounded-full bg-primary px-5 text-sm font-semibold text-on-primary hover:bg-primary-hover">{!accounts.length ? "Connect your email" : "Go to templates"}</Link><Button onClick={onClose}>Cancel</Button></div>
    </Panel>
  );
  return (
    <Panel title={rule ? "Edit rule" : "New rule"} sub="Choose what should happen. We'll show it as a sentence.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
        <Row n="WHEN" title="This happens">
          <Field label="Event">{(p) => (
            <select {...p} value={event} onChange={(e) => setEvent(e.target.value)}>
              {events.map((e) => <option key={e.topic} value={e.topic} disabled={!e.available}>{e.label}{e.available ? "" : " (coming soon)"}</option>)}
            </select>
          )}</Field>
        </Row>
        <Row n="THEN" title="Send an email to">
          <div role="radiogroup" aria-label="Who gets the email" className="grid gap-2 sm:grid-cols-3">
            {([["customer", "The customer", ev?.toCustomer ? "Their address from the event" : "Not available for this event"], ["me", "Me", myEmail || "Your own address"], ["other", "Someone else", "Type an address"]] as [Who, string, string][]).map(([k, label, note]) => {
              const off = k === "customer" && !!ev && !ev.toCustomer;
              return <label key={k} className={`flex min-h-[64px] cursor-pointer items-start gap-3 rounded-[18px] p-3.5 ${whoNow === k ? "bg-primary text-on-primary" : "bg-sunken"} ${off ? "cursor-not-allowed opacity-50" : ""}`}><input type="radio" name="who" className="mt-1 accent-[var(--on-primary)]" checked={whoNow === k} disabled={off} onChange={() => setWho(k)} /><span className="min-w-0"><span className="block text-[14px] font-semibold">{label}</span><span className="block truncate text-[12px] opacity-80">{note}</span></span></label>;
            })}
          </div>
          {whoNow === "other" && <div className="mt-3"><Field label="Email address">{(p) => <input {...p} type="email" value={other} onChange={(e) => setOther(e.target.value)} placeholder="name@company.com" />}</Field></div>}
        </Row>
        <Row n="EMAIL" title="This email">
          <Field label="Template" hint={tpl && lacks(tpl).length ? undefined : "Details like the customer's name are filled in automatically."} error={tpl && lacks(tpl).length ? `This template uses ${lacks(tpl).map((v) => LABEL.get(v) ?? v).join(", ")}, which this event can't fill in. Choose another template.` : undefined}>{(p) => (
            <select {...p} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">Choose a template…</option>
              {templates.map((t) => <option key={t.id} value={t.id} disabled={lacks(t).length > 0}>{t.name}{lacks(t).length ? ` (needs ${lacks(t).map((v) => LABEL.get(v) ?? v).join(", ")})` : ""}</option>)}
            </select>
          )}</Field>
        </Row>
        <Row n="ACCOUNT" title="Sent from">
          <Field label="Email account">{(p) => <select {...p} value={accountId} onChange={(e) => setAccountId(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.address ?? a.label}{a.scope === "personal" ? " (just you)" : ""}</option>)}</select>}</Field>
        </Row>
        <Field label="Name this rule (optional)">{(p) => <input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Tell the customer their report is ready" />}</Field>
        {preview && <p className="rounded-[18px] bg-info-soft p-4 text-[14px] text-info-ink">{preview}</p>}
        {err && <Problem>{err}</Problem>}
        <div className="flex flex-wrap gap-2"><Button variant="primary" type="submit" disabled={busy} className="min-h-[48px] px-6">{busy ? "Saving…" : "Save rule"}</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Panel>
  );
}

function Row({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-3 sm:grid-cols-[110px_1fr]">
      <div><span className="inline-block rounded-full bg-primary px-3 py-1 text-[11px] font-bold tracking-wider text-on-primary">{n}</span><p className="mt-1.5 text-[13px] text-muted">{title}</p></div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
