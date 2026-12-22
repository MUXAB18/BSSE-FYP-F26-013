import { createServer as createTcp, type Server as TcpServer } from "node:net";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Transporter } from "nodemailer";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeConnectors } from "../src/connectors/fake";
import { liveConnectors, smtpFailure } from "../src/connectors/live";
import { AuthError, PermanentError, RetryLaterError, type ConnectionCtx, type EmailSend } from "../src/connectors/types";
import { parse } from "./mail-util";

/**
 * Gmail, Outlook (Microsoft Graph) and SMTP, against stand-in servers on this machine. They prove OUR requests are shaped as the
 * providers' documents say and that every reply is sorted the way the queue needs (reconnect / try later / give up). They are not
 * Google or Microsoft: nothing here has been run against the real services (that needs real accounts; see docs/EMAIL_INTEGRATION.md).
 */
interface Seen { method: string; path: string; headers: IncomingMessage["headers"]; body: string }
let server: Server, base: string, seen: Seen[], respond: (s: Seen) => [number, object | string, Record<string, string>?];
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      const s = { method: req.method!, path: req.url!, headers: req.headers, body }; seen.push(s);
      const [code, json, headers] = respond(s); res.writeHead(code, { "content-type": "application/json", ...(headers ?? {}) }); res.end(typeof json === "string" ? json : JSON.stringify(json));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { seen = []; respond = () => [200, {}]; });

const ctx = (provider: ConnectionCtx["provider"], secret: Record<string, string>) => {
  const saved: Record<string, string>[] = [];
  const c: ConnectionCtx & { saved: Record<string, string>[] } = { id: "c1", orgId: "o1", provider, externalId: "x", meta: {}, secret, persist: async (s) => { saved.push(s); }, saved };
  return c;
};
const live = (extra = {}) => liveConnectors({
  gmailBase: `${base}/gmail`, userinfoUrl: `${base}/userinfo`, googleTokenBase: base, googleRevokeUrl: `${base}/revoke`,
  microsoftLoginBase: `${base}/login`, microsoftGraphBase: `${base}/graph`,
  redirectUri: "https://api.test/cb", google: { clientId: "G", clientSecret: "GS" }, microsoft: { clientId: "M", clientSecret: "MS", tenant: "organizations" }, ...extra,
});
const mail = (over: Partial<EmailSend> = {}): EmailSend => ({ to: ["buyer@nordball.example"], subject: "Invoice INV-1", text: "Please pay.", html: "<p>Please pay.</p>", key: "msg:1:1", ...over });
const pdf = { filename: "invoice.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-1.4 test") };
const fresh = { accessToken: "AT", refreshToken: "RT", expiresAt: String(Date.now() + 3_600_000), email: "orders@musab.example" };
const stale = { ...fresh, expiresAt: String(Date.now() - 1000) };
const form = (s: Seen) => Object.fromEntries(new URLSearchParams(s.body));

