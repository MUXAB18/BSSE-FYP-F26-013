"use client";

import { CircleAlert, Cpu } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { AgentHealthDto, AgentRunDto, AgentSummaryDto, AiProviderDto } from "@exora/shared";
import { DataTable, EmptyState, ErrorState, SkeletonRows, Stat, StatSkeleton, StatusBadge, type Column } from "@/components/automation/kit";
import { Empty, PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { count, dash, dateTime, relative, titleCase } from "@/lib/automation/format";
import { useQuery } from "@/lib/automation/hooks";
import type { Page } from "@/lib/automation/types";
import { useSession } from "@/lib/automation/session";
import { useAct } from "./shared";
import { Switch } from "./agent-bits";

/** Why a model might be missing, and what to do about it: models are chosen by whoever runs the server, never inside the app. */
export function NoModelNote({ configError }: { configError?: string | null }) {
  return (
    <div role="status" className="flex gap-3 rounded-card bg-warn-soft p-4 text-warn-ink">
      <CircleAlert size={20} aria-hidden className="mt-0.5 shrink-0" />
      <div className="text-[14px]">
        <p className="font-semibold">{configError ? "The server's AI settings are not valid" : "No model is connected on this server"}</p>
        <p className="mt-1">{configError ?? "Agents need a model to think with. Until one is connected they cannot run, and everything else in Exora works as before."} See <Link href="/automation/models" className="font-semibold underline">Models</Link> for how to connect one.</p>
      </div>
    </div>
  );
}

const APPROVAL_TEXT = (a: AgentSummaryDto["approval"]) => (a.alwaysRequired ? "Always" : a.required ? "Required" : "Optional");

/** The thirteen agents: what each is for, whether it is switched on, which model it uses, and whether a run could reach one. */
export function AgentsPage() {
  const { can } = useSession(), act = useAct(), router = useRouter();
  const list = useQuery<{ items: AgentSummaryDto[]; providers: AiProviderDto[] }>("/agents", undefined, { poll: 10_000 });
  const health = useQuery<AgentHealthDto>("/agents/health", undefined, { poll: 10_000 });
  const manage = can("agents.manage");
  const items = list.data?.items ?? [], h = health.data;
  const toggle = async (a: AgentSummaryDto) => {
    const verb = a.status === "active" ? "pause" : "activate";
    if (await act(() => api.post(`/agents/${a.id}/${verb}`, {}), verb === "pause" ? `${a.name} paused` : `${a.name} switched on`)) { list.reload(); health.reload(); }
  };
  const cols: Column<AgentSummaryDto>[] = [
    { key: "name", header: "Agent", cell: (a) => <span><span className="font-semibold">{a.name}</span><span className="block max-w-[340px] truncate text-[12px] font-normal text-muted" title={a.description}>{a.role}</span></span> },
    { key: "status", header: "State", cell: (a) => <StatusBadge status={a.status} label={a.status === "inactive" ? "Switched off" : undefined} /> },
    { key: "model", header: "Model", hideBelow: "md", cell: (a) => (a.provider && a.model ? <span className="block max-w-[200px] truncate" title={`${a.provider} · ${a.model}`}>{a.model}<span className="block text-[12px] text-muted">{a.provider}</span></span> : <span className="text-muted">Not chosen</span>) },
    { key: "ready", header: "Can run now", cell: (a) => (a.readiness.ready ? <StatusBadge status="UP" label="Ready" /> : <span className="block max-w-[220px] text-[13px] text-muted" title={a.readiness.reason ?? ""}>{a.readiness.reason ?? "Not ready"}</span>) },
    { key: "approval", header: "Result goes to a person", hideBelow: "lg", cell: (a) => APPROVAL_TEXT(a.approval) },
    { key: "last", header: "Last run", hideBelow: "sm", cell: (a) => (a.lastRun ? <span className="flex items-center gap-2"><StatusBadge status={a.lastRun.status} /><span className="text-[13px] text-muted">{relative(a.lastRun.finishedAt)}</span></span> : <span className="text-muted">Never</span>) },
    { key: "on", header: "Switched on", cell: (a) => <Switch on={a.status === "active"} label={`${a.name} switched on`} disabled={!manage || (a.status !== "active" && !a.readiness.ready && a.provider === null)} onChange={() => void toggle(a)} /> },
  ];
  const last24 = h ? h.agents.reduce((n, a) => ({ ok: n.ok + a.last24h.succeeded, bad: n.bad + a.last24h.failed + a.last24h.timed_out }), { ok: 0, bad: 0 }) : null;
  const noModel = list.data && !list.data.providers.length;
  return (
    <>
      <PageHeader title="AI agents" sub="Specialised helpers that read your data and write a result for a person to use" />
      {noModel && <div className="mb-4"><NoModelNote /></div>}
      <section aria-label="Agents at a glance" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {!list.data || !h ? Array.from({ length: 4 }, (_, i) => <StatSkeleton key={i} />) : <>
          <Stat label="Switched on" value={`${items.filter((a) => a.status === "active").length} of ${items.length}`} tone="ok" note={`${items.filter((a) => a.status === "paused").length} paused`} />
          <Stat label="Ready to run" value={count(items.filter((a) => a.readiness.ready).length)} note="have a model that answers" />
          <Stat label="Runs waiting" value={count(h.queue.queued + h.queue.running)} note={h.queue.oldestQueuedSeconds ? `oldest waiting ${h.queue.oldestQueuedSeconds} s` : `${h.queue.running} running now`} tone={h.queue.oldestQueuedSeconds && h.queue.oldestQueuedSeconds > 60 ? "warn" : undefined} />
          <Stat label="Last 24 hours" value={`${count(last24!.ok)} ok`} note={`${count(last24!.bad)} failed or timed out`} tone={last24!.bad ? "danger" : undefined} />
        </>}
      </section>
      <Panel flush className="mt-4" title="Agents" sub="Select an agent to see its instructions and tools, choose its model, or try it">
        <DataTable caption="AI agents" columns={cols} rowKey={(a) => a.id} onRow={(a) => router.push(`/automation/agents/${a.id}`)} rows={{ items, loading: list.loading, error: list.error, reload: list.reload }} empty={<EmptyState title="No agents" />} />
      </Panel>
      <p className="mt-3 px-1 text-[13px] text-muted">Agents only read. What one finds reaches people through the approval center, and nothing changes an order, invoice or message until a person acts. Workflows can start an agent with the &ldquo;Run an AI agent&rdquo; step in the <Link href="/automation/builder" className="font-semibold hover:underline">builder</Link>.</p>
    </>
  );
}

const PROVIDER_HELP: { id: string; title: string; lines: string[] }[] = [
  { id: "local", title: "A model on this computer or your network (for example Ollama)", lines: ["AI_LOCAL=1", "AI_LOCAL_URL=http://127.0.0.1:11434", "AI_LOCAL_MODEL=llama3.1:8b"] },
  { id: "openai_compat", title: "Any OpenAI-compatible server (a local server, or a provider)", lines: ["AI_OPENAI_URL=https://…/v1", "AI_OPENAI_KEY=…", "AI_OPENAI_MODEL=…"] },
  { id: "anthropic", title: "Anthropic", lines: ["AI_ANTHROPIC_KEY=…", "AI_ANTHROPIC_MODEL=…"] },
];

function ProviderCard({ p }: { p: AiProviderDto }) {
  const h = p.health;
  return (
    <div className="rounded-[20px] bg-sunken/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">{p.label}</p><span className="flex items-center gap-2">{p.isDefault && <StatusBadge status="muted" label="Default" />}<StatusBadge status={h.status} label={h.status === "up" ? "Answering" : h.status === "down" ? "Not answering" : "Not checked yet"} /></span></div>
      <p className="mt-1 text-[13px] text-muted">{p.kind === "local" ? "Runs on a machine you control; nothing leaves it." : "An outside service: what an agent reads is sent to it."}</p>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-[14px] sm:grid-cols-3">
        <div><dt className="text-[13px] text-muted">Default model</dt><dd>{p.defaultModel ?? dash}</dd></div>
        <div><dt className="text-[13px] text-muted">Answered in</dt><dd>{h.latencyMs !== null ? `${h.latencyMs} ms` : dash}</dd></div>
        <div><dt className="text-[13px] text-muted">Checked</dt><dd title={dateTime(h.checkedAt)}>{relative(h.checkedAt)}</dd></div>
      </dl>
      {h.error && <p role="alert" className="mt-3 rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink"><b>{titleCase(h.error.kind)}.</b> {h.error.message}</p>}
      {h.status === "unknown" && <p className="mt-3 text-[13px] text-muted">The worker checks every 30 seconds. If this stays unchecked, the flow worker is not running.</p>}
      {h.models.length > 0 && <p className="mt-3 text-[13px] text-muted">Models it offers: {h.models.slice(0, 12).join(", ")}{h.models.length > 12 ? ` and ${h.models.length - 12} more` : ""}</p>}
    </div>
  );
}

/** Which models are connected and whether they are answering, how busy the agent queue is, and which model each agent is using. Choosing which model an agent uses is on that agent's page. */
export function ModelsPage() {
  const router = useRouter();
  const providers = useQuery<{ items: AiProviderDto[]; configError: string | null }>("/agents/providers", undefined, { poll: 10_000 });
  const health = useQuery<AgentHealthDto>("/agents/health", undefined, { poll: 10_000 });
  const list = useQuery<{ items: AgentSummaryDto[] }>("/agents", undefined, { poll: 20_000 });
  const ps = providers.data?.items ?? [], h = health.data;
  const cols: Column<AgentSummaryDto>[] = [
    { key: "name", header: "Agent", cell: (a) => <span className="font-semibold">{a.name}</span> },
    { key: "model", header: "Uses", cell: (a) => (a.provider && a.model ? <span>{a.model}<span className="ml-2 text-[12px] text-muted">{a.provider}</span></span> : <span className="text-muted">Nothing chosen</span>) },
    { key: "ready", header: "Can run now", cell: (a) => (a.readiness.ready ? <StatusBadge status="UP" label="Ready" /> : <span className="block max-w-[260px] text-[13px] text-muted">{a.readiness.reason ?? "Not ready"}</span>) },
    { key: "d", header: "Last 24 h", hideBelow: "md", cell: (a) => { const d = h?.agents.find((x) => x.id === a.id)?.last24h; return d ? <span className="tabular-nums">{d.succeeded} ok{d.failed + d.timed_out ? <span className="text-danger-ink"> · {d.failed + d.timed_out} failed</span> : null}</span> : dash; } },
  ];
  return (
    <>
      <PageHeader title="Models" sub="Which language models are connected, and how they are doing" />
      {providers.data?.configError && <div className="mb-4"><NoModelNote configError={providers.data.configError} /></div>}
      <Panel title="Connected models" sub="Chosen by whoever runs the server, never inside the app: a company cannot point an agent at an address or read a key">
        {providers.error && !providers.data ? <ErrorState error={providers.error} onRetry={providers.reload} /> : !providers.data ? <SkeletonRows rows={2} cols={3} /> : !ps.length ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3"><Cpu size={22} aria-hidden strokeWidth={1.5} className="mt-0.5 text-muted" /><div><p className="font-semibold">No model is connected</p><p className="mt-1 max-w-2xl text-[14px] text-muted">Add one or more of these to the server&apos;s <code className="font-mono">.env</code> and restart the API and the flow worker. Agents then appear as ready. Nothing else in Exora needs a model.</p></div></div>
            <div className="grid gap-3 lg:grid-cols-3">{PROVIDER_HELP.map((h2) => <div key={h2.id} className="rounded-[20px] bg-sunken/60 p-4"><p className="text-[14px] font-semibold">{h2.title}</p><pre className="mt-2 overflow-x-auto font-mono text-[12px] leading-relaxed">{h2.lines.join("\n")}</pre></div>)}</div>
          </div>
        ) : <div className="grid gap-3 lg:grid-cols-2">{ps.map((p) => <ProviderCard key={p.id} p={p} />)}</div>}
      </Panel>
      <section aria-label="Queue" className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3">
        {!h ? Array.from({ length: 3 }, (_, i) => <StatSkeleton key={i} />) : <>
          <Stat label="Runs waiting" value={count(h.queue.queued)} note={h.queue.oldestQueuedSeconds ? `oldest waiting ${h.queue.oldestQueuedSeconds} s` : "nothing waiting"} tone={h.queue.oldestQueuedSeconds && h.queue.oldestQueuedSeconds > 60 ? "warn" : undefined} />
          <Stat label="Running now" value={count(h.queue.running)} />
          <Stat label="Models answering" value={`${ps.filter((p) => p.health.status === "up").length} of ${ps.length}`} tone={ps.length && !ps.some((p) => p.health.status === "up") ? "danger" : undefined} />
        </>}
      </section>
      <Panel flush className="mt-4" title="Which model each agent uses" sub="Select an agent to change it">
        <DataTable caption="Model per agent" columns={cols} rowKey={(a) => a.id} onRow={(a) => router.push(`/automation/agents/${a.id}?tab=settings`)} rows={{ items: list.data?.items ?? [], loading: list.loading, error: list.error, reload: list.reload }} empty={<EmptyState title="No agents" />} />
      </Panel>
    </>
  );
}

