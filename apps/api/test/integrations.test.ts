import { decryptSecret } from "@exora/db";
import type { PrismaClient } from "@exora/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, config, reset, startRig, stopRig, type Rig, type Who } from "./helpers";
import { signState } from "../src/security";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const KEY = Buffer.alloc(32, 7);
const as = (w: Who) => ({ token: w.token, org: w.orgId });
const TG = { botToken: "123456789:AAH-abcdefghijklmnopqrstuvwxyz012345" };
const tgBody = (over: object = {}) => ({ provider: "telegram_bot", label: "Orders bot", credentials: { ...TG, chatId: "-100123" }, ...over });
const connect = (w: Who, body: object = tgBody()) => A.call("POST", "/v1/connections", { ...as(w), body });

describe("connecting accounts", () => {
  it("stores credentials encrypted, never returns them, and queues a health check", async () => {
    const o = await A.signup("Musab");
    const r = await connect(o);
    expect(r.statusCode).toBe(201);
    const c = r.json();
    expect(JSON.stringify(c)).not.toContain("AAH-");
    expect(c).toMatchObject({ provider: "telegram_bot", status: "needs_attention", meta: { chatId: "-100123", botId: "123456789" } });
    const row = await prisma.connection.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.secretEnc).not.toContain("AAH-");
    expect(decryptSecret(KEY, row.secretEnc!, row.id)).toMatchObject(TG);
    expect(() => decryptSecret(KEY, row.secretEnc!, "another-row")).toThrow();          // bound to its row
    expect(() => decryptSecret(Buffer.alloc(32, 9), row.secretEnc!, row.id)).toThrow();  // wrong key
    expect((await prisma.outbox.findMany({ where: { topic: "connection.check" } })).length).toBe(1);
    expect((await A.call("GET", "/v1/connections", as(o))).json()).toHaveLength(1);
    expect(JSON.stringify((await A.call("GET", "/v1/connections", as(o))).json())).not.toContain("AAH-");
    expect((await prisma.auditLog.findMany({ where: { action: "connection.created" } })).length).toBe(1);
  });
  it("refuses bad or unsafe input with reasons", async () => {
    const o = await A.signup("Musab");
    const bad = async (body: object, re: RegExp) => { const r = await connect(o, body); expect(r.statusCode).toBe(400); expect(JSON.stringify(r.json())).toMatch(re); };
    await bad(tgBody({ credentials: { botToken: "nope" } }), /bot token/i);
    await bad(tgBody({ credentials: { chatId: "1" } }), /required/);
    await bad(tgBody({ credentials: { ...TG, evil: "x" } }), /Unknown field/);
    await bad({ provider: "webhook", label: "n8n", credentials: { url: "http://n8n.example/hook" } }, /https/);
    await bad({ provider: "webhook", label: "n8n", credentials: { url: "https://169.254.169.254/x" } }, /Private/);
    await bad({ provider: "webhook", label: "n8n", credentials: { url: "https://localhost/x" } }, /Local/);
    await bad({ provider: "email_smtp", label: "Mail", credentials: { host: "smtp.example.com", port: "99999", user: "u", pass: "p", from: "a@b.co" } }, /Port/);
    await bad({ provider: "facebook_page", label: "FB", credentials: {} }, /signing in|sign-in/);
    await bad({ provider: "nothing", label: "x", credentials: {} }, /Invalid/);
  });
  it("the webhook URL is a secret: only its host is shown", async () => {
    const o = await A.signup("Musab");
    const r = (await connect(o, { provider: "webhook", label: "n8n", credentials: { url: "https://n8n.musab.example/webhook/super-secret-path", signingSecret: "s3cret" } })).json();
    expect(r.meta).toEqual({ host: "n8n.musab.example" });
    expect(JSON.stringify(r)).not.toMatch(/super-secret|s3cret/);
  });
  it("the same account cannot be linked twice, and a disconnect forgets the secret", async () => {
    const o = await A.signup("Musab");
    const c = (await connect(o)).json();
    expect((await connect(o)).statusCode).toBe(409);
    expect((await A.call("DELETE", `/v1/connections/${c.id}`, as(o))).statusCode).toBe(204);
    const row = await prisma.connection.findUniqueOrThrow({ where: { id: c.id } });
    expect(row).toMatchObject({ status: "disconnected", secretEnc: null });
    expect((await A.call("DELETE", `/v1/connections/${c.id}`, as(o))).statusCode).toBe(404);
  });
  it("only owners connect accounts; managers may look; workers see nothing", async () => {
    const o = await A.signup("Musab"), m = await A.addMember(o, "manager", "Usman"), w = await A.addMember(o, "worker", "Bilal");
    expect((await connect(m)).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/connections", as(m))).statusCode).toBe(200);
    expect((await A.call("GET", "/v1/connections", as(w))).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/connections/catalog", as(w))).statusCode).toBe(403);
    expect((await connect(o)).statusCode).toBe(201);
  });
  it("another organisation cannot see, check or disconnect it", async () => {
    const a = await A.signup("Musab"), b = await A.signup("Other");
    const c = (await connect(a)).json();
    expect((await A.call("GET", "/v1/connections", as(b))).json()).toEqual([]);
    expect((await A.call("POST", `/v1/connections/${c.id}/check`, as(b))).statusCode).toBe(404);
    expect((await A.call("DELETE", `/v1/connections/${c.id}`, as(b))).statusCode).toBe(404);
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("needs_attention");
  });
  it("the catalog says what each provider needs and what is set up", async () => {
    const o = await A.signup("Musab");
    const cat = (await A.call("GET", "/v1/connections/catalog", as(o))).json();
    expect(cat.providers.map((p: { id: string }) => p.id)).toContain("whatsapp_cloud");
    expect(cat.providers.find((p: { id: string }) => p.id === "facebook_page").prerequisites.join()).toMatch(/app review/i);
    expect(cat.oauthReady.facebook_page).toBe(true);
  });
});

describe("free-only mode", () => {
  it("switches off providers that can charge money, says why, and lists them in the catalog", async () => {
    const { createApp } = await import("../src/app");
    const free = await createApp(prisma, { ...config, freeOnly: true });
    const o = await A.signup("Musab");
    const h = { authorization: `Bearer ${o.token}`, "x-org-id": o.orgId };
    const wa = await free.inject({ method: "POST", url: "/v1/connections", headers: h, payload: { provider: "whatsapp_cloud", label: "WA", credentials: { accessToken: "x".repeat(40), phoneNumberId: "123456789" } } });
    expect(wa.statusCode).toBe(409);
    expect(wa.json().title).toMatch(/can cost money.*FREE_ONLY=false/);
    expect((await free.inject({ method: "POST", url: "/v1/connections", headers: h, payload: { provider: "telegram_bot", label: "T", credentials: { botToken: "123456789:AAH-abcdefghijklmnopqrstuvwxyz012345" } } })).statusCode).toBe(201);
    expect((await free.inject({ method: "GET", url: "/v1/connections/catalog", headers: h })).json().blocked).toEqual(["whatsapp_cloud"]);
    await free.close();
  });
  it("every provider says what it costs, and capped ones carry a limit below the provider's own", async () => {
    const { PROVIDER_CATALOG } = await import("@exora/shared");
    for (const p of Object.values(PROVIDER_CATALOG)) { expect(["free", "limits", "may-cost"]).toContain(p.cost); expect(p.costNote.length).toBeGreaterThan(10); }
    expect(PROVIDER_CATALOG.gmail.dailyLimit).toBeLessThan(500);
    expect(PROVIDER_CATALOG.instagram.dailyLimit).toBeLessThan(100);
    expect(PROVIDER_CATALOG.telegram_bot.dailyLimit).toBeUndefined();
  });
});

describe("sign-in providers (OAuth)", () => {
  const callback = (q: Record<string, string>) => rig.app.inject({ method: "GET", url: `/v1/connections/oauth/callback?${new URLSearchParams(q)}` });
  it("runs the round trip: signed state, one-time code kept encrypted, exchange queued", async () => {
    const o = await A.signup("Musab");
    const start = (await A.call("POST", "/v1/connections/oauth/facebook_page/start", as(o))).json();
    const u = new URL(start.authorizeUrl);
    const r = await callback({ code: u.searchParams.get("code")!, state: u.searchParams.get("state")! });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("https://web.test/connections?connecting=facebook_page");
    const c = await prisma.connection.findFirstOrThrow({ where: { orgId: o.orgId } });
    expect(c).toMatchObject({ provider: "facebook_page", status: "needs_attention" });
    expect(decryptSecret(KEY, c.secretEnc!, c.id)).toEqual({ code: u.searchParams.get("code") });
    expect((await prisma.outbox.findMany({ where: { topic: "connection.exchange" } })).length).toBe(1);
  });
  it("rejects a forged, expired or missing state and a cancelled sign-in", async () => {
    const o = await A.signup("Musab");
    const forged = await signState("another-secret-another-secret-another-secret", { orgId: o.orgId, userId: o.userId, provider: "instagram" });
    for (const q of [{ code: "x", state: forged }, { code: "x", state: "garbage" }, { code: "x" }]) {
      const r = await callback(q);
      expect(r.headers.location).toMatch(/error=/);
    }
    const good = await signState(config.jwtSecret, { orgId: o.orgId, userId: o.userId, provider: "instagram" });
    expect((await callback({ state: good, error: "access_denied" })).headers.location).toMatch(/cancelled/);
    expect(await prisma.connection.count()).toBe(0);
  });
  it("needs the owner role to start, refuses credential providers, and says so when the server is not set up", async () => {
    const o = await A.signup("Musab"), m = await A.addMember(o, "manager", "Usman");
    expect((await A.call("POST", "/v1/connections/oauth/facebook_page/start", as(m))).statusCode).toBe(403);
    expect((await A.call("POST", "/v1/connections/oauth/telegram_bot/start", as(o))).statusCode).toBe(400);
    const { createApp } = await import("../src/app");
    const real = await createApp(prisma, { ...config, oauth: { redirectUri: "https://api.test/cb" } });
    const r = await real.inject({ method: "POST", url: "/v1/connections/oauth/google_sheets/start", headers: { authorization: `Bearer ${o.token}`, "x-org-id": o.orgId } });
    expect(r.statusCode).toBe(409);
    expect(r.json().detail ?? JSON.stringify(r.json())).toMatch(/GOOGLE_CLIENT_ID/);
    await real.close();
  });
  it("builds the real authorize URL when the app is registered", async () => {
    const o = await A.signup("Musab");
    const { createApp } = await import("../src/app");
    const real = await createApp(prisma, { ...config, oauth: { redirectUri: "https://api.test/cb", meta: { appId: "999" }, google: { clientId: "gid" } } });
    const h = { authorization: `Bearer ${o.token}`, "x-org-id": o.orgId };
    const fb = new URL((await real.inject({ method: "POST", url: "/v1/connections/oauth/facebook_page/start", headers: h })).json().authorizeUrl);
    expect(fb.host).toBe("www.facebook.com"); expect(fb.searchParams.get("client_id")).toBe("999"); expect(fb.searchParams.get("scope")).toContain("pages_manage_posts");
    const g = new URL((await real.inject({ method: "POST", url: "/v1/connections/oauth/google_sheets/start", headers: h })).json().authorizeUrl);
    expect(g.host).toBe("accounts.google.com"); expect(g.searchParams.get("access_type")).toBe("offline");
    const gm = new URL((await real.inject({ method: "POST", url: "/v1/connections/oauth/gmail/start", headers: h })).json().authorizeUrl);
    expect(gm.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.send openid email");
    expect(gm.searchParams.get("client_id")).toBe("gid");
    await real.close();
  });
});

describe("automations", () => {
  const rule = (connectionId: string, over: object = {}) => ({ name: "Tell the team", enabled: true, trigger: { event: "report.approved", conditions: [{ field: "report.kind", op: "eq", value: "delay" }] }, actions: [{ type: "send_message", connectionId, to: "-100123", text: "{{customer.name}} was told: {{report.trigger}}. Track: {{trackingUrl}}" }], ...over });
  it("creates, lists, previews, disables and deletes", async () => {
    const o = await A.signup("Musab"), c = (await connect(o)).json();
    const made = await A.call("POST", "/v1/automations", { ...as(o), body: rule(c.id) });
    expect(made.statusCode).toBe(201);
    const id = made.json().id;
    expect(made.json().hookUrl).toBeNull();
    const pv = (await A.call("POST", "/v1/automations/preview", { ...as(o), body: rule(c.id) })).json();
    expect(pv[0].text).toBe("[customer.name] was told: [report.trigger]. Track: [trackingUrl]");
    expect((await A.call("PATCH", `/v1/automations/${id}`, { ...as(o), body: { enabled: false } })).statusCode).toBe(204);
    expect((await A.call("GET", "/v1/automations", as(o))).json()[0].enabled).toBe(false);
    expect((await A.call("GET", `/v1/automations/${id}/runs`, as(o))).json()).toEqual([]);
    expect((await A.call("DELETE", `/v1/automations/${id}`, as(o))).statusCode).toBe(204);
    expect((await prisma.auditLog.findMany({ where: { action: { startsWith: "automation." } } })).map((a) => a.action).sort()).toEqual(["automation.created", "automation.deleted", "automation.disabled"]);
  });
  it("refuses a rule with a made-up field, the wrong kind of connection, or someone else's connection", async () => {
    const o = await A.signup("Musab"), other = await A.signup("Other");
    const c = (await connect(o)).json(), theirs = (await connect(other, tgBody({ credentials: { botToken: "987654321:AAH-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz" } }))).json();
    const post = (body: object) => A.call("POST", "/v1/automations", { ...as(o), body });
    const bad = await post(rule(c.id, { actions: [{ type: "send_message", connectionId: c.id, to: "x", text: "{{vendor.name}}" }] }));
    expect(bad.statusCode).toBe(422); expect(JSON.stringify(bad.json())).toMatch(/vendor\.name/);
    expect(JSON.stringify((await post(rule(c.id, { actions: [{ type: "append_row", connectionId: c.id, spreadsheetId: "abcdef12", tab: "T", values: ["x"] }] }))).json())).toMatch(/cannot do/);
    expect((await post(rule(theirs.id))).statusCode).toBe(422);
    expect((await post(rule(c.id, { trigger: { event: "no.such", conditions: [] } }))).statusCode).toBe(400);
    expect((await post(rule(c.id, { actions: [] }))).statusCode).toBe(400);
    expect((await post({ ...rule(c.id), extra: 1 })).statusCode).toBe(400);
  });
  it("managers may build automations, workers may not, and organisations stay apart", async () => {
    const o = await A.signup("Musab"), m = await A.addMember(o, "manager", "Usman"), w = await A.addMember(o, "worker", "Bilal"), other = await A.signup("Other");
    const c = (await connect(o)).json();
    const id = (await A.call("POST", "/v1/automations", { ...as(m), body: rule(c.id) })).json().id;
    expect((await A.call("GET", "/v1/automations", as(w))).statusCode).toBe(403);
    expect((await A.call("GET", "/v1/automations", as(other))).json()).toEqual([]);
    expect((await A.call("DELETE", `/v1/automations/${id}`, as(other))).statusCode).toBe(404);
    expect((await A.call("PATCH", `/v1/automations/${id}`, { ...as(other), body: { enabled: false } })).statusCode).toBe(404);
    expect((await A.call("GET", `/v1/automations/${id}/runs`, as(other))).json()).toEqual([]);
  });
});

describe("inbound hook URL (n8n, Zapier, Make, forms)", () => {
  const hookRule = (connectionId: string) => ({ name: "From n8n", enabled: true, trigger: { event: "webhook.received", conditions: [] }, actions: [{ type: "send_message", connectionId, to: "-100123", text: "{{data.note}}" }] });
  const setup = async () => { const o = await A.signup("Musab"), c = (await connect(o)).json(); const made = (await A.call("POST", "/v1/automations", { ...as(o), body: hookRule(c.id) })).json(); return { o, made, token: made.hookUrl.split("/").pop() as string }; };
  const post = (token: string, body: unknown) => rig.app.inject({ method: "POST", url: `/v1/hooks/${token}`, payload: body as object });
  it("shows the URL once, stores only a hash, and queues the event", async () => {
    const { made, token } = await setup();
    expect(made.hookUrl).toBe(`https://api.test/v1/hooks/${token}`);
    expect(await prisma.automation.count({ where: { hookTokenHash: token } })).toBe(0);
    expect((await A.call("GET", "/v1/automations", { token: made.token })).statusCode).toBeDefined();
    const r = await post(token, { note: "Hello from n8n", nested: { a: 1 } });
    expect(r.statusCode).toBe(202);
    const ev = await prisma.outbox.findFirstOrThrow({ where: { topic: "webhook.received" } });
    expect(ev.payload).toMatchObject({ automationId: made.id, data: { note: "Hello from n8n", nested: '{"a":1}' } });
  });
  it("hides itself: unknown, disabled, rotated and non-object calls", async () => {
    const { o, made, token } = await setup();
    expect((await post("not-a-real-token", { a: 1 })).statusCode).toBe(404);
    expect((await post(token, [1, 2])).statusCode).toBe(400);
    expect((await A.call("PATCH", `/v1/automations/${made.id}`, { ...as(o), body: { enabled: false } })).statusCode).toBe(204);
    expect((await post(token, { a: 1 })).statusCode).toBe(404);
    await A.call("PATCH", `/v1/automations/${made.id}`, { ...as(o), body: { enabled: true } });
    const fresh = (await A.call("POST", `/v1/automations/${made.id}/rotate-hook`, as(o))).json().hookUrl.split("/").pop();
    expect((await post(token, { a: 1 })).statusCode).toBe(404);
    expect((await post(fresh, { a: 1 })).statusCode).toBe(202);
  });
  it("is rate limited", async () => {
    const { token } = await setup();
    const codes: number[] = [];
    for (let i = 0; i < 65; i++) codes.push((await post(token, { i })).statusCode);
    expect(codes.filter((c) => c === 202).length).toBe(60);
    expect(codes.at(-1)).toBe(429);
  });
});

describe("sending email through a connected Gmail mailbox", () => {
  const mailbox = (orgId: string, over: object = {}) => prisma.connection.create({ data: { orgId, provider: "gmail", label: "Gmail: orders@musab.example", externalId: "orders@musab.example", status: "connected", secretEnc: "x", meta: { email: "orders@musab.example" }, ...over } as never });
  const rule = (connectionId: string, over: object = {}) => ({ name: "Mail the buyer", enabled: true, trigger: { event: "report.approved", conditions: [] }, actions: [{ type: "send_message", connectionId, to: "{{customer.email}}", text: "Your report is ready.\n\n{{trackingUrl}}", subject: "Report for {{customer.name}}", replyTo: "sales@musab.example", ...over }] });

  it("queues a test email for the mailbox owner's chosen address, once a minute, and nothing else", async () => {
    const o = await A.signup("Musab"), c = await mailbox(o.orgId);
    const r = await A.call("POST", `/v1/connections/${c.id}/test-email`, { ...as(o), body: { to: "Me@Musab.example" } });
    expect(r.statusCode).toBe(202);
    const out = await prisma.outbox.findFirstOrThrow({ where: { topic: "connection.test_email" } });
    expect(out.payload).toMatchObject({ connectionId: c.id, to: "me@musab.example" });
    expect((await A.call("POST", `/v1/connections/${c.id}/test-email`, { ...as(o), body: { to: "me@musab.example" } })).statusCode).toBe(409);      // not twice in a minute
    expect(await prisma.outbox.count({ where: { topic: "connection.test_email" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "connection.test_email" } })).toBe(1);
  });
  it("refuses a bad address, a non-email account, a mailbox that needs attention, a worker, and another company", async () => {
    const o = await A.signup("Musab"), other = await A.signup("Rival"), c = await mailbox(o.orgId);
    const post = (w: Who, id: string, body: object = { to: "me@musab.example" }) => A.call("POST", `/v1/connections/${id}/test-email`, { ...as(w), body });
    expect((await post(o, c.id, { to: "nope" })).statusCode).toBe(400);
    expect((await post(o, c.id, { to: "a@b.example", extra: 1 })).statusCode).toBe(400);
    const tg = (await connect(o)).json();
    expect((await post(o, tg.id)).statusCode).toBe(400);
    const sick = await mailbox(o.orgId, { externalId: "other@musab.example", status: "needs_attention" });
    expect((await post(o, sick.id)).statusCode).toBe(409);
    expect((await post(other, c.id)).statusCode).toBe(404);
    expect((await post(o, "00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
    expect(await prisma.outbox.count({ where: { topic: "connection.test_email" } })).toBe(0);
  });
  it("accepts a subject and reply-to on an email account only, and checks the placeholders in them", async () => {
    const o = await A.signup("Musab"), c = await mailbox(o.orgId), tg = (await connect(o)).json();
    expect((await A.call("POST", "/v1/automations", { ...as(o), body: rule(c.id) })).statusCode).toBe(201);
    const onTelegram = await A.call("POST", "/v1/automations", { ...as(o), body: rule(tg.id) });
    expect(onTelegram.statusCode).toBe(422); expect(JSON.stringify(onTelegram.json())).toMatch(/only apply to email accounts/);
    const typo = await A.call("POST", "/v1/automations", { ...as(o), body: rule(c.id, { subject: "Hello {{customer.nmae}}" }) });
    expect(typo.statusCode).toBe(422); expect(JSON.stringify(typo.json())).toMatch(/customer\.nmae/);
    const badReply = await A.call("POST", "/v1/automations", { ...as(o), body: rule(c.id, { replyTo: "not an address" }) });
    expect(badReply.statusCode).toBe(422); expect(JSON.stringify(badReply.json())).toMatch(/reply-to/);
    const vendor = await A.call("POST", "/v1/automations", { ...as(o), body: rule(c.id, { subject: "From {{vendor.name}}" }) });
    expect(vendor.statusCode).toBe(422);                                                           // vendors are not in what a template may read
  });
});
