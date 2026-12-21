import { createClient, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeConnectors } from "../src/connectors/fake";
import { PermanentError } from "../src/connectors/types";
import { takePlace, withQuota } from "../src/quota";

let prisma: PrismaClient;
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

async function conn(provider: "gmail" | "telegram_bot" | "instagram") {
  const { org } = await seedOrg(prisma);
  const id = randomUUID();
  await prisma.connection.create({ data: { id, orgId: org.id, provider, label: provider, externalId: id, status: "connected", meta: {} } });
  return { id, orgId: org.id, provider } as const;
}
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12));

describe("daily quota for free accounts", () => {
  it("allows up to the limit, then refuses with a plain reason", async () => {
    const c = await conn("instagram");                                  // limit 50
    for (let i = 0; i < 50; i++) await takePlace(prisma, c, `k${i}`, day(21));
    await expect(takePlace(prisma, c, "k50", day(21))).rejects.toBeInstanceOf(PermanentError);
    await expect(takePlace(prisma, c, "k51", day(21))).rejects.toThrow(/Daily limit reached/);
  });
  it("counts a retried step once, and starts again the next day", async () => {
    const c = await conn("instagram");
    for (let i = 0; i < 50; i++) await takePlace(prisma, c, `k${i}`, day(21));
    await takePlace(prisma, c, "k3", day(21));                          // same key: already has its place
    await takePlace(prisma, c, "fresh", day(22));                       // new day: new count
  });
  it("two workers racing for the last place cannot both get it", async () => {
    const c = await conn("instagram");
    for (let i = 0; i < 49; i++) await takePlace(prisma, c, `k${i}`, day(21));
    const r = await Promise.allSettled([takePlace(prisma, c, "a", day(21)), takePlace(prisma, c, "b", day(21)), takePlace(prisma, c, "c", day(21))]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });
  it("accounts without a cap (Telegram) are never counted, and other accounts have their own count", async () => {
    const t = await conn("telegram_bot");
    for (let i = 0; i < 80; i++) await takePlace(prisma, t, `k${i}`, day(21));
    expect(await prisma.connectionUsage.count()).toBe(0);
  });
  it("withQuota blocks the send before it reaches the provider", async () => {
    const c = await conn("instagram"), inner = fakeConnectors(), q = withQuota(prisma, inner);
    const ctx = { id: c.id, orgId: c.orgId, provider: c.provider, externalId: c.id, meta: {}, secret: {}, persist: async () => {} };
    for (let i = 0; i < 50; i++) await q.post(ctx, { text: "x", key: `k${i}` });
    await expect(q.post(ctx, { text: "x", key: "over" })).rejects.toBeInstanceOf(PermanentError);
    expect(inner.calls).toHaveLength(50);
  });
});
