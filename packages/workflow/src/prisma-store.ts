import type { PrismaClient } from "@exora/db";
import type { GraphDef } from "./definition";
import type { Plan } from "./plan";
import { StoreError, type OrgStore, type StoredVersion, type StoredWorkflow, type WorkflowStore } from "./store";

/**
 * The Postgres WorkflowStore. Every call runs in one transaction that first sets `app.org_id` (so row-level security
 * applies, ADR-021) and every query also names `orgId` itself (AGENTS.md rule 1): two walls. The migration's triggers
 * then refuse any change to a published version, its nodes or its connections, whatever this code does.
 */
export class PrismaStore implements WorkflowStore {
  constructor(private readonly prisma: PrismaClient) {}
  forOrg(orgId: string): OrgStore {
    if (!orgId) throw new Error("A store needs an orgId");
    const prisma = this.prisma;
    type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
    const inOrg = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); });
    const wfDto = (w: { id: string; name: string; status: StoredWorkflow["status"]; ownerId: string; activeVersionId: string | null; revision: number }): StoredWorkflow => ({ id: w.id, name: w.name, status: w.status, ownerId: w.ownerId, activeVersionId: w.activeVersionId, revision: w.revision });
    const verInclude = { nodes: { orderBy: { createdAt: "asc" as const } }, connections: { orderBy: { createdAt: "asc" as const } } };
    type Row = Awaited<ReturnType<Tx["workflowVersion"]["findFirstOrThrow"]>> & { nodes: { nodeKey: string; type: string; name: string | null; nodeVersion: number; enabled: boolean; config: unknown; inputs: unknown; ui: unknown }[]; connections: { fromKey: string; port: string; toKey: string; targetPort: string; condition: string | null }[] };
    const toVersion = (v: Row): StoredVersion => ({
      id: v.id, workflowId: v.workflowId, versionNo: v.versionNo, status: v.status, planHash: v.planHash, plan: (v.plan as Plan | null) ?? null,
      changeNote: v.changeNote, publishedBy: v.publishedBy, publishedAt: v.publishedAt, createdAt: v.createdAt,
      graph: {
        nodes: v.nodes.map((n) => ({ id: n.nodeKey, type: n.type, name: n.name ?? n.nodeKey, version: n.nodeVersion, enabled: n.enabled, config: n.config as Record<string, unknown>, inputs: n.inputs as Record<string, string>, position: (n.ui as { x?: number; y?: number }).x === undefined ? { x: 0, y: 0 } : { x: (n.ui as { x: number }).x, y: (n.ui as { y: number }).y } })),
        edges: v.connections.map((c) => ({ from: c.fromKey, fromHandle: c.port, to: c.toKey, toHandle: c.targetPort, ...(c.condition ? { condition: c.condition } : {}) })),
      },
    });
    const mustWorkflow = async (tx: Tx, id: string) => { const w = await tx.workflow.findFirst({ where: { id, orgId } }); if (!w) throw new StoreError("Workflow not found", "not_found"); return w; };

    return {
      createWorkflow: ({ name, ownerId }) => inOrg(async (tx) => {
        if (await tx.workflow.findFirst({ where: { orgId, name } })) throw new StoreError("A workflow with that name already exists", "conflict");
        return wfDto(await tx.workflow.create({ data: { orgId, name, ownerId } }));
      }),
      getWorkflow: (id) => inOrg(async (tx) => { const w = await tx.workflow.findFirst({ where: { id, orgId } }); return w ? wfDto(w) : null; }),
      listWorkflows: () => inOrg(async (tx) => (await tx.workflow.findMany({ where: { orgId }, orderBy: { createdAt: "asc" } })).map(wfDto)),
      listVersions: (workflowId) => inOrg(async (tx) => {
        await mustWorkflow(tx, workflowId);
        return (await tx.workflowVersion.findMany({ where: { orgId, workflowId }, orderBy: { versionNo: "desc" }, include: verInclude })).map((v) => toVersion(v as unknown as Row));
      }),
      getVersion: (workflowId, versionNo) => inOrg(async (tx) => {
        const v = await tx.workflowVersion.findFirst({ where: { orgId, workflowId, versionNo }, include: verInclude });
        return v ? toVersion(v as unknown as Row) : null;
      }),
      saveDraft: (workflowId, graph: GraphDef, opts) => inOrg(async (tx) => {
        await mustWorkflow(tx, workflowId);
        let draft = await tx.workflowVersion.findFirst({ where: { orgId, workflowId, status: "DRAFT" } });
        if (!draft) {
          const last = await tx.workflowVersion.aggregate({ where: { orgId, workflowId }, _max: { versionNo: true } });
          draft = await tx.workflowVersion.create({ data: { orgId, workflowId, versionNo: (last._max.versionNo ?? 0) + 1, changeNote: opts?.changeNote ?? null } });
        } else if (opts?.changeNote !== undefined) await tx.workflowVersion.update({ where: { id: draft.id }, data: { changeNote: opts.changeNote } });
        await tx.workflowConnection.deleteMany({ where: { orgId, versionId: draft.id } });
        await tx.workflowNode.deleteMany({ where: { orgId, versionId: draft.id } });
        await tx.workflowNode.createMany({ data: graph.nodes.map((n) => ({ orgId, versionId: draft!.id, nodeKey: n.id, type: n.type, name: n.name, nodeVersion: n.version, enabled: n.enabled, config: n.config as never, inputs: n.inputs as never, ui: n.position as never })) });
        await tx.workflowConnection.createMany({ data: graph.edges.map((e) => ({ orgId, versionId: draft!.id, fromKey: e.from, port: e.fromHandle, toKey: e.to, targetPort: e.toHandle, condition: e.condition ?? null })) });
        return toVersion((await tx.workflowVersion.findFirstOrThrow({ where: { id: draft.id, orgId }, include: verInclude })) as unknown as Row);
      }),
      publish: (workflowId, versionNo, { plan, publishedBy }) => inOrg(async (tx) => {
        await mustWorkflow(tx, workflowId);
        const v = await tx.workflowVersion.findFirst({ where: { orgId, workflowId, versionNo } });
        if (!v) throw new StoreError("Version not found", "not_found");
        if (v.status !== "DRAFT") throw new StoreError("Only a draft can be published", "frozen");
        await tx.workflowVersion.update({ where: { id: v.id }, data: { status: "PUBLISHED", plan: plan as never, planHash: plan.hash, publishedAt: new Date(), publishedBy, runAsUserId: publishedBy } });
        await tx.workflow.updateMany({ where: { id: workflowId, orgId }, data: { activeVersionId: v.id, status: "ACTIVE", revision: { increment: 1 } } });
        return toVersion((await tx.workflowVersion.findFirstOrThrow({ where: { id: v.id, orgId }, include: verInclude })) as unknown as Row);
      }),
      setStatus: (workflowId, status) => inOrg(async (tx) => {
        await mustWorkflow(tx, workflowId);
        await tx.workflow.updateMany({ where: { id: workflowId, orgId }, data: { status, revision: { increment: 1 } } });
        return wfDto(await mustWorkflow(tx, workflowId));
      }),
    };
  }
}
