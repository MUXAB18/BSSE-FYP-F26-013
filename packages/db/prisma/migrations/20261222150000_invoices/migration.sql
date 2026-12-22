-- Invoices (F-PAY-01): one payment of an order, the money received against it, and a record of when it was sent.
-- Receipts are never deleted: taking a payment back sets voided_at.

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "issued_on" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_date" DATE,
    "before_shipment" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_receipts" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "received_at" DATE NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'TT',
    "reference" TEXT NOT NULL DEFAULT '',
    "idempotency_key" TEXT NOT NULL,
    "recorded_by" UUID,
    "voided_at" TIMESTAMPTZ,
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_sends" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "reminder" BOOLEAN NOT NULL DEFAULT false,
    "sent_by" UUID,
    "sent_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_sends_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "invoices_org_id_id_key" ON "invoices"("org_id", "id");

-- CreateIndex
CREATE INDEX "invoices_org_id_due_date_idx" ON "invoices"("org_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_order_id_seq_key" ON "invoices"("order_id", "seq");

-- CreateIndex
CREATE INDEX "invoice_receipts_invoice_id_idx" ON "invoice_receipts"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_receipts_org_id_idempotency_key_key" ON "invoice_receipts"("org_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "invoice_sends_invoice_id_sent_at_idx" ON "invoice_sends"("invoice_id", "sent_at");

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_receipts" ADD CONSTRAINT "invoice_receipts_org_id_invoice_id_fkey" FOREIGN KEY ("org_id", "invoice_id") REFERENCES "invoices"("org_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_sends" ADD CONSTRAINT "invoice_sends_org_id_invoice_id_fkey" FOREIGN KEY ("org_id", "invoice_id") REFERENCES "invoices"("org_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Money rules the application also checks, kept in the database so no path can break them.
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amount_positive" CHECK ("amount_minor" > 0);
ALTER TABLE "invoice_receipts" ADD CONSTRAINT "invoice_receipts_amount_positive" CHECK ("amount_minor" > 0);

-- Row-level security, the same policy as orders: a connection sees only the organisation named by app.org_id.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices','invoice_receipts','invoice_sends'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;
