import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { type PrismaClient, Prisma } from "@exora/db";
import {
  KIND_DEFAULT_ROLE, KIND_ENTITIES, KIND_LABEL, KIND_PERMISSION, ROLE_PERMISSIONS, can, nextLadderRole,
  type ApprovalEntityType, type ApprovalEventDto, type ApprovalKind, type ApprovalRequestDto, type LadderRole, type Permission, type Role,
  type approvalRequestListQuery, type createApprovalBody, type reassignBody, type resubmitBody,
} from "@exora/shared";
import type { z } from "zod";
import { audit } from "./audit";
import { decodeCursor, encodeCursor, pageOf, type Page } from "./flow-support";
import { PRISMA } from "./tokens";

/** Who is acting. `userId` is null only for the system (the expiry job). Rules and workflows act as the person they run as. */
export interface Who { orgId: string; userId: string | null; role: Role | null }
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type Row = Prisma.ApprovalRequestGetPayload<object>;
type Outcome = "approved" | "rejected" | "changes_requested";

/** How far up an organisation's chain a role sits. A reviewer may step in for anyone at or below their own rank (and only if they hold approvals.manage). */
const RANK: Partial<Record<Role, number>> = { supervisor: 1, manager: 2, owner: 3 };
export const rankOf = (r: Role | LadderRole | null | undefined): number => (r ? RANK[r as Role] ?? 0 : 0);
export const ESCALATION_EXTENSION_HOURS = 24;
export const MAX_ESCALATIONS = 5;
const OPEN = ["pending", "changes_requested"] as const;
const hours = (h: number) => h * 3_600_000;

const holds = (role: Role | LadderRole, p: Permission) => ROLE_PERMISSIONS[role as Role]?.has(p) ?? false;

/** A person with approvals.manage may act on a request assigned to someone strictly below them in the chain: never on a peer's, never on a more senior person's. */
const stepsIn = (who: Who, assigneeRank: number): boolean => !!who.role && can(who.role, "approvals.manage") && rankOf(who.role) > assigneeRank;

/** May this person decide this request right now? One function, used for the buttons the screen shows and for the check the server makes. */
export function canDecide(who: Who, r: Pick<Row, "kind" | "requesterUserId" | "assigneeUserId" | "assigneeRole" | "status">, assigneeRank: number): boolean {
  if (!who.userId || !who.role || r.status !== "pending") return false;
  if (r.requesterUserId === who.userId) return false;                                       // nobody approves their own request
  if (!can(who.role, "approvals.decide") || !can(who.role, KIND_PERMISSION[r.kind])) return false;   // the role must be able to do the thing being approved
  if (r.assigneeUserId) { if (r.assigneeUserId === who.userId) return true; }
  else if (r.assigneeRole === who.role) return true;
  return stepsIn(who, assigneeRank);                                                          // a more senior manager or owner can step in
}

