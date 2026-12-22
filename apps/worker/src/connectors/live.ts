import { isPrivateIp, webhookUrlProblem } from "@exora/domain";
import { createHmac } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { lookup } from "node:dns/promises";
import { composeEmail, EMAIL_RE, textToHtml } from "./email";
import { AuthError, PermanentError, type Connectors, type ConnectionCtx, type Exchanged, type Secret } from "./types";

/**
 * Real providers, written to their documented HTTP APIs. TESTED ONLY AGAINST LOCAL STAND-IN SERVERS (see test/live.test.ts):
 * nobody has run them against the real Telegram, Meta or Google yet, because that needs real accounts and app registrations.
 * Base URLs are settings so the tests can point them at a stand-in. Nothing here runs unless CONNECTORS=live.
 */
export interface LiveOptions {
  telegramBase?: string; graphBase?: string; sheetsBase?: string; googleTokenBase?: string; gmailBase?: string; userinfoUrl?: string;
  meta?: { appId: string; appSecret: string }; google?: { clientId: string; clientSecret: string }; redirectUri?: string;
  /** Tests only: allow the webhook adapter to reach 127.0.0.1. Never set this in production. */
  allowPrivateWebhooks?: boolean;
  fetch?: typeof fetch;
  /** Tests swap in a transport that writes to memory instead of a mail server. */
  smtp?: (s: Secret) => Transporter;
}

/** 4xx other than 408 and 429 mean "your request is wrong"; retrying will not help. 5xx, 408, 429 and network errors are retried. */
async function call(f: typeof fetch, url: string, init: RequestInit & { json?: unknown } = {}): Promise<Record<string, any>> {
  const { json, ...rest } = init;
  const res = await f(url, { ...rest, ...(json !== undefined ? { body: JSON.stringify(json), headers: { "content-type": "application/json", ...(rest.headers as object) } } : {}), signal: AbortSignal.timeout(15_000) });
  const text = await res.text(); let body: Record<string, any> = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 300) }; }
  if (res.ok) return body;
  const msg = body.description ?? body.error?.message ?? body.error_description ?? (typeof body.error === "string" ? body.error : null) ?? `HTTP ${res.status}`;
  if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new PermanentError(String(msg).slice(0, 300));
  throw new Error(`Provider error ${res.status}: ${String(msg).slice(0, 200)}`);
}

