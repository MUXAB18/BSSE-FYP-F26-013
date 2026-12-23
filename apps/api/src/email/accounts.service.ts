import { ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, BadRequestException } from "@nestjs/common";
import { decryptSecret, encryptSecret, parseKey, tenantClient, type PrismaClient } from "@exora/db";
import { bareAddress } from "@exora/domain";
import { accountIssue, can, EMAIL_PROVIDERS, emailAccountDto, emailStatusDto, PROVIDER_CATALOG, TOPICS, type EmailAccountDto, type EmailSetupDto, type EmailStatusDto, type MailboxScope, type SmtpAccountBody } from "@exora/shared";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { audit } from "../audit";
import type { AuthContext } from "../auth.guard";
import { randomToken, RateLimiter, sha256, signState } from "../security";
import { CONFIG, PRISMA, type ApiConfig } from "../tokens";

export type Actor = AuthContext & { orgId: string; role: NonNullable<AuthContext["role"]> };
type OAuthProvider = "gmail" | "outlook";
export interface Row { id: string; provider: string; label: string; status: string; externalId: string | null; secretEnc: string | null; meta: unknown; lastCheckedAt: Date | null; lastError: string | null; createdBy: string | null; ownerUserId: string | null; isDefault: boolean; senderName: string | null; createdAt: Date }

/** The least each provider is asked for: send mail as the person, and learn which mailbox it is. Nothing that reads mail. */
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/gmail.send openid email";
const MICROSOFT_SCOPE = "Mail.Send User.Read offline_access";
/** A sign-in that has not come back and been finished by now is abandoned. */
const PENDING_MINUTES = 20;
const MAX_PENDING_PER_USER = 5;

const isPending = (r: { externalId: string | null }) => !!r.externalId?.startsWith("pending-");
const phaseOf = (r: { meta: unknown }) => String((r.meta as { phase?: string } | null)?.phase ?? "");
const enc = encodeURIComponent;
const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/**
 * Mailboxes (docs/EMAIL_INTEGRATION.md). A mailbox is a row of `connections`: Gmail and Outlook by signing in, SMTP by pasting the server
 * settings. Everything secret stays encrypted; what leaves this class is an allow-listed DTO.
 *
 * Signing in is hardened because it decides whose mail Exora may send:
 *  - the pending connection exists from the start; the signed `state` names it, so a state works once;
 *  - PKCE: the code is useless without the verifier, which never leaves our database;
 *  - the callback only parks the code. Linking happens in `finish`, called by the person who started, from the window that started
 *    (it must present the nonce the start returned), so a leaked state or a code planted by someone else cannot link a mailbox.
 */
