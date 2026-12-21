import { createClient, encryptSecret, parseKey, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, seedReport, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAutomationsForEvent, type EngineDeps } from "../src/automation";
import { checkConnection, exchangeConnection } from "../src/connection-jobs";
import { fakeConnectors } from "../src/connectors/fake";
import { fakeProviders } from "../src/providers/fake";
import { MemoryQueue } from "../src/queue/memory";
import { relayOutbox } from "../src/relay";
import { registerHandlers } from "../src/worker";

let prisma: PrismaClient;
const KEY_B64 = Buffer.alloc(32, 7).toString("base64"), KEY = parseKey(KEY_B64);
const cfg = { trackingBaseUrl: "https://exora.test/track", encryptionKey: KEY_B64 };
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

async function conn(orgId: string, provider: "telegram_bot" | "webhook" | "google_sheets" | "facebook_page", secret: Record<string, string>, status: "connected" | "needs_attention" | "disconnected" = "connected") {
  const id = randomUUID();
  return prisma.connection.create({ data: { id, orgId, provider, label: `${provider} test`, externalId: id, status, secretEnc: encryptSecret(KEY, secret, id), meta: {} } });
}
const auto = (orgId: string, over: { trigger?: object; actions: object[]; enabled?: boolean }) =>
  prisma.automation.create({ data: { orgId, name: "t", enabled: over.enabled ?? true, trigger: over.trigger ?? { event: "report.approved", conditions: [] }, actions: over.actions } });
const send = (connectionId: string, text = "Hi {{customer.name}}: {{trackingUrl}}", to = "{{customer.phone}}") => ({ type: "send_message", connectionId, to, text });
async function world() {
  const { org, customer } = await seedOrg(prisma);
  const report = await seedReport(prisma, org.id, customer.id);
  const connectors = fakeConnectors();
  const deps: EngineDeps = { prisma, connectors, key: KEY, trackingBaseUrl: cfg.trackingBaseUrl };
  const ev = (over: object = {}) => ({ orgId: org.id, topic: "report.approved", eventId: `outbox-${randomUUID()}`, aggregateId: report.id, payload: {}, ...over });
  return { org, customer, report, connectors, deps, ev };
}

