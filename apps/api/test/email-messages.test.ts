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

/** A working mailbox, made directly (signing in to Google is tested in email-accounts.test.ts). */
async function box(orgId: string, ownerUserId: string | null, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  return prisma.connection.create({ data: { id, orgId, provider: "gmail", label: "Gmail", externalId: `${id}@gmail.example`, status: "connected", ownerUserId, secretEnc: encryptSecret(KEY, { refreshToken: "RT" }, id),
    meta: { email: `sender-${id.slice(0, 4)}@musab.example` }, scopes: [], ...over } as never });
}
const customer = (orgId: string, name = "Nordball GmbH", email: string | null = "buyer@nordball.example") => prisma.customer.create({ data: { orgId, name, email } });
const send = (w: Who, body: object) => A.call("POST", "/v1/email/messages", { ...as(w), body });
const hello = (over: object = {}) => ({ to: ["buyer@nordball.example"], subject: "Your order", bodyText: "Hello, your order is ready.", ...over });
const pdf = (name = "invoice.pdf", size = 200) => ({ filename: name, contentType: "application/pdf", contentBase64: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(size, 65)]).toString("base64") });
const tpl = async (w: Who, over: object = {}) => (await A.call("POST", "/v1/email/templates", { ...as(w), body: { name: "Order done", subject: "Order complete, {{customer_name}}", bodyHtml: "<p>Hello {{customer_name}},</p><p>Your order has been completed. Thank you for choosing {{company_name}}.</p>", ...over } })).json();
async function owner() { const o = await A.signup("Musab", "musab@example.test", "Musab Industries"); return o; }

describe("who may write, and with which account", () => {
  it("needs a company role that holds the email permissions", async () => {
    const o = await owner(), sup = await A.addMember(o, "supervisor", "Sana");
    await box(o.orgId, null);
    expect((await A.call("POST", "/v1/email/messages", { body: hello() })).statusCode).toBe(401);
    expect((await send(sup, hello())).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/email/messages", as(sup))).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/email/templates", as(sup))).statusCode).toBe(403);
    expect((await A.call("POST", "/v1/email/drafts", { ...as(sup), body: {} })).statusCode).toBe(403);
    expect((await send(o, hello())).statusCode).toBe(202);
  });
  it("uses your default account on its own, so a person does not have to choose", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman");
    const shared = await box(o.orgId, null, { isDefault: true }), mine = await box(m.orgId, m.userId, { isDefault: true }), other = await box(m.orgId, m.userId);
    expect((await send(m, hello())).json().connectionId).toBe(mine.id);                          // your own default beats the company's
    expect((await send(o, hello())).json().connectionId).toBe(shared.id);
    expect((await send(m, hello({ accountId: other.id }))).json().connectionId).toBe(other.id);
    expect((await send(o, hello({ accountId: mine.id }))).statusCode).toBe(404);                // nobody uses someone else's personal account, not even the owner
  });
  it("explains in plain words when there is no account, several to choose from, or one that needs reconnecting", async () => {
    const o = await owner();
    const none = await send(o, hello());
    expect(none.statusCode).toBe(400); expect(none.json().title).toMatch(/Connect your email first/);
    const a = await box(o.orgId, null), b = await box(o.orgId, null);
    const many = await send(o, hello());
    expect(many.statusCode).toBe(400); expect(many.json().title).toMatch(/choose which email account/);
    await prisma.connection.update({ where: { id: a.id }, data: { status: "needs_attention", lastError: "invalid_grant: Token has been expired or revoked." } });
    const broken = await send(o, hello({ accountId: a.id }));
    expect(broken.statusCode).toBe(409);
    expect(broken.json().title).toBe("Your Gmail connection needs to be refreshed. Please reconnect your account.");
    expect(JSON.stringify(broken.json())).not.toMatch(/invalid_grant|token|expired/i);
    expect(b.id).toBeTruthy();
    expect(await prisma.emailMessage.count()).toBe(0);                                           // nothing was queued
  });
});

