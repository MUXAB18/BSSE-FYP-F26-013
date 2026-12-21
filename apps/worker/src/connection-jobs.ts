import { decryptSecret, encryptSecret, tenantClient, type Prisma, type PrismaClient } from "@exora/db";
import type { Provider } from "@exora/shared";
import type { Connectors, Secret } from "./connectors/types";
import { PermanentError } from "./connectors/types";

/** Job `connection.check`: proves the credentials work and shows the owner the result. Never throws for a bad credential. */
export async function checkConnection(prisma: PrismaClient, connectors: Connectors, key: Buffer, orgId: string, id: string): Promise<"connected" | "needs_attention" | "gone"> {
  const db = tenantClient(prisma, orgId);
  const c = await db.connection.findUnique({ where: { id } });
  if (!c || c.status === "disconnected" || !c.secretEnc) return "gone";
  try {
    const secret = decryptSecret<Secret>(key, c.secretEnc, c.id);
    const r = await connectors.check({ id: c.id, orgId, provider: c.provider, externalId: c.externalId, meta: c.meta as Record<string, unknown>, secret, persist: async (s, expiresAt) => { await db.connection.updateMany({ where: { id }, data: { secretEnc: encryptSecret(key, s, id), ...(expiresAt ? { expiresAt } : {}) } }); } });
    await db.connection.updateMany({ where: { id, status: { not: "disconnected" } }, data: { status: "connected", lastError: null, lastCheckedAt: new Date(), meta: { ...(c.meta as object), ...(r.meta ?? {}) } as Prisma.InputJsonObject } });
    return "connected";
  } catch (e) {
    if (!(e instanceof PermanentError)) throw e;                     // a network blip: let the queue retry
    await db.connection.updateMany({ where: { id, status: { not: "disconnected" } }, data: { status: "needs_attention", lastError: e.message.slice(0, 300), lastCheckedAt: new Date() } });
    return "needs_attention";
  }
}

/**
 * Job `connection.exchange`: swaps the one-time sign-in code for tokens. The code is single use, so on any failure
 * it is wiped and the owner starts again. Reconnecting an account that is already linked updates the old row.
 */
export async function exchangeConnection(prisma: PrismaClient, connectors: Connectors, key: Buffer, orgId: string, id: string): Promise<"connected" | "failed" | "gone"> {
  const db = tenantClient(prisma, orgId);
  const c = await db.connection.findUnique({ where: { id } });
  if (!c || !c.secretEnc || c.status !== "needs_attention") return "gone";
  const fail = async (msg: string) => { await db.connection.updateMany({ where: { id }, data: { secretEnc: null, lastError: msg.slice(0, 300), lastCheckedAt: new Date() } }); return "failed" as const; };
  let code: string;
  try { code = decryptSecret<{ code: string }>(key, c.secretEnc, c.id).code; } catch { return fail("The sign-in could not be read. Connect again."); }
  try {
    const x = await connectors.exchange(c.provider as Provider, code);
    const existing = await db.connection.findFirst({ where: { provider: c.provider, externalId: x.externalId, id: { not: id } } });
    const data = { label: x.label, externalId: x.externalId, secretEnc: "", meta: x.meta as Prisma.InputJsonObject, status: "connected" as const, lastError: null, lastCheckedAt: new Date(), expiresAt: x.expiresAt ?? null };
    if (existing) {
      await prisma.$transaction([
        prisma.connection.update({ where: { id: existing.id }, data: { ...data, secretEnc: encryptSecret(key, x.secret, existing.id) } }),
        prisma.connection.delete({ where: { id } }),
      ]);
    } else await db.connection.updateMany({ where: { id }, data: { ...data, secretEnc: encryptSecret(key, x.secret, id) } });
    return "connected";
  } catch (e) {
    if (e instanceof PermanentError) return fail(e.message);
    throw e;
  }
}
