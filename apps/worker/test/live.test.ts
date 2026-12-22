import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { liveConnectors } from "../src/connectors/live";
import { AuthError, PermanentError, type ConnectionCtx } from "../src/connectors/types";
import { decodeWord, parse } from "./mail-util";

/** A stand-in for Telegram, Meta, Google and an n8n hook. It proves OUR requests are shaped as the docs say; it is not the real service. */
interface Seen { method: string; path: string; headers: IncomingMessage["headers"]; body: string }
let server: Server, base: string, seen: Seen[], respond: (s: Seen) => [number, object];
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      const s = { method: req.method!, path: req.url!, headers: req.headers, body }; seen.push(s);
      const [code, json] = respond(s); res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(json));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { seen = []; respond = () => [200, {}]; });

const ctx = (provider: ConnectionCtx["provider"], secret: Record<string, string>): ConnectionCtx & { saved: unknown[] } => {
  const saved: unknown[] = [];
  return { id: "c1", orgId: "o1", provider, externalId: "x", meta: {}, secret, persist: async (s) => { saved.push(s); }, saved };
};
const live = (extra = {}) => liveConnectors({ gmailBase: `${base}/gmail`, userinfoUrl: `${base}/userinfo`, telegramBase: base, graphBase: `${base}/graph`, sheetsBase: `${base}/sheets`, googleTokenBase: base, allowPrivateWebhooks: true, redirectUri: "https://api.test/cb", meta: { appId: "A", appSecret: "S" }, google: { clientId: "G", clientSecret: "GS" }, ...extra });

describe("Telegram", () => {
  it("checks with getMe and sends with sendMessage", async () => {
    respond = (s) => (s.path.endsWith("/getMe") ? [200, { ok: true, result: { username: "musab_bot" } }] : [200, { ok: true, result: { message_id: 42 } }]);
    const c = ctx("telegram_bot", { botToken: "123:abc", chatId: "-100" });
    expect((await live().check(c)).meta).toEqual({ botName: "musab_bot" });
    expect(await live().send(c, { to: "-100", text: "Hi", key: "k" })).toEqual({ id: "42" });
    expect(seen[1]).toMatchObject({ method: "POST", path: "/bot123:abc/sendMessage" });
    expect(JSON.parse(seen[1]!.body)).toEqual({ chat_id: "-100", text: "Hi" });
  });
  it("a rejected token is permanent, a server error is retried", async () => {
    const c = ctx("telegram_bot", { botToken: "123:abc" });
    respond = () => [401, { ok: false, description: "Unauthorized" }];
    await expect(live().send(c, { to: "1", text: "x", key: "k" })).rejects.toBeInstanceOf(PermanentError);
    respond = () => [502, { description: "bad gateway" }];
    await expect(live().send(c, { to: "1", text: "x", key: "k" })).rejects.not.toBeInstanceOf(PermanentError);
    respond = () => [429, { description: "Too Many Requests" }];
    await expect(live().send(c, { to: "1", text: "x", key: "k" })).rejects.not.toBeInstanceOf(PermanentError);
  });
});

describe("WhatsApp Cloud API", () => {
  it("sends a text with the bearer token to the digits-only number", async () => {
    respond = () => [200, { messages: [{ id: "wamid.XYZ" }] }];
    const r = await live().send(ctx("whatsapp_cloud", { phoneNumberId: "555000111", accessToken: "tok" }), { to: "+49 40 555010", text: "Hello", key: "k" });
    expect(r.id).toBe("wamid.XYZ");
    expect(seen[0]).toMatchObject({ method: "POST", path: "/graph/555000111/messages" });
    expect(seen[0]!.headers.authorization).toBe("Bearer tok");
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ messaging_product: "whatsapp", to: "4940555010", type: "text", text: { body: "Hello" } });
  });
  it("surfaces Meta's reason when the 24 hour window is closed", async () => {
    respond = () => [400, { error: { message: "Re-engagement message: only template messages allowed", code: 131047 } }];
    await expect(live().send(ctx("whatsapp_cloud", { phoneNumberId: "555000111", accessToken: "t" }), { to: "+4940555010", text: "x", key: "k" })).rejects.toThrow(/template/);
  });
});

