import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { parseKey, tenantClient, type PrismaClient } from "@exora/db";
import { BUSINESS_EVENTS } from "@exora/workflow";
import { fireManual, listSchedules, pauseSchedule, resumeSchedule, rotateWebhookSecret, rotateWebhookToken, setTriggerEnabled, TriggerError, WebhookReceiver, type WebhookRequest } from "@exora/workflow/triggers";
import { audit } from "./audit";
import { beforeCursor, decodeCursor, encodeCursor, pageOf } from "./flow-support";
import type { AuthContext } from "./auth.guard";
import { CONFIG, PRISMA, type ApiConfig } from "./tokens";

type Actor = AuthContext & { orgId: string };
const asHttp = (e: unknown): never => {
  if (e instanceof TriggerError) {
    if (e.code === "not_found") throw new NotFoundException(e.message);
    if (e.code === "conflict") throw new ConflictException(e.message);
    throw new BadRequestException(e.message);
  }
  throw e;
};

/**
 * Trigger management over HTTP: the public webhook door, and the controls a manager needs (switch on and off, rotate a secret,
 * run by hand, pause a schedule, read the history). Nothing here waits for a workflow: events are stored and the trigger service
 * (apps/worker flow-main) does the starting.
 */
@Injectable()
export class TriggersService {
  private readonly receiver: WebhookReceiver;
  private readonly key: Buffer;
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig) {
    this.key = parseKey(config.encryptionKey);
    this.receiver = new WebhookReceiver(prisma, { encryptionKey: this.key });
  }
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  receive(req: WebhookRequest) { return this.receiver.receive(req); }

  catalog() { return BUSINESS_EVENTS.map((e) => ({ topic: e.topic, title: e.title, entity: e.entity, source: e.source, legacy: e.legacy ?? false })); }

  async list(orgId: string, q: { workflowId?: string; kind?: string; enabled?: boolean; limit: number; cursor?: string }) {
    type Row = {
      id: string; kind: string; enabled: boolean; nodeKey: string | null; versionId: string; filter: string | null; lastFiredAt: Date | null; ratePerMinute: number; createdAt: Date;
      version: { versionNo: number; workflow: { id: string; name: string; activeVersionId: string | null } }; subscriptions: { topic: string }[]; schedules: { id: string; kind: string; nextFireAt: Date | null; enabled: boolean; pausedAt: Date | null }[];
    };
    const rows = await this.db(orgId).automationTrigger.findMany({
      where: { ...(q.kind ? { kind: q.kind as never } : {}), ...(q.enabled === undefined ? {} : { enabled: q.enabled }), ...(q.workflowId ? { version: { workflowId: q.workflowId } } : {}), ...beforeCursor("createdAt", decodeCursor(q.cursor)) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1,
      include: { version: { select: { versionNo: true, workflow: { select: { id: true, name: true, activeVersionId: true } } } }, subscriptions: { select: { topic: true } }, schedules: { select: { id: true, kind: true, nextFireAt: true, enabled: true, pausedAt: true } } },
    }) as unknown as Row[];
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return {
      items: p.items.map((t) => ({
        id: t.id, kind: t.kind, enabled: t.enabled, workflowId: t.version.workflow.id, workflowName: t.version.workflow.name, versionNo: t.version.versionNo, current: t.version.workflow.activeVersionId === t.versionId,
        nodeKey: t.nodeKey, topic: t.subscriptions[0]?.topic ?? null, filter: t.filter, lastFiredAt: t.lastFiredAt?.toISOString() ?? null,
        ...(t.kind === "WEBHOOK" ? { webhook: { ratePerMinute: t.ratePerMinute } } : {}),
        ...(t.schedules[0] ? { schedule: { id: t.schedules[0].id, kind: t.schedules[0].kind, nextFireAt: t.schedules[0].nextFireAt?.toISOString() ?? null, paused: t.schedules[0].pausedAt !== null } } : {}),
      })),
      nextCursor: p.nextCursor,
    };
  }

  async setEnabled(a: Actor, id: string, enabled: boolean) {
    try { await setTriggerEnabled(this.prisma, a.orgId, id, enabled); } catch (e) { asHttp(e); }
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: enabled ? "trigger.enable" : "trigger.disable", entity: "automation_trigger", entityId: id });
  }

  /** The new secret is shown once, here, and never again. */
  async rotateSecret(a: Actor, id: string, graceHours: number) {
    try {
      const r = await rotateWebhookSecret(this.prisma, a.orgId, id, { encryptionKey: this.key, graceMs: graceHours * 3_600_000 });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "trigger.rotate_secret", entity: "automation_trigger", entityId: id, meta: { graceHours } });
      return { secret: r.secret, previousSecretValidUntil: r.previousValidUntil?.toISOString() ?? null };
    } catch (e) { return asHttp(e); }
  }
  async rotateUrl(a: Actor, id: string) {
    try {
      const r = await rotateWebhookToken(this.prisma, a.orgId, id);
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "trigger.rotate_url", entity: "automation_trigger", entityId: id });
      return { url: `${this.config.apiBaseUrl ?? "http://localhost:4000"}${r.path}` };
    } catch (e) { return asHttp(e); }
  }

  async deliveries(orgId: string, id: string, q: { limit: number; cursor?: string }) {
    if (!(await this.db(orgId).automationTrigger.findFirst({ where: { id }, select: { id: true } }))) throw new NotFoundException("Trigger not found");
    const rows = await this.db(orgId).webhookDelivery.findMany({ where: { triggerId: id, ...beforeCursor("createdAt", decodeCursor(q.cursor)) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1 });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return { items: p.items.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), result: r.result, httpStatus: r.httpStatus, eventId: r.eventId, bodyBytes: r.bodyBytes, error: r.error })), nextCursor: p.nextCursor };
  }

  async run(a: Actor, workflowId: string, body: { payload?: Record<string, unknown>; requestId?: string; triggerNodeId?: string }) {
    try {
      const r = await fireManual(this.prisma, a.orgId, { workflowId, ...body });
      if (!r.duplicate) await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.run_manual", entity: "workflow", entityId: workflowId, meta: { eventId: r.eventId } });
      return r;
    } catch (e) { return asHttp(e); }
  }

  /** Schedules with the name of the workflow each belongs to, so a screen need not look every workflow up. */
  async schedules(orgId: string, workflowId?: string) {
    const rows = await listSchedules(this.prisma, orgId, { workflowId });
    const names = new Map((await this.db(orgId).workflow.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.workflowId))] } }, select: { id: true, name: true } })).map((w) => [w.id, w.name]));
    return rows.map((r) => ({ ...r, workflowName: names.get(r.workflowId) ?? null }));
  }
  async pause(a: Actor, id: string) { try { const r = await pauseSchedule(this.prisma, a.orgId, id); await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "schedule.pause", entity: "automation_schedule", entityId: id }); return r; } catch (e) { return asHttp(e); } }
  async resume(a: Actor, id: string) { try { const r = await resumeSchedule(this.prisma, a.orgId, id); await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "schedule.resume", entity: "automation_schedule", entityId: id }); return r; } catch (e) { return asHttp(e); } }
  async history(orgId: string, id: string, q: { limit: number; cursor?: string }) {
    const own = await this.db(orgId).automationSchedule.findFirst({ where: { id }, select: { id: true } });
    if (!own) throw new NotFoundException("Schedule not found");
    const rows = await this.db(orgId).scheduleExecution.findMany({ where: { scheduleId: id, ...beforeCursor("fireAt", decodeCursor(q.cursor)) }, orderBy: [{ fireAt: "desc" }, { id: "desc" }], take: q.limit + 1 });
    const p = pageOf(rows, q.limit, (r) => encodeCursor(r.fireAt, r.id));
    return { items: p.items.map((h) => ({ fireAt: h.fireAt.toISOString(), status: h.status, executionId: h.executionId, note: h.note, lateMs: h.lateMs })), nextCursor: p.nextCursor };
  }
}
