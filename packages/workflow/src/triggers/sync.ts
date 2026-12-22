import { createHash, randomBytes, randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret, type PrismaClient } from "@exora/db";
import { NODE } from "../builtins";
import type { Plan } from "../plan";
import { nextOccurrence, toDefinition } from "../schedule";
import { conditionList } from "./conditions";
import { inOrg } from "./db";

/**
 * Trigger management. A published workflow version's trigger nodes become rows people and machines can address:
 *   trigger.event    -> an EVENT trigger plus its subscription (topic)
 *   trigger.schedule -> a SCHEDULE trigger plus a persistent schedule row
 *   trigger.webhook  -> a WEBHOOK trigger with its own secret URL token and signing secret
 *   trigger.manual   -> a MANUAL trigger
 * `syncTriggers` is safe to call again and again: existing triggers (and their webhook secrets) are left alone, only the
 * newly published version gains triggers, and every older version's triggers are switched off.
 */
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newWebhookToken = () => randomBytes(32).toString("base64url");
export const newWebhookSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;
export const webhookPath = (token: string) => `/v1/webhooks/${token}`;
/** The secret's ciphertext is bound to its trigger (a copy on another row would not open). */
export const sealSecret = (key: Buffer, secret: string, triggerId: string) => encryptSecret(key, { secret }, `trigger:${triggerId}`);
export const openSecret = (key: Buffer, enc: string, triggerId: string) => decryptSecret<{ secret: string }>(key, enc, `trigger:${triggerId}`).secret;

export interface CreatedWebhook { token: string; secret: string; path: string }
export interface SyncedTrigger { id: string; kind: "EVENT" | "SCHEDULE" | "WEBHOOK" | "MANUAL"; nodeKey: string; created: boolean; scheduleId?: string; nextFireAt?: Date | null; webhook?: CreatedWebhook }
export interface SyncResult { versionId: string; triggers: SyncedTrigger[]; retired: number }
export interface SyncOptions { encryptionKey: Buffer; now?: Date }

export async function syncTriggers(prisma: PrismaClient, orgId: string, workflowId: string, o: SyncOptions): Promise<SyncResult> {
  const now = o.now ?? new Date();
  return inOrg(prisma, orgId, async (tx) => {
    const wf = await tx.workflow.findFirst({ where: { id: workflowId, orgId } });
    if (!wf) throw new TriggerError("Workflow not found", "not_found");
    if (!wf.activeVersionId) throw new TriggerError("The workflow has no published version", "no_version");
    const version = await tx.workflowVersion.findFirst({ where: { id: wf.activeVersionId, orgId } });
    const plan = version?.plan as unknown as Plan | null;
    if (!version || !plan) throw new TriggerError("The active version has no plan", "no_version");

    const existing = await tx.automationTrigger.findMany({ where: { orgId, versionId: version.id } });
    const byNode = new Map(existing.map((t) => [t.nodeKey, t]));
    const out: SyncedTrigger[] = [];
    for (const nodeId of plan.entries) {
      const node = plan.nodes[nodeId], cfg = node.config;
      const kind = node.type === NODE.triggerEvent ? "EVENT" : node.type === NODE.triggerSchedule ? "SCHEDULE" : node.type === NODE.triggerWebhook ? "WEBHOOK" : node.type === NODE.triggerManual ? "MANUAL" : null;
      if (!kind) continue;
      const have = byNode.get(nodeId);
      if (have) {
        if (!have.enabled) await tx.automationTrigger.update({ where: { id: have.id }, data: { enabled: true } });
        out.push({ id: have.id, kind, nodeKey: nodeId, created: false });
        continue;
      }
      const id = randomUUID();
      if (kind === "EVENT") {
        const conditions = conditionList.parse((cfg.conditions as unknown) ?? []);
        await tx.automationTrigger.create({ data: { id, orgId, versionId: version.id, kind, nodeKey: nodeId, filter: (cfg.filter as string | undefined) ?? null, config: { topic: cfg.topic, conditions, match: cfg.match ?? "all" } as never } });
        await tx.eventSubscription.create({ data: { orgId, triggerId: id, topic: String(cfg.topic) } });
        out.push({ id, kind, nodeKey: nodeId, created: true });
      } else if (kind === "SCHEDULE") {
        const def = toDefinition({ kind: cfg.kind, cron: cfg.cron, at: cfg.at, everyMinutes: cfg.everyMinutes, time: cfg.time, everyDays: cfg.everyDays, days: cfg.days, dayOfMonth: cfg.dayOfMonth, timezone: cfg.timezone, startsAt: cfg.startsAt, endsAt: cfg.endsAt, misfire: cfg.misfire, graceMinutes: cfg.graceMinutes, maxCatchUp: cfg.maxCatchUp }, now);
        const next = nextAt(def, now.getTime(), now);
        await tx.automationTrigger.create({ data: { id, orgId, versionId: version.id, kind, nodeKey: nodeId, config: { kind: def.kind, spec: def.spec } as never } });
        const sch = await tx.automationSchedule.create({ data: { orgId, workflowId, triggerId: id, kind: def.kind, spec: { ...def.spec, anchor: now.toISOString() } as never, cron: def.cron, timezone: def.timezone, startsAt: def.startsAt, endsAt: def.endsAt, misfire: def.misfire, graceMs: def.graceMs, maxCatchUp: def.maxCatchUp, nextFireAt: next } });
        out.push({ id, kind, nodeKey: nodeId, created: true, scheduleId: sch.id, nextFireAt: next });
      } else if (kind === "WEBHOOK") {
        const token = newWebhookToken(), secret = newWebhookSecret();
        await tx.automationTrigger.create({ data: { id, orgId, versionId: version.id, kind, nodeKey: nodeId, webhookTokenHash: sha256(token), webhookSecretEnc: sealSecret(o.encryptionKey, secret, id), ratePerMinute: typeof cfg.ratePerMinute === "number" ? cfg.ratePerMinute : 60 } });
        out.push({ id, kind, nodeKey: nodeId, created: true, webhook: { token, secret, path: webhookPath(token) } });
      } else {
        await tx.automationTrigger.create({ data: { id, orgId, versionId: version.id, kind, nodeKey: nodeId } });
        out.push({ id, kind, nodeKey: nodeId, created: true });
      }
    }

    // Older versions no longer start anything.
    const old = await tx.automationTrigger.findMany({ where: { orgId, enabled: true, version: { workflowId, id: { not: version.id } } }, select: { id: true } });
    if (old.length) {
      const ids = old.map((t) => t.id);
      await tx.automationTrigger.updateMany({ where: { orgId, id: { in: ids } }, data: { enabled: false } });
      await tx.eventSubscription.updateMany({ where: { orgId, triggerId: { in: ids } }, data: { active: false } });
      await tx.automationSchedule.updateMany({ where: { orgId, triggerId: { in: ids } }, data: { enabled: false } });
    }
    return { versionId: version.id, triggers: out, retired: old.length };
  });
}

