"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { AgentDetailDto, AgentRunDto, AgentToolDto, AiProviderDto } from "@exora/shared";
import { DataTable, EmptyState, ErrorState, SkeletonRows, StatusBadge, type Column } from "@/components/automation/kit";
import { Button, Field, PageHeader, Panel, Tabs } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, duration, relative, shortId, titleCase } from "@/lib/automation/format";
import { errorText, useCursorList, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import { Json } from "./executions";
import { NoModelNote } from "./agents";
import { RunView, Switch, isOpen, tookMs } from "./agent-bits";
import { useAct } from "./shared";

type Tab = "overview" | "settings" | "tools" | "try" | "runs";
const TABS: Tab[] = ["overview", "settings", "tools", "try", "runs"];
const firstTab = (): Tab => { if (typeof window === "undefined") return "overview"; const t = new URLSearchParams(window.location.search).get("tab"); return (TABS as string[]).includes(t ?? "") ? (t as Tab) : "overview"; };

const LIMIT_LABEL: Record<string, string> = { maxModelCalls: "Model calls", maxToolCalls: "Tool calls", maxInputBytes: "Input size (bytes)", maxToolResultBytes: "Tool result size (bytes)", maxOutputTokens: "Answer length (tokens)", maxRepairs: "Tries to repair a bad answer" };

/** One agent: what it is, which model it uses and its limits, which tools it may use, a place to try it, and its runs. */
export function AgentDetailPage({ id }: { id: string }) {
  const { can } = useSession(), act = useAct();
  const [tab, setTab] = useState<Tab>(firstTab);
  const q = useQuery<AgentDetailDto>(`/agents/${id}`, undefined, { poll: 15_000 });
  const providers = useQuery<{ items: AiProviderDto[]; configError: string | null }>("/agents/providers");
  const a = q.data, manage = can("agents.manage");
  const change = async (verb: "activate" | "pause" | "deactivate", done: string) => { if (await act(() => api.post(`/agents/${id}/${verb}`, {}), done)) q.reload(); };
  return (
    <>
      <PageHeader title={a?.name ?? "AI agent"} sub={a?.role}>
        <Link href="/automation/agents" className="inline-flex items-center gap-1.5 text-[13px] font-semibold hover:underline"><ArrowLeft size={14} aria-hidden />All agents</Link>
      </PageHeader>
      {q.error && !a ? <Panel><ErrorState error={q.error} onRetry={q.reload} /></Panel> : !a ? <Panel><SkeletonRows rows={5} cols={3} /></Panel> : (
        <>
          {!providers.data?.items.length && providers.data && <div className="mb-4"><NoModelNote configError={providers.data.configError} /></div>}
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <StatusBadge status={a.status} label={a.status === "inactive" ? "Switched off" : undefined} />
            {a.readiness.ready ? <StatusBadge status="UP" label="Can run now" /> : <span className="text-[13px] text-muted">{a.readiness.reason}</span>}
            <span className="flex-1" />
            {manage && (a.status === "active" ? <><Button onClick={() => void change("pause", "Agent paused")}>Pause</Button><Button onClick={() => void change("deactivate", "Agent switched off")}>Switch off</Button></> : <Button variant="primary" onClick={() => void change("activate", a.status === "paused" ? "Agent resumed" : "Agent switched on")}>{a.status === "paused" ? "Resume" : "Switch on"}</Button>)}
          </div>
          <div className="mb-4"><Tabs label="Agent sections" value={tab} onChange={setTab} items={[["overview", "Overview"], ["settings", "Model & limits"], ["tools", "Tools"], ["try", "Try it"], ["runs", "Runs"]]} /></div>
          {tab === "overview" && <Overview a={a} />}
          {tab === "settings" && <Settings a={a} providers={providers.data?.items ?? []} canEdit={manage} onSaved={q.reload} />}
          {tab === "tools" && <Tools a={a} canEdit={manage} onSaved={q.reload} />}
          {tab === "try" && <TryIt a={a} onDone={q.reload} />}
          {tab === "runs" && <Runs id={id} />}
        </>
      )}
    </>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="min-w-0"><dt className="text-[13px] text-muted">{label}</dt><dd className="mt-0.5 break-words">{children}</dd></div>;

function Overview({ a }: { a: AgentDetailDto }) {
  return (
    <div className="space-y-4">
      <Panel title="What it does">
        <p className="max-w-3xl text-[14px]">{a.description}</p>
        <dl className="mt-4 grid gap-x-6 gap-y-3 text-[14px] sm:grid-cols-2 lg:grid-cols-4">
          <Fact label="Written for">{a.audience === "buyer_facing" ? "A buyer (nothing is sent without a person)" : "People inside the company"}</Fact>
          <Fact label="Its result goes to a person">{a.approval.alwaysRequired ? "Always" : a.approval.required ? "Yes, by this company's choice" : "Not unless this company asks for it"}</Fact>
          <Fact label="Reads data needing">{a.permissionScope.length ? a.permissionScope.join(", ") : "No company data"}</Fact>
          <Fact label="Tools">{a.toolCount}</Fact>
        </dl>
      </Panel>
      <Panel title="Its instructions" sub="What the agent is told every time. A company can add a note of its own under Model & limits, but cannot remove any of this."><pre className="max-h-96 overflow-auto rounded-field bg-sunken p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{a.instructions}</pre></Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="What it is given" sub="The input it accepts"><Json value={a.inputSchema} /></Panel>
        <Panel title="What it must answer" sub="Anything else is refused and the run fails"><Json value={a.outputSchema} /></Panel>
      </div>
    </div>
  );
}

const sec = (ms: number | undefined) => (ms === undefined ? "" : String(Math.round(ms / 1000)));
const optNum = (v: string): number | null => (v.trim() === "" ? null : Number(v));

function Settings({ a, providers, canEdit, onSaved }: { a: AgentDetailDto; providers: AiProviderDto[]; canEdit: boolean; onSaved: () => void }) {
  const toast = useToast(), c = a.config;
  const [provider, setProvider] = useState(c.provider ?? ""), [model, setModel] = useState(c.model ?? "");
  const [temperature, setTemperature] = useState(c.temperature === null ? "" : String(c.temperature)), [timeout, setTimeoutS] = useState(c.timeoutMs === null ? "" : sec(c.timeoutMs));
  const [maxOut, setMaxOut] = useState(c.maxOutputTokens === null ? "" : String(c.maxOutputTokens));
  const eff = a.limits.effective, def = a.limits.definition;
  const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(Object.keys(def).map((k) => [k, k === "maxExecutionMs" ? sec(eff[k]) : String(eff[k] ?? def[k])])));
  const [requireApproval, setRequire] = useState(c.requireApproval), [extra, setExtra] = useState(c.extraInstructions ?? "");
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const chosen = providers.find((p) => p.id === provider);
  const models = [...new Set([...(chosen?.health.models ?? []), ...(chosen?.defaultModel ? [chosen.defaultModel] : [])])];
  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    const lim: Record<string, number> = {};
    for (const k of Object.keys(def)) { const n = Number(limits[k]) * (k === "maxExecutionMs" ? 1000 : 1); if (!Number.isFinite(n)) { setErr(`${LIMIT_LABEL[k] ?? "Time limit"} must be a number`); return; } if (n !== def[k]) lim[k] = n; }
    const t = optNum(temperature), to = optNum(timeout), mo = optNum(maxOut);
    if ([t, to, mo].some((n) => n !== null && !Number.isFinite(n))) { setErr("Temperature, time limit and answer length must be numbers"); return; }
    setBusy(true);
    try {
      await api.put(`/agents/${a.id}/config`, { provider: provider || null, model: model.trim() || null, temperature: t, timeoutMs: to === null ? null : to * 1000, maxOutputTokens: mo, limits: lim, requireApproval, extraInstructions: extra.trim() || null });
      toast.ok("Settings saved"); onSaved();
    } catch (x) { setErr(errorText(x)); }
    setBusy(false);
  };
  const dis = !canEdit || busy;
  return (
    <form noValidate onSubmit={save} className="space-y-4">
      {!canEdit && <p className="rounded-field bg-sunken px-3 py-2 text-[13px] text-muted">Your role can read these settings but not change them. Ask a manager.</p>}
      <Panel title="Model" sub="Which of the server's connected models this agent thinks with. Leave on the server default to follow it.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Provider">{(p) => <select {...p} disabled={dis} value={provider} onChange={(e) => { setProvider(e.target.value); setModel(""); }}><option value="">Server default</option>{providers.map((x) => <option key={x.id} value={x.id}>{x.label}{x.health.status === "down" ? " (not answering)" : ""}</option>)}</select>}</Field>
          <Field label="Model" hint={models.length ? "Pick one the server offers, or type its name." : "Blank follows the provider's default model."}>{(p) => <><input {...p} list="agent-models" disabled={dis} maxLength={120} value={model} onChange={(e) => setModel(e.target.value)} placeholder={chosen?.defaultModel ?? "Provider default"} /><datalist id="agent-models">{models.map((m) => <option key={m} value={m} />)}</datalist></>}</Field>
          <Field label="Temperature" hint="0 is steady and repeatable, 1 is more varied. Blank uses the agent's own.">{(p) => <input {...p} type="number" inputMode="decimal" step="0.1" min={0} max={1} disabled={dis} value={temperature} onChange={(e) => setTemperature(e.target.value)} />}</Field>
          <Field label="Wait for one model answer (seconds)" hint="Blank uses the agent's own.">{(p) => <input {...p} type="number" inputMode="numeric" min={1} max={300} disabled={dis} value={timeout} onChange={(e) => setTimeoutS(e.target.value)} />}</Field>
        </div>
      </Panel>
      <Panel title="Limits" sub="A company can only lower these, never raise them past what the agent was built with. A run that reaches one stops and says so.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Time for the whole run (seconds)" hint={`Up to ${sec(def.maxExecutionMs)}`}>{(p) => <input {...p} type="number" inputMode="numeric" min={1} max={Number(sec(def.maxExecutionMs))} disabled={dis} value={limits.maxExecutionMs ?? ""} onChange={(e) => setLimits({ ...limits, maxExecutionMs: e.target.value })} />}</Field>
          {Object.keys(def).filter((k) => k !== "maxExecutionMs").map((k) => (
            <Field key={k} label={LIMIT_LABEL[k] ?? titleCase(k)} hint={`Up to ${def[k]}`}>{(p) => <input {...p} type="number" inputMode="numeric" min={0} max={def[k]} disabled={dis} value={limits[k] ?? ""} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} />}</Field>
          ))}
          <Field label="Answer length (tokens), this company's cap" hint="Blank uses the agent's own.">{(p) => <input {...p} type="number" inputMode="numeric" min={64} max={8192} disabled={dis} value={maxOut} onChange={(e) => setMaxOut(e.target.value)} />}</Field>
        </div>
      </Panel>
      <Panel title="Review and notes">
        <div className="space-y-4">
          <label className="flex items-start gap-3"><Switch on={requireApproval || a.approval.alwaysRequired} label="A person must see the result" disabled={dis || a.approval.alwaysRequired} onChange={setRequire} />
            <span className="text-[14px]"><span className="font-medium">A person must see the result before it is used</span><span className="block text-[13px] text-muted">{a.approval.alwaysRequired ? "Always on for this agent: what it writes could reach a buyer or change a decision." : "The result is handed to the approval center as a request when it finishes."}</span></span></label>
          <Field label="A note of this company's own" hint="Added after the agent's instructions, for example how your company words things. It cannot remove a rule.">{(p) => <textarea {...p} rows={3} maxLength={2000} disabled={dis} value={extra} onChange={(e) => setExtra(e.target.value)} />}</Field>
        </div>
      </Panel>
      {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
      {canEdit && <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy}>Save settings</Button></div>}
    </form>
  );
}

