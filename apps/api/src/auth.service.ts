import type { CompanyProfileDto } from "@exora/shared";
import { BadRequestException, ConflictException, HttpException, Inject, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import type { Prisma, PrismaClient } from "@exora/db";
import { randomUUID } from "node:crypto";
import { audit } from "./audit";
import type { AuthContext } from "./auth.guard";
import { checkPassword, DUMMY_HASH, hashPassword, RateLimiter, randomToken, sha256, signAccess } from "./security";
import { ACCESS_TTL_SECONDS, CONFIG, PRISMA, REFRESH_TTL_DAYS, type ApiConfig } from "./tokens";

type Db = Prisma.TransactionClient;
export interface Tokens { accessToken: string; refreshToken: string; expiresIn: number; }
const DAY = 86_400_000;
const slug = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "org"}-${randomUUID().slice(0, 6)}`;
const BAD_LOGIN = "Wrong email or password";

@Injectable()
export class AuthService {
  private readonly failuresByAccount = new RateLimiter(5, 15 * 60_000);
  private readonly failuresByIp = new RateLimiter(30, 15 * 60_000);
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig) {}

  /** A session with its first refresh token. */
  private async openSession(db: Db, userId: string, ctx: Pick<AuthContext, "ip" | "userAgent">): Promise<Tokens> {
    const s = await db.session.create({ data: { userId, ip: ctx.ip, userAgent: ctx.userAgent?.slice(0, 300) } });
    return this.tokensFor(db, userId, s.id);
  }
  private async tokensFor(db: Db, userId: string, sessionId: string): Promise<Tokens> {
    const refreshToken = randomToken();
    await db.refreshToken.create({ data: { sessionId, tokenHash: sha256(refreshToken), expiresAt: new Date(Date.now() + REFRESH_TTL_DAYS * DAY) } });
    return { accessToken: await signAccess(this.config.jwtSecret, { userId, sessionId }), refreshToken, expiresIn: ACCESS_TTL_SECONDS };
  }

  /** Password sign-in and our own tokens exist only while legacyAuth is on. With Clerk they are gone and the routes answer 404. */
  private legacyOnly() { if (this.config.legacyAuth === false) throw new NotFoundException("Sign in with Clerk"); }

  async signup(b: { name: string; email: string; password: string; orgName: string }, ctx: Pick<AuthContext, "ip" | "userAgent">) {
    this.legacyOnly();
    const passwordHash = await hashPassword(b.password);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({ data: { name: b.name, email: b.email, passwordHash } });
        const org = await tx.organisation.create({ data: { name: b.orgName, slug: slug(b.orgName) } });
        await tx.membership.create({ data: { orgId: org.id, userId: user.id, role: "owner" } });
        await audit(tx, { orgId: org.id, actorUserId: user.id, action: "auth.signup", entity: "user", entityId: user.id, ...ctx });
        const tokens = await this.openSession(tx, user.id, ctx);
        return { user: { id: user.id, name: user.name, email: user.email }, organisation: { id: org.id, name: org.name }, tokens };
      });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") throw new ConflictException("An account with this email already exists");
      throw e;
    }
  }

  async login(b: { email: string; password: string }, ctx: Pick<AuthContext, "ip" | "userAgent">) {
    this.legacyOnly();
    const acct = `acct:${b.email}`, ip = `ip:${ctx.ip}`;
    if (this.failuresByAccount.blocked(acct) || this.failuresByIp.blocked(ip)) throw new HttpException("Too many attempts. Try again in a few minutes.", 429);
    const user = await this.prisma.user.findUnique({ where: { email: b.email } });
    const ok = await checkPassword(user?.passwordHash ?? DUMMY_HASH, b.password);
    if (!user || !user.passwordHash || !ok) {
      this.failuresByAccount.record(acct); this.failuresByIp.record(ip);
      await audit(this.prisma, { actorUserId: user?.id, action: "auth.login_failed", entity: "user", entityId: user?.id ?? "unknown", meta: { email: b.email }, ...ctx });
      throw new UnauthorizedException(BAD_LOGIN);
    }
    this.failuresByAccount.clear(acct);
    const tokens = await this.prisma.$transaction(async (tx) => { const t = await this.openSession(tx, user.id, ctx); await audit(tx, { actorUserId: user.id, action: "auth.login", entity: "user", entityId: user.id, ...ctx }); return t; });
    return { user: { id: user.id, name: user.name, email: user.email }, memberships: await this.memberships(user.id), tokens };
  }

  /**
   * Rotation with reuse detection. Each refresh token works once. Presenting a used one means it was
   * copied, so the whole session is revoked and both the thief and the owner must sign in again.
   */
  async refresh(token: string, ctx: Pick<AuthContext, "ip" | "userAgent">): Promise<Tokens> {
    this.legacyOnly();
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { session: true } });
    if (!row || row.session.revokedAt || row.expiresAt < new Date()) throw new UnauthorizedException("Sign in again");
    const taken = await this.prisma.refreshToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (taken.count === 0) {
      await this.prisma.session.update({ where: { id: row.sessionId }, data: { revokedAt: new Date(), revokedWhy: "refresh token reused" } });
      await audit(this.prisma, { actorUserId: row.session.userId, action: "auth.refresh_reuse", entity: "session", entityId: row.sessionId, ...ctx });
      throw new UnauthorizedException("Sign in again");
    }
    return this.prisma.$transaction(async (tx) => { await tx.session.update({ where: { id: row.sessionId }, data: { lastUsedAt: new Date() } }); return this.tokensFor(tx, row.session.userId, row.sessionId); });
  }

  /** A Clerk session is ended by Clerk in the browser; there is nothing to revoke here. */
  async logout(a: AuthContext) { if (a.provider === "clerk") return; await this.revoke(a.userId, a.sessionId, "signed out", a); }
  async revoke(userId: string, sessionId: string, why: string, ctx: Pick<AuthContext, "ip" | "userAgent">) {
    const r = await this.prisma.session.updateMany({ where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: new Date(), revokedWhy: why } });
    if (r.count) await audit(this.prisma, { actorUserId: userId, action: "auth.session_revoked", entity: "session", entityId: sessionId, meta: { why }, ...ctx });
    else if (!(await this.prisma.session.findFirst({ where: { id: sessionId, userId } }))) throw new NotFoundException("Session not found");
  }

  async sessions(userId: string, currentId: string) {
    const rows = await this.prisma.session.findMany({ where: { userId, revokedAt: null }, orderBy: { lastUsedAt: "desc" } });
    return rows.map((s) => ({ id: s.id, current: s.id === currentId, userAgent: s.userAgent, ip: s.ip, createdAt: s.createdAt.toISOString(), lastUsedAt: s.lastUsedAt.toISOString() }));
  }

  async memberships(userId: string) {
    const rows = await this.prisma.membership.findMany({ where: { userId, status: "active" }, include: { org: true } });
    return rows.map((m) => ({ orgId: m.orgId, orgName: m.org.name, role: m.role }));
  }
  /** First sign-in with Clerk: the person has no company yet. This creates theirs and makes them its owner. Only for someone with no active membership. */
  async onboard(a: AuthContext, orgName: string, profile: Partial<CompanyProfileDto> = {}) {
    return this.prisma.$transaction(async (tx) => {
      if (await tx.membership.findFirst({ where: { userId: a.userId, status: "active" } })) throw new ConflictException("You already belong to a company");
      const org = await tx.organisation.create({ data: { name: orgName, slug: slug(orgName), ...profile } });
      await tx.membership.create({ data: { orgId: org.id, userId: a.userId, role: "owner" } });
      await audit(tx, { orgId: org.id, actorUserId: a.userId, action: "auth.onboard", entity: "organisation", entityId: org.id, ip: a.ip, userAgent: a.userAgent });
      return { organisation: { id: org.id, name: org.name }, role: "owner" as const };
    });
  }
  /** `admin`: listed in AUTOMATION_ADMINS. `canUseAutomations`: may use the automation console (an administrator, or nobody is restricted). `automationOnly`: an administrator account the web app keeps in the console. The screens only use these to decide what to show; the guard checks every call. */
  async me(userId: string, admin = false) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return { user: { id: u.id, name: u.name, email: u.email, locale: u.locale }, memberships: await this.memberships(userId), admin, canUseAutomations: admin || !this.config.automationAdmins, automationOnly: admin && !!u.email && !!this.config.automationOnly?.some((a) => a.toLowerCase() === u.email!.toLowerCase()) };
  }

  /** Joins an organisation through an invite. A new person sets a name and password; an existing account must be signed in. */
  async acceptInvite(b: { token: string; name?: string; password?: string }, caller: AuthContext | undefined, ctx: Pick<AuthContext, "ip" | "userAgent">) {
    const invalid = new BadRequestException("This invite is invalid or has expired");
    const inv = await this.prisma.invite.findUnique({ where: { tokenHash: sha256(b.token) } });
    if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < new Date()) throw invalid;
    const existing = await this.prisma.user.findUnique({ where: { email: inv.email } });
    if (existing && caller?.userId !== existing.id) throw new UnauthorizedException(`Sign in as ${inv.email} to accept this invite`);
    if (!existing && this.config.legacyAuth === false) throw new UnauthorizedException(`Sign in with ${inv.email} first, then accept this invite`);
    if (!existing && (!b.name || !b.password)) throw new BadRequestException("Send a name and a password to create your account");
    const passwordHash = existing ? null : await hashPassword(b.password!);
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.invite.updateMany({ where: { id: inv.id, acceptedAt: null, revokedAt: null }, data: { acceptedAt: new Date() } });
      if (!claimed.count) throw invalid;
      const user = existing ?? await tx.user.create({ data: { name: b.name!, email: inv.email, passwordHash } });
      await tx.membership.upsert({ where: { orgId_userId: { orgId: inv.orgId, userId: user.id } }, create: { orgId: inv.orgId, userId: user.id, role: inv.role }, update: { role: inv.role, status: "active" } });
      await audit(tx, { orgId: inv.orgId, actorUserId: user.id, action: "invite.accepted", entity: "invite", entityId: inv.id, meta: { role: inv.role }, ...ctx });
      return { orgId: inv.orgId, role: inv.role, tokens: existing ? null : await this.openSession(tx, user.id, ctx) };
    });
  }
}
