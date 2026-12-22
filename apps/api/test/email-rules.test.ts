import { encryptSecret, type PrismaClient } from "@exora/db";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const KEY = Buffer.alloc(32, 7);
const as = (w: Who) => ({ token: w.token, org: w.orgId });

async function box(orgId: string, ownerUserId: string | null, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  return prisma.connection.create({ data: { id, orgId, provider: "gmail", label: "Gmail", externalId: `${id}@gmail.example`, status: "connected", ownerUserId, secretEnc: encryptSecret(KEY, { refreshToken: "RT" }, id), meta: { email: `s-${id.slice(0, 4)}@musab.example` }, scopes: [], ...over } as never });
}
const template = async (w: Who, over: object = {}) => (await A.call("POST", "/v1/email/templates", { ...as(w), body: { name: `T-${randomUUID().slice(0, 4)}`, subject: "Update for {{customer_name}}", bodyHtml: "<p>Hello {{customer_name}}, track it: {{tracking_url}}</p>", bodyText: "Hello {{customer_name}}, track it: {{tracking_url}}", ...over } })).json();
const rule = (w: Who, body: object) => A.call("POST", "/v1/email/rules", { ...as(w), body: { name: "Tell the customer", event: "report.approved", to: "customer", ...body } });
async function owner() { return A.signup("Musab", "musab@example.test", "Musab Industries"); }

describe("what a rule can start from", () => {
  it("lists every event, and says which ones are not available yet and which carry the customer's address", async () => {
    const o = await owner(), r = await A.call("GET", "/v1/email/rules/events", as(o));
    expect(r.statusCode).toBe(200);
    const ev = r.json() as { topic: string; available: boolean; toCustomer: boolean; variables: string[] }[];
    expect(ev.find((e) => e.topic === "report.approved")).toMatchObject({ available: true, toCustomer: true });
    expect(ev.find((e) => e.topic === "report.approved")!.variables).toEqual(expect.arrayContaining(["customer_name", "tracking_url", "company_name"]));
    expect(ev.find((e) => e.topic === "order.status_changed")).toMatchObject({ available: false });
    expect(ev.find((e) => e.topic === "webhook.received")!.available).toBe(false);          // not something to hang a customer email on
    expect(ev.find((e) => e.topic === "delivery.failed")!.toCustomer).toBe(false);          // it knows the customer's name, not their email address
  });
});

describe("making a rule", () => {
  it("saves a rule, as one automation with one email step, and shows it in plain words", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    const r = await rule(o, { templateId: t.id, accountId: acct.id });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ name: "Tell the customer", enabled: true, event: "report.approved", eventLabel: expect.any(String), templateId: t.id, templateName: t.name, accountId: acct.id, to: "customer", issue: null, lastRun: null });
    const row = await prisma.automation.findFirstOrThrow();
    expect(row).toMatchObject({ orgId: o.orgId, createdBy: o.userId, trigger: { event: "report.approved", conditions: [] }, actions: [{ type: "send_email", accountId: acct.id, templateId: t.id, to: "customer" }] });
    expect(JSON.stringify(r.json())).not.toMatch(/send_email|connectionId|trigger|actions/);          // no workflow words leak to the screen
    expect(await prisma.auditLog.count({ where: { action: "email.rule_created" } })).toBe(1);
  });
  it("is for people who hold email.rules, and the supervisor and worker do not", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"), s = await A.addMember(o, "supervisor", "Sana");
    const acct = await box(o.orgId, null), t = await template(o);
    expect((await rule(s, { templateId: t.id, accountId: acct.id })).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/email/rules", as(s))).statusCode).toBe(403);
    expect((await rule(m, { templateId: t.id, accountId: acct.id })).statusCode).toBe(201);
    expect((await A.call("POST", "/v1/email/rules", { body: {} })).statusCode).toBe(401);
  });
  it("refuses, in plain words, an event that is not available yet", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    const r = await rule(o, { templateId: t.id, accountId: acct.id, event: "order.status_changed" });
    expect(r.statusCode).toBe(400);
    expect(await prisma.automation.count()).toBe(0);
  });
  it("refuses a template that uses details the event cannot fill in, and says which", async () => {
    const o = await owner(), acct = await box(o.orgId, null);
    const t = await template(o, { name: "Invoice", subject: "Invoice {{invoice_number}}", bodyText: "Pay {{invoice_amount}}", bodyHtml: "<p>Pay {{invoice_amount}}</p>" });
    const r = await rule(o, { templateId: t.id, accountId: acct.id });
    expect(r.statusCode).toBe(400);
    expect(r.json().detail ?? r.json().title).toMatch(/cannot fill in/);
    expect(await prisma.automation.count()).toBe(0);
  });
  it("refuses 'the customer' for an event that does not carry the customer's address, but allows a fixed address", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o, { subject: "Hi", bodyText: "Hello", bodyHtml: "<p>Hello</p>" });
    const no = await rule(o, { templateId: t.id, accountId: acct.id, event: "delivery.delivered", to: "customer" });
    expect(no.statusCode).toBe(400);
    expect(no.json().detail ?? no.json().title).toMatch(/does not know the customer's email address/);
    expect(await prisma.automation.count()).toBe(0);
    const yes = await rule(o, { templateId: t.id, accountId: acct.id, event: "delivery.delivered", to: "me@musab.example" });
    expect(yes.statusCode).toBe(201);
  });
  it("refuses a missing template, a missing account, another company's, a broken one and someone else's personal one", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"), other = await A.signup("Other", "other@example.test", "Other Co");
    const shared = await box(o.orgId, null), t = await template(o), mine = await box(m.orgId, m.userId), theirs = await box(other.orgId, null), theirT = await template(other);
    expect((await rule(o, { templateId: randomUUID(), accountId: shared.id })).statusCode).toBe(404);
    expect((await rule(o, { templateId: t.id, accountId: randomUUID() })).statusCode).toBe(404);
    expect((await rule(o, { templateId: t.id, accountId: theirs.id })).statusCode).toBe(404);
    expect((await rule(o, { templateId: theirT.id, accountId: shared.id })).statusCode).toBe(404);
    expect((await rule(o, { templateId: t.id, accountId: mine.id })).statusCode).toBe(404);          // Usman's own mailbox, not the owner's to use
    await prisma.connection.update({ where: { id: shared.id }, data: { status: "needs_attention", lastError: "invalid_grant" } });
    const broken = await rule(o, { templateId: t.id, accountId: shared.id });
    expect(broken.statusCode).toBe(409);
    expect(JSON.stringify(broken.json())).not.toMatch(/invalid_grant/);
    expect(await prisma.automation.count()).toBe(0);
  });
  it("rejects bad input with the schema, including unknown fields", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    expect((await rule(o, { templateId: t.id, accountId: acct.id, name: "" })).statusCode).toBe(400);
    expect((await rule(o, { templateId: t.id, accountId: acct.id, to: "not an address" })).statusCode).toBe(400);
    expect((await rule(o, { templateId: t.id, accountId: acct.id, actions: [{ type: "call_webhook" }] })).statusCode).toBe(400);
  });
});

