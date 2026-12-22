import { bareAddress, isPrivateIp, webhookUrlProblem } from "@exora/domain";
import { attachmentProblem, EMAIL_LIMITS } from "@exora/shared";
import { createHash, createHmac } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { composeEmail, EMAIL_RE, textToHtml } from "./email";
import { AuthError, PermanentError, RetryLaterError, type Connectors, type ConnectionCtx, type EmailSend, type Exchanged, type Secret } from "./types";

/**
 * Real providers, written to their documented HTTP APIs. TESTED ONLY AGAINST LOCAL STAND-IN SERVERS (see test/live.test.ts):
 * nobody has run them against the real Telegram, Meta or Google yet, because that needs real accounts and app registrations.
 * Base URLs are settings so the tests can point them at a stand-in. Nothing here runs unless CONNECTORS=live.
 */
export interface LiveOptions {
  telegramBase?: string; graphBase?: string; sheetsBase?: string; googleTokenBase?: string; gmailBase?: string; userinfoUrl?: string;
  meta?: { appId: string; appSecret: string };
  /** `redirectUri` overrides the shared one; it must be the same address the sign-in started with. */
  google?: { clientId: string; clientSecret: string; redirectUri?: string };
  microsoft?: { clientId: string; clientSecret: string; /** common, organizations, consumers, or a directory id. Default common. */ tenant?: string; redirectUri?: string };
  redirectUri?: string;
  /** Tests point these at a stand-in server. */
  microsoftLoginBase?: string; microsoftGraphBase?: string; googleRevokeUrl?: string;
  /** Development only: let an SMTP account point at a private address (MailHog on localhost). Never set in production. */
  allowPrivateSmtp?: boolean;
  /** Tests: how a host name is resolved. */
  resolve?: (host: string) => Promise<{ address: string; family?: number }[]>;
  /** Tests only: allow the webhook adapter to reach 127.0.0.1. Never set this in production. */
  allowPrivateWebhooks?: boolean;
  fetch?: typeof fetch;
  /** Tests swap in a transport that writes to memory instead of a mail server. */
  smtp?: (s: Secret) => Transporter;
}

/** "Retry-After": seconds or a date. At most an hour, so an odd header cannot park a message for days. */
function retryAfter(h: string | null): number | undefined {
  if (!h) return undefined;
  const secs = Number(h);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 3600) * 1000;
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.min(Math.max(at - Date.now(), 0), 3_600_000) : undefined;
}

/** 4xx other than 408 and 429 mean "your request is wrong"; retrying will not help. 5xx, 408, 429 and network errors are retried. */
async function call(f: typeof fetch, url: string, init: RequestInit & { json?: unknown } = {}): Promise<Record<string, any>> {
  const { json, ...rest } = init;
  const res = await f(url, { ...rest, ...(json !== undefined ? { body: JSON.stringify(json), headers: { "content-type": "application/json", ...(rest.headers as object) } } : {}), signal: AbortSignal.timeout(15_000) });
  const text = await res.text(); let body: Record<string, any> = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 300) }; }
  if (res.ok) return body;
  const msg = body.description ?? body.error?.message ?? body.error_description ?? (typeof body.error === "string" ? body.error : null) ?? `HTTP ${res.status}`;
  const code = typeof body.error === "string" ? body.error : body.error?.code !== undefined ? String(body.error.code) : undefined;
  if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new PermanentError(String(msg).slice(0, 300), { status: res.status, ...(code ? { code } : {}) });
  throw new RetryLaterError(`Provider error ${res.status}: ${String(msg).slice(0, 200)}`, retryAfter(res.headers.get("retry-after")));
}

const MS_SCOPE = "Mail.Send User.Read offline_access";
const CERT_CODES = new Set(["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID", "HOSTNAME_MISMATCH"]);
const oneLine = (s: unknown, n: number) => String(s ?? "").replace(/[\r\n]+/g, " ").slice(0, n);

/**
 * What nodemailer threw, sorted: the saved sign-in is wrong (reconnect), the server's certificate is not trusted or the server refused
 * the message for good (do not retry), or the server or network is having a moment (retry). Never includes the password.
 */
