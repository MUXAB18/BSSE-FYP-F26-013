-- Chunk 05: worker processes register themselves so health and crashes can be inspected.
CREATE TABLE "automation_workers" (
    "id" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "pid" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "concurrency" INTEGER NOT NULL,
    "in_flight" INTEGER NOT NULL DEFAULT 0,
    "claimed_total" BIGINT NOT NULL DEFAULT 0,
    "succeeded_total" BIGINT NOT NULL DEFAULT 0,
    "failed_total" BIGINT NOT NULL DEFAULT 0,
    "kinds" TEXT[],
    "version" TEXT,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMPTZ,
    "last_error" TEXT,
    CONSTRAINT "automation_workers_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "automation_workers_status_last_heartbeat_at_idx" ON "automation_workers"("status", "last_heartbeat_at");
ALTER TABLE "automation_workers" ADD CONSTRAINT "automation_workers_shape" CHECK (
  status IN ('STARTING','RUNNING','DRAINING','STOPPED','CRASHED') AND concurrency BETWEEN 1 AND 256 AND in_flight >= 0 AND char_length(id) BETWEEN 1 AND 200);
-- Jobs are found by kind and age when inspecting the queue.
CREATE INDEX "automation_jobs_kind_status_created_at_idx" ON "automation_jobs"("kind", "status", "created_at");
