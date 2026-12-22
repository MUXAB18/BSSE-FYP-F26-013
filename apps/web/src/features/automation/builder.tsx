"use client";

import { useSearchParams } from "next/navigation";
import { DataTable, EmptyState, StatusBadge, type Column } from "@/components/automation/kit";
import { PageHeader, Panel } from "@/components/ui";
import { dash } from "@/lib/automation/format";
import { useQuery } from "@/lib/automation/hooks";
import type { Page, WorkflowRow } from "@/lib/automation/types";
import { useGo } from "./shared";
import { BuilderEditor } from "./builder/editor";

/** The builder route: a workflow picker, then the visual editor for the chosen workflow (`?workflow=`). */
export function BuilderPage() {
  const id = useSearchParams().get("workflow"), go = useGo();
  const all = useQuery<Page<WorkflowRow>>(id ? null : "/workflows", { limit: 100 });
  if (!id) {
    const cols: Column<WorkflowRow>[] = [
      { key: "name", header: "Workflow", cell: (w) => <span className="font-semibold">{w.name}</span> }, { key: "status", header: "Status", cell: (w) => <StatusBadge status={w.status} /> },
      { key: "v", header: "Versions", hideBelow: "sm", cell: (w) => `live ${w.activeVersionNo ? `v${w.activeVersionNo}` : dash}${w.draftVersionNo ? `, draft v${w.draftVersionNo}` : ""}` },
    ];
    return (<><PageHeader title="Builder" sub="Choose a workflow to inspect" /><BuilderNote />
      <Panel flush className="mt-4"><DataTable caption="Workflows" columns={cols} rowKey={(w) => w.id} onRow={(w) => go(`/automationengine/builder?workflow=${w.id}`)} rows={{ items: all.data?.items ?? [], loading: all.loading, error: all.error, reload: all.reload }} empty={<EmptyState title="No workflows to open">Create one on the Workflows page first.</EmptyState>} /></Panel></>);
  }
  return <BuilderEditor workflowId={id} />;
}
const BuilderNote = () => <p className="rounded-field bg-info-soft px-4 py-2.5 text-[13px] text-info-ink">Choose a workflow to open it in the visual editor. Every node in the editor is a node type this server has registered and can run.</p>;
