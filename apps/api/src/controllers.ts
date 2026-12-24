import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { onboardBody, acceptInviteBody, approveReportBody, automationBody, manualRunBody, pageQuery, rotateSecretBody, triggerListQuery, testEmailBody, changeRoleBody, connectBody, deliveryDto, EVENT_CATALOG, inviteBody, loginBody, PROVIDER_CATALOG, providerSchema, refreshBody, rejectReportBody, reportDto, setChannelsBody, signupBody, uuid, type DeliveryDto, type ReportDto } from "@exora/shared";
import { z } from "zod";
import { Auth, MaybeAuth, Public, Requires, UserOnly, type AuthContext } from "./auth.guard";
import { AuthService } from "./auth.service";
import { AutomationsService } from "./automations.service";
import { ConnectionsService } from "./connections.service";
import { ReportsService } from "./reports.service";
import { TeamService } from "./team.service";
import { TriggersService } from "./triggers.service";

type Org = AuthContext & { orgId: string; role: NonNullable<AuthContext["role"]> };
const meta = (req: { ip?: string; headers: Record<string, string | undefined> }) => ({ ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null });

/** Output is allow-listed field by field; Prisma rows never leave the API as they are. */
const toReport = (r: { id: string; customerId: string; kind: string; trigger: string; template: string; facts: unknown; status: string; createdAt: Date }): ReportDto =>
  reportDto.parse({ id: r.id, customerId: r.customerId, kind: r.kind, trigger: r.trigger, template: r.template, facts: r.facts, status: r.status, createdAt: r.createdAt.toISOString() });
const toDelivery = (d: { id: string; reportId: string; customerId: string; channel: string; recipient: string; status: string; attempts: number; error: string | null; fallbackFor: string | null; sentAt: Date | null; createdAt: Date }): DeliveryDto =>
  deliveryDto.parse({ id: d.id, reportId: d.reportId, customerId: d.customerId, channel: d.channel, recipient: d.recipient, status: d.status, attempts: d.attempts, error: d.error, fallbackFor: d.fallbackFor, sentAt: d.sentAt?.toISOString() ?? null, createdAt: d.createdAt.toISOString() });

@Controller("v1/health")
export class HealthController {
  @Get() @Public() get() { return { ok: true }; }
}

@Controller("v1/auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly s: AuthService) {}
  @Post("signup") @Public() signup(@Body() b: unknown, @Req() req: Parameters<typeof meta>[0]) { return this.s.signup(signupBody.parse(b), meta(req)); }
  @Post("login") @Public() @HttpCode(200) login(@Body() b: unknown, @Req() req: Parameters<typeof meta>[0]) { return this.s.login(loginBody.parse(b), meta(req)); }
  @Post("refresh") @Public() @HttpCode(200) async refresh(@Body() b: unknown, @Req() req: Parameters<typeof meta>[0]) { return { tokens: await this.s.refresh(refreshBody.parse(b).refreshToken, meta(req)) }; }
  @Post("onboard") @UserOnly() @HttpCode(201) onboard(@Auth() a: AuthContext, @Body() b: unknown) { const { orgName, ...profile } = onboardBody.parse(b); return this.s.onboard(a, orgName, profile); }
  @Post("logout") @UserOnly() @HttpCode(204) async logout(@Auth() a: AuthContext) { await this.s.logout(a); }
  @Get("me") @UserOnly() me(@Auth() a: AuthContext) { return this.s.me(a.userId, a.admin === true); }
  @Get("sessions") @UserOnly() sessions(@Auth() a: AuthContext) { return this.s.sessions(a.userId, a.sessionId); }
  @Delete("sessions/:id") @UserOnly() @HttpCode(204) async revoke(@Auth() a: AuthContext, @Param("id") id: string) { await this.s.revoke(a.userId, uuid.parse(id), "revoked by the user", a); }
  @Post("invites/accept") @Public() @HttpCode(200) accept(@Body() b: unknown, @MaybeAuth() a: AuthContext | undefined, @Req() req: Parameters<typeof meta>[0]) { return this.s.acceptInvite(acceptInviteBody.parse(b), a, meta(req)); }
}

