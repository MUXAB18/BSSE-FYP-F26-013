/**
 * Automation engine: status values and the moves between them. The database enforces the same table with a trigger
 * (`flow_transition_ok` in migration 20261221170000), and a test keeps the two in step.
 */
export const EXECUTION_STATUSES = ["PENDING", "QUEUED", "RUNNING", "WAITING_APPROVAL", "RETRYING", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"] as const;
export type ExecutionStatusValue = (typeof EXECUTION_STATUSES)[number];
export const JOB_STATUSES = ["QUEUED", "RUNNING", "RETRYING", "COMPLETED", "DEAD", "CANCELLED"] as const;
export type JobStatusValue = (typeof JOB_STATUSES)[number];
export const APPROVAL_STATUSES = ["PENDING", "APPROVED", "REJECTED", "EXPIRED", "CANCELLED"] as const;
export type ApprovalStatusValue = (typeof APPROVAL_STATUSES)[number];

export const EXECUTION_TRANSITIONS: Record<ExecutionStatusValue, readonly ExecutionStatusValue[]> = {
  PENDING: ["QUEUED", "CANCELLED"],
  QUEUED: ["RUNNING", "CANCELLED", "TIMED_OUT"],
  RUNNING: ["WAITING_APPROVAL", "RETRYING", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"],
  WAITING_APPROVAL: ["RUNNING", "FAILED", "CANCELLED", "TIMED_OUT"],
  RETRYING: ["QUEUED", "RUNNING", "FAILED", "CANCELLED", "TIMED_OUT"],
  COMPLETED: [], FAILED: [], CANCELLED: [], TIMED_OUT: [],
};
export const JOB_TRANSITIONS: Record<JobStatusValue, readonly JobStatusValue[]> = {
  QUEUED: ["RUNNING", "CANCELLED"],
  RUNNING: ["COMPLETED", "RETRYING", "QUEUED", "DEAD", "CANCELLED"],   // RUNNING -> QUEUED: the lease expired and the job goes back
  RETRYING: ["RUNNING", "DEAD", "CANCELLED"],
  COMPLETED: [], DEAD: [], CANCELLED: [],
};
export const APPROVAL_TRANSITIONS: Record<ApprovalStatusValue, readonly ApprovalStatusValue[]> = {
  PENDING: ["APPROVED", "REJECTED", "EXPIRED", "CANCELLED"], APPROVED: [], REJECTED: [], EXPIRED: [], CANCELLED: [],
};

export const isTerminalExecution = (s: ExecutionStatusValue) => EXECUTION_TRANSITIONS[s].length === 0;
export const canExecutionMove = (from: ExecutionStatusValue, to: ExecutionStatusValue) => EXECUTION_TRANSITIONS[from].includes(to);
export const canJobMove = (from: JobStatusValue, to: JobStatusValue) => JOB_TRANSITIONS[from].includes(to);
export const canApprovalMove = (from: ApprovalStatusValue, to: ApprovalStatusValue) => APPROVAL_TRANSITIONS[from].includes(to);