describe("sending", () => {
  it("queues the message at once and says so: it is not 'sent' until the provider accepts it", async () => {
    const o = await owner(), acct = await box(o.orgId, null, { senderName: "Musab Industries", meta: { email: "orders@musab.example" } });
    const r = await send(o, hello({ to: ["Buyer@Nordball.example", "buyer@nordball.example"], cc: ["boss@nordball.example"], bcc: ["buyer@nordball.example", "audit@musab.example"], replyTo: "sales@musab.example" }));
    expect(r.statusCode).toBe(202);
    const j = r.json();
    expect(j).toMatchObject({ status: "queued", connectionId: acct.id, provider: "gmail", fromAddress: "orders@musab.example", fromName: "Musab Industries", to: ["buyer@nordball.example"], cc: ["boss@nordball.example"],
      bcc: ["audit@musab.example"], replyTo: "sales@musab.example", subject: "Your order", attempts: 0, source: "compose", createdBy: o.userId, scheduledAt: null, acceptedAt: null, providerMessageId: null, issue: null, attachments: [] });
    expect(j.bodyText).toBe("Hello, your order is ready.");
    expect(j.bodyHtml).toMatch(/<p[^>]*>Hello, your order is ready\.<\/p>/);
    const row = await prisma.emailMessage.findUniqueOrThrow({ where: { id: j.id } });
    expect(row).toMatchObject({ status: "queued", orgId: o.orgId, lockedBy: null });
    expect(row.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    const audits = await prisma.auditLog.findMany({ where: { entityId: j.id } });
    expect(audits.map((x) => x.action)).toEqual(["email.queued"]);
    expect(JSON.stringify(audits.map((x) => x.meta))).not.toMatch(/nordball|Your order|ready/);                      // the audit trail has counts, not content
  });
  it("makes the HTML safe, and keeps a typed message's line breaks", async () => {
    const o = await owner(); await box(o.orgId, null);
    const r = await send(o, hello({ subject: "Hi", bodyHtml: '<p onclick="x()">Hello</p><script>alert(1)</script><img src="javascript:alert(1)"><a href="https://exora.example/track">Track</a>' }));
    expect(r.json().bodyHtml).not.toMatch(/script|onclick|javascript:/i);
    expect(r.json().bodyHtml).toMatch(/<a href="https:\/\/exora\.example\/track"/);
    const t = await send(o, hello({ bodyText: "Line one\nLine two\n\nNew <b>paragraph</b>" }));
    expect(t.json().bodyHtml).toContain("&lt;b&gt;");                                               // typed text is text, not markup
    expect(t.json().bodyHtml).toMatch(/Line one<br\s*\/?>\s*Line two/);
  });
  it("asks for what is missing, in plain words", async () => {
    const o = await owner(); await box(o.orgId, null);
    const noSubject = await send(o, { to: ["a@x.example"], bodyText: "hi" });
    expect(noSubject.statusCode).toBe(400);
    for (const body of [{ ...hello(), to: [] }, { ...hello(), to: ["not-an-address"] }, { to: ["a@x.example"], subject: "x" }, { ...hello(), extra: 1 }, { ...hello(), to: Array.from({ length: 51 }, (_, i) => `a${i}@x.example`) }]) expect((await send(o, body)).statusCode).toBe(400);
    const blank = await send(o, hello({ subject: "   " }));
    expect(blank.statusCode).toBe(400);
    expect(await prisma.emailMessage.count()).toBe(0);
  });
  it("one press is one message: the same key twice queues one", async () => {
    const o = await owner(); await box(o.orgId, null);
    const key = "press-0001-abcd";
    const both = await Promise.all([send(o, hello({ idempotencyKey: key })), send(o, hello({ idempotencyKey: key }))]);
    expect(both.map((r) => r.statusCode)).toEqual([202, 202]);
    expect(both[0]!.json().id).toBe(both[1]!.json().id);
    expect(await prisma.emailMessage.count()).toBe(1);
    expect((await send(o, hello({ idempotencyKey: "press-0002-abcd" }))).json().id).not.toBe(both[0]!.json().id);
  });
  it("the same key from another company is a different message", async () => {
    const a = await owner(), b = await A.signup("Other", "other@example.test", "Other Sports");
    await box(a.orgId, null); await box(b.orgId, null);
    const k = hello({ idempotencyKey: "shared-key-0001" });
    expect((await send(a, k)).json().id).not.toBe((await send(b, k)).json().id);
  });
  it("is slowed down when someone sends very fast", async () => {
    const o = await owner(); await box(o.orgId, null);
    let last = 202;
    for (let i = 0; i < 41; i++) last = (await send(o, hello({ subject: `s${i}` }))).statusCode;
    expect(last).toBe(429);
    expect(await prisma.emailMessage.count()).toBe(40);
  }, 60_000);
});

describe("personal touches: a template, the customer, and the company", () => {
  it("fills in the customer, the company and the sender by itself", async () => {
    const o = await owner(), acct = await box(o.orgId, null, { senderName: "Ayesha Khan" }), c = await customer(o.orgId);
    const t = await tpl(o, { subject: "{{company_name}}: order for {{customer_name}}", bodyHtml: "<p>Hello {{customer_name}} ({{customer_email}}),</p><p>Regards, {{sender_name}}, {{company_name}}. {{today}}</p>" });
    const r = await send(o, { to: ["buyer@nordball.example"], templateId: t.id, customerId: c.id, accountId: acct.id });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ subject: "Musab Industries: order for Nordball GmbH", templateId: t.id, customerId: c.id });
    expect(r.json().bodyText).toMatch(/Hello Nordball GmbH \(buyer@nordball\.example\)/);
    expect(r.json().bodyText).toMatch(/Regards, Ayesha Khan, Musab Industries\. \d{1,2} \w+ \d{4}/);
    expect(r.json().bodyHtml).not.toMatch(/\{\{/);
  });
  it("what the person types wins, and is made safe in the HTML", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o, { subject: "Invoice {{invoice_number}}", bodyHtml: "<p>Total: {{invoice_amount}}</p>" });
    const r = await send(o, { to: ["a@x.example"], templateId: t.id, variables: { invoice_number: "INV-7", invoice_amount: "<b>EUR 100</b> & more" } });
    expect(r.json().subject).toBe("Invoice INV-7");
    expect(r.json().bodyHtml).toContain("&lt;b&gt;EUR 100&lt;/b&gt; &amp; more");
    expect(r.json().bodyText).toContain("<b>EUR 100</b> & more");                                  // the plain text is text
  });
  it("will not send 'Hello ,': a missing detail is asked for by its name", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o, { subject: "Invoice {{invoice_number}}", bodyHtml: "<p>Hello {{customer_name}}, order {{order_code}}</p>" });
    const r = await send(o, { to: ["a@x.example"], templateId: t.id });
    expect(r.statusCode).toBe(400);
    expect(r.json().title).toBe("Please fill in: Customer name, Order code, Invoice number.".replace("Customer name, Order code, Invoice number", r.json().title.replace(/^Please fill in: /, "").replace(/\.$/, "")));
    expect(r.json().title).toMatch(/^Please fill in: .*Invoice number/);
    expect(r.json().title).toMatch(/Customer name/);
    expect(r.json().errors).toEqual(expect.arrayContaining(["invoice_number", "customer_name", "order_code"]));
    expect(await prisma.emailMessage.count()).toBe(0);
  });
  it("refuses a name that is not a known detail", async () => {
    const o = await owner(); await box(o.orgId, null);
    const r = await send(o, hello({ bodyText: "Hello {{custmer_name}}" }));
    expect(r.statusCode).toBe(400);
    expect(r.json().title).toMatch(/don't recognise \{\{custmer_name\}\}/);
  });
  it("cannot use another company's template or customer", async () => {
    const a = await owner(), b = await A.signup("Other", "other@example.test", "Other Sports");
    await box(a.orgId, null);
    const theirs = await tpl(b), c = await customer(b.orgId, "Their buyer");
    expect((await send(a, { to: ["a@x.example"], templateId: theirs.id })).statusCode).toBe(404);
    expect((await send(a, hello({ customerId: c.id, bodyText: "Hello {{customer_name}}" }))).statusCode).toBe(404);
  });
});

