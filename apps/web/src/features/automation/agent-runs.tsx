"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { AgentRunDto, AgentSummaryDto } from "@exora/shared";
import { DataTable, EmptyState, SelectField, Toolbar } from "@/components/automation/kit";
import { PageHeader, Panel } from "@/components/ui";
import { useCursorList, useQuery } from "@/lib/automation/hooks";
import { RUN_COLS } from "./agent-detail";
import { RUN_STATUS_OPTIONS, RunView } from "./agent-bits";

/** Every agent run in this company, newest first. A manager sees everyone's; anyone else sees their own and the workflows they started. */
export function AgentRunsPage() {
  const router = useRouter();
  const [agentId, setAgent] = useState(""), [status, setStatus] = useState(""), [mode, setMode] = useState("");
  const agents = useQuery<{ items: AgentSummaryDto[] }>("/agents");
  const list = useCursorList<AgentRunDto>("/agents/runs", { limit: 20, agentId: agentId || undefined, status: status || undefined, mode: mode || undefined }, { poll: 5000 });
  return (
    <>
      <PageHeader title="Agent runs" sub="What each agent was asked, and how it went" />
      <Panel flush>
        <div className="pt-4"><Toolbar>
          <SelectField label="Agent" value={agentId} onChange={setAgent} options={[["", "Any agent"], ...(agents.data?.items ?? []).map((a): [string, string] => [a.id, a.name])]} />
          <SelectField label="State" value={status} onChange={setStatus} options={RUN_STATUS_OPTIONS} />
          <SelectField label="Kind" value={mode} onChange={setMode} options={[["", "Runs and tests"], ["live", "Runs"], ["test", "Tests"]]} />
        </Toolbar></div>
        <DataTable caption="Agent runs" columns={RUN_COLS(true)} list={list} rowKey={(r) => r.id} onRow={(r) => router.push(`/automation/agents/runs/${r.id}`)}
          empty={<EmptyState title={agentId || status || mode ? "No runs match" : "No agent has run yet"}>Start one from an agent&apos;s page, or from a workflow with the &ldquo;Run an AI agent&rdquo; step.</EmptyState>} />
      </Panel>
    </>
  );
}

export function AgentRunPage({ id }: { id: string }) {
  return (
    <>
      <PageHeader title="Agent run" sub="Steps, result and where it went">
        <Link href="/automation/agents/runs" className="inline-flex items-center gap-1.5 text-[13px] font-semibold hover:underline"><ArrowLeft size={14} aria-hidden />All runs</Link>
      </PageHeader>
      <RunView id={id} />
    </>
  );
}
