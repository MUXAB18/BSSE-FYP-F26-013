import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { encryptSecret, parseKey, tenantClient, type PrismaClient } from "@exora/db";
import { webhookUrlProblem } from "@exora/domain";
import { connectionDto, PROVIDER_CATALOG, TOPICS, type ConnectionDto, type Provider } from "@exora/shared";
import { randomUUID } from "node:crypto";
import { audit } from "./audit";
import type { AuthContext } from "./auth.guard";
import { EmailAccountsService } from "./email/accounts.service";
import { sha256, signState, verifyState } from "./security";
import { CONFIG, PRISMA, type ApiConfig } from "./tokens";

type Actor = AuthContext & { orgId: string };
const REQUIRED: Partial<Record<Provider, string[]>> = { telegram_bot: ["botToken"], email_smtp: ["host", "port", "user", "pass", "from"], webhook: ["url"], whatsapp_cloud: ["phoneNumberId", "accessToken"] };
const FORMAT: Record<string, (v: string) => string | null> = {
  botToken: (v) => (/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(v) ? null : "That does not look like a bot token (12345:ABC...)"),
  port: (v) => (/^\d+$/.test(v) && +v >= 1 && +v <= 65535 ? null : "Port must be a number from 1 to 65535"),
  phoneNumberId: (v) => (/^\d{6,20}$/.test(v) ? null : "The phone number ID is digits only"),
  wabaId: (v) => (/^\d{6,20}$/.test(v) ? null : "The business account ID is digits only"),
  url: (v) => webhookUrlProblem(v),
  host: (v) => (/^[a-z0-9.-]{3,253}$/i.test(v) ? null : "Not a valid host name"),
};
const SOCIAL_SCOPES: Partial<Record<Provider, string>> = {
  facebook_page: "pages_show_list,pages_manage_posts,pages_messaging,pages_read_engagement",
  instagram: "instagram_basic,instagram_content_publish,instagram_manage_messages,pages_show_list",
  google_sheets: "https://www.googleapis.com/auth/spreadsheets",
  gmail: "https://www.googleapis.com/auth/gmail.send,openid,email",
};
const isGoogle = (p: Provider) => p === "google_sheets" || p === "gmail";

