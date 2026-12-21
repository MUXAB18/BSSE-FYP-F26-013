-- Rollback for 20261221180000_workflow_node_fields (removes only what it added). Connections with the same endpoints
-- but different target handles would collide on the old unique index, so delete those first if any exist.
ALTER TABLE "workflow_nodes" DROP CONSTRAINT IF EXISTS "workflow_nodes_fields";
DROP INDEX IF EXISTS "workflow_connections_version_id_from_key_port_to_key_target_key";
ALTER TABLE "workflow_connections" DROP COLUMN IF EXISTS "target_port";
ALTER TABLE "workflow_nodes" DROP COLUMN IF EXISTS "enabled", DROP COLUMN IF EXISTS "inputs", DROP COLUMN IF EXISTS "node_version";
CREATE UNIQUE INDEX "workflow_connections_version_id_from_key_port_to_key_key" ON "workflow_connections"("version_id", "from_key", "port", "to_key");