describe("Outlook sign-in", () => {
  const tokenReply = { access_token: "AT1", refresh_token: "RT1", expires_in: 3599, scope: "Mail.Send User.Read openid profile email" };
  it("swaps the code (with the PKCE secret) for tokens at the chosen tenant, then learns the mailbox from Graph", async () => {
    respond = (s) => (s.path.endsWith("/token") ? [200, tokenReply] : [200, { mail: "Orders@Musab.Example", userPrincipalName: "orders@musab.onmicrosoft.com", displayName: "Musab Orders" }]);
    const x = await live().exchange("outlook", "CODE", { codeVerifier: "VERIFIER" });
    expect(x).toMatchObject({ externalId: "orders@musab.example", label: "Outlook: orders@musab.example", secret: { refreshToken: "RT1", accessToken: "AT1", email: "orders@musab.example" }, meta: { email: "orders@musab.example", displayName: "Musab Orders" } });
    expect(x.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 3_000_000);
    expect(seen[0]).toMatchObject({ method: "POST", path: "/login/organizations/oauth2/v2.0/token" });
    expect(form(seen[0]!)).toMatchObject({ grant_type: "authorization_code", code: "CODE", code_verifier: "VERIFIER", client_id: "M", client_secret: "MS", redirect_uri: "https://api.test/cb" });
    expect(form(seen[0]!).scope).toContain("Mail.Send");
    expect(seen[1]!.path).toMatch(/^\/graph\/me\?/);
    expect(seen[1]!.headers.authorization).toBe("Bearer AT1");
  });
  it("uses the personal-account address when Graph has no mail address", async () => {
    respond = (s) => (s.path.endsWith("/token") ? [200, tokenReply] : [200, { mail: null, userPrincipalName: "someone@outlook.com" }]);
    expect((await live().exchange("outlook", "C")).externalId).toBe("someone@outlook.com");
  });
  it("uses its own redirect address when one is set for Microsoft", async () => {
    respond = (s) => (s.path.endsWith("/token") ? [200, tokenReply] : [200, { mail: "a@b.co" }]);
    await live({ microsoft: { clientId: "M", clientSecret: "MS", redirectUri: "https://api.test/ms" } }).exchange("outlook", "C");
    expect(form(seen[0]!).redirect_uri).toBe("https://api.test/ms");
  });
  it("refuses a sign-in that did not give a refresh token, or did not grant Send mail, or has no usable address", async () => {
    respond = () => [200, { access_token: "A", expires_in: 3600, scope: "Mail.Send" }];
    await expect(live().exchange("outlook", "C")).rejects.toThrow(/refresh token/);
    respond = () => [200, { ...tokenReply, scope: "User.Read openid" }];
    await expect(live().exchange("outlook", "C")).rejects.toThrow(/Send mail permission/);
    respond = (s) => (s.path.endsWith("/token") ? [200, tokenReply] : [200, { mail: null, userPrincipalName: "not an address" }]);
    await expect(live().exchange("outlook", "C")).rejects.toThrow(/usable email address/);
  });
  it("a refused or reused code is final", async () => {
    respond = () => [400, { error: "invalid_grant", error_description: "AADSTS70000: The provided value for the code is not valid." }];
    await expect(live().exchange("outlook", "C")).rejects.toBeInstanceOf(PermanentError);
  });
  it("says so when the server has no Microsoft app set up", async () => {
    await expect(liveConnectors({ redirectUri: "https://api.test/cb" }).exchange("outlook", "C")).rejects.toThrow(/not set up/);
  });
});

