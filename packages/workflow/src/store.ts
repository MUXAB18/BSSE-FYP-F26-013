import { randomUUID } from "node:crypto";
import type { GraphDef } from "./definition";
import type { Plan } from "./plan";

export type VersionState = "DRAFT" | "PUBLISHED" | "ARCHIVED";
export interface StoredWorkflow { id: string; name: string; status: "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED"; ownerId: string; activeVersionId: string | null; revision: number }
export interface StoredVersion {
  id: string; workflowId: string; versionNo: number; status: VersionState; graph: GraphDef;
  plan: Plan | null; planHash: string | null; changeNote: string | null; publishedBy: string | null; publishedAt: Date | null; createdAt: Date;
}
export class StoreError extends Error { constructor(message: string, readonly code: "not_found" | "frozen" | "conflict") { super(message); this.name = "StoreError"; } }

/**
 * Storage for workflows and their versions, always for ONE company. There is no way to ask a scoped store for another
 * company's data: an id from another company simply is not found. Two implementations pass the same tests: an in-memory
 * one (for unit tests) and a Postgres one (prisma-store.ts) that also relies on RLS and the migration's triggers.
 */
export interface OrgStore {
  createWorkflow(input: { name: string; ownerId: string }): Promise<StoredWorkflow>;
  getWorkflow(id: string): Promise<StoredWorkflow | null>;
  listWorkflows(): Promise<StoredWorkflow[]>;
  /** Newest first. */
  listVersions(workflowId: string): Promise<StoredVersion[]>;
  getVersion(workflowId: string, versionNo: number): Promise<StoredVersion | null>;
  /** Creates the draft, or replaces the existing draft's graph. Never touches a published version. */
  saveDraft(workflowId: string, graph: GraphDef, opts?: { changeNote?: string }): Promise<StoredVersion>;
  /** Freezes the draft with its compiled plan and makes it the version new executions start on. */
  publish(workflowId: string, versionNo: number, input: { plan: Plan; publishedBy: string }): Promise<StoredVersion>;
  setStatus(workflowId: string, status: StoredWorkflow["status"]): Promise<StoredWorkflow>;
}
export interface WorkflowStore { forOrg(orgId: string): OrgStore }

export class InMemoryStore implements WorkflowStore {
  private readonly orgs = new Map<string, { workflows: Map<string, StoredWorkflow>; versions: Map<string, StoredVersion[]> }>();
  forOrg(orgId: string): OrgStore {
    if (!orgId) throw new Error("A store needs an orgId");
    const data = this.orgs.get(orgId) ?? this.orgs.set(orgId, { workflows: new Map(), versions: new Map() }).get(orgId)!;
    const wf = (id: string) => { const w = data.workflows.get(id); if (!w) throw new StoreError("Workflow not found", "not_found"); return w; };
    const versions = (id: string) => { wf(id); return data.versions.get(id) ?? data.versions.set(id, []).get(id)!; };
    return {
      async createWorkflow({ name, ownerId }) {
        if ([...data.workflows.values()].some((w) => w.name === name)) throw new StoreError("A workflow with that name already exists", "conflict");
        const w: StoredWorkflow = { id: randomUUID(), name, status: "DRAFT", ownerId, activeVersionId: null, revision: 1 };
        data.workflows.set(w.id, w); return structuredClone(w);
      },
      async getWorkflow(id) { const w = data.workflows.get(id); return w ? structuredClone(w) : null; },
      async listWorkflows() { return [...data.workflows.values()].map((w) => structuredClone(w)); },
      async listVersions(id) { return structuredClone([...versions(id)].sort((a, b) => b.versionNo - a.versionNo)); },
      async getVersion(id, no) { const v = (data.workflows.has(id) ? versions(id) : []).find((x) => x.versionNo === no); return v ? structuredClone(v) : null; },
      async saveDraft(id, graph, opts) {
        const list = versions(id), draft = list.find((v) => v.status === "DRAFT");
        if (draft) { draft.graph = structuredClone(graph); draft.changeNote = opts?.changeNote ?? draft.changeNote; return structuredClone(draft); }
        const v: StoredVersion = { id: randomUUID(), workflowId: id, versionNo: Math.max(0, ...list.map((x) => x.versionNo)) + 1, status: "DRAFT", graph: structuredClone(graph), plan: null, planHash: null, changeNote: opts?.changeNote ?? null, publishedBy: null, publishedAt: null, createdAt: new Date() };
        list.push(v); return structuredClone(v);
      },
      async publish(id, no, { plan, publishedBy }) {
        const w = wf(id), v = versions(id).find((x) => x.versionNo === no);
        if (!v) throw new StoreError("Version not found", "not_found");
        if (v.status !== "DRAFT") throw new StoreError("Only a draft can be published", "frozen");
        Object.assign(v, { status: "PUBLISHED", plan: structuredClone(plan), planHash: plan.hash, publishedBy, publishedAt: new Date() } satisfies Partial<StoredVersion>);
        w.activeVersionId = v.id; w.status = "ACTIVE"; w.revision += 1;
        return structuredClone(v);
      },
      async setStatus(id, status) { const w = wf(id); w.status = status; w.revision += 1; return structuredClone(w); },
    };
  }
}