describe("automation engine", () => {
  it("renders from allow-listed facts, sends, and records the run", async () => {
    const { org, report, connectors, deps, ev } = await world();
    const c = await conn(org.id, "telegram_bot", { botToken: "1:x" });
    const a = await auto(org.id, { actions: [send(c.id)] });
    const out = await runAutomationsForEvent(deps, ev());
    expect(out).toEqual([{ automationId: a.id, status: "succeeded" }]);
    expect(connectors.calls).toHaveLength(1);
    expect(connectors.calls[0]!.args).toEqual({ to: "+4940555010", text: `Hi Nordball Sport GmbH: https://exora.test/track/${report.trackingToken}` });
    const run = await prisma.automationRun.findFirstOrThrow();
    expect(run).toMatchObject({ status: "succeeded", error: null });
    expect((run.steps as { status: string }[])[0]!.status).toBe("done");
  });
  it("is idempotent: the same event never runs a rule twice, even concurrently", async () => {
    const { org, connectors, deps, ev } = await world();
    const c = await conn(org.id, "telegram_bot", { botToken: "1:x" });
    await auto(org.id, { actions: [send(c.id)] });
    const e = ev();
    await Promise.all([runAutomationsForEvent(deps, e), runAutomationsForEvent(deps, e), runAutomationsForEvent(deps, e)]);
    await runAutomationsForEvent(deps, e);
    expect(connectors.calls).toHaveLength(1);
    expect(await prisma.automationRun.count()).toBe(1);
  });
  it("skips rules whose conditions do not hold, and rules that are off", async () => {
    const { org, connectors, deps, ev } = await world();
    const c = await conn(org.id, "telegram_bot", { botToken: "1:x" });
    await auto(org.id, { trigger: { event: "report.approved", conditions: [{ field: "report.kind", op: "eq", value: "delay" }] }, actions: [send(c.id)] });
    await auto(org.id, { enabled: false, actions: [send(c.id)] });
    await auto(org.id, { trigger: { event: "delivery.failed", conditions: [] }, actions: [send(c.id)] });
    await runAutomationsForEvent(deps, ev());
    expect(connectors.calls).toHaveLength(0);
    expect(await prisma.automationRun.count()).toBe(0);
  });
  it("runs steps in order across providers, and stops at the first permanent failure", async () => {
    const { org, connectors, deps, ev } = await world();
    const ok = await conn(org.id, "telegram_bot", { botToken: "1:x" }), hook = await conn(org.id, "webhook", { url: "https://n8n.test/h" }), bad = await conn(org.id, "telegram_bot", { botToken: "reject" });
    await auto(org.id, { actions: [send(ok.id), { type: "call_webhook", connectionId: hook.id }, send(bad.id), send(ok.id, "never sent")] });
    await runAutomationsForEvent(deps, ev());
    expect(connectors.calls.map((c) => c.kind)).toEqual(["send", "callWebhook"]);
    const run = await prisma.automationRun.findFirstOrThrow();
    expect(run).toMatchObject({ status: "failed" });
    expect(run.error).toMatch(/Step 3: The provider rejected/);
    expect((run.steps as { status: string }[]).map((s) => s.status)).toEqual(["done", "done", "failed"]);
  });
  it("never sends a message with a blank in it", async () => {
    const { org, customer, connectors, deps, ev } = await world();
    await prisma.customer.update({ where: { id: customer.id }, data: { phoneE164: null } });
    const c = await conn(org.id, "telegram_bot", { botToken: "1:x" });
    await auto(org.id, { actions: [send(c.id)] });
    await runAutomationsForEvent(deps, ev());
    expect(connectors.calls).toHaveLength(0);
    expect((await prisma.automationRun.findFirstOrThrow()).error).toMatch(/customer\.phone.*nothing was sent/);
  });
  it("retries a temporary failure and resumes after the steps that already worked", async () => {
    const { org, connectors, deps, ev } = await world();
    const ok = await conn(org.id, "telegram_bot", { botToken: "1:x" }), flaky = await conn(org.id, "telegram_bot", { botToken: "flaky" });
    await auto(org.id, { actions: [send(ok.id), send(flaky.id)] });
    const e = ev();
    await expect(runAutomationsForEvent(deps, e, false)).rejects.toThrow(/Temporary/);
    expect((await prisma.automationRun.findFirstOrThrow()).status).toBe("running");
    expect(connectors.calls).toHaveLength(1);
    await runAutomationsForEvent(deps, e, false);
    expect(connectors.calls).toHaveLength(2);                   // step 1 was not repeated
    expect((await prisma.automationRun.findFirstOrThrow()).status).toBe("succeeded");
  });
  it("gives up on the final attempt and says so", async () => {
    const { org, deps, ev } = await world();
    const flaky = await conn(org.id, "telegram_bot", { botToken: "flaky" });
    await auto(org.id, { actions: [send(flaky.id)] });
    await runAutomationsForEvent(deps, ev(), true);
    expect((await prisma.automationRun.findFirstOrThrow())).toMatchObject({ status: "failed" });
  });
  it("refuses a disconnected or unhealthy connection with a clear message", async () => {
    const { org, connectors, deps, ev } = await world();
    const off = await conn(org.id, "telegram_bot", { botToken: "1:x" }, "disconnected"), sick = await conn(org.id, "webhook", { url: "https://x.test" }, "needs_attention");
    await auto(org.id, { actions: [send(off.id)] });
    await auto(org.id, { actions: [{ type: "call_webhook", connectionId: sick.id }] });
    await runAutomationsForEvent(deps, ev());
    expect(connectors.calls).toHaveLength(0);
    const errs = (await prisma.automationRun.findMany()).map((r) => r.error ?? "");
    expect(errs.some((e) => /disconnected/.test(e))).toBe(true);
    expect(errs.some((e) => /needs attention/.test(e))).toBe(true);
  });
  it("one organisation's event never triggers or reads another's", async () => {
    const a = await world();
    const { org: orgB } = await seedOrg(prisma, "Other Co");
    const cB = await conn(orgB.id, "telegram_bot", { botToken: "1:x" });
    await auto(orgB.id, { actions: [send(cB.id)] });
    await runAutomationsForEvent(a.deps, a.ev());
    expect(a.connectors.calls).toHaveLength(0);
    // a rule in A that points at B's connection cannot use it
    await auto(a.org.id, { actions: [send(cB.id)] });
    await runAutomationsForEvent(a.deps, a.ev());
    expect(a.connectors.calls).toHaveLength(0);
    expect((await prisma.automationRun.findMany({ where: { orgId: a.org.id } }))[0]!.error).toMatch(/deleted/);
  });
  it("an inbound webhook triggers only its own automation, with the data it carried", async () => {
    const { org, connectors, deps } = await world();
    const c = await conn(org.id, "telegram_bot", { botToken: "1:x" });
    const mine = await auto(org.id, { trigger: { event: "webhook.received", conditions: [{ field: "data.kind", op: "eq", value: "order" }] }, actions: [send(c.id, "New: {{data.note}}", "-100")] });
    await auto(org.id, { trigger: { event: "webhook.received", conditions: [] }, actions: [send(c.id, "other", "-100")] });
    await runAutomationsForEvent(deps, { orgId: org.id, topic: "webhook.received", eventId: "outbox-1", aggregateId: mine.id, payload: { automationId: mine.id, data: { kind: "order", note: "500 balls" } } });
    expect(connectors.calls.map((c) => c.args.text)).toEqual(["New: 500 balls"]);
  });
});

