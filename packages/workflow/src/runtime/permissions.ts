import type { PrismaClient } from "@exora/db";
import { ROLE_PERMISSIONS, type Role } from "@exora/shared";

/** How the engine asks "may this person do that?". The default reads memberships; tests and other hosts can supply their own. */
export interface PermissionPort {
  /** The person's role in the company, or null when they are not an active member. */
  roleOf(orgId: string, userId: string): Promise<string | null>;
  /** Everything the person may do in the company. */
  permissionsOf(orgId: string, userId: string): Promise<ReadonlySet<string>>;
}

export class DbPermissions implements PermissionPort {
  constructor(private readonly prisma: PrismaClient) {}
  async roleOf(orgId: string, userId: string) {
    const m = await this.prisma.membership.findFirst({ where: { orgId, userId, status: "active" }, select: { role: true } });
    return m?.role ?? null;
  }
  async permissionsOf(orgId: string, userId: string): Promise<ReadonlySet<string>> {
    const role = await this.roleOf(orgId, userId);
    return role ? ROLE_PERMISSIONS[role as Role] ?? new Set<string>() : new Set<string>();
  }
}
