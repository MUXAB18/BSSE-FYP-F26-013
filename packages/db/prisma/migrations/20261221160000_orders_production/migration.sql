-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('draft', 'confirmed', 'in_production', 'ready_to_ship', 'shipped', 'closed', 'on_hold', 'cancelled');

-- CreateEnum
CREATE TYPE "Incoterm" AS ENUM ('EXW', 'FOB', 'CIF', 'CFR', 'DAP', 'DDP');

-- CreateEnum
CREATE TYPE "LotStatus" AS ENUM ('planned', 'in_progress', 'done', 'cancelled');

-- CreateEnum
CREATE TYPE "LotStageStatus" AS ENUM ('pending', 'in_progress', 'done', 'skipped');

-- CreateEnum
CREATE TYPE "StageType" AS ENUM ('process', 'qc_checkpoint', 'transfer', 'packing', 'shipment');

-- CreateEnum
CREATE TYPE "AssigneeType" AS ENUM ('section', 'vendor');

-- CreateEnum
CREATE TYPE "VendorStatus" AS ENUM ('invited', 'active', 'inactive');

-- CreateEnum
CREATE TYPE "ProgressKind" AS ENUM ('start', 'progress', 'reject', 'rework', 'complete', 'transfer_out', 'transfer_in', 'late_entry');

-- CreateTable
CREATE TABLE "sections" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "stage_codes" TEXT[],
    "capacity_per_day" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendors" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "legal_name" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "area" TEXT,
    "capabilities" TEXT[],
    "capacity_per_day" JSONB NOT NULL DEFAULT '{}',
    "contact_phone" TEXT,
    "status" "VendorStatus" NOT NULL DEFAULT 'invited',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "buyer_po_no" TEXT,
    "status" "OrderStatus" NOT NULL DEFAULT 'draft',
    "incoterm" "Incoterm",
    "requested_ship_date" DATE,
    "promised_ship_date" DATE,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "total_amount_minor" BIGINT NOT NULL DEFAULT 0,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_lines" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "template_code" TEXT,
    "sku" TEXT,
    "description" TEXT NOT NULL,
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "quantity" INTEGER NOT NULL,
    "unit_price_minor" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_stages" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "order_line_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "name_ur" TEXT,
    "type" "StageType" NOT NULL DEFAULT 'process',
    "planned_rate_per_day" DECIMAL(12,2),

    CONSTRAINT "order_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lots" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "order_line_id" UUID NOT NULL,
    "lot_no" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "qr_token" TEXT NOT NULL,
    "status" "LotStatus" NOT NULL DEFAULT 'planned',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lot_stages" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "order_stage_id" UUID NOT NULL,
    "status" "LotStageStatus" NOT NULL DEFAULT 'pending',
    "qty_in" INTEGER NOT NULL DEFAULT 0,
    "qty_done" INTEGER NOT NULL DEFAULT 0,
    "qty_rejected" INTEGER NOT NULL DEFAULT 0,
    "qty_rework" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "assignee_type" "AssigneeType",
    "section_id" UUID,
    "vendor_id" UUID,

    CONSTRAINT "lot_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "progress_events" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "lot_stage_id" UUID NOT NULL,
    "kind" "ProgressKind" NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 0,
    "actor_user_id" UUID,
    "device_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "photo_file_ids" TEXT[],
    "note" TEXT,

    CONSTRAINT "progress_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sections_org_id_idx" ON "sections"("org_id");

-- CreateIndex
CREATE INDEX "vendors_org_id_idx" ON "vendors"("org_id");

-- CreateIndex
CREATE INDEX "orders_org_id_status_idx" ON "orders"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "orders_org_id_code_key" ON "orders"("org_id", "code");

-- CreateIndex
CREATE INDEX "order_lines_org_id_order_id_idx" ON "order_lines"("org_id", "order_id");

-- CreateIndex
CREATE INDEX "order_stages_org_id_idx" ON "order_stages"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_stages_order_line_id_seq_key" ON "order_stages"("order_line_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "lots_qr_token_key" ON "lots"("qr_token");

-- CreateIndex
CREATE INDEX "lots_org_id_idx" ON "lots"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "lots_order_line_id_lot_no_key" ON "lots"("order_line_id", "lot_no");

-- CreateIndex
CREATE INDEX "lot_stages_org_id_status_idx" ON "lot_stages"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "lot_stages_lot_id_order_stage_id_key" ON "lot_stages"("lot_id", "order_stage_id");

-- CreateIndex
CREATE INDEX "progress_events_lot_stage_id_received_at_idx" ON "progress_events"("lot_stage_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "progress_events_org_id_idempotency_key_key" ON "progress_events"("org_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "sections" ADD CONSTRAINT "sections_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_stages" ADD CONSTRAINT "order_stages_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lots" ADD CONSTRAINT "lots_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_stages" ADD CONSTRAINT "lot_stages_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_stages" ADD CONSTRAINT "lot_stages_order_stage_id_fkey" FOREIGN KEY ("order_stage_id") REFERENCES "order_stages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_stages" ADD CONSTRAINT "lot_stages_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_stages" ADD CONSTRAINT "lot_stages_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "progress_events" ADD CONSTRAINT "progress_events_lot_stage_id_fkey" FOREIGN KEY ("lot_stage_id") REFERENCES "lot_stages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------- hand-written part (AGENTS.md rule 7)

-- Quantities can never go negative, and a stage cannot finish or reject more than came in.
ALTER TABLE "lot_stages" ADD CONSTRAINT "lot_stages_qty_nonneg" CHECK ("qty_in" >= 0 AND "qty_done" >= 0 AND "qty_rejected" >= 0 AND "qty_rework" >= 0);
ALTER TABLE "lot_stages" ADD CONSTRAINT "lot_stages_qty_fit" CHECK ("qty_done" + "qty_rejected" <= "qty_in");
ALTER TABLE "progress_events" ADD CONSTRAINT "progress_events_qty_nonneg" CHECK ("qty" >= 0);
ALTER TABLE "lots" ADD CONSTRAINT "lots_qty_positive" CHECK ("quantity" > 0);
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_qty_positive" CHECK ("quantity" > 0);

-- Append-only event log (AGENTS.md rule 5): nothing may edit or remove a progress event.
CREATE FUNCTION progress_events_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'progress_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER progress_events_no_change BEFORE UPDATE OR DELETE ON progress_events
  FOR EACH ROW EXECUTE FUNCTION progress_events_immutable();

-- Row-level security: a second wall behind the tenant-scoped client. A request sets `app.org_id` for its
-- transaction; with none set, a connection sees no rows at all. FORCE makes the table owner obey it too.
-- Superusers still bypass RLS in PostgreSQL, so the API and worker must connect as an ordinary role.
CREATE FUNCTION app_org_id() RETURNS uuid AS $$
  SELECT nullif(current_setting('app.org_id', true), '')::uuid
$$ LANGUAGE sql STABLE;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sections','vendors','orders','order_lines','order_stages','lots','lot_stages','progress_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;
