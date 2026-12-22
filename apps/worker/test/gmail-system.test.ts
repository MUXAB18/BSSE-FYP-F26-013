import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, encryptSecret, parseKey, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, seedReport, TEST_DATABASE_URL } from "@exora/db/testing";
import { runAutomationsForEvent, type EngineDeps } from "../src/automation";
import { sendTestEmail } from "../src/connection-jobs";
import { fakeConnectors } from "../src/connectors/fake";
import { AuthError, type Connectors } from "../src/connectors/types";
import { linkedProviders } from "../src/providers/linked";

let prisma: PrismaClient;
const KEY_B64 = Buffer.alloc(32, 7).toString("base64"), KEY = parseKey(KEY_B64);
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

async function mailbox(orgId: string, provider: "gmail" | "email_smtp" | "telegram_bot" = "gmail", status: "connected" | "needs_attention" | "disconnected" = "connected") {
  const id = randomUUID();
  return prisma.connection.create({ data: { id, orgId, provider, label: `${provider} test`, externalId: id, status, secretEnc: status === "disconnected" ? null : encryptSecret(KEY, { email: "orders@musab.example", botToken: "1:x" }, id), meta: {} } });
}
const rule = (orgId: string, connectionId: string, over: object = {}) => prisma.automation.create({ data: { orgId, name: "Mail the buyer", enabled: true, trigger: { event: "report.approved", conditions: [] },
  actions: [{ type: "send_message", connectionId, to: "{{customer.email}}", text: "Your report is ready.\n\n{{trackingUrl}}", ...over }] } });
async function world(connectors: Connectors = fakeConnectors()) {
  const { org, customer } = await seedOrg(prisma);
  const report = await seedReport(prisma, org.id, customer.id);
  const deps: EngineDeps = { prisma, connectors, key: KEY, trackingBaseUrl: "https://exora.test/track" };
  const ev = () => ({ orgId: org.id, topic: "report.approved", eventId: `outbox-${randomUUID()}`, aggregateId: report.id, payload: {} });
  return { org, customer, report, deps, ev, fake: connectors as ReturnType<typeof fakeConnectors> };
}

describe("automatic emails through the connected Gmail", () => {
  it("sends as the company, with the rule's subject and reply-to filled in from the report", async () => {
    const w = await world(); const g = await mailbox(w.org.id);
    await rule(w.org.id, g.id, { subject: "Report for {{customer.name}}", replyTo: "sales@musab.example" });
    await prisma.customer.update({ where: { id: w.customer.id }, data: { email: "buyer@nordball.example" } });
    await runAutomationsForEvent(w.deps, w.ev());
    expect(w.fake.calls).toHaveLength(1);
    expect(w.fake.calls[0]!.args).toMatchObject({ to: "buyer@nordball.example", email: { fromName: w.org.name, subject: `Report for ${w.customer.name}`, replyTo: "sales@musab.example" } });
  });

  it("never sends an email whose subject has a blank in it", async () => {
    const w = await world(); const g = await mailbox(w.org.id);
    await rule(w.org.id, g.id, { subject: "Hello {{customer.email}} and {{customer.phone}}" });
    await prisma.customer.update({ where: { id: w.customer.id }, data: { email: "buyer@nordball.example", phoneE164: null } });
    await runAutomationsForEvent(w.deps, w.ev());
    expect(w.fake.calls).toHaveLength(0);
    expect((await prisma.automationRun.findFirstOrThrow()).error).toMatch(/customer\.phone.*nothing was sent/);
  });

  it("does not add email options for providers that are not email", async () => {
    const w = await world(); const t = await mailbox(w.org.id, "telegram_bot");
    await rule(w.org.id, t.id, { to: "-100" });
    await runAutomationsForEvent(w.deps, w.ev());
    expect(w.fake.calls[0]!.args).not.toHaveProperty("email");
  });

  it("marks the mailbox 'needs attention' when Google stops accepting the sign-in, and stops trying until it is reconnected", async () => {
    const real = fakeConnectors(); let attempts = 0;
    const revoked: Connectors = { ...real, send: async () => { attempts++; throw new AuthError("Gmail no longer accepts this sign-in. Reconnect Gmail on the Connections page."); } };
    const w = await world(revoked); const g = await mailbox(w.org.id);
    await rule(w.org.id, g.id);
    await prisma.customer.update({ where: { id: w.customer.id }, data: { email: "buyer@nordball.example" } });
    await runAutomationsForEvent(w.deps, w.ev());
    const row = await prisma.connection.findUniqueOrThrow({ where: { id: g.id } });
    expect(row).toMatchObject({ status: "needs_attention" }); expect(row.lastError).toMatch(/Reconnect Gmail/);
    expect((await prisma.automationRun.findFirstOrThrow()).status).toBe("failed");
    await runAutomationsForEvent(w.deps, w.ev());                                        // the next report
    expect(attempts).toBe(1);                                                              // Google was not asked again
    expect((await prisma.automationRun.findMany({ orderBy: { startedAt: "desc" } }))[0]!.error).toMatch(/needs attention/);
  });
});