export function smtpFailure(e: unknown): Error {
  const err = e as { code?: string; responseCode?: number; message?: string; response?: string };
  const code = String(err.code ?? ""), rc = Number(err.responseCode ?? 0);
  const text = oneLine(err.response ?? err.message ?? "mail server error", 200);
  if (e instanceof PermanentError || e instanceof RetryLaterError) return e as Error;
  if (code === "EAUTH" || rc === 535 || rc === 534 || rc === 530) return new AuthError(`The mail server refused the saved sign-in: ${text}`, { code: code || String(rc) });
  if (CERT_CODES.has(code) || /certificate|self.signed/i.test(String(err.message))) return new PermanentError(`The mail server's security certificate was not accepted: ${text}`, { code });
  // The secure connection could not be made: the server has no STARTTLS, or the port and the SSL/STARTTLS choice do not match. Settings to fix, not a blip.
  if ((err as { command?: string }).command === "STARTTLS" || /wrong version number|ssl routines|tls (handshake|alert)|unsupported protocol|packet length too long/i.test(String(err.message))) return new PermanentError("A secure (TLS) connection to the mail server could not be made, and Exora does not send mail without one. Check that the port and the security choice (SSL or STARTTLS) match what the mail server expects.", { code: code || "tls" });
  if (code === "EENVELOPE" || code === "EMESSAGE" || (rc >= 500 && rc < 600)) return new PermanentError(`The mail server refused the message${rc ? ` (${rc})` : ""}: ${text}`, { code: code || String(rc) });
  return new RetryLaterError(`Mail server problem${rc ? ` (${rc})` : ""}: ${text}`);
}

/** The addresses and files of an email, checked the same way for every provider before anything leaves. */
function checkEmail(m: EmailSend, maxBytes: number): void {
  const all = [...m.to, ...(m.cc ?? []), ...(m.bcc ?? []), ...(m.replyTo ? [m.replyTo] : [])];
  const bad = all.find((a) => !EMAIL_RE.test(a) || a.length > 254);
  if (bad) throw new PermanentError(`Not a valid email address: ${bad.slice(0, 80)}`);
  if (!m.to.length) throw new PermanentError("An email needs at least one recipient");
  if (m.to.length + (m.cc?.length ?? 0) + (m.bcc?.length ?? 0) > EMAIL_LIMITS.recipientsPerMessage) throw new PermanentError(`At most ${EMAIL_LIMITS.recipientsPerMessage} recipients per email`);
  if (!m.subject.replace(/[\r\n\s]+/g, "")) throw new PermanentError("An email needs a subject");
  const files = m.attachments ?? [];
  if (files.length > EMAIL_LIMITS.attachments) throw new PermanentError(`At most ${EMAIL_LIMITS.attachments} attachments`);
  for (const a of files) { const why = attachmentProblem({ filename: a.filename, contentType: a.contentType, size: a.content.length }); if (why) throw new PermanentError(why); }
  if (files.reduce((n, a) => n + a.content.length, 0) > maxBytes) throw new PermanentError(`Attachments are over ${Math.floor(maxBytes / 1048576 * 10) / 10} MB in all for this account. Send a link instead.`);
}

