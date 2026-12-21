-- Rollback for 20261221170000_automation_foundation. Not run by Prisma (it only reads migration.sql).
-- Only the new objects are removed; nothing that existed before is touched. Run it in a transaction, then delete
-- the row for this migration from _prisma_migrations (or use `prisma migrate resolve --rolled-back`).
DROP TABLE IF EXISTS approval_decisions, automation_approvals, dead_letter_jobs, job_attempts, automation_jobs, schedule_executions, automation_schedules,
  execution_artifacts, execution_logs, event_deliveries, node_executions, workflow_executions, automation_events, event_subscriptions, automation_triggers,
  workflow_connections, workflow_nodes, workflow_versions, workflows CASCADE;
DROP FUNCTION IF EXISTS flow_enforce_transition(), flow_transition_ok(text, text, text), workflow_executions_fixed(), workflow_versions_frozen(),
  workflow_graph_frozen(), automation_events_fixed(), flow_append_only();
DROP TYPE IF EXISTS "WorkflowStatus", "VersionStatus", "TriggerKind", "ExecutionStatus", "JobStatus", "AttemptOutcome", "LogLevel", "EventStatus",
  "EventDeliveryStatus", "MisfirePolicy", "ScheduleRunStatus", "ApprovalStatus", "ApprovalOutcome";