describe("approved-report emails", () => {
  it("leave through the company's Gmail with the company name as sender", async () => {
    const w = await world(); const g = await mailbox(w.org.id);
    await linkedProviders(prisma, w.fake, KEY).email.send({ channel: "email", to: "buyer@nordball.example", text: "Your report\n\nhttps://exora.test/track/x", idempotencyKey: "d1:email", orgId: w.org.id });
    expect(w.fake.calls[0]).toMatchObject({ provider: "gmail", connectionId: g.id, args: { to: "buyer@nordball.example", email: { fromName: w.org.name } } });
  });
  it("flag the mailbox when Google refuses it, and say how to fix it when none is connected", async () => {
    const real = fakeConnectors();
    const w = await world({ ...real, send: async () => { throw new AuthError("Gmail permission is missing. Reconnect Gmail and allow sending email."); } });
    await expect(linkedProviders(prisma, w.fake, KEY).email.send({ channel: "email", to: "b@x.example", text: "Hi\n\nx", idempotencyKey: "k", orgId: w.org.id })).rejects.toThrow(/Connect Gmail on the Connections page/);
    const g = await mailbox(w.org.id);
    await expect(linkedProviders(prisma, w.fake, KEY).email.send({ channel: "email", to: "b@x.example", text: "Hi\n\nx", idempotencyKey: "k", orgId: w.org.id })).rejects.toBeInstanceOf(AuthError);
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: g.id } })).status).toBe("needs_attention");
  });
});

describe("the test email", () => {
  it("sends one real message through the mailbox and records only whether it worked", async () => {
    const w = await world(); const g = await mailbox(w.org.id);
    expect(await sendTestEmail(prisma, w.fake, KEY, w.org.id, g.id, "me@musab.example", 1_800_000_000_000)).toBe("sent");
    expect(w.fake.calls[0]).toMatchObject({ provider: "gmail", args: { to: "me@musab.example", email: { subject: "Exora test email", fromName: w.org.name } } });
    const meta = (await prisma.connection.findUniqueOrThrow({ where: { id: g.id } })).meta as { lastTest: { ok: boolean; at: string } };
    expect(meta.lastTest).toEqual({ ok: true, at: new Date(1_800_000_000_000).toISOString() });
    expect(JSON.stringify(meta)).not.toContain("me@musab.example");
  });
  it("is safe to run twice for the same request: the mail goes out once", async () => {
    const w = await world(); const g = await mailbox(w.org.id);
    await sendTestEmail(prisma, w.fake, KEY, w.org.id, g.id, "me@musab.example", 5); await sendTestEmail(prisma, w.fake, KEY, w.org.id, g.id, "me@musab.example", 5);
    expect(w.fake.calls).toHaveLength(1);
  });
  it("records the failure and flags the mailbox when Google refuses it", async () => {
    const real = fakeConnectors();
    const w = await world({ ...real, send: async () => { throw new AuthError("Gmail no longer accepts this sign-in. Reconnect Gmail on the Connections page."); } });
    const g = await mailbox(w.org.id);
    expect(await sendTestEmail(prisma, w.fake, KEY, w.org.id, g.id, "me@musab.example", 7)).toBe("failed");
    const row = await prisma.connection.findUniqueOrThrow({ where: { id: g.id } });
    expect(row.status).toBe("needs_attention");
    expect((row.meta as { lastTest: { ok: boolean; error: string } }).lastTest).toMatchObject({ ok: false, error: expect.stringMatching(/Reconnect Gmail/) });
  });
  it("does nothing for accounts that are not connected mailboxes", async () => {
    const w = await world();
    for (const c of [await mailbox(w.org.id, "telegram_bot"), await mailbox(w.org.id, "gmail", "needs_attention"), await mailbox(w.org.id, "gmail", "disconnected")])
      expect(await sendTestEmail(prisma, w.fake, KEY, w.org.id, c.id, "me@musab.example", 9)).toBe("gone");
    expect(w.fake.calls).toHaveLength(0);
  });
  it("cannot reach another company's mailbox", async () => {
    const w = await world(); const other = (await seedOrg(prisma, "Rival")).org.id; const g = await mailbox(other);
    expect(await sendTestEmail(prisma, w.fake, KEY, w.org.id, g.id, "me@musab.example", 3)).toBe("gone");
    expect(w.fake.calls).toHaveLength(0);
  });
});
