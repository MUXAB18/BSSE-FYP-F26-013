import { describe, expect, it } from "vitest";
import { ADMIN_ONLY_PERMISSIONS } from "./admin";
import { PROVIDERS, PROVIDER_CATALOG } from "./automation";
import { attachmentProblem, bulkEmailBody, defaultSmtpSecurity, EMAIL_LIMITS, EMAIL_PROVIDERS, isEmailProvider, sendEmailBody, smtpAccountBody, templateBody, TEMPLATE_VARIABLES, templatePreviewBody } from "./email";
import { can, PERMISSIONS } from "./permissions";

const id = "3f2b8c1e-6a1d-4e0e-9a55-1d2f3a4b5c6d";

describe("email providers", () => {
  it("are all linked-account providers with a catalog entry, and the catalog says how much each may send a day", () => {
    for (const p of EMAIL_PROVIDERS) { expect(PROVIDERS).toContain(p); expect(PROVIDER_CATALOG[p].can).toContain("send_message"); expect(PROVIDER_CATALOG[p].dailyLimit).toBeGreaterThan(0); }
    expect(isEmailProvider("gmail")).toBe(true); expect(isEmailProvider("telegram_bot")).toBe(false);
  });
  it("includes Outlook as a sign-in provider that asks for nothing but sending", () => {
    expect(PROVIDER_CATALOG.outlook).toMatchObject({ auth: "oauth", can: ["send_message"], dailyLimit: 300 });
  });
});

describe("email permissions", () => {
  it("owners hold all of them; managers do the everyday work but not the company-wide control", () => {
    const email = PERMISSIONS.filter((p) => p.startsWith("email."));
    expect([...email].sort()).toEqual(["email.accounts", "email.manage", "email.read", "email.rules", "email.send", "email.templates"]);
    for (const p of email) expect(can("owner", p)).toBe(true);
    for (const p of email.filter((x) => x !== "email.manage")) expect(can("manager", p)).toBe(true);
    expect(can("manager", "email.manage")).toBe(false);
  });
  it("are held by nobody on the shop floor or outside the company", () => {
    for (const role of ["supervisor", "worker", "vendor_admin", "vendor_worker", "buyer_admin", "buyer_viewer", "qc_agent", "platform_admin"] as const) for (const p of PERMISSIONS.filter((x) => x.startsWith("email."))) expect(can(role, p)).toBe(false);
  });
  it("are not on the administrator-only list: a company owner may send email without being the automation administrator", () => {
    for (const p of PERMISSIONS.filter((x) => x.startsWith("email."))) expect(ADMIN_ONLY_PERMISSIONS.has(p)).toBe(false);
  });
});

describe("smtp account", () => {
  const ok = { label: "Orders mailbox", host: "SMTP.Example.com", port: 587, security: "starttls", user: "orders", pass: "s3cret", from: "Orders@Example.com" };
  it("accepts a normal setup and tidies the host and address", () => {
    expect(smtpAccountBody.parse(ok)).toMatchObject({ host: "smtp.example.com", from: "orders@example.com", scope: "personal" });
  });
  it.each([
    ["an ip address", { host: "10.0.0.5" }], ["a host with a path", { host: "smtp.example.com/x" }], ["a host with a port inside", { host: "smtp.example.com:25" }],
    ["a port that is not a mail port", { port: 6379 }], ["a port that is not whole", { port: 587.5 }],
    ["no tls choice", { security: "none" }], ["an empty password", { pass: "" }], ["a bad from address", { from: "not-an-address" }],
    ["an unknown field", { oops: 1 }],
  ])("refuses %s", (_n, bad) => { expect(smtpAccountBody.safeParse({ ...ok, ...bad }).success).toBe(false); });
  it("chooses implicit TLS on the ssl ports and a required upgrade elsewhere", () => {
    expect(defaultSmtpSecurity(465)).toBe("ssl"); expect(defaultSmtpSecurity(587)).toBe("starttls"); expect(defaultSmtpSecurity(25)).toBe("starttls");
  });
});