/** A short panel for the overview: how many agents are on, how busy the queue is, and the latest runs. */
export function AgentsOverviewPanel() {
  const health = useQuery<AgentHealthDto>("/agents/health", undefined, { poll: 15_000 });
  const runs = useQuery<Page<AgentRunDto>>("/agents/runs", { limit: 5, mode: "live" }, { poll: 15_000 });
  const h = health.data;
  const on = h?.agents.filter((a) => a.status === "active").length ?? 0, ready = h?.agents.filter((a) => a.status === "active" && a.ready).length ?? 0;
  return (
    <Panel flush title="AI agents" sub={h ? `${on} of ${h.agents.length} switched on · ${ready} ready · ${h.queue.queued + h.queue.running} run${h.queue.queued + h.queue.running === 1 ? "" : "s"} in progress` : undefined}
      action={<Link href="/automation/agents" className="text-[13px] font-semibold hover:underline">All agents</Link>}>
      {runs.error && !runs.data ? <ErrorState compact error={runs.error} onRetry={runs.reload} /> : !runs.data ? <SkeletonRows rows={3} cols={3} /> : !runs.data.items.length ? <Empty title="No agent has run yet">Switch an agent on and try it from its page.</Empty> : (
        <ul className="px-5 pb-3">{runs.data.items.map((r) => (
          <li key={r.id} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
            <Link href={`/automation/agents/runs/${r.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{r.agentName}</Link>
            <StatusBadge status={r.status} /><span className="w-20 text-right text-[13px] text-muted">{relative(r.createdAt)}</span>
          </li>))}</ul>
      )}
    </Panel>
  );
}
