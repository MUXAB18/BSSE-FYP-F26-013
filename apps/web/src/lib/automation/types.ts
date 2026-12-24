/** What the automation API answers (docs/AUTOMATION_API.md). These mirror the server's DTOs; the server stays the authority. */
export interface Page<T> { items: T[]; nextCursor: string | null }
export type WorkflowStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";
export type ExecutionStatus = "PENDING" | "QUEUED" | "RUNNING" | "WAITING_APPROVAL" | "RETRYING" | "COMPLETED" | "FAILED" | "CANCELLED" | "TIMED_OUT";
export type TriggerKind = "EVENT" | "SCHEDULE" | "MANUAL" | "WEBHOOK";

export interface WorkflowRow {
  id: string; name: string; description: string | null; status: WorkflowStatus; ownerId: string; ownerName: string | null; revision: number;
  activeVersionNo: number | null; draftVersionNo: number | null; createdAt: string; updatedAt: string; triggerKinds: TriggerKind[];
  stats: { runs: number; completed: number; failed: number; successRate: number | null; lastRunAt: string | null; lastRunStatus: ExecutionStatus | null; lastExecutionId: string | null };
}
export interface WorkflowBase { id: string; name: string; description: string | null; status: WorkflowStatus; ownerId: string; revision: number; activeVersionNo: number | null; draftVersionNo: number | null; createdAt: string; updatedAt: string }
export interface Issue { level: "error" | "warning"; code: string; message: string; nodeId: string | null; edgeId: string | null }
export interface VersionRow { versionNo: number; status: string; active: boolean; planHash: string | null; changeNote: string | null; publishedBy: string | null; publishedAt: string | null; createdAt: string }
export interface VersionDetail extends VersionRow { graph: { nodes: GraphNode[]; edges: GraphEdge[] } }
export interface GraphNode { id: string; type: string; name?: string; config?: Record<string, unknown>; enabled?: boolean; version?: number; inputs?: Record<string, string>; position?: { x: number; y: number } }
export interface GraphEdge { from: string; to: string; fromHandle?: string; toHandle?: string; condition?: string }

export interface ExecutionRow {
  id: string; workflowId: string; workflowName: string | null; versionNo: number | null; status: ExecutionStatus; triggerKind: TriggerKind; shadow: boolean;
  correlationId: string | null; startedBy: string | null; createdAt: string | null; startedAt: string | null; finishedAt: string | null; durationMs: number | null; error: string | null;
}
export interface NodeRun { id: string; type: string; status: string; attempt: number; errorKind: string | null; error: string | null; startedAt: string | null; finishedAt: string | null }
export interface ExecutionDetail extends ExecutionRow { nodes: NodeRun[]; approvals: { id: string; status: string; title: string }[]; input: unknown; output: unknown; deadlineAt: string | null }
export interface LogLine { id: number; at: string | null; level: string; message: string; nodeExecutionId?: string | null; data: unknown }
export interface NodeDetail extends NodeRun { input: unknown; output: unknown; attempts: { jobId: string; attemptNo: number; workerId: string | null; outcome: string; error: string | null; startedAt: string | null; finishedAt: string | null }[]; logs: LogLine[]; artifacts: { key: string; kind: string; sizeBytes: number; createdAt: string | null }[]; approval: { id: string; status: string; title: string; decidedAt: string | null } | null }

export interface ApprovalRow {
  id: string; executionId: string; workflowName: string | null; status: string; title: string; summary: string | null; subject: { entity: string; id: string | null } | null;
  assigneeRole: string | null; assigneeUserId: string | null; requiredCount: number; onTimeout: string; dueAt: string | null; createdAt: string | null; decidedAt: string | null;
  decisions?: { decidedBy: string; outcome: string; comment: string | null; at: string | null }[];
}
export interface TriggerRow {
  id: string; kind: TriggerKind; enabled: boolean; workflowId: string; workflowName: string; versionNo: number; current: boolean; nodeKey: string | null; topic: string | null;
  filter: string | null; lastFiredAt: string | null; webhook?: { ratePerMinute: number }; schedule?: { id: string; kind: string; nextFireAt: string | null; paused: boolean };
}
export interface ScheduleRow { id: string; workflowId: string; workflowName: string | null; triggerId: string; kind: string; spec: unknown; cron: string | null; timezone: string; startsAt: string | null; endsAt: string | null; misfire: string; enabled: boolean; paused: boolean; completed: boolean; nextFireAt: string | null; lastFiredAt: string | null }
export interface ScheduleRun { fireAt: string; status: string; executionId: string | null; note: string | null; lateMs: number | null }
export interface EventRow { id: string; type: string; entity: string | null; entityId: string | null; status: string; attempts: number; lastError: string | null; occurredAt: string | null; receivedAt: string | null; processedAt: string | null }
export interface EventDetail extends EventRow { correlationId: string | null; payload: unknown; deliveries: { triggerId: string; status: string; attempts: number; lastError: string | null; executionId: string | null; deliveredAt: string | null; workflowId: string; workflowName: string; nodeKey: string | null }[] }
export interface TemplateRow { id: string; name: string; description: string | null; category: string; source: "builtin" | "organisation"; createdAt: string | null }
export interface AuditRow { id: string; at: string | null; actorUserId: string | null; action: string; entity: string; entityId: string | null; meta: unknown; ip: string | null }

