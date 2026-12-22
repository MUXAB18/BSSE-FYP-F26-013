"use client";

import { attachmentProblem, EMAIL_LIMITS, TEMPLATE_VARIABLES, type CustomerLookupDto, type EmailAccountDto, type EmailMessageDetailDto, type TemplateDto, type TemplatePreviewDto } from "@exora/shared";
import { CalendarClock, ChevronDown, Eye, FileText, LoaderCircle, Paperclip, Save, Send, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Field, Modal, Pill } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { fileToBase64, recipientsText, sizeText, statusInfo, textToHtml, usedVariables } from "@/lib/email/plain";
import { nowMs, problemText, useList } from "@/lib/email/use";
import { watchMessage } from "@/lib/email/watch";
import { IssueNote, Problem, Success } from "./bits";
import { Recipients } from "./recipients";

type FileIn = { filename: string; contentType: string; contentBase64: string; size: number };
type Kept = { id: string; filename: string; size: number };
const newKey = () => `compose-${crypto.randomUUID()}`;
const VAR = new Map<string, (typeof TEMPLATE_VARIABLES)[number]>(TEMPLATE_VARIABLES.map((v) => [v.name, v]));
const TYPES = Object.entries({ pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", txt: "text/plain", csv: "text/csv", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
const typeOf = (f: File) => f.type || TYPES.find(([ext]) => f.name.toLowerCase().endsWith(`.${ext}`))?.[1] || "application/octet-stream";
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

type Sent = { phase: "sent"; message: EmailMessageDetailDto } | { phase: "draft"; at: Date } | null;

/** Write an email: To, Subject, Message. Everything else (Cc, Bcc, files, details to fill in, sending later) opens only when it is wanted. */
export function Compose() {
  const router = useRouter(), params = useSearchParams();
  const draftParam = params.get("draft"), customerParam = params.get("customerId");
  const accounts = useList<EmailAccountDto[]>("/email/accounts");
  const templates = useList<TemplateDto[]>("/email/templates");

  const [chosen, setChosen] = useState("");
  const [to, setTo] = useState<string[]>([]), [cc, setCc] = useState<string[]>([]), [bcc, setBcc] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState("");
  const [subject, setSubject] = useState(""), [body, setBody] = useState("");
  const [template, setTemplate] = useState<TemplateDto | null>(null);
  const [customer, setCustomer] = useState<CustomerLookupDto | null>(null);
  const [vars, setVars] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<FileIn[]>([]), [kept, setKept] = useState<Kept[]>([]);
  const [later, setLater] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"send" | "draft" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [out, setOut] = useState<Sent>(null);
  const [preview, setPreview] = useState<TemplatePreviewDto | { error: string } | null>(null);
  const [key, setKey] = useState(newKey);
  const [minNow] = useState(nowMs);
  const focus = useRef<"subject" | "body">("body");
  const subjectRef = useRef<HTMLInputElement>(null), bodyRef = useRef<HTMLTextAreaElement>(null);
  const stop = useRef({ stopped: false });
  useEffect(() => { const s = stop.current; return () => { s.stopped = true; }; }, []);

  const working = useMemo(() => (accounts.data ?? []).filter((a) => a.status === "connected" && a.phase === "ready"), [accounts.data]);
  // The default account is chosen for you: your own default, else the company's, else the only one. A choice you make wins while it still works.
  const accountId = working.some((a) => a.id === chosen) ? chosen : (working.find((a) => a.isDefault && a.mine) ?? working.find((a) => a.isDefault) ?? working[0])?.id ?? "";

  const pickCustomer = (c: CustomerLookupDto | null) => { setCustomer(c); if (c?.email) setTo((t) => (t.length ? t : [c.email!])); };
  // Open a saved draft, or start from a customer's page.
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    if (!draftParam || loaded.current === draftParam) return;
    loaded.current = draftParam;
    api.get<EmailMessageDetailDto>(`/email/messages/${draftParam}`).then(async (d) => {
      if (d.status !== "draft") { setError("That email has already been sent, so it can't be edited. You can write a new one."); return; }
      setDraftId(d.id); setTo(d.to); setCc(d.cc); setBcc(d.bcc); setReplyTo(d.replyTo ?? ""); setSubject(d.subject); setBody(d.bodyText); setVars(d.variables ?? {});
      setKept(d.attachments); if (d.cc.length || d.bcc.length || d.replyTo || d.attachments.length) setMore(true);
      if (d.connectionId) setChosen(d.connectionId);
      if (d.customerId) { const c = await api.get<CustomerLookupDto[]>("/email/customers", { id: d.customerId }); if (c[0]) setCustomer(c[0]); }
    }).catch((e) => setError(problemText(e)));
  }, [draftParam]);
  useEffect(() => {
    if (!customerParam || draftParam) return;
    api.get<CustomerLookupDto[]>("/email/customers", { id: customerParam }).then((c) => { if (c[0]) pickCustomer(c[0]); }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerParam]);

  const used = useMemo(() => usedVariables(subject, body), [subject, body]);
  const yours = used.filter((n) => VAR.get(n)?.from === "you");
  const needsCustomer = used.filter((n) => VAR.get(n)?.from === "customer" && !customer);
  const unknown = used.filter((n) => !VAR.has(n));

  const insert = (name: string) => {
    const tag = `{{${name}}}`, el = focus.current === "subject" ? subjectRef.current : bodyRef.current;
    const set = focus.current === "subject" ? setSubject : setBody;
    const at = el?.selectionStart ?? (focus.current === "subject" ? subject : body).length, end = el?.selectionEnd ?? at;
    set((v) => v.slice(0, at) + tag + v.slice(end));
    setTemplate(null);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + tag.length, at + tag.length); });
  };
  const applyTemplate = (t: TemplateDto | null) => { setTemplate(t); if (t) { setSubject(t.subject); setBody(t.bodyText); setPreview(null); } };

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setFileError(null);
    const next: FileIn[] = [...files];
    for (const f of Array.from(list)) {
      if (next.length + kept.length >= EMAIL_LIMITS.attachments) { setFileError(`You can attach up to ${EMAIL_LIMITS.attachments} files.`); break; }
      const p = f.size > EMAIL_LIMITS.attachmentBytes ? `"${f.name.slice(0, 40)}" is too large. Each file can be up to ${sizeText(EMAIL_LIMITS.attachmentBytes)}. Send a link instead.` : attachmentProblem({ filename: f.name, contentType: typeOf(f), size: f.size });
      if (p) { setFileError(p); continue; }
      next.push({ filename: f.name, contentType: typeOf(f), contentBase64: await fileToBase64(f), size: f.size });
    }
    setFiles(next);
  }

  const fields = () => ({
    ...(accountId ? { accountId } : {}), to, cc, bcc, ...(replyTo.trim() ? { replyTo: replyTo.trim().toLowerCase() } : {}),
    ...(customer ? { customerId: customer.id } : {}), variables: Object.fromEntries(Object.entries(vars).filter(([k, v]) => v.trim() && used.includes(k))),
    attachments: files.map(({ filename, contentType, contentBase64 }) => ({ filename, contentType, contentBase64 })), keepAttachmentIds: kept.map((k) => k.id),
  });

  async function saveDraft() {
    setBusy("draft"); setError(null);
    try {
      const b = { ...fields(), subject, bodyText: body, bodyHtml: body.trim() ? textToHtml(body) : "" };
      const d = draftId ? await api.put<EmailMessageDetailDto>(`/email/drafts/${draftId}`, b) : await api.post<EmailMessageDetailDto>("/email/drafts", b);
      setDraftId(d.id); setKept(d.attachments); setFiles([]); setOut({ phase: "draft", at: new Date() });
    } catch (e) { setError(problemText(e)); } finally { setBusy(null); }
  }

  async function send() {
    setError(null); setOut(null);
    if (!accountId) { setError("Connect an email account first, then come back to send."); return; }
    if (!to.length) { setError("Add at least one person to send this to."); return; }
    if (!subject.trim()) { setError("Add a subject so people know what the email is about."); return; }
    if (!body.trim() && !template) { setError("Write a message before sending."); return; }
    if (unknown.length) { setError(`"${unknown[0]}" isn't one of the details we can fill in. Remove it or pick one from the list.`); return; }
    if (needsCustomer.length) { setError(`Choose a customer so we can fill in ${VAR.get(needsCustomer[0]!)!.label.toLowerCase()}, or type it yourself.`); return; }
    const missing = yours.find((n) => !vars[n]?.trim());
    if (missing) { setError(`Fill in ${VAR.get(missing)!.label.toLowerCase()} below, or remove it from the message.`); return; }
    let sendAt: string | undefined;
    if (later !== null) {
      const d = new Date(later);
      if (!later || Number.isNaN(d.getTime()) || d.getTime() < nowMs() + 60_000) { setError("Pick a time in the future for sending later."); return; }
      if (d.getTime() > nowMs() + EMAIL_LIMITS.scheduleDays * 86_400_000) { setError(`You can schedule an email up to ${EMAIL_LIMITS.scheduleDays} days ahead.`); return; }
      sendAt = d.toISOString();
    }
    setBusy("send");
    try {
      // A template used exactly as it is goes as the template, so its design is kept. Anything typed goes as plain text.
      const asTemplate = template && subject === template.subject && body === template.bodyText;
      const b = { ...fields(), ...(asTemplate ? { templateId: template.id } : { subject: subject.trim(), bodyText: body }), ...(sendAt ? { sendAt } : {}), ...(draftId ? { draftId } : {}), idempotencyKey: key };
      const m = await api.post<EmailMessageDetailDto>("/email/messages", b);
      setOut({ phase: "sent", message: m }); setDraftId(null);
      if (draftParam) router.replace("/email?tab=write", { scroll: false });
      void watchMessage(m.id, (x) => setOut((o) => (o?.phase === "sent" && o.message.id === x.id ? { phase: "sent", message: x } : o)), stop.current);
    } catch (e) {
      setError(e instanceof ApiError && e.problems.length ? `${e.message} ${e.problems.join(" ")}` : problemText(e));
    } finally { setBusy(null); }
  }

  const again = () => { setOut(null); setTo([]); setCc([]); setBcc([]); setSubject(""); setBody(""); setTemplate(null); setVars({}); setFiles([]); setKept([]); setLater(null); setCustomer(null); setDraftId(null); setKey(newKey()); setError(null); };

  async function showPreview() {
    setPreview(null);
    try { setPreview(await api.post<TemplatePreviewDto>("/email/templates/preview", { subject, bodyHtml: textToHtml(body || " "), bodyText: body || " ", variables: Object.fromEntries(Object.entries(vars).filter(([, v]) => v.trim())) })); }
    catch (e) { setPreview({ error: problemText(e) }); }
  }

  if (out?.phase === "sent") return <SentPanel m={out.message} onAgain={again} />;
  if (accounts.data && !working.length) return (
    <div className="mx-auto max-w-md rounded-card bg-surface p-8 text-center">
      <h2 className="text-lg font-semibold">Connect your email first</h2>
      <p className="mt-1 text-[14px] text-muted">{(accounts.data ?? []).length ? "Your email account needs to be reconnected before you can send." : "Connect Gmail or Outlook once, and you can send email from here."}</p>
      <Link href="/settings?tab=email" className="mt-5 inline-flex min-h-[48px] items-center rounded-full bg-primary px-6 text-[14px] font-semibold text-on-primary hover:bg-primary-hover">Connect your email</Link>
    </div>
  );

  const total = files.reduce((n, f) => n + f.size, 0) + kept.reduce((n, f) => n + f.size, 0);
  return (
    <form className="mx-auto max-w-3xl space-y-5 rounded-card bg-surface p-5 sm:p-7" onSubmit={(e) => { e.preventDefault(); void send(); }} noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From">{(p) => (
          <select {...p} value={accountId} onChange={(e) => setChosen(e.target.value)} disabled={working.length < 2 && !!accountId}>
            {working.map((a) => <option key={a.id} value={a.id}>{a.address ?? a.label}{a.isDefault ? " (default)" : ""}</option>)}
          </select>
        )}</Field>
        <CustomerPicker value={customer} onChange={pickCustomer} />
      </div>

      <Recipients label="To" value={to} onChange={setTo} placeholder="name@company.com" hint={customer?.email && !to.length ? undefined : "Press Enter after each address."} />

      <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="inline-flex min-h-[40px] items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-fg"><ChevronDown size={16} aria-hidden className={`transition-transform ${more ? "rotate-180" : ""}`} />Cc, Bcc, reply address and attachments</button>
      {more && (
        <div className="space-y-4 rounded-[20px] bg-sunken p-4">
          <Recipients label="Cc" value={cc} onChange={setCc} hint="Everyone can see these people." />
          <Recipients label="Bcc" value={bcc} onChange={setBcc} hint="Hidden from the other people." />
          <Field label="Replies should go to (optional)">{(p) => <input {...p} type="email" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="sales@yourcompany.com" />}</Field>
          <div>
            <p className="mb-1.5 text-[13px] font-medium">Attachments</p>
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full bg-surface px-4 text-[14px] font-semibold ring-1 ring-line ring-inset hover:bg-solid"><Paperclip size={16} aria-hidden />Add files
              <input type="file" multiple className="sr-only" onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} /></label>
            <p className="mt-1 text-[13px] text-muted">Up to {EMAIL_LIMITS.attachments} files, {sizeText(EMAIL_LIMITS.attachmentBytes)} each. PDF, pictures, Word, Excel, PowerPoint, text. For anything bigger, send a link.</p>
            {fileError && <p role="alert" className="mt-2 text-[13px] text-danger-ink">{fileError}</p>}
            {(files.length > 0 || kept.length > 0) && (
              <ul className="mt-3 space-y-2">
                {kept.map((k) => <li key={k.id} className="flex items-center gap-3 rounded-[14px] bg-surface px-3 py-2 text-[13px]"><FileText size={15} aria-hidden /><span className="min-w-0 flex-1 truncate">{k.filename}</span><span className="text-muted">{sizeText(k.size)}</span><button type="button" aria-label={`Remove ${k.filename}`} onClick={() => setKept(kept.filter((x) => x.id !== k.id))} className="grid h-8 w-8 place-items-center rounded-full hover:bg-sunken"><X size={14} aria-hidden /></button></li>)}
                {files.map((f, i) => <li key={`${f.filename}-${i}`} className="flex items-center gap-3 rounded-[14px] bg-surface px-3 py-2 text-[13px]"><FileText size={15} aria-hidden /><span className="min-w-0 flex-1 truncate">{f.filename}</span><span className="text-muted">{sizeText(f.size)}</span><button type="button" aria-label={`Remove ${f.filename}`} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="grid h-8 w-8 place-items-center rounded-full hover:bg-sunken"><X size={14} aria-hidden /></button></li>)}
              </ul>
            )}
            {total > 4 * 1024 * 1024 && <p className="mt-2 text-[13px] text-warn-ink">These files add up to {sizeText(total)}. Some email providers refuse more than about 4 MB in one email.</p>}
          </div>
        </div>
      )}

      <Field label="Subject">{(p) => <input {...p} ref={subjectRef} value={subject} maxLength={EMAIL_LIMITS.subject} onFocus={() => { focus.current = "subject"; }} onChange={(e) => { setSubject(e.target.value); setTemplate((t) => (t && e.target.value === t.subject ? t : null)); }} placeholder="What is this about?" />}</Field>

      <div>
        <div className="mb-1.5 flex flex-wrap items-end justify-between gap-2">
          <label htmlFor="email-body" className="text-[13px] font-medium">Message</label>
          {(templates.data ?? []).length > 0 && (
            <select aria-label="Start from a template" className="field !min-h-[38px] !w-auto max-w-[240px] text-[13px]" value={template?.id ?? ""} onChange={(e) => applyTemplate((templates.data ?? []).find((t) => t.id === e.target.value) ?? null)}>
              <option value="">Start from a template…</option>
              {(templates.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
        </div>
        <textarea id="email-body" ref={bodyRef} value={body} rows={10} maxLength={EMAIL_LIMITS.bodyText} onFocus={() => { focus.current = "body"; }} onChange={(e) => { setBody(e.target.value); setTemplate((t) => (t && e.target.value === t.bodyText ? t : null)); }} className="field min-h-[220px] resize-y py-3 leading-relaxed" placeholder="Write your message…" />
        <details className="group mt-2">
          <summary className="inline-flex min-h-[40px] cursor-pointer list-none items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-fg"><ChevronDown size={16} aria-hidden className="transition-transform group-open:rotate-180" />Insert a detail (customer name, order status…)</summary>
          <div className="mt-2 flex flex-wrap gap-2">{TEMPLATE_VARIABLES.map((v) => <button key={v.name} type="button" onClick={() => insert(v.name)} className="min-h-[38px] rounded-full bg-sunken px-3.5 text-[13px] font-medium hover:bg-primary hover:text-on-primary">{v.label}</button>)}</div>
          <p className="mt-2 text-[13px] text-muted">The detail is filled in when the email is sent, for example “Hello <b>Nordball GmbH</b>”.</p>
        </details>
      </div>

      {(yours.length > 0 || needsCustomer.length > 0) && (
        <div className="space-y-3 rounded-[20px] bg-sunken p-4">
          <p className="text-[14px] font-semibold">Fill in the details</p>
          {needsCustomer.length > 0 && <p className="text-[13px] text-muted">Choose a customer above to fill in {needsCustomer.map((n) => VAR.get(n)!.label.toLowerCase()).join(" and ")}.</p>}
          <div className="grid gap-3 sm:grid-cols-2">{yours.map((n) => <Field key={n} label={VAR.get(n)!.label}>{(p) => <input {...p} value={vars[n] ?? ""} onChange={(e) => setVars({ ...vars, [n]: e.target.value })} placeholder={VAR.get(n)!.sample} maxLength={500} />}</Field>)}</div>
        </div>
      )}

      {later === null ? (
        <button type="button" onClick={() => setLater(localInput(new Date(nowMs() + 3_600_000)))} className="inline-flex min-h-[40px] items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-fg"><CalendarClock size={16} aria-hidden />Send later</button>
      ) : (
        <div className="flex flex-wrap items-end gap-3 rounded-[20px] bg-sunken p-4">
          <div className="min-w-[220px]"><Field label="Send on">{(p) => <input {...p} type="datetime-local" value={later} min={localInput(new Date(minNow))} onChange={(e) => setLater(e.target.value)} />}</Field></div>
          <Button onClick={() => setLater(null)}>Send now instead</Button>
        </div>
      )}

      {error && <Problem>{error}</Problem>}
      {out?.phase === "draft" && <Success>Draft saved at {out.at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}. You can find it under Activity → Drafts.</Success>}

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" type="submit" disabled={busy !== null} className="min-h-[52px] px-7 text-[15px]">{busy === "send" ? <><LoaderCircle size={17} className="animate-spin" aria-hidden />Sending…</> : <><Send size={17} aria-hidden />{later !== null ? "Schedule Email" : "Send Email"}</>}</Button>
        <Button disabled={busy !== null} onClick={() => void saveDraft()} className="min-h-[52px]">{busy === "draft" ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <Save size={16} aria-hidden />}Save Draft</Button>
        <Button disabled={busy !== null || (!subject && !body)} onClick={() => void showPreview()} className="min-h-[52px]"><Eye size={16} aria-hidden />Preview</Button>
      </div>

      {preview && (
        <Modal title="How it will look" onClose={() => setPreview(null)} wide>
          {"error" in preview ? <Problem>{preview.error}</Problem> : (
            <div className="space-y-3">
              {preview.samples.length > 0 && <p className="rounded-[14px] bg-info-soft p-3 text-[13px] text-info-ink">We used example values for {preview.samples.map((n) => VAR.get(n)?.label.toLowerCase() ?? n).join(", ")}. The real ones are filled in when you send.</p>}
              <p className="text-[14px]"><span className="text-muted">Subject: </span><b className="font-semibold">{preview.subject}</b></p>
              <iframe title="Email preview" sandbox="" srcDoc={preview.html} className="h-72 w-full rounded-[14px] bg-white" />
            </div>
          )}
        </Modal>
      )}
    </form>
  );
}

/** Choose a customer to fill in their name and address. Typing searches; nothing is chosen until you pick one. */
function CustomerPicker({ value, onChange }: { value: CustomerLookupDto | null; onChange: (c: CustomerLookupDto | null) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<CustomerLookupDto[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => { api.get<CustomerLookupDto[]>("/email/customers", { q: q.trim() || undefined }).then(setHits).catch(() => setHits([])); }, 250);
    return () => clearTimeout(t);
  }, [q, open]);
  if (value) return (
    <div><p className="mb-1.5 text-[13px] font-medium">Customer</p>
      <div className="flex min-h-[42px] items-center justify-between gap-2 rounded-[14px] bg-sunken pl-4 pr-1.5 text-[14px]"><span className="min-w-0 truncate font-medium">{value.name}</span><button type="button" aria-label="Remove customer" onClick={() => onChange(null)} className="grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-surface"><X size={14} aria-hidden /></button></div></div>
  );
  return (
    <div className="relative">
      <Field label="Customer (optional)" hint="Fills in their name and address for you.">{(p) => <input {...p} value={q} autoComplete="off" placeholder="Search by name" onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onBlur={() => setTimeout(() => setOpen(false), 150)} />}</Field>
      {open && hits.length > 0 && (
        <ul className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-[16px] bg-solid p-1 shadow-lg ring-1 ring-line">
          {hits.map((h) => <li key={h.id}><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(h); setQ(""); setOpen(false); }} className="flex min-h-[44px] w-full flex-col justify-center rounded-[12px] px-3 text-left hover:bg-sunken"><span className="text-[14px] font-medium">{h.name}</span><span className="text-[12px] text-muted">{h.email ?? "No email address on file"}</span></button></li>)}
        </ul>
      )}
    </div>
  );
}

