"use client";

import { TEMPLATE_VARIABLES, type TemplateDto, type TemplatePreviewDto } from "@exora/shared";
import { ChevronDown, Copy, Eye, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Empty, Field, Modal, Panel } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { textToHtml, usedVariables } from "@/lib/email/plain";
import { problemText, useList } from "@/lib/email/use";
import { Problem, Success } from "./bits";

const VAR = new Map<string, (typeof TEMPLATE_VARIABLES)[number]>(TEMPLATE_VARIABLES.map((v) => [v.name, v]));
/** Starting points, so nobody faces a blank page. They use only the details the system fills in by itself. */
const EXAMPLES: { name: string; subject: string; body: string }[] = [
  { name: "Order completed", subject: "Your order is complete, {{customer_name}}", body: "Hello {{customer_name}},\n\nYour order has been successfully completed. Thank you for choosing {{company_name}}.\n\nKind regards,\n{{sender_name}}" },
  { name: "Order update", subject: "An update on your order", body: "Hello {{customer_name}},\n\nYour order {{order_code}} is now: {{order_status}}.\n\nYou can follow it here: {{tracking_url}}\n\nKind regards,\n{{sender_name}}\n{{company_name}}" },
  { name: "Payment reminder", subject: "Reminder: invoice {{invoice_number}}", body: "Hello {{customer_name}},\n\nThis is a friendly reminder that invoice {{invoice_number}} for {{invoice_amount}} is due on {{invoice_due_date}}.\n\nIf you have already paid, thank you, and please ignore this message.\n\nKind regards,\n{{sender_name}}\n{{company_name}}" },
];

/** Reusable emails. Write them once with details like {{customer_name}}, and use them when writing or in automatic rules. */
export function Templates() {
  const list = useList<TemplateDto[]>("/email/templates");
  const [edit, setEdit] = useState<TemplateDto | "new" | null>(null);
  const [err, setErr] = useState<string | null>(null), [ok, setOk] = useState<string | null>(null);
  const [del, setDel] = useState<TemplateDto | null>(null);
  const [busy, setBusy] = useState(false);
  const items = list.data ?? [];
  const run = async (fn: () => Promise<void>, done?: string) => { setBusy(true); setErr(null); setOk(null); try { await fn(); if (done) setOk(done); list.reload(); } catch (e) { setErr(problemText(e)); } finally { setBusy(false); } };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-[14px] text-muted">Write an email once, then use it whenever you need it. Details such as the customer&apos;s name are filled in for you.</p>
        <Button variant="primary" onClick={() => setEdit("new")}><Plus size={16} aria-hidden />New template</Button>
      </div>
      {err && <Problem>{err}</Problem>}{ok && <Success>{ok}</Success>}{list.error && <Problem>{list.error}</Problem>}
      <Panel flush>
        {list.loading && !list.data ? <p className="px-5 py-10 text-center text-muted" aria-busy>Loading…</p>
          : !items.length ? <Empty title="No templates yet">Start with an example and change it to suit you.<div className="mt-4 flex flex-wrap justify-center gap-2">{EXAMPLES.map((x) => <Button key={x.name} onClick={() => void run(async () => { await api.post("/email/templates", { name: x.name, subject: x.subject, bodyHtml: textToHtml(x.body), bodyText: x.body }); }, `“${x.name}” is ready to use.`)}>{x.name}</Button>)}</div></Empty>
          : <ul>{items.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-5 py-3.5 first:border-t-0">
              <div className="min-w-0 flex-1"><p className="truncate text-[14px] font-semibold">{t.name}</p><p className="truncate text-[13px] text-muted">{t.subject}</p></div>
              <div className="flex flex-wrap gap-1.5">
                <Button disabled={busy} onClick={() => setEdit(t)}><Pencil size={14} aria-hidden />Edit</Button>
                <Button disabled={busy} onClick={() => void run(async () => { await api.post(`/email/templates/${t.id}/duplicate`, {}); }, "Copied.")}><Copy size={14} aria-hidden />Duplicate</Button>
                <Button variant="danger" disabled={busy} onClick={() => setDel(t)}><Trash2 size={14} aria-hidden />Delete</Button>
              </div>
            </li>))}</ul>}
      </Panel>
      {edit && <Editor t={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setOk("Saved."); list.reload(); }} />}
      {del && (
        <Modal title={`Delete “${del.name}”?`} onClose={() => setDel(null)}>
          <p className="text-[14px] text-muted">This can&apos;t be undone. Emails already sent from it are not affected.</p>
          <div className="mt-5 flex justify-end gap-2"><Button onClick={() => setDel(null)}>Keep it</Button><Button variant="danger" disabled={busy} onClick={() => void run(async () => { try { await api.del(`/email/templates/${del.id}`); } finally { setDel(null); } }, "Deleted.")}>Delete</Button></div>
        </Modal>
      )}
    </div>
  );
}