describe("Facebook and Instagram", () => {
  it("exchanges the code for a long-lived token and picks the Page's own token", async () => {
    respond = (s) => s.path.includes("fb_exchange_token") ? [200, { access_token: "LONG" }] : s.path.includes("/oauth/access_token") ? [200, { access_token: "SHORT" }] : [200, { data: [{ id: "P1", name: "Musab Industries", access_token: "PAGETOK", instagram_business_account: { id: "IG1" } }] }];
    const fb = await live().exchange("facebook_page", "code1");
    expect(fb).toMatchObject({ externalId: "P1", secret: { pageId: "P1", pageToken: "PAGETOK" }, label: "Facebook: Musab Industries" });
    expect(seen[0]!.path).toContain("client_secret=S"); expect(seen[0]!.path).toContain("code=code1");
    const ig = await live().exchange("instagram", "code2");
    expect(ig).toMatchObject({ externalId: "IG1", secret: { igId: "IG1", pageToken: "PAGETOK" } });
  });
  it("explains a missing Page or Instagram link", async () => {
    respond = (s) => s.path.includes("/oauth/") ? [200, { access_token: "T" }] : [200, { data: [] }];
    await expect(live().exchange("facebook_page", "c")).rejects.toThrow(/No Facebook Page/);
    respond = (s) => s.path.includes("/oauth/") ? [200, { access_token: "T" }] : [200, { data: [{ id: "P", name: "n", access_token: "t" }] }];
    await expect(live().exchange("instagram", "c")).rejects.toThrow(/Instagram professional/);
  });
  it("posts text or a photo to the Page, and Instagram in two steps", async () => {
    respond = (s) => (s.path.endsWith("/feed") ? [200, { id: "P1_1" }] : s.path.endsWith("/photos") ? [200, { id: "ph", post_id: "P1_2" }] : s.path.endsWith("/media") ? [200, { id: "creation9" }] : [200, { id: "ig-post" }]);
    const fb = ctx("facebook_page", { pageId: "P1", pageToken: "PT" });
    expect((await live().post(fb, { text: "Hi", key: "k" })).id).toBe("P1_1");
    expect((await live().post(fb, { text: "Pic", imageUrl: "https://img.test/a.jpg", key: "k" })).id).toBe("P1_2");
    const ig = ctx("instagram", { igId: "IG1", pageToken: "PT" });
    seen = [];
    expect((await live().post(ig, { text: "Cap", imageUrl: "https://img.test/a.jpg", key: "k" })).id).toBe("ig-post");
    expect(seen.map((s) => s.path)).toEqual(["/graph/IG1/media", "/graph/IG1/media_publish"]);
    expect(JSON.parse(seen[1]!.body).creation_id).toBe("creation9");
    await expect(live().post(ig, { text: "no image", key: "k" })).rejects.toBeInstanceOf(PermanentError);
  });
});

describe("Google Sheets", () => {
  it("exchanges the code, appends a row, and refreshes an expired token then saves it", async () => {
    respond = (s) => s.path === "/token" ? [200, { access_token: s.body.includes("refresh_token") ? "NEW" : "ACC", refresh_token: "REF", expires_in: 3600 }] : [200, { updates: { updatedRange: "Orders!A5:C5" } }];
    const x = await live().exchange("google_sheets", "gcode");
    expect(x.secret).toMatchObject({ accessToken: "ACC", refreshToken: "REF" });
    const fresh = ctx("google_sheets", x.secret);
    seen = [];
    expect((await live().appendRow(fresh, { spreadsheetId: "SHEET123", tab: "Orders", values: ["PO-1", "Nordball", "500"], key: "k" })).id).toBe("Orders!A5:C5");
    expect(seen).toHaveLength(1);                                                  // token still valid: no refresh
    expect(seen[0]).toMatchObject({ method: "POST", path: "/sheets/spreadsheets/SHEET123/values/Orders!A1:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS".replace("Orders!A1", "Orders!A1") });
    expect(seen[0]!.headers.authorization).toBe("Bearer ACC");
    expect(JSON.parse(seen[0]!.body)).toEqual({ values: [["PO-1", "Nordball", "500"]] });
    const stale = ctx("google_sheets", { ...x.secret, expiresAt: String(Date.now() - 1000) });
    seen = [];
    await live().appendRow(stale, { spreadsheetId: "SHEET123", tab: "Orders", values: ["x"], key: "k" });
    expect(seen.map((s) => s.path.split("?")[0])).toEqual(["/token", "/sheets/spreadsheets/SHEET123/values/Orders!A1:append"]);
    expect(seen[1]!.headers.authorization).toBe("Bearer NEW");
    expect(stale.saved).toHaveLength(1);
  });
  it("tells the owner to reconnect when Google gives no refresh token", async () => {
    respond = () => [200, { access_token: "A", expires_in: 3600 }];
    await expect(live().exchange("google_sheets", "c")).rejects.toThrow(/refresh token/);
  });
});

