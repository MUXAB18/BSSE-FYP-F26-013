"use client";

import { ArrowRight, Check, CircleX, Download, FlaskConical, Plus, Trash2, Workflow } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, Empty, Field, Modal, PageHeader, Panel, Pill, Tabs } from "@/components/ui";
import { eventInfo, EVENTS, provider, RECIPES, renderTemplate, sampleContext, validateFlow, type Capability } from "@/lib/domain/flows";
import { fmtDateTime, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Flow, FlowAction, LinkedAccount } from "@/lib/types";

type Tab = "builder" | "flows" | "recipes" | "log" | "sheets";
/** Accounts that send email. Connecting one is done on the Email page. */
const MAIL: string[] = ["gmail", "outlook", "email_smtp"];
const STEP: Record<FlowAction["type"], { label: string; need: Capability }> = {
  send_message: { label: "Send a message", need: "send_message" }, post_page: { label: "Post on a page", need: "post_page" },
  append_row: { label: "Add a row to a sheet", need: "append_row" }, call_webhook: { label: "Call n8n, Zapier or Make", need: "call_webhook" },
};
const OPS = [["eq", "is"], ["neq", "is not"], ["contains", "contains"], ["gt", "is more than"], ["lt", "is less than"], ["exists", "has a value"]] as const;

