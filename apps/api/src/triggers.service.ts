import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { parseKey, tenantClient, type PrismaClient } from "@exora/db";
import { BUSINESS_EVENTS } from "@exora/workflow";
import { fireManual, listSchedules, pauseSchedule, resumeSchedule, rotateWebhookSecret, rotateWebhookToken, scheduleHistory, setTriggerEnabled, TriggerError, WebhookReceiver, type WebhookRequest } from "@exora/workflow/triggers";
import { audit } from "./audit";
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

  async list(orgId: string) {
    const rows = await this.db(orgId).automationTrigger.findMany({ orderBy: { createdAt: "asc" }, include: { version: { select: { versionNo: true, workflow: { select: { id: true, name: true, activeVersionId: true } } } }, subscriptions: { select: { topic: true } }, schedules: { select: { id: true, kind: true, nextFireAt: true, enabled: true, pausedAt: true } } } }) as unknown as {
      id: string; kind: string; enabled: boolean; nodeKey: string | null; versionId: string; filter: string | null; lastFiredAt: Date | null; ratePerMinute: number; createdAt: Date;
      version: { versionNo: number; workflow: { id: string; name: string; activeVersionId: string | null } }; subscriptions: { topic: string }[]; schedules: { id: string; kind: string; nextFireAt: Date | null; enabled: boolean; pausedAt: Date | null }[];
    }[];
    return rows.map((t) => ({
      id: t.id, kind: t.kind, enabled: t.enabled, workflowId: t.version.workflow.id, workflowName: t.version.workflow.name, versionNo: t.version.versionNo, current: t.version.workflow.activeVersionId === t.versionId,
      nodeKey: t.nodeKey, topic: t.subscriptions[0]?.topic ?? null, filter: t.filter, lastFiredAt: t.lastFiredAt?.toISOString() ?? null,
      ...(t.kind === "WEBHOOK" ? { webhook: { ratePerMinute: t.ratePerMinute } } : {}),
      ...(t.schedules[0] ? { schedule: { id: t.schedules[0].id, kind: t.schedules[0].kind, nextFireAt: t.schedules[0].nextFireAt?.toISOString() ?? null, paused: t.schedules[0].pausedAt !== null } } : {}),
    }));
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

  async deliveries(orgId: string, id: string, limit: number) {
    const rows = await this.db(orgId).webhookDelivery.findMany({ where: { triggerId: id }, orderBy: { createdAt: "desc" }, take: Math.min(Math.max(1, limit), 200) });
    return rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), result: r.result, httpStatus: r.httpStatus, eventId: r.eventId, bodyBytes: r.bodyBytes, error: r.error }));
  }

  async run(a: Actor, workflowId: string, body: { payload?: Record<string, unknown>; requestId?: string; triggerNodeId?: string }) {
    try {
      const r = await fireManual(this.prisma, a.orgId, { workflowId, ...body });
      if (!r.duplicate) await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.run_manual", entity: "workflow", entityId: workflowId, meta: { eventId: r.eventId } });
      return r;
    } catch (e) { return asHttp(e); }
  }

  schedules(orgId: string, workflowId?: string) { return listSchedules(this.prisma, orgId, { workflowId }); }
  async pause(a: Actor, id: string) { try { const r = await pauseSchedule(this.prisma, a.orgId, id); await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "schedule.pause", entity: "automation_schedule", entityId: id }); return r; } catch (e) { return asHttp(e); } }
  async resume(a: Actor, id: string) { try { const r = await resumeSchedule(this.prisma, a.orgId, id); await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "schedule.resume", entity: "automation_schedule", entityId: id }); return r; } catch (e) { return asHttp(e); } }
  async history(orgId: string, id: string, limit: number) {
    const own = await this.db(orgId).automationSchedule.findFirst({ where: { id }, select: { id: true } });
    if (!own) throw new NotFoundException("Schedule not found");
    return (await scheduleHistory(this.prisma, orgId, id, limit)).map((h) => ({ fireAt: h.fireAt.toISOString(), status: h.status, executionId: h.executionId, note: h.note, lateMs: h.lateMs }));
  }

  async events(orgId: string, f: { status?: string; limit: number }) {
    const ok = ["RECEIVED", "MATCHED", "PROCESSED", "FAILED", "IGNORED"];
    if (f.status && !ok.includes(f.status)) throw new BadRequestException("Unknown status");
    const rows = await this.db(orgId).automationEvent.findMany({ where: f.status ? { status: f.status as never } : {}, orderBy: { receivedAt: "desc" }, take: Math.min(Math.max(1, f.limit), 200) });
    return rows.map((e) => ({ id: e.id, type: e.eventType, entity: e.sourceEntity, entityId: e.sourceEntityId, status: e.status, attempts: e.attempts, lastError: e.lastError, occurredAt: e.occurredAt.toISOString(), processedAt: e.processedAt?.toISOString() ?? null }));
  }
}
