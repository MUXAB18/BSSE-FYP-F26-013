-- AlterTable
ALTER TABLE "reports" ADD COLUMN     "tracking_token" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "reports_tracking_token_key" ON "reports"("tracking_token");
