import { canonical } from "./canonical";
import { graphSchema, type GraphDef, type GraphInput } from "./definition";
import { compilePlan, type Plan } from "./plan";
import type { DefinitionRegistry } from "./registry";
import { StoreError, type StoredVersion, type StoredWorkflow, type WorkflowStore } from "./store";
import { validateGraph, type Issue, type ValidationContext } from "./validate";

/* ------------------------------ comparing two versions ------------------------------ */

export interface NodeChange { id: string; fields: string[]; /** False when only the name or canvas position changed. */ behaviour: boolean }
export interface GraphDiff {
  nodes: { added: string[]; removed: string[]; changed: NodeChange[] };
  edges: { added: string[]; removed: string[]; changed: string[] };
  /** True when the two versions would behave differently. Renaming or moving a box is not a behaviour change. */
  behaviourChanged: boolean;
  summary: string[];
}
const COSMETIC = new Set(["name", "position"]);

export function diffGraphs(a: GraphDef, b: GraphDef): GraphDiff {
  const an = new Map(a.nodes.map((n) => [n.id, n])), bn = new Map(b.nodes.map((n) => [n.id, n]));
  const key = (e: GraphDef["edges"][number]) => `${e.from}.${e.fromHandle}>${e.to}.${e.toHandle}`;
  const ae = new Map(a.edges.map((e) => [key(e), e])), be = new Map(b.edges.map((e) => [key(e), e]));
  const changed: NodeChange[] = [];
  for (const [id, n] of bn) {
    const o = an.get(id); if (!o) continue;
    const fields = (Object.keys(n) as (keyof typeof n)[]).filter((k) => canonical(n[k]) !== canonical(o[k])).map(String);
    if (fields.length) changed.push({ id, fields, behaviour: fields.some((f) => !COSMETIC.has(f)) });
  }
  const nodes = { added: [...bn.keys()].filter((k) => !an.has(k)).sort(), removed: [...an.keys()].filter((k) => !bn.has(k)).sort(), changed: changed.sort((x, y) => x.id.localeCompare(y.id)) };
  const edges = {
    added: [...be.keys()].filter((k) => !ae.has(k)).sort(), removed: [...ae.keys()].filter((k) => !be.has(k)).sort(),
    changed: [...be.keys()].filter((k) => ae.has(k) && (ae.get(k)!.condition ?? null) !== (be.get(k)!.condition ?? null)).sort(),
  };
  const behaviourChanged = nodes.added.length + nodes.removed.length + edges.added.length + edges.removed.length + edges.changed.length > 0 || changed.some((c) => c.behaviour);
  const summary = [
    ...nodes.added.map((id) => `Added node ${id}`), ...nodes.removed.map((id) => `Removed node ${id}`),
    ...changed.map((c) => `Changed ${c.id}: ${c.fields.join(", ")}`),
    ...edges.added.map((e) => `Added connection ${e}`), ...edges.removed.map((e) => `Removed connection ${e}`), ...edges.changed.map((e) => `Changed condition on ${e}`),
  ];
  return { nodes, edges, behaviourChanged, summary };
}

/* ------------------------------ the versioning service ------------------------------ */

export class PublishError extends Error {
  constructor(message: string, readonly code: "invalid" | "no_change" | "no_draft", readonly issues: Issue[] = []) { super(message); this.name = "PublishError"; }
}
export interface HistoryEntry { versionNo: number; status: StoredVersion["status"]; planHash: string | null; changeNote: string | null; publishedBy: string | null; publishedAt: Date | null; createdAt: Date; active: boolean }

/**
 * Draft, publish, history and compare, over any WorkflowStore. Every method takes the company id and works through
 * `store.forOrg`, so nothing here can reach another company's workflows.
 *
 * Editing safely: publishing freezes a version. Editing afterwards starts a NEW draft (next number) copied from the
 * active version, and the active version keeps serving new runs until the draft is published. A run is pinned to the
 * version it started on (`pin`), and that version never changes, so runs in flight are never affected by an edit.
 */
export class WorkflowVersioning {
  constructor(private readonly store: WorkflowStore, private readonly defs: DefinitionRegistry) {}

  createWorkflow(orgId: string, input: { name: string; ownerId: string }): Promise<StoredWorkflow> { return this.store.forOrg(orgId).createWorkflow(input); }

