"use client";

import { Check, CircleAlert, FlaskConical, ShieldCheck, TriangleAlert } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { ErrorState, Skeleton } from "@/components/automation/kit";
import { Button, Field, Modal, Pill } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { errorText, useQuery } from "@/lib/automation/hooks";
import { checkAll, configToSend, initialValues, lacking, listCategories, RISK_SHORT, type InstallResult, type LibraryCategory, type LibraryDetail, type LibraryParam, type LibrarySummary, type Values } from "@/lib/automation/library";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { PreviewResult } from "@/lib/automation/types";
import { useGo } from "./shared";

const WHEN: Record<string, string> = { event: "When something happens", schedule: "On a schedule", webhook: "When another system posts to it", manual: "When someone starts it" };
const ROLE: Record<string, string> = { owner: "an owner", manager: "a manager", supervisor: "a supervisor" };

/** The template library: 26 ready-made workflows by category. Choosing one opens the install wizard; nothing is switched on by installing. */
export function LibraryShelf({ items, categories, canWrite }: { items: LibrarySummary[]; categories: LibraryCategory[]; canWrite: boolean }) {
  const [cat, setCat] = useState<string>(""), [open, setOpen] = useState<LibrarySummary | null>(null);
  const groups = useMemo(() => listCategories(items, categories), [items, categories]);
  if (!items.length) return null;
  const shown = cat ? groups.filter((g) => g.id === cat) : groups;
  return (
    <section aria-labelledby="library-h" className="px-4 pb-2 pt-4 sm:px-6">
      <h2 id="library-h" className="text-[16px] font-semibold">Template library</h2>
      <p className="mt-0.5 max-w-[640px] text-[13px] text-muted">{items.length} ready-made workflows. Installing one makes an ordinary draft you can change and test. Nothing is switched on until you publish it, and anything that could reach a buyer, change a record or create an invoice asks you to confirm first.</p>
      <div role="group" aria-label="Library categories" className="mt-3 flex flex-wrap gap-1.5">
        {[{ id: "", name: `All (${items.length})` }, ...groups.map((g) => ({ id: g.id, name: `${g.name} (${g.items.length})` }))].map((c) => (
          <button key={c.id} type="button" aria-pressed={cat === c.id} onClick={() => setCat(c.id)} className={`rounded-full px-3 py-1.5 text-[13px] font-medium ring-1 ring-line ${cat === c.id ? "bg-primary text-on-primary" : "bg-solid hover:bg-sunken"}`}>{c.name}</button>
        ))}
      </div>
      {shown.map((g) => (
        <div key={g.id} className="mt-4">
          <h3 className="text-[14px] font-semibold">{g.name}</h3>
          <p className="mb-2 text-[12px] text-muted">{g.blurb}</p>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={g.name}>
            {g.items.map((t) => (
              <li key={t.id} className="flex flex-col rounded-xl bg-solid p-4 ring-1 ring-line">
                <h4 className="text-[14px] leading-snug font-semibold">{t.name}</h4>
                <p className="mt-1.5 line-clamp-3 flex-1 text-[13px] text-muted" title={t.description}>{t.description}</p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  <Pill tone="muted">{WHEN[t.trigger.kind]}</Pill>
                  {t.requiredParams > 0 && <Pill tone="info">{t.requiredParams === 1 ? "1 setting needed" : `${t.requiredParams} settings needed`}</Pill>}
                  {t.risks.length > 0 && <Pill tone="warn" icon={TriangleAlert}>Asks you to confirm</Pill>}
                </div>
                <div className="mt-3"><Button variant="ghost" className="bg-sunken hover:bg-primary hover:text-on-primary" onClick={() => setOpen(t)}>{canWrite ? "Set up this workflow" : "See what it does"}</Button></div>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {open && <InstallWizard summary={open} canWrite={canWrite} onClose={() => setOpen(null)} />}
    </section>
  );
}

type Phase = "review" | "setup" | "done";
function InstallWizard({ summary, canWrite, onClose }: { summary: LibrarySummary; canWrite: boolean; onClose: () => void }) {
  const { can } = useSession(), go = useGo();
  const q = useQuery<LibraryDetail>(`/workflow-templates/${encodeURIComponent(summary.id)}`);
  const [phase, setPhase] = useState<Phase>("review"), [result, setResult] = useState<InstallResult | null>(null);
  const t = q.data;
  const needInstall = t ? lacking(t.permissions.install, can) : [];
  return (
    <Modal title={summary.name} onClose={onClose} wide>
      <ol className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted" aria-label="Steps">
        {(["review", "setup", "done"] as Phase[]).map((p, i) => <li key={p} aria-current={phase === p ? "step" : undefined} className={phase === p ? "font-semibold text-fg" : ""}>{i + 1}. {p === "review" ? "Review" : p === "setup" ? "Set up" : "Test and publish"}</li>)}
      </ol>
      {q.error ? <ErrorState compact error={q.error} onRetry={q.reload} /> : !t ? <Skeleton className="h-40 w-full" /> :
        phase === "review" ? <Review t={t} lack={needInstall} canWrite={canWrite} onNext={() => setPhase("setup")} onClose={onClose} /> :
        phase === "setup" ? <Setup t={t} onBack={() => setPhase("review")} onInstalled={(r) => { setResult(r); setPhase("done"); }} /> :
        result && <Done t={t} r={result} onOpen={() => go(`/automation/builder?workflow=${result.workflow.id}`)} onClose={onClose} />}
    </Modal>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return <div><h3 className="mb-1 text-[13px] font-semibold">{title}</h3><ul className="list-disc space-y-0.5 pl-5 text-[13px] text-muted">{items.map((x) => <li key={x}>{x}</li>)}</ul></div>;
}

function Review({ t, lack, canWrite, onNext, onClose }: { t: LibraryDetail; lack: string[]; canWrite: boolean; onNext: () => void; onClose: () => void }) {
  return (
    <div className="space-y-4 text-[14px]">
      <p className="text-muted">{t.description}</p>
      <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
        <div><dt className="font-semibold">Starts</dt><dd className="text-muted">{WHEN[t.trigger.kind]}: {t.trigger.summary}</dd></div>
        <div><dt className="font-semibold">Version</dt><dd className="text-muted">{t.version}, {t.graph.nodes.length} steps</dd></div>
        <div><dt className="font-semibold">Needs these permissions</dt><dd className="text-muted">{t.permissions.install.join(", ")}</dd></div>
        <div><dt className="font-semibold">To go live, also</dt><dd className="text-muted">{t.permissions.publish.join(", ")}</dd></div>
      </dl>
      {lack.length > 0 && <p role="alert" className="flex items-start gap-2 rounded-field bg-warn-soft px-3 py-2 text-[13px] text-warn-ink"><CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />Your role cannot install this one. It needs: {lack.join(", ")}. Ask an owner.</p>}
      {t.risks.length > 0 && (
        <div className="rounded-field bg-warn-soft px-3 py-2.5 text-[13px] text-warn-ink">
          <p className="flex items-center gap-2 font-semibold"><TriangleAlert size={16} aria-hidden />Read before it goes live</p>
          <ul className="mt-1 list-disc pl-5">{t.risks.map((r) => <li key={r.kind}>{r.label}</li>)}</ul>
          <p className="mt-1">Installing only makes a draft. Publishing needs your explicit confirmation, and each of those steps waits for a person to approve it first.</p>
        </div>
      )}
      <List title="Who has to approve" items={t.approvals} />
      {t.approvalSteps.length > 0 && <p className="text-[12px] text-muted">{t.approvalSteps.map((a) => `${a.name}: ${ROLE[a.role] ?? a.role}, within ${a.waitHours} hours, then ${a.onTimeout === "escalate" ? "it goes up a level" : "it counts as a no"}`).join(" · ")}</p>}
      <List title="If something goes wrong" items={t.failureHandling} />
      <div><h3 className="mb-1 text-[13px] font-semibold">Steps</h3>
        <ol className="list-decimal space-y-0.5 pl-5 text-[13px]">{t.graph.nodes.map((n) => <li key={n.id}><b>{n.name ?? n.id}</b> <code className="font-mono text-[12px] text-muted">{n.type}</code></li>)}</ol></div>
      <details className="rounded-field bg-sunken px-3 py-2 text-[13px]"><summary className="cursor-pointer font-semibold">Documentation</summary><div className="mt-2 whitespace-pre-wrap text-muted">{t.documentation}</div></details>
      <div className="flex justify-end gap-2"><Button onClick={onClose}>Close</Button>{canWrite && <Button variant="primary" onClick={onNext} disabled={lack.length > 0}>Continue to settings</Button>}</div>
    </div>
  );
}

function Setup({ t, onBack, onInstalled }: { t: LibraryDetail; onBack: () => void; onInstalled: (r: InstallResult) => void }) {
  const [name, setName] = useState(t.name), [values, setValues] = useState<Values>(() => initialValues(t.params));
  const [shown, setShown] = useState(false), [err, setErr] = useState<string[] | null>(null), [busy, setBusy] = useState(false);
  const problems = useMemo(() => checkAll(t.params, values), [t.params, values]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setShown(true);
    const bad = Object.keys(problems).filter((k) => t.params.find((p) => p.key === k && (p.required || values[k]))).filter((k) => !(t.params.find((p) => p.key === k)!.required && values[k] === ""));
    if (!name.trim()) { setErr(["Give the workflow a name."]); return; }
    if (bad.length) { setErr(null); return; }
    setBusy(true); setErr(null);
    try { onInstalled(await api.post<InstallResult>(`/workflow-templates/${encodeURIComponent(t.id)}/install`, { name: name.trim(), config: configToSend(t.params, values) })); }
    catch (x) { setErr([errorText(x), ...(x instanceof ApiError ? x.problems : [])]); setBusy(false); }
  };
  return (
    <form noValidate onSubmit={submit} className="space-y-4">
      <p className="text-[13px] text-muted">These are the settings “{t.name}” asks for. A setting marked needed can be filled in later, in the builder, but the workflow cannot be published until it is.</p>
      <Field label="Workflow name" hint="You can rename it later.">{(p) => <input {...p} autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      {t.params.map((p) => <ParamField key={p.key} p={p} value={values[p.key]} error={shown ? problems[p.key] : undefined} onChange={(v) => setValues({ ...values, [p.key]: v })} />)}
      {err && <div role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err.map((m, i) => <p key={i}>{m}</p>)}</div>}
      <div className="flex justify-end gap-2"><Button onClick={onBack} disabled={busy}>Back</Button><Button type="submit" variant="primary" disabled={busy}>Install as a draft</Button></div>
    </form>
  );
}

function ParamField({ p, value, error, onChange }: { p: LibraryParam; value: string | string[] | undefined; error?: string; onChange: (v: string | string[]) => void }) {
  const label = p.required && p.default === undefined ? `${p.label} (needed)` : p.label;
  const hint = <>{p.help}{p.default === undefined && p.sample ? <> Example: <code className="font-mono">{String(p.sample)}</code></> : null}</>;
  if (p.type === "multichoice") {
    const cur = Array.isArray(value) ? value : [];
    return <fieldset><legend className="mb-1.5 text-[13px] font-medium">{label}</legend><div className="flex flex-wrap gap-3">{p.options?.map((o) => <label key={o.value} className="flex items-center gap-1.5 text-[13px]"><input type="checkbox" checked={cur.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...cur, o.value] : cur.filter((x) => x !== o.value))} />{o.label}</label>)}</div><p className="mt-1 text-[12px] text-muted">{p.help}</p>{error && <p className="text-[12px] text-danger-ink">{error}</p>}</fieldset>;
  }
  return (
    <Field label={label} hint={hint} error={error}>
      {(f) => p.type === "choice" || p.type === "weekday"
        ? <select {...f} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>{p.default === undefined && <option value="">Choose…</option>}{p.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        : p.type === "multiline" ? <textarea {...f} rows={3} maxLength={p.max ?? 200} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
        : <input {...f} type={p.type === "time" ? "time" : p.type === "integer" || p.type === "number" ? "number" : p.type === "url" ? "url" : "text"} min={p.min} max={p.max} inputMode={p.type === "integer" ? "numeric" : undefined} maxLength={p.type === "url" ? 500 : p.max ?? 200} placeholder={p.default === undefined ? String(p.sample) : undefined} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

function Done({ t, r, onOpen, onClose }: { t: LibraryDetail; r: InstallResult; onOpen: () => void; onClose: () => void }) {
  const { can } = useSession(), toast = useToast();
  const [test, setTest] = useState<PreviewResult | null>(null), [testing, setTesting] = useState(false), [testErr, setTestErr] = useState<string | null>(null);
  const [sure, setSure] = useState(false), [publishing, setPublishing] = useState(false), [pubErr, setPubErr] = useState<string | null>(null), [live, setLive] = useState(false);
  const errors = r.issues.filter((i) => i.level === "error");
  const needPublish = lacking(t.permissions.publish, can), mayTest = !lacking(t.permissions.test, can).length;
  const runTest = async () => {
    setTesting(true); setTestErr(null);
    try {
      const v = await api.get<{ graph: unknown }>(`/workflows/${r.workflow.id}/versions/1`);
      setTest(await api.post<PreviewResult>("/workflows/preview", { graph: v.graph, ...(t.testPayload ? { payload: t.testPayload } : {}) }));
    } catch (x) { setTestErr(errorText(x)); } finally { setTesting(false); }
  };
  const publish = async () => {
    setPublishing(true); setPubErr(null);
    try { await api.post(`/workflows/${r.workflow.id}/publish`, r.requiresConfirmation ? { confirm: true } : {}); setLive(true); toast.ok("Published. The workflow is now live."); }
    catch (x) { setPubErr(errorText(x) + (x instanceof ApiError && x.problems.length ? `: ${x.problems.join("; ")}` : "")); } finally { setPublishing(false); }
  };
  return (
    <div className="space-y-4 text-[14px]">
      <p className="flex items-center gap-2 font-semibold"><Check size={17} className="text-ok-ink" aria-hidden />“{r.workflow.name}” was created as a draft. It is not running.</p>
      {r.missing.length > 0 && <p role="alert" className="rounded-field bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">Still needed before it can be published: {r.missing.map((k) => t.params.find((p) => p.key === k)?.label ?? k).join(", ")}. Open it in the builder to fill {r.missing.length === 1 ? "it" : "them"} in.</p>}
      {errors.length > 0 && <ul className="list-disc space-y-0.5 rounded-field bg-danger-soft py-2 pl-7 pr-3 text-[13px] text-danger-ink">{errors.slice(0, 6).map((i, n) => <li key={n}>{i.message}</li>)}</ul>}
      <section aria-labelledby="test-h" className="rounded-xl bg-solid p-3 ring-1 ring-line">
        <h3 id="test-h" className="flex items-center gap-2 text-[14px] font-semibold"><FlaskConical size={16} aria-hidden />Test it first</h3>
        <p className="mt-0.5 text-[13px] text-muted">Plays the draft with example data. Nothing is sent, created or changed.{t.testPayload ? "" : " The start of this workflow carries no data of its own, so the play uses a made-up example."}</p>
        <div className="mt-2"><Button onClick={runTest} disabled={testing || r.incomplete || !mayTest}>{testing ? "Playing…" : "Test on paper"}</Button>{r.incomplete && <span className="ml-2 text-[12px] text-muted">Fill in the missing settings first.</span>}</div>
        {testErr && <p role="alert" className="mt-2 text-[13px] text-danger-ink">{testErr}</p>}
        {test && (test.ok ? (
          <div className="mt-2 text-[13px]"><p className="font-semibold">{test.outcome === "succeeded" ? "The play reached the end." : test.outcome === "failed" ? "The play stopped at a failing step." : "The play was cut off at the step limit."}</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-5">{test.steps.map((s) => <li key={s.nodeId}><b>{s.name}</b> <span className="text-muted">{s.note}</span></li>)}</ol>
            <p className="mt-1 text-muted">For a closer look with your own examples, open it in the builder and use Play.</p></div>
        ) : <p className="mt-2 text-[13px] text-danger-ink">{test.unsupported ?? "This workflow cannot be played yet."}</p>)}
      </section>
      <section aria-labelledby="pub-h" className="rounded-xl bg-solid p-3 ring-1 ring-line">
        <h3 id="pub-h" className="flex items-center gap-2 text-[14px] font-semibold"><ShieldCheck size={16} aria-hidden />Publish</h3>
        {live ? <p className="mt-1 text-[13px] text-ok-ink">It is live.</p> : <>
          <p className="mt-0.5 text-[13px] text-muted">Publishing makes it run on its own. Leave it as a draft until you are happy with the test.</p>
          {r.requiresConfirmation && <><ul className="mt-2 list-disc pl-5 text-[13px] text-warn-ink">{r.risks.map((k) => <li key={k.kind}>{RISK_SHORT[k.kind]}: {k.label}</li>)}</ul>
            <label className="mt-2 flex items-start gap-2 text-[13px]"><input type="checkbox" className="mt-0.5" checked={sure} onChange={(e) => setSure(e.target.checked)} />I have tested it, and I understand it can have these real effects once it is live.</label></>}
          {needPublish.length > 0 && <p className="mt-2 text-[12px] text-muted">Your role cannot publish this one (needs {needPublish.join(", ")}).</p>}
          {pubErr && <p role="alert" className="mt-2 text-[13px] text-danger-ink">{pubErr}</p>}
          <div className="mt-2"><Button variant="primary" onClick={publish} disabled={publishing || r.incomplete || needPublish.length > 0 || (r.requiresConfirmation && !sure)}>{publishing ? "Publishing…" : "Publish and go live"}</Button></div></>}
      </section>
      <div className="flex justify-end gap-2"><Button onClick={onClose}>Close</Button><Button variant="primary" onClick={onOpen}>Open in the builder</Button></div>
    </div>
  );
}
