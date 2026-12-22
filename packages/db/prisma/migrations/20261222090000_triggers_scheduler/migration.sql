-- Chunk 06: event triggers, webhooks and the scheduler. The first half is generated from schema.prisma; the second half is hand-written.
-- CreateEnum
CREATE TYPE "ScheduleKind" AS ENUM ('ONCE', 'INTERVAL', 'DAILY', 'WEEKLY', 'MONTHLY', 'CRON');

-- CreateEnum
CREATE TYPE "WebhookResult" AS ENUM ('ACCEPTED', 'DUPLICATE', 'BAD_SIGNATURE', 'STALE', 'BAD_REQUEST', 'TOO_LARGE', 'RATE_LIMITED', 'DISABLED');

-- AlterTable
ALTER TABLE "automation_events" ADD COLUMN     "locked_by" TEXT,
ADD COLUMN     "locked_until" TIMESTAMPTZ,
ADD COLUMN     "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "target_trigger_id" UUID;

-- AlterTable
ALTER TABLE "automation_schedules" ADD COLUMN     "completed_at" TIMESTAMPTZ,
ADD COLUMN     "ends_at" TIMESTAMPTZ,
ADD COLUMN     "grace_ms" INTEGER NOT NULL DEFAULT 300000,
ADD COLUMN     "kind" "ScheduleKind" NOT NULL DEFAULT 'CRON',
ADD COLUMN     "locked_by" TEXT,
ADD COLUMN     "locked_until" TIMESTAMPTZ,
ADD COLUMN     "max_catch_up" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "paused_at" TIMESTAMPTZ,
ADD COLUMN     "spec" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "starts_at" TIMESTAMPTZ,
ALTER COLUMN "cron" DROP NOT NULL;

-- AlterTable
ALTER TABLE "automation_triggers" ADD COLUMN     "last_fired_at" TIMESTAMPTZ,
ADD COLUMN     "node_key" TEXT,
ADD COLUMN     "rate_per_minute" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "webhook_prev_secret_enc" TEXT,
ADD COLUMN     "webhook_prev_until" TIMESTAMPTZ,
ADD COLUMN     "webhook_secret_enc" TEXT;

-- AlterTable
ALTER TABLE "outbox" ADD COLUMN     "ingested_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "schedule_executions" ADD COLUMN     "late_ms" INTEGER;

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "trigger_id" UUID NOT NULL,
    "result" "WebhookResult" NOT NULL,
    "http_status" INTEGER NOT NULL,
    "event_id" UUID,
    "request_key" TEXT,
    "body_bytes" INTEGER NOT NULL DEFAULT 0,
    "source_hash" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limit_windows" (
    "key" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rate_limit_windows_pkey" PRIMARY KEY ("key","window_start")
);

-- CreateIndex
CREATE INDEX "webhook_deliveries_org_id_trigger_id_created_at_idx" ON "webhook_deliveries"("org_id", "trigger_id", "created_at");

-- CreateIndex
CREATE INDEX "automation_events_status_next_attempt_at_idx" ON "automation_events"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_triggers_version_id_node_key_key" ON "automation_triggers"("version_id", "node_key");

-- CreateIndex
CREATE INDEX "outbox_ingested_at_id_idx" ON "outbox"("ingested_at", "id");

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_org_id_trigger_id_fkey" FOREIGN KEY ("org_id", "trigger_id") REFERENCES "automation_triggers"("org_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===== Hand-written: data, constraints, row-level security, event emitters ================================

-- Events that already sit in the outbox happened before the trigger engine existed. Mark them as seen, so turning it on
-- does not start workflows for history.
UPDATE outbox SET ingested_at = now() WHERE ingested_at IS NULL;

-- A recorded event's content never changes. (Replaces the function from the foundation migration: target_trigger_id is now fixed too.)
CREATE OR REPLACE FUNCTION automation_events_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.event_type IS DISTINCT FROM OLD.event_type OR NEW.source_entity IS DISTINCT FROM OLD.source_entity
     OR NEW.source_entity_id IS DISTINCT FROM OLD.source_entity_id OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key OR NEW.outbox_id IS DISTINCT FROM OLD.outbox_id OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at
     OR NEW.target_trigger_id IS DISTINCT FROM OLD.target_trigger_id THEN
    RAISE EXCEPTION 'automation_events: an event''s content never changes, only its processing state';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE automation_triggers ADD CONSTRAINT automation_triggers_rate CHECK (rate_per_minute BETWEEN 1 AND 6000);