describe("connection jobs", () => {
  it("a good credential becomes connected, a rejected one needs attention with the reason", async () => {
    const { org } = await world();
    const connectors = fakeConnectors();
    const good = await conn(org.id, "telegram_bot", { botToken: "1:x" }, "needs_attention"), bad = await conn(org.id, "telegram_bot", { botToken: "reject" }, "needs_attention");
    expect(await checkConnection(prisma, connectors, KEY, org.id, good.id)).toBe("connected");
    expect(await checkConnection(prisma, connectors, KEY, org.id, bad.id)).toBe("needs_attention");
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: good.id } })).toMatchObject({ status: "connected", lastError: null });
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: bad.id } })).lastError).toMatch(/rejected/);
  });
  it("the sign-in code is swapped for encrypted tokens, and reconnecting updates instead of duplicating", async () => {
    const { org } = await world();
    const connectors = fakeConnectors();
    const make = async (code: string) => { const id = randomUUID(); await prisma.connection.create({ data: { id, orgId: org.id, provider: "facebook_page", label: "Facebook Page", externalId: `pending-${id}`, status: "needs_attention", secretEnc: encryptSecret(KEY, { code }, id), meta: {} } }); return id; };
    const first = await make("abc");
    expect(await exchangeConnection(prisma, connectors, KEY, org.id, first)).toBe("connected");
    const row = await prisma.connection.findUniqueOrThrow({ where: { id: first } });
    expect(row).toMatchObject({ status: "connected", externalId: "fake-facebook_page-1" });
    expect(row.secretEnc).not.toContain("fake-token");
    const again = await make("def");
    expect(await exchangeConnection(prisma, connectors, KEY, org.id, again)).toBe("connected");
    expect(await prisma.connection.count({ where: { orgId: org.id } })).toBe(1);
    const bad = await make("reject");
    expect(await exchangeConnection(prisma, connectors, KEY, org.id, bad)).toBe("failed");
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: bad } })).toMatchObject({ secretEnc: null });
  });
});

describe("end to end through the outbox", () => {
  it("approving a report reaches the automation, and delivery events trigger their own rules", async () => {
    const { org, customer, report, connectors } = await world();
    const c = await conn(org.id, "telegram_bot", { botToken: "1:x" });
    await auto(org.id, { actions: [send(c.id, "Approved for {{customer.name}}", "-1")] });
    await auto(org.id, { trigger: { event: "delivery.delivered", conditions: [] }, actions: [send(c.id, "Delivered to {{customer.name}} by {{delivery.channel}}", "-1")] });
    const d = await prisma.reportDelivery.create({ data: { id: randomUUID(), orgId: org.id, reportId: report.id, customerId: customer.id, channel: "email", recipient: "orders@nordball.example", text: "Hello. Track: https://exora.test/track/x" } });
    await prisma.outbox.createMany({ data: [{ orgId: org.id, topic: "report.approved", aggregateId: report.id, payload: { reportId: report.id } }, { orgId: org.id, topic: "delivery.queued", aggregateId: d.id, payload: { deliveryId: d.id } }] });
    const queue = new MemoryQueue();
    const providers = fakeProviders(async (_m, pid) => { await queue.add({ queue: "notify", name: "delivery-receipt", data: { providerMessageId: pid }, jobId: `receipt-${pid}` }); });
    registerHandlers(prisma, queue, providers, cfg, connectors);
    do { await relayOutbox(prisma, queue); await queue.drain(); } while (await prisma.outbox.count({ where: { publishedAt: null } }));
    expect(connectors.calls.map((x) => x.args.text).sort()).toEqual(["Approved for Nordball Sport GmbH", "Delivered to Nordball Sport GmbH by email"]);
    expect(await prisma.automationRun.count({ where: { status: "succeeded" } })).toBe(2);
  });
});
