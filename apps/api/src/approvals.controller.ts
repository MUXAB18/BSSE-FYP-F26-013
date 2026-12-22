import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import {
  APPROVAL_KINDS, KIND_DEFAULT_ROLE, KIND_ENTITIES, KIND_LABEL, KIND_PERMISSION, approvalRequestListQuery, approveBody, cancelApprovalBody, commentBody, createApprovalBody,
  escalateBody, reassignBody, rejectBody, requestChangesBody, resubmitBody, uuid,
} from "@exora/shared";
import { ApprovalsService, type Who } from "./approvals.service";
import { Auth, Requires, type AuthContext } from "./auth.guard";

const who = (a: AuthContext): Who => ({ orgId: a.orgId!, userId: a.userId, role: a.role });

/**
 * The approval center (docs/APPROVALS.md). Reading and answering need approvals.decide, asking needs approvals.request; the service then checks the
 * finer rules (is it assigned to you, can your role do the thing being approved, are you its requester). A request you may not see is a 404.
 */
@Controller("v1/approval-requests")
export class ApprovalRequestsController {
  constructor(@Inject(ApprovalsService) private readonly s: ApprovalsService) {}
  @Get("kinds") @Requires("approvals.decide") kinds() {
    return { items: APPROVAL_KINDS.map((k) => ({ kind: k, label: KIND_LABEL[k], entityTypes: KIND_ENTITIES[k], needsPermission: KIND_PERMISSION[k], defaultReviewerRole: KIND_DEFAULT_ROLE[k] })) };
  }
  @Get() @Requires("approvals.decide") list(@Auth() a: AuthContext, @Query() q: unknown) { return this.s.list(who(a), approvalRequestListQuery.parse(q ?? {})); }
  @Post() @Requires("approvals.request") create(@Auth() a: AuthContext, @Body() b: unknown) { return this.s.create(who(a), createApprovalBody.parse(b)); }
  @Get(":id") @Requires("approvals.decide") get(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.get(who(a), uuid.parse(id)); }
  @Post(":id/approve") @Requires("approvals.decide") @HttpCode(200) approve(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.decide(who(a), uuid.parse(id), "approved", approveBody.parse(b ?? {}).comment); }
  @Post(":id/reject") @Requires("approvals.decide") @HttpCode(200) reject(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.decide(who(a), uuid.parse(id), "rejected", rejectBody.parse(b).comment); }
  @Post(":id/request-changes") @Requires("approvals.decide") @HttpCode(200) changes(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.decide(who(a), uuid.parse(id), "changes_requested", requestChangesBody.parse(b).comment); }
  @Post(":id/reassign") @Requires("approvals.decide") @HttpCode(200) reassign(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.reassign(who(a), uuid.parse(id), reassignBody.parse(b)); }
  @Post(":id/escalate") @Requires("approvals.decide") @HttpCode(200) escalate(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.escalate(who(a), uuid.parse(id), escalateBody.parse(b ?? {}).comment); }
  @Post(":id/comments") @Requires("approvals.decide") @HttpCode(200) comment(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.comment(who(a), uuid.parse(id), commentBody.parse(b).comment); }
  @Post(":id/cancel") @Requires("approvals.request") @HttpCode(200) cancel(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.cancel(who(a), uuid.parse(id), cancelApprovalBody.parse(b ?? {}).comment); }
  @Post(":id/resubmit") @Requires("approvals.request") @HttpCode(200) resubmit(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.resubmit(who(a), uuid.parse(id), resubmitBody.parse(b ?? {})); }
}