describe("Outlook sending", () => {
  it("posts one Graph sendMail with every recipient, an HTML body and files, and says there is no message id", async () => {
    respond = () => [202, ""];
    const c = ctx("outlook", fresh);
    const r = await live().sendEmail(c, mail({ to: ["a@x.example", "b@x.example"], cc: ["c@x.example"], bcc: ["d@x.example"], replyTo: "sales@musab.example", attachments: [pdf] }));
    expect(r).toEqual({ id: null });
    expect(seen).toHaveLength(1);                                   // the token was fresh: no refresh call
    expect(seen[0]).toMatchObject({ method: "POST", path: "/graph/me/sendMail" });
    expect(seen[0]!.headers.authorization).toBe("Bearer AT");
    const b = JSON.parse(seen[0]!.body);
    expect(b.saveToSentItems).toBe(true);
    expect(b.message).toMatchObject({
      subject: "Invoice INV-1", body: { contentType: "HTML", content: "<p>Please pay.</p>" },
      toRecipients: [{ emailAddress: { address: "a@x.example" } }, { emailAddress: { address: "b@x.example" } }],
      ccRecipients: [{ emailAddress: { address: "c@x.example" } }], bccRecipients: [{ emailAddress: { address: "d@x.example" } }], replyTo: [{ emailAddress: { address: "sales@musab.example" } }],
    });
    expect(b.message.attachments).toEqual([{ "@odata.type": "#microsoft.graph.fileAttachment", name: "invoice.pdf", contentType: "application/pdf", contentBytes: pdf.content.toString("base64") }]);
  });
  it("leaves out empty cc, bcc and files", async () => {
    respond = () => [202, ""];
    await live().sendEmail(ctx("outlook", fresh), mail());
    const m = JSON.parse(seen[0]!.body).message;
    expect(Object.keys(m).sort()).toEqual(["body", "subject", "toRecipients"]);
  });
  it("refreshes an expired access token first, and saves the new refresh token Microsoft hands out", async () => {
    respond = (s) => (s.path.endsWith("/token") ? [200, { access_token: "AT2", refresh_token: "RT2", expires_in: 3600 }] : [202, ""]);
    const c = ctx("outlook", stale);
    await live().sendEmail(c, mail());
    expect(seen[0]).toMatchObject({ path: "/login/organizations/oauth2/v2.0/token" });
    expect(form(seen[0]!)).toMatchObject({ grant_type: "refresh_token", refresh_token: "RT" });
    expect(seen[1]!.headers.authorization).toBe("Bearer AT2");
    expect(c.saved).toHaveLength(1);
    expect(c.saved[0]).toMatchObject({ accessToken: "AT2", refreshToken: "RT2", email: "orders@musab.example" });
  });
  it("keeps the old refresh token when Microsoft does not send a new one", async () => {
    respond = (s) => (s.path.endsWith("/token") ? [200, { access_token: "AT2", expires_in: 3600 }] : [202, ""]);
    const c = ctx("outlook", stale);
    await live().sendEmail(c, mail());
    expect(c.saved[0]!.refreshToken).toBe("RT");
  });

  describe("when Microsoft says no", () => {
    const send = () => live().sendEmail(ctx("outlook", fresh), mail());
    const graph = (status: number, code: string, headers?: Record<string, string>) => { respond = () => [status, { error: { code, message: `${code} detail` } }, headers]; };
    it("an expired or refused token means reconnect", async () => {
      graph(401, "InvalidAuthenticationToken"); await expect(send()).rejects.toBeInstanceOf(AuthError);
    });
    it("a missing permission (403) means reconnect and accept it", async () => {
      graph(403, "ErrorAccessDenied"); await expect(send()).rejects.toThrow(AuthError);
      graph(403, "Authorization_RequestDenied"); await expect(send()).rejects.toBeInstanceOf(AuthError);
    });
    it("a mailbox that cannot send is final but is not a reconnect", async () => {
      graph(404, "MailboxNotEnabledForRESTAPI");
      const e = await send().catch((x) => x);
      expect(e).toBeInstanceOf(PermanentError); expect(e).not.toBeInstanceOf(AuthError); expect(e.message).toMatch(/no mailbox/);
    });
    it("a throttle waits, for as long as Microsoft said", async () => {
      graph(429, "TooManyRequests", { "retry-after": "7" });
      const e = await send().catch((x) => x);
      expect(e).toBeInstanceOf(RetryLaterError); expect(e.retryAfterMs).toBe(7000); expect(e).not.toBeInstanceOf(PermanentError);
    });
    it("a quota error that Graph sends as 4xx still waits", async () => {
      graph(400, "ErrorQuotaExceeded"); await expect(send()).rejects.toBeInstanceOf(RetryLaterError);
    });
    it("a server error tries again, a bad request does not", async () => {
      graph(503, "ServiceNotAvailable"); await expect(send()).rejects.toBeInstanceOf(RetryLaterError);
      graph(400, "ErrorInvalidRecipients"); await expect(send()).rejects.toBeInstanceOf(PermanentError);
      graph(413, "ErrorMessageSizeExceeded"); await expect(send()).rejects.toBeInstanceOf(PermanentError);
    });
    it("caps an absurd wait at an hour", async () => {
      graph(429, "TooManyRequests", { "retry-after": "999999" });
      expect((await send().catch((x) => x)).retryAfterMs).toBe(3_600_000);
    });
  });

  describe("when the sign-in cannot be renewed", () => {
    const send = () => live().sendEmail(ctx("outlook", stale), mail());
    it("an expired, revoked or unapproved sign-in means reconnect", async () => {
      respond = () => [400, { error: "invalid_grant", error_description: "AADSTS700082: The refresh token has expired due to inactivity." }];
      await expect(send()).rejects.toBeInstanceOf(AuthError);
      respond = () => [400, { error: "interaction_required", error_description: "AADSTS50076: MFA needed" }];
      await expect(send()).rejects.toBeInstanceOf(AuthError);
    });
    it("our own app secret being wrong is not the person's to fix", async () => {
      respond = () => [401, { error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided." }];
      const e = await send().catch((x) => x);
      expect(e).toBeInstanceOf(PermanentError); expect(e).not.toBeInstanceOf(AuthError); expect(e.message).toMatch(/administrator/);
    });
    it("Microsoft being down tries again", async () => {
      respond = () => [500, { error: "server_error" }];
      await expect(send()).rejects.toBeInstanceOf(RetryLaterError);
    });
    it("a server without Microsoft set up refuses", async () => {
      await expect(liveConnectors({}).sendEmail(ctx("outlook", stale), mail())).rejects.toThrow(/not set up/);
    });
  });

  it("checks the mailbox by refreshing if needed and asking Graph who it is", async () => {
    respond = () => [200, { mail: "orders@musab.example" }];
    expect((await live().check(ctx("outlook", fresh))).meta).toEqual({ email: "orders@musab.example" });
    expect(seen[0]!.path).toMatch(/^\/graph\/me\?/);
  });
  it("the older one-recipient send goes the same way for an Outlook account", async () => {
    respond = () => [202, ""];
    const r = await live().send(ctx("outlook", fresh), { to: "buyer@nordball.example", text: "Lot 3 is packed.\n\nThanks", key: "k-legacy", email: { subject: "Lot 3", fromName: "Musab" } });
    expect(r.id).toMatch(/^outlook-/);
    expect(JSON.parse(seen[0]!.body).message).toMatchObject({ subject: "Lot 3", toRecipients: [{ emailAddress: { address: "buyer@nordball.example" } }] });
  });
});

describe("Gmail sending (several recipients and files)", () => {
  it("sends one message to every recipient, with the sender's name, both bodies and the file", async () => {
    respond = () => [200, { id: "gm-1" }];
    const r = await live().sendEmail(ctx("gmail", fresh), mail({ to: ["a@x.example", "b@x.example"], cc: ["c@x.example"], bcc: ["d@x.example"], replyTo: "sales@musab.example", fromName: "Musab Industries", attachments: [pdf] }));
    expect(r).toEqual({ id: "gm-1" });
    expect(seen[0]).toMatchObject({ method: "POST", path: "/gmail/users/me/messages/send" });
    const raw = Buffer.from(JSON.parse(seen[0]!.body).raw, "base64url").toString("utf8");
    const { headers, parts } = parse(raw);
    expect(headers.to).toBe("a@x.example, b@x.example"); expect(headers.cc).toBe("c@x.example"); expect(headers["reply-to"]).toBe("sales@musab.example");
    expect(headers.from).toContain("orders@musab.example"); expect(headers.from).toContain("Musab Industries");
    expect(parts.find((p) => p.type === "text/plain")!.body).toContain("Please pay.");
    expect(parts.find((p) => p.type === "text/html")!.body).toContain("<p>Please pay.</p>");
    expect(parts.find((p) => p.filename)!.filename).toBe("invoice.pdf");
  });
  it("gives the same Message-ID to the same message, so a repeat is recognisable as one", async () => {
    respond = () => [200, { id: "x" }];
    await live().sendEmail(ctx("gmail", fresh), mail({ key: "same" })); await live().sendEmail(ctx("gmail", fresh), mail({ key: "same" })); await live().sendEmail(ctx("gmail", fresh), mail({ key: "other" }));
    const id = (i: number) => parse(Buffer.from(JSON.parse(seen[i]!.body).raw, "base64url").toString("utf8")).headers["message-id"];
    expect(id(0)).toBe(id(1)); expect(id(0)).not.toBe(id(2));
  });
  it("sorts Google's answers", async () => {
    const send = () => live().sendEmail(ctx("gmail", fresh), mail());
    respond = () => [401, { error: { message: "Invalid Credentials" } }]; await expect(send()).rejects.toBeInstanceOf(AuthError);
    respond = () => [403, { error: { message: "Request had insufficient authentication scopes." } }]; await expect(send()).rejects.toBeInstanceOf(AuthError);
    respond = () => [403, { error: { message: "User-rate limit exceeded." } }]; const slow = await send().catch((e) => e);
    expect(slow).toBeInstanceOf(RetryLaterError); expect(slow).not.toBeInstanceOf(PermanentError);
    respond = () => [429, { error: { message: "Too many" } }, { "retry-after": "30" }]; expect((await send().catch((e) => e)).retryAfterMs).toBe(30_000);
    respond = () => [400, { error: { message: "Invalid To header" } }]; await expect(send()).rejects.toBeInstanceOf(PermanentError);
    respond = () => [503, { error: { message: "Backend Error" } }]; await expect(send()).rejects.toBeInstanceOf(RetryLaterError);
  });
});

describe("what is refused before anything is sent (every provider)", () => {
  const gmail = ctx("gmail", fresh), outlook = ctx("outlook", fresh), smtp = ctx("email_smtp", { host: "h", port: "587", user: "u", pass: "p", from: "a@b.co" });
  const all = [["gmail", gmail], ["outlook", outlook], ["email_smtp", smtp]] as const;
  const mem = () => ({ sendMail: async () => ({ messageId: "<m@x>" }), verify: async () => true }) as unknown as Transporter;
  const c = () => live({ smtp: mem });
  for (const [name, conn] of all) {
    it(`${name}: a bad address, header injection, no subject, too many recipients, a program as a file`, async () => {
      const refuse = (m: EmailSend) => expect(c().sendEmail(conn, m)).rejects.toBeInstanceOf(PermanentError);
      await refuse(mail({ to: ["not-an-email"] }));
      await refuse(mail({ to: ["a@b.co\r\nBcc: evil@x.example"] }));
      await refuse(mail({ cc: ["a b@x.example"] }));
      await refuse(mail({ subject: "  \r\n " }));
      await refuse(mail({ to: [] }));
      await refuse(mail({ to: Array.from({ length: 51 }, (_, i) => `u${i}@x.example`) }));
      await refuse(mail({ attachments: [{ filename: "setup.exe", contentType: "application/x-msdownload", content: Buffer.from("MZ") }] }));
      await refuse(mail({ attachments: [{ filename: "../etc/passwd.pdf", contentType: "application/pdf", content: Buffer.from("x") }] }));
      await refuse(mail({ attachments: Array.from({ length: 6 }, () => pdf) }));
      expect(seen).toHaveLength(0);                                  // nothing reached a provider
    });
  }
  it("outlook: files over its smaller limit", async () => {
    await expect(c().sendEmail(outlook, mail({ attachments: [{ ...pdf, content: Buffer.alloc(2.6 * 1024 * 1024) }] }))).rejects.toThrow(/over 2\.5 MB/);
  });
  it("a provider that cannot send email says so", async () => {
    await expect(c().sendEmail(ctx("telegram_bot", { botToken: "1:a" }), mail())).rejects.toThrow(/cannot send email/);
  });
});

describe("SMTP sending", () => {
  const secret = { host: "smtp.musab.example", port: "587", security: "starttls", user: "u", pass: "p", from: "Musab Industries <orders@musab.example>" };
  const capture = (reply: (o: Record<string, any>) => object | Error = () => ({})) => {
    const sent: Record<string, any>[] = [];
    const t = { sendMail: async (o: Record<string, any>) => { sent.push(o); const r = reply(o); if (r instanceof Error) throw r; return { messageId: o.messageId, accepted: [...o.to], rejected: [], ...r }; }, verify: async () => true } as unknown as Transporter;
    return { sent, c: live({ smtp: () => t }) };
  };
  it("hands the mail server every recipient, the files and a Message-ID made from the key", async () => {
    const { sent, c } = capture();
    const r = await c.sendEmail(ctx("email_smtp", secret), mail({ to: ["a@x.example"], cc: ["c@x.example"], bcc: ["d@x.example"], replyTo: "s@musab.example", fromName: "Musab", attachments: [pdf] }));
    expect(r.id).toMatch(/^<[0-9a-f]{32}@musab\.example>$/); expect(r.warning).toBeUndefined();
    expect(sent[0]).toMatchObject({ from: { name: "Musab", address: "orders@musab.example" }, to: ["a@x.example"], cc: ["c@x.example"], bcc: ["d@x.example"], replyTo: "s@musab.example", subject: "Invoice INV-1", text: "Please pay.", html: "<p>Please pay.</p>" });
    expect(sent[0]!.attachments).toEqual([{ filename: "invoice.pdf", contentType: "application/pdf", content: pdf.content }]);
    expect(sent[0]!.headers).toEqual({ "X-Exora-Key": "msg:1:1" });
  });
  it("uses the plain address when the account was saved as \"Name <address>\" and no name is given", async () => {
    const { sent, c } = capture();
    await c.sendEmail(ctx("email_smtp", secret), mail());
    expect(sent[0]!.from).toBe("orders@musab.example");
  });
  it("keeps the same Message-ID for a repeat of the same message", async () => {
    const { c } = capture();
    const a = await c.sendEmail(ctx("email_smtp", secret), mail({ key: "k1" })), b = await c.sendEmail(ctx("email_smtp", secret), mail({ key: "k1" }));
    expect(a.id).toBe(b.id);
  });
  it("calls it accepted but warns when the server turned some recipients away, and refuses when it turned away all", async () => {
    const some = capture(() => ({ accepted: ["a@x.example"], rejected: ["b@x.example"] }));
    expect((await some.c.sendEmail(ctx("email_smtp", secret), mail({ to: ["a@x.example", "b@x.example"] }))).warning).toBe("The mail server turned away 1 of 2 recipients.");
    const none = capture(() => ({ accepted: [], rejected: ["a@x.example"] }));
    await expect(none.c.sendEmail(ctx("email_smtp", secret), mail({ to: ["a@x.example"] }))).rejects.toBeInstanceOf(PermanentError);
  });

  describe("sorting what a mail server says", () => {
    const e = (props: object) => Object.assign(new Error("server said something"), props);
    it("a refused login means reconnect", () => {
      for (const p of [{ code: "EAUTH", responseCode: 535 }, { responseCode: 535 }, { responseCode: 534 }, { responseCode: 530 }]) expect(smtpFailure(e(p))).toBeInstanceOf(AuthError);
    });
    it("a certificate it cannot trust, a refused message and bad recipients are final", () => {
      for (const p of [{ code: "ESOCKET", message: "self-signed certificate" }, { code: "CERT_HAS_EXPIRED" }, { code: "EENVELOPE" }, { responseCode: 550 }, { responseCode: 552 }, { responseCode: 554 }]) {
        const f = smtpFailure(e(p)); expect(f).toBeInstanceOf(PermanentError); expect(f).not.toBeInstanceOf(AuthError);
      }
    });
    it("a secure connection that cannot be made is a setting to fix, not a blip", () => {
      for (const p of [{ code: "ESOCKET", message: "error:0A00010B:SSL routines:ssl3_get_record:wrong version number" }, { command: "STARTTLS", responseCode: 502 }]) {
        const f = smtpFailure(e(p)); expect(f).toBeInstanceOf(PermanentError); expect(f.message).toMatch(/secure \(TLS\) connection/);
      }
    });
    it("a busy server or a bad connection tries again", () => {
      for (const p of [{ responseCode: 421 }, { responseCode: 451 }, { code: "ECONNECTION" }, { code: "ETIMEDOUT" }, { code: "ESOCKET" }, {}]) expect(smtpFailure(e(p))).toBeInstanceOf(RetryLaterError);
    });
    it("passes our own errors through and never repeats a password", () => {
      const own = new PermanentError("x"); expect(smtpFailure(own)).toBe(own);
      expect(smtpFailure(e({ code: "EAUTH", response: "535 5.7.8 Authentication failed" })).message).not.toMatch(/hunter2/);
    });
    it("send() sorts them", async () => {
      const bad = capture(() => e({ code: "EAUTH", responseCode: 535 }));
      await expect(bad.c.sendEmail(ctx("email_smtp", secret), mail())).rejects.toBeInstanceOf(AuthError);
      const down = capture(() => e({ code: "ECONNECTION" }));
      await expect(down.c.sendEmail(ctx("email_smtp", secret), mail())).rejects.toBeInstanceOf(RetryLaterError);
    });
  });
});

describe("SMTP: which server it will talk to", () => {
  const secret = { host: "mail.customer.example", port: "587", security: "starttls", user: "u", pass: "p", from: "a@customer.example" };
  const noInject = (resolve: (h: string) => Promise<{ address: string; family?: number }[]>, extra = {}) => liveConnectors({ resolve, ...extra });

  it("refuses a name that leads to a private address, for sending and for the check", async () => {
    for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "192.168.1.9", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
      const c = noInject(async () => [{ address, family: address.includes(":") ? 6 : 4 }]);
      await expect(c.sendEmail(ctx("email_smtp", secret), mail())).rejects.toThrow(/private network/);
      await expect(c.check(ctx("email_smtp", secret))).rejects.toThrow(/private network/);
    }
  });
  it("refuses a name when any one of its addresses is private (a name can have several)", async () => {
    const c = noInject(async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.1.1.1", family: 4 }]);
    await expect(c.sendEmail(ctx("email_smtp", secret), mail())).rejects.toThrow(/private network/);
  });
  it("refuses a bare private address", async () => {
    await expect(noInject(async () => []).sendEmail(ctx("email_smtp", { ...secret, host: "192.168.0.10" }), mail())).rejects.toThrow(/private network/);
  });
  it("refuses a name that does not exist", async () => {
    const c = noInject(async () => { throw new Error("ENOTFOUND"); });
    await expect(c.sendEmail(ctx("email_smtp", secret), mail())).rejects.toThrow(/Could not find the mail server/);
  });

  describe("against a mail server on this machine (development switch on)", () => {
    let tcp: TcpServer, port: number, talk: string[], offerStartTls = false;
    beforeAll(async () => {
      tcp = createTcp((sock) => {
        let data = false, buf = "";
        sock.write("220 test ESMTP\r\n");
        sock.on("data", (d) => {
          buf += d.toString();
          for (let i = buf.indexOf("\r\n"); i >= 0; i = buf.indexOf("\r\n")) {
            const line = buf.slice(0, i); buf = buf.slice(i + 2); talk.push(line);
            if (data) { if (line === ".") { data = false; sock.write("250 queued\r\n"); } continue; }
            const v = line.toUpperCase();
            if (v.startsWith("EHLO")) sock.write(`250-test\r\n${offerStartTls ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN LOGIN\r\n`);
            else if (v.startsWith("STARTTLS")) sock.write("502 5.5.1 STARTTLS not supported\r\n");
            else if (v.startsWith("AUTH")) sock.write("235 ok\r\n");
            else if (v.startsWith("DATA")) { data = true; sock.write("354 go\r\n"); }
            else if (v.startsWith("QUIT")) { sock.write("221 bye\r\n"); sock.end(); }
            else sock.write("250 ok\r\n");
          }
        });
      });
      await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
      port = (tcp.address() as AddressInfo).port;
    });
    afterAll(() => new Promise((r) => tcp.close(r)));
    beforeEach(() => { talk = []; offerStartTls = false; });
    const local = (extra = {}) => noInject(async () => [{ address: "127.0.0.1", family: 4 }], { allowPrivateSmtp: true, ...extra });

    it("sends over the address it checked, by the name it was given", async () => {
      const r = await local().sendEmail(ctx("email_smtp", { ...secret, port: String(port), security: "ssl_off_for_test", from: "orders@customer.example" } as never), mail({ to: ["buyer@nordball.example"] }));
      // (security is neither ssl nor starttls here, so the connection is plain: that is only how a stand-in server can be reached)
      expect(r.id).toMatch(/^<[0-9a-f]{32}@customer\.example>$/);
      expect(talk.some((l) => /^RCPT TO:<buyer@nordball\.example>/i.test(l))).toBe(true);
      expect(talk.some((l) => /^MAIL FROM:<orders@customer\.example>/i.test(l))).toBe(true);
    });
    it("never sends in the clear when the account says starttls and the server will not upgrade", async () => {
      const e = await local().sendEmail(ctx("email_smtp", { ...secret, port: String(port), security: "starttls" }), mail()).catch((x) => x);
      expect(e).toBeInstanceOf(PermanentError);                                              // settings to fix, so it is not retried
      expect(e.message).toMatch(/secure \(TLS\) connection/);
      expect(talk.some((l) => /^(AUTH|MAIL FROM|RCPT TO|DATA)/i.test(l))).toBe(false);    // the password and the message never went over the wire
    });
    it("checking an account that cannot upgrade to TLS reports it plainly and does not retry forever", async () => {
      const e = await local().check(ctx("email_smtp", { ...secret, port: String(port), security: "starttls" })).catch((x) => x);
      expect(e).toBeInstanceOf(PermanentError);
    });
  });
});

describe("revoking a saved sign-in", () => {
  it("asks Google to forget a Gmail refresh token", async () => {
    await live().revoke("gmail", { accessToken: "AT", refreshToken: "RT" });
    expect(seen[0]).toMatchObject({ method: "POST", path: "/revoke" });
    expect(form(seen[0]!)).toEqual({ token: "RT" });
  });
  it("is not an error when Google says the token is already gone, but a network or server fault is retried", async () => {
    respond = () => [400, { error: "invalid_token", error_description: "Token expired or revoked" }];
    await expect(live().revoke("gmail", { refreshToken: "RT" })).resolves.toBeUndefined();
    respond = () => [500, { error: "backend" }];
    await expect(live().revoke("gmail", { refreshToken: "RT" })).rejects.toBeInstanceOf(RetryLaterError);
  });
  it("makes no call for Outlook, SMTP or an account with no token (Microsoft has no per-token revoke)", async () => {
    await live().revoke("outlook", { refreshToken: "RT" }); await live().revoke("email_smtp", { pass: "p" }); await live().revoke("gmail", {});
    expect(seen).toHaveLength(0);
  });
});

describe("the stand-in connectors used in development", () => {
  it("record an email, honour the same key once, and turn away a recipient containing 'reject'", async () => {
    const f = fakeConnectors(), c = ctx("outlook", { accessToken: "a" });
    const a = await f.sendEmail(c, mail({ attachments: [pdf] })), b = await f.sendEmail(c, mail());
    expect(a).toEqual(b); expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ kind: "sendEmail", args: { subject: "Invoice INV-1", attachments: [{ filename: "invoice.pdf", bytes: pdf.content.length }] } });
    await expect(f.sendEmail(c, mail({ to: ["reject@x.example"], key: "k2" }))).rejects.toBeInstanceOf(PermanentError);
  });
  it("simulate a slow provider once, and a partial acceptance", async () => {
    const f = fakeConnectors(), c = ctx("gmail", { accessToken: "a" });
    const e = await f.sendEmail(c, mail({ to: ["slow@x.example"], key: "s" })).catch((x) => x);
    expect(e).toBeInstanceOf(RetryLaterError); expect(e.retryAfterMs).toBe(30_000);
    expect((await f.sendEmail(c, mail({ to: ["slow@x.example"], key: "s" }))).id).toMatch(/^fake-/);
    expect((await f.sendEmail(c, mail({ to: ["partial@x.example"], key: "p" }))).warning).toBeDefined();
  });
  it("sign in as a mailbox named after the code, and record what they revoked", async () => {
    const f = fakeConnectors();
    expect((await f.exchange("outlook", "Ana-123", { codeVerifier: "v" })).externalId).toBe("ana123@outlook.fake.example");
    await f.revoke("gmail", { refreshToken: "r" });
    expect(f.revoked).toEqual([{ provider: "gmail", secret: { refreshToken: "r" } }]);
  });
});
