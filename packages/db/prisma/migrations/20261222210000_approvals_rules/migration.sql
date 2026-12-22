-- Approval center and business rules (Chunk 11, ADR-033).
-- CreateEnum
CREATE TYPE "ApprovalKind" AS ENUM ('order_creation', 'order_change', 'buyer_approval', 'evidence_verification', 'ai_buyer_message', 'generated_report', 'invoice_generation', 'high_risk_action', 'delivery_date_change');

-- CreateEnum
CREATE TYPE "ApprovalRequestStatus" AS ENUM ('pending', 'approved', 'rejected', 'changes_requested', 'expired', 'cancelled');

-- CreateEnum
CREATE TYPE "ApprovalEventAction" AS ENUM ('created', 'approved', 'rejected', 'changes_requested', 'resubmitted', 'reassigned', 'escalated', 'expired', 'cancelled', 'commented');

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "kind" "ApprovalKind" NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "requester_user_id" UUID,
    "source" TEXT NOT NULL DEFAULT 'user',
    "source_ref" TEXT,
    "assignee_role" "Role",
    "assignee_user_id" UUID,
    "status" "ApprovalRequestStatus" NOT NULL DEFAULT 'pending',
    "escalation_level" INTEGER NOT NULL DEFAULT 0,
    "on_expiry" TEXT NOT NULL DEFAULT 'expire',
    "expires_at" TIMESTAMPTZ NOT NULL,
    "decided_at" TIMESTAMPTZ,
    "decided_by" UUID,
    "decision_comment" TEXT,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_events" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "action" "ApprovalEventAction" NOT NULL,
    "actor_user_id" UUID,
    "comment" TEXT,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_rules" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "rule_set" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active_version_no" INTEGER,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "business_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_rule_versions" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "definition" JSONB NOT NULL,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_rule_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_firings" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "entity_key" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "action_index" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "result_ref" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "fired_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rule_firings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approval_requests_org_id_status_expires_at_idx" ON "approval_requests"("org_id", "status", "expires_at");

-- CreateIndex
CREATE INDEX "approval_requests_org_id_entity_type_entity_id_idx" ON "approval_requests"("org_id", "entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "approval_requests_org_id_assignee_user_id_status_idx" ON "approval_requests"("org_id", "assignee_user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "approval_requests_org_id_idempotency_key_key" ON "approval_requests"("org_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "approval_events_approval_id_at_idx" ON "approval_events"("approval_id", "at");

-- CreateIndex
CREATE INDEX "approval_events_org_id_at_idx" ON "approval_events"("org_id", "at");

-- CreateIndex
CREATE INDEX "business_rules_org_id_rule_set_idx" ON "business_rules"("org_id", "rule_set");

-- CreateIndex
CREATE UNIQUE INDEX "business_rules_org_id_rule_set_name_key" ON "business_rules"("org_id", "rule_set", "name");

-- CreateIndex
CREATE INDEX "business_rule_versions_org_id_idx" ON "business_rule_versions"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "business_rule_versions_rule_id_version_no_key" ON "business_rule_versions"("rule_id", "version_no");

-- CreateIndex
CREATE INDEX "rule_firings_org_id_entity_key_idx" ON "rule_firings"("org_id", "entity_key");

-- CreateIndex
CREATE UNIQUE INDEX "rule_firings_org_id_rule_id_dedupe_key_action_index_key" ON "rule_firings"("org_id", "rule_id", "dedupe_key", "action_index");

-- AddForeignKey
ALTER TABLE "approval_events" ADD CONSTRAINT "approval_events_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_rule_versions" ADD CONSTRAINT "business_rule_versions_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "business_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rules of the data itself, so a bug in the service cannot write nonsense.
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_on_expiry_ck" CHECK ("on_expiry" IN ('expire', 'escalate'));
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_source_ck" CHECK ("source" IN ('user', 'rule', 'workflow'));
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_escalation_ck" CHECK ("escalation_level" >= 0 AND "escalation_level" <= 5);
-- A decided request names who decided and when; a pending one names neither.
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decided_ck" CHECK (
  ("status" = 'pending' AND "decided_at" IS NULL) OR ("status" <> 'pending' AND "decided_at" IS NOT NULL));
ALTER TABLE "business_rule_versions" ADD CONSTRAINT "business_rule_versions_no_ck" CHECK ("version_no" >= 1 AND "priority" BETWEEN 0 AND 100000);
ALTER TABLE "rule_firings" ADD CONSTRAINT "rule_firings_outcome_ck" CHECK ("outcome" IN ('claimed', 'done', 'skipped', 'failed'));

-- Append-only: an approval's history and a rule's versions are never edited or removed (AGENTS.md rule 5). Corrections are new rows.
CREATE FUNCTION approvals_rules_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER approval_events_no_change BEFORE UPDATE OR DELETE ON approval_events FOR EACH ROW EXECUTE FUNCTION approvals_rules_immutable();
CREATE TRIGGER business_rule_versions_no_change BEFORE UPDATE OR DELETE ON business_rule_versions FOR EACH ROW EXECUTE FUNCTION approvals_rules_immutable();

-- Row-level security, the same policy as the invoice tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_requests','approval_events','business_rules','business_rule_versions','rule_firings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;

-- Buyer setting for invoice milestones, and who activated a rule.
-- CreateEnum
CREATE TYPE "InvoiceMode" AS ENUM ('auto_draft', 'approve_first');

-- AlterTable
ALTER TABLE "business_rules" ADD COLUMN     "activated_at" TIMESTAMPTZ,
ADD COLUMN     "activated_by" UUID;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "invoice_mode" "InvoiceMode" NOT NULL DEFAULT 'approve_first';


-- One request at a time per kind of approval and record: a second one while the first is open is a mistake, not a second opinion.
CREATE UNIQUE INDEX "approval_requests_one_open" ON "approval_requests"("org_id", "kind", "entity_type", "entity_id") WHERE "status" IN ('pending', 'changes_requested');

-- The expiry job and the rules sweep have to find work across companies. They do it in a transaction that says so (app.system), read-only,
-- and then act inside each company's own transaction (the same pattern as the event dispatcher; the setting is read directly so these tables do not depend on app_system()).
CREATE POLICY approval_expiry_select ON approval_requests FOR SELECT USING (current_setting('app.system', true) = 'approval-expiry' AND status = 'pending');
CREATE POLICY rules_sweep_select ON business_rules FOR SELECT USING (current_setting('app.system', true) = 'rules-sweep' AND active_version_no IS NOT NULL);