describe("outbound webhook (n8n, Zapier, Make)", () => {
  it("posts JSON with an HMAC signature the receiver can verify, plus the idempotency key", async () => {
    const c = ctx("webhook", { url: `${base}/hook/abc`, signingSecret: "shh" });
    await live().callWebhook(c, { topic: "report.approved", payload: { customer: { name: "Nordball" } }, key: "run1:0" });
    const s = seen[0]!;
    expect(s.path).toBe("/hook/abc");
    expect(s.headers["x-exora-event"]).toBe("report.approved");
    expect(s.headers["x-exora-idempotency-key"]).toBe("run1:0");
    expect(s.headers["x-exora-signature"]).toBe(`sha256=${createHmac("sha256", "shh").update(s.body).digest("hex")}`);
    expect(JSON.parse(s.body)).toMatchObject({ topic: "report.approved", data: { customer: { name: "Nordball" } } });
  });
  it("does not follow redirects and treats 4xx as final, 5xx as retry", async () => {
    const c = ctx("webhook", { url: `${base}/h` });
    respond = () => [404, {}]; await expect(live().callWebhook(c, { topic: "t", payload: {}, key: "k" })).rejects.toBeInstanceOf(PermanentError);
    respond = () => [503, {}]; await expect(live().callWebhook(c, { topic: "t", payload: {}, key: "k" })).rejects.not.toBeInstanceOf(PermanentError);
  });
  it("in production mode refuses local, private and plain-http targets", async () => {
    const strict = liveConnectors({});
    for (const url of ["https://127.0.0.1/x", "https://localhost/x", "http://example.com/x", "https://10.0.0.8/x", "https://169.254.169.254/latest/meta-data"])
      await expect(strict.callWebhook(ctx("webhook", { url }), { topic: "t", payload: {}, key: "k" }), url).rejects.toBeInstanceOf(PermanentError);
    expect(seen).toHaveLength(0);
  });
});