describe("sending an email", () => {
  const base = { to: ["a@example.com"], subject: "Hi", bodyText: "Hello" };
  it("needs a subject and a body, or a template", () => {
    expect(sendEmailBody.safeParse(base).success).toBe(true);
    expect(sendEmailBody.safeParse({ to: ["a@example.com"], templateId: id }).success).toBe(true);
    expect(sendEmailBody.safeParse({ to: ["a@example.com"], subject: "Hi" }).success).toBe(false);
    expect(sendEmailBody.safeParse({ to: ["a@example.com"], bodyText: "Hello" }).success).toBe(false);
  });
  it("needs at least one recipient and at most fifty in all", () => {
    expect(sendEmailBody.safeParse({ ...base, to: [] }).success).toBe(false);
    const many = (n: number) => Array.from({ length: n }, (_, i) => `u${i}@example.com`);
    expect(sendEmailBody.safeParse({ ...base, to: many(30), cc: many(20) }).success).toBe(true);
    expect(sendEmailBody.safeParse({ ...base, to: many(30), cc: many(21) }).success).toBe(false);
  });
  it("lowercases and checks addresses, and refuses one that tries to add a header", () => {
    expect(sendEmailBody.parse({ ...base, to: ["Buyer@Example.COM"] }).to).toEqual(["buyer@example.com"]);
    for (const bad of ["a@example.com\r\nBcc: x@example.com", "a b@example.com", "<a@example.com>", "a@example.com,b@example.com"]) expect(sendEmailBody.safeParse({ ...base, to: [bad] }).success).toBe(false);
  });
  it("refuses unknown fields, so a typo is not silently ignored", () => { expect(sendEmailBody.safeParse({ ...base, subjct: "x" }).success).toBe(false); });
  it("refuses an idempotency key that is too short or has odd characters", () => {
    expect(sendEmailBody.safeParse({ ...base, idempotencyKey: "short" }).success).toBe(false);
    expect(sendEmailBody.safeParse({ ...base, idempotencyKey: "has space in it" }).success).toBe(false);
    expect(sendEmailBody.safeParse({ ...base, idempotencyKey: "compose:2026-12-22:abc123" }).success).toBe(true);
  });
  it("takes at most five attachments", () => {
    const a = { filename: "a.pdf", contentType: "application/pdf", contentBase64: "AAAA" };
    expect(sendEmailBody.safeParse({ ...base, attachments: Array(5).fill(a) }).success).toBe(true);
    expect(sendEmailBody.safeParse({ ...base, attachments: Array(6).fill(a) }).success).toBe(false);
  });
  it("takes variable values only under names that could be variables", () => {
    expect(sendEmailBody.safeParse({ ...base, variables: { order_code: "EX-1" } }).success).toBe(true);
    expect(sendEmailBody.safeParse({ ...base, variables: { "Order Code": "EX-1" } }).success).toBe(false);
  });
});

describe("bulk email", () => {
  it("takes a template and up to 200 recipients, and no attachments", () => {
    const r = (n: number) => Array.from({ length: n }, (_, i) => ({ to: `u${i}@example.com` }));
    expect(bulkEmailBody.safeParse({ templateId: id, recipients: r(200) }).success).toBe(true);
    expect(bulkEmailBody.safeParse({ templateId: id, recipients: r(201) }).success).toBe(false);
    expect(bulkEmailBody.safeParse({ templateId: id, recipients: [] }).success).toBe(false);
    expect(bulkEmailBody.safeParse({ templateId: id, recipients: r(1), attachments: [] }).success).toBe(false);
  });
});

