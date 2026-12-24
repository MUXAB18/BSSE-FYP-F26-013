-- Mobile app: scope columns on memberships, issues, in-app notifications and small photos from the phone.
ALTER TABLE "memberships" ADD COLUMN "vendor_id" UUID, ADD COLUMN "section_id" UUID, ADD COLUMN "customer_id" UUID;

CREATE TYPE "IssueKind" AS ENUM ('material', 'machine', 'quality', 'other');
CREATE TYPE "IssueStatus" AS ENUM ('open', 'resolved');

CREATE TABLE "issues" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "lot_stage_id" UUID,
  "kind" "IssueKind" NOT NULL,
  "description" TEXT NOT NULL,
  "status" "IssueStatus" NOT NULL DEFAULT 'open',
  "reported_by" UUID NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "photo_file_ids" TEXT[],
  "occurred_at" TIMESTAMPTZ NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at" TIMESTAMPTZ,
  "resolved_by" UUID,
  CONSTRAINT "issues_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "issues_description_len" CHECK (char_length("description") BETWEEN 1 AND 2000),
  CONSTRAINT "issues_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "issues_lot_stage_id_fkey" FOREIGN KEY ("lot_stage_id") REFERENCES "lot_stages"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "issues_org_id_idempotency_key_key" ON "issues"("org_id", "idempotency_key");
CREATE INDEX "issues_org_id_status_created_at_idx" ON "issues"("org_id", "status", "created_at");

CREATE TABLE "notifications" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT,
  "entity" TEXT,
  "entity_id" TEXT,
  "read_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notifications_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "notifications_org_id_user_id_created_at_idx" ON "notifications"("org_id", "user_id", "created_at");

CREATE TABLE "stored_files" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "mime" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stored_files_size" CHECK ("size_bytes" BETWEEN 1 AND 524288),
  CONSTRAINT "stored_files_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "stored_files_org_id_idx" ON "stored_files"("org_id");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['issues', 'notifications', 'stored_files'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;
