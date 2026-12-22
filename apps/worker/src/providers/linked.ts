import { decryptSecret, tenantClient, type PrismaClient } from "@exora/db";
import type { Channel, Provider } from "@exora/shared";
import { AuthError, PermanentError, type Connectors, type Secret } from "../connectors/types";
import { emailOptions, flagNeedsAttention } from "../connection-jobs";
import { fakeProviders } from "./fake";
import type { Providers } from "./types";

/** Which linked account carries each report channel, best first. Portal and SMS stay on the fake provider until they exist. */
const CARRIERS: Partial<Record<Channel, Provider[]>> = { email: ["gmail", "outlook", "email_smtp"], whatsapp: ["whatsapp_cloud"] };

/**
 * Report messages (email, WhatsApp) leave through the organisation's own linked accounts. No linked account
 * means a clear, non-retried failure ("Connect Gmail on the Connections page"), and a failed WhatsApp still
 * falls back to email. Used only when CONNECTORS=live; development keeps the fake provider.
 */
export function linkedProviders(prisma: PrismaClient, connectors: Connectors, key: Buffer, fallback: Providers = fakeProviders()): Providers {
  const out = { ...fallback } as Providers;
  for (const ch of Object.keys(CARRIERS) as Channel[]) {
    out[ch] = {
      async send(m) {
        if (!m.orgId) throw new PermanentError("Missing organisation");
        const db = tenantClient(prisma, m.orgId);
        // Report messages go out as the company, so only a shared account may carry them: a mailbox someone linked as their own is theirs alone.
        // The company's default account first, then the order above.
        const conns = await db.connection.findMany({ where: { provider: { in: CARRIERS[ch]! }, status: "connected", ownerUserId: null }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] });
        const c = conns.find((x) => x.isDefault) ?? CARRIERS[ch]!.map((p) => conns.find((x) => x.provider === p)).find(Boolean);
        if (!c || !c.secretEnc) throw new PermanentError(ch === "email" ? "No email account connected. Connect Gmail on the Connections page." : "No WhatsApp account connected. Connect it on the Connections page.");
        const ctx = { id: c.id, orgId: m.orgId, provider: c.provider, externalId: c.externalId, meta: c.meta as Record<string, unknown>, secret: decryptSecret<Secret>(key, c.secretEnc, c.id),
          persist: async (s: Secret, expiresAt?: Date) => { const { encryptSecret } = await import("@exora/db"); await db.connection.updateMany({ where: { id: c.id }, data: { secretEnc: encryptSecret(key, s, c.id), ...(expiresAt ? { expiresAt } : {}) } }); } };
        const email = ch === "email" ? await emailOptions(prisma, m.orgId) : undefined;
        try { return await connectors.send(ctx, { to: m.to, text: m.text, key: m.idempotencyKey, ...(email ? { email } : {}) }); }
        catch (e) { if (e instanceof AuthError) await flagNeedsAttention(prisma, m.orgId, c.id, e.message); throw e; }
      },
    };
  }
  return out;
}
