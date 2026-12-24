-- The answers asked when a company is created. All optional, so existing companies stay valid.
ALTER TABLE "organisations"
  ADD COLUMN "exporter_type" TEXT,
  ADD COLUMN "usual_order_qty" INTEGER,
  ADD COLUMN "largest_order_qty" INTEGER,
  ADD COLUMN "buyer_count" INTEGER,
  ADD COLUMN "workshop_count" INTEGER;
