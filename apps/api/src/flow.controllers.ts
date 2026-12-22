import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from "@nestjs/common";
import {
  analyticsQuery, approvalDecisionBody, approvalListQuery, auditListQuery, cancelBody, compareQuery, createTemplateBody, createWorkflowBody, deadLetterQuery, duplicateWorkflowBody, eventListQuery, executionListQuery, instantiateTemplateBody, jobListQuery, logQuery,
  previewBody, installTemplateBody, publishBody, replayBody, resolveDeadLetterBody, saveDraftBody, startExecutionBody, templateListQuery, updateWorkflowBody, uuid, validateBody, versionNo, workflowListQuery,
} from "@exora/shared";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { ExecutionsService } from "./executions.service";
import type { Actor } from "./flow-support";
import { OperationsService } from "./operations.service";
import { WorkflowsService } from "./workflows.service";

/*
 * The workflow automation API (docs/AUTOMATION_API.md). Every route names the permission it needs (deny by default, auth.guard.ts),
 * every body and query is a strict zod schema from @exora/shared, and the company always comes from the caller's membership.
 * Lists answer { items, nextCursor }; ?limit= (1-100, default 25) and ?cursor= page through them.
 */
const asActor = (a: AuthContext) => a as Actor;
const q = <T>(schema: { parse(v: unknown): T }, v: unknown) => schema.parse(v ?? {});

@Controller("v1/workflows")
export class WorkflowsController {
  constructor(@Inject(WorkflowsService) private readonly s: WorkflowsService, @Inject(ExecutionsService) private readonly ex: ExecutionsService) {}
  @Get() @Requires("workflows.read") list(@Auth() a: Actor, @Query() query: unknown) { return this.s.list(a.orgId, q(workflowListQuery, query)); }
  @Post() @Requires("workflows.write") create(@Auth() a: Actor, @Body() b: unknown) { return this.s.create(asActor(a), createWorkflowBody.parse(b)); }
  @Post("validate") @Requires("workflows.write") @HttpCode(200) validate(@Auth() a: Actor, @Body() b: unknown) { return this.s.validateGraph(asActor(a), validateBody.parse(b).graph); }
  @Post("preview") @Requires("workflows.read") @HttpCode(200) preview(@Auth() a: Actor, @Body() b: unknown) { const p = previewBody.parse(b); return this.s.previewGraph(asActor(a), p.graph, { payload: p.payload, samples: p.samples, decisions: p.decisions }); }
  @Get(":id") @Requires("workflows.read") get(@Auth() a: Actor, @Param("id") id: string) { return this.s.get(a.orgId, uuid.parse(id)); }
  @Patch(":id") @Requires("workflows.write") update(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.update(asActor(a), uuid.parse(id), updateWorkflowBody.parse(b)); }

  @Get(":id/versions") @Requires("workflows.read") versions(@Auth() a: Actor, @Param("id") id: string) { return this.s.versions(a.orgId, uuid.parse(id)); }
  @Get(":id/versions/compare") @Requires("workflows.read") compare(@Auth() a: Actor, @Param("id") id: string, @Query() query: unknown) { const c = compareQuery.parse(query ?? {}); return this.s.compare(a.orgId, uuid.parse(id), c.from, c.to); }
  @Get(":id/versions/:no") @Requires("workflows.read") version(@Auth() a: Actor, @Param("id") id: string, @Param("no") no: string) { return this.s.version(a.orgId, uuid.parse(id), versionNo.parse(no)); }
  @Post(":id/versions/:no/restore") @Requires("workflows.write") @HttpCode(200) restore(@Auth() a: Actor, @Param("id") id: string, @Param("no") no: string) { return this.s.restore(asActor(a), uuid.parse(id), versionNo.parse(no)); }
  @Put(":id/draft") @Requires("workflows.write") saveDraft(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.saveDraft(asActor(a), uuid.parse(id), saveDraftBody.parse(b)); }
  @Post(":id/draft") @Requires("workflows.write") @HttpCode(200) startDraft(@Auth() a: Actor, @Param("id") id: string) { return this.s.startDraft(asActor(a), uuid.parse(id)); }
  @Post(":id/validate") @Requires("workflows.read") @HttpCode(200) validateStored(@Auth() a: Actor, @Param("id") id: string) { return this.s.validateStored(asActor(a), uuid.parse(id)); }

  @Post(":id/publish") @Requires("workflows.publish") @HttpCode(200) publish(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.publish(asActor(a), uuid.parse(id), publishBody.parse(b ?? {})); }
  @Post(":id/pause") @Requires("workflows.publish") @HttpCode(200) pause(@Auth() a: Actor, @Param("id") id: string) { return this.s.pause(asActor(a), uuid.parse(id)); }
  @Post(":id/resume") @Requires("workflows.publish") @HttpCode(200) resume(@Auth() a: Actor, @Param("id") id: string) { return this.s.resume(asActor(a), uuid.parse(id)); }
  @Post(":id/archive") @Requires("workflows.publish") @HttpCode(200) archive(@Auth() a: Actor, @Param("id") id: string) { return this.s.archive(asActor(a), uuid.parse(id)); }
  @Post(":id/duplicate") @Requires("workflows.write") duplicate(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.duplicate(asActor(a), uuid.parse(id), duplicateWorkflowBody.parse(b).name); }
  @Delete(":id") @Requires("workflows.publish") @HttpCode(204) async remove(@Auth() a: Actor, @Param("id") id: string) { await this.s.remove(asActor(a), uuid.parse(id)); }