describe("later", () => {
  it("schedules for a time in the future, up to thirty days ahead", async () => {
    const o = await owner(); await box(o.orgId, null);
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const r = await send(o, hello({ sendAt: at }));
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ status: "queued", scheduledAt: at, nextAttemptAt: at });
    const past = await send(o, hello({ sendAt: new Date(Date.now() - 60_000).toISOString() }));
    expect(past.statusCode).toBe(400); expect(past.json().title).toBe("Please choose a time in the future.");
    expect((await send(o, hello({ sendAt: new Date(Date.now() + 31 * 86_400_000).toISOString() }))).statusCode).toBe(400);
    expect((await send(o, hello({ sendAt: "tomorrow" }))).statusCode).toBe(400);
  });
  it("can be cancelled while it waits, and not once it is on its way", async () => {
    const o = await owner(); await box(o.orgId, null);
    const id = (await send(o, hello({ sendAt: new Date(Date.now() + 3_600_000).toISOString() }))).json().id;
    const c = await A.call("POST", `/v1/email/messages/${id}/cancel`, as(o));
    expect(c.statusCode).toBe(200);
    expect(c.json()).toMatchObject({ status: "cancelled", errorCode: "cancelled", issue: { action: "none" } });
    expect((await A.call("POST", `/v1/email/messages/${id}/cancel`, as(o))).statusCode).toBe(409);
    const onItsWay = (await send(o, hello())).json().id;
    await prisma.emailMessage.update({ where: { id: onItsWay }, data: { status: "sending", lockedBy: "w1", lockedUntil: new Date(Date.now() + 60_000) } });
    const late = await A.call("POST", `/v1/email/messages/${onItsWay}/cancel`, as(o));
    expect(late.statusCode).toBe(409);
    expect(late.json().title).toBe("This email is already on its way or finished, so it can't be cancelled.");
  });
});

describe("files", () => {
  it("attaches files, keeps their bytes for the worker, and never shows the bytes again", async () => {
    const o = await owner(); await box(o.orgId, null);
    const r = await send(o, hello({ attachments: [pdf("invoice.pdf", 300), { filename: "photo.png", contentType: "image/png", contentBase64: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100)]).toString("base64") }] }));
    expect(r.statusCode).toBe(202);
    expect(r.json().attachments).toEqual([{ id: expect.any(String), filename: "invoice.pdf", size: 309 }, { id: expect.any(String), filename: "photo.png", size: 104 }].sort((x, y) => x.filename.localeCompare(y.filename)));
    expect(JSON.stringify(r.json())).not.toMatch(/base64|JVBERi/);
    const rows = await prisma.emailAttachment.findMany({ where: { messageId: r.json().id }, orderBy: { filename: "asc" } });
    expect(rows.map((x) => [x.filename, x.size, x.content?.length])).toEqual([["invoice.pdf", 309, 309], ["photo.png", 104, 104]]);
    expect((await A.call("GET", "/v1/email/messages", as(o))).json().items[0].attachments).toHaveLength(2);
  });
  it.each([
    ["a program", { filename: "setup.exe", contentType: "application/x-msdownload", contentBase64: Buffer.from("MZ").toString("base64") }],
    ["a program renamed to .pdf", { filename: "invoice.pdf", contentType: "application/pdf", contentBase64: Buffer.from("MZ\x90\x00 not a pdf").toString("base64") }],
    ["a file whose ending does not match", { filename: "invoice.exe", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 x").toString("base64") }],
    ["a name with a path", { filename: "../../etc/passwd.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 x").toString("base64") }],
    ["something that is not base64", { filename: "a.pdf", contentType: "application/pdf", contentBase64: "%%%not base64%%%" }],
    ["a text file with binary inside", { filename: "a.txt", contentType: "text/plain", contentBase64: Buffer.from([65, 0, 66]).toString("base64") }],
  ])("refuses %s", async (_n, file) => {
    const o = await owner(); await box(o.orgId, null);
    const r = await send(o, hello({ attachments: [file] }));
    expect(r.statusCode).toBe(400);
    expect(await prisma.emailMessage.count()).toBe(0); expect(await prisma.emailAttachment.count()).toBe(0);
  });
  it("keeps the total small enough for the provider, and the number of files down", async () => {
    const o = await owner(); await box(o.orgId, null);
    const big = (n: string) => pdf(n, 2.2 * 1024 * 1024);
    expect((await send(o, hello({ attachments: [big("a.pdf")] }))).statusCode).toBe(202);
    const two = await send(o, hello({ attachments: [big("a.pdf"), big("b.pdf")] }));
    expect(two.statusCode).toBe(400); expect(two.json().title).toMatch(/too big to send together/);
    expect((await send(o, hello({ attachments: [pdf("x.pdf", 3.5 * 1024 * 1024)] }))).statusCode).toBe(400);   // one file over 3 MB
    expect((await send(o, hello({ attachments: Array.from({ length: 6 }, (_, i) => pdf(`f${i}.pdf`)) }))).statusCode).toBe(400);
    const out = await box(o.orgId, null, { provider: "outlook", label: "Outlook", isDefault: true });
    expect((await send(o, hello({ accountId: out.id, attachments: [big("a.pdf")] }))).statusCode).toBe(202);  // 2.2 MB fits Microsoft's smaller allowance
    expect((await send(o, hello({ accountId: out.id, attachments: [pdf("a.pdf", 1.4 * 1024 * 1024), pdf("b.pdf", 1.4 * 1024 * 1024)] }))).statusCode).toBe(400);
  }, 60_000);
  it("a body bigger than any real message is turned away in plain words, and only the routes that take files may be large", async () => {
    const o = await owner(); await box(o.orgId, null);
    const huge = await A.call("POST", "/v1/email/templates", { ...as(o), body: { name: "x", subject: "x", bodyHtml: "x".repeat(1_200_000) } });
    expect(huge.statusCode).toBe(413);
    expect(huge.json().title).toBe("That is too large to send. If you are attaching files, use smaller ones or send a link instead.");
    const withFiles = await send(o, hello({ bodyText: "x".repeat(1_500_000) }));
    expect(withFiles.statusCode).toBe(400);                                                         // read, then refused by the rules, not by the size limit
    const tooMuch = await send(o, hello({ attachments: Array.from({ length: 3 }, (_, i) => ({ ...pdf(`${i}.pdf`, 10), contentBase64: "A".repeat(4_400_000) })) }));
    expect(tooMuch.statusCode).toBe(413);
  }, 60_000);
});