describe("templates", () => {
  it("need a name, a subject and a body; the text part is optional", () => {
    expect(templateBody.safeParse({ name: "Invoice", subject: "s", bodyHtml: "<p>x</p>" }).success).toBe(true);
    expect(templateBody.safeParse({ name: "", subject: "s", bodyHtml: "<p>x</p>" }).success).toBe(false);
  });
  it("can be previewed from an id or from text on screen, but not from nothing", () => {
    expect(templatePreviewBody.safeParse({ templateId: id }).success).toBe(true);
    expect(templatePreviewBody.safeParse({ subject: "s", bodyHtml: "<p>x</p>" }).success).toBe(true);
    expect(templatePreviewBody.safeParse({ subject: "s" }).success).toBe(false);
  });
  it("offer a closed list of variables, each with a sample, and the ones the request named", () => {
    const names = TEMPLATE_VARIABLES.map((v) => v.name);
    for (const n of ["customer_name", "customer_email", "company_name", "invoice_number", "invoice_amount", "order_status", "order_date"]) expect(names).toContain(n);
    for (const v of TEMPLATE_VARIABLES) { expect(v.sample.length).toBeGreaterThan(0); expect(v.name).toMatch(/^[a-z][a-z0-9_]*$/); }
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("attachments", () => {
  const ok = { filename: "invoice.pdf", contentType: "application/pdf", size: 1000 };
  it("accepts the usual office files and images", () => {
    expect(attachmentProblem(ok)).toBeNull();
    expect(attachmentProblem({ filename: "photo.JPG", contentType: "image/jpeg", size: 5 })).toBeNull();
    expect(attachmentProblem({ filename: "sheet.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 5 })).toBeNull();
  });
  it.each([
    ["a program", { filename: "setup.exe", contentType: "application/x-msdownload" }],
    ["a script", { filename: "run.js", contentType: "text/javascript" }],
    ["html", { filename: "page.html", contentType: "text/html" }],
    ["an archive", { filename: "all.zip", contentType: "application/zip" }],
    ["a program renamed to .pdf with an honest type", { filename: "setup.pdf.exe", contentType: "application/pdf" }],
    ["a file whose ending does not match its type", { filename: "photo.exe", contentType: "image/png" }],
    ["a path in the name", { filename: "../../etc/passwd.pdf", contentType: "application/pdf" }],
    ["a hidden file", { filename: ".env.pdf", contentType: "application/pdf" }],
    ["a name with a slash", { filename: "a/b.pdf", contentType: "application/pdf" }],
    ["a name with a line break", { filename: "a\r\nb.pdf", contentType: "application/pdf" }],
    ["an empty file", { filename: "a.pdf", contentType: "application/pdf", size: 0 }],
    ["a very long name", { filename: `${"a".repeat(120)}.pdf`, contentType: "application/pdf" }],
  ])("refuses %s", (_n, over) => { expect(attachmentProblem({ ...ok, ...over })).toEqual(expect.any(String)); });
  it("states the size limit the screens and the API share", () => { expect(EMAIL_LIMITS.attachmentBytes).toBe(3 * 1024 * 1024); });
});

describe("email rules in the shared contract", () => {
  it("offer only events something raises today, and say which carry the customer's email address", async () => {
    const { RULE_EVENTS, ruleBody, eventVariables } = await import("./email");
    expect(RULE_EVENTS.filter((e) => e.available).map((e) => e.topic).sort()).toEqual(["delivery.delivered", "delivery.failed", "report.approved"]);
    expect(RULE_EVENTS.find((e) => e.topic === "report.approved")).toMatchObject({ toCustomer: true });
    expect(RULE_EVENTS.find((e) => e.topic === "delivery.failed")).toMatchObject({ toCustomer: false });
    expect(eventVariables(["customer.name", "trackingUrl"]).sort()).toEqual(["company_name", "customer_name", "sender_name", "today", "tracking_url"]);
    const ok = { name: "n", event: "report.approved", templateId: "11111111-1111-4111-8111-111111111111", accountId: "22222222-2222-4222-8222-222222222222" };
    expect(ruleBody.parse(ok)).toMatchObject({ to: "customer", enabled: true });
    expect(ruleBody.safeParse({ ...ok, event: "order.status_changed" }).success).toBe(false);     // not available yet
    expect(ruleBody.safeParse({ ...ok, event: "webhook.received" }).success).toBe(false);
    expect(ruleBody.safeParse({ ...ok, to: "someone" }).success).toBe(false);
    expect(ruleBody.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});