function Tools({ a, canEdit, onSaved }: { a: AgentDetailDto; canEdit: boolean; onSaved: () => void }) {
  const act = useAct();
  const toggle = async (t: AgentToolDto) => {
    const off = new Set(a.config.disabledTools); if (t.enabled) off.add(t.id); else off.delete(t.id);
    if (await act(() => api.put(`/agents/${a.id}/config`, { disabledTools: [...off] }), t.enabled ? `${t.id} switched off for this agent` : `${t.id} switched on`)) onSaved();
  };
  const cols: Column<AgentToolDto>[] = [
    { key: "id", header: "Tool", cell: (t) => <span><span className="font-mono text-[13px] font-semibold">{t.id}</span><span className="block text-[13px] font-normal text-muted">{t.description}</span></span> },
    { key: "perm", header: "Needs", hideBelow: "sm", cell: (t) => (t.permission ? <span className="font-mono text-[12px]">{t.permission}</span> : "Nothing") },
    { key: "omit", header: "Never shown to the agent", hideBelow: "md", cell: (t) => (t.omit.length ? <span className="font-mono text-[12px] text-muted">{t.omit.join(", ")}</span> : dash) },
    { key: "state", header: "Available to it", cell: (t) => <span className="flex items-center gap-2"><Switch on={t.enabled} label={`${t.id} available`} disabled={!canEdit} onChange={() => void toggle(t)} />{t.withheld && <span className="max-w-[200px] text-[12px] text-muted">{t.withheld}</span>}</span> },
  ];
  return (
    <Panel flush title="Tools" sub="The only things this agent can do. Every tool only reads, checks the person's permission each time it is called, and never returns a vendor's real name or contact.">
      <DataTable caption="Agent tools" columns={cols} rowKey={(t) => t.id} rows={{ items: a.tools, loading: false, error: null, reload: onSaved }} empty={<EmptyState title="This agent uses no tools">It works only from what it is given.</EmptyState>} />
    </Panel>
  );
}

