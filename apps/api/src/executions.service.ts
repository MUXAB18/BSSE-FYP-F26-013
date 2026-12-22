import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { tenantClient, type PrismaClient } from "@exora/db";
import { redact, type Plan } from "@exora/workflow";
import { DbPermissions, ExecutionEngine } from "@exora/workflow/runtime";
import { randomUUID } from "node:crypto";
import { audit } from "./audit";
import { beforeCursor, dateRange, decodeCursor, encodeCursor, guard, pageOf, type Actor } from "./flow-support";
import { FLOW, PRISMA } from "./tokens";
import type { loadRegistries } from "@exora/workflow";

type Registries = Awaited<ReturnType<typeof loadRegistries>>;
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const safe = (v: unknown) => redact(v);

/**
 * Starting, watching and stopping executions, and answering approvals. Everything goes through the ExecutionEngine of
 * @exora/workflow (the same engine the workers use); this class only checks the company, maps results to DTOs and writes the audit log.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ExecutionsService {
  readonly engine: ExecutionEngine;
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(FLOW) flow: Registries) {
    this.engine = new ExecutionEngine(prisma, flow.defs, flow.impls, { permissions: new DbPermissions(prisma) });
  }
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  // ------------------------------------------------------------------------------------------------ run and control
  /** Starts a manual run. The engine only writes rows and queues work here; nodes with outside effects run later, in a worker. */
  start(a: Actor, workflowId: string, body: { payload?: Record<string, unknown>; requestId?: string; triggerNodeId?: string; shadow: boolean; versionNo?: number }) {
    return guard(async () => {
      const r = await this.engine.start(a.orgId, { workflowId, triggerKind: "MANUAL", payload: body.payload ?? {}, triggerNodeId: body.triggerNodeId, shadow: body.shadow, versionNo: body.versionNo, startedBy: a.userId, idempotencyKey: `manual:${body.requestId ?? randomUUID()}` });
      if (!r.duplicate) await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "execution.start", entity: "workflow_execution", entityId: r.executionId, meta: { workflowId, shadow: body.shadow, versionNo: body.versionNo ?? null }, ip: a.ip, userAgent: a.userAgent });
      return { executionId: r.executionId, status: r.status, duplicate: r.duplicate };
    });
  }
  cancel(a: Actor, id: string, reason?: string) {
    return guard(async () => {
      const r = await this.engine.cancel(a.orgId, id, { by: a.userId, reason });
      if (r.changed) await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "execution.cancel", entity: "workflow_execution", entityId: id, meta: { reason: reason ?? null }, ip: a.ip, userAgent: a.userAgent });
      return { executionId: id, status: r.status, changed: r.changed };
    });
  }
  /** Starts a new run with the same input on the same version. The original stays as it was (history is never rewritten). */
  replay(a: Actor, id: string, shadow?: boolean) {
    return guard(async () => {
      const ex = await this.db(a.orgId).workflowExecution.findFirst({ where: { id }, include: { version: { select: { versionNo: true } } } });
      if (!ex) throw new NotFoundException("Execution not found");
      const r = await this.engine.start(a.orgId, { workflowId: ex.workflowId, triggerKind: ex.triggerKind, payload: ex.input, versionNo: ex.version.versionNo, shadow: shadow ?? ex.shadow, startedBy: a.userId, correlationId: `replay-of:${id}`, idempotencyKey: `replay:${id}:${randomUUID()}` });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "execution.replay", entity: "workflow_execution", entityId: r.executionId, meta: { replayOf: id }, ip: a.ip, userAgent: a.userAgent });
      return { executionId: r.executionId, status: r.status, duplicate: r.duplicate, replayOf: id };
    });
  }

  // ------------------------------------------------------------------------------------------------ history
  private summary(e: { id: string; workflowId: string; status: string; triggerKind: string; shadow: boolean; correlationId: string | null; startedBy: string | null; createdAt: Date; startedAt: Date | null; finishedAt: Date | null; error: string | null; workflow?: { name: string }; version?: { versionNo: number } }) {
    return { id: e.id, workflowId: e.workflowId, workflowName: e.workflow?.name ?? null, versionNo: e.version?.versionNo ?? null, status: e.status, triggerKind: e.triggerKind, shadow: e.shadow, correlationId: e.correlationId, startedBy: e.startedBy, createdAt: iso(e.createdAt), startedAt: iso(e.startedAt), finishedAt: iso(e.finishedAt), durationMs: e.startedAt && e.finishedAt ? e.finishedAt.getTime() - e.startedAt.getTime() : null, error: e.error };
  }
  async list(orgId: string, q: { q?: string; workflowId?: string; status?: string; triggerKind?: string; from?: string; to?: string; shadow?: boolean; limit: number; cursor?: string }) {
    const rows = await this.db(orgId).workflowExecution.findMany({
      where: { ...(q.q ? { OR: [...(UUID.test(q.q) ? [{ id: q.q }] : []), { workflow: { name: { contains: q.q, mode: "insensitive" as const } } }] } : {}), ...(q.workflowId ? { workflowId: q.workflowId } : {}), ...(q.status ? { status: q.status as never } : {}), ...(q.triggerKind ? { triggerKind: q.triggerKind as never } : {}), ...(q.shadow === undefined ? {} : { shadow: q.shadow }), ...dateRange("createdAt", q.from, q.to), ...beforeCursor("createdAt", decodeCursor(q.cursor)) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1, include: { workflow: { select: { name: true } }, version: { select: { versionNo: true } } },
    });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return { items: p.items.map((e) => this.summary(e)), nextCursor: p.nextCursor };
  }
  /** The run and its nodes in plan order. Inputs and outputs of nodes are in the node detail, not here. */
  async get(orgId: string, id: string) {
    const db = this.db(orgId);
    const e = await db.workflowExecution.findFirst({ where: { id }, include: { workflow: { select: { name: true } }, version: { select: { versionNo: true, plan: true } } } });
    if (!e) throw new NotFoundException("Execution not found");
    const order = ((e.version.plan as unknown as Plan | null)?.order ?? []) as string[];
    const [nodes, approvals] = await Promise.all([db.nodeExecution.findMany({ where: { executionId: id } }), db.automationApproval.findMany({ where: { executionId: id }, select: { id: true, status: true, title: true } })]);
    return {
      ...this.summary(e), input: safe(e.input), output: safe(e.output), deadlineAt: iso(e.deadlineAt),
      nodes: [...nodes].sort((x, y) => order.indexOf(x.nodeKey) - order.indexOf(y.nodeKey)).map((n) => ({ id: n.nodeKey, type: n.nodeType, status: n.status, attempt: n.attempt, errorKind: n.errorKind, error: n.error ? String(safe(n.error)) : null, startedAt: iso(n.startedAt), finishedAt: iso(n.finishedAt) })),
      approvals,
    };
  }
  /** One node: what went in, what came out, every attempt, its log lines and any stored artifacts (names and sizes only). */
  async node(orgId: string, id: string, nodeKey: string) {
    const db = this.db(orgId);
    const n = await db.nodeExecution.findFirst({ where: { executionId: id, nodeKey } });
    if (!n) throw new NotFoundException("Node execution not found");
    const [jobs, logs, artifacts, approval] = await Promise.all([
      db.automationJob.findMany({ where: { nodeExecutionId: n.id }, include: { attemptLog: { orderBy: { attemptNo: "asc" } } }, orderBy: { createdAt: "asc" } }),
      db.executionLog.findMany({ where: { nodeExecutionId: n.id }, orderBy: { id: "asc" }, take: 200 }),
      db.executionArtifact.findMany({ where: { nodeExecutionId: n.id }, select: { key: true, kind: true, sizeBytes: true, createdAt: true } }),
      db.automationApproval.findFirst({ where: { nodeExecutionId: n.id }, select: { id: true, status: true, title: true, decidedAt: true } }),
    ]);
    return {
      id: n.nodeKey, type: n.nodeType, status: n.status, attempt: n.attempt, errorKind: n.errorKind, error: n.error ? String(safe(n.error)) : null, input: safe(n.input), output: safe(n.output), startedAt: iso(n.startedAt), finishedAt: iso(n.finishedAt),
      attempts: jobs.flatMap((j) => j.attemptLog.map((x) => ({ jobId: j.id, attemptNo: x.attemptNo, workerId: x.workerId, outcome: x.outcome, error: x.error ? String(safe(x.error)) : null, startedAt: iso(x.startedAt), finishedAt: iso(x.finishedAt) }))),
      logs: logs.map((l) => ({ id: Number(l.id), at: iso(l.at), level: l.level, message: l.message, data: safe(l.data) })),
      artifacts: artifacts.map((x) => ({ key: x.key, kind: x.kind, sizeBytes: x.sizeBytes, createdAt: iso(x.createdAt) })), approval,
    };
  }
  async logs(orgId: string, id: string, q: { after: number; limit: number; level?: string }) {
    const db = this.db(orgId);
    if (!(await db.workflowExecution.findFirst({ where: { id }, select: { id: true } }))) throw new NotFoundException("Execution not found");
    const rows = await db.executionLog.findMany({ where: { executionId: id, id: { gt: BigInt(q.after) }, ...(q.level ? { level: q.level as never } : {}) }, orderBy: { id: "asc" }, take: q.limit });
    return { items: rows.map((l) => ({ id: Number(l.id), at: iso(l.at), level: l.level, message: l.message, nodeExecutionId: l.nodeExecutionId, data: safe(l.data) })), next: rows.length === q.limit ? Number(rows[rows.length - 1].id) : null };
  }

  // ------------------------------------------------------------------------------------------------ approvals
  private approvalDto(a: { id: string; executionId: string; status: string; title: string; summary: string | null; subjectEntity: string | null; subjectId: string | null; assigneeRole: string | null; assigneeUserId: string | null; requiredCount: number; dueAt: Date | null; onTimeout: string; createdAt: Date; decidedAt: Date | null; decisions?: { decidedBy: string; outcome: string; comment: string | null; at: Date }[]; execution?: { workflow: { name: string } } }) {
    return { id: a.id, executionId: a.executionId, workflowName: a.execution?.workflow.name ?? null, status: a.status, title: a.title, summary: a.summary, subject: a.subjectEntity ? { entity: a.subjectEntity, id: a.subjectId } : null, assigneeRole: a.assigneeRole, assigneeUserId: a.assigneeUserId, requiredCount: a.requiredCount, onTimeout: a.onTimeout, dueAt: iso(a.dueAt), createdAt: iso(a.createdAt), decidedAt: iso(a.decidedAt), ...(a.decisions ? { decisions: a.decisions.map((d) => ({ decidedBy: d.decidedBy, outcome: d.outcome.toLowerCase(), comment: d.comment, at: iso(d.at) })) } : {}) };
  }
  /** The owner sees every approval of the company. Everyone else sees only the ones assigned to them or to their role. */
  private visible(a: Actor) { return a.role === "owner" ? {} : { OR: [{ assigneeUserId: a.userId }, { assigneeRole: a.role as never, assigneeUserId: null }] }; }
  async approvals(a: Actor, q: { status?: string; executionId?: string; limit: number; cursor?: string }) {
    const rows = await this.db(a.orgId).automationApproval.findMany({
      where: { AND: [this.visible(a), { ...(q.status ? { status: q.status as never } : {}), ...(q.executionId ? { executionId: q.executionId } : {}) }, beforeCursor("createdAt", decodeCursor(q.cursor))] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1, include: { execution: { select: { workflow: { select: { name: true } } } } },
    });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return { items: p.items.map((x) => this.approvalDto(x)), nextCursor: p.nextCursor };
  }
  async approval(a: Actor, id: string) {
    const x = await this.db(a.orgId).automationApproval.findFirst({ where: { AND: [{ id }, this.visible(a)] }, include: { decisions: { orderBy: { at: "asc" } }, execution: { select: { workflow: { select: { name: true } } } } } });
    if (!x) throw new NotFoundException("Approval not found");
    return this.approvalDto(x);
  }
  /** Who may decide is checked by the engine (assigned person, or someone holding the assigned role). */
  decide(a: Actor, id: string, body: { outcome: "approved" | "rejected"; comment?: string }) {
    return guard(async () => {
      await this.approval(a, id);   // an approval the caller cannot see is "not found", not "forbidden"
      const r = await this.engine.decideApproval(a.orgId, id, a.userId, body.outcome === "approved" ? "APPROVED" : "REJECTED", body.comment);
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "approval.decide", entity: "automation_approval", entityId: id, meta: { outcome: body.outcome, result: r.status }, ip: a.ip, userAgent: a.userAgent });
      return this.approval(a, id);
    });
  }
}
