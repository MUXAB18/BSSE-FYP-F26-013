import { PROVIDER_CATALOG } from "@exora/shared";
import { tenantClient, type PrismaClient } from "@exora/db";
import { DailyLimitError, type Connectors, type ConnectionCtx } from "./connectors/types";

/**
 * Free accounts have daily caps (Gmail about 500 emails, Instagram about 100 posts). Past them the provider
 * blocks the account, which is worse than a clear "limit reached today". Each send takes a place in a per-account
 * daily count first. The same step key counts once, so a retry never uses up a second place.
 * A lock per account makes two workers unable to both take the last place.
 */
export async function takePlace(prisma: PrismaClient, c: Pick<ConnectionCtx, "id" | "orgId" | "provider">, key: string, now = new Date()): Promise<void> {
  const limit = PROVIDER_CATALOG[c.provider].dailyLimit;
  if (!limit) return;
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  await tenantClient(prisma, c.orgId).$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${c.id}))`;
    if (await tx.connectionUsage.findFirst({ where: { connectionId: c.id, key } })) return;
    const used = await tx.connectionUsage.count({ where: { connectionId: c.id, day } });
    if (used >= limit) throw new DailyLimitError(`Daily limit reached for this account (${limit} a day, to keep it from being blocked). It resets tomorrow.`);
    await tx.connectionUsage.create({ data: { connectionId: c.id, key, day } as never });
  });
}

/** Wraps the connectors so every send and post is counted. Reads, checks and sheet rows are not limited. */
export function withQuota(prisma: PrismaClient, inner: Connectors): Connectors {
  return {
    ...inner,
    send: async (c, m) => { await takePlace(prisma, c, m.key); return inner.send(c, m); },
    sendEmail: async (c, m) => { await takePlace(prisma, c, m.key); return inner.sendEmail(c, m); },
    post: async (c, m) => { await takePlace(prisma, c, m.key); return inner.post(c, m); },
  };
}
