import { createClient, encryptSecret, parseKey, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, seedReport, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAutomationsForEvent, type EngineDeps } from "../src/automation";
import { fakeConnectors } from "../src/connectors/fake";

let prisma: PrismaClient;
const KEY = parseKey(Buffer.alloc(32, 7).toString("base64"));
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

async function world(over: { tpl?: Partial<{ subject: string; bodyHtml: string; bodyText: string }>; conn?: Record<string, unknown> } = {}) {
  const { org, customer } = await seedOrg(prisma, "Musab Industries");
  const report = await seedReport(prisma, org.id, customer.id);
  const user = await prisma.user.create({ data: { email: `u-${randomUUID().slice(0, 6)}@x.example`, name: "Sara Khan", passwordHash: "x" } as never });
  const id = randomUUID();
  const account = await prisma.connection.create({ data: { id, orgId: org.id, provider: "gmail", label: "Gmail (orders@musab.example)", externalId: "g1", status: "connected", secretEnc: encryptSecret(KEY, { refreshToken: "RT" }, id), meta: { email: "Orders@Musab.example" }, scopes: [], ...over.conn } as never });
  const template = await prisma.emailTemplate.create({ data: { orgId: org.id, name: "Approved", subject: "Update for {{customer_name}}", bodyHtml: "<p>Hello {{customer_name}}, see {{tracking_url}}. {{company_name}}</p>", bodyText: "Hello {{customer_name}}, see {{tracking_url}}. {{company_name}}", ...over.tpl } });
  const connectors = fakeConnectors();
  const deps: EngineDeps = { prisma, connectors, key: KEY, trackingBaseUrl: "https://exora.test/track" };
  const rule = (actions: object[] = [{ type: "send_email", accountId: account.id, templateId: template.id, to: "customer" }], createdBy: string | null = user.id) =>
    prisma.automation.create({ data: { orgId: org.id, name: "Tell the customer", enabled: true, trigger: { event: "report.approved", conditions: [] }, actions, createdBy } as never });
  const ev = (over: object = {}) => ({ orgId: org.id, topic: "report.approved", eventId: `outbox-${randomUUID()}`, aggregateId: report.id, payload: {}, ...over });
  return { org, customer, report, user, account, template, connectors, deps, rule, ev };
}
const messages = () => prisma.emailMessage.findMany({ orderBy: { createdAt: "asc" } });

