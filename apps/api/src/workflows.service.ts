import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { parseKey, tenantClient, type PrismaClient } from "@exora/db";
import { can, type createWorkflowBody, type Permission } from "@exora/shared";
import type { z } from "zod";
import { BUILTIN_TEMPLATES, builtinTemplate, graphSchema, validateGraph, WorkflowVersioning, type GraphDef, type GraphInput, type ValidationContext } from "@exora/workflow";
import { PrismaStore } from "@exora/workflow/prisma";
import { setTriggerEnabled, syncTriggers } from "@exora/workflow/triggers";
import { audit } from "./audit";
import { beforeCursor, decodeCursor, encodeCursor, guard, issueDto, pageOf, type Actor, type Page } from "./flow-support";
import { CONFIG, FLOW, PRISMA, type ApiConfig } from "./tokens";
import type { loadRegistries } from "@exora/workflow";

type Registries = Awaited<ReturnType<typeof loadRegistries>>;
type WorkflowRow = { id: string; name: string; description: string | null; status: string; ownerId: string; revision: number; createdAt: Date; updatedAt: Date; versions?: { versionNo: number; status: string; id: string }[]; activeVersionId: string | null };

/**
 * Workflows, their versions, validation, activation and templates. It holds no workflow logic of its own: the graph rules and the
 * version lifecycle are @exora/workflow (WorkflowVersioning), and every call is limited to the caller's company (a store made for that
 * company, plus the tenant client). The company is never taken from a request body.
 */
