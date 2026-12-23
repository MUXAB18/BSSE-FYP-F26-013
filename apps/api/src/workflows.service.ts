import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { parseKey, tenantClient, type PrismaClient } from "@exora/db";
import { can, type createWorkflowBody, type Permission } from "@exora/shared";
import type { z } from "zod";
import { applyConfig, BUILTIN_TEMPLATES, builtinTemplate, describeTemplate, graphSchema, isLibraryId, LIBRARY_CATEGORIES, LIBRARY_TEMPLATES, libraryTemplate, nodeCatalog, previewRun, RISK_LABEL, summarizeTemplate, validateGraph, WorkflowVersioning, type GraphDef, type GraphInput, type LibraryTemplate, type ValidationContext } from "@exora/workflow";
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

  /**
   * The newest run of each listed workflow: one statement, one indexed probe per workflow (org_id, workflow_id, created_at), so the cost does not grow with
   * a workflow's history. It is one transaction on purpose: executions are behind row-level security, so a query per workflow would open a transaction
   * per workflow and run the connection pool dry on a full page.
   */
  private async lastRuns(orgId: string, ids: string[]): Promise<{ workflowId: string; status: string; createdAt: Date; id: string }[]> {
    const [, rows] = await this.prisma.$transaction([
      this.prisma.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`,
      this.prisma.$queryRaw<{ workflowId: string; status: string; createdAt: Date; id: string }[]>`
        SELECT w.id AS "workflowId", l.status::text AS status, l.created_at AS "createdAt", l.id
        FROM unnest(${ids}::uuid[]) AS w(id)
        CROSS JOIN LATERAL (SELECT e.id, e.status, e.created_at FROM workflow_executions e
          WHERE e.org_id = ${orgId}::uuid AND e.workflow_id = w.id ORDER BY e.created_at DESC, e.id DESC LIMIT 1) l`,
    ]);
    return rows;
  }

  async list(orgId: string, q: { status?: string; q?: string; includeArchived: boolean; sort: "created" | "updated" | "name"; trigger?: string; limit: number; cursor?: string }) {
    const db = this.db(orgId), cur = decodeCursor(q.cursor);
    // Newest first for the two date sorts, A to Z for names. Each is a keyset on (sort column, id), so paging never repeats or skips a row.
    const keyset = !cur ? {} : q.sort === "name" ? { OR: [{ name: { gt: cur.sort } }, { name: cur.sort, id: { gt: cur.id } }] } : beforeCursor(q.sort === "updated" ? "updatedAt" : "createdAt", cur);
    const order = q.sort === "name" ? [{ name: "asc" as const }, { id: "asc" as const }] : q.sort === "updated" ? [{ updatedAt: "desc" as const }, { id: "desc" as const }] : [{ createdAt: "desc" as const }, { id: "desc" as const }];
    const rows = await db.workflow.findMany({
      where: { AND: [
        q.status ? { status: q.status as never } : q.includeArchived ? {} : { status: { not: "ARCHIVED" as never } },
        q.q ? { name: { contains: q.q, mode: "insensitive" as const } } : {},
        q.trigger ? { activeVersion: { triggers: { some: { kind: q.trigger as never } } } } : {}, keyset] },
      orderBy: order, take: q.limit + 1, include: this.withVersions,
    }) as unknown as WorkflowRow[];
    const page = pageOf(rows, q.limit, (r) => encodeCursor(q.sort === "name" ? r.name : q.sort === "updated" ? r.updatedAt : r.createdAt, r.id));
    const ids = page.items.map((w) => w.id), versionIds = page.items.flatMap((w) => (w.activeVersionId ? [w.activeVersionId] : []));
    const [counts, last, triggers, owners] = ids.length ? await Promise.all([
      db.workflowExecution.groupBy({ by: ["workflowId", "status"], where: { workflowId: { in: ids }, shadow: false }, _count: { _all: true } }),
      this.lastRuns(orgId, ids),
      versionIds.length ? db.automationTrigger.findMany({ where: { versionId: { in: versionIds } }, select: { versionId: true, kind: true } }) : Promise.resolve([] as { versionId: string; kind: string }[]),
      db.membership.findMany({ where: { userId: { in: [...new Set(page.items.map((w) => w.ownerId))] } }, select: { user: { select: { id: true, name: true } } } }),
    ]) : [[], [], [], []];
    const ownerName = new Map(owners.map((m) => [m.user.id, m.user.name]));
    const stats = new Map<string, { runs: number; completed: number; failed: number }>();
    for (const c of counts) { const s = stats.get(c.workflowId) ?? { runs: 0, completed: 0, failed: 0 }; s.runs += c._count._all; if (c.status === "COMPLETED") s.completed += c._count._all; if (c.status === "FAILED" || c.status === "TIMED_OUT") s.failed += c._count._all; stats.set(c.workflowId, s); }
    const lastBy = new Map(last.map((l) => [l.workflowId, l]));
    return {
      items: page.items.map((w) => {
        const s = stats.get(w.id) ?? { runs: 0, completed: 0, failed: 0 }, l = lastBy.get(w.id), done = s.completed + s.failed;
        return { ...this.dto(w), ownerName: ownerName.get(w.ownerId) ?? null, triggerKinds: [...new Set(triggers.filter((t) => t.versionId === w.activeVersionId).map((t) => t.kind))].sort(),
          stats: { runs: s.runs, completed: s.completed, failed: s.failed, successRate: done ? Math.round((s.completed / done) * 1000) / 1000 : null, lastRunAt: l?.createdAt.toISOString() ?? null, lastRunStatus: l?.status ?? null, lastExecutionId: l?.id ?? null } };
      }),
      nextCursor: page.nextCursor,
    };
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
  /** Every node type this installation can validate and run, with its config JSON Schema. Same registry the validator and worker use. */
  nodeTypes() { return nodeCatalog(this.flow.defs, this.flow.impls); }

  async validateGraph(a: Actor, graph: unknown) { return this.result(validateGraph(this.parseGraph(graph), this.flow.defs, await this.context(a))); }
  /**
   * Plays a graph on paper for the builder: the path the data takes, step by step. Nothing is saved, no step reaches outside and no worker is needed,
   * so it works on a draft that was never published. Steps that would read or send something are shown with an example result and marked as such.
   */
  async previewGraph(a: Actor, graph: unknown, o: { payload?: Record<string, unknown>; samples?: Record<string, unknown>; decisions?: Record<string, "approved" | "rejected" | "timeout"> } = {}) {
    if (JSON.stringify([o.payload ?? null, o.samples ?? null]).length > 200_000) throw new BadRequestException("The test data is too large to play (200 KB at most)");
    const r = await previewRun(this.parseGraph(graph), this.flow.defs, this.flow.impls, { payload: o.payload as never, samples: o.samples as never, decisions: o.decisions, validation: await this.context(a) });
    return r.ok ? r : { ok: false as const, unsupported: r.unsupported ?? null, issues: r.issues.map(issueDto) };
  }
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
  publish(a: Actor, id: string, opts: { confirm?: boolean } = {}) {
    return guard(async () => {
      const before = await this.editable(a.orgId, id);
      // A workflow installed from a library template that could reach a buyer, change a record or create a financial document
      // goes live only when the person says so in so many words.
      const from = await this.origin(a.orgId, id);
      if (from && from.template.risks.length > 0 && opts.confirm !== true) {
        throw new ConflictException({ message: `"${from.template.name}" can lead to real effects once it is live. Publish again with confirm to go ahead`, errors: from.template.risks.map((r) => RISK_LABEL[r]), issues: { code: "confirmation_required", template: from.template.id, risks: from.template.risks } });
      }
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
  /** Copies the workflow's current graph (its draft if it has one, else the live version) into a new draft workflow with a new name. */
  duplicate(a: Actor, id: string, name: string) {
    return guard(async () => {
      const w = await this.row(a.orgId, id);
      const no = w.versions?.find((v) => v.status === "DRAFT")?.versionNo ?? w.versions?.find((v) => v.id === w.activeVersionId)?.versionNo ?? w.versions?.[0]?.versionNo;
      if (!no) throw new ConflictException("This workflow has no graph to copy");
      const src = await this.version(a.orgId, id, no);
      const made = await this.create(a, { name, ...(w.description ? { description: w.description } : {}), graph: src.graph as never });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.duplicate", entity: "workflow", entityId: made.workflow.id, meta: { from: id }, ip: a.ip, userAgent: a.userAgent });
      return made;
    });
  }
  /**
   * Removes a workflow that was never published and never ran. A published version is frozen for good (the database refuses to delete
   * it, so what ran can always be shown), so anything that was ever published, or has run, is archived instead.
   */
  async remove(a: Actor, id: string) {
    const w = await this.row(a.orgId, id);
    if (w.versions?.some((v) => v.status !== "DRAFT")) throw new ConflictException("This workflow has been published, so it cannot be deleted. Archive it instead");
    const runs = await this.db(a.orgId).workflowExecution.count({ where: { workflowId: id } });
    if (runs > 0) throw new ConflictException("This workflow has run before, so it cannot be deleted. Archive it instead");
    await this.switchTriggers(a.orgId, id, false);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.org_id', ${a.orgId}, true)`;
        await tx.workflow.update({ where: { id }, data: { activeVersionId: null } });
        await tx.workflow.delete({ where: { id } });
      });
    } catch (e) {
      if ((e as { code?: string }).code === "P2003" || (e as { code?: string }).code === "P2014") throw new ConflictException("This workflow is still referenced by other records, so it cannot be deleted. Archive it instead");
      throw e;
    }
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "workflow.delete", entity: "workflow", entityId: id, meta: { name: w.name }, ip: a.ip, userAgent: a.userAgent });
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
    const library = q.cursor ? [] : LIBRARY_TEMPLATES.filter((t) => (!q.category || t.category === q.category) && (like(t.name) || like(t.description))).map((t) => ({ ...summarizeTemplate(t), source: "library" as const }));
    return { builtin: q.cursor ? [] : builtin, library, libraryCategories: LIBRARY_CATEGORIES, items: page.items.map((t) => this.tplDto(t, "organisation")), nextCursor: page.nextCursor };
  }
  async template(orgId: string, id: string) {
    if (isLibraryId(id)) {
      const l = libraryTemplate(id);
      if (!l) throw new NotFoundException("Template not found");
      return this.libraryDto(l);
    }
    const b = builtinTemplate(id);
    if (b) return { ...this.tplDto(b, "builtin"), graph: b.graph };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException("Template not found");
    const t = await this.db(orgId).workflowTemplate.findFirst({ where: { id } });
    if (!t) throw new NotFoundException("Template not found");
    return { ...this.tplDto(t, "organisation"), graph: t.graph, sourceWorkflowId: t.sourceWorkflowId, sourceVersionNo: t.sourceVersionNo };
  }
  /** Everything a person needs to decide about a library template before installing it. The graph comes with it so the wizard can show the steps. */
  private libraryDto(t: LibraryTemplate) {
    const d = describeTemplate(t, this.flow.defs);
    return {
      id: t.id, name: t.name, description: t.description, category: t.category, source: "library" as const, createdAt: null,
      version: t.version, trigger: t.trigger, risks: t.risks.map((kind) => ({ kind, label: RISK_LABEL[kind] })),
      params: t.params, approvals: t.approvals, approvalSteps: d.approvalSteps, failureHandling: t.failureHandling, documentation: t.documentation,
      permissions: { steps: d.permissions, install: d.install, test: d.test, publish: d.publish },
      testPayload: t.testPayload ?? null, graph: t.graph,
    };
  }

  /**
   * Installs a library template as a draft workflow of the company: checks the caller may use every step, copies the graph, writes the
   * settings into the copy, validates it and saves it. It never publishes: the draft is tested and then published by a separate,
   * explicit call (and a template that could reach a buyer, change a record or create a financial document asks for a confirmation there).
   */
  install(a: Actor, id: string, body: { name: string; description?: string; config?: Record<string, unknown> }) {
    return guard(async () => {
      const t = libraryTemplate(id);
      if (!t) throw new NotFoundException("Template not found");
      // 1. the person must be allowed to use everything the template does
      const d = describeTemplate(t, this.flow.defs);
      const lacking = d.install.filter((p) => !can(a.role, p as Permission));
      if (lacking.length) throw new ForbiddenException({ message: `Installing "${t.name}" needs permissions you do not have: ${lacking.join(", ")}`, errors: lacking });
      // 4. the settings, checked by what each one is
      const cfg = applyConfig(t, body.config ?? {});
      if (cfg.errors.length) throw new UnprocessableEntityException({ message: "Some settings are not acceptable", errors: cfg.errors.map((e) => `${e.key}: ${e.message}`) });
      // 2, 3, 5, 6. a draft with a copy of the graph, validated and saved (issues are reported, not hidden: a draft may be incomplete)
      const wf = await this.versioning.createWorkflow(a.orgId, { name: body.name, ownerId: a.userId });
      await this.db(a.orgId).workflow.update({ where: { id: wf.id }, data: { description: body.description ?? t.description } });
      const saved = await this.versioning.saveDraft(a.orgId, wf.id, this.parseGraph(cfg.graph), await this.context(a), { changeNote: `Installed from library template "${t.name}" v${t.version}` });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "template.install", entity: "workflow", entityId: wf.id, meta: { templateId: t.id, templateVersion: t.version, name: body.name, settings: cfg.applied, missing: cfg.missing }, ip: a.ip, userAgent: a.userAgent });
      const issues = saved.issues.map(issueDto);
      return {
        workflow: await this.get(a.orgId, wf.id), issues, missing: cfg.missing, applied: cfg.applied,
        template: { id: t.id, name: t.name, version: t.version },
        /** True while it cannot be published: settings are missing or the graph has errors. */
        incomplete: cfg.missing.length > 0 || issues.some((i) => i.level === "error"),
        requiresConfirmation: t.risks.length > 0,
        risks: t.risks.map((kind) => ({ kind, label: RISK_LABEL[kind] })),
        nextSteps: ["Test it with Run (a rehearsal: nothing is sent or created).", "Publish it only when you are sure. Publishing is a separate step and never happens on install."],
      };
    });
  }

  /** What a draft came from, if it was installed from a library template (the audit trail is the record). */
  private async origin(orgId: string, workflowId: string): Promise<{ template: LibraryTemplate; version: number } | null> {
    const row = await this.db(orgId).auditLog.findFirst({ where: { action: "template.install", entity: "workflow", entityId: workflowId }, orderBy: { id: "desc" } });
    const meta = row?.meta as { templateId?: string; templateVersion?: number } | null | undefined;
    const t = meta?.templateId ? libraryTemplate(meta.templateId) : undefined;
    return t ? { template: t, version: Number(meta?.templateVersion ?? t.version) } : null;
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
    if (isLibraryId(id)) return this.install(a, id, body);
    return guard(async () => {
      const t = await this.template(a.orgId, id);
      const r = await this.create(a, { name: body.name, description: body.description ?? t.description ?? undefined, graph: t.graph as never });
      await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "template.instantiate", entity: "workflow_template", entityId: id, meta: { workflowId: r.workflow.id }, ip: a.ip, userAgent: a.userAgent });
      return r;
    });
  }
}