  @Post(":id/executions") @Requires("workflows.run") @HttpCode(202) start(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.ex.start(asActor(a), uuid.parse(id), startExecutionBody.parse(b ?? {})); }
  @Get(":id/executions") @Requires("workflows.read") executions(@Auth() a: Actor, @Param("id") id: string, @Query() query: unknown) { return this.ex.list(a.orgId, { ...q(executionListQuery.omit({ workflowId: true }), query), workflowId: uuid.parse(id) }); }
}

@Controller("v1/executions")
export class ExecutionsController {
  constructor(@Inject(ExecutionsService) private readonly s: ExecutionsService) {}
  @Get() @Requires("workflows.read") list(@Auth() a: Actor, @Query() query: unknown) { return this.s.list(a.orgId, q(executionListQuery, query)); }
  @Get(":id") @Requires("workflows.read") get(@Auth() a: Actor, @Param("id") id: string) { return this.s.get(a.orgId, uuid.parse(id)); }
  @Get(":id/nodes/:nodeKey") @Requires("workflows.read") node(@Auth() a: Actor, @Param("id") id: string, @Param("nodeKey") nodeKey: string) { return this.s.node(a.orgId, uuid.parse(id), nodeKey.slice(0, 60)); }
  @Get(":id/logs") @Requires("workflows.read") logs(@Auth() a: Actor, @Param("id") id: string, @Query() query: unknown) { return this.s.logs(a.orgId, uuid.parse(id), q(logQuery, query)); }
  @Post(":id/cancel") @Requires("workflows.run") @HttpCode(200) cancel(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.cancel(asActor(a), uuid.parse(id), cancelBody.parse(b ?? {}).reason); }
  @Post(":id/replay") @Requires("workflows.run") @HttpCode(202) replay(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.replay(asActor(a), uuid.parse(id), replayBody.parse(b ?? {}).shadow); }
}

@Controller("v1/approvals")
export class ApprovalsController {
  constructor(@Inject(ExecutionsService) private readonly s: ExecutionsService) {}
  @Get() @Requires("approvals.decide") list(@Auth() a: Actor, @Query() query: unknown) { return this.s.approvals(asActor(a), q(approvalListQuery, query)); }
  @Get(":id") @Requires("approvals.decide") get(@Auth() a: Actor, @Param("id") id: string) { return this.s.approval(asActor(a), uuid.parse(id)); }
  @Post(":id/decision") @Requires("approvals.decide") @HttpCode(200) decide(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.decide(asActor(a), uuid.parse(id), approvalDecisionBody.parse(b)); }
}

@Controller("v1")
export class OperationsController {
  constructor(@Inject(OperationsService) private readonly s: OperationsService) {}
  @Get("queue") @Requires("operations.read") queue(@Auth() a: Actor) { return this.s.queue(a.orgId); }
  @Get("queue/jobs") @Requires("operations.read") jobs(@Auth() a: Actor, @Query() query: unknown) { return this.s.jobs(a.orgId, q(jobListQuery, query)); }
  @Get("queue/dead-letters") @Requires("operations.read") dead(@Auth() a: Actor, @Query() query: unknown) { return this.s.deadLetters(a.orgId, q(deadLetterQuery, query)); }
  @Post("queue/dead-letters/:id/resolve") @Requires("operations.manage") @HttpCode(200) resolve(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.resolveDeadLetter(asActor(a), uuid.parse(id), resolveDeadLetterBody.parse(b).resolution); }
  @Get("workers") @Requires("operations.read") workers() { return this.s.workers(); }
  @Get("flow-events") @Requires("workflows.read") events(@Auth() a: Actor, @Query() query: unknown) { return this.s.events(a.orgId, q(eventListQuery, query)); }
  @Get("flow-events/:id") @Requires("workflows.read") event(@Auth() a: Actor, @Param("id") id: string) { return this.s.event(a.orgId, uuid.parse(id)); }
  @Get("audit-logs") @Requires("audit.read") audit(@Auth() a: Actor, @Query() query: unknown) { return this.s.audit(a.orgId, q(auditListQuery, query)); }
  @Get("automation-analytics") @Requires("workflows.read") analytics(@Auth() a: Actor, @Query() query: unknown) { return this.s.analytics(a.orgId, q(analyticsQuery, query)); }
}

@Controller("v1/node-types")
export class NodeTypesController {
  constructor(@Inject(WorkflowsService) private readonly s: WorkflowsService) {}
  @Get() @Requires("workflows.read") list() { return { items: this.s.nodeTypes() }; }
}

@Controller("v1/workflow-templates")
export class TemplatesController {
  constructor(@Inject(WorkflowsService) private readonly s: WorkflowsService) {}
  @Get() @Requires("workflows.read") list(@Auth() a: Actor, @Query() query: unknown) { return this.s.templates(a.orgId, q(templateListQuery, query)); }
  @Get(":id") @Requires("workflows.read") get(@Auth() a: Actor, @Param("id") id: string) { return this.s.template(a.orgId, id.slice(0, 80)); }
  @Post() @Requires("workflows.write") create(@Auth() a: Actor, @Body() b: unknown) { return this.s.createTemplate(asActor(a), createTemplateBody.parse(b)); }
  @Delete(":id") @Requires("workflows.write") @HttpCode(204) async remove(@Auth() a: Actor, @Param("id") id: string) { await this.s.deleteTemplate(asActor(a), id.slice(0, 80)); }
  @Post(":id/install") @Requires("workflows.write") install(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.install(asActor(a), id.slice(0, 80), installTemplateBody.parse(b)); }
  @Post(":id/instantiate") @Requires("workflows.write") instantiate(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.instantiate(asActor(a), id.slice(0, 80), instantiateTemplateBody.parse(b)); }
}
