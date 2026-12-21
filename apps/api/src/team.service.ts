import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type PrismaClient, tenantClient } from "@exora/db";
import { canAssignRole, canManageMember, type Role } from "@exora/shared";
import { audit } from "./audit";
import type { AuthContext } from "./auth.guard";
import { randomToken, sha256 } from "./security";
import { CONFIG, INVITE_TTL_DAYS, PRISMA, type ApiConfig } from "./tokens";

type Actor = AuthContext & { orgId: string; role: Role };
const DAY = 86_400_000;

@Injectable()
export class TeamService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  async members(orgId: string) {
    const rows = await this.db(orgId).membership.findMany({ include: { user: true }, orderBy: { id: "asc" } } as never) as unknown as { id: string; role: Role; status: string; user: { id: string; name: string; email: string | null } }[];
    return rows.map((m) => ({ id: m.id, userId: m.user.id, name: m.user.name, email: m.user.email, role: m.role, status: m.status }));
  }

  /** The token is shown once and only its hash is kept, so a database leak does not hand out working invites. */
  async invite(a: Actor, b: { email: string; role: Role }) {
    if (!canAssignRole(a.role, b.role)) throw new ForbiddenException("You cannot invite someone into that role");
    const user = await this.prisma.user.findUnique({ where: { email: b.email } });
    if (user && await this.prisma.membership.findFirst({ where: { orgId: a.orgId, userId: user.id, status: "active" } })) throw new ConflictException("That person is already in your team");
    const token = randomToken();
    const invite = await this.db(a.orgId).$transaction(async (tx) => {
      await tx.invite.updateMany({ where: { email: b.email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      const i = await tx.invite.create({ data: { email: b.email, role: b.role, tokenHash: sha256(token), invitedBy: a.userId, expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * DAY) } as never });
      await audit(tx, { orgId: a.orgId, actorUserId: a.userId, action: "invite.created", entity: "invite", entityId: i.id, meta: { email: b.email, role: b.role }, ip: a.ip, userAgent: a.userAgent });
      return i;
    });
    return { id: invite.id, email: invite.email, role: invite.role, expiresAt: invite.expiresAt.toISOString(), token, acceptUrl: `${this.config.webBaseUrl}/accept-invite?token=${token}` };
  }

  async invites(orgId: string) {
    const rows = await this.db(orgId).invite.findMany({ where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
    return rows.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt.toISOString() }));
  }
  async revokeInvite(a: Actor, id: string) {
    const r = await this.db(a.orgId).invite.updateMany({ where: { id, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw new NotFoundException("Invite not found");
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "invite.revoked", entity: "invite", entityId: id, ip: a.ip, userAgent: a.userAgent });
  }

  async changeRole(a: Actor, membershipId: string, role: Role) {
    const m = await this.target(a, membershipId);
    if (!canAssignRole(a.role, role)) throw new ForbiddenException("You cannot give that role");
    await this.keepAnOwner(a.orgId, m.role, m.id);
    await this.db(a.orgId).membership.updateMany({ where: { id: m.id }, data: { role } });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "member.role_changed", entity: "membership", entityId: m.id, meta: { from: m.role, to: role }, ip: a.ip, userAgent: a.userAgent });
    return { id: m.id, role };
  }
  async suspend(a: Actor, membershipId: string) {
    const m = await this.target(a, membershipId);
    await this.keepAnOwner(a.orgId, m.role, m.id);
    await this.db(a.orgId).membership.updateMany({ where: { id: m.id }, data: { status: "suspended" } });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "member.suspended", entity: "membership", entityId: m.id, ip: a.ip, userAgent: a.userAgent });
  }

  private async target(a: Actor, id: string) {
    const m = await this.db(a.orgId).membership.findUnique({ where: { id } });
    if (!m) throw new NotFoundException("Member not found");
    if (m.userId === a.userId) throw new BadRequestException("You cannot change your own membership");
    if (!canManageMember(a.role, m.role)) throw new ForbiddenException("You cannot manage this member");
    return m;
  }
  private async keepAnOwner(orgId: string, current: Role, id: string) {
    if (current !== "owner") return;
    const others = await this.db(orgId).membership.count({ where: { role: "owner", status: "active", id: { not: id } } });
    if (!others) throw new ConflictException("An organisation must keep at least one owner");
  }
}