describe("seeing and changing rules", () => {
  it("shows you your own rules, and the owner sees everyone's; other automations are not listed", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"), m2 = await A.addMember(o, "manager", "Zara");
    const shared = await box(o.orgId, null), t = await template(o);
    await rule(o, { templateId: t.id, accountId: shared.id, name: "Owner's" }); await rule(m, { templateId: t.id, accountId: shared.id, name: "Usman's" });
    const conn = await prisma.connection.create({ data: { orgId: o.orgId, provider: "telegram_bot", label: "tg", externalId: "x", status: "connected", scopes: [], meta: {} } as never });
    await prisma.automation.create({ data: { orgId: o.orgId, name: "A classic one", enabled: true, trigger: { event: "report.approved", conditions: [] }, actions: [{ type: "send_message", connectionId: conn.id, to: "x", text: "y" }] } as never });
    expect(((await A.call("GET", "/v1/email/rules", as(m))).json() as { name: string }[]).map((r) => r.name)).toEqual(["Usman's"]);
    expect(((await A.call("GET", "/v1/email/rules", as(m2))).json() as unknown[])).toEqual([]);
    expect(((await A.call("GET", "/v1/email/rules", as(o))).json() as { name: string }[]).map((r) => r.name)).toEqual(["Owner's", "Usman's"]);
    const id = (await prisma.automation.findFirstOrThrow({ where: { name: "Owner's" } })).id;
    expect((await A.call("PATCH", `/v1/email/rules/${id}`, { ...as(m), body: { enabled: false } })).statusCode).toBe(404);   // not yours
    const classic = (await prisma.automation.findFirstOrThrow({ where: { name: "A classic one" } })).id;
    expect((await A.call("PATCH", `/v1/email/rules/${classic}`, { ...as(o), body: { enabled: false } })).statusCode).toBe(404);   // not an email rule
    expect((await A.call("DELETE", `/v1/email/rules/${classic}`, as(o))).statusCode).toBe(404);
  });
  it("turns a rule off and on, and checks it again when turning it on", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    const id = (await rule(o, { templateId: t.id, accountId: acct.id })).json().id;
    expect((await A.call("PATCH", `/v1/email/rules/${id}`, { ...as(o), body: { enabled: false } })).json().enabled).toBe(false);
    await prisma.connection.update({ where: { id: acct.id }, data: { status: "needs_attention" } });
    const on = await A.call("PATCH", `/v1/email/rules/${id}`, { ...as(o), body: { enabled: true } });
    expect(on.statusCode).toBe(409);                                         // the mailbox needs reconnecting: not switched on to fail silently
    expect((await prisma.automation.findUniqueOrThrow({ where: { id } })).enabled).toBe(false);
  });
  it("edits a rule", async () => {
    const o = await owner(), a1 = await box(o.orgId, null), a2 = await box(o.orgId, null), t = await template(o), t2 = await template(o);
    const id = (await rule(o, { templateId: t.id, accountId: a1.id })).json().id;
    const r = await A.call("PUT", `/v1/email/rules/${id}`, { ...as(o), body: { name: "Renamed", event: "delivery.failed", templateId: t2.id, accountId: a2.id, to: "me@musab.example", enabled: true } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ name: "Renamed", event: "delivery.failed", templateId: t2.id, accountId: a2.id, to: "me@musab.example" });
    expect(await prisma.automation.count()).toBe(1);
  });
  it("tells the person, in plain words, when the template or mailbox a rule uses has gone or needs reconnecting", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    await rule(o, { templateId: t.id, accountId: acct.id });
    await prisma.connection.update({ where: { id: acct.id }, data: { status: "needs_attention", lastError: "invalid_grant: Token has been expired or revoked." } });
    const [r] = (await A.call("GET", "/v1/email/rules", as(o))).json() as { issue: { message: string; action: string } }[];
    expect(r!.issue.message).toBe("Your Gmail connection needs to be refreshed. Please reconnect your account.");
    expect(r!.issue.action).toBe("reconnect");
    expect(JSON.stringify(r)).not.toMatch(/invalid_grant/);
  });
  it("shows how the last run went, without the provider's words", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    const id = (await rule(o, { templateId: t.id, accountId: acct.id })).json().id;
    await prisma.automationRun.create({ data: { orgId: o.orgId, automationId: id, eventId: "e1", topic: "report.approved", status: "failed", error: "Step 1: 535 5.7.8 Username and Password not accepted" } as never });
    const [r] = (await A.call("GET", "/v1/email/rules", as(o))).json() as { lastRun: { status: string; note: string } }[];
    expect(r!.lastRun).toMatchObject({ status: "failed", note: "The last email did not go out. Open Email activity to see why." });
    expect(JSON.stringify(r)).not.toMatch(/535|Password/);
  });
  it("deletes a rule", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    const id = (await rule(o, { templateId: t.id, accountId: acct.id })).json().id;
    expect((await A.call("DELETE", `/v1/email/rules/${id}`, as(o))).statusCode).toBe(204);
    expect(await prisma.automation.count()).toBe(0);
  });
});