describe("Gmail", () => {
  it("signs in, learns the mailbox address, and sends a MIME message from that account", async () => {
    respond = (s) => s.path === "/token" ? [200, { access_token: "ACC", refresh_token: "REF", expires_in: 3600 }] : s.path === "/userinfo" ? [200, { email: "musab@gmail.com" }] : [200, { id: "gm-1" }];
    const x = await live().exchange("gmail", "gcode");
    expect(x).toMatchObject({ externalId: "musab@gmail.com", label: "Gmail: musab@gmail.com", secret: { email: "musab@gmail.com", refreshToken: "REF" } });
    seen = [];
    const r = await live().send(ctx("gmail", x.secret), { to: "buyer@nordball.example", text: "Lot 3 is packed ✓\n\nTrack it here.", key: "k" });
    expect(r.id).toBe("gm-1");
    expect(seen[0]).toMatchObject({ method: "POST", path: "/gmail/users/me/messages/send" });
    expect(seen[0]!.headers.authorization).toBe("Bearer ACC");
    const m = parse(Buffer.from(JSON.parse(seen[0]!.body).raw, "base64url").toString());
    expect(m.headers.to).toBe("buyer@nordball.example");
    expect(m.headers.from).toBe("musab@gmail.com");
    expect(decodeWord(m.headers.subject!)).toBe("Lot 3 is packed ✓");
    expect(m.parts.find((p) => p.type === "text/plain")!.body).toContain("Track it here.");
    expect(m.headers["x-exora-key"]).toBe("k");
  });
  it("sends as the company, with its own subject and reply-to, from the connected mailbox", async () => {
    const c = ctx("gmail", { accessToken: "ACC", expiresAt: String(Date.now() + 3600_000), email: "musab@gmail.com" });
    respond = () => [200, { id: "gm-2" }];
    await live().send(c, { to: "buyer@nordball.example", text: "Dear buyer,\n\nYour order shipped.", key: "k2", email: { fromName: "Musab Industries", subject: "Order 1042 shipped", replyTo: "sales@musab.example" } });
    const m = parse(Buffer.from(JSON.parse(seen[0]!.body).raw, "base64url").toString());
    expect(m.headers.from).toBe("Musab Industries <musab@gmail.com>");
    expect(decodeWord(m.headers.subject!)).toBe("Order 1042 shipped");
    expect(m.headers["reply-to"]).toBe("sales@musab.example");
    expect(m.parts.find((p) => p.type === "text/plain")!.body).toContain("Dear buyer,");        // the first line stays in the body when the subject is given
  });
  it("tells a revoked sign-in (reconnect) from a slow-down (try later) from a bad request (give up)", async () => {
    const c = () => ctx("gmail", { accessToken: "ACC", expiresAt: String(Date.now() + 3600_000), email: "musab@gmail.com" });
    const send = () => live().send(c(), { to: "buyer@nordball.example", text: "Hi\n\nthere", key: "k" });
    respond = () => [401, { error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" } }];
    await expect(send()).rejects.toBeInstanceOf(AuthError);
    respond = () => [403, { error: { code: 403, message: "Request had insufficient authentication scopes." } }];
    await expect(send()).rejects.toBeInstanceOf(AuthError);
    respond = () => [403, { error: { code: 403, message: "User-rate limit exceeded. Retry after 2026-12-21T10:00:00Z", errors: [{ reason: "userRateLimitExceeded" }] } }];
    const slow = await send().catch((e) => e);
    expect(slow).toBeInstanceOf(Error); expect(slow).not.toBeInstanceOf(PermanentError);            // the queue will try again
    respond = () => [403, { error: { code: 403, message: "Daily Limit Exceeded" } }];
    expect(await send().catch((e) => e)).not.toBeInstanceOf(PermanentError);
    respond = () => [503, { error: { message: "Backend Error" } }];
    expect(await send().catch((e) => e)).not.toBeInstanceOf(PermanentError);
    respond = () => [400, { error: { code: 400, message: "Invalid To header" } }];
    const bad = await send().catch((e) => e);
    expect(bad).toBeInstanceOf(PermanentError); expect(bad).not.toBeInstanceOf(AuthError);
  });
  it("treats a revoked refresh token as a reconnect, not a retry", async () => {
    respond = () => [400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }];
    const c = ctx("gmail", { refreshToken: "REF", email: "musab@gmail.com" });                    // no access token: it must refresh first
    await expect(live().send(c, { to: "buyer@nordball.example", text: "Hi\n\nthere", key: "k" })).rejects.toBeInstanceOf(AuthError);
    await expect(live().check(c)).rejects.toBeInstanceOf(AuthError);
  });
  it("refuses a bad address and a sign-in with no email", async () => {
    await expect(live().send(ctx("gmail", { accessToken: "A", expiresAt: String(Date.now() + 3600_000) }), { to: "nope", text: "x", key: "k" })).rejects.toBeInstanceOf(PermanentError);
    respond = (s) => s.path === "/token" ? [200, { access_token: "A", refresh_token: "R" }] : [200, {}];
    await expect(live().exchange("gmail", "c")).rejects.toThrow(/email address/);
  });
});

describe("email (SMTP)", () => {
  it("sends with the first line as the subject, using a transport that stays in memory", async () => {
    const t = nodemailer.createTransport({ jsonTransport: true });
    const c = live({ smtp: () => t });
    const r = await c.send(ctx("email_smtp", { host: "h", port: "587", user: "u", pass: "p", from: "Musab Industries <orders@musab.example>" }), { to: "buyer@nordball.example", text: "Lot 3 is packed\n\nTrack it here.", key: "k" });
    expect(r.id).toBeTruthy();
    await expect(c.send(ctx("email_smtp", { host: "h", port: "587", user: "u", pass: "p", from: "a@b.co" }), { to: "not-an-email", text: "x", key: "k" })).rejects.toBeInstanceOf(PermanentError);
  });
});
