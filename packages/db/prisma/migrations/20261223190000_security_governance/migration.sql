-- AlterTable
ALTER TABLE "audit_log" ADD COLUMN     "correlation_id" TEXT,
ADD COLUMN     "outcome" TEXT NOT NULL DEFAULT 'success';

-- CreateIndex
CREATE INDEX "audit_log_org_id_outcome_at_idx" ON "audit_log"("org_id", "outcome", "at");


-- The audit log is append-only already (audit_log_immutable). A refused attempt is recorded with outcome 'denied'.
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_outcome_ck" CHECK ("outcome" IN ('success', 'denied', 'failed'));
