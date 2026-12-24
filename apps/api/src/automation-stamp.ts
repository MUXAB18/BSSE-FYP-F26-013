import { createHash } from "node:crypto";
import { Controller, Get, Inject, Injectable } from "@nestjs/common";
import { type PrismaClient, tenantClient } from "@exora/db";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { PRISMA } from "./tokens";

/**
 * "Has anything on the automation screens changed?" in one short value. The live connection asks this every few seconds, next to
 * the database, and tells the browser only when the answer differs, so the screens need not reload all their lists on a timer.
 * It carries counts and times hashed together: no names, ids or content.
 */
@Injectable()
export class AutomationStampService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async stamp(orgId: string): Promise<{ v: string }> {
    const db = tenantClient(this.prisma, orgId);
    const parts = await Promise.all([
      db.workflow.aggregate({ _count: true, _max: { updatedAt: true } }),
      db.workflowExecution.aggregate({ _count: true, _sum: { revision: true } }),
      db.automationJob.aggregate({ _count: true, _max: { updatedAt: true } }),
      db.automationApproval.groupBy({ by: ["status"], _count: true, orderBy: { status: "asc" } }),
      db.approvalRequest.aggregate({ _count: true, _max: { updatedAt: true } }),
      db.automationEvent.aggregate({ _count: true, _max: { receivedAt: true, processedAt: true } }),
      db.deadLetterJob.aggregate({ _count: true, _max: { resolvedAt: true } }),
    ]);
    return { v: createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 22) };
  }
}

@Controller("v1")
export class AutomationStampController {
  constructor(@Inject(AutomationStampService) private readonly s: AutomationStampService) {}
  @Get("automation-stamp") @Requires("workflows.read") stamp(@Auth() a: AuthContext & { orgId: string }) { return this.s.stamp(a.orgId); }
}