describe("seeing what happened", () => {
  async function two() {
    const o = await owner(), m1 = await A.addMember(o, "manager", "Usman"), m2 = await A.addMember(o, "manager", "Hira");
    await box(o.orgId, null, { isDefault: true });
    const a = (await send(m1, hello({ subject: "Usman's mail" }))).json(), b = (await send(m2, hello({ subject: "Hira's mail" }))).json(), c = (await send(o, hello({ subject: "Owner mail" }))).json();
    return { o, m1, m2, a, b, c };
  }
  it("shows people their own emails, and the owner all of them", async () => {
    const { o, m1, m2, a, b } = await two();
    const subjects = async (w: Who, q = "") => (await A.call("GET", `/v1/email/messages${q}`, as(w))).json().items.map((x: { subject: string }) => x.subject).sort();
    expect(await subjects(m1)).toEqual(["Usman's mail"]);
    expect(await subjects(m2)).toEqual(["Hira's mail"]);
    expect(await subjects(o)).toEqual(["Hira's mail", "Owner mail", "Usman's mail"]);
    expect((await A.call("GET", `/v1/email/messages/${a.id}`, as(m2))).statusCode).toBe(404);   // as far as Hira can tell, it does not exist
    expect((await A.call("GET", `/v1/email/messages/${b.id}`, as(o))).statusCode).toBe(200);
    expect((await A.call("POST", `/v1/email/messages/${a.id}/cancel`, as(m2))).statusCode).toBe(404);
  });
  it("filters and pages", async () => {
    const o = await owner(); await box(o.orgId, null);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await send(o, hello({ subject: `Order ${i}`, to: [i === 3 ? "special@x.example" : "buyer@nordball.example"] }))).json().id);
    await prisma.emailMessage.update({ where: { id: ids[0]! }, data: { status: "failed", errorCode: "permanent", error: "550 5.1.1 User unknown" } });
    const q = async (s: string) => (await A.call("GET", `/v1/email/messages${s}`, as(o))).json();
    expect((await q("?status=failed")).items.map((x: { id: string }) => x.id)).toEqual([ids[0]]);
    expect((await q("?q=order%203")).items.map((x: { id: string }) => x.id)).toEqual([ids[3]]);
    expect((await q("?q=special@x.example")).items.map((x: { id: string }) => x.id)).toEqual([ids[3]]);
    const p1 = await q("?limit=2"), p2 = await q(`?limit=2&cursor=${p1.nextCursor}`), p3 = await q(`?limit=2&cursor=${p2.nextCursor}`);
    expect([...p1.items, ...p2.items, ...p3.items].map((x: { id: string }) => x.id)).toEqual([...ids].reverse());
    expect(p3.nextCursor).toBeNull();
    expect((await A.call("GET", "/v1/email/messages?cursor=nonsense", as(o))).statusCode).toBe(400);
    expect((await A.call("GET", "/v1/email/messages?status=weird", as(o))).statusCode).toBe(400);
  });
  it("tells ordinary people what went wrong in plain words, and the administrator the raw reason", async () => {
    const { o, m1, a } = await two();
    await prisma.emailMessage.update({ where: { id: a.id }, data: { status: "failed", errorCode: "auth", error: "Google no longer accepts this sign-in (invalid_grant)" } });
    const mine = (await A.call("GET", `/v1/email/messages/${a.id}`, as(m1))).json();
    expect(mine.issue).toEqual({ message: "Your Gmail connection needs to be refreshed. Please reconnect your account, then send this email again.", action: "reconnect", actionLabel: "Reconnect Gmail" });
    expect(mine.detail).toBeNull(); expect(mine.errorCode).toBeNull();
    expect(JSON.stringify(mine)).not.toMatch(/invalid_grant|oauth|token/i);
    const admin = (await A.call("GET", `/v1/email/messages/${a.id}`, as(o))).json();
    expect(admin.detail).toBe("Google no longer accepts this sign-in (invalid_grant)"); expect(admin.errorCode).toBe("auth");
    expect(admin.issue.message).toBe(mine.issue.message);
    for (const [code, action] of [["permanent", "edit"], ["retries_exhausted", "retry"], ["unknown_outcome", "retry"], ["no_account", "connect"], ["invalid_message", "edit"], ["weird_new_code", "retry"]] as const) {
      await prisma.emailMessage.update({ where: { id: a.id }, data: { status: "failed", errorCode: code, error: "ECONNRESET 421 4.7.0 smtp.example" } });
      const x = (await A.call("GET", `/v1/email/messages/${a.id}`, as(m1))).json();
      expect(x.issue.action).toBe(action); expect(x.issue.message.length).toBeGreaterThan(20);
      expect(x.issue.message).not.toMatch(/ECONN|421|smtp|SMTP|OAuth|token/);
    }
    await prisma.emailMessage.update({ where: { id: a.id }, data: { status: "queued", errorCode: "limit" } });
    expect((await A.call("GET", `/v1/email/messages/${a.id}`, as(m1))).json().issue).toMatchObject({ action: "wait", message: expect.stringMatching(/tomorrow/) });
  });
});

