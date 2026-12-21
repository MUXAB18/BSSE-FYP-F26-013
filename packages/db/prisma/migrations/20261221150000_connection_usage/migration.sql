-- CreateTable
CREATE TABLE "connection_usage" (
    "id" BIGSERIAL NOT NULL,
    "org_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connection_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "connection_usage_connection_id_day_idx" ON "connection_usage"("connection_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "connection_usage_connection_id_key_key" ON "connection_usage"("connection_id", "key");

-- AddForeignKey
ALTER TABLE "connection_usage" ADD CONSTRAINT "connection_usage_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