/** After pressing Send: what is happening now, in words that never claim more than we know. */
function SentPanel({ m, onAgain }: { m: EmailMessageDetailDto; onAgain: () => void }) {
  const s = statusInfo(m);
  const [now] = useState(nowMs);
  const waiting = m.status === "queued" || m.status === "sending";
  return (
    <div className="mx-auto max-w-xl space-y-4 rounded-card bg-surface p-7 text-center" aria-live="polite">
      <span className={`mx-auto grid h-14 w-14 place-items-center rounded-full ${m.status === "failed" ? "bg-danger-soft text-danger-ink" : m.status === "accepted" ? "bg-ok-soft text-ok-ink" : "bg-info-soft text-info-ink"}`}>
        {waiting ? <LoaderCircle size={26} className="animate-spin" aria-hidden /> : m.status === "failed" ? <X size={26} aria-hidden /> : <Send size={24} aria-hidden />}
      </span>
      <div>
        <h2 className="text-xl font-semibold">{m.status === "accepted" ? "Email sent" : m.status === "failed" ? "The email didn't go out" : m.scheduledAt && waiting && new Date(m.scheduledAt).getTime() > now ? "Email scheduled" : "Sending your email…"}</h2>
        <p className="mt-1 text-[14px] text-muted">{m.subject} · to {recipientsText(m.to, m.cc.length)}</p>
      </div>
      <div className="flex justify-center"><Pill tone={s.tone}>{s.label}</Pill></div>
      {m.status === "accepted" && <p className="text-[14px] text-muted">{s.note}</p>}
      {m.status === "queued" && <p className="text-[14px] text-muted">{s.note}</p>}
      {m.issue && <div className="text-left"><IssueNote issue={m.issue} /></div>}
      <div className="flex flex-wrap justify-center gap-2 pt-1"><Button variant="primary" onClick={onAgain}>Write another email</Button><Link href="/email?tab=activity" className="inline-flex min-h-[42px] items-center rounded-full bg-sunken px-5 text-sm font-semibold hover:bg-primary hover:text-on-primary">See activity</Link></div>
    </div>
  );
}