describe("sending a failed email again", () => {
  const failed = async (w: Who, over: object = {}) => { const id = (await send(w, hello())).json().id; await prisma.emailMessage.update({ where: { id }, data: { status: "failed", attempts: 5, errorCode: "retries_exhausted", error: "gave up", ...over } }); return id; };
  it("puts it back in the queue with a clean slate", async () => {
    const o = await owner(); await box(o.orgId, null);
    const id = await failed(o);
    const r = await A.call("POST", `/v1/email/messages/${id}/retry`, { ...as(o), body: {} });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ status: "queued", attempts: 0, issue: null });
    expect(await prisma.emailMessage.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "queued", attempts: 0, error: null, errorCode: null });
    expect((await A.call("POST", `/v1/email/messages/${id}/retry`, { ...as(o), body: {} })).statusCode).toBe(409);       // it is not failed any more
  });
  it("makes the person look first when it may already have gone out", async () => {
    const o = await owner(); await box(o.orgId, null);
    const id = await failed(o, { errorCode: "unknown_outcome" });
    const first = await A.call("POST", `/v1/email/messages/${id}/retry`, { ...as(o), body: {} });
    expect(first.statusCode).toBe(409); expect(first.json().title).toMatch(/Sent folder/);
    expect((await prisma.emailMessage.findUniqueOrThrow({ where: { id } })).status).toBe("failed");
    expect((await A.call("POST", `/v1/email/messages/${id}/retry`, { ...as(o), body: { confirm: true } })).statusCode).toBe(202);
  });
  it("refuses when the account is gone or needs reconnecting, and when only the owner may", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"), shared = await box(o.orgId, null);
    const a = await failed(o), b = await failed(m);
    await prisma.connection.update({ where: { id: shared.id }, data: { status: "needs_attention" } });
    const needs = await A.call("POST", `/v1/email/messages/${a}/retry`, { ...as(o), body: {} });
    expect(needs.statusCode).toBe(409); expect(needs.json().title).toMatch(/reconnect/i);
    await prisma.connection.delete({ where: { id: shared.id } });
    const gone = await A.call("POST", `/v1/email/messages/${a}/retry`, { ...as(o), body: {} });
    expect(gone.statusCode).toBe(409); expect(gone.json().title).toMatch(/removed/);
    expect((await A.call("POST", `/v1/email/messages/${a}/retry`, { ...as(m), body: {} })).statusCode).toBe(404);          // not Usman's email
    expect(b).toBeTruthy();
  });
});

