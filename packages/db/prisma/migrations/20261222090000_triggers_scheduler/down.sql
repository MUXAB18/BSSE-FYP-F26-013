-- Rollback for 20261222090000_triggers_scheduler. Run it before the rollbacks of the older migrations.
-- It removes only what this migration added. Data it cannot keep: webhook call logs, rate counters, and schedules that have no cron
-- text (every kind except "cron"), because the older table requires one. Business events already copied into automation_events stay.

DROP TRIGGER progress_events_emit ON progress_events;
DROP TRIGGER lot_stages_emit ON lot_stages;
DROP TRIGGER lots_emit ON lots;
DROP TRIGGER orders_emit ON orders;
DROP FUNCTION progress_events_emit();
DROP FUNCTION lot_stages_emit();
DROP FUNCTION lots_emit();
DROP FUNCTION orders_emit();
DROP FUNCTION emit_business_event(uuid, text, uuid, jsonb);

DROP POLICY event_dispatch_select ON automation_events;
DROP POLICY event_dispatch_update ON automation_events;
DROP POLICY webhook_lookup ON automation_triggers;
DROP FUNCTION app_system(text);

DROP TABLE webhook_deliveries;
DROP TABLE rate_limit_windows;

DROP TRIGGER schedule_executions_append_only ON schedule_executions;
DELETE FROM schedule_executions WHERE schedule_id IN (SELECT id FROM automation_schedules WHERE cron IS NULL);
DELETE FROM automation_schedules WHERE cron IS NULL;
ALTER TABLE schedule_executions DROP CONSTRAINT schedule_executions_shape;
ALTER TABLE automation_schedules DROP CONSTRAINT automation_schedules_shape;
ALTER TABLE automation_schedules ADD CONSTRAINT automation_schedules_shape CHECK (char_length(cron) BETWEEN 9 AND 120 AND char_length(timezone) BETWEEN 1 AND 64);
ALTER TABLE automation_triggers DROP CONSTRAINT automation_triggers_rate;
ALTER TABLE automation_triggers DROP CONSTRAINT automation_triggers_webhook_secret;

CREATE OR REPLACE FUNCTION automation_events_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.event_type IS DISTINCT FROM OLD.event_type OR NEW.source_entity IS DISTINCT FROM OLD.source_entity
     OR NEW.source_entity_id IS DISTINCT FROM OLD.source_entity_id OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key OR NEW.outbox_id IS DISTINCT FROM OLD.outbox_id OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at THEN
    RAISE EXCEPTION 'automation_events: an event''s content never changes, only its processing state';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP INDEX "outbox_ingested_at_id_idx";
DROP INDEX "automation_events_status_next_attempt_at_idx";
DROP INDEX "automation_triggers_version_id_node_key_key";

ALTER TABLE "schedule_executions" DROP COLUMN "late_ms";
ALTER TABLE "outbox" DROP COLUMN "ingested_at";
ALTER TABLE "automation_triggers" DROP COLUMN "last_fired_at", DROP COLUMN "node_key", DROP COLUMN "rate_per_minute", DROP COLUMN "webhook_prev_secret_enc", DROP COLUMN "webhook_prev_until", DROP COLUMN "webhook_secret_enc";
ALTER TABLE "automation_schedules" DROP COLUMN "completed_at", DROP COLUMN "ends_at", DROP COLUMN "grace_ms", DROP COLUMN "kind", DROP COLUMN "locked_by", DROP COLUMN "locked_until", DROP COLUMN "max_catch_up", DROP COLUMN "paused_at", DROP COLUMN "spec", DROP COLUMN "starts_at", ALTER COLUMN "cron" SET NOT NULL;
ALTER TABLE "automation_events" DROP COLUMN "locked_by", DROP COLUMN "locked_until", DROP COLUMN "next_attempt_at", DROP COLUMN "target_trigger_id";

DROP TYPE "ScheduleKind";
DROP TYPE "WebhookResult";