ALTER TABLE automation_triggers ADD CONSTRAINT automation_triggers_webhook_secret CHECK (kind <> 'WEBHOOK' OR webhook_secret_enc IS NOT NULL);

-- Non-cron schedules describe themselves in `spec`, so `cron` may be empty for them.
ALTER TABLE automation_schedules DROP CONSTRAINT automation_schedules_shape;
ALTER TABLE automation_schedules ADD CONSTRAINT automation_schedules_shape CHECK (
  (kind <> 'CRON' OR cron IS NOT NULL) AND (cron IS NULL OR char_length(cron) BETWEEN 9 AND 120) AND char_length(timezone) BETWEEN 1 AND 64
  AND grace_ms >= 0 AND max_catch_up BETWEEN 0 AND 1000 AND (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
  AND jsonb_typeof(spec) = 'object');
ALTER TABLE schedule_executions ADD CONSTRAINT schedule_executions_shape CHECK (late_ms IS NULL OR late_ms >= 0);
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_shape CHECK (http_status BETWEEN 100 AND 599 AND body_bytes >= 0);
ALTER TABLE rate_limit_windows ADD CONSTRAINT rate_limit_windows_shape CHECK (count >= 0 AND char_length(key) BETWEEN 1 AND 200);

-- History is never edited. Removal is allowed only when a parent is deleted (the retention cascade).
CREATE TRIGGER webhook_deliveries_append_only BEFORE UPDATE OR DELETE ON webhook_deliveries FOR EACH ROW EXECUTE FUNCTION flow_append_only();
CREATE TRIGGER schedule_executions_append_only BEFORE UPDATE OR DELETE ON schedule_executions FOR EACH ROW EXECUTE FUNCTION flow_append_only();

-- The event dispatcher has to find waiting events across companies. It does that in a transaction that says so (`app.system`),
-- and then handles each event inside that event's own company. Nothing else sets this value.
CREATE FUNCTION app_system(purpose text) RETURNS boolean AS $$ SELECT current_setting('app.system', true) = purpose $$ LANGUAGE sql STABLE;
CREATE POLICY event_dispatch_select ON automation_events FOR SELECT USING (app_system('event-dispatch'));
CREATE POLICY event_dispatch_update ON automation_events FOR UPDATE USING (app_system('event-dispatch')) WITH CHECK (app_system('event-dispatch'));
-- A webhook call arrives knowing only its secret URL token, not which company it belongs to. The receiver may read webhook triggers (only) to find out.
CREATE POLICY webhook_lookup ON automation_triggers FOR SELECT USING (app_system('webhook-lookup') AND kind = 'WEBHOOK');

ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_deliveries USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- ===== Business events, written by the database in the same transaction as the change ========================
-- These are the only writers of order.* and production.* events. Because they are triggers, no code path (API, import,
-- seed, a future mobile sync) can change an order or a lot without the event being recorded, and a rolled-back change
-- leaves no event. Payloads hold ids, codes, statuses and quantities only: no names, contacts or worker data (AGENTS.md rule 2).
CREATE FUNCTION emit_business_event(p_org uuid, p_topic text, p_aggregate uuid, p_payload jsonb) RETURNS void AS $$
  INSERT INTO outbox (org_id, topic, aggregate_id, payload) VALUES (p_org, p_topic, p_aggregate::text, p_payload);
$$ LANGUAGE sql;

CREATE FUNCTION orders_emit() RETURNS trigger AS $$
DECLARE changed text[] := ARRAY[]::text[]; base jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM emit_business_event(NEW.org_id, 'order.created', NEW.id, jsonb_build_object('orderId', NEW.id, 'code', NEW.code, 'status', NEW.status::text,
      'customerId', NEW.customer_id, 'currency', NEW.currency, 'totalAmountMinor', NEW.total_amount_minor, 'promisedShipDate', NEW.promised_ship_date::text));
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN changed := array_append(changed, 'status'); END IF;
  IF NEW.promised_ship_date IS DISTINCT FROM OLD.promised_ship_date THEN changed := array_append(changed, 'promisedShipDate'); END IF;
  IF NEW.requested_ship_date IS DISTINCT FROM OLD.requested_ship_date THEN changed := array_append(changed, 'requestedShipDate'); END IF;
  IF NEW.total_amount_minor IS DISTINCT FROM OLD.total_amount_minor THEN changed := array_append(changed, 'totalAmountMinor'); END IF;
  IF NEW.currency IS DISTINCT FROM OLD.currency THEN changed := array_append(changed, 'currency'); END IF;
  IF NEW.buyer_po_no IS DISTINCT FROM OLD.buyer_po_no THEN changed := array_append(changed, 'buyerPoNo'); END IF;
  IF cardinality(changed) = 0 THEN RETURN NEW; END IF;
  base := jsonb_build_object('orderId', NEW.id, 'code', NEW.code, 'status', NEW.status::text, 'previousStatus', OLD.status::text, 'changed', to_jsonb(changed),
    'promisedShipDate', NEW.promised_ship_date::text, 'totalAmountMinor', NEW.total_amount_minor);
  PERFORM emit_business_event(NEW.org_id, 'order.updated', NEW.id, base);
  IF OLD.status = 'draft' AND NEW.status = 'confirmed' THEN PERFORM emit_business_event(NEW.org_id, 'order.approved', NEW.id, base); END IF;
  IF OLD.status <> 'shipped' AND NEW.status = 'shipped' THEN PERFORM emit_business_event(NEW.org_id, 'order.shipped', NEW.id, base); END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER orders_emit AFTER INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_emit();

CREATE FUNCTION lots_emit() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'planned' AND NEW.status = 'in_progress' THEN
    PERFORM emit_business_event(NEW.org_id, 'production.started', NEW.id, jsonb_build_object('lotId', NEW.id, 'lotNo', NEW.lot_no, 'quantity', NEW.quantity,
      'orderLineId', NEW.order_line_id, 'orderId', (SELECT ol.order_id FROM order_lines ol WHERE ol.id = NEW.order_line_id)));
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER lots_emit AFTER UPDATE OF status ON lots FOR EACH ROW EXECUTE FUNCTION lots_emit();

CREATE FUNCTION lot_stages_emit() RETURNS trigger AS $$
DECLARE code text; orderId uuid;
BEGIN
  IF OLD.status IS DISTINCT FROM 'done' AND NEW.status = 'done' THEN
    SELECT os.code, ol.order_id INTO code, orderId FROM lots l JOIN order_lines ol ON ol.id = l.order_line_id JOIN order_stages os ON os.id = NEW.order_stage_id WHERE l.id = NEW.lot_id;
    PERFORM emit_business_event(NEW.org_id, 'production.stage_completed', NEW.id, jsonb_build_object('lotStageId', NEW.id, 'lotId', NEW.lot_id, 'orderId', orderId,
      'stageCode', code, 'qtyDone', NEW.qty_done, 'qtyRejected', NEW.qty_rejected, 'qtyRework', NEW.qty_rework, 'completedAt', NEW.completed_at));
  END IF;
  IF NEW.vendor_id IS NOT NULL AND NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    PERFORM emit_business_event(NEW.org_id, 'vendor.assigned', NEW.id, jsonb_build_object('lotStageId', NEW.id, 'lotId', NEW.lot_id, 'vendorId', NEW.vendor_id));
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER lot_stages_emit AFTER UPDATE ON lot_stages FOR EACH ROW EXECUTE FUNCTION lot_stages_emit();

CREATE FUNCTION progress_events_emit() RETURNS trigger AS $$
BEGIN
  PERFORM emit_business_event(NEW.org_id, 'progress.recorded', NEW.id, jsonb_build_object('progressEventId', NEW.id, 'lotStageId', NEW.lot_stage_id,
    'lotId', (SELECT ls.lot_id FROM lot_stages ls WHERE ls.id = NEW.lot_stage_id), 'kind', NEW.kind::text, 'qty', NEW.qty,
    'hasPhotos', cardinality(NEW.photo_file_ids) > 0, 'occurredAt', NEW.occurred_at));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER progress_events_emit AFTER INSERT ON progress_events FOR EACH ROW EXECUTE FUNCTION progress_events_emit();