@Controller("v1/team")
export class TeamController {
  constructor(@Inject(TeamService) private readonly s: TeamService) {}
  @Get("members") @Requires("team.manage") members(@Auth() a: Org) { return this.s.members(a.orgId); }
  @Get("invites") @Requires("team.manage") invites(@Auth() a: Org) { return this.s.invites(a.orgId); }
  @Post("invites") @Requires("team.manage") invite(@Auth() a: Org, @Body() b: unknown) { const x = inviteBody.parse(b); return this.s.invite(a, x); }
  @Delete("invites/:id") @Requires("team.manage") @HttpCode(204) async revokeInvite(@Auth() a: Org, @Param("id") id: string) { await this.s.revokeInvite(a, uuid.parse(id)); }
  @Patch("members/:id") @Requires("team.manage") role(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { return this.s.changeRole(a, uuid.parse(id), changeRoleBody.parse(b).role); }
  @Delete("members/:id") @Requires("team.manage") @HttpCode(204) async suspend(@Auth() a: Org, @Param("id") id: string) { await this.s.suspend(a, uuid.parse(id)); }
}

@Controller("v1")
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly s: ReportsService) {}

  @Get("reports") @Requires("reports.read") async list(@Auth() a: Org, @Query("status") status?: string) { return (await this.s.list(a.orgId, status)).map(toReport); }

  @Post("reports/:id/approve") @Requires("reports.approve") @HttpCode(200)
  async approve(@Auth() a: Org, @Param("id") id: string, @Body() body: unknown) {
    const b = approveReportBody.parse(body ?? {});
    const r = await this.s.approve(a.orgId, a.userId, uuid.parse(id), b.template);
    return { report: toReport(r.report), deliveries: r.deliveries.map(toDelivery), replay: r.replay };
  }

  @Post("reports/:id/reject") @Requires("reports.approve") @HttpCode(200)
  async reject(@Auth() a: Org, @Param("id") id: string, @Body() body: unknown) { return toReport((await this.s.reject(a.orgId, uuid.parse(id), rejectReportBody.parse(body).reason, a.userId))!); }

  @Get("deliveries") @Requires("reports.read") async deliveries(@Auth() a: Org, @Query("status") status?: string) { return (await this.s.deliveries(a.orgId, status)).map(toDelivery); }

  @Post("deliveries/:id/retry") @Requires("reports.approve") @HttpCode(200)
  async retry(@Auth() a: Org, @Param("id") id: string) { return toDelivery((await this.s.retry(a.orgId, uuid.parse(id), a.userId))!); }

  @Put("customers/:id/channels") @Requires("customers.manage")
  channels(@Auth() a: Org, @Param("id") id: string, @Body() body: unknown) { return this.s.setChannels(a.orgId, uuid.parse(id), setChannelsBody.parse(body).channels); }
}

const enabledBody = z.object({ enabled: z.boolean() }).strict();
type Reply = { redirect(url: string, code?: number): unknown };