@Injectable()
export class WorkflowsService {
  readonly versioning: WorkflowVersioning;
  private readonly store: PrismaStore;
  private readonly key: Buffer;
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig, @Inject(FLOW) private readonly flow: Registries) {
    this.store = new PrismaStore(prisma);
    this.versioning = new WorkflowVersioning(this.store, flow.defs);
    this.key = parseKey(config.encryptionKey);
  }
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  /** What validation needs to know about the caller's company and what the caller may use. Nodes needing a permission the caller lacks are refused. */
  private async context(a: Actor): Promise<ValidationContext> {
    const conns = new Set((await this.db(a.orgId).connection.findMany({ where: { status: { not: "disconnected" } }, select: { id: true } })).map((c) => c.id));
    return { hasConnection: (id) => conns.has(id), mayUse: (p) => can(a.role, p as Permission) };
  }

  // ------------------------------------------------------------------------------------------------ workflows
  private dto(w: WorkflowRow) {
    const v = w.versions ?? [], active = v.find((x) => x.id === w.activeVersionId), draft = v.find((x) => x.status === "DRAFT");
    return { id: w.id, name: w.name, description: w.description, status: w.status, ownerId: w.ownerId, revision: w.revision, activeVersionNo: active?.versionNo ?? null, draftVersionNo: draft?.versionNo ?? null, createdAt: w.createdAt.toISOString(), updatedAt: w.updatedAt.toISOString() };
  }
  private readonly withVersions = { versions: { select: { id: true, versionNo: true, status: true }, orderBy: { versionNo: "desc" as const } } };

  async list(orgId: string, q: { status?: string; q?: string; includeArchived: boolean; limit: number; cursor?: string }): Promise<Page<ReturnType<WorkflowsService["dto"]>>> {
    const rows = await this.db(orgId).workflow.findMany({
      where: { ...(q.status ? { status: q.status as never } : q.includeArchived ? {} : { status: { not: "ARCHIVED" as never } }), ...(q.q ? { name: { contains: q.q, mode: "insensitive" as const } } : {}), ...beforeCursor("createdAt", decodeCursor(q.cursor)) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1, include: this.withVersions,
    });
    const page = pageOf(rows as WorkflowRow[], q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return { items: page.items.map((w) => this.dto(w)), nextCursor: page.nextCursor };
  }
  private async row(orgId: string, id: string): Promise<WorkflowRow> {
    const w = await this.db(orgId).workflow.findFirst({ where: { id }, include: this.withVersions });
    if (!w) throw new NotFoundException("Workflow not found");
    return w as WorkflowRow;
  }
  async get(orgId: string, id: string) { return this.dto(await this.row(orgId, id)); }
  private async editable(orgId: string, id: string) {
    const w = await this.row(orgId, id);
    if (w.status === "ARCHIVED") throw new ConflictException("This workflow is archived. Restore a copy from its history instead");
    return w;
  }

  private parseGraph(g: unknown): GraphInput {
    const r = graphSchema.safeParse(g);
    if (!r.success) throw new BadRequestException({ message: "The workflow graph is malformed", errors: r.error.issues.slice(0, 20).map((i) => `${i.path.join(".") || "graph"}: ${i.message}`) });
    return r.data as GraphInput;
  }

  create(a: Actor, body: z.infer<typeof createWorkflowBody>) {
    return guard(async () => {
      const graph = body.graph ? this.parseGraph(body.graph) : null;
      const wf = await this.versioning.createWorkflow(a.orgId, { name: body.name, ownerId: a.userId });
      if (body.description) await this.db(a.orgId).workflow.update({ where: { id: wf.id }, data: { description: body.description } });
      let issues: ReturnType<typeof issueDto>[] = [];
      if (graph) issues = (await this.versioning.saveDraft(a.orgId, wf.id, graph, await this.context(a), { changeNote: "Created" })).issues.map(issueDto);
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.create", entity: "workflow", entityId: wf.id, meta: { name: body.name }, ip: a.ip, userAgent: a.userAgent });
      return { workflow: await this.get(a.orgId, wf.id), issues };
    });
  }
  update(a: Actor, id: string, body: { name?: string; description?: string | null }) {
    return guard(async () => {
      await this.editable(a.orgId, id);
      await this.db(a.orgId).workflow.update({ where: { id }, data: { ...(body.name !== undefined ? { name: body.name } : {}), ...(body.description !== undefined ? { description: body.description } : {}), revision: { increment: 1 } } });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.update", entity: "workflow", entityId: id, meta: { fields: Object.keys(body) }, ip: a.ip, userAgent: a.userAgent });
      return this.get(a.orgId, id);
    });
  }

  // ------------------------------------------------------------------------------------------------ versions
  async versions(orgId: string, id: string) { await this.row(orgId, id); return guard(() => this.versioning.history(orgId, id)).then((h) => h.map((v) => ({ versionNo: v.versionNo, status: v.status, active: v.active, planHash: v.planHash, changeNote: v.changeNote, publishedBy: v.publishedBy, publishedAt: v.publishedAt?.toISOString() ?? null, createdAt: v.createdAt.toISOString() }))); }
  async version(orgId: string, id: string, no: number) {
    await this.row(orgId, id);
    const v = await this.store.forOrg(orgId).getVersion(id, no);
    if (!v) throw new NotFoundException("Version not found");
    const w = await this.row(orgId, id);
    return { versionNo: v.versionNo, status: v.status, active: w.activeVersionId === v.id, planHash: v.planHash, changeNote: v.changeNote, publishedBy: v.publishedBy, publishedAt: v.publishedAt?.toISOString() ?? null, createdAt: v.createdAt.toISOString(), graph: v.graph };
  }
  compare(orgId: string, id: string, from: number, to: number) { return guard(async () => { await this.row(orgId, id); return this.versioning.compare(orgId, id, from, to); }); }

  saveDraft(a: Actor, id: string, body: { graph: unknown; changeNote?: string }) {
    return guard(async () => {
      await this.editable(a.orgId, id);
      const r = await this.versioning.saveDraft(a.orgId, id, this.parseGraph(body.graph), await this.context(a), { changeNote: body.changeNote });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.draft_save", entity: "workflow", entityId: id, meta: { versionNo: r.version.versionNo }, ip: a.ip, userAgent: a.userAgent });
      return { versionNo: r.version.versionNo, status: r.version.status, issues: r.issues.map(issueDto) };
    });
  }
  startDraft(a: Actor, id: string) {
    return guard(async () => { await this.editable(a.orgId, id); const v = await this.versioning.startDraft(a.orgId, id, await this.context(a)); return { versionNo: v.versionNo, status: v.status }; });
  }
  /** Copies an old version into the draft, so a change can be undone without touching published history. */
  restore(a: Actor, id: string, no: number) {
    return guard(async () => {
      await this.editable(a.orgId, id);
      const v = await this.store.forOrg(a.orgId).getVersion(id, no);
      if (!v) throw new NotFoundException("Version not found");
      const r = await this.versioning.saveDraft(a.orgId, id, v.graph, await this.context(a), { changeNote: `Restored from version ${no}` });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.restore", entity: "workflow", entityId: id, meta: { fromVersionNo: no, draftVersionNo: r.version.versionNo }, ip: a.ip, userAgent: a.userAgent });
      return { versionNo: r.version.versionNo, status: r.version.status, issues: r.issues.map(issueDto) };
    });
  }

  // ------------------------------------------------------------------------------------------------ validation
  private result(r: ReturnType<typeof validateGraph>) { return { ok: r.ok, errors: r.issues.filter((i) => i.level === "error").length, warnings: r.issues.filter((i) => i.level === "warning").length, issues: r.issues.map(issueDto) }; }
  /** Checks a graph without saving anything. */
  async validateGraph(a: Actor, graph: unknown) { return this.result(validateGraph(this.parseGraph(graph), this.flow.defs, await this.context(a))); }
  /** Checks the stored draft (or, when there is none, the active version). */
  async validateStored(a: Actor, id: string) {
    await this.row(a.orgId, id);
    const all = await this.store.forOrg(a.orgId).listVersions(id), w = await this.row(a.orgId, id);
    const v = all.find((x) => x.status === "DRAFT") ?? all.find((x) => x.id === w.activeVersionId);
    if (!v) throw new ConflictException("The workflow has no version yet. Save a draft first");
    return { versionNo: v.versionNo, status: v.status, ...this.result(validateGraph(v.graph, this.flow.defs, await this.context(a))) };
  }

  // ------------------------------------------------------------------------------------------------ activation
  /**
   * Validates, compiles and freezes the draft, makes it the version new runs start on, and creates its triggers.
   * A webhook's secret is created here and shown once; only people who may manage integrations are shown it.
   */
  publish(a: Actor, id: string) {
    return guard(async () => {
      const before = await this.editable(a.orgId, id);
      const v = await this.versioning.publish(a.orgId, id, { publishedBy: a.userId }, await this.context(a));
      const sync = await syncTriggers(this.prisma, a.orgId, id, { encryptionKey: this.key });
      const reveal = can(a.role, "integrations.manage");
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.publish", entity: "workflow", entityId: id, meta: { versionNo: v.versionNo, previousStatus: before.status }, ip: a.ip, userAgent: a.userAgent });
      return {
        workflow: await this.get(a.orgId, id), versionNo: v.versionNo, planHash: v.planHash,
        triggers: sync.triggers.map((t) => ({
          id: t.id, kind: t.kind, nodeKey: t.nodeKey, nextFireAt: t.nextFireAt?.toISOString() ?? null,
          ...(t.webhook ? { webhook: { url: `${this.config.apiBaseUrl ?? "http://localhost:4000"}${t.webhook.path}`, ...(reveal ? { secret: t.webhook.secret } : { secretHidden: true }) } } : {}),
        })),
      };
    });
  }
  /** Stops new runs from starting. Runs already in progress carry on; triggers are switched off so nothing queues up. */
  pause(a: Actor, id: string) { return this.setActive(a, id, false); }
  resume(a: Actor, id: string) { return this.setActive(a, id, true); }
  private setActive(a: Actor, id: string, on: boolean) {
    return guard(async () => {
      const w = await this.editable(a.orgId, id);
      if (on && w.status !== "PAUSED") throw new ConflictException(w.status === "ACTIVE" ? "The workflow is already active" : "Only a paused workflow can be resumed. Publish a draft to activate it");
      if (!on && w.status !== "ACTIVE") throw new ConflictException("Only an active workflow can be paused");
      await this.store.forOrg(a.orgId).setStatus(id, on ? "ACTIVE" : "PAUSED");
      await this.switchTriggers(a.orgId, id, on);
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: on ? "workflow.resume" : "workflow.pause", entity: "workflow", entityId: id, ip: a.ip, userAgent: a.userAgent });
      return this.get(a.orgId, id);
    });
  }
  archive(a: Actor, id: string) {
    return guard(async () => {
      await this.editable(a.orgId, id);
      await this.store.forOrg(a.orgId).setStatus(id, "ARCHIVED");
      await this.db(a.orgId).workflow.update({ where: { id }, data: { archivedAt: new Date() } });
      await this.switchTriggers(a.orgId, id, false);
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.archive", entity: "workflow", entityId: id, ip: a.ip, userAgent: a.userAgent });
      return this.get(a.orgId, id);
    });
  }
  private async switchTriggers(orgId: string, workflowId: string, on: boolean) {
    if (on) { await syncTriggers(this.prisma, orgId, workflowId, { encryptionKey: this.key }); return; }
    const live = await this.db(orgId).automationTrigger.findMany({ where: { enabled: true, version: { workflowId } }, select: { id: true } });
    for (const t of live) await setTriggerEnabled(this.prisma, orgId, t.id, false);
  }

  // ------------------------------------------------------------------------------------------------ templates
  private tplDto(t: { id: string; name: string; description: string | null; category: string; createdAt?: Date }, source: "builtin" | "organisation") {
    return { id: t.id, name: t.name, description: t.description, category: t.category, source, createdAt: t.createdAt?.toISOString() ?? null };
  }
  async templates(orgId: string, q: { q?: string; category?: string; limit: number; cursor?: string }) {
    const like = (s: string) => !q.q || s.toLowerCase().includes(q.q.toLowerCase());
    const builtin = BUILTIN_TEMPLATES.filter((t) => (!q.category || t.category === q.category) && (like(t.name) || like(t.description))).map((t) => this.tplDto(t, "builtin"));
    const rows = await this.db(orgId).workflowTemplate.findMany({
      where: { ...(q.category ? { category: q.category } : {}), ...(q.q ? { name: { contains: q.q, mode: "insensitive" as const } } : {}), ...beforeCursor("createdAt", decodeCursor(q.cursor)) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1,
    });
    const page = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return { builtin: q.cursor ? [] : builtin, items: page.items.map((t) => this.tplDto(t, "organisation")), nextCursor: page.nextCursor };
  }
  async template(orgId: string, id: string) {
    const b = builtinTemplate(id);
    if (b) return { ...this.tplDto(b, "builtin"), graph: b.graph };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException("Template not found");
    const t = await this.db(orgId).workflowTemplate.findFirst({ where: { id } });
    if (!t) throw new NotFoundException("Template not found");
    return { ...this.tplDto(t, "organisation"), graph: t.graph, sourceWorkflowId: t.sourceWorkflowId, sourceVersionNo: t.sourceVersionNo };
  }
  createTemplate(a: Actor, body: { name: string; description?: string; category?: string; graph?: unknown; fromWorkflowId?: string; fromVersionNo?: number }) {
    return guard(async () => {
      let graph: GraphDef | GraphInput, sourceVersionNo: number | null = null;
      if (body.fromWorkflowId) {
        const w = await this.row(a.orgId, body.fromWorkflowId), all = await this.store.forOrg(a.orgId).listVersions(body.fromWorkflowId);
        const v = body.fromVersionNo ? all.find((x) => x.versionNo === body.fromVersionNo) : all.find((x) => x.id === w.activeVersionId) ?? all[0];
        if (!v) throw new NotFoundException("Version not found");
        graph = v.graph; sourceVersionNo = v.versionNo;
      } else graph = this.parseGraph(body.graph);
      const t = await this.db(a.orgId).workflowTemplate.create({ data: { name: body.name, description: body.description ?? null, category: body.category ?? "general", graph: graph as never, sourceWorkflowId: body.fromWorkflowId ?? null, sourceVersionNo, createdBy: a.userId } as never });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "template.create", entity: "workflow_template", entityId: t.id, meta: { name: body.name }, ip: a.ip, userAgent: a.userAgent });
      return this.tplDto(t, "organisation");
    });
  }
  async deleteTemplate(a: Actor, id: string) {
    if (builtinTemplate(id)) throw new UnprocessableEntityException("Built-in templates cannot be deleted");
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException("Template not found");
    const r = await this.db(a.orgId).workflowTemplate.deleteMany({ where: { id } });
    if (r.count !== 1) throw new NotFoundException("Template not found");
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "template.delete", entity: "workflow_template", entityId: id, ip: a.ip, userAgent: a.userAgent });
  }
  /** Makes a new workflow whose draft is a copy of the template. Nothing runs until someone publishes it. */
  instantiate(a: Actor, id: string, body: { name: string; description?: string }) {
    return guard(async () => {
      const t = await this.template(a.orgId, id);
      const r = await this.create(a, { name: body.name, description: body.description ?? t.description ?? undefined, graph: t.graph as never });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "template.instantiate", entity: "workflow_template", entityId: id, meta: { workflowId: r.workflow.id }, ip: a.ip, userAgent: a.userAgent });
      return r;
    });
  }
}
