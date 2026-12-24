import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, tenantClient, type PrismaClient } from "@exora/db";
import { audit } from "./audit";
import { beforeCursor, dateRange, decodeCursor, encodeCursor, guard, pageOf, type Actor } from "./flow-support";
import { PRISMA } from "./tokens";
import { ExecutionsService } from "./executions.service";

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
/** A worker that has not reported for this long is treated as gone. */
export const WORKER_STALE_MS = 60_000;
const DAY = 86_400_000;

/**
 * Read-only views over what the platform is doing (queue, workers, events, audit trail, analytics) and the one control an operator
 * has over stuck work (resolving a dead letter). Everything is computed from the database on each call; nothing is cached or made up.
 */
@Injectable()
export class OperationsService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(ExecutionsService) private readonly executions: ExecutionsService) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  // ------------------------------------------------------------------------------------------------ queue
  /** This company's share of the job queue, plus how many executions and approvals are waiting on something. */
  async queue(orgId: string, now = new Date()) {
    const db = this.db(orgId);
    const [jobs, execs, oldest, dead, pendingApprovals, retrying] = await Promise.all([
      db.automationJob.groupBy({ by: ["status"], _count: { _all: true } }),
      db.workflowExecution.groupBy({ by: ["status"], _count: { _all: true } }),
      db.automationJob.findFirst({ where: { status: "QUEUED", availableAt: { lte: now } }, orderBy: { availableAt: "asc" }, select: { availableAt: true } }),
      db.deadLetterJob.count({ where: { resolvedAt: null } }),
      db.automationApproval.count({ where: { status: "PENDING" } }),
      db.automationJob.count({ where: { status: "RETRYING" } }),
    ]);
    const by = (rows: { status: string; _count: { _all: number } }[]) => Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
    return { jobs: by(jobs), executions: by(execs), oldestWaitingMs: oldest ? Math.max(0, now.getTime() - oldest.availableAt.getTime()) : 0, retryingJobs: retrying, unresolvedDeadLetters: dead, pendingApprovals, at: now.toISOString() };
  }
  async jobs(orgId: string, q: { status?: string; executionId?: string; limit: number; cursor?: string }) {
    const rows = await this.db(orgId).automationJob.findMany({
      where: { ...(q.status ? { status: q.status as never } : {}), ...(q.executionId ? { executionId: q.executionId } : {}), ...beforeCursor("createdAt", decodeCursor(q.cursor)) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1,
    });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    // The payload is left out on purpose: it is working data for the node, not something to browse.
    return { items: p.items.map((j) => ({ id: j.id, executionId: j.executionId, nodeExecutionId: j.nodeExecutionId, queue: j.queue, kind: j.kind, status: j.status, priority: j.priority, attempts: j.attempts, maxAttempts: j.maxAttempts, lastError: j.lastError, availableAt: iso(j.availableAt), leasedUntil: iso(j.leasedUntil), createdAt: iso(j.createdAt), startedAt: iso(j.startedAt), completedAt: iso(j.completedAt) })), nextCursor: p.nextCursor };
  }
  async deadLetters(orgId: string, q: { resolved: boolean; limit: number; cursor?: string }) {
    const rows = await this.db(orgId).deadLetterJob.findMany({ where: { resolvedAt: q.resolved ? { not: null } : null, ...beforeCursor("diedAt", decodeCursor(q.cursor)) }, orderBy: [{ diedAt: "desc" }, { id: "desc" }], take: q.limit + 1 });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.diedAt, r.id));
    return { items: p.items.map((d) => ({ id: d.id, jobId: d.jobId, executionId: d.executionId, reason: d.reason, error: d.error, diedAt: iso(d.diedAt), resolvedAt: iso(d.resolvedAt), resolution: d.resolution })), nextCursor: p.nextCursor };
  }
  resolveDeadLetter(a: Actor, id: string, resolution: string) {
    return guard(async () => {
      await this.executions.engine.resolveDeadLetter(a.orgId, id, a.userId, resolution);
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "deadletter.resolve", entity: "dead_letter_job", entityId: id, meta: { resolution }, ip: a.ip, userAgent: a.userAgent });
      return { id, resolved: true };
    });
  }

  // ------------------------------------------------------------------------------------------------ workers
  /**
   * The worker processes serving the platform. Workers serve every company, so these figures are platform-wide; hosts and process ids
   * are not shown. A worker is "alive" when it reported within the last minute and has not stopped.
   */
  async workers(now = new Date()) {
    const since = new Date(now.getTime() - DAY);
    const rows = await this.prisma.automationWorker.findMany({ where: { OR: [{ stoppedAt: null }, { stoppedAt: { gte: since } }], lastHeartbeatAt: { gte: since } }, orderBy: { lastHeartbeatAt: "desc" }, take: 200 });
    const items = rows.map((w) => {
      const age = now.getTime() - w.lastHeartbeatAt.getTime(), alive = ["STARTING", "RUNNING", "DRAINING"].includes(w.status) && age <= WORKER_STALE_MS;
      return { id: w.id, status: alive ? w.status : w.status === "RUNNING" || w.status === "STARTING" || w.status === "DRAINING" ? "UNRESPONSIVE" : w.status, alive, concurrency: w.concurrency, inFlight: w.inFlight, claimedTotal: Number(w.claimedTotal), succeededTotal: Number(w.succeededTotal), failedTotal: Number(w.failedTotal), kinds: w.kinds, version: w.version, startedAt: iso(w.startedAt), lastHeartbeatAt: iso(w.lastHeartbeatAt), heartbeatAgeMs: age, lastError: w.lastError };
    });
    const live = items.filter((w) => w.alive);
    // The short-run row records past bursts; it is not a worker that could be up or down.
    return { summary: { alive: live.length, total: items.filter((w) => w.id !== "short-runs").length, capacity: live.reduce((n, w) => n + w.concurrency, 0), inFlight: live.reduce((n, w) => n + w.inFlight, 0) }, items };
  }

  // ------------------------------------------------------------------------------------------------ events
  async events(orgId: string, q: { status?: string; type?: string; from?: string; to?: string; limit: number; cursor?: string }) {
    const rows = await this.db(orgId).automationEvent.findMany({
      where: { ...(q.status ? { status: q.status as never } : {}), ...(q.type ? { eventType: q.type } : {}), ...dateRange("receivedAt", q.from, q.to), ...beforeCursor("receivedAt", decodeCursor(q.cursor)) },
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: q.limit + 1,
    });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.receivedAt, r.id));
    return { items: p.items.map((e) => ({ id: e.id, type: e.eventType, entity: e.sourceEntity, entityId: e.sourceEntityId, status: e.status, attempts: e.attempts, lastError: e.lastError, occurredAt: iso(e.occurredAt), receivedAt: iso(e.receivedAt), processedAt: iso(e.processedAt) })), nextCursor: p.nextCursor };
  }
  /** One event, with what happened to it: which triggers it reached and which run each started. */
  async event(orgId: string, id: string) {
    const db = this.db(orgId);
    const e = await db.automationEvent.findFirst({ where: { id } });
    if (!e) throw new NotFoundException("Event not found");
    const deliveries = await db.eventDelivery.findMany({ where: { eventId: id }, orderBy: { createdAt: "asc" }, include: { trigger: { select: { kind: true, nodeKey: true, version: { select: { workflow: { select: { id: true, name: true } } } } } } } });
    return {
      id: e.id, type: e.eventType, entity: e.sourceEntity, entityId: e.sourceEntityId, status: e.status, attempts: e.attempts, lastError: e.lastError, correlationId: e.correlationId, occurredAt: iso(e.occurredAt), receivedAt: iso(e.receivedAt), processedAt: iso(e.processedAt), payload: e.payload,
      deliveries: deliveries.map((d) => ({ triggerId: d.triggerId, status: d.status, attempts: d.attempts, lastError: d.lastError, executionId: d.executionId, deliveredAt: iso(d.deliveredAt), workflowId: d.trigger.version.workflow.id, workflowName: d.trigger.version.workflow.name, nodeKey: d.trigger.nodeKey })),
    };
  }

  // ------------------------------------------------------------------------------------------------ audit trail
  /** The company's own audit entries, newest first. Filters narrow it; the company is never read from the request. */
  async audit(orgId: string, q: { action?: string; entity?: string; entityId?: string; actorUserId?: string; from?: string; to?: string; limit: number; cursor?: string }) {
    const c = decodeCursor(q.cursor);
    let before: Prisma.AuditLogWhereInput = {};
    if (c) { const at = new Date(c.sort); if (Number.isNaN(at.getTime()) || !/^\d+$/.test(c.id)) throw new BadRequestException("The cursor is not valid. Start again without one"); before = { OR: [{ at: { lt: at } }, { at, id: { lt: BigInt(c.id) } }] }; }
    const rows = await this.prisma.auditLog.findMany({
      where: { orgId, ...(q.action ? { action: q.action } : {}), ...(q.entity ? { entity: q.entity } : {}), ...(q.entityId ? { entityId: q.entityId } : {}), ...(q.actorUserId ? { actorUserId: q.actorUserId } : {}), ...dateRange("at", q.from, q.to), ...before },
      orderBy: [{ at: "desc" }, { id: "desc" }], take: q.limit + 1,
    });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.at, String(r.id)));
    return { items: p.items.map((l) => ({ id: String(l.id), at: iso(l.at), actorUserId: l.actorUserId, action: l.action, entity: l.entity, entityId: l.entityId, meta: l.meta, ip: l.ip })), nextCursor: p.nextCursor };
  }

  // ------------------------------------------------------------------------------------------------ analytics
  /**
   * What the automations did in a period (default: the last 30 days), counted from the stored executions, node runs, events,
   * approvals and schedule history. Every number is a query result; there are no stored or sample figures.
   */
  async analytics(orgId: string, q: { from?: string; to?: string; workflowId?: string }, now = new Date()) {
    const to = q.to ? new Date(q.to) : now, from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * DAY);
    if (!(from < to)) throw new BadRequestException("from must be before to");
    if (to.getTime() - from.getTime() > 366 * DAY) throw new BadRequestException("The period can be at most 366 days");
    const wf = q.workflowId ? Prisma.sql`AND e.workflow_id = ${q.workflowId}::uuid` : Prisma.empty;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      const [totals] = await tx.$queryRaw<{ total: number; completed: number; failed: number; cancelled: number; timed_out: number; running: number; waiting: number; shadow: number; p50: number | null; p95: number | null; avg: number | null }[]>`
        SELECT count(*)::int total,
          count(*) FILTER (WHERE e.status = 'COMPLETED')::int completed, count(*) FILTER (WHERE e.status = 'FAILED')::int failed,
          count(*) FILTER (WHERE e.status = 'CANCELLED')::int cancelled, count(*) FILTER (WHERE e.status = 'TIMED_OUT')::int timed_out,
          count(*) FILTER (WHERE e.status IN ('PENDING','QUEUED','RUNNING','RETRYING'))::int running, count(*) FILTER (WHERE e.status = 'WAITING_APPROVAL')::int waiting,
          count(*) FILTER (WHERE e.shadow)::int shadow,
          (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM e.finished_at - e.started_at) * 1000) FILTER (WHERE e.finished_at IS NOT NULL AND e.started_at IS NOT NULL))::float p50,
          (percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM e.finished_at - e.started_at) * 1000) FILTER (WHERE e.finished_at IS NOT NULL AND e.started_at IS NOT NULL))::float p95,
          (avg(extract(epoch FROM e.finished_at - e.started_at) * 1000) FILTER (WHERE e.finished_at IS NOT NULL AND e.started_at IS NOT NULL))::float avg
        FROM workflow_executions e WHERE e.org_id = ${orgId}::uuid AND e.created_at >= ${from} AND e.created_at < ${to} ${wf}`;
      const perDay = await tx.$queryRaw<{ day: string; total: number; completed: number; failed: number }[]>`
        SELECT to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, count(*)::int total,
          count(*) FILTER (WHERE e.status = 'COMPLETED')::int completed, count(*) FILTER (WHERE e.status IN ('FAILED','TIMED_OUT'))::int failed
        FROM workflow_executions e WHERE e.org_id = ${orgId}::uuid AND e.created_at >= ${from} AND e.created_at < ${to} ${wf} GROUP BY 1 ORDER BY 1`;
      const perWorkflow = await tx.$queryRaw<{ workflow_id: string; name: string; total: number; completed: number; failed: number }[]>`
        SELECT e.workflow_id, w.name, count(*)::int total, count(*) FILTER (WHERE e.status = 'COMPLETED')::int completed, count(*) FILTER (WHERE e.status IN ('FAILED','TIMED_OUT'))::int failed
        FROM workflow_executions e JOIN workflows w ON w.org_id = e.org_id AND w.id = e.workflow_id
        WHERE e.org_id = ${orgId}::uuid AND e.created_at >= ${from} AND e.created_at < ${to} ${wf} GROUP BY e.workflow_id, w.name ORDER BY total DESC, w.name LIMIT 10`;
      const perTrigger = await tx.$queryRaw<{ kind: string; total: number }[]>`
        SELECT e.trigger_kind::text AS kind, count(*)::int total FROM workflow_executions e WHERE e.org_id = ${orgId}::uuid AND e.created_at >= ${from} AND e.created_at < ${to} ${wf} GROUP BY 1 ORDER BY 2 DESC`;
      const failingNodes = await tx.$queryRaw<{ type: string; failed: number; runs: number }[]>`
        SELECT n.node_type AS type, count(*) FILTER (WHERE n.status = 'FAILED')::int failed, count(*)::int runs
        FROM node_executions n JOIN workflow_executions e ON e.org_id = n.org_id AND e.id = n.execution_id
        WHERE n.org_id = ${orgId}::uuid AND e.created_at >= ${from} AND e.created_at < ${to} ${wf} GROUP BY 1 HAVING count(*) FILTER (WHERE n.status = 'FAILED') > 0 ORDER BY failed DESC, type LIMIT 10`;
      const events = await tx.$queryRaw<{ status: string; total: number }[]>`SELECT status::text, count(*)::int total FROM automation_events WHERE org_id = ${orgId}::uuid AND received_at >= ${from} AND received_at < ${to} GROUP BY 1 ORDER BY 1`;
      const [approvals] = await tx.$queryRaw<{ total: number; approved: number; rejected: number; expired: number; pending: number; avg_decision_ms: number | null }[]>`
        SELECT count(*)::int total, count(*) FILTER (WHERE status = 'APPROVED')::int approved, count(*) FILTER (WHERE status = 'REJECTED')::int rejected, count(*) FILTER (WHERE status = 'EXPIRED')::int expired, count(*) FILTER (WHERE status = 'PENDING')::int pending,
          (avg(extract(epoch FROM decided_at - created_at) * 1000) FILTER (WHERE decided_at IS NOT NULL AND status IN ('APPROVED','REJECTED')))::float avg_decision_ms
        FROM automation_approvals WHERE org_id = ${orgId}::uuid AND created_at >= ${from} AND created_at < ${to}`;
      const schedules = await tx.$queryRaw<{ status: string; total: number; avg_late_ms: number | null }[]>`SELECT status::text, count(*)::int total, (avg(late_ms))::float avg_late_ms FROM schedule_executions WHERE org_id = ${orgId}::uuid AND fire_at >= ${from} AND fire_at < ${to} GROUP BY 1 ORDER BY 1`;
      const webhooks = await tx.$queryRaw<{ result: string; total: number }[]>`SELECT result::text, count(*)::int total FROM webhook_deliveries WHERE org_id = ${orgId}::uuid AND created_at >= ${from} AND created_at < ${to} GROUP BY 1 ORDER BY 1`;
      const wfCounts = await tx.$queryRaw<{ status: string; total: number }[]>`SELECT status::text, count(*)::int total FROM workflows WHERE org_id = ${orgId}::uuid GROUP BY 1`;
      const wfBy = Object.fromEntries(wfCounts.map((w) => [w.status, w.total])) as Record<string, number>;
      const done = totals.completed + totals.failed + totals.timed_out;
      return {
        workflows: { total: wfCounts.reduce((n, w) => n + w.total, 0), draft: wfBy.DRAFT ?? 0, active: wfBy.ACTIVE ?? 0, paused: wfBy.PAUSED ?? 0, archived: wfBy.ARCHIVED ?? 0 },
        period: { from: from.toISOString(), to: to.toISOString(), workflowId: q.workflowId ?? null },
        executions: { total: totals.total, completed: totals.completed, failed: totals.failed, cancelled: totals.cancelled, timedOut: totals.timed_out, inProgress: totals.running, waitingApproval: totals.waiting, shadow: totals.shadow, successRate: done ? Math.round((totals.completed / done) * 1000) / 1000 : null, durationMs: { avg: totals.avg, p50: totals.p50, p95: totals.p95 } },
        perDay: perDay.map((d) => ({ day: d.day, total: d.total, completed: d.completed, failed: d.failed })),
        topWorkflows: perWorkflow.map((w) => ({ workflowId: w.workflow_id, name: w.name, total: w.total, completed: w.completed, failed: w.failed })),
        byTrigger: perTrigger, failingNodes,
        events: Object.fromEntries(events.map((e) => [e.status, e.total])),
        approvals: { total: approvals.total, approved: approvals.approved, rejected: approvals.rejected, expired: approvals.expired, pending: approvals.pending, avgDecisionMs: approvals.avg_decision_ms },
        schedules: schedules.map((s) => ({ status: s.status, total: s.total, avgLateMs: s.avg_late_ms })),
        webhooks: Object.fromEntries(webhooks.map((w) => [w.result, w.total])),
      };
    });
  }
}
