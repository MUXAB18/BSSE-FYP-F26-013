"use client";

import { ArchiveX, BadgeCheck, CircleCheck, CirclePause, CirclePlay, CircleX, ListChecks, LoaderCircle, Plus, RotateCw, ServerCog, Cpu, Workflow } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";
import { ErrorState, SkeletonRows, Stat, StatSkeleton, StatusBadge } from "@/components/automation/kit";
import { fillDays, SplitBar, TrendChart } from "@/components/automation/charts";
import { btn, Empty, Panel, PageHeader, Tabs } from "@/components/ui";
import { count, dash, duration, percent, relative, shortDateTime, shortId } from "@/lib/automation/format";
import { useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { AgentsOverviewPanel } from "./agents";
import type { Analytics, EventRow, ExecutionRow, Page, Queue, TriggerRow, Workers } from "@/lib/automation/types";

const DAYS = { "7": 7, "30": 30, "90": 90 } as const;
/** The same pill switcher the Exora dashboard has under its title: the console's main views. */
const VIEWS: [href: string, label: string][] = [["/automation", "Overview"], ["/automation/executions", "Executions"], ["/automation/approvals", "Approvals"], ["/automation/queue", "Queue"], ["/automation/analytics", "Analytics"]];
const noop = () => () => undefined;
type Range = keyof typeof DAYS;

/** The overview. Every figure is a live API answer: analytics, queue, workers, executions, triggers and events. Nothing is stored here. */
export function Overview() {
  const { can } = useSession();
  const [range, setRange] = useState<Range>("30");
  // The window is fixed when the range changes, so the query key stays stable between polls.
  const window = useMemo(() => { const to = new Date(); return { from: new Date(to.getTime() - DAYS[range] * 86_400_000).toISOString(), to: to.toISOString() }; }, [range]);
  const stats = useQuery<Analytics>("/automation-analytics", window, { poll: 30_000 });
  const ops = can("operations.read");
  const queue = useQuery<Queue>(ops ? "/queue" : null, undefined, { poll: 10_000 });
  const workers = useQuery<Workers>(ops ? "/workers" : null, undefined, { poll: 10_000 });
  const recent = useQuery<Page<ExecutionRow>>("/executions", { limit: 8 }, { poll: 15_000 });
  const failures = useQuery<Page<ExecutionRow>>("/executions", { status: "FAILED", limit: 5 }, { poll: 15_000 });
  const triggers = useQuery<Page<TriggerRow>>("/flow-triggers", { kind: "SCHEDULE", enabled: "true", limit: 100 }, { poll: 30_000 });
  const events = useQuery<Page<EventRow>>("/flow-events", { limit: 6 }, { poll: 15_000 });
  const a = stats.data, e = a?.executions;
  const depth = queue.data ? (queue.data.jobs.QUEUED ?? 0) + (queue.data.jobs.RETRYING ?? 0) : null;
  const upcoming = (triggers.data?.items ?? []).filter((t) => t.schedule?.nextFireAt && !t.schedule.paused).sort((x, y) => x.schedule!.nextFireAt!.localeCompare(y.schedule!.nextFireAt!)).slice(0, 5);

  const greeting = useSyncExternalStore(noop, () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; }, () => "Hello");
  const waiting = e?.waitingApproval ?? 0, failed = e ? e.failed + e.timedOut : 0;
  const status = !e ? "Live view of Exora's automations" : waiting || failed ? [waiting && `${waiting} waiting for a decision`, failed && `${failed} failed in ${DAYS[range]} days`].filter(Boolean).join(" · ") : "Everything is running normally";
  const views = can("approvals.decide") ? VIEWS : VIEWS.filter(([href]) => !href.endsWith("/approvals"));
  return (
    <>
      <PageHeader title={greeting} sub={status} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Console views" className="glass flex max-w-full gap-0.5 overflow-x-auto rounded-full p-1">{views.map(([href, label]) => (
          <Link key={href} href={href} aria-current={href === "/automation" ? "page" : undefined} className={`rounded-full px-3.5 py-1.5 text-[13px] font-semibold ${href === "/automation" ? "bg-solid shadow-[0_1px_3px_rgb(40_52_100/0.18)]" : "text-muted hover:text-fg"}`}>{label}</Link>))}</nav>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs label="Period" value={range} onChange={setRange} items={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"]]} />
          {can("workflows.write") && <Link href="/automation/workflows?new=1" className={`${btn("primary")} shadow-[0_8px_20px_-8px_rgb(14_16_22/0.6)]`}><Plus size={15} aria-hidden />New workflow</Link>}
        </div>
      </div>
      {stats.error && !a ? <div className="rounded-card bg-surface"><ErrorState error={stats.error} onRetry={stats.reload} /></div> : (
        <>
          <section aria-label="Workflows and executions" className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {!a || !e ? Array.from({ length: 8 }, (_, i) => <StatSkeleton key={i} />) : <>
              <Stat icon={Workflow} href="/automation/workflows" label="Total workflows" value={count(a.workflows.total - a.workflows.archived)} note={a.workflows.archived ? `${a.workflows.archived} archived not counted` : `${a.workflows.draft} in draft`} />
              <Stat icon={CirclePlay} href="/automation/workflows" label="Active workflows" value={count(a.workflows.active)} tone="ok" />
              <Stat icon={CirclePause} href="/automation/workflows" label="Paused workflows" value={count(a.workflows.paused)} tone={a.workflows.paused ? "warn" : undefined} />
              <Stat icon={BadgeCheck} href="/automation/approvals" label="Waiting approvals" value={count(e.waitingApproval)} note={a.approvals.pending ? `${a.approvals.pending} pending in period` : undefined} tone={e.waitingApproval ? "warn" : undefined} />
              <Stat icon={ListChecks} href="/automation/executions" label="Executions" value={count(e.total)} note={`last ${DAYS[range]} days`} />
              <Stat icon={CircleCheck} href="/automation/executions" label="Successful" value={count(e.completed)} note={`success rate ${percent(e.successRate)}`} tone="ok" />
              <Stat icon={CircleX} href="/automation/executions" label="Failed" value={count(e.failed + e.timedOut)} note={e.timedOut ? `${e.timedOut} timed out` : undefined} tone={e.failed + e.timedOut ? "danger" : undefined} />
              <Stat icon={LoaderCircle} href="/automation/executions" label="Running" value={count(e.inProgress)} note={`avg duration ${duration(e.durationMs.avg)}`} />
            </>}
          </section>
          {ops && (
            <section aria-label="Operations" className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
              {queue.error && !queue.data ? <div className="col-span-full rounded-card bg-surface"><ErrorState compact error={queue.error} onRetry={queue.reload} /></div> : !queue.data || !workers.data ? Array.from({ length: 4 }, (_, i) => <StatSkeleton key={i} />) : <>
                <Stat icon={ServerCog} href="/automation/queue" label="Queue depth" value={count(depth)} note={queue.data.oldestWaitingMs ? `oldest waiting ${duration(queue.data.oldestWaitingMs)}` : "nothing waiting"} tone={queue.data.oldestWaitingMs > 60_000 ? "warn" : undefined} />
                <Stat icon={Cpu} href="/automation/queue" label="Active workers" value={`${workers.data.summary.alive}/${workers.data.summary.total}`} note={`${workers.data.summary.inFlight} of ${workers.data.summary.capacity} slots busy`} tone={workers.data.summary.total > 0 && workers.data.summary.alive === 0 ? "danger" : undefined} />
                <Stat icon={ArchiveX} href="/automation/queue" label="Dead letters" value={count(queue.data.unresolvedDeadLetters)} note="unresolved" tone={queue.data.unresolvedDeadLetters ? "danger" : undefined} />
                <Stat icon={RotateCw} href="/automation/queue" label="Retrying jobs" value={count(queue.data.retryingJobs)} tone={queue.data.retryingJobs ? "warn" : undefined} />
              </>}
            </section>
          )}

          <div className="mt-4 grid gap-4 xl:grid-cols-3">
            <Panel title="Execution trend" sub={`Runs per day, last ${DAYS[range]} days`} className="xl:col-span-2">
              {!a ? <SkeletonRows rows={4} cols={1} /> : e!.total === 0 ? <p className="py-8 text-center text-[13px] text-muted">No executions in this period yet.</p> : <TrendChart days={fillDays(a.perDay, a.period.from, a.period.to)} />}
            </Panel>
            <Panel title="How runs ended" sub="Share by outcome">
              {!e ? <SkeletonRows rows={3} cols={1} /> : <SplitBar empty="No executions in this period yet." parts={[
                { label: "Completed", value: e.completed, className: "bg-ok" }, { label: "Failed", value: e.failed + e.timedOut, className: "bg-danger" },
                { label: "Cancelled", value: e.cancelled, className: "bg-field" }, { label: "In progress", value: e.inProgress + e.waitingApproval, className: "bg-info" }]} />}
            </Panel>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Panel flush title="Recent executions" action={<Link href="/automation/executions" className="text-[13px] font-semibold hover:underline">View all</Link>}>
              <ExecList q={recent} empty="No executions yet" />
            </Panel>
            <Panel flush title="Recent failures" sub="Most recent failed runs">
              <ExecList q={failures} empty="No failures" note="Failed runs show up here." showError />
            </Panel>
            <Panel flush title="Workflow performance" sub={`Busiest workflows, last ${DAYS[range]} days`} action={<Link href="/automation/analytics" className="text-[13px] font-semibold hover:underline">Analytics</Link>}>
              {!a ? <SkeletonRows rows={4} cols={3} /> : !a.topWorkflows.length ? <Empty title="No runs in this period" /> : (
                <ul className="px-5 pb-3">{a.topWorkflows.slice(0, 6).map((w) => {
                  const done = w.completed + w.failed;
                  return (
                    <li key={w.workflowId} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
                      <Link href={`/automation/executions?workflowId=${w.workflowId}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{w.name}</Link>
                      <span className="text-[13px] text-muted tabular-nums">{w.total} runs</span>
                      <span className={`w-14 text-right text-[13px] font-semibold tabular-nums ${w.failed ? "text-danger-ink" : ""}`}>{percent(done ? w.completed / done : null)}</span>
                    </li>);
                })}</ul>
              )}
            </Panel>
            <Panel flush title="Upcoming schedules" action={<Link href="/automation/schedules" className="text-[13px] font-semibold hover:underline">All schedules</Link>}>
              {triggers.error && !triggers.data ? <ErrorState compact error={triggers.error} onRetry={triggers.reload} /> : !triggers.data ? <SkeletonRows rows={3} cols={2} /> : !upcoming.length ? <Empty title="Nothing scheduled">Active workflows with a schedule trigger appear here with their next run.</Empty> : (
                <ul className="px-5 pb-3">{upcoming.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
                    <span className="min-w-0 flex-1 truncate font-medium">{t.workflowName}</span>
                    <span className="text-[13px] text-muted">{shortDateTime(t.schedule!.nextFireAt)}</span>
                    <span className="w-20 text-right text-[13px] font-semibold">{relative(t.schedule!.nextFireAt)}</span>
                  </li>))}</ul>
              )}
            </Panel>
            {ops && (
              <Panel flush title="Worker health" action={<Link href="/automation/queue" className="text-[13px] font-semibold hover:underline">Queue &amp; workers</Link>}>
                {workers.error && !workers.data ? <ErrorState compact error={workers.error} onRetry={workers.reload} /> : !workers.data ? <SkeletonRows rows={3} cols={3} /> : !workers.data.items.length ? <Empty title="No always-on worker">The live site runs work in short bursts. On your computer, start a worker with npm run dev:flow-worker.</Empty> : (
                  <ul className="px-5 pb-3">{workers.data.items.slice(0, 5).map((w) => (
                    <li key={w.id} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
                      <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{w.id.slice(0, 18)}</span>
                      <StatusBadge status={w.status} label={w.id === "short-runs" ? "Short run" : undefined} />
                      <span className="w-24 text-right text-[13px] text-muted">{relative(w.lastHeartbeatAt)}</span>
                    </li>))}</ul>
                )}
              </Panel>
            )}
            {can("agents.read") && <AgentsOverviewPanel />}
            <Panel flush title="Recent event activity" action={<Link href="/automation/events" className="text-[13px] font-semibold hover:underline">All events</Link>}>
              {events.error && !events.data ? <ErrorState compact error={events.error} onRetry={events.reload} /> : !events.data ? <SkeletonRows rows={3} cols={3} /> : !events.data.items.length ? <Empty title="No events yet">Business events appear here as they happen.</Empty> : (
                <ul className="px-5 pb-3">{events.data.items.map((ev) => (
                  <li key={ev.id} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
                    <span className="min-w-0 flex-1 truncate font-medium">{ev.type}</span><StatusBadge status={ev.status} /><span className="w-20 text-right text-[13px] text-muted">{relative(ev.receivedAt)}</span>
                  </li>))}</ul>
              )}
            </Panel>
          </div>
        </>
      )}
    </>
  );
}

function ExecList({ q, empty, note, showError }: { q: ReturnType<typeof useQuery<Page<ExecutionRow>>>; empty: string; note?: string; showError?: boolean }) {
  if (q.error && !q.data) return <ErrorState compact error={q.error} onRetry={q.reload} />;
  if (!q.data) return <SkeletonRows rows={4} cols={3} />;
  if (!q.data.items.length) return <Empty title={empty}>{note}</Empty>;
  return (
    <ul className="px-5 pb-3">{q.data.items.map((x) => (
      <li key={x.id} className="border-t border-line py-2.5 first:border-t-0">
        <div className="flex items-center gap-3">
          <Link href={`/automation/executions/${x.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{x.workflowName ?? dash}<span className="ml-2 font-mono text-[12px] font-normal text-muted">{shortId(x.id)}</span></Link>
          <StatusBadge status={x.status} /><span className="w-20 text-right text-[13px] text-muted">{relative(x.createdAt)}</span>
        </div>
        {showError && x.error && <p className="mt-1 truncate text-[13px] text-danger-ink" title={x.error}>{x.error}</p>}
      </li>))}</ul>
  );
}
