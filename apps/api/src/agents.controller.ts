import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { agentRunListQuery, cancelAgentRunBody, startAgentRunBody, testAgentBody, updateAgentConfigBody, uuid } from "@exora/shared";
import { type Who } from "./approvals.service";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { AgentsService } from "./agents.service";

const who = (a: AuthContext): Who => ({ orgId: a.orgId!, userId: a.userId, role: a.role });
const agentId = z.string().regex(/^[a-z][a-z0-9-]{2,40}$/, "Not an agent id");

/**
 * Agents (docs/AGENTS.md). Reading needs agents.read, starting and cancelling a run agents.run, and choosing models, switching agents on and off, narrowing
 * tools and testing agents.manage. None of these calls a model: a run is queued and a worker does it.
 */
@Controller("v1/agents")
export class AgentsController {
  constructor(@Inject(AgentsService) private readonly s: AgentsService) {}
  @Get() @Requires("agents.read") list(@Auth() a: AuthContext) { return this.s.list(who(a)); }
  @Get("providers") @Requires("agents.read") providers() { return this.s.providers(); }
  @Get("health") @Requires("agents.read") health(@Auth() a: AuthContext) { return this.s.health(who(a)); }
  @Get("runs") @Requires("agents.read") runs(@Auth() a: AuthContext, @Query() q: unknown) { return this.s.listRuns(who(a), agentRunListQuery.parse(q ?? {})); }
  @Get("runs/:runId") @Requires("agents.read") run(@Auth() a: AuthContext, @Param("runId") id: string) { return this.s.getRun(who(a), uuid.parse(id)); }
  @Post("runs/:runId/cancel") @Requires("agents.run") @HttpCode(200) cancel(@Auth() a: AuthContext, @Param("runId") id: string, @Body() b: unknown) { return this.s.cancelRun(who(a), uuid.parse(id), cancelAgentRunBody.parse(b ?? {}).reason); }
  @Get(":id") @Requires("agents.read") get(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.get(who(a), agentId.parse(id)); }
  @Put(":id/config") @Requires("agents.manage") config(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.updateConfig(who(a), agentId.parse(id), updateAgentConfigBody.parse(b)); }
  @Post(":id/activate") @Requires("agents.manage") @HttpCode(200) activate(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.setStatus(who(a), agentId.parse(id), "active"); }
  @Post(":id/pause") @Requires("agents.manage") @HttpCode(200) pause(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.setStatus(who(a), agentId.parse(id), "paused"); }
  @Post(":id/deactivate") @Requires("agents.manage") @HttpCode(200) deactivate(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.setStatus(who(a), agentId.parse(id), "inactive"); }
  @Post(":id/runs") @Requires("agents.run") run_(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) {
    const p = startAgentRunBody.parse(b ?? {});
    return this.s.startRun(who(a), agentId.parse(id), p.input, { mode: "live", idempotencyKey: p.idempotencyKey });
  }
  @Post(":id/test") @Requires("agents.manage") test(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.test(who(a), agentId.parse(id), testAgentBody.parse(b ?? {}).input); }
}
