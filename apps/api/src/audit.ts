import type { Prisma } from "@exora/db";

export interface AuditEntry { orgId?: string | null; actorUserId?: string | null; action: string; entity: string; entityId: string; meta?: Record<string, unknown>; ip?: string | null; userAgent?: string | null; }
/** Works with the main client or a transaction, so an audit row commits or rolls back with the change it describes. */
export const audit = (db: { auditLog: { create(a: { data: Prisma.AuditLogUncheckedCreateInput }): Promise<unknown> } }, e: AuditEntry) =>
  db.auditLog.create({ data: { orgId: e.orgId ?? null, actorUserId: e.actorUserId ?? null, action: e.action, entity: e.entity, entityId: e.entityId, meta: (e.meta ?? {}) as Prisma.InputJsonValue, ip: e.ip ?? null, userAgent: e.userAgent ?? null } });
