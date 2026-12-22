-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('draft', 'queued', 'sending', 'accepted', 'failed', 'cancelled');

-- AlterEnum
ALTER TYPE "ConnectionProvider" ADD VALUE 'outlook';

-- AlterTable
ALTER TABLE "connections" ADD COLUMN     "is_default" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "owner_user_id" UUID,
ADD COLUMN     "sender_name" TEXT;

-- CreateTable
CREATE TABLE "email_templates" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body_html" TEXT NOT NULL,
    "body_text" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_messages" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "connection_id" UUID,
    "provider" "ConnectionProvider" NOT NULL,
    "from_address" TEXT NOT NULL,
    "from_name" TEXT,
    "to_addresses" TEXT[],
    "cc_addresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bcc_addresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reply_to" TEXT,
    "subject" TEXT NOT NULL,
    "body_html" TEXT NOT NULL,
    "body_text" TEXT NOT NULL,
    "variables" JSONB NOT NULL DEFAULT '{}',
    "status" "EmailStatus" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduled_at" TIMESTAMPTZ,
    "locked_until" TIMESTAMPTZ,
    "locked_by" TEXT,
    "provider_message_id" TEXT,
    "error" TEXT,
    "error_code" TEXT,
    "idempotency_key" TEXT,
    "customer_id" UUID,
    "template_id" UUID,
    "automation_id" UUID,
    "source" TEXT NOT NULL DEFAULT 'compose',
    "source_ref" TEXT,
    "batch_id" UUID,
    "created_by" UUID,
    "accepted_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_attachments" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "filename" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA,

    CONSTRAINT "email_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_templates_org_id_name_key" ON "email_templates"("org_id", "name");

-- CreateIndex
CREATE INDEX "email_messages_org_id_created_at_idx" ON "email_messages"("org_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "email_messages_org_id_customer_id_idx" ON "email_messages"("org_id", "customer_id");

-- CreateIndex
CREATE INDEX "email_messages_org_id_batch_id_idx" ON "email_messages"("org_id", "batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_org_id_idempotency_key_key" ON "email_messages"("org_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "email_attachments_message_id_idx" ON "email_attachments"("message_id");

-- CreateIndex
CREATE INDEX "email_attachments_org_id_idx" ON "email_attachments"("org_id");

-- AddForeignKey
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "email_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_automation_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_attachments" ADD CONSTRAINT "email_attachments_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "email_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ------------------------------------------------------------------ hand-written part (Prisma cannot express these)

-- One default mailbox per person, and one for the shared ones (owner_user_id is null for those).
CREATE UNIQUE INDEX "connections_one_default_per_owner" ON "connections" ("org_id", COALESCE("owner_user_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "is_default";

-- The send queue's scan: only rows that still have work to do are in this index, so it stays small however much history piles up.
CREATE INDEX "email_messages_due_idx" ON "email_messages" ("next_attempt_at") WHERE "status" IN ('queued', 'sending');

ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_attempts_ck" CHECK ("attempts" >= 0 AND "max_attempts" BETWEEN 1 AND 10);
-- A draft may still be missing its recipients; anything that is going to be sent has at least one.
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_recipients_ck" CHECK (
  ("status" = 'draft' OR cardinality("to_addresses") >= 1)
  AND cardinality("to_addresses") + coalesce(cardinality("cc_addresses"), 0) + coalesce(cardinality("bcc_addresses"), 0) <= 50);
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_source_ck" CHECK ("source" IN ('compose', 'bulk', 'automation', 'workflow', 'test'));
-- A message that was accepted has the time it was accepted, and one that is waiting has none.
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_accepted_ck" CHECK (("status" = 'accepted') = ("accepted_at" IS NOT NULL));
ALTER TABLE "email_attachments" ADD CONSTRAINT "email_attachments_size_ck" CHECK ("size" >= 0 AND "size" <= 3145728);
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_text_ck" CHECK (char_length("name") BETWEEN 1 AND 100 AND char_length("subject") BETWEEN 1 AND 300);

-- Row-level security, the same policy as the other company tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['email_templates','email_messages','email_attachments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;

-- The send worker has to find waiting messages across companies. It does that in a read-only transaction that says why (app.system),
-- then claims and sends each one inside that company's own transaction (the same pattern as the agent run worker).
CREATE POLICY email_dispatch_select ON email_messages FOR SELECT USING (current_setting('app.system', true) = 'email-dispatch' AND status IN ('queued', 'sending'));
