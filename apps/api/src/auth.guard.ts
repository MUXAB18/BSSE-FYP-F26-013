import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { PrismaClient } from "@exora/db";
import { can, isAdminOnly, uuid, type Permission, type Role } from "@exora/shared";
import { audit } from "./audit";
import { verifyAccess } from "./security";
import { CONFIG, PRISMA, type ApiConfig } from "./tokens";

const PUBLIC = "exora:public", USER_ONLY = "exora:user-only", PERMISSION = "exora:permission";
/** No sign-in needed. */
export const Public = () => SetMetadata(PUBLIC, true);
/** Needs a signed-in user but no organisation (sign-out, "who am I", sessions). */
export const UserOnly = () => SetMetadata(USER_ONLY, true);
/** Needs a signed-in member of the organisation in X-Org-Id whose role holds this permission. */
export const Requires = (p: Permission) => SetMetadata(PERMISSION, p);
export const ROUTE_META = { PUBLIC, USER_ONLY, PERMISSION };

/** `admin`: signed in with Clerk and listed in AUTOMATION_ADMINS. */
export interface AuthContext { userId: string; sessionId: string; provider?: "clerk" | "legacy"; admin?: boolean; orgId: string | null; role: Role | null; ip: string | null; userAgent: string | null; }
type Req = { headers: Record<string, string | undefined>; ip?: string; exoraAuth?: AuthContext };

/**
 * The one guard for the whole API (deny by default): a route must say @Public, @UserOnly or @Requires.
 * Then: a valid access token, a session that has not been revoked, and for organisation routes an
 * active membership in the organisation named by X-Org-Id whose role holds the permission.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector, @Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC, targets);
    const userOnly = this.reflector.getAllAndOverride<boolean>(USER_ONLY, targets);
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION, targets);
    const req = ctx.switchToHttp().getRequest<Req>();
    const base = { ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null };

    // Public routes may still be called by a signed-in user (accepting an invite as an existing account).
    const auth = await this.authenticate(req);
    if (isPublic) { if (auth) req.exoraAuth = { ...auth, orgId: null, role: null, ...base }; return true; }
    if (!userOnly && !permission) throw new ForbiddenException("This route has no access rule");
    if (!auth) throw new UnauthorizedException("Sign in first");
    if (userOnly) { req.exoraAuth = { ...auth, orgId: null, role: null, ...base }; return true; }

    const org = uuid.safeParse(req.headers["x-org-id"]);
    if (!org.success) throw new UnauthorizedException("Send a valid X-Org-Id header");
    const m = await this.prisma.membership.findUnique({ where: { orgId_userId: { orgId: org.data, userId: auth.userId } } });
    // Same answer for "not a member" and "no such organisation": nothing leaks about which exist.
    if (!m || m.status !== "active") throw new ForbiddenException("You do not have access to this organisation");
    if (!can(m.role, permission!)) {
      // A refused attempt by a real member is part of the trail (who tried what). A failure to write it must not change the answer.
      const r = ctx.switchToHttp().getRequest<Req & { method?: string; routeOptions?: { url?: string } }>();
      await audit(this.prisma, { orgId: org.data, actorUserId: auth.userId, action: "access.denied", entity: "route", entityId: `${r.method ?? "?"} ${r.routeOptions?.url ?? "?"}`.slice(0, 200), meta: { permission, role: m.role }, outcome: "denied", ip: base.ip, userAgent: base.userAgent }).catch(() => undefined);
      throw new ForbiddenException("Your role cannot do this");
    }
    if (this.config.automationAdmins && isAdminOnly(permission!) && !auth.admin) throw new ForbiddenException("Automation is for the administrator only");
    req.exoraAuth = { ...auth, orgId: org.data, role: m.role, ...base };
    return true;
  }

  private async authenticate(req: Req): Promise<{ userId: string; sessionId: string; provider: "clerk" | "legacy"; admin: boolean } | null> {
    const h = req.headers.authorization;
    if (!h?.startsWith("Bearer ")) return null;
    if (this.config.clerk) {
      const c = await this.config.clerk.verify(h.slice(7));
      if (c) { const u = await this.userForClerk(c.clerkUserId); return u ? { userId: u.id, sessionId: c.sessionId, provider: "clerk", admin: this.isAdmin(u.email) } : null; }
    }
    if (this.config.legacyAuth === false) return null;
    const claims = await verifyAccess(this.config.jwtSecret, h.slice(7));
    if (!claims) return null;
    const s = await this.prisma.session.findUnique({ where: { id: claims.sessionId } });
    // A revoked session stops working at once, not when its 15 minute token runs out.
    if (!s || s.revokedAt || s.userId !== claims.userId) return null;
    return { ...claims, provider: "legacy", admin: false };
  }

  /** An administrator is a Clerk user whose email (verified by Clerk when the account was linked) is on the list. */
  private isAdmin(email: string | null): boolean {
    const e = email?.toLowerCase();
    return !!e && !!this.config.automationAdmins?.some((a) => a.toLowerCase() === e);
  }

  /** The local user for a Clerk user. The first time someone appears they are linked to an existing account with the same verified email, or created with no organisation (they set one up on first sign-in). */
  private async userForClerk(clerkUserId: string): Promise<{ id: string; email: string | null } | null> {
    const known = await this.prisma.user.findUnique({ where: { clerkUserId }, select: { id: true, email: true } });
    if (known) return known;
    if (!this.config.clerk) return null;
    try {
      const p = await this.config.clerk.profile(clerkUserId);
      const byEmail = p.email ? await this.prisma.user.findUnique({ where: { email: p.email } }) : null;
      if (byEmail) {
        // Another Clerk user already owns this account: refuse rather than share it.
        if (byEmail.clerkUserId && byEmail.clerkUserId !== clerkUserId) return null;
        const linked = await this.prisma.user.update({ where: { id: byEmail.id }, data: { clerkUserId } });
        return { id: linked.id, email: linked.email };
      }
      const made = await this.prisma.user.create({ data: { name: p.name, email: p.email, clerkUserId } });
      return { id: made.id, email: made.email };
    } catch (e) {
      // Two first requests at once: the other one created the row.
      if ((e as { code?: string }).code === "P2002") return (await this.prisma.user.findUnique({ where: { clerkUserId }, select: { id: true, email: true } })) ?? null;
      return null;
    }
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => ctx.switchToHttp().getRequest<Req>().exoraAuth as AuthContext);
/** For routes that may or may not have a signed-in caller. */
export const MaybeAuth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext | undefined => ctx.switchToHttp().getRequest<Req>().exoraAuth);