export function liveConnectors(o: LiveOptions = {}): Connectors {
  const f = o.fetch ?? fetch;
  const tg = o.telegramBase ?? "https://api.telegram.org", graph = o.graphBase ?? "https://graph.facebook.com/v21.0";
  const sheets = o.sheetsBase ?? "https://sheets.googleapis.com/v4", gmail = o.gmailBase ?? "https://gmail.googleapis.com/gmail/v1", userinfo = o.userinfoUrl ?? "https://openidconnect.googleapis.com/v1/userinfo", gtoken = o.googleTokenBase ?? "https://oauth2.googleapis.com";
  const msLogin = o.microsoftLoginBase ?? "https://login.microsoftonline.com", msGraph = o.microsoftGraphBase ?? "https://graph.microsoft.com/v1.0", grevoke = o.googleRevokeUrl ?? "https://oauth2.googleapis.com/revoke";
  const msTokenUrl = () => `${msLogin}/${encodeURIComponent(o.microsoft?.tenant || "common")}/oauth2/v2.0/token`;
  const resolveHost = o.resolve ?? ((h: string) => lookup(h, { all: true }));
  /**
   * The mail server is a host a customer typed in, so look where its name leads. A private address is refused (a mail form must not
   * become a way to probe the network behind us), and the connection is then made to the address we checked, not to the name, so the
   * name cannot be pointed somewhere else between the check and the connection. TLS is still checked against the name.
   */
  async function smtpAddress(host: string): Promise<string> {
    const addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolveHost(host).catch(() => { throw new PermanentError(`Could not find the mail server "${host.slice(0, 80)}"`); });
    if (!addrs.length) throw new PermanentError(`Could not find the mail server "${host.slice(0, 80)}"`);
    if (!o.allowPrivateSmtp && addrs.some((a) => isPrivateIp(a.address))) throw new PermanentError("That mail server is on a private network, which is not allowed");
    return (addrs.find((a) => a.family === 4) ?? addrs[0]!).address;
  }
  /** Older accounts have no `security` and keep the old rule (secure on 465). New ones say ssl or starttls, and starttls must really upgrade. */
  const mailer = async (s: Secret): Promise<Transporter> => {
    if (o.smtp) return o.smtp(s);
    const port = Number(s.port), host = need(s, "host"), address = await smtpAddress(host);
    return nodemailer.createTransport({
      host: address, port, secure: s.security ? s.security === "ssl" : port === 465, ...(s.security === "starttls" ? { requireTLS: true } : {}),
      tls: { servername: isIP(host) ? undefined : host }, auth: { user: s.user, pass: s.pass }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    } as never);
  };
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
        if (/rate ?limit|limit exceeded|quota|too many/i.test(m)) throw new RetryLaterError(`Gmail asked us to slow down: ${m.slice(0, 150)}`);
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
  /** Microsoft access tokens last about an hour, and the refresh token is replaced each time it is used: save the new one. */
  async function msToken(c: ConnectionCtx): Promise<string> {
    const exp = Number(c.secret.expiresAt ?? 0);
    if (c.secret.accessToken && exp - Date.now() > 60_000) return c.secret.accessToken;
    if (!o.microsoft) throw new PermanentError("Microsoft sign-in is not set up on this server");
    let r: Record<string, any>;
    try { r = await call(f, msTokenUrl(), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: o.microsoft.clientId, client_secret: o.microsoft.clientSecret, grant_type: "refresh_token", refresh_token: need(c.secret, "refreshToken"), scope: MS_SCOPE }) }); }
    catch (e) {
      if (e instanceof PermanentError && !(e instanceof AuthError)) {
        if (/invalid_client|unauthorized_client/.test(e.detail.code ?? "")) throw new PermanentError("Microsoft refused this server's app credentials (the client secret may have expired). Ask the administrator to renew it.", e.detail);
        if (/invalid_grant|interaction_required|consent_required|login_required/.test(e.detail.code ?? "") || /AADSTS(70008|700082|50173|65001|50076|53003|50132|50078)/.test(e.message)) throw new AuthError("Microsoft no longer accepts this sign-in (it expired, was revoked, or needs approval). Reconnect Outlook.", e.detail);
      }
      throw e;
    }
    const secret = { ...c.secret, accessToken: String(r.access_token), expiresAt: String(Date.now() + Number(r.expires_in ?? 3600) * 1000), ...(r.refresh_token ? { refreshToken: String(r.refresh_token) } : {}) };
    await c.persist(secret, new Date(Number(secret.expiresAt))); c.secret = secret;
    return secret.accessToken;
  }
  /** Graph reports its reason in `error.code`. Sort it: the sign-in or permission is wrong (reconnect), the mailbox cannot send (final), or slow down (try later). */
  async function graphCall(url: string, init: RequestInit & { json?: unknown }): Promise<Record<string, any>> {
    try { return await call(f, url, init); }
    catch (e) {
      if (e instanceof PermanentError && !(e instanceof AuthError)) {
        const st = e.detail.status, code = e.detail.code ?? "";
        if (/MailboxNotEnabledForRESTAPI|MailboxNotSupportedForRESTAPI|MailboxNotFound|ErrorInvalidUser|ResourceNotFound/i.test(code)) throw new PermanentError("This Microsoft account has no mailbox that can send through Microsoft Graph (it needs Exchange Online or an Outlook.com mailbox).", e.detail);
        if (/ErrorQuotaExceeded|ErrorSendQuotaExceeded|ApplicationThrottled|MailboxConcurrency|TooManyRequests|ErrorServerBusy/i.test(code)) throw new RetryLaterError(`Microsoft asked us to slow down (${code})`);
        if (st === 401 || /InvalidAuthenticationToken|CompactToken|TokenExpired/i.test(code)) throw new AuthError("Microsoft no longer accepts this sign-in. Reconnect Outlook.", e.detail);
        if (st === 403) throw new AuthError("Microsoft did not allow sending from this account. Reconnect it and accept the Send mail permission (a work account may need an administrator's approval).", e.detail);
      }
      throw e;
    }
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
        case "outlook": {
          const token = await msToken(c);
          const me = await graphCall(`${msGraph}/me?$select=mail,userPrincipalName`, { headers: { authorization: `Bearer ${token}` } });
          return { meta: { email: String(me.mail || me.userPrincipalName || c.secret.email || "") } };
        }
        case "email_smtp": try { await (await mailer(c.secret)).verify(); return {}; } catch (e) { if (e instanceof PermanentError) throw e; const f2 = smtpFailure(e); throw f2 instanceof RetryLaterError ? new PermanentError(`The mail server did not answer: ${f2.message}`.slice(0, 300)) : f2; }
      }
    },

    async exchange(provider, code, opts): Promise<Exchanged> {
      if (provider === "outlook") {
        const redirect = o.microsoft?.redirectUri ?? o.redirectUri;
        if (!o.microsoft || !redirect) throw new PermanentError("Microsoft sign-in is not set up on this server");
        const r = await call(f, msTokenUrl(), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: o.microsoft.clientId, client_secret: o.microsoft.clientSecret, redirect_uri: redirect, grant_type: "authorization_code", scope: MS_SCOPE, ...(opts?.codeVerifier ? { code_verifier: opts.codeVerifier } : {}) }) });
        if (!r.refresh_token) throw new PermanentError("Microsoft did not return a refresh token. Connect again and accept every permission it lists.");
        if (!String(r.scope ?? "").toLowerCase().split(/\s+/).some((x) => x === "mail.send" || x.endsWith("/mail.send"))) throw new PermanentError("The Send mail permission was not granted, so Exora cannot send from this account. Connect again and accept it.");
        const expiresAt = new Date(Date.now() + Number(r.expires_in ?? 3600) * 1000);
        const base = { accessToken: String(r.access_token), refreshToken: String(r.refresh_token), expiresAt: String(expiresAt.getTime()) };
        const me = await graphCall(`${msGraph}/me?$select=mail,userPrincipalName,displayName`, { headers: { authorization: `Bearer ${base.accessToken}` } });
        const address = String(me.mail || me.userPrincipalName || "").trim().toLowerCase();
        if (!EMAIL_RE.test(address)) throw new PermanentError("Microsoft did not tell us a usable email address for this account.");
        return { secret: { ...base, email: address }, meta: { email: address, ...(me.displayName ? { displayName: String(me.displayName).slice(0, 100) } : {}) }, externalId: address, label: `Outlook: ${address}`, expiresAt };
      }
      if (provider === "google_sheets" || provider === "gmail") {
        const redirect = o.google?.redirectUri ?? o.redirectUri;
        if (!o.google || !redirect) throw new PermanentError("Google sign-in is not set up on this server");
        const r = await call(f, `${gtoken}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: o.google.clientId, client_secret: o.google.clientSecret, redirect_uri: redirect, grant_type: "authorization_code", ...(opts?.codeVerifier ? { code_verifier: opts.codeVerifier } : {}) }) });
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
        let info: { messageId?: string };
        try { info = await (await mailer(c.secret)).sendMail({ from, to: m.to, cc: e.cc, bcc: e.bcc, replyTo: e.replyTo, subject, text: m.text, html: e.html ?? textToHtml(m.text), attachments: e.attachments, headers: { "X-Exora-Key": m.key } }); }
        catch (err) { throw smtpFailure(err); }
        return { id: String(info.messageId) };
      }
      if (c.provider === "outlook") {
        const e = m.email ?? {};
        const r = await this.sendEmail(c, { to: [m.to], ...(e.cc?.length ? { cc: e.cc } : {}), ...(e.bcc?.length ? { bcc: e.bcc } : {}), ...(e.replyTo ? { replyTo: e.replyTo } : {}), subject: (e.subject ?? m.text.split("\n")[0]!).replace(/[\r\n]+/g, " ").slice(0, 200), text: m.text, html: e.html ?? textToHtml(m.text), ...(e.fromName ? { fromName: e.fromName } : {}), ...(e.attachments?.length ? { attachments: e.attachments } : {}), key: m.key });
        return { id: r.id ?? `outlook-${createHash("sha256").update(m.key).digest("hex").slice(0, 16)}` };
      }
      throw new PermanentError(`${c.provider} cannot send messages`);
    },

    /** One email, any of the three providers. What comes back is the provider ACCEPTING it, which is not the same as it arriving. */
    async sendEmail(c, m) {
      if (c.provider === "gmail") {
        checkEmail(m, 4 * 1024 * 1024);
        const token = await googleToken(c);
        const raw = await composeEmail({ fromAddress: need(c.secret, "email"), ...(m.fromName ? { fromName: m.fromName } : {}), to: m.to, ...(m.cc?.length ? { cc: m.cc } : {}), ...(m.bcc?.length ? { bcc: m.bcc } : {}), ...(m.replyTo ? { replyTo: m.replyTo } : {}),
          subject: m.subject, text: m.text, html: m.html, ...(m.attachments?.length ? { attachments: m.attachments } : {}), key: m.key, maxRecipients: EMAIL_LIMITS.recipientsPerMessage });
        const r = await gmailCall(`${gmail}/users/me/messages/send`, { method: "POST", headers: { authorization: `Bearer ${token}` }, json: { raw: raw.toString("base64url") } });
        return { id: String(r.id) };
      }
      if (c.provider === "outlook") {
        // Graph takes the whole message as JSON, files as base64, and the request is limited to about 4 MB: keep the files well under that.
        checkEmail(m, 2.5 * 1024 * 1024);
        const token = await msToken(c);
        const who = (list: string[]) => list.map((address) => ({ emailAddress: { address } }));
        const message = {
          subject: m.subject.replace(/[\r\n]+/g, " ").slice(0, 200), body: { contentType: "HTML", content: m.html },
          toRecipients: who(m.to), ...(m.cc?.length ? { ccRecipients: who(m.cc) } : {}), ...(m.bcc?.length ? { bccRecipients: who(m.bcc) } : {}), ...(m.replyTo ? { replyTo: who([m.replyTo]) } : {}),
          ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.filename, contentType: a.contentType, contentBytes: a.content.toString("base64") })) } : {}),
        };
        // 202 with no body: Graph does not say which message it made, so there is no id to keep.
        await graphCall(`${msGraph}/me/sendMail`, { method: "POST", headers: { authorization: `Bearer ${token}` }, json: { message, saveToSentItems: true } });
        return { id: null };
      }
      if (c.provider === "email_smtp") {
        checkEmail(m, 4 * 1024 * 1024);
        const from = bareAddress(need(c.secret, "from")), transport = await mailer(c.secret);
        let info: { messageId?: string; accepted?: unknown[]; rejected?: unknown[] };
        try {
          info = await transport.sendMail({
            from: m.fromName ? { name: m.fromName.replace(/[\r\n"]+/g, " ").slice(0, 100), address: from } : from, to: m.to, cc: m.cc, bcc: m.bcc, replyTo: m.replyTo,
            subject: m.subject.replace(/[\r\n]+/g, " ").slice(0, 200), text: m.text, html: m.html,
            attachments: m.attachments?.map((a) => ({ filename: a.filename.replace(/[\r\n/\\]+/g, "_").slice(0, 100), contentType: a.contentType, content: a.content })),
            messageId: `<${createHash("sha256").update(m.key).digest("hex").slice(0, 32)}@${from.split("@")[1] ?? "exora.invalid"}>`, headers: { "X-Exora-Key": m.key.replace(/[\r\n]+/g, " ").slice(0, 200) },
          });
        } catch (err) { throw smtpFailure(err); }
        if (Array.isArray(info.accepted) && info.accepted.length === 0) throw new PermanentError("The mail server turned away every recipient.");
        const turnedAway = Array.isArray(info.rejected) ? info.rejected.length : 0;
        return { id: info.messageId ? String(info.messageId) : null, ...(turnedAway ? { warning: `The mail server turned away ${turnedAway} of ${m.to.length + (m.cc?.length ?? 0) + (m.bcc?.length ?? 0)} recipients.` } : {}) };
      }
      throw new PermanentError(`${c.provider} cannot send email`);
    },

    /**
     * Asks Google to forget a saved sign-in. Microsoft has no way to revoke one token: the person can remove the app at
     * myaccount.microsoft.com, and our copy is erased either way. An already-revoked token is not an error.
     */
    async revoke(provider, secret) {
      if (provider !== "gmail") return;
      const token = secret.refreshToken || secret.accessToken;
      if (!token) return;
      try { await call(f, grevoke, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) }); }
      catch (e) { if (e instanceof PermanentError) return; throw e; }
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
