"use client";

import { Check, Minus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { DataTable, DateField, EmptyState, ErrorState, RowMenu, SearchField, SelectField, Skeleton, StatusBadge, Toolbar, type Column } from "@/components/automation/kit";
import { Modal, PageHeader, Panel, btn } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { actionLabel, dash, dateTime, endOfDayIso, relative, shortId, startOfDayIso, titleCase } from "@/lib/automation/format";
import { useCursorList, useDebounced, useQuery } from "@/lib/automation/hooks";
import { permissionsOf, type Permission } from "@/lib/automation/permissions";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { AuditRow, Connection } from "@/lib/automation/types";
import { Json } from "./executions";

const ENTITIES = ["workflow", "workflow_execution", "automation_trigger", "automation_schedule", "automation_approval", "dead_letter_job", "workflow_template", "connection"];
/** Audit log: every change made through the automation API, with who made it. Readable by company owners. */
export function AuditPage() {
  const [action, setAction] = useState(""), [entity, setEntity] = useState(""), [from, setFrom] = useState(""), [to, setTo] = useState(""), [open, setOpen] = useState<AuditRow | null>(null);
  const a = useDebounced(action.trim());
  const list = useCursorList<AuditRow>("/audit-logs", { limit: 25, action: a || undefined, entity: entity || undefined, from: from ? startOfDayIso(from) : undefined, to: to ? endOfDayIso(to) : undefined });
  const cols: Column<AuditRow>[] = [
    { key: "at", header: "When", cell: (r) => <span title={dateTime(r.at)}>{relative(r.at)}</span> },
    { key: "action", header: "Action", cell: (r) => <span className="font-semibold" title={r.action}>{actionLabel(r.action)}</span> },
    { key: "entity", header: "Record", hideBelow: "sm", cell: (r) => <span>{titleCase(r.entity)} <span className="font-mono text-[12px] text-muted">{shortId(r.entityId)}</span></span> },
    { key: "who", header: "By", hideBelow: "md", cell: (r) => <span className="font-mono text-[13px]" title={r.actorUserId ?? ""}>{r.actorUserId ? shortId(r.actorUserId) : "System"}</span> },
    { key: "ip", header: "From", hideBelow: "lg", cell: (r) => r.ip ?? dash },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (r) => <RowMenu label={`Actions for ${r.action}`} items={[{ label: "View details", onSelect: () => setOpen(r) }]} /> },
  ];
  return (
    <>
      <PageHeader title="Audit logs" sub="Who changed what, newest first" />
      <Panel flush>
        <div className="pt-4"><Toolbar>
          <SearchField value={action} onChange={setAction} placeholder="Exact action, e.g. workflow.publish" label="Filter by exact action" />
          <SelectField label="Record type" value={entity} onChange={setEntity} options={[["", "Any record"], ...ENTITIES.map((e): [string, string] => [e, titleCase(e)])]} />
          <DateField label="From" value={from} onChange={setFrom} /><DateField label="To" value={to} onChange={setTo} />
        </Toolbar></div>
        <DataTable caption="Audit log" columns={cols} list={list} rowKey={(r) => r.id} onRow={setOpen} empty={<EmptyState title="Nothing logged for these filters" />} />
      </Panel>
      {open && <Modal title={actionLabel(open.action)} onClose={() => setOpen(null)} wide><dl className="mb-3 grid grid-cols-2 gap-3 text-[14px]"><div><dt className="text-[13px] text-muted">When</dt><dd>{dateTime(open.at)}</dd></div><div><dt className="text-[13px] text-muted">Record</dt><dd>{titleCase(open.entity)} <span className="font-mono text-[12px]">{open.entityId}</span></dd></div><div><dt className="text-[13px] text-muted">By</dt><dd className="font-mono text-[13px]">{open.actorUserId ?? "System"}</dd></div><div><dt className="text-[13px] text-muted">From</dt><dd>{open.ip ?? dash}</dd></div></dl><h3 className="mb-1 text-[13px] font-semibold">Details</h3><Json value={open.meta} /></Modal>}
    </>
  );
}