export class TriggerError extends Error {
  constructor(message: string, readonly code: "not_found" | "no_version" | "wrong_kind" | "conflict") { super(message); this.name = "TriggerError"; }
}

/** Turn one trigger on or off. Turning a schedule trigger on starts counting from now (the time it was off is not "missed"). */
export async function setTriggerEnabled(prisma: PrismaClient, orgId: string, triggerId: string, enabled: boolean, now: Date = new Date()): Promise<void> {
  await inOrg(prisma, orgId, async (tx) => {
    const t = await tx.automationTrigger.findFirst({ where: { id: triggerId, orgId } });
    if (!t) throw new TriggerError("Trigger not found", "not_found");
    await tx.automationTrigger.update({ where: { id: t.id }, data: { enabled } });
    await tx.eventSubscription.updateMany({ where: { orgId, triggerId }, data: { active: enabled } });
    for (const s of await tx.automationSchedule.findMany({ where: { orgId, triggerId } })) {
      const on = enabled && !s.pausedAt && !s.completedAt;
      const next = on ? nextAt(rowDefinition(s), now.getTime(), anchorOf(s)) : s.nextFireAt;
      await tx.automationSchedule.update({ where: { id: s.id }, data: { enabled: on, nextFireAt: on ? next : s.nextFireAt, ...(on && next === null ? { completedAt: now, enabled: false } : {}) } });
    }
  });
}

/** Issues a new signing secret. The old one keeps working for `graceMs` so the sender can be updated without a gap. Returns the new secret once. */
export async function rotateWebhookSecret(prisma: PrismaClient, orgId: string, triggerId: string, o: { encryptionKey: Buffer; graceMs?: number; now?: Date }): Promise<{ secret: string; previousValidUntil: Date | null }> {
  const now = o.now ?? new Date();
  return inOrg(prisma, orgId, async (tx) => {
    const t = await tx.automationTrigger.findFirst({ where: { id: triggerId, orgId, kind: "WEBHOOK" } });
    if (!t) throw new TriggerError("Webhook trigger not found", "not_found");
    const secret = newWebhookSecret(), grace = o.graceMs ?? 24 * 3_600_000;
    const prevUntil = grace > 0 ? new Date(now.getTime() + grace) : null;
    await tx.automationTrigger.update({ where: { id: t.id }, data: { webhookSecretEnc: sealSecret(o.encryptionKey, secret, t.id), webhookPrevSecretEnc: grace > 0 ? t.webhookSecretEnc : null, webhookPrevUntil: prevUntil } });
    return { secret, previousValidUntil: prevUntil };
  });
}

/** Issues a new secret URL. The old URL stops working at once. Returns the new token once. */
export async function rotateWebhookToken(prisma: PrismaClient, orgId: string, triggerId: string): Promise<{ token: string; path: string }> {
  return inOrg(prisma, orgId, async (tx) => {
    const t = await tx.automationTrigger.findFirst({ where: { id: triggerId, orgId, kind: "WEBHOOK" } });
    if (!t) throw new TriggerError("Webhook trigger not found", "not_found");
    const token = newWebhookToken();
    await tx.automationTrigger.update({ where: { id: t.id }, data: { webhookTokenHash: sha256(token) } });
    return { token, path: webhookPath(token) };
  });
}

export const nextAt = (def: ScheduleDefinition, afterMs: number, anchor: Date): Date | null => { const n = nextOccurrence(def, afterMs, { anchor }); return n === null ? null : new Date(n); };
// ---- helpers shared with the scheduler --------------------------------------------------------------------
import type { ScheduleDefinition } from "../schedule";
export interface ScheduleRow { kind: string; spec: unknown; cron: string | null; timezone: string; startsAt: Date | null; endsAt: Date | null; misfire: string; graceMs: number; maxCatchUp: number; createdAt: Date }
export const rowDefinition = (s: ScheduleRow): ScheduleDefinition => ({ kind: s.kind as ScheduleDefinition["kind"], spec: (s.spec ?? {}) as Record<string, unknown>, cron: s.cron, timezone: s.timezone, startsAt: s.startsAt, endsAt: s.endsAt, misfire: s.misfire as ScheduleDefinition["misfire"], graceMs: s.graceMs, maxCatchUp: s.maxCatchUp });
export const anchorOf = (s: ScheduleRow): Date => { const a = (s.spec as { anchor?: string } | null)?.anchor; return a ? new Date(a) : s.createdAt; };