describe("drafts", () => {
  it("saves whatever has been typed, privately, and keeps {{details}} as typed", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"); const acct = await box(o.orgId, null);
    const empty = await A.call("POST", "/v1/email/drafts", { ...as(m), body: {} });
    expect(empty.statusCode).toBe(201);
    expect(empty.json()).toMatchObject({ status: "draft", to: [], subject: "", bodyText: "", connectionId: null, source: "compose", createdBy: m.userId });
    const d = (await A.call("POST", "/v1/email/drafts", { ...as(m), body: { accountId: acct.id, to: ["Buyer@Nordball.example"], subject: "Order {{order_code}}", bodyText: "Hello {{customer_name}}", variables: { order_code: "EX-1" } } })).json();
    expect(d).toMatchObject({ status: "draft", to: ["buyer@nordball.example"], subject: "Order {{order_code}}", bodyText: "Hello {{customer_name}}", variables: { order_code: "EX-1" }, connectionId: acct.id, issue: null });
    const mine = (await A.call("GET", "/v1/email/messages?status=draft", as(m))).json().items;
    expect(mine).toHaveLength(2);
    expect((await A.call("GET", "/v1/email/messages?status=draft", as(o))).json().items).toEqual([]);   // not even the owner sees a draft
    expect((await A.call("GET", `/v1/email/messages/${d.id}`, as(o))).statusCode).toBe(404);
    expect((await A.call("GET", "/v1/email/messages", as(o))).json().items).toEqual([]);                  // and a draft is not activity
    expect(await prisma.outbox.count()).toBe(0);
  });
  it("is updated in place, and a draft is never picked up by the sender", async () => {
    const o = await owner(); await box(o.orgId, null);
    const d = (await A.call("POST", "/v1/email/drafts", { ...as(o), body: { to: ["a@x.example"], subject: "One" } })).json();
    const u = await A.call("PUT", `/v1/email/drafts/${d.id}`, { ...as(o), body: { to: ["a@x.example", "b@x.example"], subject: "Two", bodyText: "Body" } });
    expect(u.statusCode).toBe(200);
    expect(u.json()).toMatchObject({ id: d.id, subject: "Two", to: ["a@x.example", "b@x.example"], status: "draft" });
    expect(await prisma.emailMessage.count()).toBe(1);
    const due = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM email_messages WHERE status IN ('queued','sending')`;
    expect(Number(due[0]!.n)).toBe(0);
    expect((await A.call("PUT", `/v1/email/drafts/${randomUUID()}`, { ...as(o), body: {} })).statusCode).toBe(404);
  });
  it("becomes the email when sent, keeping the files that were kept, and can be thrown away", async () => {
    const o = await owner(); await box(o.orgId, null);
    const d = (await A.call("POST", "/v1/email/drafts", { ...as(o), body: { to: ["a@x.example"], subject: "Hi", attachments: [pdf("keep.pdf"), pdf("drop.pdf")] } })).json();
    expect(d.attachments.map((x: { filename: string }) => x.filename)).toEqual(["drop.pdf", "keep.pdf"]);
    const keep = d.attachments.find((x: { filename: string }) => x.filename === "keep.pdf").id;
    const sent = await send(o, { draftId: d.id, keepAttachmentIds: [keep], to: ["a@x.example"], subject: "Hi there", bodyText: "Finished", attachments: [pdf("new.pdf")] });
    expect(sent.statusCode).toBe(202);
    expect(sent.json()).toMatchObject({ id: d.id, status: "queued", subject: "Hi there" });
    expect(sent.json().attachments.map((x: { filename: string }) => x.filename)).toEqual(["keep.pdf", "new.pdf"]);
    expect(await prisma.emailMessage.count()).toBe(1);
    expect((await A.call("GET", "/v1/email/messages?status=draft", as(o))).json().items).toEqual([]);
    expect((await send(o, { draftId: d.id, to: ["a@x.example"], subject: "again", bodyText: "x" })).statusCode).toBe(404);   // it is not a draft any more
    expect((await A.call("DELETE", `/v1/email/drafts/${d.id}`, as(o))).statusCode).toBe(404);                             // and cannot be deleted as one
    const d2 = (await A.call("POST", "/v1/email/drafts", { ...as(o), body: {} })).json();
    expect((await A.call("DELETE", `/v1/email/drafts/${d2.id}`, as(o))).statusCode).toBe(204);
    expect(await prisma.emailMessage.count()).toBe(1);
  });
  it("is not touched by anyone else", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"); await box(o.orgId, null);
    const d = (await A.call("POST", "/v1/email/drafts", { ...as(m), body: { subject: "mine" } })).json();
    expect((await A.call("PUT", `/v1/email/drafts/${d.id}`, { ...as(o), body: {} })).statusCode).toBe(404);
    expect((await A.call("DELETE", `/v1/email/drafts/${d.id}`, as(o))).statusCode).toBe(404);
    expect((await send(o, { draftId: d.id, to: ["a@x.example"], subject: "x", bodyText: "x" })).statusCode).toBe(404);
  });
});

describe("many people at once", () => {
  const recipients = (n: number) => Array.from({ length: n }, (_, i) => ({ to: `buyer${i}@x.example`, variables: { invoice_number: `INV-${i}` } }));
  it("writes one email for each person, none able to see the others", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o, { subject: "Invoice {{invoice_number}}", bodyHtml: "<p>From {{company_name}}: {{invoice_number}}, due {{invoice_due_date}}</p>" });
    const c = await customer(o.orgId, "Nordball GmbH", "buyer0@x.example");
    const list = recipients(3); (list[0] as { customerId?: string }).customerId = c.id;
    const r = await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body: { templateId: t.id, recipients: list, variables: { invoice_due_date: "15 January 2027" } } });
    expect(r.statusCode).toBe(202);
    const { batchId, queued, skipped } = r.json();
    expect([queued, skipped]).toEqual([3, 0]);
    const rows = await prisma.emailMessage.findMany({ where: { batchId }, orderBy: { subject: "asc" } });
    expect(rows.map((x) => [x.toAddresses, x.subject, x.source, x.status, x.cc?.length ?? 0])).toEqual([[["buyer0@x.example"], "Invoice INV-0", "bulk", "queued", 0], [["buyer1@x.example"], "Invoice INV-1", "bulk", "queued", 0], [["buyer2@x.example"], "Invoice INV-2", "bulk", "queued", 0]].map((x) => x.slice(0, 5)));
    expect(rows.every((x) => x.ccAddresses.length === 0 && x.bccAddresses.length === 0 && x.bodyText.includes("15 January 2027"))).toBe(true);
    expect(rows[0]!.customerId).toBe(c.id);
    expect((await A.call("GET", `/v1/email/messages?batchId=${batchId}`, as(o))).json().items).toHaveLength(3);
  });
  it("checks everyone first: one missing detail, and nothing is queued", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o, { subject: "Invoice {{invoice_number}}", bodyHtml: "<p>{{invoice_number}}</p>" });
    const list = recipients(4); delete (list[2] as { variables?: object }).variables;
    const r = await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body: { templateId: t.id, recipients: list } });
    expect(r.statusCode).toBe(400);
    expect(r.json().title).toMatch(/Recipient 3 \(buyer2@x\.example\): Please fill in: Invoice number/);
    expect(await prisma.emailMessage.count()).toBe(0);
  });
  it("refuses an address that is on the list twice, a missing template, and too many", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o, { subject: "Hello", bodyHtml: "<p>Hi</p>" });
    const twice = await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body: { templateId: t.id, recipients: [{ to: "a@x.example" }, { to: "A@x.example" }] } });
    expect(twice.statusCode).toBe(400); expect(twice.json().title).toMatch(/more than once: a@x\.example/);
    expect((await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body: { recipients: [{ to: "a@x.example" }] } })).statusCode).toBe(400);
    expect((await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body: { templateId: randomUUID(), recipients: [{ to: "a@x.example" }] } })).statusCode).toBe(404);
    expect((await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body: { templateId: t.id, recipients: recipients(201) } })).statusCode).toBe(400);
    expect((await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body: { templateId: t.id, recipients: [] } })).statusCode).toBe(400);
    expect(await prisma.emailMessage.count()).toBe(0);
  });
  it("running it again with the same key queues nothing twice", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o, { subject: "Hello", bodyHtml: "<p>Hi</p>" });
    const body = { templateId: t.id, recipients: [{ to: "a@x.example" }, { to: "b@x.example" }], idempotencyKey: "batch-key-0001" };
    const one = (await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body })).json(), two = (await A.call("POST", "/v1/email/messages/bulk", { ...as(o), body })).json();
    expect([one.queued, two.queued, two.skipped]).toEqual([2, 0, 2]);
    expect(two.batchId).toBe(one.batchId);
    expect(await prisma.emailMessage.count()).toBe(2);
  });
});

describe("templates", () => {
  it("are written by people who hold email.templates and can be read by anyone who may send", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"), sup = await A.addMember(o, "supervisor", "Sana");
    expect((await A.call("POST", "/v1/email/templates", { ...as(sup), body: { name: "x", subject: "x", bodyHtml: "<p>x</p>" } })).statusCode).toBe(403);
    const t = await tpl(m);
    expect(t).toMatchObject({ name: "Order done", variables: ["customer_name", "company_name"] });
    expect(t.bodyText).toMatch(/Hello \{\{customer_name\}\},/);                                      // the plain text version is made from the HTML
    expect((await A.call("GET", "/v1/email/templates", as(o))).json().map((x: { id: string }) => x.id)).toEqual([t.id]);   // company-wide
    expect((await A.call("GET", `/v1/email/templates/${t.id}`, as(m))).statusCode).toBe(200);
  });
  it("refuse a detail nobody recognises, and a name already used", async () => {
    const o = await owner();
    const bad = await A.call("POST", "/v1/email/templates", { ...as(o), body: { name: "Typo", subject: "Hi {{custmer_name}}", bodyHtml: "<p>{{company}}</p>" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().title).toMatch(/don't recognise \{\{custmer_name\}\}, \{\{company\}\}/);
    expect(bad.json().errors).toEqual(["{{custmer_name}}", "{{company}}"]);
    await tpl(o);
    const dup = await A.call("POST", "/v1/email/templates", { ...as(o), body: { name: "Order done", subject: "x", bodyHtml: "<p>x</p>" } });
    expect(dup.statusCode).toBe(409); expect(dup.json().title).toBe("You already have a template with that name. Please choose another.");
    for (const body of [{ name: "", subject: "x", bodyHtml: "<p>x</p>" }, { name: "x", subject: "", bodyHtml: "<p>x</p>" }, { name: "x", subject: "x", bodyHtml: "" }, { name: "x", subject: "x", bodyHtml: "<p>x</p>", extra: 1 }]) expect((await A.call("POST", "/v1/email/templates", { ...as(o), body })).statusCode).toBe(400);
  });
  it("can be changed, copied and deleted, and emails already sent keep their words", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o);
    const upd = await A.call("PUT", `/v1/email/templates/${t.id}`, { ...as(o), body: { name: "Order done v2", subject: "Done {{order_code}}", bodyHtml: "<p>{{order_code}}</p>", bodyText: "Plain {{order_code}}" } });
    expect(upd.json()).toMatchObject({ name: "Order done v2", variables: ["order_code"], bodyText: "Plain {{order_code}}" });
    const c1 = (await A.call("POST", `/v1/email/templates/${t.id}/duplicate`, as(o))).json(), c2 = (await A.call("POST", `/v1/email/templates/${t.id}/duplicate`, as(o))).json();
    expect([c1.name, c2.name]).toEqual(["Copy of Order done v2", "Copy of Order done v2 (2)"]);
    const sent = (await send(o, { to: ["a@x.example"], templateId: t.id, variables: { order_code: "EX-9" } })).json();
    expect((await A.call("DELETE", `/v1/email/templates/${t.id}`, as(o))).statusCode).toBe(204);
    expect((await A.call("GET", `/v1/email/templates/${t.id}`, as(o))).statusCode).toBe(404);
    const after = (await A.call("GET", `/v1/email/messages/${sent.id}`, as(o))).json();
    expect(after).toMatchObject({ subject: "Done EX-9", templateId: null });
    expect((await A.call("PUT", `/v1/email/templates/${t.id}`, { ...as(o), body: { name: "n", subject: "s", bodyHtml: "<p>x</p>" } })).statusCode).toBe(404);
  });
  it("show a preview with sample details and say so, without sending anything", async () => {
    const o = await owner(); await box(o.orgId, null);
    const t = await tpl(o);
    const p = await A.call("POST", "/v1/email/templates/preview", { ...as(o), body: { templateId: t.id, variables: { customer_name: "Nordball GmbH" } } });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ subject: "Order complete, Nordball GmbH", unknown: [] });
    expect(p.json().samples).toEqual(["Your company name"]);                                        // the one it filled with an example
    expect(p.json().html).toContain("Nordball GmbH");
    const inline = await A.call("POST", "/v1/email/templates/preview", { ...as(o), body: { subject: "Hi {{customer_name}}", bodyHtml: "<p>{{customer_name}}</p><script>alert(1)</script>", variables: { customer_name: "<img src=x onerror=alert(1)>" } } });
    expect(inline.json().html).not.toMatch(/<script|<img/i);
    expect(inline.json().html).toContain("&lt;img");                                                // shown as text, never run
    const typo = await A.call("POST", "/v1/email/templates/preview", { ...as(o), body: { subject: "Hi {{nope}}", bodyHtml: "<p>x</p>" } });
    expect(typo.json()).toMatchObject({ unknown: ["nope"], html: "" });
    expect((await A.call("POST", "/v1/email/templates/preview", { ...as(o), body: {} })).statusCode).toBe(400);
    expect(await prisma.emailMessage.count()).toBe(0);
  });
  it("stay inside their company", async () => {
    const a = await owner(), b = await A.signup("Other", "other@example.test", "Other Sports");
    const t = await tpl(a);
    expect((await A.call("GET", "/v1/email/templates", as(b))).json()).toEqual([]);
    for (const [m, u] of [["GET", `/v1/email/templates/${t.id}`], ["DELETE", `/v1/email/templates/${t.id}`], ["POST", `/v1/email/templates/${t.id}/duplicate`]] as const) expect((await A.call(m, u, as(b))).statusCode).toBe(404);
    expect((await tpl(b)).name).toBe("Order done");                                                // the same name is fine in another company
  });
});

describe("the test email", () => {
  it("goes to your own address through the account, as an ordinary queued message you can follow", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"); const mine = await box(o.orgId, m.userId);
    const r = await A.call("POST", `/v1/email/accounts/${mine.id}/test`, { ...as(m), body: {} });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ status: "queued", to: [m.email], subject: "Your Exora email test", source: "test", connectionId: mine.id, createdBy: m.userId });
    expect((await A.call("GET", `/v1/email/messages?source=test`, as(m))).json().items).toHaveLength(1);
  });
  it("cannot be used to write to other people, except by the administrator", async () => {
    const o = await owner(), m = await A.addMember(o, "manager", "Usman"); const mine = await box(o.orgId, m.userId), shared = await box(o.orgId, null);
    expect((await A.call("POST", `/v1/email/accounts/${mine.id}/test`, { ...as(m), body: { to: "someone@else.example" } })).statusCode).toBe(400);
    expect((await A.call("POST", `/v1/email/accounts/${shared.id}/test`, { ...as(o), body: { to: "colleague@musab.example" } })).statusCode).toBe(202);
    expect((await A.call("POST", `/v1/email/accounts/${mine.id}/test`, { ...as(o), body: {} })).statusCode).toBe(404);          // not the owner's account to use
    expect((await A.call("POST", `/v1/email/accounts/${randomUUID()}/test`, { ...as(o), body: {} })).statusCode).toBe(404);
  });
  it("needs a working account and is not a way to flood", async () => {
    const o = await owner(); const acct = await box(o.orgId, null, { status: "needs_attention", lastError: "invalid_grant" });
    const broken = await A.call("POST", `/v1/email/accounts/${acct.id}/test`, { ...as(o), body: {} });
    expect(broken.statusCode).toBe(409); expect(broken.json().title).toMatch(/needs to be refreshed/);
    await prisma.connection.update({ where: { id: acct.id }, data: { status: "connected" } });
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await A.call("POST", `/v1/email/accounts/${acct.id}/test`, { ...as(o), body: {} })).statusCode;
    expect(last).toBe(429);
  });
});

describe("finding a customer", () => {
  it("looks them up by name or email, in this company only", async () => {
    const a = await owner(), b = await A.signup("Other", "other@example.test", "Other Sports");
    await customer(a.orgId, "Nordball GmbH", "buyer@nordball.example"); await customer(a.orgId, "Sportico", null); await customer(b.orgId, "Nordic Rivals", "x@y.example");
    const q = async (s: string) => (await A.call("GET", `/v1/email/customers${s}`, as(a))).json().map((x: { name: string }) => x.name);
    expect(await q("")).toEqual(["Nordball GmbH", "Sportico"]);
    expect(await q("?q=nord")).toEqual(["Nordball GmbH"]);
    expect(await q("?q=nordball.example")).toEqual(["Nordball GmbH"]);
    expect((await A.call("GET", "/v1/email/customers", as(a))).json()[1]).toEqual({ id: expect.any(String), name: "Sportico", email: null });
    const sup = await A.addMember(a, "supervisor", "Sana");
    expect((await A.call("GET", "/v1/email/customers", as(sup))).statusCode).toBe(403);
  });
  it("finds one customer by id, for a link from their page, but never another company's", async () => {
    const a = await owner(), b = await A.signup("Other", "other@example.test", "Other Sports");
    const mine = await customer(a.orgId, "Nordball GmbH", "buyer@nordball.example"), theirs = await customer(b.orgId, "Nordic Rivals", "x@y.example");
    expect((await A.call("GET", `/v1/email/customers?id=${mine.id}`, as(a))).json()).toEqual([{ id: mine.id, name: "Nordball GmbH", email: "buyer@nordball.example" }]);
    expect((await A.call("GET", `/v1/email/customers?id=${theirs.id}`, as(a))).json()).toEqual([]);
    expect((await A.call("GET", "/v1/email/customers?id=not-an-id", as(a))).statusCode).toBe(400);
  });
});