  /**
   * Saves the draft. A draft may be unfinished, so it is only required to be well-formed (valid shape); everything
   * else comes back as issues for the editor to show. Starts a new draft from the active version when none exists.
   */
  async saveDraft(orgId: string, workflowId: string, graph: GraphInput, ctx: ValidationContext = {}, opts: { changeNote?: string } = {}): Promise<{ version: StoredVersion; issues: Issue[] }> {
    const parsed = graphSchema.safeParse(graph);
    if (!parsed.success) throw new PublishError(`The workflow is malformed: ${parsed.error.issues[0]?.message}`, "invalid", parsed.error.issues.map((i) => ({ level: "error" as const, code: "schema", message: `${i.path.join(".")}: ${i.message}` })));
    // An edge to a node that does not exist, or two nodes with one id, can never be stored: say so plainly (it used to surface as a database error).
    const ids = parsed.data.nodes.map((n) => n.id), known = new Set(ids);
    const dup = ids.find((id, i) => ids.indexOf(id) !== i);
    const ghost = parsed.data.edges.find((e) => !known.has(e.from) || !known.has(e.to));
    if (dup || ghost) {
      const m = dup ? `Two steps have the same id "${dup}"` : `A connection points to a step that does not exist ("${!known.has(ghost!.from) ? ghost!.from : ghost!.to}")`;
      throw new PublishError(`The workflow is malformed: ${m}`, "invalid", [{ level: "error" as const, code: dup ? "duplicate_node" : "dangling_edge", message: m }] as never);
    }
    const version = await this.store.forOrg(orgId).saveDraft(workflowId, parsed.data, opts);
    return { version, issues: validateGraph(parsed.data, this.defs, ctx).issues };
  }

  /** Opens a draft for editing: the existing draft, or a copy of the active version as the next version number. */
  async startDraft(orgId: string, workflowId: string, ctx: ValidationContext = {}): Promise<StoredVersion> {
    const s = this.store.forOrg(orgId), all = await s.listVersions(workflowId);
    const draft = all.find((v) => v.status === "DRAFT");
    if (draft) return draft;
    const w = await s.getWorkflow(workflowId);
    const base = all.find((v) => v.id === w?.activeVersionId) ?? all[0];
    if (!base) throw new StoreError("The workflow has no versions yet. Save a draft with a graph first", "not_found");
    return (await this.saveDraft(orgId, workflowId, base.graph, ctx, { changeNote: `Copy of version ${base.versionNo}` })).version;
  }

  /** Validates, compiles and freezes the draft, and makes it the version new executions start on. */
  async publish(orgId: string, workflowId: string, by: { publishedBy: string }, ctx: ValidationContext = {}): Promise<StoredVersion> {
    const s = this.store.forOrg(orgId), all = await s.listVersions(workflowId);
    const draft = all.find((v) => v.status === "DRAFT");
    if (!draft) throw new PublishError("There is no draft to publish", "no_draft");
    const r = compilePlan(draft.graph, this.defs, ctx);
    if (!r.ok) throw new PublishError(`The workflow has ${r.issues.filter((i) => i.level === "error").length} problem(s) and cannot be published`, "invalid", r.issues);
    const w = await s.getWorkflow(workflowId);
    const active = all.find((v) => v.id === w?.activeVersionId);
    if (active?.planHash === r.plan.hash) throw new PublishError("Nothing changed since the active version", "no_change");
    return s.publish(workflowId, draft.versionNo, { plan: r.plan, publishedBy: by.publishedBy });
  }

  async history(orgId: string, workflowId: string): Promise<HistoryEntry[]> {
    const s = this.store.forOrg(orgId), w = await s.getWorkflow(workflowId);
    if (!w) throw new StoreError("Workflow not found", "not_found");
    return (await s.listVersions(workflowId)).map((v) => ({ versionNo: v.versionNo, status: v.status, planHash: v.planHash, changeNote: v.changeNote, publishedBy: v.publishedBy, publishedAt: v.publishedAt, createdAt: v.createdAt, active: v.id === w.activeVersionId }));
  }

  async compare(orgId: string, workflowId: string, fromNo: number, toNo: number): Promise<GraphDiff> {
    const s = this.store.forOrg(orgId), [a, b] = await Promise.all([s.getVersion(workflowId, fromNo), s.getVersion(workflowId, toNo)]);
    if (!a || !b) throw new StoreError("Version not found", "not_found");
    return diffGraphs(a.graph, b.graph);
  }

  /** The version a NEW execution should start on, with its plan. Throws when the workflow is not active. */
  async current(orgId: string, workflowId: string): Promise<{ version: StoredVersion; plan: Plan }> {
    const s = this.store.forOrg(orgId), w = await s.getWorkflow(workflowId);
    if (!w) throw new StoreError("Workflow not found", "not_found");
    if (w.status !== "ACTIVE" || !w.activeVersionId) throw new StoreError("The workflow is not active", "not_found");
    const v = (await s.listVersions(workflowId)).find((x) => x.id === w.activeVersionId);
    if (!v?.plan) throw new StoreError("The active version has no plan", "not_found");
    return { version: v, plan: v.plan };
  }

  /** The exact version an execution started on. Published versions never change, so this is always the plan it began with. */
  async pin(orgId: string, workflowId: string, versionNo: number): Promise<{ version: StoredVersion; plan: Plan }> {
    const v = await this.store.forOrg(orgId).getVersion(workflowId, versionNo);
    if (!v?.plan) throw new StoreError("Published version not found", "not_found");
    return { version: v, plan: v.plan };
  }
}
