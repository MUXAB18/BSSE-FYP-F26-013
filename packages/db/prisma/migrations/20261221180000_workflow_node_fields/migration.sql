-- DropIndex
DROP INDEX "workflow_connections_version_id_from_key_port_to_key_key";

-- AlterTable
ALTER TABLE "workflow_nodes" ADD COLUMN     "enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "inputs" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "node_version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "workflow_connections" ADD COLUMN     "target_port" TEXT NOT NULL DEFAULT 'in';

-- CreateIndex
CREATE UNIQUE INDEX "workflow_connections_version_id_from_key_port_to_key_target_key" ON "workflow_connections"("version_id", "from_key", "port", "to_key", "target_port");


-- hand-written part: shape checks for the new columns
ALTER TABLE "workflow_nodes" ADD CONSTRAINT "workflow_nodes_fields" CHECK ("node_version" >= 1 AND jsonb_typeof("inputs") = 'object');