describe("keeping rules from breaking", () => {
  it("does not delete a template a rule uses, and says which rule", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    await rule(o, { templateId: t.id, accountId: acct.id });
    const del = await A.call("DELETE", `/v1/email/templates/${t.id}`, as(o));
    expect(del.statusCode).toBe(409);
    expect(del.json().title).toMatch(/"Tell the customer" uses this template/);
    const id = (await prisma.automation.findFirstOrThrow()).id;
    await A.call("DELETE", `/v1/email/rules/${id}`, as(o));
    expect((await A.call("DELETE", `/v1/email/templates/${t.id}`, as(o))).statusCode).toBe(204);
  });
  it("switches rules off when their mailbox is removed, instead of leaving them to fail", async () => {
    const o = await owner(), acct = await box(o.orgId, null), keep = await box(o.orgId, null), t = await template(o);
    await rule(o, { templateId: t.id, accountId: acct.id, name: "Uses the removed one" }); await rule(o, { templateId: t.id, accountId: keep.id, name: "Uses the other" });
    expect((await A.call("DELETE", `/v1/email/accounts/${acct.id}`, as(o))).statusCode).toBe(204);
    expect((await prisma.automation.findFirstOrThrow({ where: { name: "Uses the removed one" } })).enabled).toBe(false);
    expect((await prisma.automation.findFirstOrThrow({ where: { name: "Uses the other" } })).enabled).toBe(true);
    const [r] = ((await A.call("GET", "/v1/email/rules", as(o))).json() as { name: string; issue: { action: string } | null }[]).filter((x) => x.name === "Uses the removed one");
    expect(r!.issue!.action).toBe("connect");
  });
  it("lets an administrator add an email step to a classic automation, and checks it the same way", async () => {
    const o = await owner(), acct = await box(o.orgId, null), t = await template(o);
    const ok = await A.call("POST", "/v1/automations", { ...as(o), body: { name: "Classic with email", enabled: true, trigger: { event: "report.approved", conditions: [] }, actions: [{ type: "send_email", accountId: acct.id, templateId: t.id, to: "customer" }] } });
    expect(ok.statusCode).toBe(201);
    const bad = await A.call("POST", "/v1/automations", { ...as(o), body: { name: "Bad", enabled: true, trigger: { event: "report.approved", conditions: [] }, actions: [{ type: "send_email", accountId: randomUUID(), templateId: t.id, to: "customer" }] } });
    expect(bad.statusCode).toBe(422);
    expect(JSON.stringify(bad.json())).toMatch(/Step 1/);
  });
});
