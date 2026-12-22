"use client";

import Link from "next/link";
import { useState } from "react";
import type { AgentRunDto, AgentRunStatusName, AgentRunStepDto, ApprovalRequestDto } from "@exora/shared";
import { DataTable, ErrorState, SkeletonRows, StatusBadge, type Column } from "@/components/automation/kit";
import { Button, Field, Panel } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { dash, dateTime, duration, relative, shortId, titleCase } from "@/lib/automation/format";
import { errorText, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import { Json } from "./executions";

export const RUN_OPEN: AgentRunStatusName[] = ["queued", "running"];
export const isOpen = (s: string) => (RUN_OPEN as string[]).includes(s);
export const RUN_STATUS_OPTIONS: [string, string][] = [["", "Any status"], ["queued", "Waiting"], ["running", "Running"], ["succeeded", "Succeeded"], ["failed", "Failed"], ["timed_out", "Timed out"], ["cancelled", "Cancelled"]];
/** Plain names for why a run ended badly; the message beside it says the rest. */
export const ERROR_LABEL: Record<string, string> = {
  invalid_input: "The input did not fit this agent", permission_denied: "A permission was missing", no_model: "No model is connected or chosen",
  provider_unavailable: "The model could not be reached", provider_timeout: "The model took too long to answer", provider_auth: "The model refused the server's key", provider_error: "The model sent an answer that could not be read",
  invalid_output: "The answer did not fit the agent's format", ungrounded_output: "The answer used numbers it was not given",
  tool_limit: "Too many tool calls", model_call_limit: "Too many model calls", loop_detected: "The agent repeated itself", unauthorized_tool: "It asked for a tool it was not given",
  timeout: "The run took too long", cancelled: "Cancelled", worker_lost: "The worker stopped partway", handoff_failed: "The result could not be handed to the approval center",
};

/** A switch like the one on the triggers page: a real button with a role, and its state spoken. */
export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (next: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={(e) => { e.stopPropagation(); onChange(!on); }}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-ok" : "bg-field/50"}`}>
      <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${on ? "translate-x-5" : ""}`} />
    </button>
  );
}

export const tookMs = (r: Pick<AgentRunDto, "startedAt" | "finishedAt">) => (r.startedAt && r.finishedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="min-w-0"><dt className="text-[13px] text-muted">{label}</dt><dd className="mt-0.5 break-words">{children}</dd></div>;

/** What an agent answered. Its headline (if it wrote one) is shown as text first, then the whole answer exactly as stored. */
export function ResultView({ result }: { result: unknown }) {
  const lead = result && typeof result === "object" ? str((result as Record<string, unknown>).headline) ?? str((result as Record<string, unknown>).summary) : null;
  return <div className="space-y-3">{lead && <p className="text-[15px] font-medium">{lead}</p>}<Json value={result} /></div>;
}

const STEP_COLS: Column<AgentRunStepDto>[] = [
  { key: "seq", header: "#", className: "w-10 tabular-nums text-muted", cell: (s) => s.seq },
  { key: "kind", header: "What", cell: (s) => <span><span className="font-medium">{titleCase(s.kind)}</span><span className="ml-2 font-mono text-[12px] text-muted">{s.name}</span></span> },
  { key: "status", header: "Result", cell: (s) => <StatusBadge status={s.status} /> },
  { key: "took", header: "Took", hideBelow: "sm", cell: (s) => duration(s.durationMs) },
  { key: "detail", header: "Detail", hideBelow: "md", cell: (s) => { const d = JSON.stringify(s.detail); return d === "{}" ? dash : <span className="block max-w-[320px] truncate font-mono text-[12px] text-muted" title={d}>{d}</span>; } },
];

/** One run, in full: how it went, what it answered, why it failed, who must look at it, and every step the framework took. Refreshes while the run is open. */
export function RunView({ id, onGone }: { id: string; onGone?: () => void }) {
  const { can } = useSession(), toast = useToast();
  const [open, setOpen] = useState(true);
  const q = useQuery<AgentRunDto>(`/agents/runs/${id}`, undefined, { poll: open ? 1500 : undefined });
  const r = q.data;
  const nowOpen = !!r && isOpen(r.status);
  if (open !== (q.data ? nowOpen : true)) setOpen(q.data ? nowOpen : true);
  if (q.error && !r) return <Panel><ErrorState error={q.error} onRetry={q.reload} /></Panel>;
  if (!r) return <Panel><SkeletonRows rows={4} cols={3} /></Panel>;
  const eff = r.effective ?? {}, usage = r.usage ?? {};
  const model = [str(eff.provider), str(eff.model)].filter(Boolean).join(" · ");
  const cancel = async () => {
    try { await api.post(`/agents/runs/${r.id}/cancel`, {}); toast.ok("Stopping the run"); q.reload(); } catch (e) { toast.fail(errorText(e)); onGone?.(); }
  };
  return (
    <div className="space-y-4">
      <Panel title={r.agentName} sub={r.mode === "test" ? "A test run: nothing was handed to anyone" : undefined}
        action={<span className="flex items-center gap-2"><StatusBadge status={r.status} />{r.mode === "test" && <StatusBadge status="muted" label="Test" />}{nowOpen && can("agents.run") && <Button onClick={() => void cancel()} disabled={r.cancelRequested}>{r.cancelRequested ? "Stopping…" : "Cancel run"}</Button>}</span>}>
        <dl className="grid gap-x-6 gap-y-3 text-[14px] sm:grid-cols-2 lg:grid-cols-4">
          <Fact label="Agent"><Link href={`/automation/agents/${r.agentId}`} className="font-semibold hover:underline">{r.agentName}</Link></Fact>
          <Fact label="Started by">{r.source === "workflow" ? "A workflow" : "A person"}</Fact>
          <Fact label="Asked"><span title={dateTime(r.createdAt)}>{relative(r.createdAt)}</span></Fact>
          <Fact label="Took">{r.finishedAt ? duration(tookMs(r)) : r.startedAt ? "Running…" : "Waiting for a worker"}</Fact>
          <Fact label="Model">{model || dash}</Fact>
          <Fact label="Model calls">{num(usage.modelCalls) ?? dash}</Fact>
          <Fact label="Tool calls">{num(usage.toolCalls) ?? dash}</Fact>
          <Fact label="Tokens in / out">{num(usage.inputTokens) !== null || num(usage.outputTokens) !== null ? `${num(usage.inputTokens) ?? 0} / ${num(usage.outputTokens) ?? 0}` : dash}</Fact>
        </dl>
        {r.status === "queued" && <p className="mt-4 rounded-field bg-sunken px-3 py-2 text-[13px] text-muted">A worker picks this up within a second or two. If it stays here, no worker is running agents: start the flow worker (<code className="font-mono">npm run dev:flow-worker</code>).</p>}
      </Panel>
      {r.error && (
        <div role="alert" className="rounded-card bg-danger-soft p-5 text-danger-ink">
          <p className="font-semibold">{ERROR_LABEL[r.error.kind] ?? titleCase(r.error.kind)}</p>
          <p className="mt-1 text-[14px]">{r.error.message}</p>
        </div>
      )}
      {r.status === "succeeded" && <Panel title="Result" sub="What the agent answered, checked against its format and its numbers checked against the data it was given"><ResultView result={r.result} /></Panel>}
      {r.approval && <ApprovalPanel approval={r.approval} onChanged={q.reload} />}
      <Panel flush title="Steps" sub="Every model call, tool call and check, in order. Tool results are summarised here, never copied whole.">
        <DataTable caption="Run steps" columns={STEP_COLS} rowKey={(s) => String(s.seq)} rows={{ items: r.steps ?? [], loading: false, error: null, reload: q.reload }} empty={<p className="px-5 py-8 text-center text-[13px] text-muted">{nowOpen ? "No steps yet." : "This run took no steps."}</p>} />
      </Panel>
      <Panel title="Input"><Json value={r.input} /></Panel>
      <p className="px-1 text-[12px] text-muted">Run {shortId(r.id)}{r.finishedAt ? ` · finished ${dateTime(r.finishedAt)}` : ""}</p>
    </div>
  );
}

/** Where the result went: the approval center. People with the right to decide can do it here; everyone else just sees where it stands. */
function ApprovalPanel({ approval, onChanged }: { approval: NonNullable<AgentRunDto["approval"]>; onChanged: () => void }) {
  const { can } = useSession(), toast = useToast();
  const mayDecide = can("approvals.decide");
  const q = useQuery<ApprovalRequestDto>(mayDecide ? `/approval-requests/${approval.id}` : null);
  const [comment, setComment] = useState(""), [busy, setBusy] = useState<"approve" | "reject" | null>(null), [err, setErr] = useState<string | null>(null);
  const a = q.data;
  const decide = async (how: "approve" | "reject") => {
    if (how === "reject" && comment.trim().length < 3) { setErr("Say why, in a few words, so the record explains itself."); return; }
    setBusy(how); setErr(null);
    try { await api.post(`/approval-requests/${approval.id}/${how}`, comment.trim() ? { comment: comment.trim() } : {}); toast.ok(how === "approve" ? "Approved" : "Rejected"); setComment(""); q.reload(); onChanged(); } catch (e) { setErr(errorText(e)); }
    setBusy(null);
  };
  return (
    <Panel title="Handed to a person" sub="This agent's result goes to the approval center before anyone uses it" action={<StatusBadge status={a?.status ?? approval.status} />}>
      <div className="space-y-3 text-[14px]">
        {a ? <><p className="font-medium">{a.title}</p>{a.summary && <p className="whitespace-pre-wrap text-muted">{a.summary}</p>}<p className="text-muted">Needs a {a.assigneeRole ? titleCase(a.assigneeRole).toLowerCase() : "reviewer"}{a.status === "pending" ? ` · decide by ${dateTime(a.expiresAt)}` : a.decidedAt ? ` · decided ${relative(a.decidedAt)}` : ""}{a.decisionComment ? `: ${a.decisionComment}` : ""}</p></>
          : q.error ? <p className="text-muted">You cannot open this approval here, but it is {titleCase(approval.status).toLowerCase()}.</p> : <p className="text-muted">{mayDecide ? "Loading…" : `It is ${titleCase(approval.status).toLowerCase()}. People who can decide approvals will see it in the approval center.`}</p>}
        <p className="rounded-field bg-sunken px-3 py-2 text-[13px] text-muted">Approving releases the agent&apos;s result for use. It does not change any order, invoice or message by itself.</p>
        {a?.can.decide && a.status === "pending" && (
          <>
            <Field label="Comment (needed to reject)">{(p) => <textarea {...p} rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
            {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
            <div className="flex justify-end gap-2"><Button variant="danger" disabled={!!busy} onClick={() => void decide("reject")}>Reject</Button><Button variant="primary" disabled={!!busy} onClick={() => void decide("approve")}>Approve</Button></div>
          </>
        )}
      </div>
    </Panel>
  );
}