@Injectable()
export class ConnectionsService {
  private readonly key: Buffer;
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig, @Inject(EmailAccountsService) private readonly email: EmailAccountsService) { this.key = parseKey(config.encryptionKey); }
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  private toDto(c: { id: string; provider: string; label: string; status: string; meta: unknown; lastCheckedAt: Date | null; lastError: string | null; createdAt: Date }): ConnectionDto {
    return connectionDto.parse({ id: c.id, provider: c.provider, label: c.label, status: c.status, meta: c.meta, lastCheckedAt: c.lastCheckedAt?.toISOString() ?? null, lastError: c.lastError, createdAt: c.createdAt.toISOString() });
  }
  async list(orgId: string) { return (await this.db(orgId).connection.findMany({ orderBy: { createdAt: "asc" } })).map((c) => this.toDto(c)); }

  /** Which sign-in providers this server is set up for. The screen uses it to say "needs setup" instead of failing later. */
  oauthReady(): Record<string, boolean> {
    const o = this.config.oauth;
    return { facebook_page: !!(o?.fake || o?.meta), instagram: !!(o?.fake || o?.meta), google_sheets: !!(o?.fake || o?.google), gmail: !!(o?.fake || o?.google) };
  }

  /** Pasted credentials. Checked here, encrypted, and verified later by the worker (no outside call inside a request). */
  /** In free-only mode a provider that can charge money stays switched off, with the reason. */
  private assertAllowed(provider: Provider) {
    const info = PROVIDER_CATALOG[provider];
    if (this.config.freeOnly && info.cost === "may-cost") throw new ConflictException(`${info.name} can cost money (${info.costNote}) so it is switched off. The owner can allow it with FREE_ONLY=false.`);
  }
  /** Providers the catalog should show as unavailable right now. */
  blocked(): Provider[] { return (Object.values(PROVIDER_CATALOG)).filter((p) => this.config.freeOnly && p.cost === "may-cost").map((p) => p.id as Provider); }

  async connect(a: Actor, b: { provider: Provider; label: string; credentials: Record<string, string> }) {
    this.assertAllowed(b.provider);
    const info = PROVIDER_CATALOG[b.provider];
    if (info.auth !== "credentials") throw new BadRequestException("This one connects by signing in; use the sign-in button");
    const allowed = new Set(info.fields.map((f) => f.key));
    const errors: string[] = [];
    for (const k of Object.keys(b.credentials)) if (!allowed.has(k)) errors.push(`Unknown field "${k}"`);
    for (const k of REQUIRED[b.provider] ?? []) if (!b.credentials[k]?.trim()) errors.push(`${info.fields.find((f) => f.key === k)?.label ?? k} is required`);
    for (const [k, v] of Object.entries(b.credentials)) if (v.trim()) { const e = FORMAT[k]?.(v.trim()); if (e) errors.push(`${info.fields.find((f) => f.key === k)?.label ?? k}: ${e}`); }
    if (errors.length) throw new BadRequestException({ message: "Check the details", errors });

    const cred = Object.fromEntries(Object.entries(b.credentials).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    const externalId = b.provider === "telegram_bot" ? cred.botToken!.split(":")[0]! : b.provider === "whatsapp_cloud" ? cred.phoneNumberId! : b.provider === "email_smtp" ? `${cred.user}@${cred.host}` : sha256(cred.url!).slice(0, 16);
    // Only fields the catalog marks as not secret may be shown back; the webhook shows its host, never the path (the path is the key).
    const meta: Record<string, unknown> = Object.fromEntries(info.fields.filter((f) => !f.secret && cred[f.key]).map((f) => [f.key, cred[f.key]]));
    if (b.provider === "webhook") meta.host = new URL(cred.url!).hostname;
    if (b.provider === "telegram_bot") meta.botId = externalId;
    const id = randomUUID();
    try {
      const row = await this.db(a.orgId).$transaction(async (tx) => {
        const c = await tx.connection.create({ data: { id, provider: b.provider, label: b.label, externalId, status: "needs_attention", lastError: "Not checked yet", secretEnc: encryptSecret(this.key, cred, id), meta, scopes: [], createdBy: a.userId } as never });
        await tx.outbox.create({ data: { topic: TOPICS.connectionCheck, aggregateId: c.id, payload: { connectionId: c.id } } as never });
        await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "connection.created", entity: "connection", entityId: c.id, meta: { provider: b.provider }, ip: a.ip, userAgent: a.userAgent });
        return c;
      });
      return this.toDto(row);
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") throw new ConflictException("That account is already connected");
      throw e;
    }
  }

  /** Re-run the health check (the worker does it). Used after fixing a token. */
  async recheck(a: Actor, id: string) {
    const c = await this.db(a.orgId).connection.findUnique({ where: { id } });
    if (!c || c.status === "disconnected") throw new NotFoundException("Connection not found");
    await this.db(a.orgId).outbox.create({ data: { topic: TOPICS.connectionCheck, aggregateId: id, payload: { connectionId: id, at: Date.now() } } as never });
  }

  /** Queues one real test message. At most one a minute per mailbox, so a double click or a script cannot turn it into a mail cannon. */
  async testEmail(a: Actor, id: string, to: string) {
    const db = this.db(a.orgId);
    const c = await db.connection.findUnique({ where: { id } });
    if (!c || c.status === "disconnected") throw new NotFoundException("Connection not found");
    if (c.provider !== "gmail" && c.provider !== "email_smtp") throw new BadRequestException("Only email accounts can send a test email");
    if (c.status !== "connected") throw new ConflictException("Fix this connection first: it needs attention");
    const meta = (c.meta ?? {}) as { testRequestedAt?: number };
    if (meta.testRequestedAt && Date.now() - meta.testRequestedAt < 60_000) throw new ConflictException("A test email was just sent. Wait a minute and try again.");
    const at = Date.now();
    await db.$transaction(async (tx) => {
      await tx.connection.updateMany({ where: { id }, data: { meta: { ...(c.meta as object), testRequestedAt: at } as never } });
      await tx.outbox.create({ data: { topic: TOPICS.connectionTestEmail, aggregateId: id, payload: { connectionId: id, to, at } } as never });
    });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "connection.test_email", entity: "connection", entityId: id, ip: a.ip, userAgent: a.userAgent });
  }

  /** Forgets the credentials at once. The row stays so old automations show a clear "disconnected" error. */
  async disconnect(a: Actor, id: string) {
    const before = await this.db(a.orgId).connection.findUnique({ where: { id } });
    const r = await this.db(a.orgId).connection.updateMany({ where: { id, status: { not: "disconnected" } }, data: { status: "disconnected", secretEnc: null, lastError: "Disconnected by a team member" } });
    if (!r.count) throw new NotFoundException("Connection not found");
    // Ask Google to forget a Gmail sign-in. The saved secret goes to the worker still encrypted, so nothing readable sits in the queue.
    if (before?.provider === "gmail" && before.secretEnc) await this.db(a.orgId).outbox.create({ data: { topic: TOPICS.connectionRevoke, aggregateId: id, payload: { connectionId: id, provider: before.provider, secretEnc: before.secretEnc } } as never });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "connection.disconnected", entity: "connection", entityId: id, ip: a.ip, userAgent: a.userAgent });
  }

  /* ---- sign-in (OAuth) providers ---- */
  async oauthStart(a: Actor, provider: Provider) {
    this.assertAllowed(provider);
    const info = PROVIDER_CATALOG[provider], o = this.config.oauth;
    if (info.auth !== "oauth") throw new BadRequestException("This one uses pasted credentials");
    const state = await signState(this.config.jwtSecret, { orgId: a.orgId, userId: a.userId, provider });
    if (o?.fake) return { authorizeUrl: `${o.redirectUri}?code=fake-code-${randomUUID().slice(0, 8)}&state=${encodeURIComponent(state)}`, fake: true };
    const family = isGoogle(provider) ? o?.google : o?.meta;
    if (!o || !family) throw new ConflictException(`Not set up on this server yet: ${isGoogle(provider) ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET" : "META_APP_ID and META_APP_SECRET"} are missing. See docs/INTEGRATIONS.md.`);
    const q = new URLSearchParams({ client_id: "appId" in family ? family.appId : family.clientId, redirect_uri: o.redirectUri, response_type: "code", state, scope: SOCIAL_SCOPES[provider]!.split(",").join(isGoogle(provider) ? " " : ",") });
    if (isGoogle(provider)) { q.set("access_type", "offline"); q.set("prompt", "consent"); }
    return { authorizeUrl: `${isGoogle(provider) ? "https://accounts.google.com/o/oauth2/v2/auth" : "https://www.facebook.com/v21.0/dialog/oauth"}?${q}`, fake: false };
  }

  /** The browser comes back here. We keep only the one-time code, encrypted, and the worker swaps it for tokens. */
  async oauthCallback(q: { code?: string; state?: string; error?: string }, ctx: { ip: string | null; userAgent: string | null }): Promise<string> {
    const back = (s: string) => `${this.config.webBaseUrl}/connections?${s}`;
    const st = q.state ? await verifyState(this.config.jwtSecret, q.state) : null;
    if (!st) return back("error=" + encodeURIComponent("That sign-in link expired. Try again."));
    // A mailbox sign-in names its pending connection in the state and is finished by the email service (single use, PKCE, finished by the same person).
    if (st.pid) return this.email.oauthReturn({ ...st, pid: st.pid }, q, ctx);
    if (q.error || !q.code) return back("error=" + encodeURIComponent("The sign-in was cancelled."));
    const provider = st.provider as Provider, id = randomUUID();
    const db = this.db(st.orgId);
    await db.$transaction(async (tx) => {
      await tx.connection.create({ data: { id, provider, label: PROVIDER_CATALOG[provider].name, externalId: `pending-${id}`, status: "needs_attention", lastError: "Finishing sign-in", secretEnc: encryptSecret(this.key, { code: q.code! }, id), meta: {}, scopes: SOCIAL_SCOPES[provider]!.split(","), createdBy: st.userId } as never });
      await tx.outbox.create({ data: { topic: TOPICS.connectionExchange, aggregateId: id, payload: { connectionId: id, provider } } as never });
      await audit(tx as never, { orgId: st.orgId, actorUserId: st.userId, action: "connection.oauth_returned", entity: "connection", entityId: id, meta: { provider }, ...ctx });
    });
    return back(`connecting=${provider}`);
  }
}
