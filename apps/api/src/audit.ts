import type { Prisma } from "@exora/db";
import { redact } from "@exora/workflow";
import { currentCorrelationId } from "./request-context";

export type AuditOutcome = "success" | "denied" | "failed";
export interface AuditEntry {
  orgId?: string | null; actorUserId?: string | null; action: string; entity: string; entityId: string; meta?: Record<string, unknown>; ip?: string | null; userAgent?: string | null;
  /** Default success. A refused or failed attempt is recorded too. */
  outcome?: AuditOutcome;
  /** Default: the current request's correlation id. */
  correlationId?: string | null;
}
/**
 * Works with the main client or a transaction, so an audit row commits or rolls back with the change it describes.
 * The meta passes through the same redaction as execution logs: a value under a key that looks like a password, token or secret, and anything shaped like a
 * token, is replaced before it is stored, so a careless caller cannot put a credential in the trail.
 */
export const audit = (db: { auditLog: { create(a: { data: Prisma.AuditLogUncheckedCreateInput }): Promise<unknown> } }, e: AuditEntry) =>
  db.auditLog.create({ data: { orgId: e.orgId ?? null, actorUserId: e.actorUserId ?? null, action: e.action, entity: e.entity, entityId: e.entityId, meta: redact(e.meta ?? {}) as Prisma.InputJsonValue,
    ip: e.ip ?? null, userAgent: e.userAgent ?? null, outcome: e.outcome ?? "success", correlationId: e.correlationId ?? currentCorrelationId() } });