export interface Queue {
  jobs: Record<string, number>; executions: Record<string, number>; oldestWaitingMs: number; retryingJobs: number; unresolvedDeadLetters: number; pendingApprovals: number; at: string;
}
export interface JobRow { id: string; executionId: string | null; kind: string; status: string; queue: string; priority: number; attempts: number; maxAttempts: number; lastError: string | null; availableAt: string | null; createdAt: string | null; startedAt: string | null; completedAt: string | null }
export interface DeadLetterRow { id: string; jobId: string; executionId: string | null; reason: string; error: string | null; diedAt: string | null; resolvedAt: string | null; resolution: string | null }
export interface WorkerRow { id: string; status: string; alive: boolean; concurrency: number; inFlight: number; claimedTotal: number; succeededTotal: number; failedTotal: number; kinds: string[]; version: string | null; startedAt: string | null; lastHeartbeatAt: string | null; heartbeatAgeMs: number; lastError: string | null }
export interface Workers { summary: { alive: number; total: number; capacity: number; inFlight: number }; items: WorkerRow[] }

export interface Analytics {
  workflows: { total: number; draft: number; active: number; paused: number; archived: number };
  period: { from: string; to: string; workflowId: string | null };
  executions: { total: number; completed: number; failed: number; cancelled: number; timedOut: number; inProgress: number; waitingApproval: number; shadow: number; successRate: number | null; durationMs: { avg: number | null; p50: number | null; p95: number | null } };
  perDay: { day: string; total: number; completed: number; failed: number }[];
  topWorkflows: { workflowId: string; name: string; total: number; completed: number; failed: number }[];
  byTrigger: { kind: string; total: number }[]; failingNodes: { type: string; failed: number; runs: number }[];
  events: Record<string, number>; approvals: { total: number; approved: number; rejected: number; expired: number; pending: number; avgDecisionMs: number | null };
  schedules: { status: string; total: number; avgLateMs: number | null }[]; webhooks: Record<string, number>;
}
export interface Connection { id: string; provider: string; label: string | null; status: string; meta?: unknown; lastCheckedAt: string | null; lastError: string | null; createdAt: string }
/** `admin`: on the administrator list. `canUseAutomations`: may use the console at all (the administrator, or the server has no such list). Both only decide what to show; the API checks every call. */
export interface Me { user: { id: string; name: string; email: string }; memberships: { orgId: string; orgName: string; role: string }[]; admin: boolean; canUseAutomations: boolean; automationOnly?: boolean }

/** A node type as the editor needs it (GET /v1/node-types). Mirrors CatalogEntry in @exora/workflow. */
export type SchemaDto = { kind: "string" | "number" | "boolean" | "datetime" | "any" } | { kind: "array"; items: SchemaDto } | { kind: "object"; fields: Record<string, { schema: SchemaDto; required: boolean; description?: string }> };
export interface CatalogNode {
  type: string; version: number; name: string; description: string; category: "trigger" | "processing" | "conditional" | "action" | "approval" | "terminal";
  inputs: string[]; outputs: string[]; configSchema: Record<string, unknown>; configDefaults: Record<string, unknown> | null; inputSchema: SchemaDto; outputSchema: SchemaDto; outputDependsOnConfig: boolean;
  exprFields: string[]; sideEffect: "none" | "read" | "write" | "external"; permission: string | null; connector?: { id: string; operation: string; effect: "read" | "write"; approval: "none" | "required"; idempotency: string; maxItems?: number; backedBy: string } | null; requiresApproval?: boolean; timeoutMs: number; retry: { maxAttempts: number; backoff: string; initialMs: number; maxMs: number }; runnable: boolean; summary: { input: string; output: string };
}
export interface ValidationResult { ok: boolean; errors: number; warnings: number; issues: Issue[] }

/** What the builder's Play button gets back (POST /v1/workflows/preview): the path the data took, step by step. Mirrors PreviewResult in @exora/workflow. */
export type PreviewKind = "trigger" | "computed" | "decision" | "sample" | "person" | "engine";
export interface PreviewStep { nodeId: string; type: string; name: string; kind: PreviewKind; status: "succeeded" | "failed"; input: unknown; output: unknown; ports: string[]; overridden: boolean; note: string; error: string | null }
export interface PreviewEdge { id: string; from: string; fromHandle: string; to: string; toHandle: string; state: "fired" | "dead" | "pending" }
export interface PreviewOk { ok: true; outcome: "succeeded" | "failed" | "stopped"; steps: PreviewStep[]; notReached: string[]; edges: PreviewEdge[]; trigger: { data: unknown; source: "yours" | "sample" } }
export type PreviewResult = PreviewOk | { ok: false; unsupported: string | null; issues: Issue[] };