describe("an email rule in the automation engine", () => {
  it("fills in the saved template from the event and puts it in the email queue, never calling a provider itself", async () => {
    const { report, account, template, connectors, deps, rule, ev, org } = await world();
    const a = await rule();
    expect(await runAutomationsForEvent(deps, ev())).toEqual([{ automationId: a.id, status: "succeeded" }]);
    expect(connectors.calls).toHaveLength(0);                                                   // the email worker sends, not this step
    const [m] = await messages();
    expect(m).toMatchObject({ orgId: org.id, connectionId: account.id, provider: "gmail", fromAddress: "orders@musab.example", toAddresses: ["orders@nordball.example"], status: "queued", source: "automation", templateId: template.id, automationId: a.id,
      subject: "Update for Nordball Sport GmbH", attempts: 0 });
    expect(m!.bodyText).toBe(`Hello Nordball Sport GmbH, see https://exora.test/track/${report.trackingToken}. Musab Industries`);
    expect(m!.bodyHtml).toContain("Nordball Sport GmbH");
    expect(m!.nextAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now());
    const run = await prisma.automationRun.findFirstOrThrow();
    expect((run.steps as { detail: string }[])[0]!.detail).toMatch(/queued for orders@nordball\.example/);
    expect((run.steps as { detail: string }[])[0]!.detail).not.toMatch(/delivered|sent/i);     // queued is not delivered
  });
  it("sends to one fixed address when the rule says so, and escapes what the event carries", async () => {
    const { customer, account, template, deps, rule, ev } = await world({ tpl: { bodyHtml: "<p>{{customer_name}}</p>", bodyText: "{{customer_name}}", subject: "Hi" } });
    await prisma.customer.update({ where: { id: customer.id }, data: { name: "<script>alert(1)</script>" } });
    await rule([{ type: "send_email", accountId: account.id, templateId: template.id, to: "boss@musab.example" }]);
    await runAutomationsForEvent(deps, ev());
    const [m] = await messages();
    expect(m!.toAddresses).toEqual(["boss@musab.example"]);
    expect(m!.bodyHtml).not.toContain("<script>");
    expect(m!.bodyHtml).toContain("&lt;script&gt;");
  });
  it("is idempotent: the same event, even run concurrently or again, queues one email", async () => {
    const { deps, rule, ev } = await world();
    await rule();
    const e = ev();
    await Promise.all([runAutomationsForEvent(deps, e), runAutomationsForEvent(deps, e), runAutomationsForEvent(deps, e)]);
    await runAutomationsForEvent(deps, e);
    expect(await prisma.emailMessage.count()).toBe(1);
    expect(await prisma.automationRun.count()).toBe(1);
  });
  it("a different event is a different email", async () => {
    const { deps, rule, ev } = await world();
    await rule();
    await runAutomationsForEvent(deps, ev()); await runAutomationsForEvent(deps, ev());
    expect(await prisma.emailMessage.count()).toBe(2);
  });
  it("fails the step, in plain words and without queueing anything, when it cannot work", async () => {
    const cases: [string, (w: Awaited<ReturnType<typeof world>>) => Promise<void>, RegExp][] = [
      ["the template was deleted", async (w) => { await prisma.emailTemplate.delete({ where: { id: w.template.id } }); }, /template was deleted/],
      ["the account was removed", async (w) => { await prisma.connection.delete({ where: { id: w.account.id } }); }, /not available any more/],
      ["the account needs reconnecting", async (w) => { await prisma.connection.update({ where: { id: w.account.id }, data: { status: "needs_attention" } }); }, /needs to be reconnected/],
      ["the customer has no email address", async (w) => { await prisma.customer.update({ where: { id: w.customer.id }, data: { email: null } }); }, /no email address/],
    ];
    for (const [, change, message] of cases) {
      await resetDb(prisma);
      const w = await world(); await w.rule(); await change(w);
      const [r] = await runAutomationsForEvent(w.deps, w.ev());
      expect(r!.status).toBe("failed");
      expect((await prisma.automationRun.findFirstOrThrow()).error).toMatch(message);
      expect(await prisma.emailMessage.count()).toBe(0);
    }
  });
  it("refuses a template that needs details the event does not carry", async () => {
    const { deps, rule, ev } = await world({ tpl: { subject: "Invoice {{invoice_number}}", bodyText: "Pay {{invoice_amount}}", bodyHtml: "<p>Pay {{invoice_amount}}</p>" } });
    await rule();
    const [r] = await runAutomationsForEvent(deps, ev());
    expect(r!.status).toBe("failed");
    expect((await prisma.automationRun.findFirstOrThrow()).error).toMatch(/needs details this event does not have \(invoice_number, invoice_amount\)/);
    expect(await prisma.emailMessage.count()).toBe(0);
  });
  it("uses someone's own mailbox only for rules that person made", async () => {
    const w = await world();
    const mine = await prisma.user.create({ data: { email: `o-${randomUUID().slice(0, 6)}@x.example`, name: "Owner", passwordHash: "x" } as never });
    await prisma.connection.update({ where: { id: w.account.id }, data: { ownerUserId: mine.id } });
    await w.rule([{ type: "send_email", accountId: w.account.id, templateId: w.template.id, to: "customer" }], w.user.id);   // made by someone else
    const [r] = await runAutomationsForEvent(w.deps, w.ev());
    expect(r!.status).toBe("failed");
    expect(await prisma.emailMessage.count()).toBe(0);
    await resetDb(prisma);
    const w2 = await world();
    await prisma.connection.update({ where: { id: w2.account.id }, data: { ownerUserId: w2.user.id } });
    await w2.rule();
    expect((await runAutomationsForEvent(w2.deps, w2.ev()))[0]!.status).toBe("succeeded");
  });
  it("names the sender from the mailbox, then the person who made the rule, then the company", async () => {
    const w = await world({ tpl: { subject: "s", bodyText: "From {{sender_name}}", bodyHtml: "<p>From {{sender_name}}</p>" } });
    await w.rule(); await runAutomationsForEvent(w.deps, w.ev());
    expect((await messages())[0]!.bodyText).toBe("From Sara Khan");
    await prisma.connection.update({ where: { id: w.account.id }, data: { senderName: "Musab Orders" } });
    await runAutomationsForEvent(w.deps, w.ev());
    expect((await messages())[1]!.bodyText).toBe("From Musab Orders");
  });
  it("keeps one company's rule away from another company's template and mailbox", async () => {
    const a = await world(), b = await world();
    await a.rule([{ type: "send_email", accountId: b.account.id, templateId: b.template.id, to: "customer" }]);   // points at the other company's things
    const [r] = await runAutomationsForEvent(a.deps, a.ev());
    expect(r!.status).toBe("failed");
    expect(await prisma.emailMessage.count()).toBe(0);
  });
});