@Injectable()
export class EmailAccountsService {
  private readonly key: Buffer;
  private readonly startLimit = new RateLimiter(20, 10 * 60_000);
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig) { this.key = parseKey(config.encryptionKey); }
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }
  private manager(a: Actor) { return can(a.role, "email.manage"); }

  /* ---- reading ---- */

  setup(): EmailSetupDto {
    const o = this.config.oauth;
    return { gmail: !!(o?.fake || o?.google), outlook: !!(o?.fake || o?.microsoft), fake: !!o?.fake };
  }

  private toDto(r: Row, a: Actor): EmailAccountDto {
    const m = (r.meta ?? {}) as Record<string, unknown>;
    const connected = r.status === "connected";
    // A new SMTP account waits for its first check ("Not checked yet"); until that answers it is being connected, not broken.
    // "phase" is about the sign-in, "status" about the mailbox: a mailbox that worked and stopped is phase "ready" with status "needs_attention";
    // "failed" is only a sign-in that never finished, so its reason is never mixed up with an expired or revoked sign-in.
    const phase = connected ? "ready" : (isPending(r) && r.secretEnc) || r.lastError === "Not checked yet" ? "connecting" : isPending(r) ? "failed" : "ready";
    const address = typeof m.email === "string" && m.email ? m.email : typeof m.from === "string" && m.from ? bareAddress(m.from) : null;
    const mine = r.ownerUserId === a.userId;
    return emailAccountDto.parse({
      id: r.id, provider: r.provider, label: r.label, address, senderName: r.senderName, status: r.status, phase, issue: accountIssue({ provider: r.provider, status: r.status, phase, raw: r.lastError }),
      /* the raw reason is for the administrator; everyone else gets the sentence above */ detail: this.manager(a) ? r.lastError : null, lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
      isDefault: r.isDefault, scope: r.ownerUserId ? "personal" : "shared", mine, canManage: r.ownerUserId ? mine || this.manager(a) : this.manager(a),
      dailyLimit: PROVIDER_CATALOG[r.provider as "gmail"]?.dailyLimit ?? null, createdAt: r.createdAt.toISOString(),
    });
  }

  /** Abandoned sign-ins and old failures. Done when the list is read, so there is no job to forget to run. */
  private async purge(orgId: string) {
    const db = this.db(orgId), now = Date.now(), pending = { externalId: { startsWith: "pending-" }, provider: { in: [...EMAIL_PROVIDERS] } };
    await db.connection.deleteMany({ where: { ...pending, secretEnc: { not: null }, createdAt: { lt: new Date(now - PENDING_MINUTES * 60_000) }, NOT: { meta: { path: ["phase"], equals: "exchanging" } } } });
    // A sign-in link lasts 10 minutes, so one that has had no answer after 15 can never finish: stop showing it as "Connecting".
    await db.connection.deleteMany({ where: { ...pending, secretEnc: null, createdAt: { lt: new Date(now - 15 * 60_000) } } });
    await db.connection.deleteMany({ where: { ...pending, secretEnc: { not: null }, createdAt: { lt: new Date(now - 24 * 3_600_000) } } });
  }

  /** Shared mailboxes and your own. Someone with email.manage also sees the rest, to be able to remove a leaver's. */
  /** For the banner: who can send, and which accounts need a new sign-in. Built from the same list, so it always agrees with the account cards. */
  async status(a: Actor): Promise<EmailStatusDto> {
    const all = await this.list(a), real = all.filter((x) => x.phase !== "connecting");
    return emailStatusDto.parse({
      canSend: real.some((x) => x.status === "connected"), accounts: real.length,
      problems: real.filter((x) => x.status !== "connected" && x.issue).map((x) => ({ id: x.id, label: x.label, provider: x.provider, issue: x.issue })),
    });
  }

  async list(a: Actor): Promise<EmailAccountDto[]> {
    await this.purge(a.orgId);
    const rows = await this.db(a.orgId).connection.findMany({ where: { provider: { in: [...EMAIL_PROVIDERS] }, status: { not: "disconnected" } }, orderBy: { createdAt: "asc" } }) as Row[];
    const seen = rows.filter((r) => this.manager(a) || (r.ownerUserId === null || r.ownerUserId === a.userId)).filter((r) => !isPending(r) || r.createdBy === a.userId);
    return seen.sort((x, y) => Number(y.isDefault) - Number(x.isDefault) || x.createdAt.getTime() - y.createdAt.getTime()).map((r) => this.toDto(r, a));
  }

  private async load(a: Actor, id: string): Promise<Row> {
    const r = await this.db(a.orgId).connection.findUnique({ where: { id } }) as Row | null;
    if (!r || !(EMAIL_PROVIDERS as readonly string[]).includes(r.provider) || r.status === "disconnected") throw new NotFoundException("We could not find that email account.");
    // Someone else's personal mailbox does not exist, as far as an ordinary member can tell.
    if (r.ownerUserId && r.ownerUserId !== a.userId && !this.manager(a)) throw new NotFoundException("We could not find that email account.");
    if (isPending(r) && r.createdBy !== a.userId) throw new NotFoundException("We could not find that email account.");
    return r;
  }
  private assertCanManage(a: Actor, r: Row) {
    const ok = r.ownerUserId ? r.ownerUserId === a.userId || this.manager(a) : this.manager(a);
    if (!ok) throw new ForbiddenException(r.ownerUserId ? "Only the person who connected this email account, or your company owner, can change it." : "Only your company owner can change an email account that is shared with the company.");
  }
  private assertMayAdd(a: Actor, scope: MailboxScope) { if (scope === "shared" && !this.manager(a)) throw new ForbiddenException("Only your company owner can add an email account for the whole company. Connect it as your own instead."); }

  /**
   * The mailbox a message goes out through. A named one must be connected and yours to use (a shared one, or your own: nobody sends
   * as someone else's personal mailbox, a manager included). Unnamed: your default, else the company default, else the only one there is.
   */
  async resolveForSend(a: { orgId: string; userId: string }, accountId?: string): Promise<Row> {
    const r = await this.pick(a, accountId);
    if (r.status !== "connected") throw new ConflictException(accountIssue({ provider: r.provider, status: r.status, phase: "ready", raw: r.lastError })?.message ?? "This email account needs to be reconnected first.");
    return r;
  }

  /** The same choice without insisting that it works right now: a draft may be saved against an account that needs reconnecting. */
  async pick(a: { orgId: string; userId: string }, accountId?: string): Promise<Row> {
    const rows = await this.db(a.orgId).connection.findMany({ where: { provider: { in: [...EMAIL_PROVIDERS] }, status: { not: "disconnected" }, OR: [{ ownerUserId: null }, { ownerUserId: a.userId }] } }) as Row[];
    const usable = rows.filter((r) => !isPending(r));
    let r: Row | undefined;
    if (accountId) {
      r = usable.find((x) => x.id === accountId);
      if (!r) throw new NotFoundException("That email account is not available to you. Please choose another one.");
    } else {
      r = usable.find((x) => x.isDefault && x.ownerUserId === a.userId) ?? usable.find((x) => x.isDefault && x.ownerUserId === null) ?? (usable.length === 1 ? usable[0] : undefined);
      if (!r) throw new BadRequestException(usable.length ? "Please choose which email account to send from." : "Connect your email first. You can do it in Settings, under Email.");
    }
    return r;
  }

  /* ---- signing in (Gmail, Outlook) ---- */

  async oauthStart(a: Actor, provider: OAuthProvider, scope: MailboxScope) {
    this.assertMayAdd(a, scope);
    if (this.startLimit.blocked(a.userId)) throw new HttpException("You have tried to connect several times in a row. Please wait a few minutes and try again.", 429);
    const o = this.config.oauth, family = provider === "gmail" ? o?.google : o?.microsoft;
    if (!o?.fake && !family) {
      // The names of the missing settings are for whoever runs the server, which is the administrator (email.manage), not for everyone.
      const names = provider === "gmail" ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET" : "MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET";
      throw new ConflictException(this.manager(a) ? `${PROVIDER_CATALOG[provider].name} sign-in is not set up on this server yet: ${names} are missing. See docs/EMAIL_INTEGRATION.md.` : `${PROVIDER_CATALOG[provider].name} sign-in is not available yet. Please ask your administrator or contact support.`);
    }
    this.startLimit.record(a.userId);
    await this.purge(a.orgId);
    const db = this.db(a.orgId);
    if (await db.connection.count({ where: { createdBy: a.userId, externalId: { startsWith: "pending-" }, provider: { in: [...EMAIL_PROVIDERS] } } }) >= MAX_PENDING_PER_USER) throw new HttpException("You have several sign-ins in progress. Please finish or cancel them first.", 429);

    const id = randomUUID(), verifier = randomToken(), nonce = randomToken();
    await db.$transaction(async (tx) => {
      await tx.connection.create({ data: { id, provider, label: `Connecting ${PROVIDER_CATALOG[provider].name}`, externalId: `pending-${id}`, status: "needs_attention", lastError: "Waiting for you to sign in",
        secretEnc: encryptSecret(this.key, { codeVerifier: verifier, nonceHash: sha256(nonce) }, id), meta: { phase: "awaiting_code" }, scopes: [], createdBy: a.userId, ownerUserId: scope === "personal" ? a.userId : null } as never });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.signin_started", entity: "connection", entityId: id, meta: { provider, scope }, ip: a.ip, userAgent: a.userAgent });
    });
    const state = await signState(this.config.jwtSecret, { orgId: a.orgId, userId: a.userId, provider, pid: id });
    if (o?.fake) return { authorizeUrl: `${o.redirectUri}?code=fake-code-${randomUUID().slice(0, 8)}&state=${enc(state)}`, pendingId: id, nonce, fake: true };
    const redirect = (provider === "gmail" ? o!.google!.redirectUri : o!.microsoft!.redirectUri) ?? o!.redirectUri;
    const q = new URLSearchParams({ client_id: family!.clientId, redirect_uri: redirect, response_type: "code", state, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" });
    if (provider === "gmail") {
      q.set("scope", GOOGLE_SCOPE); q.set("access_type", "offline"); q.set("prompt", "consent");           // consent again, or Google sends no refresh token the second time
      return { authorizeUrl: `https://accounts.google.com/o/oauth2/v2/auth?${q}`, pendingId: id, nonce, fake: false };
    }
    q.set("scope", MICROSOFT_SCOPE); q.set("response_mode", "query"); q.set("prompt", "select_account");   // let the person pick which Microsoft account
    return { authorizeUrl: `https://login.microsoftonline.com/${enc(o!.microsoft!.tenant || "common")}/oauth2/v2.0/authorize?${q}`, pendingId: id, nonce, fake: false };
  }

  /**
   * The provider sent the browser back. Park the one-time code on the pending connection and send the person to the console, which
   * finishes the sign-in. Nothing is linked here: the callback carries no login, only the signed state.
   */
  async oauthReturn(st: { orgId: string; userId: string; provider: string; pid: string }, q: { code?: string; error?: string }, ctx: { ip: string | null; userAgent: string | null }): Promise<string> {
    const back = (s: string) => `${this.config.webBaseUrl}/settings?tab=email&${s}`;
    const fail = (m: string) => back(`error=${enc(m)}`);
    const db = this.db(st.orgId);
    const row = await db.connection.findUnique({ where: { id: st.pid } }) as Row | null;
    if (!row || !isPending(row) || row.createdBy !== st.userId || row.provider !== st.provider || phaseOf(row) !== "awaiting_code" || !row.secretEnc) return fail("That sign-in link has expired or was already used. Please start again.");
    if (q.error || !q.code || q.code.length > 4000) { await db.connection.deleteMany({ where: { id: row.id } }); return fail("The sign-in was cancelled, so nothing was connected."); }
    let secret: { codeVerifier: string; nonceHash: string };
    try { secret = decryptSecret(this.key, row.secretEnc, row.id); } catch { await db.connection.deleteMany({ where: { id: row.id } }); return fail("That sign-in could not be read. Please start again."); }
    // Conditional on the phase, so two arrivals of the same link cannot both win.
    const won = await db.connection.updateMany({ where: { id: row.id, meta: { path: ["phase"], equals: "awaiting_code" } }, data: { meta: { phase: "awaiting_finish" }, lastError: "Finish the sign-in in Exora", secretEnc: encryptSecret(this.key, { ...secret, code: q.code }, row.id) } });
    if (!won.count) return fail("That sign-in link was already used. Please start again.");
    await audit(this.prisma, { orgId: st.orgId, actorUserId: st.userId, action: "email.signin_returned", entity: "connection", entityId: row.id, meta: { provider: row.provider }, ...ctx });
    return back(`pending=${row.id}&provider=${row.provider}`);
  }

  /** Called by the person who started, from the window that started: only that window has the nonce. Queues the exchange for the worker. */
  async oauthFinish(a: Actor, b: { pendingId: string; nonce: string }): Promise<EmailAccountDto> {
    const db = this.db(a.orgId);
    const row = await db.connection.findUnique({ where: { id: b.pendingId } }) as Row | null;
    if (!row || !isPending(row) || row.createdBy !== a.userId || !(EMAIL_PROVIDERS as readonly string[]).includes(row.provider)) throw new NotFoundException("We could not find that sign-in. Please start again.");
    const phase = phaseOf(row);
    if (phase === "awaiting_code") throw new ConflictException("Please finish signing in on the Google or Microsoft page first.");
    if (phase !== "awaiting_finish" || !row.secretEnc) throw new ConflictException("This sign-in is already being finished.");
    let secret: { codeVerifier: string; nonceHash: string; code: string };
    try { secret = decryptSecret(this.key, row.secretEnc, row.id); } catch { await db.connection.deleteMany({ where: { id: row.id } }); throw new ConflictException("That sign-in could not be read. Please start again."); }
    const given = Buffer.from(sha256(b.nonce)), want = Buffer.from(secret.nonceHash ?? "");
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      await db.connection.deleteMany({ where: { id: row.id } });                    // a wrong nonce ends the sign-in: it cannot be guessed at
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "email.signin_refused", entity: "connection", entityId: row.id, ip: a.ip, userAgent: a.userAgent });
      throw new ForbiddenException("This sign-in was not started in this window. Please start again.");
    }
    await db.$transaction(async (tx) => {
      const moved = await tx.connection.updateMany({ where: { id: row.id, meta: { path: ["phase"], equals: "awaiting_finish" } }, data: { meta: { phase: "exchanging" }, lastError: "Finishing sign-in", secretEnc: encryptSecret(this.key, { code: secret.code, codeVerifier: secret.codeVerifier }, row.id) } });
      if (!moved.count) throw new ConflictException("This sign-in is already being finished.");
      await tx.outbox.create({ data: { topic: TOPICS.connectionExchange, aggregateId: row.id, payload: { connectionId: row.id, provider: row.provider } } as never });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.signin_finished", entity: "connection", entityId: row.id, meta: { provider: row.provider }, ip: a.ip, userAgent: a.userAgent });
    });
    return this.toDto((await db.connection.findUnique({ where: { id: row.id } })) as Row, a);
  }

  /* ---- SMTP ---- */

  /** Pasted server settings. Encrypted here, tried by the worker (no outside call inside a request). */
  async createSmtp(a: Actor, b: SmtpAccountBody): Promise<EmailAccountDto> {
    this.assertMayAdd(a, b.scope);
    const id = randomUUID(), from = bareAddress(b.from);
    const cred = { host: b.host, port: String(b.port), security: b.security, user: b.user, pass: b.pass, from: b.from };
    try {
      const row = await this.db(a.orgId).$transaction(async (tx) => {
        const c = await tx.connection.create({ data: { id, provider: "email_smtp", label: b.label, externalId: `${b.user}@${b.host}`, status: "needs_attention", lastError: "Not checked yet", secretEnc: encryptSecret(this.key, cred, id),
          meta: { host: b.host, port: String(b.port), security: b.security, email: from }, scopes: [], createdBy: a.userId, ownerUserId: b.scope === "personal" ? a.userId : null, senderName: b.senderName ?? null } as never });
        await tx.outbox.create({ data: { topic: TOPICS.connectionCheck, aggregateId: c.id, payload: { connectionId: c.id } } as never });
        await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.account_added", entity: "connection", entityId: c.id, meta: { provider: "email_smtp", scope: b.scope, host: b.host }, ip: a.ip, userAgent: a.userAgent });
        return c as Row;
      });
      return this.toDto(row, a);
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") throw new ConflictException("That email account is already connected.");
      throw e;
    }
  }

  /* ---- managing ---- */

  async update(a: Actor, id: string, b: { label?: string; senderName?: string | null; isDefault?: boolean }): Promise<EmailAccountDto> {
    const r = await this.load(a, id);
    this.assertCanManage(a, r);
    if (isPending(r)) throw new ConflictException("Finish signing in first");
    if (b.isDefault && r.status !== "connected") throw new ConflictException("Only a working account can be your default. Reconnect it first.");
    const db = this.db(a.orgId);
    await db.$transaction(async (tx) => {
      // One default for each owner (and one for the shared ones): clear the old one before setting the new, or the unique index refuses.
      if (b.isDefault) await tx.connection.updateMany({ where: { ownerUserId: r.ownerUserId, isDefault: true, id: { not: id } }, data: { isDefault: false } });
      await tx.connection.updateMany({ where: { id }, data: { ...(b.label !== undefined ? { label: b.label } : {}), ...(b.senderName !== undefined ? { senderName: b.senderName } : {}), ...(b.isDefault !== undefined ? { isDefault: b.isDefault } : {}) } });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.account_changed", entity: "connection", entityId: id, meta: { fields: Object.keys(b) }, ip: a.ip, userAgent: a.userAgent });
    });
    return this.toDto((await db.connection.findUnique({ where: { id } })) as Row, a);
  }

  /** Run the health check again (the worker does it): after fixing a password, or to see whether a reconnect worked. */
  async recheck(a: Actor, id: string) {
    const r = await this.load(a, id);
    this.assertCanManage(a, r);
    if (isPending(r)) throw new ConflictException("Finish signing in first");
    await this.db(a.orgId).outbox.create({ data: { topic: TOPICS.connectionCheck, aggregateId: id, payload: { connectionId: id, at: Date.now() } } as never });
  }

  /**
   * Removes the mailbox and its saved sign-in at once. Messages that were still waiting to go through it fail with a plain reason
   * (they are not quietly sent from some other mailbox); messages already sent keep their history. Google is asked to forget the sign-in.
   */
  async remove(a: Actor, id: string) {
    const r = await this.load(a, id);
    this.assertCanManage(a, r);
    await this.db(a.orgId).$transaction(async (tx) => {
      if (!isPending(r)) {
        await tx.emailMessage.updateMany({ where: { connectionId: id, status: "queued" }, data: { status: "failed", errorCode: "no_account", error: "The email account was removed before this was sent.", lockedUntil: null } });
        // The saved sign-in goes to the worker still encrypted (the key is the connection id), so nothing readable sits in the queue.
        // Rules that send through this mailbox are switched off rather than left to fail on every event; their screen says why.
        await tx.automation.updateMany({ where: { orgId: a.orgId, enabled: true, actions: { array_contains: [{ type: "send_email", accountId: id }] } }, data: { enabled: false } });
        if (r.provider === "gmail" && r.secretEnc) await tx.outbox.create({ data: { topic: TOPICS.connectionRevoke, aggregateId: id, payload: { connectionId: id, provider: r.provider, secretEnc: r.secretEnc } } as never });
      }
      await tx.connection.deleteMany({ where: { id } });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: isPending(r) ? "email.signin_cancelled" : "email.account_removed", entity: "connection", entityId: id, meta: { provider: r.provider }, ip: a.ip, userAgent: a.userAgent });
    });
  }
}