function Editor({ t, onClose, onSaved }: { t: TemplateDto | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(t?.name ?? ""), [subject, setSubject] = useState(t?.subject ?? ""), [text, setText] = useState(t?.bodyText ?? "");
  // The simple editor writes plain paragraphs. A template that already has its own design keeps it unless the HTML box is opened and changed.
  const [html, setHtml] = useState(t?.bodyHtml ?? ""), [advanced, setAdvanced] = useState(false), [htmlTouched, setHtmlTouched] = useState(false);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const [pv, setPv] = useState<{ sig: string; p?: TemplatePreviewDto; err?: string } | null>(null);
  const focus = useRef<"subject" | "body">("body");
  const sRef = useRef<HTMLInputElement>(null), bRef = useRef<HTMLTextAreaElement>(null);
  const designed = !!t && t.bodyHtml !== textToHtml(t.bodyText);
  // The message box keeps a designed template's own HTML until its words are changed; changing them rewrites it as plain paragraphs.
  const keepDesign = designed && text === t!.bodyText;
  const bodyHtml = advanced && htmlTouched ? html : keepDesign ? t!.bodyHtml : textToHtml(text || " ");
  const unknown = usedVariables(subject, text, advanced ? html : "").filter((n) => !VAR.has(n));

  // The preview follows what is typed, half a second after the last key. An answer only counts for the text it was made from.
  const sig = JSON.stringify([subject, text, bodyHtml]), empty = !subject.trim() && !text.trim();
  useEffect(() => {
    if (empty) return;
    const timer = setTimeout(() => {
      api.post<TemplatePreviewDto>("/email/templates/preview", { subject: subject || " ", bodyHtml: bodyHtml || " ", bodyText: text || " " }).then((p) => setPv({ sig, p })).catch((e) => setPv({ sig, err: problemText(e) }));
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, empty]);
  const preview = !empty && pv?.sig === sig ? (pv.p ?? null) : null, previewErr = !empty && pv?.sig === sig ? (pv.err ?? null) : null;

  const insert = (n: string) => {
    const tag = `{{${n}}}`, el = focus.current === "subject" ? sRef.current : bRef.current, set = focus.current === "subject" ? setSubject : setText;
    const at = el?.selectionStart ?? 0, end = el?.selectionEnd ?? at;
    set((v) => v.slice(0, at) + tag + v.slice(end));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + tag.length, at + tag.length); });
  };
  async function save() {
    setErr(null);
    if (!name.trim()) { setErr("Give the template a name so you can find it later."); return; }
    if (!subject.trim() || !text.trim()) { setErr("Add a subject and a message."); return; }
    if (unknown.length) { setErr(`"${unknown[0]}" isn't one of the details we can fill in. Pick from the list instead.`); return; }
    setBusy(true);
    try {
      const body = { name: name.trim(), subject: subject.trim(), bodyHtml, bodyText: text };
      if (t) await api.put(`/email/templates/${t.id}`, body); else await api.post("/email/templates", body);
      onSaved();
    } catch (e) { setErr(e instanceof ApiError && e.problems.length ? `${e.message} ${e.problems.join(" ")}` : problemText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title={t ? "Edit template" : "New template"} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
        {!t && <div className="flex flex-wrap items-center gap-2"><span className="text-[13px] text-muted">Start from an example:</span>{EXAMPLES.map((x) => <button key={x.name} type="button" onClick={() => { setName(name || x.name); setSubject(x.subject); setText(x.body); }} className="min-h-[36px] rounded-full bg-sunken px-3.5 text-[13px] font-medium hover:bg-primary hover:text-on-primary">{x.name}</button>)}</div>}
        <Field label="Template name" hint="Only you and your team see this.">{(p) => <input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Order completed" />}</Field>
        <Field label="Subject">{(p) => <input {...p} ref={sRef} value={subject} onFocus={() => { focus.current = "subject"; }} onChange={(e) => setSubject(e.target.value)} maxLength={200} />}</Field>
        <Field label="Message">{(p) => <textarea {...p} ref={bRef} value={text} rows={9} onFocus={() => { focus.current = "body"; }} onChange={(e) => setText(e.target.value)} className="field min-h-[200px] resize-y py-3 leading-relaxed" />}</Field>
        <div><p className="mb-1.5 text-[13px] font-medium">Insert a detail</p><div className="flex flex-wrap gap-2">{TEMPLATE_VARIABLES.map((v) => <button key={v.name} type="button" onClick={() => insert(v.name)} className="min-h-[36px] rounded-full bg-sunken px-3.5 text-[13px] font-medium hover:bg-primary hover:text-on-primary">{v.label}</button>)}</div></div>
        {unknown.length > 0 && <Problem>&ldquo;{unknown[0]}&rdquo; isn&apos;t one of the details we can fill in. Pick from the list above.</Problem>}

        <div className="rounded-[20px] bg-sunken p-4">
          <p className="mb-2 flex items-center gap-2 text-[13px] font-semibold"><Eye size={15} aria-hidden />How it looks</p>
          {previewErr ? <p className="text-[13px] text-danger-ink">{previewErr}</p> : preview ? (
            <div className="space-y-2">
              {preview.samples.length > 0 && <p className="text-[12px] text-muted">Example values are shown for {preview.samples.map((n) => VAR.get(n)?.label.toLowerCase() ?? n).join(", ")}.</p>}
              <p className="text-[13px]"><span className="text-muted">Subject: </span><b className="font-semibold">{preview.subject}</b></p>
              <iframe title="Template preview" sandbox="" srcDoc={preview.html} className="h-44 w-full rounded-[12px] bg-white" />
            </div>
          ) : <p className="text-[13px] text-muted">Write something to see how it looks.</p>}
        </div>

        <div>
          <button type="button" aria-expanded={advanced} onClick={() => { if (!advanced && !htmlTouched) setHtml(designed ? t!.bodyHtml : textToHtml(text || " ")); setAdvanced(!advanced); }} className="inline-flex min-h-[40px] items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-fg"><ChevronDown size={16} aria-hidden className={`transition-transform ${advanced ? "rotate-180" : ""}`} />Advanced: edit the HTML</button>
          {advanced && (
            <div className="mt-2 space-y-2">
              <p className="text-[13px] text-muted">For people who know HTML. Unsafe parts (scripts, forms) are removed when the email is sent. The plain message above is used for email programs that cannot show HTML.</p>
              <textarea aria-label="Email HTML" value={html} rows={10} onChange={(e) => { setHtml(e.target.value); setHtmlTouched(true); }} spellCheck={false} className="field min-h-[200px] resize-y py-3 font-mono text-[12.5px]" />
            </div>
          )}
        </div>
        {err && <Problem>{err}</Problem>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save template"}</Button></div>
      </form>
    </Modal>
  );
}
