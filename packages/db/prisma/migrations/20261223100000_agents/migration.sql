-- Agent framework (Chunk 12, ADR-035): per-company agent settings, queued runs, their execution record, and the worker's view of model providers.
-- CreateEnum
CREATE TYPE "AgentStatus" AS ENUM ('inactive', 'active', 'paused');

-- CreateEnum
CREATE TYPE "AgentRunStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'timed_out');

-- CreateTable
CREATE TABLE "agent_configs" (
    "org_id" UUID NOT NULL,
    "agent_key" TEXT NOT NULL,
    "status" "AgentStatus" NOT NULL DEFAULT 'inactive',
    "provider" TEXT,
    "model" TEXT,
    "temperature" DOUBLE PRECISION,
    "max_output_tokens" INTEGER,
    "timeout_ms" INTEGER,
    "limits" JSONB NOT NULL DEFAULT '{}',
    "disabled_tools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "require_approval" BOOLEAN NOT NULL DEFAULT false,
    "extra_instructions" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "agent_configs_pkey" PRIMARY KEY ("org_id","agent_key")
);

-- CreateTable
CREATE TABLE "agent_runs" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "agent_key" TEXT NOT NULL,
    "config_version" INTEGER NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'live',
    "status" "AgentRunStatus" NOT NULL DEFAULT 'queued',
    "actor_user_id" UUID NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'api',
    "idempotency_key" TEXT,
    "input" JSONB NOT NULL,
    "result" JSONB,
    "error_kind" TEXT,
    "error_message" TEXT,
    "effective" JSONB NOT NULL DEFAULT '{}',
    "usage" JSONB NOT NULL DEFAULT '{}',
    "approval_id" UUID,
    "worker_id" TEXT,
    "lease_until" TIMESTAMPTZ,
    "cancel_requested_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ,
    "finished_at" TIMESTAMPTZ,

    CONSTRAINT "agent_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_run_steps" (
    "id" BIGSERIAL NOT NULL,
    "org_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_run_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_provider_status" (
    "provider_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "latency_ms" INTEGER,
    "models" JSONB NOT NULL DEFAULT '[]',
    "error_kind" TEXT,
    "error_message" TEXT,
    "checked_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ai_provider_status_pkey" PRIMARY KEY ("provider_id")
);

-- CreateIndex
CREATE INDEX "agent_runs_org_id_agent_key_created_at_idx" ON "agent_runs"("org_id", "agent_key", "created_at");

-- CreateIndex
CREATE INDEX "agent_runs_org_id_created_at_idx" ON "agent_runs"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_runs_status_created_at_idx" ON "agent_runs"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_runs_org_id_idempotency_key_key" ON "agent_runs"("org_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "agent_run_steps_org_id_run_id_idx" ON "agent_run_steps"("org_id", "run_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_run_steps_run_id_seq_key" ON "agent_run_steps"("run_id", "seq");

-- AddForeignKey
ALTER TABLE "agent_run_steps" ADD CONSTRAINT "agent_run_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- States and shapes the database itself refuses to break.
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_mode_ck" CHECK ("mode" IN ('live', 'test'));
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_source_ck" CHECK ("source" IN ('api', 'workflow'));
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_finished_ck" CHECK (("status" IN ('queued', 'running')) = ("finished_at" IS NULL));
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_result_ck" CHECK ("result" IS NULL OR "status" = 'succeeded');
ALTER TABLE "agent_run_steps" ADD CONSTRAINT "agent_run_steps_kind_ck" CHECK ("kind" IN ('model', 'tool', 'validation', 'system'));
ALTER TABLE "agent_run_steps" ADD CONSTRAINT "agent_run_steps_status_ck" CHECK ("status" IN ('ok', 'error', 'denied'));
ALTER TABLE "agent_configs" ADD CONSTRAINT "agent_configs_ranges_ck" CHECK (
  ("temperature" IS NULL OR ("temperature" >= 0 AND "temperature" <= 1)) AND ("max_output_tokens" IS NULL OR "max_output_tokens" > 0)
  AND ("timeout_ms" IS NULL OR "timeout_ms" >= 1000) AND char_length(coalesce("extra_instructions", '')) <= 2000);

-- Agents may ask the approval center for a decision (a person decides; the agent never does).
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_source_ck";
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_source_ck" CHECK ("source" IN ('user', 'rule', 'workflow', 'agent'));

-- The execution record is append-only (AGENTS.md rule 5), like an approval's history.
CREATE TRIGGER agent_run_steps_no_change BEFORE UPDATE OR DELETE ON agent_run_steps FOR EACH ROW EXECUTE FUNCTION approvals_rules_immutable();

-- Row-level security, the same policy as the other company tables. ai_provider_status holds no company data and has none.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agent_configs','agent_runs','agent_run_steps'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;

-- The worker has to find waiting runs across companies. It does that in a read-only transaction that says why (app.system), then claims and runs
-- each one inside that company's own transaction (the same pattern as the approval expiry job).
CREATE POLICY agent_runs_worker_select ON agent_runs FOR SELECT USING (current_setting('app.system', true) = 'agent-runs' AND status IN ('queued', 'running'));
