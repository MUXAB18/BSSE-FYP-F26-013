import { createClient, encryptSecret, parseKey, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, seedReport, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeConnectors } from "../src/connectors/fake";
import { linkedProviders } from "../src/providers/linked";
import { sendDelivery } from "../src/send-delivery";

let prisma: PrismaClient;
const KEY = parseKey(Buffer.alloc(32, 7).toString("base64")), cfg = { trackingBaseUrl: "https://t.test" };
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

async function setup(provider?: "gmail" | "email_smtp", status: "connected" | "needs_attention" = "connected") {
  const { org, customer } = await seedOrg(prisma);
  const report = await seedReport(prisma, org.id, customer.id);
  if (provider) { const id = randomUUID(); await prisma.connection.create({ data: { id, orgId: org.id, provider, label: provider, externalId: id, status, secretEnc: encryptSecret(KEY, { email: "musab@gmail.com" }, id), meta: {} } }); }
  const d = await prisma.reportDelivery.create({ data: { id: randomUUID(), orgId: org.id, reportId: report.id, customerId: customer.id, channel: "email", recipient: "orders@nordball.example", text: "Hello. Track: https://t.test/x" } });
  return { org, d };
}
const job = { name: "send-delivery", attempt: 1, maxAttempts: 5 };

describe("report emails through the linked account", () => {
  it("sends from the organisation's own Gmail", async () => {
    const { d } = await setup("gmail"); const connectors = fakeConnectors();
    const r = await sendDelivery(prisma, linkedProviders(prisma, connectors, KEY), cfg, { ...job, data: { deliveryId: d.id } });
    expect(r).toBe("sent");
    expect(connectors.calls[0]).toMatchObject({ kind: "send", provider: "gmail", args: { to: "orders@nordball.example" } });
    expect((await prisma.reportDelivery.findUniqueOrThrow({ where: { id: d.id } })).status).toBe("sent");
  });
  it("with no email account connected it fails at once with a plain reason, no retries", async () => {
    const { d } = await setup(); const connectors = fakeConnectors();
    const r = await sendDelivery(prisma, linkedProviders(prisma, connectors, KEY), cfg, { ...job, data: { deliveryId: d.id } });
    expect(r).toBe("failed");
    expect(connectors.calls).toHaveLength(0);
    expect((await prisma.reportDelivery.findUniqueOrThrow({ where: { id: d.id } }))).toMatchObject({ status: "failed", error: expect.stringMatching(/Connect Gmail/) });
  });
  it("ignores an account that needs attention, and never uses another organisation's", async () => {
    const sick = await setup("gmail", "needs_attention"), connectors = fakeConnectors();
    expect(await sendDelivery(prisma, linkedProviders(prisma, connectors, KEY), cfg, { ...job, data: { deliveryId: sick.d.id } })).toBe("failed");
    await resetDb(prisma);
    await setup("gmail");                                  // org A has Gmail
    const b = await setup();                               // org B has none
    expect(await sendDelivery(prisma, linkedProviders(prisma, connectors, KEY), cfg, { ...job, data: { deliveryId: b.d.id } })).toBe("failed");
    expect(connectors.calls).toHaveLength(0);
  });
});