export function liveConnectors(o: LiveOptions = {}): Connectors {
  const f = o.fetch ?? fetch;
  const tg = o.telegramBase ?? "https://api.telegram.org", graph = o.graphBase ?? "https://graph.facebook.com/v21.0";
  const sheets = o.sheetsBase ?? "https://sheets.googleapis.com/v4", gmail = o.gmailBase ?? "https://gmail.googleapis.com/gmail/v1", userinfo = o.userinfoUrl ?? "https://openidconnect.googleapis.com/v1/userinfo", gtoken = o.googleTokenBase ?? "https://oauth2.googleapis.com";
  const mailer = (s: Secret) => o.smtp?.(s) ?? nodemailer.createTransport({ host: s.host, port: Number(s.port), secure: Number(s.port) === 465, auth: { user: s.user, pass: s.pass }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
  const need = (s: Secret, k: string) => { const v = s[k]; if (!v) throw new PermanentError(`This connection has no ${k}. Reconnect it.`); return v; };

  /**
   * Gmail reports "slow down" as HTTP 403 with a reason, so the general rule (every 4xx is final) would drop mail that only needed a
   * pause. Sort the replies: wrong sign-in -> reconnect; quota or rate -> try again later; a bad request -> final.
   */
  async function gmailCall(url: string, init: RequestInit & { json?: unknown }): Promise<Record<string, any>> {
    try { return await call(f, url, init); }
    catch (e) {
      const m = String((e as Error).message);
      if (e instanceof PermanentError) {
        if (/^HTTP 401|invalid_grant|Invalid Credentials|invalid authentication/i.test(m)) throw new AuthError("Gmail no longer accepts this sign-in. Reconnect Gmail on the Connections page.");
        if (/insufficient|scope|permission/i.test(m)) throw new AuthError("Gmail permission is missing. Reconnect Gmail and allow sending email.");
        if (/rate ?limit|limit exceeded|quota|too many/i.test(m)) throw new Error(`Gmail asked us to slow down: ${m.slice(0, 150)}`);
      }
      throw e;
    }
  }

  /** The webhook target is a customer-chosen URL, so check the addresses its name resolves to, not just the text. */
  async function safeWebhook(url: string) {
    const bad = webhookUrlProblem(url);
    if (bad && !(o.allowPrivateWebhooks && /^https?:/.test(url))) throw new PermanentError(bad);
    if (!o.allowPrivateWebhooks) {
      const host = new URL(url).hostname;
      const addrs = await lookup(host, { all: true });
      if (addrs.some((a) => isPrivateIp(a.address))) throw new PermanentError("That address points into a private network");
    }
  }
  /** Google access tokens last an hour. Refresh when near expiry and save the new one. */
  async function googleToken(c: ConnectionCtx): Promise<string> {
    const exp = Number(c.secret.expiresAt ?? 0);
    if (c.secret.accessToken && exp - Date.now() > 60_000) return c.secret.accessToken;
    if (!o.google) throw new PermanentError("Google sign-in is not set up on this server");
    let r: Record<string, any>;
    try { r = await call(f, `${gtoken}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: o.google.clientId, client_secret: o.google.clientSecret, refresh_token: need(c.secret, "refreshToken"), grant_type: "refresh_token" }) }); }
    catch (e) { if (e instanceof PermanentError && /invalid_grant|expired or revoked|revoked/i.test(e.message)) throw new AuthError("Google no longer accepts this sign-in (it was revoked or expired). Reconnect Gmail on the Connections page."); throw e; }
    const secret = { ...c.secret, accessToken: String(r.access_token), expiresAt: String(Date.now() + Number(r.expires_in ?? 3600) * 1000) };
    await c.persist(secret, new Date(Number(secret.expiresAt))); c.secret = secret;
    return secret.accessToken;
  }
  const gget = (path: string, token: string, extra: Record<string, string> = {}) => call(f, `${graph}/${path}?${new URLSearchParams({ access_token: token, ...extra })}`);

  return {
    async check(c) {
      switch (c.provider) {
        case "telegram_bot": { const r = await call(f, `${tg}/bot${need(c.secret, "botToken")}/getMe`); return { meta: { botName: r.result?.username } }; }
        case "whatsapp_cloud": { const r = await gget(need(c.secret, "phoneNumberId"), need(c.secret, "accessToken"), { fields: "display_phone_number,verified_name" }); return { meta: { phone: r.display_phone_number, verifiedName: r.verified_name } }; }
        case "facebook_page": { const r = await gget(need(c.secret, "pageId"), need(c.secret, "pageToken"), { fields: "name" }); return { meta: { pageName: r.name } }; }
        case "instagram": { const r = await gget(need(c.secret, "igId"), need(c.secret, "pageToken"), { fields: "username" }); return { meta: { username: r.username } }; }
        case "google_sheets": { await googleToken(c); return {}; }
        case "gmail": { await googleToken(c); return { meta: { email: c.secret.email } }; }
        case "webhook": { await safeWebhook(need(c.secret, "url")); return {}; }
        case "email_smtp": try { await mailer(c.secret).verify(); return {}; } catch (e) { throw new PermanentError(`The mail server refused the sign-in: ${(e as Error).message}`.slice(0, 300)); }
      }
    },

    async exchange(provider, code): Promise<Exchanged> {
      if (provider === "google_sheets" || provider === "gmail") {
        if (!o.google || !o.redirectUri) throw new PermanentError("Google sign-in is not set up on this server");
        const r = await call(f, `${gtoken}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: o.google.clientId, client_secret: o.google.clientSecret, redirect_uri: o.redirectUri, grant_type: "authorization_code" }) });
        if (!r.refresh_token) throw new PermanentError("Google did not return a refresh token. Remove the app from your Google account permissions and connect again.");
        const expiresAt = new Date(Date.now() + Number(r.expires_in ?? 3600) * 1000);
        const base = { accessToken: String(r.access_token), refreshToken: String(r.refresh_token), expiresAt: String(expiresAt.getTime()) };
        if (provider === "gmail") {
          // Whose mailbox is this? Messages go out from that address, and it is what the owner recognises.
          const me = await call(f, userinfo, { headers: { authorization: `Bearer ${base.accessToken}` } });
          if (!me.email) throw new PermanentError("Google did not tell us the email address. Allow the email permission and try again.");
          return { secret: { ...base, email: String(me.email) }, meta: { email: String(me.email) }, externalId: String(me.email), label: `Gmail: ${me.email}`, expiresAt };
        }
        return { secret: base, meta: {}, externalId: `google-${String(r.refresh_token).slice(0, 8)}`, label: "Google Sheets", expiresAt };
      }
      if (!o.meta || !o.redirectUri) throw new PermanentError("Meta sign-in is not set up on this server");
      const short = await call(f, `${graph}/oauth/access_token?${new URLSearchParams({ client_id: o.meta.appId, client_secret: o.meta.appSecret, redirect_uri: o.redirectUri, code })}`);
      const long = await call(f, `${graph}/oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: o.meta.appId, client_secret: o.meta.appSecret, fb_exchange_token: short.access_token })}`);
      const pages = await gget("me/accounts", long.access_token, { fields: "id,name,access_token,instagram_business_account" });
      const page = pages.data?.[0];                                   // the first Page; choosing among several comes with the UI
      if (!page) throw new PermanentError("No Facebook Page found on that account. You must be an admin of a Page.");
      if (provider === "facebook_page") return { secret: { pageId: String(page.id), pageToken: String(page.access_token) }, meta: { pageName: page.name }, externalId: page.id, label: `Facebook: ${page.name}` };
      const ig = page.instagram_business_account?.id;
      if (!ig) throw new PermanentError("That Page has no Instagram professional account linked to it.");
      return { secret: { igId: String(ig), pageToken: String(page.access_token) }, meta: { pageName: page.name }, externalId: ig, label: `Instagram via ${page.name}` };
    },

    async send(c, m) {
      if (c.provider === "telegram_bot") {
        const chat = m.to || c.secret.chatId; if (!chat) throw new PermanentError("No chat id");
        const r = await call(f, `${tg}/bot${need(c.secret, "botToken")}/sendMessage`, { method: "POST", json: { chat_id: chat, text: m.text } });
        return { id: String(r.result?.message_id) };
      }
      if (c.provider === "whatsapp_cloud") {
        const to = m.to.replace(/[^\d]/g, ""); if (to.length < 8) throw new PermanentError("Not a valid phone number");
        const r = await call(f, `${graph}/${need(c.secret, "phoneNumberId")}/messages`, { method: "POST", headers: { authorization: `Bearer ${need(c.secret, "accessToken")}` }, json: { messaging_product: "whatsapp", to, type: "text", text: { body: m.text, preview_url: true } } });
        return { id: String(r.messages?.[0]?.id) };
      }
      if (c.provider === "gmail") {
        const token = await googleToken(c);
        const raw = await composeEmail({ ...m.email, fromAddress: need(c.secret, "email"), to: m.to, text: m.text, key: m.key });
        const r = await gmailCall(`${gmail}/users/me/messages/send`, { method: "POST", headers: { authorization: `Bearer ${token}` }, json: { raw: raw.toString("base64url") } });
        return { id: String(r.id) };
      }
      if (c.provider === "email_smtp") {
        const from = need(c.secret, "from"), e = m.email ?? {};
        const bad = [m.to, e.replyTo, ...(e.cc ?? []), ...(e.bcc ?? [])].filter((a): a is string => a !== undefined).find((a) => !EMAIL_RE.test(a));
        if (bad) throw new PermanentError(`Not a valid email address: ${bad.slice(0, 80)}`);
        const subject = (e.subject ?? m.text.split("\n")[0]!).replace(/[\r\n]+/g, " ").slice(0, 200);
        const info = await mailer(c.secret).sendMail({ from, to: m.to, cc: e.cc, bcc: e.bcc, replyTo: e.replyTo, subject, text: m.text, html: e.html ?? textToHtml(m.text), attachments: e.attachments, headers: { "X-Exora-Key": m.key } });
        return { id: String(info.messageId) };
      }
      throw new PermanentError(`${c.provider} cannot send messages`);
    },

    async post(c, m) {
      if (c.provider === "facebook_page") {
        const page = need(c.secret, "pageId"), token = need(c.secret, "pageToken");
        const r = m.imageUrl ? await call(f, `${graph}/${page}/photos`, { method: "POST", json: { url: m.imageUrl, caption: m.text, access_token: token } }) : await call(f, `${graph}/${page}/feed`, { method: "POST", json: { message: m.text, access_token: token } });
        return { id: String(r.post_id ?? r.id) };
      }
      if (c.provider === "instagram") {
        if (!m.imageUrl) throw new PermanentError("Instagram posts need an image");
        const ig = need(c.secret, "igId"), token = need(c.secret, "pageToken");
        const made = await call(f, `${graph}/${ig}/media`, { method: "POST", json: { image_url: m.imageUrl, caption: m.text, access_token: token } });
        const pub = await call(f, `${graph}/${ig}/media_publish`, { method: "POST", json: { creation_id: made.id, access_token: token } });
        return { id: String(pub.id) };
      }
      throw new PermanentError(`${c.provider} cannot post`);
    },

    async appendRow(c, m) {
      const token = await googleToken(c);
      const range = encodeURIComponent(`${m.tab}!A1`);
      const r = await call(f, `${sheets}/spreadsheets/${encodeURIComponent(m.spreadsheetId)}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { method: "POST", headers: { authorization: `Bearer ${token}` }, json: { values: [m.values] } });
      return { id: String(r.updates?.updatedRange ?? "appended") };
    },

    async callWebhook(c, m) {
      const url = need(c.secret, "url");
      await safeWebhook(url);
      const body = JSON.stringify({ topic: m.topic, key: m.key, sentAt: new Date().toISOString(), data: m.payload });
      const headers: Record<string, string> = { "content-type": "application/json", "x-exora-event": m.topic, "x-exora-idempotency-key": m.key };
      if (c.secret.signingSecret) headers["x-exora-signature"] = `sha256=${createHmac("sha256", c.secret.signingSecret).update(body).digest("hex")}`;
      const res = await f(url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (res.ok) return { id: `http-${res.status}` };
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new PermanentError(`The webhook answered ${res.status}`);
      throw new Error(`The webhook answered ${res.status}`);
    },
  };
}