@Injectable()
export class ApprovalsService {
  /** Tests replace this to move time; the API leaves it alone. */
  now: () => Date = () => new Date();
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 20_000, maxWait: 10_000 });
  }

  // ---- looking things up ------------------------------------------------------------------------------------------------

  private async memberRoles(tx: Pick<Tx, "membership">, orgId: string, ids: (string | null)[]): Promise<Map<string, Role>> {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    if (!want.length) return new Map();
    const rows = await tx.membership.findMany({ where: { orgId, userId: { in: want }, status: "active" }, select: { userId: true, role: true } });
    return new Map(rows.map((m) => [m.userId, m.role as Role]));
  }
  /** The role of a team member, or null if they are not an active member. Rules and workflows use it to find what the person they run as may do. */
  async roleOf(orgId: string, userId: string): Promise<Role | null> {
    return (await this.memberRoles(this.prisma, orgId, [userId])).get(userId) ?? null;
  }
  private assigneeRank(r: Pick<Row, "assigneeUserId" | "assigneeRole">, roles: Map<string, Role>): number {
    return r.assigneeUserId ? rankOf(roles.get(r.assigneeUserId)) : rankOf(r.assigneeRole);
  }

  private async entityExists(tx: Tx, orgId: string, type: ApprovalEntityType, id: string): Promise<boolean> {
    const where = { id, orgId } as never;
    switch (type) {
      case "order": return !!(await tx.order.findFirst({ where, select: { id: true } }));
      case "customer": return !!(await tx.customer.findFirst({ where, select: { id: true } }));
      case "report": return !!(await tx.report.findFirst({ where, select: { id: true } }));
      case "invoice": return !!(await tx.invoice.findFirst({ where, select: { id: true } }));
      case "lot_stage": return !!(await tx.lotStage.findFirst({ where, select: { id: true } }));
      case "progress_event": return !!(await tx.progressEvent.findFirst({ where, select: { id: true } }));
      case "workflow": return !!(await tx.workflow.findFirst({ where, select: { id: true } }));
      case "agent_run": return !!(await tx.agentRun.findFirst({ where, select: { id: true } }));
    }
  }

  /** The reviewer named on a request must be someone who could actually decide it, and never the person who asked. */
  private async checkAssignee(tx: Tx, orgId: string, kind: ApprovalKind, requesterUserId: string | null, a: { userId?: string; role?: LadderRole }) {
    const need = KIND_PERMISSION[kind];
    if (a.userId) {
      if (a.userId === requesterUserId) throw new UnprocessableEntityException("A request cannot be assigned to the person who made it");
      const role = (await this.memberRoles(tx, orgId, [a.userId])).get(a.userId);
      if (!role) throw new UnprocessableEntityException("That person is not an active member of your team");
      if (!holds(role, "approvals.decide") || !holds(role, need)) throw new UnprocessableEntityException(`${role.replace("_", " ")}s cannot approve ${KIND_LABEL[kind].toLowerCase()} requests`);
    } else if (a.role) {
      if (!holds(a.role, "approvals.decide") || !holds(a.role, need)) throw new UnprocessableEntityException(`${a.role}s cannot approve ${KIND_LABEL[kind].toLowerCase()} requests`);
    }
  }

  private async lock(tx: Tx, orgId: string, id: string): Promise<Row> {
    const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM approval_requests WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid FOR UPDATE`;
    if (!hit.length) throw new NotFoundException("Approval not found");
    return tx.approvalRequest.findFirstOrThrow({ where: { id, orgId } });
  }

  private visible(who: Who, r: Row, rank: number): boolean {
    if (!who.userId || !who.role) return false;
    if (can(who.role, "approvals.manage")) return true;
    return r.requesterUserId === who.userId || r.assigneeUserId === who.userId || r.decidedBy === who.userId || (!r.assigneeUserId && r.assigneeRole === who.role) || canDecide(who, r, rank);
  }

  // ---- writing history, events --------------------------------------------------------------------------------------------

  private async log(tx: Tx, orgId: string, approvalId: string, action: ApprovalEventDto["action"], actor: string | null, at: Date, comment?: string | null, meta: Record<string, unknown> = {}) {
    await tx.approvalEvent.create({ data: { orgId, approvalId, action, actorUserId: actor, comment: comment ?? null, meta: meta as Prisma.InputJsonValue, at } });
    await audit(tx, { orgId, actorUserId: actor, action: `approval.${action}`, entity: "approval_request", entityId: approvalId, meta: { ...meta } });
  }
  private async emit(tx: Tx, topic: "approval.requested" | "approval.decided", r: Row, extra: Record<string, unknown>) {
    const base = { approvalId: r.id, kind: r.kind, entityType: r.entityType, entityId: r.entityId, source: r.source, ...(r.sourceRef ? { sourceRef: r.sourceRef } : {}) };
    await tx.outbox.create({ data: { orgId: r.orgId, topic, aggregateId: r.id, payload: { ...base, ...extra } as Prisma.InputJsonValue } });
  }

  // ---- DTO ---------------------------------------------------------------------------------------------------------------

  private toDto(r: Row, who: Who | null, roles: Map<string, Role>, history?: ApprovalEventDto[]): ApprovalRequestDto {
    const rank = this.assigneeRank(r, roles);
    const isOpen = (OPEN as readonly string[]).includes(r.status);
    const manage = !!who?.role && can(who.role, "approvals.manage");
    const isRequester = !!who?.userId && r.requesterUserId === who.userId;
    const decide = !!who && canDecide(who, r, rank);
    return {
      id: r.id, kind: r.kind, kindLabel: KIND_LABEL[r.kind], entityType: r.entityType as ApprovalEntityType, entityId: r.entityId, action: r.action, title: r.title, summary: r.summary,
      payload: r.payload as Record<string, unknown>, evidence: r.evidence as ApprovalRequestDto["evidence"],
      requesterUserId: r.requesterUserId, source: r.source as ApprovalRequestDto["source"], sourceRef: r.sourceRef,
      assigneeUserId: r.assigneeUserId, assigneeRole: r.assigneeRole as LadderRole | null, status: r.status, escalationLevel: r.escalationLevel, onExpiry: r.onExpiry as "expire" | "escalate",
      expiresAt: r.expiresAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null, decidedBy: r.decidedBy, decisionComment: r.decisionComment, createdAt: r.createdAt.toISOString(),
      can: {
        decide, reassign: r.status === "pending" && (decide || (!!who && stepsIn(who, rank))),
        escalate: r.status === "pending" && (decide || (!!who && stepsIn(who, rank))) && !!this.escalationTarget(r, roles),
        cancel: isOpen && (isRequester || manage), resubmit: r.status === "changes_requested" && (isRequester || manage),
      },
      ...(history ? { history } : {}),
    };
  }
  private escalationTarget(r: Pick<Row, "assigneeUserId" | "assigneeRole" | "escalationLevel" | "kind">, roles: Map<string, Role>): LadderRole | null {
    if (r.escalationLevel >= MAX_ESCALATIONS) return null;
    const current = r.assigneeUserId ? roles.get(r.assigneeUserId) : r.assigneeRole;
    return nextLadderRole(current ?? KIND_DEFAULT_ROLE[r.kind]);
  }

  // ---- reading -------------------------------------------------------------------------------------------------------------

  async list(who: Who, q: z.infer<typeof approvalRequestListQuery>): Promise<Page<ApprovalRequestDto>> {
    await this.expireDue({ orgId: who.orgId, limit: 50 });
    const cur = decodeCursor(q.cursor);
    const me = who.userId, role = who.role;
    const manage = !!role && can(role, "approvals.manage");
    const scopeWhere: Prisma.ApprovalRequestWhereInput =
      q.scope === "mine" ? { status: "pending", OR: [{ assigneeUserId: me }, { assigneeUserId: null, assigneeRole: role as never }] }
      : q.scope === "requested" ? { requesterUserId: me }
      : manage ? {} : { OR: [{ requesterUserId: me }, { assigneeUserId: me }, { decidedBy: me }, { assigneeUserId: null, assigneeRole: role as never }] };
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${who.orgId}, true)`;
      return tx.approvalRequest.findMany({
        where: {
          orgId: who.orgId, ...scopeWhere, ...(q.status ? { status: q.status } : {}), ...(q.kind ? { kind: q.kind } : {}),
          ...(q.entityType ? { entityType: q.entityType } : {}), ...(q.entityId ? { entityId: q.entityId } : {}),
          ...(cur ? { OR: [{ createdAt: { lt: new Date(cur.sort) } }, { createdAt: new Date(cur.sort), id: { lt: cur.id } }] } : {}),
        } as Prisma.ApprovalRequestWhereInput,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1,
      });
    });
    const roles = await this.memberRoles(this.prisma, who.orgId, rows.map((r) => r.assigneeUserId));
    const page = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return { items: page.items.map((r) => this.toDto(r, who, roles)), nextCursor: page.nextCursor };
  }

  async get(who: Who, id: string): Promise<ApprovalRequestDto> {
    await this.settle(who.orgId, id);
    return this.tx(who.orgId, async (tx) => {
      const r = await tx.approvalRequest.findFirst({ where: { id, orgId: who.orgId } });
      if (!r) throw new NotFoundException("Approval not found");
      const roles = await this.memberRoles(tx, who.orgId, [r.assigneeUserId]);
      if (!this.visible(who, r, this.assigneeRank(r, roles))) throw new NotFoundException("Approval not found");      // not yours to see: same answer as "does not exist"
      const events = await tx.approvalEvent.findMany({ where: { approvalId: id, orgId: who.orgId }, orderBy: [{ at: "asc" }, { id: "asc" }] });
      return this.toDto(r, who, roles, events.map((e) => ({ id: e.id, action: e.action, actorUserId: e.actorUserId, comment: e.comment, meta: e.meta as Record<string, unknown>, at: e.at.toISOString() })));
    });
  }

  /** The status of one request for a workflow to read: settles it first if its time is up. Plain facts, no names or comments. */
  async status(orgId: string, id: string) {
    await this.settle(orgId, id);
    const r = await this.tx(orgId, (tx) => tx.approvalRequest.findFirst({ where: { id, orgId } }));
    return r ? { id: r.id, kind: r.kind, entityType: r.entityType, entityId: r.entityId, status: r.status, assigneeRole: r.assigneeRole ?? undefined, escalationLevel: r.escalationLevel, expiresAt: r.expiresAt.toISOString(), decidedAt: r.decidedAt?.toISOString() } : null;
  }

  // ---- asking ---------------------------------------------------------------------------------------------------------------

  async create(who: Who, b: z.infer<typeof createApprovalBody>, origin: { source: "user" | "rule" | "workflow" | "agent"; sourceRef?: string } = { source: "user" }): Promise<ApprovalRequestDto> {
    if (!who.userId && origin.source === "user") throw new ForbiddenException("Someone must be signed in to ask for an approval");
    const at = this.now();
    try {
      return await this.tx(who.orgId, async (tx) => {
        if (b.idempotencyKey) {
          const prior = await tx.approvalRequest.findFirst({ where: { orgId: who.orgId, idempotencyKey: b.idempotencyKey } });
          if (prior) return this.toDto(prior, who, await this.memberRoles(tx, who.orgId, [prior.assigneeUserId]));
        }
        if (!(KIND_ENTITIES[b.kind] as readonly string[]).includes(b.entityType)) throw new UnprocessableEntityException("That kind of approval is not about this kind of record");
        if (!(await this.entityExists(tx, who.orgId, b.entityType, b.entityId))) throw new NotFoundException("That record does not exist in your company");
        const role = b.assigneeUserId ? undefined : (b.assigneeRole ?? KIND_DEFAULT_ROLE[b.kind]);
        await this.checkAssignee(tx, who.orgId, b.kind, origin.source === "user" ? who.userId : null, { userId: b.assigneeUserId, role });
        const r = await tx.approvalRequest.create({ data: {
          orgId: who.orgId, kind: b.kind, entityType: b.entityType, entityId: b.entityId, action: b.action, title: b.title, summary: b.summary ?? null,
          payload: b.payload as Prisma.InputJsonValue, evidence: b.evidence as Prisma.InputJsonValue, requesterUserId: origin.source === "user" ? who.userId : null, source: origin.source, sourceRef: origin.sourceRef ?? null,
          assigneeUserId: b.assigneeUserId ?? null, assigneeRole: role ?? null, onExpiry: b.onExpiry, expiresAt: new Date(at.getTime() + hours(b.expiresInHours)),
          idempotencyKey: b.idempotencyKey ?? null, createdAt: at,
        } });
        await this.log(tx, who.orgId, r.id, "created", origin.source === "user" ? who.userId : null, at, null, { kind: b.kind, source: origin.source, ...(origin.sourceRef ? { sourceRef: origin.sourceRef } : {}), ...(origin.source !== "user" && who.userId ? { runAs: who.userId } : {}), assignee: b.assigneeUserId ?? role });
        await this.emit(tx, "approval.requested", r, role ? { assigneeRole: role } : {});
        return this.toDto(r, who, await this.memberRoles(tx, who.orgId, [r.assigneeUserId]));
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        if (b.idempotencyKey) { const prior = await this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${who.orgId}, true)`; return tx.approvalRequest.findFirst({ where: { orgId: who.orgId, idempotencyKey: b.idempotencyKey! } }); }); if (prior) return this.toDto(prior, who, new Map()); }
        throw new ConflictException("There is already an open approval of this kind for this record. Finish or cancel it first");
      }
      throw e;
    }
  }

  // ---- deciding --------------------------------------------------------------------------------------------------------------

  /** Everything that changes a request goes through here: settle expiry first, lock the row, check status and permission, change, record. */
  private async act<T>(who: Who, id: string, fn: (tx: Tx, r: Row, roles: Map<string, Role>, at: Date) => Promise<T>): Promise<T> {
    if (!who.userId || !who.role) throw new ForbiddenException("Sign in to do that");
    await this.settle(who.orgId, id);
    return this.tx(who.orgId, async (tx) => {
      const r = await this.lock(tx, who.orgId, id);
      const roles = await this.memberRoles(tx, who.orgId, [r.assigneeUserId]);
      if (!this.visible(who, r, this.assigneeRank(r, roles))) throw new NotFoundException("Approval not found");
      return fn(tx, r, roles, this.now());
    });
  }
  private notPending(r: Row): never {
    const by = r.decidedAt ? ` on ${r.decidedAt.toISOString().slice(0, 10)}` : "";
    throw new ConflictException(r.status === "changes_requested" ? "Changes were requested; it must be resubmitted before anyone can decide it" : `This approval is already ${r.status.replace("_", " ")}${by}`);
  }

  async decide(who: Who, id: string, outcome: Outcome, comment?: string): Promise<ApprovalRequestDto> {
    return this.act(who, id, async (tx, r, roles, at) => {
      if (r.status !== "pending") this.notPending(r);
      if (!canDecide(who, r, this.assigneeRank(r, roles))) {
        throw new ForbiddenException(r.requesterUserId === who.userId ? "You cannot decide a request you made yourself" : "This approval is not assigned to you, and your role cannot decide it");
      }
      const moved = await tx.approvalRequest.updateMany({ where: { id, orgId: who.orgId, status: "pending" }, data: { status: outcome, decidedAt: at, decidedBy: who.userId, decisionComment: comment ?? null } });
      if (moved.count !== 1) this.notPending(await tx.approvalRequest.findFirstOrThrow({ where: { id, orgId: who.orgId } }));
      const next = await tx.approvalRequest.findFirstOrThrow({ where: { id, orgId: who.orgId } });
      await this.log(tx, who.orgId, id, outcome, who.userId, at, comment, { by: who.role });
      await this.emit(tx, "approval.decided", next, { outcome });
      return this.toDto(next, who, roles);
    });
  }

  async reassign(who: Who, id: string, b: z.infer<typeof reassignBody>): Promise<ApprovalRequestDto> {
    return this.act(who, id, async (tx, r, roles, at) => {
      if (r.status !== "pending") this.notPending(r);
      const rank = this.assigneeRank(r, roles);
      if (!(canDecide(who, r, rank) || stepsIn(who, rank))) throw new ForbiddenException("Only the reviewer, or a manager above them, can reassign this");
      await this.checkAssignee(tx, who.orgId, r.kind, r.requesterUserId, { userId: b.assigneeUserId, role: b.assigneeRole });
      const from = r.assigneeUserId ?? r.assigneeRole;
      const next = await tx.approvalRequest.update({ where: { id }, data: { assigneeUserId: b.assigneeUserId ?? null, assigneeRole: b.assigneeUserId ? null : (b.assigneeRole ?? null) } });
      await this.log(tx, who.orgId, id, "reassigned", who.userId, at, b.comment, { from, to: b.assigneeUserId ?? b.assigneeRole });
      return this.toDto(next, who, await this.memberRoles(tx, who.orgId, [next.assigneeUserId]));
    });
  }

  async escalate(who: Who, id: string, comment?: string): Promise<ApprovalRequestDto> {
    return this.act(who, id, async (tx, r, roles, at) => {
      if (r.status !== "pending") this.notPending(r);
      const rank = this.assigneeRank(r, roles);
      if (!(canDecide(who, r, rank) || stepsIn(who, rank))) throw new ForbiddenException("Only the reviewer, or a manager above them, can escalate this");
      const to = this.escalationTarget(r, roles);
      if (!to) throw new ConflictException("This request is already with the most senior reviewer, so there is nobody to escalate it to");
      const next = await this.moveUp(tx, r, to, at, who.userId, comment, false);
      return this.toDto(next, who, await this.memberRoles(tx, who.orgId, [next.assigneeUserId]));
    });
  }
  private async moveUp(tx: Tx, r: Row, to: LadderRole, at: Date, actor: string | null, comment: string | null | undefined, auto: boolean): Promise<Row> {
    const next = await tx.approvalRequest.update({ where: { id: r.id }, data: { assigneeUserId: null, assigneeRole: to, escalationLevel: { increment: 1 }, expiresAt: new Date(at.getTime() + hours(ESCALATION_EXTENSION_HOURS)) } });
    await this.log(tx, r.orgId, r.id, "escalated", actor, at, comment, { from: r.assigneeUserId ?? r.assigneeRole, to, level: next.escalationLevel, auto });
    return next;
  }

  async cancel(who: Who, id: string, comment?: string): Promise<ApprovalRequestDto> {
    return this.act(who, id, async (tx, r, roles, at) => {
      if (!(OPEN as readonly string[]).includes(r.status)) this.notPending(r);
      if (r.requesterUserId !== who.userId && !can(who.role!, "approvals.manage")) throw new ForbiddenException("Only the person who asked, or a manager, can cancel this");
      const moved = await tx.approvalRequest.updateMany({ where: { id, orgId: who.orgId, status: { in: [...OPEN] } }, data: { status: "cancelled", decidedAt: at, decidedBy: who.userId, decisionComment: comment ?? null } });
      if (moved.count !== 1) this.notPending(await tx.approvalRequest.findFirstOrThrow({ where: { id, orgId: who.orgId } }));
      const next = await tx.approvalRequest.findFirstOrThrow({ where: { id, orgId: who.orgId } });
      await this.log(tx, who.orgId, id, "cancelled", who.userId, at, comment);
      await this.emit(tx, "approval.decided", next, { outcome: "cancelled" });
      return this.toDto(next, who, roles);
    });
  }

  /** After "changes requested", the person who asked fixes the request and sends it back for another decision. */
  async resubmit(who: Who, id: string, b: z.infer<typeof resubmitBody>): Promise<ApprovalRequestDto> {
    return this.act(who, id, async (tx, r, roles, at) => {
      if (r.status !== "changes_requested") throw new ConflictException(r.status === "pending" ? "This request is already waiting for a decision" : `This approval is ${r.status.replace("_", " ")} and cannot be resubmitted`);
      if (r.requesterUserId !== who.userId && !can(who.role!, "approvals.manage")) throw new ForbiddenException("Only the person who asked, or a manager, can resubmit this");
      const next = await tx.approvalRequest.update({ where: { id }, data: {
        status: "pending", decidedAt: null, decidedBy: null, decisionComment: null, expiresAt: new Date(at.getTime() + hours(b.extendHours ?? 72)),
        ...(b.payload ? { payload: b.payload as Prisma.InputJsonValue } : {}), ...(b.evidence ? { evidence: b.evidence as Prisma.InputJsonValue } : {}),
      } });
      await this.log(tx, who.orgId, id, "resubmitted", who.userId, at, b.comment, { payloadChanged: !!b.payload, evidenceChanged: !!b.evidence });
      await this.emit(tx, "approval.requested", next, next.assigneeRole ? { assigneeRole: next.assigneeRole } : {});
      return this.toDto(next, who, roles);
    });
  }

  async comment(who: Who, id: string, comment: string): Promise<ApprovalRequestDto> {
    return this.act(who, id, async (tx, r, roles, at) => {
      if (!(OPEN as readonly string[]).includes(r.status)) throw new ConflictException("This approval is closed. Comments are for open requests");
      await this.log(tx, who.orgId, id, "commented", who.userId, at, comment);
      return this.toDto(r, who, roles);
    });
  }

  // ---- expiry --------------------------------------------------------------------------------------------------------------------

  /** Settles one request if its time is up (used before reading or changing it, so nobody acts on a request that has already lapsed). */
  private async settle(orgId: string, id: string): Promise<void> {
    const at = this.now();
    await this.tx(orgId, async (tx) => {
      const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM approval_requests WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid AND status = 'pending' AND expires_at <= ${at} FOR UPDATE SKIP LOCKED`;
      if (hit.length) await this.lapse(tx, id, orgId, at);
    });
  }

  /** The request's time is up: it moves up one reviewer if it was set to escalate and can, otherwise it expires. Caller holds the row lock. */
  private async lapse(tx: Tx, id: string, orgId: string, at: Date): Promise<"expired" | "escalated" | "none"> {
    const r = await tx.approvalRequest.findFirst({ where: { id, orgId } });
    if (!r || r.status !== "pending" || r.expiresAt > at) return "none";
    if (r.onExpiry === "escalate") {
      const roles = await this.memberRoles(tx, orgId, [r.assigneeUserId]);
      const to = this.escalationTarget(r, roles);
      if (to) { await this.moveUp(tx, r, to, at, null, "Time ran out, so it moved up", true); return "escalated"; }
    }
    const next = await tx.approvalRequest.update({ where: { id }, data: { status: "expired", decidedAt: at, decidedBy: null, decisionComment: "Nobody decided in time" } });
    await this.log(tx, orgId, id, "expired", null, at, "Nobody decided in time", { expiresAt: r.expiresAt.toISOString() });
    await this.emit(tx, "approval.decided", next, { outcome: "expired" });
    return "expired";
  }

  /**
   * The expiry job. Finds requests past their time (across companies, read-only, in a transaction that says so), then settles each inside
   * its own company's transaction. Safe to run from several workers at once and safe to run twice: a request is handled once, under its row lock.
   */
  async expireDue(o: { orgId?: string; limit?: number; now?: Date } = {}): Promise<{ expired: number; escalated: number }> {
    const at = o.now ?? this.now(), limit = Math.min(Math.max(o.limit ?? 100, 1), 500);
    const due = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.system', 'approval-expiry', true)`;
      return o.orgId
        ? tx.$queryRaw<{ id: string; org_id: string }[]>`SELECT id, org_id FROM approval_requests WHERE status = 'pending' AND expires_at <= ${at} AND org_id = ${o.orgId}::uuid ORDER BY expires_at LIMIT ${limit}`
        : tx.$queryRaw<{ id: string; org_id: string }[]>`SELECT id, org_id FROM approval_requests WHERE status = 'pending' AND expires_at <= ${at} ORDER BY expires_at LIMIT ${limit}`;
    });
    let expired = 0, escalated = 0;
    for (const d of due) {
      const res = await this.tx(d.org_id, async (tx) => {
        const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM approval_requests WHERE id = ${d.id}::uuid AND org_id = ${d.org_id}::uuid AND status = 'pending' AND expires_at <= ${at} FOR UPDATE SKIP LOCKED`;
        return hit.length ? this.lapse(tx, d.id, d.org_id, at) : "none" as const;
      });
      if (res === "expired") expired++; else if (res === "escalated") escalated++;
    }
    return { expired, escalated };
  }
}