@Controller("v1/connections")
export class ConnectionsController {
  constructor(@Inject(ConnectionsService) private readonly s: ConnectionsService) {}
  /** What can be linked and what each needs. Static; shown to anyone who builds automations. */
  @Get("catalog") @Requires("automations.manage") catalog() { return { providers: Object.values(PROVIDER_CATALOG), oauthReady: this.s.oauthReady(), blocked: this.s.blocked(), events: EVENT_CATALOG }; }
  @Get() @Requires("automations.manage") list(@Auth() a: Org) { return this.s.list(a.orgId); }
  @Post() @Requires("integrations.manage") connect(@Auth() a: Org, @Body() b: unknown) { return this.s.connect(a, connectBody.parse(b)); }
  @Post(":id/check") @Requires("integrations.manage") @HttpCode(202) async check(@Auth() a: Org, @Param("id") id: string) { await this.s.recheck(a, uuid.parse(id)); return { queued: true }; }
  /** Sends one real email through the connected mailbox (queued; the worker sends it). The result shows on the connection as `meta.lastTest`. */
  @Post(":id/test-email") @Requires("integrations.manage") @HttpCode(202) async testEmail(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { await this.s.testEmail(a, uuid.parse(id), testEmailBody.parse(b).to); return { queued: true }; }
  @Delete(":id") @Requires("integrations.manage") @HttpCode(204) async disconnect(@Auth() a: Org, @Param("id") id: string) { await this.s.disconnect(a, uuid.parse(id)); }
  @Post("oauth/:provider/start") @Requires("integrations.manage") @HttpCode(200) oauthStart(@Auth() a: Org, @Param("provider") p: string) { return this.s.oauthStart(a, providerSchema.parse(p)); }
  /** The provider sends the browser here. No bearer token travels with a redirect, so the signed `state` is the proof. */
  @Get("oauth/callback") @Public() async oauthCallback(@Query() q: { code?: string; state?: string; error?: string }, @Req() req: Parameters<typeof meta>[0], @Res() res: Reply) { return res.redirect(await this.s.oauthCallback(q, meta(req)), 303); }
}

@Controller("v1/automations")
export class AutomationsController {
  constructor(@Inject(AutomationsService) private readonly s: AutomationsService) {}
  @Get() @Requires("automations.manage") list(@Auth() a: Org) { return this.s.list(a.orgId); }
  @Post() @Requires("automations.manage") create(@Auth() a: Org, @Body() b: unknown) { return this.s.create(a, automationBody.parse(b)); }
  @Post("preview") @Requires("automations.manage") @HttpCode(200) preview(@Auth() a: Org, @Body() b: unknown) { return this.s.preview(a.orgId, automationBody.parse(b), a.userId); }
  @Put(":id") @Requires("automations.manage") update(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { return this.s.update(a, uuid.parse(id), automationBody.parse(b)); }
  @Patch(":id") @Requires("automations.manage") @HttpCode(204) async enable(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { await this.s.setEnabled(a, uuid.parse(id), enabledBody.parse(b).enabled); }
  @Delete(":id") @Requires("automations.manage") @HttpCode(204) async remove(@Auth() a: Org, @Param("id") id: string) { await this.s.remove(a, uuid.parse(id)); }
  @Get(":id/runs") @Requires("automations.manage") runs(@Auth() a: Org, @Param("id") id: string) { return this.s.runs(a.orgId, uuid.parse(id)); }
  @Post(":id/rotate-hook") @Requires("automations.manage") @HttpCode(200) rotate(@Auth() a: Org, @Param("id") id: string) { return this.s.rotateHook(a, uuid.parse(id)); }
}

@Controller("v1/hooks")
export class HooksController {
  constructor(@Inject(AutomationsService) private readonly s: AutomationsService) {}
  @Post(":token") @Public() @HttpCode(202) receive(@Param("token") token: string, @Body() body: unknown, @Req() req: Parameters<typeof meta>[0]) { return this.s.receiveHook(token.slice(0, 100), body, meta(req).ip ?? "unknown"); }
}

/** The door webhooks come through. Public by design: the secret URL token and the HMAC signature are the proof (docs/TRIGGERS.md). */
@Controller("v1/webhooks")
export class WebhooksController {
  constructor(@Inject(TriggersService) private readonly s: TriggersService) {}
  @Post(":token") @Public()
  async receive(@Param("token") token: string, @Req() req: FastifyRequest & { rawBody?: Buffer }, @Res() reply: FastifyReply) {
    const r = await this.s.receive({ token: token.slice(0, 120), rawBody: req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {})), headers: req.headers as Record<string, string | string[] | undefined>, ip: req.ip });
    return reply.code(r.status).headers(r.headers ?? {}).send(r.body);
  }
}

/** Triggers and schedules of this company. Event browsing, queue and the rest of the automation API are in flow.controllers.ts. */
@Controller("v1")
export class TriggersController {
  constructor(@Inject(TriggersService) private readonly s: TriggersService) {}
  @Get("event-catalog") @Requires("workflows.read") catalog() { return this.s.catalog(); }
  @Get("flow-triggers") @Requires("workflows.read") list(@Auth() a: Org, @Query() query: unknown) { return this.s.list(a.orgId, triggerListQuery.parse(query ?? {})); }
  @Post("flow-triggers/:id/enable") @Requires("workflows.publish") @HttpCode(204) async enable(@Auth() a: Org, @Param("id") id: string) { await this.s.setEnabled(a, uuid.parse(id), true); }
  @Post("flow-triggers/:id/disable") @Requires("workflows.publish") @HttpCode(204) async disable(@Auth() a: Org, @Param("id") id: string) { await this.s.setEnabled(a, uuid.parse(id), false); }
  /** Secrets and URLs are credentials: only people who manage integrations may replace them. */
  @Post("flow-triggers/:id/rotate-secret") @Requires("integrations.manage") @HttpCode(200) rotateSecret(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { return this.s.rotateSecret(a, uuid.parse(id), rotateSecretBody.parse(b ?? {}).graceHours); }
  @Post("flow-triggers/:id/rotate-url") @Requires("integrations.manage") @HttpCode(200) rotateUrl(@Auth() a: Org, @Param("id") id: string) { return this.s.rotateUrl(a, uuid.parse(id)); }
  @Get("flow-triggers/:id/deliveries") @Requires("workflows.read") deliveries(@Auth() a: Org, @Param("id") id: string, @Query() query: unknown) { return this.s.deliveries(a.orgId, uuid.parse(id), pageQuery.parse(query ?? {})); }
  /** Queues a manual start through the event path; the trigger service starts it a moment later. POST /v1/workflows/:id/executions starts it at once. */
  @Post("workflows/:id/run") @Requires("workflows.run") @HttpCode(202) run(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { return this.s.run(a, uuid.parse(id), manualRunBody.parse(b ?? {})); }
  @Get("flow-schedules") @Requires("workflows.read") schedules(@Auth() a: Org, @Query("workflowId") workflowId?: string) { return this.s.schedules(a.orgId, workflowId ? uuid.parse(workflowId) : undefined); }
  @Post("flow-schedules/:id/pause") @Requires("workflows.publish") @HttpCode(200) pause(@Auth() a: Org, @Param("id") id: string) { return this.s.pause(a, uuid.parse(id)); }
  @Post("flow-schedules/:id/resume") @Requires("workflows.publish") @HttpCode(200) resume(@Auth() a: Org, @Param("id") id: string) { return this.s.resume(a, uuid.parse(id)); }
  @Get("flow-schedules/:id/history") @Requires("workflows.read") history(@Auth() a: Org, @Param("id") id: string, @Query() query: unknown) { return this.s.history(a.orgId, uuid.parse(id), pageQuery.parse(query ?? {})); }
}