/** Integrations: the company's real linked accounts and their health. Connecting a new one is done on the Connections page. */
export function IntegrationsPage() {
  const { can } = useSession(), toast = useToast();
  const q = useQuery<Connection[]>("/connections", undefined, { poll: 30_000 });
  const cat = useQuery<{ providers: { id?: string; name: string; description?: string; cost?: string }[]; oauthReady: Record<string, boolean> }>("/connections/catalog");
  const check = async (c: Connection) => { try { await api.post(`/connections/${c.id}/check`, {}); toast.ok("Check queued. The worker will update the status shortly."); setTimeout(q.reload, 3000); } catch (e) { toast.fail(e instanceof Error ? e.message : "Could not queue the check"); } };
  const cols: Column<Connection>[] = [
    { key: "p", header: "Account", cell: (c) => <span><span className="font-semibold">{titleCase(c.provider)}</span>{c.label && <span className="block text-[12px] text-muted">{c.label}</span>}</span> },
    { key: "s", header: "Status", cell: (c) => <StatusBadge status={c.status} /> },
    { key: "chk", header: "Last checked", hideBelow: "sm", cell: (c) => relative(c.lastCheckedAt) },
    { key: "err", header: "Problem", hideBelow: "md", cell: (c) => (c.lastError ? <span className="block max-w-[280px] truncate text-danger-ink" title={c.lastError}>{c.lastError}</span> : dash) },
    { key: "act", header: <span className="sr-only">Actions</span>, className: "w-12 text-right", cell: (c) => <RowMenu label={`Actions for ${c.provider}`} items={[{ label: "Check now", hidden: !can("integrations.manage"), onSelect: () => void check(c) }] } /> },
  ];
  return (
    <>
      <PageHeader title="Integrations" sub="Accounts the automations can use"><Link href="/connections" className={btn("secondary")}>Open Connections</Link></PageHeader>
      <Panel flush title="Linked accounts" sub="Credentials are stored encrypted and are never shown here">
        <DataTable caption="Linked accounts" columns={cols} rowKey={(c) => c.id} rows={{ items: q.data ?? [], loading: q.loading, error: q.error, reload: q.reload }} empty={<EmptyState title="No accounts linked yet">Workflows that send email or post to a channel need one.</EmptyState>} />
      </Panel>
      <Panel flush title="Available providers" className="mt-4">
        {cat.error && !cat.data ? <ErrorState compact error={cat.error} onRetry={cat.reload} /> : !cat.data ? <div className="p-5"><Skeleton className="h-16 w-full" /></div> : ((ready) => (
          <ul className="px-5 pb-3">{cat.data!.providers.map((p, i) => <li key={p.id ?? i} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0"><span className="min-w-0 flex-1"><span className="font-medium">{p.name}</span>{p.description && <span className="block truncate text-[12px] text-muted">{p.description}</span>}</span>{p.id && p.id in ready && <StatusBadge status={ready[p.id] ? "ACTIVE" : "DRAFT"} label={ready[p.id] ? "Sign-in ready" : "Needs setup"} />}</li>)}</ul>
        ))(cat.data.oauthReady)}
      </Panel>
    </>
  );
}

/** Settings: who you are here, what your role lets you do in the automation engine, and whether the server is up. */
export function SettingsPage() {
  const { state, role, orgName, can, switchCompany } = useSession();
  const health = useQuery<{ ok: boolean }>("/health", undefined, { poll: 30_000 });
  const mine = new Set(permissionsOf(role));
  const rows: [Permission, string][] = [
    ["workflows.read", "See workflows, runs, triggers, events and analytics"], ["workflows.write", "Create and edit workflows and templates"], ["workflows.publish", "Activate, pause, archive and delete workflows; switch triggers"],
    ["workflows.run", "Start, cancel and replay runs"], ["approvals.decide", "Answer approvals assigned to you or your role"], ["operations.read", "See the queue and workers"], ["operations.manage", "Resolve stuck jobs"],
    ["integrations.manage", "Rotate webhook secrets and manage linked accounts"], ["audit.read", "Read the audit log"],
  ];
  if (state.phase !== "ready") return null;
  return (
    <>
      <PageHeader title="Settings" sub="Your access to the automation engine" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="You"><dl className="space-y-3 text-[14px]"><div><dt className="text-[13px] text-muted">Name</dt><dd>{state.me.user.name}</dd></div><div><dt className="text-[13px] text-muted">Email</dt><dd>{state.me.user.email}</dd></div><div><dt className="text-[13px] text-muted">Company</dt><dd>{orgName}</dd></div><div><dt className="text-[13px] text-muted">Role</dt><dd>{titleCase(role ?? "")}</dd></div></dl>
          {state.me.memberships.length > 1 && <label className="mt-4 block text-[13px] font-medium">Acting for<select value={state.orgId} onChange={(e) => switchCompany(e.target.value)} className="field field-soft mt-1">{state.me.memberships.map((m) => <option key={m.orgId} value={m.orgId}>{m.orgName} ({titleCase(m.role)})</option>)}</select></label>}
        </Panel>
        <Panel title="Server" sub="The Exora API this page reads from">
          {health.error && !health.data ? <ErrorState compact error={health.error} onRetry={health.reload} /> : !health.data ? <Skeleton className="h-6 w-40" /> : <p className="flex items-center gap-2"><StatusBadge status={health.data.ok ? "ACTIVE" : "FAILED"} label={health.data.ok ? "Reachable" : "Not healthy"} /></p>}
          <p className="mt-3 text-[13px] text-muted">Your sign-in is kept in a secure cookie, not in this page. Choices such as the company you act for are remembered in this browser only.</p>
        </Panel>
        <Panel title="What your role allows" sub="The server checks every request again, so this list only decides what is shown" className="lg:col-span-2">
          <ul>{rows.map(([p, text]) => <li key={p} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">{mine.has(p) ? <Check size={16} aria-label="Allowed" className="shrink-0 text-ok" /> : <Minus size={16} aria-label="Not allowed" className="shrink-0 text-muted" />}<span className={mine.has(p) ? "" : "text-muted"}>{text}</span><code className="ml-auto hidden font-mono text-[12px] text-muted sm:block">{p}</code></li>)}</ul>
          {!can("workflows.read") && <p className="mt-3 text-[13px] text-muted">Your role has no automation access. Ask a company owner.</p>}
        </Panel>
      </div>
    </>
  );
}
