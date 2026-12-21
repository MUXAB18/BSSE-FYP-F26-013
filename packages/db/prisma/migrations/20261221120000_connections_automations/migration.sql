-- CreateEnum
CREATE TYPE "ConnectionProvider" AS ENUM ('whatsapp_cloud', 'facebook_page', 'instagram', 'telegram_bot', 'email_smtp', 'google_sheets', 'webhook');

-- CreateEnum
CREATE TYPE "ConnectionStatus" AS ENUM ('connected', 'needs_attention', 'disconnected');

-- CreateTable
CREATE TABLE "connections" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "provider" "ConnectionProvider" NOT NULL,
    "label" TEXT NOT NULL,
    "external_id" TEXT,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'connected',
    "secret_enc" TEXT,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "scopes" TEXT[],
    "expires_at" TIMESTAMPTZ,
    "last_checked_at" TIMESTAMPTZ,
    "last_error" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automations" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "trigger" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "hook_token_hash" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "automations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_runs" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "automation_id" UUID NOT NULL,
    "event_id" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ,

    CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "connections_org_id_idx" ON "connections"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "connections_org_id_provider_external_id_key" ON "connections"("org_id", "provider", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "automations_hook_token_hash_key" ON "automations"("hook_token_hash");

-- CreateIndex
CREATE INDEX "automations_org_id_enabled_idx" ON "automations"("org_id", "enabled");

-- CreateIndex
CREATE INDEX "automation_runs_org_id_started_at_idx" ON "automation_runs"("org_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_runs_automation_id_event_id_key" ON "automation_runs"("automation_id", "event_id");

-- AddForeignKey
ALTER TABLE "connections" ADD CONSTRAINT "connections_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automations" ADD CONSTRAINT "automations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