function TryIt({ a, onDone }: { a: AgentDetailDto; onDone: () => void }) {
  const { can } = useSession(), toast = useToast(), router = useRouter();
  const [text, setText] = useState(() => JSON.stringify(a.sampleInput ?? {}, null, 2)), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false), [runId, setRunId] = useState<string | null>(null);
  const go = async (kind: "test" | "live") => {
    setErr(null);
    let input: unknown;
    try { input = text.trim() ? JSON.parse(text) : {}; } catch { setErr("That is not valid JSON. Check the brackets and quotes."); return; }
    if (!input || typeof input !== "object" || Array.isArray(input)) { setErr("The input must be a JSON object, like { \"orderId\": \"…\" }."); return; }
    setBusy(true);
    try {
      const r = await api.post<AgentRunDto>(kind === "test" ? `/agents/${a.id}/test` : `/agents/${a.id}/runs`, kind === "test" ? { input } : { input });
      setRunId(r.id); toast.ok(kind === "test" ? "Test started" : "Run started"); onDone();
    } catch (x) { setErr(errorText(x)); }
    setBusy(false);
  };
  const canTest = can("agents.manage"), canRun = can("agents.run");
  return (
    <div className="space-y-4">
      <Panel title="Try it" sub="Run this agent on real company data. A test never hands its result to anyone or raises an event, and works even when the agent is switched off; a run does both, and needs the agent switched on.">
        <div className="space-y-3">
          <Field label="Input (JSON)" hint="Pre-filled with an example. Replace the ids with real ones from this company, such as an order's id.">{(p) => <textarea {...p} rows={Math.min(14, Math.max(5, text.split("\n").length + 1))} spellCheck={false} className={`${p.className} font-mono text-[13px]`} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
          {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
          {!a.readiness.ready && <p className="text-[13px] text-muted">{a.readiness.reason}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            {canTest && <Button disabled={busy} onClick={() => void go("test")}>Test run</Button>}
            {canRun && <Button variant="primary" disabled={busy || a.status !== "active"} title={a.status !== "active" ? "Switch the agent on to run it for real" : undefined} onClick={() => void go("live")}>Run</Button>}
          </div>
        </div>
      </Panel>
      {runId && <><RunView id={runId} /><div className="flex justify-end"><Button onClick={() => router.push(`/automation/agents/runs/${runId}`)}>Open the full run</Button></div></>}
    </div>
  );
}

export const RUN_COLS = (names: boolean): Column<AgentRunDto>[] => [
  { key: "id", header: "Run", cell: (r) => <span className="font-mono text-[13px]">{shortId(r.id)}</span> },
  ...(names ? [{ key: "agent", header: "Agent", cell: (r: AgentRunDto) => r.agentName } satisfies Column<AgentRunDto>] : []),
  { key: "status", header: "State", cell: (r) => <span className="flex items-center gap-2"><StatusBadge status={r.status} />{r.mode === "test" && <span className="text-[12px] text-muted">test</span>}</span> },
  { key: "src", header: "Started by", hideBelow: "md", cell: (r) => (r.source === "workflow" ? "A workflow" : "A person") },
  { key: "took", header: "Took", hideBelow: "sm", cell: (r) => (isOpen(r.status) ? dash : duration(tookMs(r))) },
  { key: "err", header: "Why it failed", hideBelow: "lg", cell: (r) => (r.error ? <span className="block max-w-[260px] truncate text-danger-ink" title={r.error.message}>{r.error.message}</span> : dash) },
  { key: "when", header: "Asked", cell: (r) => relative(r.createdAt) },
];

function Runs({ id }: { id: string }) {
  const router = useRouter();
  const list = useCursorList<AgentRunDto>("/agents/runs", { limit: 15, agentId: id }, { poll: 5000 });
  return (
    <Panel flush title="Runs of this agent" sub="Newest first. Select one for its steps and result.">
      <DataTable caption="Runs" columns={RUN_COLS(false)} list={list} rowKey={(r) => r.id} onRow={(r) => router.push(`/automation/agents/runs/${r.id}`)} empty={<EmptyState title="No runs yet">Try it from the Try it tab, or start it from a workflow.</EmptyState>} />
    </Panel>
  );
}
