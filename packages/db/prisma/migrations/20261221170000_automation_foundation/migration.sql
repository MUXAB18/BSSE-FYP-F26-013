-- CreateEnum
CREATE TYPE "WorkflowStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "VersionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "TriggerKind" AS ENUM ('EVENT', 'SCHEDULE', 'MANUAL', 'WEBHOOK');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('PENDING', 'QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'RETRYING', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'RETRYING', 'COMPLETED', 'DEAD', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AttemptOutcome" AS ENUM ('SUCCESS', 'RETRYABLE_ERROR', 'PERMANENT_ERROR', 'LEASE_EXPIRED', 'AMBIGUOUS');

-- CreateEnum
CREATE TYPE "LogLevel" AS ENUM ('DEBUG', 'INFO', 'WARN', 'ERROR');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('RECEIVED', 'MATCHED', 'PROCESSED', 'FAILED', 'IGNORED');

-- CreateEnum
CREATE TYPE "EventDeliveryStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "MisfirePolicy" AS ENUM ('SKIP', 'FIRE_ONCE', 'FIRE_ALL');

-- CreateEnum
CREATE TYPE "ScheduleRunStatus" AS ENUM ('FIRED', 'SKIPPED', 'MISSED', 'FAILED');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalOutcome" AS ENUM ('APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "workflows" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "WorkflowStatus" NOT NULL DEFAULT 'DRAFT',
    "owner_id" UUID NOT NULL,
    "active_version_id" UUID,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "archived_at" TIMESTAMPTZ,

    CONSTRAINT "workflows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_versions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "status" "VersionStatus" NOT NULL DEFAULT 'DRAFT',
    "plan_hash" TEXT,
    "plan" JSONB,
    "change_note" TEXT,
    "run_as_user_id" UUID,
    "published_by" UUID,
    "published_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_nodes" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "node_key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT,
    "config" JSONB NOT NULL DEFAULT '{}',
    "ui" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_connections" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "from_key" TEXT NOT NULL,
    "to_key" TEXT NOT NULL,
    "port" TEXT NOT NULL DEFAULT 'default',
    "condition" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_triggers" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "kind" "TriggerKind" NOT NULL,
    "filter" TEXT,
    "config" JSONB NOT NULL DEFAULT '{}',
    "webhook_token_hash" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_triggers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_subscriptions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "trigger_id" UUID NOT NULL,
    "topic" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_events" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "source_entity" TEXT NOT NULL,
    "source_entity_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "correlation_id" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "outbox_id" BIGINT,
    "status" "EventStatus" NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "occurred_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ,

    CONSTRAINT "automation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_deliveries" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "trigger_id" UUID NOT NULL,
    "execution_id" UUID,
    "status" "EventDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMPTZ,

    CONSTRAINT "event_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_executions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'PENDING',
    "trigger_kind" "TriggerKind" NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "correlation_id" TEXT,
    "shadow" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "input" JSONB NOT NULL DEFAULT '{}',
    "output" JSONB,
    "error" TEXT,
    "started_by" UUID,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "queued_at" TIMESTAMPTZ,
    "started_at" TIMESTAMPTZ,
    "finished_at" TIMESTAMPTZ,
    "deadline_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ,

    CONSTRAINT "workflow_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "node_executions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "node_key" TEXT NOT NULL,
    "node_type" TEXT NOT NULL,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "input" JSONB,
    "output" JSONB,
    "error" TEXT,
    "error_kind" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ,
    "finished_at" TIMESTAMPTZ,

    CONSTRAINT "node_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_logs" (
    "id" BIGSERIAL NOT NULL,
    "org_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "node_execution_id" UUID,
    "level" "LogLevel" NOT NULL DEFAULT 'INFO',
    "message" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "execution_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_artifacts" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "node_execution_id" UUID,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'json',
    "value" JSONB NOT NULL,
    "size_bytes" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ,

    CONSTRAINT "execution_artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_jobs" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "node_execution_id" UUID,
    "queue" TEXT NOT NULL DEFAULT 'flow',
    "kind" TEXT NOT NULL DEFAULT 'run_node',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_token" UUID,
    "leased_by" TEXT,
    "leased_until" TIMESTAMPTZ,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "last_error" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "serialization_key" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,

    CONSTRAINT "automation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_attempts" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "attempt_no" INTEGER NOT NULL,
    "worker_id" TEXT,
    "outcome" "AttemptOutcome",
    "error" TEXT,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,

    CONSTRAINT "job_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dead_letter_jobs" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "error" TEXT,
    "snapshot" JSONB NOT NULL DEFAULT '{}',
    "died_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ,
    "resolution" TEXT,

    CONSTRAINT "dead_letter_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_schedules" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "trigger_id" UUID NOT NULL,
    "cron" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Karachi',
    "misfire" "MisfirePolicy" NOT NULL DEFAULT 'FIRE_ONCE',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "next_fire_at" TIMESTAMPTZ,
    "last_fired_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "automation_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_executions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "fire_at" TIMESTAMPTZ NOT NULL,
    "status" "ScheduleRunStatus" NOT NULL DEFAULT 'FIRED',
    "execution_id" UUID,
    "note" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_approvals" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "node_execution_id" UUID NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "subject_entity" TEXT,
    "subject_id" TEXT,
    "assignee_role" "Role",
    "assignee_user_id" UUID,
    "required_count" INTEGER NOT NULL DEFAULT 1,
    "due_at" TIMESTAMPTZ,
    "on_timeout" TEXT NOT NULL DEFAULT 'reject',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ,

    CONSTRAINT "automation_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_decisions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "decided_by" UUID NOT NULL,
    "outcome" "ApprovalOutcome" NOT NULL,
    "comment" TEXT,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workflows_org_id_status_idx" ON "workflows"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "workflows_org_id_id_key" ON "workflows"("org_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "workflows_org_id_name_key" ON "workflows"("org_id", "name");

-- CreateIndex
CREATE INDEX "workflow_versions_org_id_workflow_id_status_idx" ON "workflow_versions"("org_id", "workflow_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_versions_org_id_id_key" ON "workflow_versions"("org_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_versions_workflow_id_version_no_key" ON "workflow_versions"("workflow_id", "version_no");

-- CreateIndex
CREATE INDEX "workflow_nodes_org_id_type_idx" ON "workflow_nodes"("org_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_nodes_version_id_node_key_key" ON "workflow_nodes"("version_id", "node_key");

-- CreateIndex
CREATE INDEX "workflow_connections_version_id_to_key_idx" ON "workflow_connections"("version_id", "to_key");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_connections_version_id_from_key_port_to_key_key" ON "workflow_connections"("version_id", "from_key", "port", "to_key");

-- CreateIndex
CREATE UNIQUE INDEX "automation_triggers_webhook_token_hash_key" ON "automation_triggers"("webhook_token_hash");

-- CreateIndex
CREATE INDEX "automation_triggers_org_id_version_id_idx" ON "automation_triggers"("org_id", "version_id");

-- CreateIndex
CREATE INDEX "automation_triggers_org_id_kind_enabled_idx" ON "automation_triggers"("org_id", "kind", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "automation_triggers_org_id_id_key" ON "automation_triggers"("org_id", "id");

-- CreateIndex
CREATE INDEX "event_subscriptions_org_id_topic_active_idx" ON "event_subscriptions"("org_id", "topic", "active");

-- CreateIndex
CREATE UNIQUE INDEX "event_subscriptions_trigger_id_topic_key" ON "event_subscriptions"("trigger_id", "topic");

-- CreateIndex
CREATE UNIQUE INDEX "automation_events_outbox_id_key" ON "automation_events"("outbox_id");

-- CreateIndex
CREATE INDEX "automation_events_org_id_status_received_at_idx" ON "automation_events"("org_id", "status", "received_at");

-- CreateIndex
CREATE INDEX "automation_events_org_id_event_type_occurred_at_idx" ON "automation_events"("org_id", "event_type", "occurred_at");

-- CreateIndex
CREATE INDEX "automation_events_org_id_correlation_id_idx" ON "automation_events"("org_id", "correlation_id");

-- CreateIndex
CREATE INDEX "automation_events_org_id_source_entity_source_entity_id_idx" ON "automation_events"("org_id", "source_entity", "source_entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_events_org_id_id_key" ON "automation_events"("org_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_events_org_id_dedupe_key_key" ON "automation_events"("org_id", "dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "event_deliveries_execution_id_key" ON "event_deliveries"("execution_id");

-- CreateIndex
CREATE INDEX "event_deliveries_org_id_status_idx" ON "event_deliveries"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "event_deliveries_event_id_trigger_id_key" ON "event_deliveries"("event_id", "trigger_id");

-- CreateIndex
CREATE INDEX "workflow_executions_org_id_status_created_at_idx" ON "workflow_executions"("org_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "workflow_executions_org_id_workflow_id_created_at_idx" ON "workflow_executions"("org_id", "workflow_id", "created_at");

-- CreateIndex
CREATE INDEX "workflow_executions_org_id_correlation_id_idx" ON "workflow_executions"("org_id", "correlation_id");

-- CreateIndex
CREATE INDEX "workflow_executions_status_deadline_at_idx" ON "workflow_executions"("status", "deadline_at");

-- CreateIndex
CREATE INDEX "workflow_executions_expires_at_idx" ON "workflow_executions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_executions_org_id_id_key" ON "workflow_executions"("org_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_executions_org_id_workflow_id_idempotency_key_key" ON "workflow_executions"("org_id", "workflow_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "node_executions_org_id_status_idx" ON "node_executions"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "node_executions_org_id_id_key" ON "node_executions"("org_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "node_executions_execution_id_node_key_key" ON "node_executions"("execution_id", "node_key");

-- CreateIndex
CREATE INDEX "execution_logs_execution_id_id_idx" ON "execution_logs"("execution_id", "id");

-- CreateIndex
CREATE INDEX "execution_logs_org_id_at_idx" ON "execution_logs"("org_id", "at");

-- CreateIndex
CREATE INDEX "execution_artifacts_expires_at_idx" ON "execution_artifacts"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "execution_artifacts_execution_id_key_key" ON "execution_artifacts"("execution_id", "key");

-- CreateIndex
CREATE INDEX "automation_jobs_queue_status_priority_available_at_idx" ON "automation_jobs"("queue", "status", "priority" DESC, "available_at");

-- CreateIndex
CREATE INDEX "automation_jobs_status_leased_until_idx" ON "automation_jobs"("status", "leased_until");

-- CreateIndex
CREATE INDEX "automation_jobs_serialization_key_status_idx" ON "automation_jobs"("serialization_key", "status");

-- CreateIndex
CREATE INDEX "automation_jobs_org_id_execution_id_idx" ON "automation_jobs"("org_id", "execution_id");

-- CreateIndex
CREATE INDEX "automation_jobs_completed_at_idx" ON "automation_jobs"("completed_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_jobs_org_id_id_key" ON "automation_jobs"("org_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_jobs_org_id_idempotency_key_key" ON "automation_jobs"("org_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "job_attempts_org_id_started_at_idx" ON "job_attempts"("org_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "job_attempts_job_id_attempt_no_key" ON "job_attempts"("job_id", "attempt_no");

-- CreateIndex
CREATE UNIQUE INDEX "dead_letter_jobs_job_id_key" ON "dead_letter_jobs"("job_id");

-- CreateIndex
CREATE INDEX "dead_letter_jobs_org_id_resolved_at_died_at_idx" ON "dead_letter_jobs"("org_id", "resolved_at", "died_at");

-- CreateIndex
CREATE UNIQUE INDEX "dead_letter_jobs_org_id_job_id_key" ON "dead_letter_jobs"("org_id", "job_id");

-- CreateIndex
CREATE INDEX "automation_schedules_enabled_next_fire_at_idx" ON "automation_schedules"("enabled", "next_fire_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_schedules_org_id_id_key" ON "automation_schedules"("org_id", "id");

-- CreateIndex
CREATE INDEX "schedule_executions_org_id_created_at_idx" ON "schedule_executions"("org_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_executions_schedule_id_fire_at_key" ON "schedule_executions"("schedule_id", "fire_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_approvals_node_execution_id_key" ON "automation_approvals"("node_execution_id");

-- CreateIndex
CREATE INDEX "automation_approvals_org_id_status_due_at_idx" ON "automation_approvals"("org_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "automation_approvals_status_due_at_idx" ON "automation_approvals"("status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_approvals_org_id_id_key" ON "automation_approvals"("org_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_approvals_org_id_node_execution_id_key" ON "automation_approvals"("org_id", "node_execution_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_decisions_approval_id_decided_by_key" ON "approval_decisions"("approval_id", "decided_by");

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_org_id_active_version_id_fkey" FOREIGN KEY ("org_id", "active_version_id") REFERENCES "workflow_versions"("org_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_org_id_workflow_id_fkey" FOREIGN KEY ("org_id", "workflow_id") REFERENCES "workflows"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_run_as_user_id_fkey" FOREIGN KEY ("run_as_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_nodes" ADD CONSTRAINT "workflow_nodes_org_id_version_id_fkey" FOREIGN KEY ("org_id", "version_id") REFERENCES "workflow_versions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_connections" ADD CONSTRAINT "workflow_connections_org_id_version_id_fkey" FOREIGN KEY ("org_id", "version_id") REFERENCES "workflow_versions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_connections" ADD CONSTRAINT "workflow_connections_version_id_from_key_fkey" FOREIGN KEY ("version_id", "from_key") REFERENCES "workflow_nodes"("version_id", "node_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_connections" ADD CONSTRAINT "workflow_connections_version_id_to_key_fkey" FOREIGN KEY ("version_id", "to_key") REFERENCES "workflow_nodes"("version_id", "node_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_org_id_version_id_fkey" FOREIGN KEY ("org_id", "version_id") REFERENCES "workflow_versions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_subscriptions" ADD CONSTRAINT "event_subscriptions_org_id_trigger_id_fkey" FOREIGN KEY ("org_id", "trigger_id") REFERENCES "automation_triggers"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_events" ADD CONSTRAINT "automation_events_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_deliveries" ADD CONSTRAINT "event_deliveries_org_id_event_id_fkey" FOREIGN KEY ("org_id", "event_id") REFERENCES "automation_events"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_deliveries" ADD CONSTRAINT "event_deliveries_org_id_trigger_id_fkey" FOREIGN KEY ("org_id", "trigger_id") REFERENCES "automation_triggers"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_deliveries" ADD CONSTRAINT "event_deliveries_org_id_execution_id_fkey" FOREIGN KEY ("org_id", "execution_id") REFERENCES "workflow_executions"("org_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_org_id_workflow_id_fkey" FOREIGN KEY ("org_id", "workflow_id") REFERENCES "workflows"("org_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_org_id_version_id_fkey" FOREIGN KEY ("org_id", "version_id") REFERENCES "workflow_versions"("org_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_started_by_fkey" FOREIGN KEY ("started_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "node_executions" ADD CONSTRAINT "node_executions_org_id_execution_id_fkey" FOREIGN KEY ("org_id", "execution_id") REFERENCES "workflow_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_logs" ADD CONSTRAINT "execution_logs_org_id_execution_id_fkey" FOREIGN KEY ("org_id", "execution_id") REFERENCES "workflow_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_logs" ADD CONSTRAINT "execution_logs_org_id_node_execution_id_fkey" FOREIGN KEY ("org_id", "node_execution_id") REFERENCES "node_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "execution_artifacts" ADD CONSTRAINT "execution_artifacts_org_id_execution_id_fkey" FOREIGN KEY ("org_id", "execution_id") REFERENCES "workflow_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_artifacts" ADD CONSTRAINT "execution_artifacts_org_id_node_execution_id_fkey" FOREIGN KEY ("org_id", "node_execution_id") REFERENCES "node_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "automation_jobs" ADD CONSTRAINT "automation_jobs_org_id_execution_id_fkey" FOREIGN KEY ("org_id", "execution_id") REFERENCES "workflow_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_jobs" ADD CONSTRAINT "automation_jobs_org_id_node_execution_id_fkey" FOREIGN KEY ("org_id", "node_execution_id") REFERENCES "node_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "job_attempts" ADD CONSTRAINT "job_attempts_org_id_job_id_fkey" FOREIGN KEY ("org_id", "job_id") REFERENCES "automation_jobs"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dead_letter_jobs" ADD CONSTRAINT "dead_letter_jobs_org_id_job_id_fkey" FOREIGN KEY ("org_id", "job_id") REFERENCES "automation_jobs"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dead_letter_jobs" ADD CONSTRAINT "dead_letter_jobs_org_id_execution_id_fkey" FOREIGN KEY ("org_id", "execution_id") REFERENCES "workflow_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_schedules" ADD CONSTRAINT "automation_schedules_org_id_workflow_id_fkey" FOREIGN KEY ("org_id", "workflow_id") REFERENCES "workflows"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_schedules" ADD CONSTRAINT "automation_schedules_org_id_trigger_id_fkey" FOREIGN KEY ("org_id", "trigger_id") REFERENCES "automation_triggers"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_executions" ADD CONSTRAINT "schedule_executions_org_id_schedule_id_fkey" FOREIGN KEY ("org_id", "schedule_id") REFERENCES "automation_schedules"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_approvals" ADD CONSTRAINT "automation_approvals_org_id_execution_id_fkey" FOREIGN KEY ("org_id", "execution_id") REFERENCES "workflow_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_approvals" ADD CONSTRAINT "automation_approvals_org_id_node_execution_id_fkey" FOREIGN KEY ("org_id", "node_execution_id") REFERENCES "node_executions"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_org_id_approval_id_fkey" FOREIGN KEY ("org_id", "approval_id") REFERENCES "automation_approvals"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------- hand-written part (AGENTS.md rule 7)
-- Checks, state machines, immutability and row-level security. Prisma cannot express these.
-- Rollback: this migration only adds objects. See the down script in docs/DATA_MODEL.md (drop in reverse order).

-- ===== State machines: the only moves a status may make =====================================================
CREATE FUNCTION flow_transition_ok(kind text, old_s text, new_s text) RETURNS boolean AS $$
  SELECT CASE kind
    WHEN 'exec' THEN (old_s, new_s) IN (
      ('PENDING','QUEUED'), ('PENDING','CANCELLED'),
      ('QUEUED','RUNNING'), ('QUEUED','CANCELLED'), ('QUEUED','TIMED_OUT'),
      ('RUNNING','WAITING_APPROVAL'), ('RUNNING','RETRYING'), ('RUNNING','COMPLETED'), ('RUNNING','FAILED'), ('RUNNING','CANCELLED'), ('RUNNING','TIMED_OUT'),
      ('WAITING_APPROVAL','RUNNING'), ('WAITING_APPROVAL','FAILED'), ('WAITING_APPROVAL','CANCELLED'), ('WAITING_APPROVAL','TIMED_OUT'),
      ('RETRYING','QUEUED'), ('RETRYING','RUNNING'), ('RETRYING','FAILED'), ('RETRYING','CANCELLED'), ('RETRYING','TIMED_OUT'))
    WHEN 'job' THEN (old_s, new_s) IN (
      ('QUEUED','RUNNING'), ('QUEUED','CANCELLED'),
      ('RUNNING','COMPLETED'), ('RUNNING','RETRYING'), ('RUNNING','QUEUED'), ('RUNNING','DEAD'), ('RUNNING','CANCELLED'),
      ('RETRYING','RUNNING'), ('RETRYING','DEAD'), ('RETRYING','CANCELLED'))
    WHEN 'approval' THEN (old_s, new_s) IN (
      ('PENDING','APPROVED'), ('PENDING','REJECTED'), ('PENDING','EXPIRED'), ('PENDING','CANCELLED'))
    ELSE false
  END
$$ LANGUAGE sql IMMUTABLE;

CREATE FUNCTION flow_enforce_transition() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT flow_transition_ok(TG_ARGV[0], OLD.status::text, NEW.status::text) THEN
    RAISE EXCEPTION 'invalid % status change: % -> %', TG_TABLE_NAME, OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workflow_executions_transition BEFORE UPDATE OF status ON workflow_executions FOR EACH ROW EXECUTE FUNCTION flow_enforce_transition('exec');
CREATE TRIGGER node_executions_transition BEFORE UPDATE OF status ON node_executions FOR EACH ROW EXECUTE FUNCTION flow_enforce_transition('exec');
CREATE TRIGGER automation_jobs_transition BEFORE UPDATE OF status ON automation_jobs FOR EACH ROW EXECUTE FUNCTION flow_enforce_transition('job');
CREATE TRIGGER automation_approvals_transition BEFORE UPDATE OF status ON automation_approvals FOR EACH ROW EXECUTE FUNCTION flow_enforce_transition('approval');

-- ===== Immutability ==========================================================================================
-- An execution stays on the version it started on (no mid-run version change), and keeps its dedupe key.
CREATE FUNCTION workflow_executions_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.workflow_id IS DISTINCT FROM OLD.workflow_id OR NEW.version_id IS DISTINCT FROM OLD.version_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.trigger_kind IS DISTINCT FROM OLD.trigger_kind THEN
    RAISE EXCEPTION 'workflow_executions: org, workflow, version, trigger kind and idempotency key never change';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER workflow_executions_fixed BEFORE UPDATE ON workflow_executions FOR EACH ROW EXECUTE FUNCTION workflow_executions_fixed();

-- A published version is frozen. It can only be archived. A draft can still be edited or deleted.
CREATE FUNCTION workflow_versions_frozen() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'a published version cannot be deleted'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'DRAFT' THEN RETURN NEW; END IF;
  IF OLD.status = 'ARCHIVED' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'an archived version cannot change'; END IF;
  IF NEW.status = 'DRAFT' OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.workflow_id IS DISTINCT FROM OLD.workflow_id OR NEW.version_no IS DISTINCT FROM OLD.version_no
     OR NEW.plan IS DISTINCT FROM OLD.plan OR NEW.plan_hash IS DISTINCT FROM OLD.plan_hash OR NEW.run_as_user_id IS DISTINCT FROM OLD.run_as_user_id
     OR NEW.published_by IS DISTINCT FROM OLD.published_by OR NEW.published_at IS DISTINCT FROM OLD.published_at THEN
    RAISE EXCEPTION 'a published version is frozen: only its status may change, to ARCHIVED';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER workflow_versions_frozen BEFORE UPDATE OR DELETE ON workflow_versions FOR EACH ROW EXECUTE FUNCTION workflow_versions_frozen();

-- Nodes and connections follow their version: no edits once it is published.
CREATE FUNCTION workflow_graph_frozen() RETURNS trigger AS $$
DECLARE v_status "VersionStatus"; v_id uuid;
BEGIN
  v_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
  SELECT status INTO v_status FROM workflow_versions WHERE id = v_id;
  IF v_status IS NOT NULL AND v_status <> 'DRAFT' THEN RAISE EXCEPTION '% of a published version cannot change', TG_TABLE_NAME; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER workflow_nodes_frozen BEFORE INSERT OR UPDATE OR DELETE ON workflow_nodes FOR EACH ROW EXECUTE FUNCTION workflow_graph_frozen();
CREATE TRIGGER workflow_connections_frozen BEFORE INSERT OR UPDATE OR DELETE ON workflow_connections FOR EACH ROW EXECUTE FUNCTION workflow_graph_frozen();

-- A recorded event's content never changes; only its processing state does.
CREATE FUNCTION automation_events_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.event_type IS DISTINCT FROM OLD.event_type OR NEW.source_entity IS DISTINCT FROM OLD.source_entity
     OR NEW.source_entity_id IS DISTINCT FROM OLD.source_entity_id OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key OR NEW.outbox_id IS DISTINCT FROM OLD.outbox_id OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at THEN
    RAISE EXCEPTION 'automation_events: an event''s content never changes, only its processing state';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER automation_events_fixed BEFORE UPDATE ON automation_events FOR EACH ROW EXECUTE FUNCTION automation_events_fixed();

-- Append-only (AGENTS.md rule 5). Removal is allowed only when a parent is deleted (pg_trigger_depth > 1: the retention cascade).
CREATE FUNCTION flow_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER execution_logs_append_only BEFORE UPDATE OR DELETE ON execution_logs FOR EACH ROW EXECUTE FUNCTION flow_append_only();
CREATE TRIGGER approval_decisions_append_only BEFORE UPDATE OR DELETE ON approval_decisions FOR EACH ROW EXECUTE FUNCTION flow_append_only();

-- ===== Checks ================================================================================================
ALTER TABLE workflows ADD CONSTRAINT workflows_shape CHECK (revision >= 1 AND char_length(name) BETWEEN 1 AND 120);
ALTER TABLE workflow_versions ADD CONSTRAINT workflow_versions_shape CHECK (version_no >= 1 AND (status = 'DRAFT' OR (published_at IS NOT NULL AND plan IS NOT NULL AND plan_hash IS NOT NULL)));
-- Credentials live in `connections` (encrypted). A node config may not carry them, so a pasted key is refused at the door.
ALTER TABLE workflow_nodes ADD CONSTRAINT workflow_nodes_shape CHECK (
  node_key ~ '^[a-z][a-z0-9_]{0,39}$' AND char_length(type) BETWEEN 1 AND 80 AND jsonb_typeof(config) = 'object'
  AND NOT (config ?| ARRAY['password','secret','apiKey','api_key','accessToken','access_token','token','botToken','privateKey','private_key','authorization']));
ALTER TABLE workflow_connections ADD CONSTRAINT workflow_connections_shape CHECK (from_key <> to_key AND from_key ~ '^[a-z][a-z0-9_]{0,39}$' AND to_key ~ '^[a-z][a-z0-9_]{0,39}$');
ALTER TABLE automation_triggers ADD CONSTRAINT automation_triggers_shape CHECK (kind <> 'WEBHOOK' OR webhook_token_hash IS NOT NULL);
ALTER TABLE event_subscriptions ADD CONSTRAINT event_subscriptions_topic CHECK (topic ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$');
ALTER TABLE automation_events ADD CONSTRAINT automation_events_shape CHECK (
  event_type ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$' AND attempts >= 0 AND char_length(dedupe_key) BETWEEN 1 AND 200
  AND (status NOT IN ('PROCESSED','IGNORED') OR processed_at IS NOT NULL));
ALTER TABLE event_deliveries ADD CONSTRAINT event_deliveries_shape CHECK (attempts >= 0 AND (status <> 'DELIVERED' OR delivered_at IS NOT NULL));
ALTER TABLE workflow_executions ADD CONSTRAINT workflow_executions_shape CHECK (
  priority BETWEEN -100 AND 100 AND revision >= 1 AND char_length(idempotency_key) BETWEEN 1 AND 200
  AND (status NOT IN ('COMPLETED','FAILED','CANCELLED','TIMED_OUT') OR finished_at IS NOT NULL)
  AND (finished_at IS NULL OR started_at IS NULL OR finished_at >= started_at));
ALTER TABLE node_executions ADD CONSTRAINT node_executions_shape CHECK (attempt >= 0 AND (status NOT IN ('COMPLETED','FAILED','TIMED_OUT') OR finished_at IS NOT NULL));
ALTER TABLE execution_logs ADD CONSTRAINT execution_logs_shape CHECK (char_length(message) <= 4000);
ALTER TABLE execution_artifacts ADD CONSTRAINT execution_artifacts_shape CHECK (size_bytes BETWEEN 0 AND 1048576 AND char_length(key) BETWEEN 1 AND 120);
ALTER TABLE automation_jobs ADD CONSTRAINT automation_jobs_shape CHECK (
  attempts >= 0 AND max_attempts >= 1 AND attempts <= max_attempts AND priority BETWEEN -100 AND 100 AND char_length(idempotency_key) BETWEEN 1 AND 200
  AND (status <> 'RUNNING' OR (lease_token IS NOT NULL AND leased_until IS NOT NULL AND leased_by IS NOT NULL))
  AND (status NOT IN ('COMPLETED') OR completed_at IS NOT NULL));
ALTER TABLE job_attempts ADD CONSTRAINT job_attempts_shape CHECK (attempt_no >= 1);
ALTER TABLE dead_letter_jobs ADD CONSTRAINT dead_letter_jobs_shape CHECK ((resolved_at IS NULL) = (resolution IS NULL));
ALTER TABLE automation_schedules ADD CONSTRAINT automation_schedules_shape CHECK (char_length(cron) BETWEEN 9 AND 120 AND char_length(timezone) BETWEEN 1 AND 64);
ALTER TABLE automation_approvals ADD CONSTRAINT automation_approvals_shape CHECK (
  required_count BETWEEN 1 AND 20 AND on_timeout IN ('reject','escalate') AND (assignee_role IS NOT NULL OR assignee_user_id IS NOT NULL)
  AND (status = 'PENDING' OR decided_at IS NOT NULL));

-- Jobs that share a serialization key never run at the same time. The database refuses a second RUNNING one, so two
-- workers racing for the same key cannot both win; the loser simply finds nothing to claim and tries again.
CREATE UNIQUE INDEX automation_jobs_one_running_per_key ON automation_jobs (org_id, serialization_key) WHERE status = 'RUNNING' AND serialization_key IS NOT NULL;

-- ===== Row-level security (ADR-021). =========================================================================
-- Left out on purpose: automation_jobs, job_attempts, automation_schedules, schedule_executions. A worker or the
-- scheduler must claim due rows across companies; those tables hold ids, times and counters, no business data.
-- Everything else is readable and writable only inside a transaction that set app.org_id (the tenant client does).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workflows','workflow_versions','workflow_nodes','workflow_connections','automation_triggers','event_subscriptions',
    'automation_events','event_deliveries','workflow_executions','node_executions','execution_logs','execution_artifacts','dead_letter_jobs',
    'automation_approvals','approval_decisions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;
