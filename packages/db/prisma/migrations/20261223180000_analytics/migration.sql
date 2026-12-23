-- AlterTable
ALTER TABLE "organisations" ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'Asia/Karachi';

-- CreateTable
CREATE TABLE "analytics_daily" (
    "org_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "metric" TEXT NOT NULL,
    "dim" TEXT NOT NULL DEFAULT '',
    "n" BIGINT NOT NULL DEFAULT 0,
    "sum" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "hist" JSONB,
    "computed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analytics_daily_pkey" PRIMARY KEY ("org_id","day","metric","dim")
);

-- CreateTable
CREATE TABLE "analytics_state" (
    "org_id" UUID NOT NULL,
    "refreshed_at" TIMESTAMPTZ,
    "covered_from" DATE,
    "covered_to" DATE,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Karachi',
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "row_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "analytics_state_pkey" PRIMARY KEY ("org_id")
);

-- CreateIndex
CREATE INDEX "analytics_daily_org_id_metric_day_idx" ON "analytics_daily"("org_id", "metric", "day");

-- CreateIndex
CREATE INDEX "approval_requests_org_id_kind_created_at_idx" ON "approval_requests"("org_id", "kind", "created_at");

-- CreateIndex
CREATE INDEX "automation_approvals_org_id_created_at_idx" ON "automation_approvals"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "automation_jobs_org_id_created_at_idx" ON "automation_jobs"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "lot_stages_org_id_completed_at_idx" ON "lot_stages"("org_id", "completed_at");

-- CreateIndex
CREATE INDEX "lot_stages_org_id_vendor_id_status_idx" ON "lot_stages"("org_id", "vendor_id", "status");

-- CreateIndex
CREATE INDEX "outbox_org_id_topic_created_at_idx" ON "outbox"("org_id", "topic", "created_at");

-- CreateIndex
CREATE INDEX "report_deliveries_org_id_created_at_idx" ON "report_deliveries"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "reports_org_id_created_at_idx" ON "reports"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "workflow_executions_org_id_created_at_idx" ON "workflow_executions"("org_id", "created_at");


-- Analytics rollups are company data: the same row-level security as every other tenant table.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['analytics_daily', 'analytics_state'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;
