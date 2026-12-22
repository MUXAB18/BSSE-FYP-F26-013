import { z } from "zod";
import { EXECUTION_STATUSES, JOB_STATUSES, APPROVAL_STATUSES } from "./flow";

/**
 * Request shapes of the workflow automation API (docs/AUTOMATION_API.md). Every body is `.strict()`: an unknown field, such as an
 * `orgId`, is an error, never ignored. The company always comes from the signed-in membership, never from a body or query.
 */
const id = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
/** The graph itself is checked by the workflow package (shape first, then the node rules); here it is only "an object". */
export const graphBody = z.object({ nodes: z.array(z.unknown()).min(1).max(100), edges: z.array(z.unknown()).max(400) }).strict();

// ---- pagination: ?limit=25&cursor=<opaque from the previous page>
export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(300).optional(),
});
export type PageQuery = z.infer<typeof pageQuery>;
const when = z.string().datetime({ offset: true });

// ---- workflows
export const WORKFLOW_STATUSES = ["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"] as const;
export const workflowListQuery = pageQuery.extend({
  status: z.enum(WORKFLOW_STATUSES).optional(),
  q: text(80).optional(),
  includeArchived: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  /** created and updated: newest first. name: A to Z. */
  sort: z.enum(["created", "updated", "name"]).default("created"),
  /** Only workflows whose live version starts from this kind of trigger. */
  trigger: z.enum(["EVENT", "SCHEDULE", "MANUAL", "WEBHOOK"]).optional(),
}).strict();
export const duplicateWorkflowBody = z.object({ name: text(120) }).strict();
export const createWorkflowBody = z.object({ name: text(120), description: z.string().trim().max(500).optional(), graph: graphBody.optional() }).strict();
export const updateWorkflowBody = z.object({ name: text(120).optional(), description: z.string().trim().max(500).nullable().optional() }).strict()
  .refine((b) => b.name !== undefined || b.description !== undefined, { message: "Send a name or a description" });
export const saveDraftBody = z.object({ graph: graphBody, changeNote: z.string().trim().max(300).optional() }).strict();
export const validateBody = z.object({ graph: graphBody }).strict();
/** Plays a graph on paper (the builder's Play button): the graph on the canvas, and optionally the data the trigger starts with. Nothing is stored. */
export const previewBody = z.object({
  graph: graphBody,
  payload: z.record(z.string(), z.unknown()).optional(),
  /** Your own example result for steps that are not really run, by step id. */
  samples: z.record(z.string().max(60), z.unknown()).optional(),
  /** What a person decides at a Human approval, by step id. */
  decisions: z.record(z.string().max(60), z.enum(["approved", "rejected", "timeout"])).optional(),
}).strict();
export const compareQuery = z.object({ from: z.coerce.number().int().min(1), to: z.coerce.number().int().min(1) }).strict();
export const versionNo = z.coerce.number().int().min(1).max(100000);

// ---- executions
export const startExecutionBody = z.object({
  payload: z.record(z.string(), z.unknown()).optional(),
  /** Sending the same requestId again returns the same execution instead of starting another. */
  requestId: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/).optional(),
  triggerNodeId: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  /** A rehearsal: nothing with an outside effect really happens. */
  shadow: z.boolean().default(false),
  /** Run an exact published version instead of the active one. */
  versionNo: z.number().int().min(1).optional(),
}).strict();
export const cancelBody = z.object({ reason: z.string().trim().max(300).optional() }).strict();
export const replayBody = z.object({ shadow: z.boolean().optional() }).strict();
export const executionListQuery = pageQuery.extend({
  workflowId: id.optional(), status: z.enum(EXECUTION_STATUSES).optional(), triggerKind: z.enum(["EVENT", "SCHEDULE", "MANUAL", "WEBHOOK"]).optional(),
  /** A full execution id, or part of the workflow name. */
  q: text(80).optional(),
  from: when.optional(), to: when.optional(), shadow: z.enum(["true", "false"]).optional().transform((v) => (v === undefined ? undefined : v === "true")),
}).strict();
export const logQuery = z.object({ after: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100), level: z.enum(["DEBUG", "INFO", "WARN", "ERROR"]).optional() }).strict();

// ---- approvals
export const approvalListQuery = pageQuery.extend({ status: z.enum(APPROVAL_STATUSES).optional(), executionId: id.optional() }).strict();
export const approvalDecisionBody = z.object({ outcome: z.enum(["approved", "rejected"]), comment: z.string().trim().max(500).optional() }).strict();

// ---- queue, workers, events, audit, analytics
export const jobListQuery = pageQuery.extend({ status: z.enum(JOB_STATUSES).optional(), executionId: id.optional() }).strict();
export const deadLetterQuery = pageQuery.extend({ resolved: z.enum(["true", "false"]).default("false").transform((v) => v === "true") }).strict();
export const resolveDeadLetterBody = z.object({ resolution: text(300) }).strict();
export const eventListQuery = pageQuery.extend({
  status: z.enum(["RECEIVED", "MATCHED", "PROCESSED", "FAILED", "IGNORED"]).optional(), type: z.string().regex(/^[a-z][a-z0-9_.]{0,80}$/).optional(), from: when.optional(), to: when.optional(),
}).strict();
export const auditListQuery = pageQuery.extend({
  action: z.string().min(1).max(80).optional(), entity: z.string().min(1).max(60).optional(), entityId: z.string().min(1).max(100).optional(), actorUserId: id.optional(), from: when.optional(), to: when.optional(),
}).strict();
export const analyticsQuery = z.object({ from: when.optional(), to: when.optional(), workflowId: id.optional() }).strict();

// ---- templates
export const templateListQuery = pageQuery.extend({ q: text(80).optional(), category: text(40).optional() }).strict();
export const createTemplateBody = z.object({
  name: text(120), description: z.string().trim().max(500).optional(), category: text(40).optional(),
  /** Either the graph itself, or an existing workflow (and optionally one of its versions) to copy it from. */
  graph: graphBody.optional(), fromWorkflowId: id.optional(), fromVersionNo: z.number().int().min(1).optional(),
}).strict().refine((b) => (b.graph ? 1 : 0) + (b.fromWorkflowId ? 1 : 0) === 1, { message: "Send either graph or fromWorkflowId" })
  .refine((b) => b.fromVersionNo === undefined || b.fromWorkflowId !== undefined, { message: "fromVersionNo needs fromWorkflowId" });
export const instantiateTemplateBody = z.object({ name: text(120), description: z.string().trim().max(500).optional() }).strict();
/** Installing a library template: the name of the new draft and the settings the template asks for (each is checked by its own kind). */
export const installTemplateBody = z.object({
  name: text(120), description: z.string().trim().max(500).optional(),
  config: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/), z.union([z.string().max(2000), z.number(), z.array(z.string().max(100)).max(20)])).default({}),
}).strict();
/** Publishing. `confirm` is how a person says "yes, make it live" for a workflow that could reach a buyer, change a record or create a financial document. */
export const publishBody = z.object({ confirm: z.boolean().optional() }).strict();

// ---- triggers
export const triggerListQuery = pageQuery.extend({ workflowId: id.optional(), kind: z.enum(["EVENT", "SCHEDULE", "MANUAL", "WEBHOOK"]).optional(), enabled: z.enum(["true", "false"]).optional().transform((v) => (v === undefined ? undefined : v === "true")) }).strict();