export function Automations() {
  const { links, dispatch } = useApp();
  const [tab, setTab] = useState<Tab>("builder");
  const [edit, setEdit] = useState<Flow | null>(null);
  const failed = links.runs.filter((r) => r.status === "failed").length;
  return (
    <>
      <PageHeader title="Automations" sub="When something happens, do something: no one has to remember. They run on approved reports and delivery results, in the background. In this demo nothing leaves your computer.">
        <Tabs label="Section" value={tab} onChange={setTab} items={[["builder", "Builder"], ["flows", "All automations"], ["recipes", "Ready-made"], ["log", `Run log${failed ? ` (${failed} failed)` : ""}`], ["sheets", "Sheets"]]} />
      </PageHeader>

      {tab === "builder" && <Builder onEdit={setEdit} onNew={() => setEdit(blank(links.accounts))} />}
      {tab === "flows" && <HowItWorks />}
      {tab === "flows" && (
        <Panel title="Your automations" sub={`${links.flows.filter((f) => f.enabled).length} of ${links.flows.length} switched on`} action={<Button variant="primary" onClick={() => setEdit(blank(links.accounts))}><Plus size={15} aria-hidden />New</Button>}>
          {links.flows.length ? <ul className="divide-y divide-line">{links.flows.map((f) => (
            <li key={f.id} className="flex flex-wrap items-start gap-3 py-3">
              <label className="mt-0.5 inline-flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={f.enabled} onChange={(e) => dispatch({ type: "toggleFlow", id: f.id, on: e.target.checked })} /><span className="sr-only">Switch {f.name} on</span></label>
              <div className="min-w-0 flex-1"><p className="font-medium">{f.name}</p><Route f={f} accounts={links.accounts} /></div>
              <Button onClick={() => dispatch({ type: "testFlow", id: f.id })}><FlaskConical size={15} aria-hidden />Run a test</Button>
              <Button variant="ghost" onClick={() => setEdit(f)}>Edit</Button>
              <Button variant="ghost" aria-label={`Delete ${f.name}`} onClick={() => dispatch({ type: "deleteFlow", id: f.id })}><Trash2 size={15} aria-hidden /></Button>
            </li>))}</ul>
            : <Empty title="No automations yet">Start from a ready-made one, or press New.</Empty>}
        </Panel>)}

      {tab === "flows" && <WhereReportsGo />}

      {tab === "recipes" && (
        <div className="grid gap-4 md:grid-cols-2">{RECIPES.map((r) => {
          const acc = links.accounts.find((a) => r.needs.includes(a.provider) && a.status === "connected");
          const have = links.flows.some((f) => f.name === r.make("x").name);
          return (
            <Panel key={r.id} title={r.title} sub={r.why}>
              {acc ? <Button variant="primary" disabled={have} onClick={() => dispatch({ type: "addRecipe", recipeId: r.id, accountId: acc.id })}>{have ? "Already added" : "Add this"}</Button>
                : <p className="text-[14px] text-muted">Needs {r.needs.map((n) => provider(n).name).join(" or ")}.{r.needs.some((n) => MAIL.includes(n)) && <> <Link href="/email" className="underline">Connect your email first</Link>.</>}</p>}
            </Panel>);
        })}</div>)}

      {tab === "log" && (
        <Panel title="What ran" sub="Newest first. A step that cannot finish stops the rest, and says why.">
          {links.runs.length ? <ul className="divide-y divide-line">{links.runs.map((r) => (
            <li key={r.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2"><Pill tone={r.status === "succeeded" ? "ok" : "danger"} icon={r.status === "succeeded" ? Check : CircleX}>{r.status === "succeeded" ? "Done" : "Stopped"}</Pill><span className="font-medium">{r.flowName}</span><span className="text-[13px] text-muted">{fmtDateTime(r.at)}</span></div>
              <ul className="mt-1 space-y-0.5 text-[13px] text-muted">{r.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </li>))}</ul>
            : <Empty title="Nothing has run yet">Approve a report on the Reports page, or press &ldquo;Run a test&rdquo; on an automation.</Empty>}
        </Panel>)}

      {tab === "sheets" && <Sheets />}
      {edit && <Editor flow={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function Sheets() {
  const { links } = useApp();
  const tabs = Object.keys(links.sheets);
  const [t, setT] = useState(tabs[0] ?? "Reports");
  const rows = links.sheets[t] ?? [];
  const csv = () => {
    const q = (c: string) => `"${c.replaceAll('"', '""')}"`;
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(q).join(",")).join("\n")], { type: "text/csv" })); a.download = `${t}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <Panel title="Sheets" sub="Rows your automations add, kept inside Exora. Download as CSV any time and open it in Excel or Google Sheets. Nothing to connect." action={tabs.length ? <Button onClick={csv} disabled={!rows.length}><Download size={15} aria-hidden />Download CSV</Button> : undefined}>
      {tabs.length > 1 && <div className="mb-3"><Tabs inset label="Sheet" value={t} onChange={setT} items={tabs.map((x) => [x, x] as [string, string])} /></div>}
      {rows.length ? <div className="overflow-x-auto"><table className="w-full text-[14px]"><tbody>{rows.map((r, i) => <tr key={i} className="border-b border-line last:border-0">{r.map((c, j) => <td key={j} className="px-2 py-1.5 whitespace-nowrap">{c}</td>)}</tr>)}</tbody></table></div>
        : <Empty title="This sheet is empty">Approve a report: the &ldquo;Log reports to a sheet&rdquo; automation adds a row.</Empty>}
    </Panel>
  );
}

function blank(accounts: LinkedAccount[]): Flow {
  return { id: `flow-${Date.now()}`, name: "", enabled: true, event: "report.approved", conditions: [], actions: [{ type: "send_message", accountId: accounts.find((a) => provider(a.provider).can.includes("send_message"))?.id ?? "", to: "", text: "" }] };
}

function Editor({ flow, onClose }: { flow: Flow; onClose: () => void }) {
  const { links, dispatch } = useApp();
  const [f, setF] = useState<Flow>(structuredClone(flow)), [shown, setShown] = useState(false);
  const ev = eventInfo(f.event)!;
  const errors = validateFlow(f, links.accounts);
  const setAction = (i: number, a: FlowAction) => setF({ ...f, actions: f.actions.map((x, j) => (j === i ? a : x)) });
  const accountsFor = (need: Capability) => links.accounts.filter((a) => provider(a.provider).can.includes(need));
  const fresh = (type: FlowAction["type"]): FlowAction => {
    const accountId = accountsFor(STEP[type].need)[0]?.id ?? "";
    return type === "send_message" ? { type, accountId, to: "", text: "" } : type === "post_page" ? { type, accountId, text: "" } : type === "append_row" ? { type, accountId, tab: "Reports", values: ["{{event.at}}", "{{customer.name}}"] } : { type, accountId };
  };
  const preview = (t: string) => { try { return renderTemplate(t, sampleContext(f.event)); } catch { return t; } };
  const chips = (apply: (p: string) => void) => (
    <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Facts you can insert">{ev.fields.filter((x) => !x.endsWith("*")).map((x) => <button key={x} type="button" onClick={() => apply(`{{${x}}}`)} className="rounded-full bg-sunken px-2.5 py-1 text-xs hover:bg-line">{x}</button>)}</div>);
  const save = () => { setShown(true); if (!errors.length) { dispatch({ type: "saveFlow", flow: f }); onClose(); } };
  return (
    <Modal title={flow.name ? "Edit automation" : "New automation"} onClose={onClose} wide>
      <div className="space-y-4">
        <Field label="Name">{(p) => <input {...p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="When" hint={ev.live ? undefined : "This event is not produced by the system yet; it will start working when that module is built."}>{(p) => (
          <select {...p} value={f.event} onChange={(e) => setF({ ...f, event: e.target.value, conditions: [] })}>{EVENTS.map((e) => <option key={e.topic} value={e.topic}>{e.label}{e.live ? "" : " (coming)"}</option>)}</select>)}</Field>

        <fieldset className="rounded-field border border-line p-3"><legend className="px-1 text-[13px] font-medium">Only if (optional)</legend>
          {f.conditions.map((c, i) => (
            <div key={i} className="mb-2 flex flex-wrap items-center gap-2">
              <select aria-label="Field" className="field w-auto" value={c.field} onChange={(e) => setF({ ...f, conditions: f.conditions.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)) })}>{ev.fields.filter((x) => !x.endsWith("*")).map((x) => <option key={x}>{x}</option>)}</select>
              <select aria-label="Test" className="field w-auto" value={c.op} onChange={(e) => setF({ ...f, conditions: f.conditions.map((x, j) => (j === i ? { ...x, op: e.target.value as typeof c.op } : x)) })}>{OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              {c.op !== "exists" && <input aria-label="Value" className="field w-40" value={c.value ?? ""} onChange={(e) => setF({ ...f, conditions: f.conditions.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />}
              <Button variant="ghost" aria-label="Remove condition" onClick={() => setF({ ...f, conditions: f.conditions.filter((_, j) => j !== i) })}><Trash2 size={15} aria-hidden /></Button>
            </div>))}
          {f.conditions.length < 5 && <Button onClick={() => setF({ ...f, conditions: [...f.conditions, { field: ev.fields[2] ?? ev.fields[0]!, op: "eq", value: "" }] })}><Plus size={15} aria-hidden />Add a condition</Button>}
        </fieldset>

        {f.actions.map((a, i) => (
          <fieldset key={i} className="rounded-field border border-line p-3"><legend className="px-1 text-[13px] font-medium">Then, step {i + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Do">{(p) => <select {...p} value={a.type} onChange={(e) => setAction(i, fresh(e.target.value as FlowAction["type"]))}>{(Object.keys(STEP) as FlowAction["type"][]).map((t) => <option key={t} value={t}>{STEP[t].label}</option>)}</select>}</Field>
              <Field label="With" error={!a.accountId ? "Connect an account that can do this first" : undefined}>{(p) => <select {...p} value={a.accountId} onChange={(e) => setAction(i, { ...a, accountId: e.target.value })}><option value="">Choose…</option>{accountsFor(STEP[a.type].need).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>}</Field>
            </div>
            {a.type === "send_message" && <div className="mt-3 space-y-3">
              <Field label="To" hint="A chat id, phone number or email, or a fact such as customer.email. Empty means the Telegram bot's default chat.">{(p) => <input {...p} value={a.to} onChange={(e) => setAction(i, { ...a, to: e.target.value })} />}</Field>
              <Field label="Message">{(p) => <textarea {...p} rows={3} value={a.text} onChange={(e) => setAction(i, { ...a, text: e.target.value })} />}</Field>{chips((x) => setAction(i, { ...a, text: `${a.text}${x}` }))}</div>}
            {a.type === "post_page" && <div className="mt-3 space-y-3">
              <Field label="Post text" hint="Posts are public. Customer names are not added unless you add them.">{(p) => <textarea {...p} rows={3} value={a.text} onChange={(e) => setAction(i, { ...a, text: e.target.value })} />}</Field>
              <Field label="Image address (needed for Instagram)">{(p) => <input {...p} value={a.imageUrl ?? ""} onChange={(e) => setAction(i, { ...a, imageUrl: e.target.value || undefined })} />}</Field></div>}
            {a.type === "append_row" && <div className="mt-3 space-y-3">
              <Field label="Sheet tab">{(p) => <input {...p} value={a.tab} onChange={(e) => setAction(i, { ...a, tab: e.target.value })} />}</Field>
              <Field label="Columns, one per line">{(p) => <textarea {...p} rows={4} value={a.values.join("\n")} onChange={(e) => setAction(i, { ...a, values: e.target.value.split("\n") })} />}</Field>{chips((x) => setAction(i, { ...a, values: [...a.values, x] }))}</div>}
            {a.type === "call_webhook" && <p className="mt-3 text-[14px] text-muted">Sends the event details as signed JSON to the connected hook. In n8n, start the flow with a Webhook node.</p>}
            {(a.type === "send_message" || a.type === "post_page") && (a.text || (a.type === "send_message" && a.to)) && <p className="mt-2 rounded-field bg-sunken px-3 py-2 text-[13px]"><span className="font-medium">Preview with stand-in values: </span>{preview(a.text)}</p>}
            {f.actions.length > 1 && <div className="mt-2"><Button variant="ghost" onClick={() => setF({ ...f, actions: f.actions.filter((_, j) => j !== i) })}><Trash2 size={15} aria-hidden />Remove step</Button></div>}
          </fieldset>))}
        {f.actions.length < 6 && <Button onClick={() => setF({ ...f, actions: [...f.actions, fresh("send_message")] })}><Plus size={15} aria-hidden />Add a step</Button>}
        {shown && errors.length > 0 && <ul role="alert" className="list-disc pl-5 text-[14px] text-danger-ink">{[...new Set(errors)].map((e) => <li key={e}>{e}</li>)}</ul>}
      </div>
      <div className="mt-5 flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}><Workflow size={15} aria-hidden />Save</Button></div>
    </Modal>
  );
}

/** "Report approved -> Telegram: Orders team bot", the whole rule as a line a person can read at a glance. */
function Route({ f, accounts }: { f: Flow; accounts: LinkedAccount[] }) {
  const chip = "rounded-full bg-sunken px-2.5 py-0.5 text-[12.5px]";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
      <span className={chip}>{eventInfo(f.event)?.label ?? f.event}</span>
      {f.conditions.length > 0 && <span className={chip}>only if {plural(f.conditions.length, "condition")} hold{f.conditions.length === 1 ? "s" : ""}</span>}
      {f.actions.map((a, i) => { const acc = accounts.find((x) => x.id === a.accountId); return (
        <span key={i} className="inline-flex items-center gap-1.5"><ArrowRight size={13} aria-hidden /><span className={`${chip} ${acc ? "" : "text-danger-ink"}`}>{STEP[a.type].label}{" via "}{acc ? `${provider(acc.provider).name}, ${acc.label}` : "a removed account"}</span></span>); })}
    </div>
  );
}

function HowItWorks() {
  const steps = [["1", "Something happens", "A report is approved, or a message fails to reach a customer."], ["2", "Exora checks your rule", "It checks your conditions, and fills in the customer's name and tracking link."], ["3", "Exora does the job", "It emails, messages, posts or adds a sheet row. Once only, and it tells you if it could not."]];
  return (
    <ol className="mb-5 grid gap-3 md:grid-cols-3" aria-label="How automations work">
      {steps.map(([n, t, d]) => (
        <li key={n} className="flex gap-3 rounded-card bg-surface p-4">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary text-[14px] font-semibold text-on-primary" aria-hidden>{n}</span>
          <span><span className="block font-semibold">{t}</span><span className="block text-[13px] text-muted">{d}</span></span>
        </li>))}
    </ol>
  );
}

/** Where reports can go today: which accounts are linked and which automations feed each one. */
function WhereReportsGo() {
  const { links } = useApp();
  const mail = links.accounts.find((a) => a.provider === "gmail" && a.status === "connected") ?? links.accounts.find((a) => a.provider === "email_smtp" && a.status === "connected");
  const feeds = (id: string) => links.flows.filter((f) => f.enabled && f.actions.some((a) => a.accountId === id)).length;
  return (
    <Panel title="Where your reports go" sub="Customers get their report by email from your own account. Your team and tools get the rules below." className="mt-5">
      <ul className="divide-y divide-line">
        <li className="flex flex-wrap items-center gap-3 py-2.5">
          <span className="min-w-0 flex-1"><span className="font-medium">Your clients, by email</span><span className="block text-[13px] text-muted">Sent from {mail ? `${provider(mail.provider).name}: ${mail.detail}` : "your own email account"}, with their tracking link. Set the channel per customer on the Delivery page.</span></span>
          {mail ? <Pill tone="ok" icon={Check}>Ready</Pill> : <Link href="/email" className="rounded-full bg-primary px-4 py-2 text-[14px] font-medium text-on-primary">Connect Gmail</Link>}
        </li>
        {links.accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1"><span className="font-medium">{a.label}</span><span className="block text-[13px] text-muted">{provider(a.provider).name}, {a.detail}</span></span>
            <span className="text-[13px] text-muted">{plural(feeds(a.id), "rule")} feeding it</span>
            <Pill tone={a.status === "connected" ? "ok" : "warn"} icon={a.status === "connected" ? Check : CircleX}>{a.status === "connected" ? "Connected" : "Needs attention"}</Pill>
          </li>))}
      </ul>
      <p className="mt-3 text-[13px] text-muted">Want to send from your own email? <Link href="/email" className="underline">Connect it on the Email page</Link>, then add a ready-made automation for it.</p>
    </Panel>
  );
}

/** The workflow canvas: your automations on the left, the steps of the chosen one in the middle, its details on the right. */
function Builder({ onEdit, onNew }: { onEdit: (f: Flow) => void; onNew: () => void }) {
  const { links, dispatch } = useApp();
  const [id, setId] = useState(links.flows[0]?.id ?? "");
  const flow = links.flows.find((f) => f.id === id) ?? links.flows[0];
  if (!flow) return <Panel title="Workflows"><Empty title="No automations yet">Start from a ready-made one, or add a new one.</Empty><Button variant="primary" onClick={onNew}><Plus size={15} aria-hidden />New automation</Button></Panel>;
  const runs = links.runs.filter((r) => r.flowId === flow.id);
  const ok = runs.filter((r) => r.status === "succeeded").length;
  const rate = runs.length ? Math.round((ok / runs.length) * 1000) / 10 : null;
  const last = runs[0];
  const ev = eventInfo(flow.event);
  const node = "relative z-10 mx-auto flex w-full max-w-[320px] flex-col gap-2 rounded-[18px] bg-solid p-3 text-left shadow-[0_6px_20px_-10px_rgb(40_52_100/0.45)] ring-1 ring-white/80 dark:ring-line";
  const detail = "rounded-[10px] bg-sunken px-2.5 py-1.5 text-[11px] text-muted";
  const line = () => <span aria-hidden className="mx-auto block h-6 w-px bg-fg/25" />;
  const done = () => last?.status === "succeeded" ? <span className="absolute -top-2 -right-2 grid h-5 w-5 place-items-center rounded-full bg-ok text-white"><Check size={12} aria-hidden /></span> : null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[220px_minmax(0,1fr)_270px]">
      <section aria-labelledby="wf" className="rounded-card bg-surface p-4">
        <div className="flex items-baseline gap-2 px-1"><h2 id="wf" className="text-[15px] font-semibold">Workflows</h2><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-bold">{links.flows.length}</span><button type="button" onClick={onNew} aria-label="New automation" className="ml-auto grid h-7 w-7 place-items-center rounded-full bg-sunken hover:bg-primary hover:text-on-primary"><Plus size={14} /></button></div>
        <ul className="mt-3 space-y-1">{links.flows.map((f) => <li key={f.id}><button type="button" aria-pressed={f.id === flow.id} onClick={() => setId(f.id)} className={`flex w-full items-center gap-3 rounded-[16px] p-2.5 text-left ${f.id === flow.id ? "bg-solid shadow-sm" : "hover:bg-sunken"}`}><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sunken"><Workflow size={15} aria-hidden /></span><span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold">{f.name || "Untitled"}</span><span className="block text-[11px] text-muted">{plural(links.runs.filter((r) => r.flowId === f.id).length, "run")}</span></span><span className={`h-2 w-2 shrink-0 rounded-full ${f.enabled ? "bg-ok" : "bg-fg/25"}`}><span className="sr-only">{f.enabled ? "On" : "Off"}</span></span></button></li>)}</ul>
      </section>

      <section aria-label="Steps" className="rounded-card bg-surface px-5 py-8">
        <div className={node}>{done()}<span className="flex items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-on-primary"><Workflow size={16} aria-hidden /></span><span className="min-w-0"><span className="block text-[11px] text-muted">Trigger</span><span className="block truncate text-[14px] font-semibold">{ev?.label ?? flow.event}</span></span></span><span className={detail}>When: {(ev?.label ?? flow.event).toLowerCase()}</span></div>
        {flow.conditions.map((c, i) => <div key={i}>{line()}<div className={node}><span className="flex items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-sunken"><ArrowRight size={16} aria-hidden /></span><span className="min-w-0"><span className="block text-[11px] text-muted">Condition</span><span className="block truncate text-[14px] font-semibold">{c.field.replaceAll(".", " ")} {OPS.find((o) => o[0] === c.op)?.[1]} {c.value}</span></span></span><span className={detail}>Else: it stops here</span></div><span aria-hidden className="mx-auto mt-1 block w-fit rounded-full bg-solid px-2.5 py-0.5 text-[10px] font-bold text-muted shadow-sm ring-1 ring-white/80 dark:ring-line">Yes</span></div>)}
        {flow.actions.map((a, i) => { const acc = links.accounts.find((x) => x.id === a.accountId); return (
          <div key={i}>{line()}<button type="button" onClick={() => onEdit(flow)} className={node}>{done()}<span className="flex items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-sunken"><ArrowRight size={16} aria-hidden /></span><span className="min-w-0"><span className="block text-[11px] text-muted">Action</span><span className="block truncate text-[14px] font-semibold">{STEP[a.type].label}</span></span></span><span className={`${detail} ${acc ? "" : "text-danger-ink"}`}>{acc ? `${provider(acc.provider).name} · ${acc.label}` : "Connect an account first"}</span></button></div>); })}
        {line()}<button type="button" onClick={() => onEdit(flow)} className="mx-auto flex items-center gap-1.5 rounded-full bg-solid px-3.5 py-1.5 text-[12px] font-semibold shadow-sm ring-1 ring-white/80 hover:bg-primary hover:text-on-primary dark:ring-line"><Plus size={13} aria-hidden />Add step</button>
      </section>

      <section aria-labelledby="det" className="rounded-card bg-surface p-5">
        <div className="flex items-center justify-between"><h2 id="det" className="text-[15px] font-semibold">{flow.name || "Untitled"}</h2><button type="button" onClick={() => onEdit(flow)} className="text-[12px] font-semibold text-info-ink hover:underline">Edit</button></div>
        <p className="mt-1 text-[12px] text-muted">{flow.enabled ? "Switched on: it runs by itself." : "Switched off: nothing runs."}</p>
        <div className="mt-4 flex gap-2"><Button onClick={() => dispatch({ type: "testFlow", id: flow.id })}><FlaskConical size={15} aria-hidden />Test run</Button><Button variant="primary" onClick={() => dispatch({ type: "toggleFlow", id: flow.id, on: !flow.enabled })}>{flow.enabled ? "Switch off" : "Switch on"}</Button></div>
        <div className="mt-5 rounded-[18px] bg-sunken p-4"><div className="flex items-baseline justify-between text-[13px]"><span className="font-semibold">Runs so far</span>{rate !== null && <span className={`text-[11px] font-bold ${rate >= 90 ? "text-ok-ink" : "text-danger-ink"}`}>{rate}% success</span>}</div>
          <div className="mt-3 flex h-14 items-end gap-[3px]" aria-hidden>{runs.slice(0, 24).reverse().map((r) => <span key={r.id} className={`flex-1 rounded-full ${r.status === "succeeded" ? "bg-fg" : "bg-danger"}`} style={{ height: r.status === "succeeded" ? "100%" : "45%" }} />)}{!runs.length && <span className="h-px flex-1 bg-fg/20" />}</div>
          <p className="mt-2 text-[11px] text-muted">{last ? `Last run ${fmtDateTime(last.at)}` : "Press Test run to see it work."}</p></div>
        {last && <ul className="mt-3 space-y-1 text-[12px] text-muted">{last.lines.slice(0, 4).map((l, i) => <li key={i} className="flex gap-2"><Check size={12} aria-hidden className="mt-0.5 shrink-0" />{l}</li>)}</ul>}
      </section>
    </div>
  );
}
