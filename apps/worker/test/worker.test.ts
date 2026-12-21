import { createClient, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, seedReport, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeProviders } from "../src/providers/fake";
import { MemoryQueue } from "../src/queue/memory";
import { relayOutbox } from "../src/relay";
import { registerHandlers } from "../src/worker";

let prisma: PrismaClient;
const cfg = { trackingBaseUrl: "https://exora.test/track" };
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

/** What the API writes when it approves a report: a delivery and its outbox row. */
async function queued(over: { channel?: "email" | "whatsapp" | "sms"; recipient?: string; phone?: string | null; email?: string | null } = {}) {
  const { org, customer } = await seedOrg(prisma);
  await prisma.customer.update({ where: { id: customer.id }, data: { phoneE164: over.phone === undefined ? customer.phoneE164 : over.phone, email: over.email === undefined ? customer.email : over.email } });
  const report = await seedReport(prisma, org.id, customer.id);
  await prisma.report.update({ where: { id: report.id }, data: { status: "approved" } });
  const channel = over.channel ?? "email";
  const d = await prisma.reportDelivery.create({ data: { id: randomUUID(), orgId: org.id, reportId: report.id, customerId: customer.id, channel, recipient: over.recipient ?? (channel === "email" ? "orders@nordball.example" : "+4940555010"), text: "Hello. Track: https://exora.test/track/x" } });
  await prisma.outbox.create({ data: { orgId: org.id, topic: "delivery.queued", aggregateId: d.id, payload: { deliveryId: d.id } } });
  return { org, customer, report, d };
}
function rig() {
  const queue = new MemoryQueue();
  const providers = fakeProviders(async (_m, providerId) => { await queue.add({ queue: "notify", name: "delivery-receipt", data: { providerMessageId: providerId }, jobId: `receipt-${providerId}` }); });
  registerHandlers(prisma, queue, providers, cfg);
  return { queue, providers };
}
/** What the worker loop does: relay, run jobs, and go again while new outbox rows keep appearing. */
async function settle(queue: MemoryQueue) { do { await relayOutbox(prisma, queue); await queue.drain(); } while (await prisma.outbox.count({ where: { publishedAt: null } })); }
const state = (id: string) => prisma.reportDelivery.findUniqueOrThrow({ where: { id } });

describe("outbox relay", () => {
  it("publishes every row exactly once even with several relays at the same time", async () => {
    const { org } = await seedOrg(prisma);
    await prisma.outbox.createMany({ data: Array.from({ length: 40 }, (_, i) => ({ orgId: org.id, topic: "report.approved", aggregateId: `a${i}`, payload: {} })) });
    const queue = new MemoryQueue(); const seen: string[] = [];
    queue.process("events", async (j) => { seen.push(String(j.data.aggregateId)); });
    await Promise.all([1, 2, 3, 4].map(() => relayOutbox(prisma, queue, 7)));
    while (await relayOutbox(prisma, queue, 7)) { /* until empty */ }
    await queue.drain();
    expect(seen).toHaveLength(40);
    expect(new Set(seen).size).toBe(40);
    expect(await prisma.outbox.count({ where: { publishedAt: null } })).toBe(0);
  });
  it("does nothing when there is nothing to publish", async () => { expect(await relayOutbox(prisma, new MemoryQueue())).toBe(0); });
});

describe("sending a delivery", () => {
  it("goes outbox, queue, provider, receipt and ends delivered", async () => {
    const { d } = await queued();
    const { queue, providers } = rig();
    await settle(queue);
    expect(await state(d.id)).toMatchObject({ status: "delivered", attempts: 1, error: null });
    expect((await state(d.id)).providerMessageId).toMatch(/^fake-/);
    expect(providers.fakes.email.sent).toHaveLength(1);
    expect(providers.fakes.email.sent[0]).toMatchObject({ to: "orders@nordball.example", idempotencyKey: d.id });
  });
  it("sends once however many times the job runs", async () => {
    const { d } = await queued();
    const { queue, providers } = rig();
    for (let i = 0; i < 3; i++) await queue.add({ queue: "notify", name: "send-delivery", data: { deliveryId: d.id }, jobId: `manual-${i}` });
    await queue.drain();
    expect(providers.fakes.email.sent).toHaveLength(1);
    expect((await state(d.id)).status).toBe("delivered");
  });
  it("retries a provider outage and still sends once", async () => {
    const { d } = await queued();
    const { queue, providers } = rig();
    providers.fakes.email.failNext = 2;
    await settle(queue);
    expect(await state(d.id)).toMatchObject({ status: "delivered", attempts: 3 });
    expect(providers.fakes.email.sent).toHaveLength(1);
    expect(queue.dead).toHaveLength(0);
  });
  it("after the last attempt the delivery is recorded as failed, and the job ends cleanly", async () => {
    const { d } = await queued({ channel: "email" });
    const { queue, providers } = rig();
    providers.fakes.email.failNext = 99;
    await settle(queue);
    expect(await state(d.id)).toMatchObject({ status: "failed", attempts: 5, error: "Provider is unavailable" });
    // The failure lives in the delivery (visible, retryable). The dead-letter queue is for errors nobody expected.
    expect(queue.dead).toHaveLength(0);
    expect(providers.fakes.email.sent).toHaveLength(0);
  });
  it("a WhatsApp with no number fails and falls back to email once", async () => {
    const { d, report } = await queued({ channel: "whatsapp", recipient: "" });
    const { queue, providers } = rig();
    await settle(queue);
    expect(await state(d.id)).toMatchObject({ status: "failed", error: "No phone number on file" });
    const mail = await prisma.reportDelivery.findUniqueOrThrow({ where: { reportId_channel: { reportId: report.id, channel: "email" } } });
    expect(mail).toMatchObject({ status: "delivered", fallbackFor: "whatsapp" });
    expect(mail.text).toContain(`https://exora.test/track/${report.trackingToken}`);
    expect(providers.fakes.whatsapp.sent).toHaveLength(0);
    expect(providers.fakes.email.sent).toHaveLength(1);
    // Failing again (a retry) must not create a second email.
    await prisma.reportDelivery.update({ where: { id: d.id }, data: { status: "queued" } });
    await queue.add({ queue: "notify", name: "send-delivery", data: { deliveryId: d.id }, jobId: "again" }); await queue.drain();
    expect(await prisma.reportDelivery.count({ where: { reportId: report.id, channel: "email" } })).toBe(1);
  });
  it("does not fall back when the customer has no email either", async () => {
    const { d, report } = await queued({ channel: "sms", recipient: "", email: null });
    const { queue } = rig();
    await settle(queue);
    expect((await state(d.id)).status).toBe("failed");
    expect(await prisma.reportDelivery.count({ where: { reportId: report.id } })).toBe(1);
  });
  it("ignores a delivery that is already sent", async () => {
    const { d } = await queued();
    await prisma.reportDelivery.update({ where: { id: d.id }, data: { status: "delivered" } });
    const { queue, providers } = rig();
    await settle(queue);
    expect(providers.fakes.email.sent).toHaveLength(0);
  });
});
