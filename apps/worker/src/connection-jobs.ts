import { decryptSecret, encryptSecret, tenantClient, type Prisma, type PrismaClient } from "@exora/db";
import type { Provider } from "@exora/shared";
import type { Connectors, Secret } from "./connectors/types";
import { AuthError, PermanentError } from "./connectors/types";
import type { EmailOptions } from "./connectors/email";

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
    if (c.status === "connected") await noticeNeedsAttention(prisma, orgId, id, c.provider);     // it worked until now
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
  let code: string, codeVerifier: string | undefined;
  try { const s = decryptSecret<{ code: string; codeVerifier?: string }>(key, c.secretEnc, c.id); code = s.code; codeVerifier = s.codeVerifier; } catch { return fail("The sign-in could not be read. Connect again."); }
  try {
    const x = await connectors.exchange(c.provider as Provider, code, codeVerifier ? { codeVerifier } : undefined);
    const existing = await db.connection.findFirst({ where: { provider: c.provider, externalId: x.externalId, id: { not: id } } });
    // A mailbox belongs to whoever linked it. Someone else signing in to the same address must not take over its saved sign-in.
    // (A mailbox that was disconnected is free to be linked again by anyone.)
    if (existing && existing.status !== "disconnected" && existing.ownerUserId !== c.ownerUserId) return fail("That mailbox is already connected by someone else in your company. Ask them to disconnect it first, or connect a different one.");
    const data = { label: x.label, externalId: x.externalId, secretEnc: "", meta: x.meta as Prisma.InputJsonObject, status: "connected" as const, lastError: null, lastCheckedAt: new Date(), expiresAt: x.expiresAt ?? null };
    if (existing) {
      await prisma.$transaction([
        prisma.connection.update({ where: { id: existing.id }, data: { ...data, secretEnc: encryptSecret(key, x.secret, existing.id), ...(existing.status === "disconnected" ? { ownerUserId: c.ownerUserId, isDefault: false, senderName: null, createdBy: c.createdBy } : {}) } }),
        prisma.connection.delete({ where: { id } }),
      ]);
    } else await db.connection.updateMany({ where: { id }, data: { ...data, secretEnc: encryptSecret(key, x.secret, id) } });
    return "connected";
  } catch (e) {
    if (e instanceof PermanentError) return fail(e.message);
    throw e;
  }
}

/**
 * Job `connection.revoke`: tells Google to forget a sign-in that was just disconnected. The payload holds the saved secret still
 * encrypted (the key is the connection id), so nothing readable sits in the queue. Best effort: our own copy is already gone.
 */
export async function revokeConnection(connectors: Connectors, key: Buffer, p: { connectionId: string; provider: string; secretEnc: string }): Promise<"revoked" | "skipped"> {
  let secret: Secret;
  try { secret = decryptSecret<Secret>(key, p.secretEnc, p.connectionId); } catch { return "skipped"; }
  await connectors.revoke(p.provider as Provider, secret);          // a network blip throws, so the queue tries again
  return "revoked";
}

/** The sender name shown on email: the company's own name, so a customer sees who it is from. */
export async function emailOptions(prisma: PrismaClient, orgId: string, o: { subject?: string; replyTo?: string } = {}): Promise<EmailOptions> {
  const org = await prisma.organisation.findUnique({ where: { id: orgId }, select: { name: true } });
  return { ...(org ? { fromName: org.name } : {}), ...(o.subject ? { subject: o.subject } : {}), ...(o.replyTo ? { replyTo: o.replyTo } : {}) };
}

/** The provider refused the saved sign-in: show the owner "needs attention" at once, instead of failing every later email silently. */
export async function flagNeedsAttention(prisma: PrismaClient, orgId: string, id: string, message: string) {
  const db = tenantClient(prisma, orgId);
  const was = await db.connection.findUnique({ where: { id }, select: { provider: true, status: true } });
  const r = await db.connection.updateMany({ where: { id, status: "connected" }, data: { status: "needs_attention", lastError: message.slice(0, 300), lastCheckedAt: new Date() } });
  if (r.count && was) await noticeNeedsAttention(prisma, orgId, id, was.provider);
}
/**
 * The moment a working mailbox stops working is written down once, so the screens can say so and an administrator can see when it began.
 * The reason is not copied here: audit rows hold facts and counts, not provider text.
 */
export async function noticeNeedsAttention(prisma: PrismaClient, orgId: string, id: string, provider: string) {
  await prisma.auditLog.create({ data: { orgId, actorUserId: null, action: "email.account_needs_attention", entity: "connection", entityId: id, meta: { provider } } }).catch(() => undefined);
}

/**
 * Job `connection.test_email`: sends one real message through the connected mailbox so the owner knows it works before any customer
 * is emailed. The outcome (never the address) is saved on the connection for the screen to show.
 */
export async function sendTestEmail(prisma: PrismaClient, connectors: Connectors, key: Buffer, orgId: string, id: string, to: string, at: number): Promise<"sent" | "failed" | "gone"> {
  const db = tenantClient(prisma, orgId);
  const c = await db.connection.findUnique({ where: { id } });
  if (!c || c.status !== "connected" || !c.secretEnc || (c.provider !== "gmail" && c.provider !== "email_smtp" && c.provider !== "outlook")) return "gone";
  const note = async (ok: boolean, error?: string) => db.connection.updateMany({ where: { id }, data: { meta: { ...(c.meta as object), lastTest: { at: new Date(at).toISOString(), ok, ...(error ? { error: error.slice(0, 200) } : {}) } } as Prisma.InputJsonObject } });
  try {
    const secret = decryptSecret<Secret>(key, c.secretEnc, c.id);
    const ctx = { id: c.id, orgId, provider: c.provider, externalId: c.externalId, meta: c.meta as Record<string, unknown>, secret,
      persist: async (s: Secret, expiresAt?: Date) => { await db.connection.updateMany({ where: { id }, data: { secretEnc: encryptSecret(key, s, c.id), ...(expiresAt ? { expiresAt } : {}) } }); } };
    const email = await emailOptions(prisma, orgId, { subject: "Exora test email" });
    await connectors.send(ctx, { to, key: `test:${id}:${at}`, text: `Exora test email\n\nThis message was sent through ${c.label} to confirm that email sending works. You can delete it.`, email });
    await note(true);
    return "sent";
  } catch (e) {
    if (!(e instanceof PermanentError)) throw e;                     // a network blip: let the queue retry
    if (e instanceof AuthError) await flagNeedsAttention(prisma, orgId, id, e.message);
    await note(false, e.message);
    return "failed";
  }
}
